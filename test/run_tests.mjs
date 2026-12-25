import assert from 'node:assert/strict';
import { fetchCompanyJobs } from '../src/adapters.js';
import { parseCompanyTarget } from '../src/detect.js';
import { extractSalaryFromText, matchesJobFilters, stripHtml } from '../src/filters.js';
import { MemoryDeltaStore, partitionDelta, stateKeyFor } from '../src/state.js';

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`PASS: ${name}`);
  passed++;
}

await test('auto-detects all 6 ATS URLs and shorthand formats', () => {
  assert.deepEqual(parseCompanyTarget('https://boards.greenhouse.io/figma')?.ats, 'greenhouse');
  assert.equal(parseCompanyTarget('https://job-boards.greenhouse.io/stripe')?.slug, 'stripe');
  assert.equal(parseCompanyTarget('https://jobs.lever.co/ro')?.ats, 'lever');
  assert.equal(parseCompanyTarget('https://jobs.eu.lever.co/acme')?.eu, true);
  assert.equal(parseCompanyTarget('https://jobs.ashbyhq.com/linear')?.ats, 'ashby');
  assert.equal(parseCompanyTarget('https://apply.workable.com/acme/')?.slug, 'acme');
  assert.equal(parseCompanyTarget('https://careers.smartrecruiters.com/Canva')?.slug, 'Canva');
  assert.equal(parseCompanyTarget('https://bunq.recruitee.com/')?.slug, 'bunq');
  assert.deepEqual(
    { ats: parseCompanyTarget('greenhouse:stripe').ats, slug: parseCompanyTarget('greenhouse:stripe').slug },
    { ats: 'greenhouse', slug: 'stripe' },
  );
  assert.ok(parseCompanyTarget('https://example.com/careers')?.error);
});

await test('strips HTML and extracts salary ranges conservatively', () => {
  assert.equal(stripHtml('<p>Hello &amp; <b>World</b></p>'), 'Hello & World');
  const s1 = extractSalaryFromText('Base pay is $120,000 - $165,000 per year plus equity.');
  assert.equal(s1.salaryMin, 120000);
  assert.equal(s1.salaryMax, 165000);
  assert.equal(s1.salaryCurrency, 'USD');
  assert.equal(s1.salaryInterval, 'year');

  const s2 = extractSalaryFromText('Salary range £80k–£95k');
  assert.equal(s2.salaryMin, 80000);
  assert.equal(s2.salaryMax, 95000);
  assert.equal(s2.salaryCurrency, 'GBP');

  const s3 = extractSalaryFromText('Rate: $65 - $85 / hr');
  assert.equal(s3, null); // Deliberately avoids ambiguous plain small numbers without k/comma
  assert.equal(extractSalaryFromText('Over 500 - 1,000 employees worldwide'), null);
});

await test('pre-billing filters work accurately', () => {
  const now = Date.parse('2026-12-25T00:00:00Z');
  const job = {
    title: 'Senior Account Executive',
    department: 'Sales',
    team: 'Enterprise',
    location: 'Remote - United States',
    country: 'US',
    secondaryLocations: [],
    isRemote: true,
    salaryMax: 180000,
    salaryInterval: 'year',
    postedAt: '2026-12-20T00:00:00Z',
  };
  assert.equal(matchesJobFilters(job, { titleInclude: ['account executive'], titleExclude: ['intern'], remoteOnly: true, minSalary: 150000, postedWithinDays: 10 }, now), true);
  assert.equal(matchesJobFilters(job, { titleExclude: ['senior'] }, now), false);
  assert.equal(matchesJobFilters(job, { minSalary: 200000 }, now), false);
  assert.equal(matchesJobFilters(job, { postedWithinDays: 2 }, now), false);
  assert.equal(matchesJobFilters({ ...job, isRemote: false }, { remoteOnly: true }, now), false);
});

await test('delta store deduplicates across scheduled runs and preserves prior seen IDs', async () => {
  const store = new MemoryDeltaStore();
  const key = stateKeyFor({ ats: 'ashby', slug: 'linear' });
  const run1 = [{ jobId: 'a' }, { jobId: 'b' }];
  const seen1 = await store.getSeen(key);
  const d1 = partitionDelta(run1, seen1, true);
  assert.equal(d1.selected.length, 2);
  await store.saveSeen(key, d1.mergedSeen);

  const seen2 = await store.getSeen(key);
  const d2 = partitionDelta([{ jobId: 'a' }, { jobId: 'b' }], seen2, true);
  assert.equal(d2.selected.length, 0);

  const d3 = partitionDelta([{ jobId: 'b' }, { jobId: 'c' }], seen2, true);
  assert.deepEqual(d3.selected.map((x) => x.jobId), ['c']);
  await store.saveSeen(key, d3.mergedSeen);
  const seen3 = await store.getSeen(key);
  assert.equal(seen3.has('a'), true);
  assert.equal(seen3.has('c'), true);
});

// Live integration smoke tests (skip only with SKIP_LIVE=1)
if (process.env.SKIP_LIVE !== '1') {
  const liveTargets = [
    'https://boards.greenhouse.io/figma',
    'https://jobs.ashbyhq.com/linear',
    'https://jobs.lever.co/ro',
    'https://careers.smartrecruiters.com/Canva',
    'https://bunq.recruitee.com/',
  ];
  for (const url of liveTargets) {
    await test(`LIVE fetch: ${url}`, async () => {
      const target = parseCompanyTarget(url);
      const jobs = await fetchCompanyJobs(target, { includeDescription: false, maxFetchPerCompany: 100, timeoutMs: 15_000 });
      assert.ok(jobs.length > 0, `Expected >0 jobs from ${url}`);
      const sample = jobs[0];
      assert.equal(sample.ats, target.ats);
      assert.ok(sample.jobId && sample.title && sample.applyUrl, `Incomplete job record: ${JSON.stringify(sample)}`);
      console.log(`   -> ${target.ats}:${target.slug}: ${jobs.length} jobs | sample="${sample.title}" | remote=${sample.isRemote} | sal=${sample.salaryText || 'n/a'}`);
    });
  }
}

console.log(`\nALL ${passed} TESTS PASSED!`);
