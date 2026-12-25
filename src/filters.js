/**
 * Deterministic pre-billing filters, HTML stripping, and salary extraction.
 * All filtering runs BEFORE any Apify billable event is charged.
 */

export function stripHtml(html) {
  if (!html) return '';
  return String(html)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

const CURRENCY_MAP = {
  $: 'USD',
  'US$': 'USD',
  USD: 'USD',
  '€': 'EUR',
  EUR: 'EUR',
  '£': 'GBP',
  GBP: 'GBP',
  CA$: 'CAD',
  CAD: 'CAD',
  AU$: 'AUD',
  AUD: 'AUD',
};

function parseAmountToken(raw, hasK) {
  const cleaned = String(raw || '').replace(/,/g, '');
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (hasK || (n >= 20 && n < 1000 && !cleaned.includes('.'))) {
    // Only multiply plain integers <1000 when explicitly suffixed with k/K
    return hasK ? Math.round(n * 1000) : n;
  }
  return Math.round(n);
}

/**
 * Fallback regex salary extractor for postings whose ATS API omits structured compensation.
 * Deliberately conservative to avoid matching team sizes or revenue figures.
 */
export function extractSalaryFromText(text) {
  if (!text) return null;
  const s = String(text);
  const re = /(US\$|CA\$|AU\$|\$|€|£|\bUSD\b|\bEUR\b|\bGBP\b|\bCAD\b|\bAUD\b)\s*(\d{2,3}(?:,\d{3})+|\d{2,3}\s*[kK])\s*(?:-|–|—|to)\s*(?:US\$|CA\$|AU\$|\$|€|£|\bUSD\b|\bEUR\b|\bGBP\b|\bCAD\b|\bAUD\b)?\s*(\d{2,3}(?:,\d{3})+|\d{2,3}\s*[kK])(?:\s*(?:per\s+|\/)\s*(year|yr|annum|month|mo|hour|hr))?/i;
  const m = s.match(re);
  if (!m) return null;

  const currency = CURRENCY_MAP[m[1].toUpperCase()] || CURRENCY_MAP[m[1]] || 'USD';
  const k1 = /k/i.test(m[2]);
  const k2 = /k/i.test(m[3]);
  const min = parseAmountToken(m[2].replace(/[kK\s]/g, ''), k1);
  const max = parseAmountToken(m[3].replace(/[kK\s]/g, ''), k2);
  if (!min || !max || max < min || max > 2_000_000) return null;

  let interval = 'year';
  const unit = (m[4] || '').toLowerCase();
  if (unit.startsWith('h')) interval = 'hour';
  else if (unit.startsWith('m')) interval = 'month';
  else if (max < 500) interval = 'hour';
  else if (max < 15000 && min < 15000) interval = 'month';

  return {
    salaryMin: min,
    salaryMax: max,
    salaryCurrency: currency,
    salaryInterval: interval,
    salaryText: m[0].trim().slice(0, 80),
  };
}

export function normalizeKeywords(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((x) => String(x || '').trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Evaluate all user-supplied filters against a normalized job row.
 * Returns `true` if the job matches and is eligible to be kept & billed.
 */
export function matchesJobFilters(job, filters = {}, nowMs = Date.now()) {
  const title = String(job.title || '').toLowerCase();
  const dept = `${job.department || ''} ${job.team || ''}`.toLowerCase();
  const loc = `${job.location || ''} ${job.country || ''} ${(job.secondaryLocations || []).join(' ')}`.toLowerCase();

  const titleInclude = normalizeKeywords(filters.titleInclude);
  if (titleInclude.length > 0 && !titleInclude.some((kw) => title.includes(kw))) {
    return false;
  }

  const titleExclude = normalizeKeywords(filters.titleExclude);
  if (titleExclude.length > 0 && titleExclude.some((kw) => title.includes(kw))) {
    return false;
  }

  const deptInclude = normalizeKeywords(filters.departmentInclude);
  if (deptInclude.length > 0 && !deptInclude.some((kw) => dept.includes(kw))) {
    return false;
  }

  const locInclude = normalizeKeywords(filters.locationInclude);
  if (locInclude.length > 0 && !locInclude.some((kw) => loc.includes(kw))) {
    return false;
  }

  if (filters.remoteOnly && !job.isRemote) {
    return false;
  }

  const minSalary = Number(filters.minSalary || 0);
  if (minSalary > 0) {
    const annualHigh = job.salaryInterval === 'hour'
      ? (job.salaryMax || 0) * 2080
      : job.salaryInterval === 'month'
        ? (job.salaryMax || 0) * 12
        : (job.salaryMax || 0);
    if (!annualHigh || annualHigh < minSalary) {
      return false;
    }
  }

  const days = Number(filters.postedWithinDays || 0);
  if (days > 0 && job.postedAt) {
    const postedMs = Date.parse(job.postedAt);
    if (Number.isFinite(postedMs)) {
      const ageDays = (nowMs - postedMs) / (24 * 3600 * 1000);
      if (ageDays > days) return false;
    }
  }

  return true;
}

export function inferRemoteFlag(locationText, workplaceType, explicitFlag) {
  if (typeof explicitFlag === 'boolean') return explicitFlag;
  const combined = `${locationText || ''} ${workplaceType || ''}`.toLowerCase();
  if (/\bremote\b|work from home|\bwfh\b|distributed|anywhere/.test(combined)) return true;
  return false;
}

export function toIsoOrNull(val) {
  if (val == null || val === '') return null;
  if (typeof val === 'number') {
    const ms = val < 1e12 ? val * 1000 : val;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const s = String(val).trim().replace(' UTC', 'Z');
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toISOString();
}
