import { Actor } from 'apify';
import { fetchCompanyJobs } from './adapters.js';
import { parseCompanyTarget } from './detect.js';
import { matchesJobFilters } from './filters.js';
import { ApifyKvDeltaStore, partitionDelta, sanitizeStoreName, stateKeyFor } from './state.js';

const CHARGE_EVENT = 'job-delivered';
const DEFAULT_CONCURRENCY = 4;

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

await Actor.init();

const input = (await Actor.getInput()) || {};
const rawCompanies = Array.isArray(input.companies) && input.companies.length
  ? input.companies
  : [
      'https://boards.greenhouse.io/figma',
      'https://jobs.ashbyhq.com/linear',
      'https://jobs.lever.co/ro',
      'https://careers.smartrecruiters.com/Canva',
      'https://bunq.recruitee.com/',
    ];

const onlyNewSinceLastRun = Boolean(input.onlyNewSinceLastRun);
const dryRun = Boolean(input.dryRun);
const includeDescription = Boolean(input.includeDescription);
const maxJobsPerCompany = Number(input.maxJobsPerCompany || 0);
const maxTotalJobs = Number(input.maxTotalJobs || 0);
const maxFetchPerCompany = Math.min(Math.max(Number(input.maxFetchPerCompany || 500), 10), 2000);
const timeoutMs = Math.min(Math.max(Number(input.requestTimeoutSecs || 15) * 1000, 3000), 45_000);
const concurrency = Math.min(Math.max(Number(input.concurrency || DEFAULT_CONCURRENCY), 1), 8);
const stateStoreName = sanitizeStoreName(input.stateStoreName || 'ats-hiring-signal-state');
const webhookUrl = input.webhookUrl ? String(input.webhookUrl).trim() : '';

const filters = {
  titleInclude: input.titleInclude || [],
  titleExclude: input.titleExclude || [],
  departmentInclude: input.departmentInclude || [],
  locationInclude: input.locationInclude || [],
  remoteOnly: Boolean(input.remoteOnly),
  minSalary: Number(input.minSalary || 0),
  postedWithinDays: Number(input.postedWithinDays || 0),
};

const kvStore = onlyNewSinceLastRun ? await Actor.openKeyValueStore(stateStoreName) : null;
const deltaStore = kvStore ? new ApifyKvDeltaStore(kvStore) : null;

const errors = [];
const parsedTargets = [];
const seenTargets = new Set();

for (const entry of rawCompanies) {
  const parsed = parseCompanyTarget(entry);
  if (!parsed) continue;
  if (parsed.error) {
    errors.push({ target: String(entry), error: parsed.error });
    continue;
  }
  const key = stateKeyFor(parsed);
  if (seenTargets.has(key)) continue;
  seenTargets.add(key);
  parsedTargets.push(parsed);
}

let companiesOk = 0;
let companiesFailed = 0;
let totalFetched = 0;
let totalMatched = 0;
let totalNew = 0;
let totalDelivered = 0;
let totalCharged = 0;
let budgetExhausted = false;
const webhookSample = [];
const perCompany = [];

await runWithConcurrency(parsedTargets, concurrency, async (target) => {
  if (budgetExhausted) return;
  const key = stateKeyFor(target);
  try {
    const rawJobs = await fetchCompanyJobs(target, {
      includeDescription,
      minSalary: filters.minSalary,
      maxFetchPerCompany,
      timeoutMs,
    });
    companiesOk++;
    totalFetched += rawJobs.length;

    const matched = rawJobs.filter((j) => matchesJobFilters(j, filters));
    totalMatched += matched.length;

    let selected = matched;
    let mergedSeen = null;
    if (deltaStore) {
      const seenSet = await deltaStore.getSeen(key);
      // Track ALL fetched job IDs as seen so relaxing filters later won't miss genuinely new roles
      // while current delta only delivers unseen matched roles.
      const matchedAnnotated = matched.map((j) => ({ ...j, isNew: !seenSet.has(String(j.jobId)) }));
      const delta = partitionDelta(rawJobs, seenSet, true);
      selected = onlyNewSinceLastRun ? matchedAnnotated.filter((j) => j.isNew) : matchedAnnotated;
      mergedSeen = delta.mergedSeen;
      totalNew += selected.length;
    } else {
      selected = matched.map((j) => ({ ...j, isNew: true }));
      totalNew += selected.length;
    }

    if (maxJobsPerCompany > 0 && selected.length > maxJobsPerCompany) {
      selected = selected.slice(0, maxJobsPerCompany);
    }

    let deliveredForCompany = 0;
    const deliveredIds = [];
    for (const item of selected) {
      if (maxTotalJobs > 0 && totalDelivered >= maxTotalJobs) break;
      if (budgetExhausted) break;

      await Actor.pushData(item);
      deliveredForCompany++;
      totalDelivered++;
      deliveredIds.push(item.jobId);
      if (webhookSample.length < 50) webhookSample.push(item);

      // Iterative per-event charging: $0 charged on failed, empty, duplicate, or filtered-out jobs.
      if (!dryRun && typeof Actor.charge === 'function') {
        try {
          const chargeRes = await Actor.charge({ eventName: CHARGE_EVENT, count: 1 });
          if (chargeRes?.eventChargeLimitReached) {
            budgetExhausted = true;
          }
          totalCharged += Number(chargeRes?.chargedCount ?? 0);
        } catch (chargeErr) {
          // On local runs or unconfigured PPE events, do not crash; stop only if user spending limit hit.
          const msg = String(chargeErr?.message || chargeErr);
          if (/limit|budget|balance/i.test(msg)) {
            budgetExhausted = true;
          }
        }
      }
    }

    if (deltaStore && !dryRun && !budgetExhausted && mergedSeen) {
      await deltaStore.saveSeen(key, mergedSeen);
    } else if (deltaStore && !dryRun && budgetExhausted && deliveredIds.length > 0) {
      // Only mark actually delivered IDs seen if budget cut the run short.
      const prevSeen = await deltaStore.getSeen(key);
      await deltaStore.saveSeen(key, [...prevSeen, ...deliveredIds]);
    }

    perCompany.push({
      target: key,
      status: 'ok',
      fetched: rawJobs.length,
      matched: matched.length,
      delivered: deliveredForCompany,
    });
  } catch (err) {
    companiesFailed++;
    const message = String(err?.message || err);
    errors.push({ target: key, error: message });
    perCompany.push({ target: key, status: 'error', error: message });
    console.warn(`[WARN] ${key}: ${message}`);
  }
});

let webhookStatus = null;
if (webhookUrl && !dryRun && totalDelivered > 0) {
  try {
    const parsedWh = new URL(webhookUrl);
    if (!['https:', 'http:'].includes(parsedWh.protocol)) {
      throw new Error('Webhook URL must use http or https');
    }
    const hostLow = parsedWh.hostname.toLowerCase();
    if (hostLow === 'localhost' || hostLow === '127.0.0.1' || hostLow === '::1' || hostLow.startsWith('10.') || hostLow.startsWith('192.168.') || hostLow.startsWith('169.254.')) {
      throw new Error('Private/local webhook hosts are not allowed');
    }
    const resp = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'ats.new_jobs',
        deliveredCount: totalDelivered,
        onlyNewSinceLastRun,
        timestamp: new Date().toISOString(),
        jobs: webhookSample,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    webhookStatus = { ok: resp.ok, status: resp.status };
  } catch (err) {
    webhookStatus = { ok: false, error: String(err?.message || err) };
  }
}

const summary = {
  companiesRequested: parsedTargets.length,
  companiesOk,
  companiesFailed,
  totalFetched,
  totalMatched,
  totalNew,
  totalDelivered,
  totalCharged,
  onlyNewSinceLastRun,
  dryRun,
  budgetExhausted,
  webhookStatus,
  errors,
  perCompany,
  finishedAt: new Date().toISOString(),
};

await Actor.setValue('OUTPUT', summary);
console.log(JSON.stringify({
  companiesOk,
  companiesFailed,
  totalFetched,
  totalMatched,
  totalDelivered,
  totalCharged,
  errorsCount: errors.length,
}));

await Actor.exit();
