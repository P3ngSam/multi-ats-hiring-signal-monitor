/**
 * Official public unauthenticated JSON adapters for 6 major ATS platforms:
 *  - Greenhouse (boards-api.greenhouse.io)
 *  - Lever      (api.lever.co / api.eu.lever.co)
 *  - Ashby      (api.ashbyhq.com)
 *  - Workable   (apply.workable.com/api/v3)
 *  - SmartRecruiters (api.smartrecruiters.com)
 *  - Recruitee  ({slug}.recruitee.com/api/offers/)
 *
 * Zero headless browsers, zero logins, zero proxies required.
 */

import { extractSalaryFromText, inferRemoteFlag, stripHtml, toIsoOrNull } from './filters.js';

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; MultiATSHiringMonitor/1.0)',
  Accept: 'application/json',
};

async function fetchJsonWithRetry(url, opts = {}, retries = 2) {
  const timeoutMs = opts.timeoutMs || 15_000;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: opts.method || 'GET',
        headers: { ...DEFAULT_HEADERS, ...(opts.headers || {}) },
        body: opts.body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404) {
        const err = new Error(`HTTP 404 Not Found (${url})`);
        err.noRetry = true;
        throw err;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} (${url})`);
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (err?.noRetry || attempt >= retries) throw err;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

function finalizeJob(base, descriptionRaw, includeDescription) {
  const plainDesc = stripHtml(descriptionRaw);
  const salaryFallback = (base.salaryMin == null && plainDesc)
    ? extractSalaryFromText(plainDesc)
    : null;

  return {
    uid: `${base.ats}:${base.companySlug}:${base.jobId}`,
    ats: base.ats,
    companySlug: base.companySlug,
    companyName: base.companyName || base.companySlug,
    jobId: String(base.jobId),
    title: String(base.title || '').trim(),
    department: base.department || null,
    team: base.team || null,
    location: base.location || null,
    country: base.country || null,
    secondaryLocations: Array.isArray(base.secondaryLocations) ? base.secondaryLocations : [],
    isRemote: Boolean(base.isRemote),
    workplaceType: base.workplaceType || null,
    employmentType: base.employmentType || null,
    salaryMin: base.salaryMin ?? salaryFallback?.salaryMin ?? null,
    salaryMax: base.salaryMax ?? salaryFallback?.salaryMax ?? null,
    salaryCurrency: base.salaryCurrency ?? salaryFallback?.salaryCurrency ?? null,
    salaryInterval: base.salaryInterval ?? salaryFallback?.salaryInterval ?? null,
    salaryText: base.salaryText ?? salaryFallback?.salaryText ?? null,
    postedAt: base.postedAt || null,
    updatedAt: base.updatedAt || null,
    applyUrl: base.applyUrl || null,
    jobUrl: base.jobUrl || base.applyUrl || null,
    descriptionPreview: includeDescription && plainDesc ? plainDesc.slice(0, 1500) : null,
    scrapedAt: new Date().toISOString(),
  };
}

async function fetchGreenhouse(target, opts) {
  const needContent = Boolean(opts.includeDescription || (opts.minSalary && Number(opts.minSalary) > 0));
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(target.slug)}/jobs?content=${needContent ? 'true' : 'false'}`;
  const data = await fetchJsonWithRetry(url, { timeoutMs: opts.timeoutMs });
  const list = Array.isArray(data?.jobs) ? data.jobs : [];
  return list.map((j) => {
    const locName = j.location?.name || '';
    const deps = Array.isArray(j.departments) ? j.departments.map((d) => d.name).filter(Boolean) : [];
    const companyName = j.company_name || target.companyName || target.slug;
    const isRemote = inferRemoteFlag(locName, '', null);
    return finalizeJob({
      ats: 'greenhouse',
      companySlug: target.slug,
      companyName,
      jobId: j.id,
      title: j.title,
      department: deps[0] || null,
      team: deps[1] || null,
      location: locName || null,
      country: null,
      isRemote,
      workplaceType: isRemote ? 'Remote' : null,
      employmentType: null,
      postedAt: toIsoOrNull(j.first_published || j.updated_at),
      updatedAt: toIsoOrNull(j.updated_at),
      jobUrl: j.absolute_url || null,
      applyUrl: j.absolute_url || null,
    }, j.content, opts.includeDescription);
  });
}

async function fetchLever(target, opts) {
  const baseHost = target.eu ? 'https://api.eu.lever.co' : 'https://api.lever.co';
  const url = `${baseHost}/v0/postings/${encodeURIComponent(target.slug)}?mode=json`;
  const data = await fetchJsonWithRetry(url, { timeoutMs: opts.timeoutMs });
  const list = Array.isArray(data) ? data : [];
  return list.map((j) => {
    const cats = j.categories || {};
    const loc = cats.location || (Array.isArray(cats.allLocations) ? cats.allLocations[0] : '') || '';
    const sal = j.salaryRange || {};
    const isRemote = inferRemoteFlag(loc, j.workplaceType, String(j.workplaceType || '').toLowerCase() === 'remote' ? true : null);
    const hasSal = sal.min != null || sal.max != null;
    return finalizeJob({
      ats: 'lever',
      companySlug: target.slug,
      companyName: target.companyName || target.slug,
      jobId: j.id,
      title: j.text,
      department: cats.department || null,
      team: cats.team || null,
      location: loc || null,
      country: j.country || null,
      secondaryLocations: Array.isArray(cats.allLocations) ? cats.allLocations.slice(1) : [],
      isRemote,
      workplaceType: j.workplaceType || (isRemote ? 'remote' : null),
      employmentType: cats.commitment || null,
      salaryMin: hasSal ? sal.min ?? null : null,
      salaryMax: hasSal ? sal.max ?? null : null,
      salaryCurrency: hasSal ? sal.currency ?? null : null,
      salaryInterval: hasSal ? sal.interval ?? null : null,
      salaryText: hasSal ? `${sal.currency || ''} ${sal.min ?? ''}-${sal.max ?? ''} ${sal.interval || ''}`.trim() : null,
      postedAt: toIsoOrNull(j.createdAt),
      updatedAt: toIsoOrNull(j.createdAt),
      jobUrl: j.hostedUrl || null,
      applyUrl: j.applyUrl || j.hostedUrl || null,
    }, j.descriptionPlain || j.description, opts.includeDescription);
  });
}

async function fetchAshby(target, opts) {
  const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(target.slug)}?includeCompensation=true`;
  const data = await fetchJsonWithRetry(url, { timeoutMs: opts.timeoutMs });
  const list = Array.isArray(data?.jobs) ? data.jobs : [];
  return list.filter((j) => j.isListed !== false).map((j) => {
    const comp = j.compensation || {};
    let salMin = null;
    let salMax = null;
    let salCurrency = null;
    let salInterval = null;
    const summaryText = comp.scrapeableCompensationSalarySummary || comp.compensationTierSummary || null;

    if (Array.isArray(comp.summaryComponents)) {
      const salaryComp = comp.summaryComponents.find((c) => /salary/i.test(c.compensationType || '')) || comp.summaryComponents[0];
      if (salaryComp && (salaryComp.minValue != null || salaryComp.maxValue != null)) {
        salMin = salaryComp.minValue ?? null;
        salMax = salaryComp.maxValue ?? null;
        salCurrency = salaryComp.currencyCode || null;
        salInterval = salaryComp.interval ? String(salaryComp.interval).toLowerCase().replace(/^1\s*/, '') : null;
      }
    }

    const secLocs = Array.isArray(j.secondaryLocations)
      ? j.secondaryLocations.map((l) => (typeof l === 'string' ? l : l?.location)).filter(Boolean)
      : [];
    const loc = j.location || '';
    const isRemote = inferRemoteFlag(loc, j.workplaceType, typeof j.isRemote === 'boolean' ? j.isRemote : null);

    return finalizeJob({
      ats: 'ashby',
      companySlug: target.slug,
      companyName: target.companyName || target.slug,
      jobId: j.id,
      title: j.title,
      department: j.department || null,
      team: j.team || null,
      location: loc || null,
      country: j.address?.postalAddress?.addressCountry || null,
      secondaryLocations: secLocs,
      isRemote,
      workplaceType: j.workplaceType || (isRemote ? 'Remote' : null),
      employmentType: j.employmentType || null,
      salaryMin: salMin,
      salaryMax: salMax,
      salaryCurrency: salCurrency,
      salaryInterval: salInterval,
      salaryText: summaryText,
      postedAt: toIsoOrNull(j.publishedAt),
      updatedAt: toIsoOrNull(j.publishedAt),
      jobUrl: j.jobUrl || null,
      applyUrl: j.applyUrl || j.jobUrl || null,
    }, j.descriptionPlain || j.descriptionHtml, opts.includeDescription);
  });
}

async function fetchWorkable(target, opts) {
  const url = `https://apply.workable.com/api/v3/accounts/${encodeURIComponent(target.slug)}/jobs`;
  const maxPages = 10;
  let token = null;
  const results = [];

  for (let page = 0; page < maxPages; page++) {
    const body = { query: '', location: [], department: [], worktype: [], remote: [] };
    if (token) body.token = token;
    const data = await fetchJsonWithRetry(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      timeoutMs: opts.timeoutMs,
    });
    const rows = Array.isArray(data?.results) ? data.results : [];
    results.push(...rows);
    token = data?.nextPage || null;
    if (!token || rows.length === 0 || results.length >= (opts.maxFetchPerCompany || 500)) break;
  }

  return results.map((j) => {
    const locObj = j.location || {};
    const locParts = [locObj.city, locObj.state || locObj.region, locObj.country].filter(Boolean);
    const locStr = locObj.location_str || locParts.join(', ') || (j.remote ? 'Remote' : '');
    const dep = Array.isArray(j.department) ? j.department[0] : (j.department || null);
    const wt = j.workplace_type || j.workplace || null;
    const isRemote = inferRemoteFlag(locStr, wt, typeof j.remote === 'boolean' ? j.remote : null);
    const fallbackUrl = j.shortcode ? `https://apply.workable.com/${target.slug}/j/${j.shortcode}/` : null;
    const jobUrl = j.url || fallbackUrl;
    const applyUrl = j.application_url || (fallbackUrl ? `${fallbackUrl}apply/` : jobUrl);
    return finalizeJob({
      ats: 'workable',
      companySlug: target.slug,
      companyName: target.companyName || target.slug,
      jobId: j.shortcode || j.id,
      title: j.full_title || j.title,
      department: dep || null,
      team: null,
      location: locStr || null,
      country: locObj.country_code || locObj.countryCode || locObj.country || null,
      isRemote,
      workplaceType: wt || (isRemote ? 'remote' : null),
      employmentType: j.employment_type || j.type || null,
      postedAt: toIsoOrNull(j.published_on || j.published),
      updatedAt: toIsoOrNull(j.published_on || j.published),
      jobUrl,
      applyUrl,
    }, j.description || '', opts.includeDescription);
  });
}

async function fetchSmartRecruiters(target, opts) {
  const limit = 100;
  const maxFetch = opts.maxFetchPerCompany || 500;
  let offset = 0;
  const rows = [];

  while (rows.length < maxFetch) {
    const url = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(target.slug)}/postings?limit=${limit}&offset=${offset}`;
    const data = await fetchJsonWithRetry(url, { timeoutMs: opts.timeoutMs });
    const chunk = Array.isArray(data?.content) ? data.content : [];
    rows.push(...chunk);
    offset += chunk.length;
    const total = Number(data?.totalFound || 0);
    if (chunk.length < limit || offset >= total) break;
  }

  return rows.map((j) => {
    const loc = j.location || {};
    const locStr = loc.fullLocation || [loc.city, loc.region, loc.country].filter(Boolean).join(', ');
    const wt = loc.remote ? 'remote' : (loc.hybrid ? 'hybrid' : 'on-site');
    const isRemote = inferRemoteFlag(locStr, wt, typeof loc.remote === 'boolean' ? loc.remote : null);
    const jobUrl = `https://jobs.smartrecruiters.com/${encodeURIComponent(target.slug)}/${encodeURIComponent(String(j.id))}`;
    return finalizeJob({
      ats: 'smartrecruiters',
      companySlug: target.slug,
      companyName: j.company?.name || target.companyName || target.slug,
      jobId: j.id,
      title: j.name,
      department: j.department?.label || null,
      team: j.function?.label || null,
      location: locStr || null,
      country: loc.country ? String(loc.country).toUpperCase() : null,
      isRemote,
      workplaceType: wt,
      employmentType: j.typeOfEmployment?.label || null,
      postedAt: toIsoOrNull(j.releasedDate),
      updatedAt: toIsoOrNull(j.releasedDate),
      jobUrl,
      applyUrl: jobUrl,
    }, '', opts.includeDescription);
  });
}

async function fetchRecruitee(target, opts) {
  const url = `https://${encodeURIComponent(target.slug)}.recruitee.com/api/offers/`;
  const data = await fetchJsonWithRetry(url, { timeoutMs: opts.timeoutMs });
  const list = Array.isArray(data?.offers) ? data.offers : [];
  return list.filter((j) => !j.status || j.status === 'published').map((j) => {
    const sal = j.salary || {};
    const hasSal = sal.min != null || sal.max != null;
    const wt = j.remote ? 'remote' : (j.hybrid ? 'hybrid' : (j.on_site ? 'on-site' : null));
    const isRemote = inferRemoteFlag(j.location || j.city, wt, typeof j.remote === 'boolean' ? j.remote : null);
    return finalizeJob({
      ats: 'recruitee',
      companySlug: target.slug,
      companyName: j.company_name || target.companyName || target.slug,
      jobId: j.id,
      title: j.title,
      department: j.department || null,
      team: null,
      location: j.location || [j.city, j.country].filter(Boolean).join(', ') || null,
      country: j.country_code || j.country || null,
      isRemote,
      workplaceType: wt,
      employmentType: j.employment_type_code || null,
      salaryMin: hasSal ? sal.min ?? null : null,
      salaryMax: hasSal ? sal.max ?? null : null,
      salaryCurrency: hasSal ? sal.currency ?? null : null,
      salaryInterval: hasSal ? sal.period ?? null : null,
      salaryText: hasSal ? `${sal.currency || ''} ${sal.min ?? ''}-${sal.max ?? ''} ${sal.period || ''}`.trim() : null,
      postedAt: toIsoOrNull(j.published_at || j.created_at),
      updatedAt: toIsoOrNull(j.updated_at || j.published_at),
      jobUrl: j.careers_url || null,
      applyUrl: j.careers_apply_url || j.careers_url || null,
    }, j.description || j.requirements || '', opts.includeDescription);
  });
}

const ADAPTER_MAP = {
  greenhouse: fetchGreenhouse,
  lever: fetchLever,
  ashby: fetchAshby,
  workable: fetchWorkable,
  smartrecruiters: fetchSmartRecruiters,
  recruitee: fetchRecruitee,
};

export async function fetchCompanyJobs(target, opts = {}) {
  const fn = ADAPTER_MAP[target.ats];
  if (!fn) throw new Error(`No adapter implemented for ATS "${target.ats}"`);
  return fn(target, opts);
}
