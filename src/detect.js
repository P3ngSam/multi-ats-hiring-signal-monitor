/**
 * Auto-detect supported public ATS platforms and normalized company slugs
 * from either a career-page URL or a structured `{ ats, slug }` object.
 */

export const SUPPORTED_ATS = [
  'greenhouse',
  'lever',
  'ashby',
  'workable',
  'smartrecruiters',
  'recruitee',
];

const NON_SLUG_PARTS = new Set([
  'jobs', 'job', 'careers', 'career', 'postings', 'embed', 'v0', 'v1', 'v3',
  'board', 'boards', 'widget', 'accounts', 'api', 'apply', 'en', 'en-us',
]);

function cleanSlug(raw) {
  return String(raw || '').trim().replace(/^\/+|\/+$/g, '').split(/[/?#]/)[0];
}

/**
 * Parse a single company target entry.
 * Accepts:
 *  - string URL: "https://boards.greenhouse.io/figma", "https://jobs.lever.co/ro",
 *    "https://jobs.ashbyhq.com/linear", "https://apply.workable.com/acme/",
 *    "https://careers.smartrecruiters.com/Canva", "https://bunq.recruitee.com/"
 *  - string shorthand: "greenhouse:figma"
 *  - object: { ats: "greenhouse", slug: "figma", companyName?: "Figma" }
 *    or { url: "https://jobs.ashbyhq.com/linear", companyName?: "Linear" }
 */
export function parseCompanyTarget(entry) {
  if (!entry) return null;

  if (typeof entry === 'object') {
    if (entry.ats && entry.slug) {
      const ats = String(entry.ats).trim().toLowerCase();
      const slug = cleanSlug(entry.slug);
      if (!SUPPORTED_ATS.includes(ats) || !slug) {
        return { error: `Unsupported ATS or empty slug: ${JSON.stringify(entry)}` };
      }
      return {
        ats,
        slug,
        companyName: entry.companyName ? String(entry.companyName).trim() : slug,
        source: `${ats}:${slug}`,
      };
    }
    if (entry.url) {
      const parsed = parseCompanyTarget(String(entry.url));
      if (parsed && !parsed.error && entry.companyName) {
        parsed.companyName = String(entry.companyName).trim();
      }
      return parsed;
    }
    return { error: `Invalid company object (provide {url} or {ats, slug}): ${JSON.stringify(entry)}` };
  }

  const raw = String(entry).trim();
  if (!raw) return null;

  // Shorthand: "greenhouse:stripe"
  const shortMatch = raw.match(/^(greenhouse|lever|ashby|workable|smartrecruiters|recruitee)\s*:\s*(.+)$/i);
  if (shortMatch) {
    const ats = shortMatch[1].toLowerCase();
    const slug = cleanSlug(shortMatch[2]);
    if (!slug) return { error: `Missing slug in "${raw}"` };
    return { ats, slug, companyName: slug, source: raw };
  }

  let url;
  try {
    url = new URL(raw.startsWith('http://') || raw.startsWith('https://') ? raw : `https://${raw}`);
  } catch {
    return { error: `Invalid URL or shorthand "${raw}"` };
  }

  const host = url.hostname.toLowerCase();
  const segs = url.pathname.split('/').map((s) => s.trim()).filter(Boolean);

  // Greenhouse: boards.greenhouse.io/{slug}, job-boards.greenhouse.io/{slug}, boards-api.greenhouse.io/v1/boards/{slug}/jobs
  if (host === 'boards.greenhouse.io' || host === 'job-boards.greenhouse.io' || host.endsWith('.greenhouse.io')) {
    const boardIdx = segs.indexOf('boards');
    const slug = boardIdx !== -1 ? segs[boardIdx + 1] : segs.find((s) => !NON_SLUG_PARTS.has(s.toLowerCase()));
    const forParam = url.searchParams.get('for');
    const finalSlug = cleanSlug(forParam || slug);
    if (!finalSlug) return { error: `Could not extract Greenhouse board slug from "${raw}"` };
    return { ats: 'greenhouse', slug: finalSlug, companyName: finalSlug, source: raw };
  }

  // Lever: jobs.lever.co/{slug}, api.lever.co/v0/postings/{slug}
  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co' || host === 'api.lever.co') {
    const eu = host.includes('.eu.');
    const slug = segs.find((s) => !NON_SLUG_PARTS.has(s.toLowerCase()));
    if (!slug) return { error: `Could not extract Lever slug from "${raw}"` };
    return { ats: 'lever', slug: cleanSlug(slug), eu, companyName: cleanSlug(slug), source: raw };
  }

  // Ashby: jobs.ashbyhq.com/{slug}, api.ashbyhq.com/posting-api/job-board/{slug}
  if (host === 'jobs.ashbyhq.com' || host === 'api.ashbyhq.com') {
    const jbIdx = segs.indexOf('job-board');
    const slug = jbIdx !== -1 ? segs[jbIdx + 1] : segs.find((s) => !NON_SLUG_PARTS.has(s.toLowerCase()));
    if (!slug) return { error: `Could not extract Ashby slug from "${raw}"` };
    return { ats: 'ashby', slug: cleanSlug(slug), companyName: cleanSlug(slug), source: raw };
  }

  // Workable: apply.workable.com/{slug}
  if (host === 'apply.workable.com' || host.endsWith('.workable.com')) {
    if (host !== 'apply.workable.com' && host !== 'www.workable.com') {
      const sub = host.replace(/\.workable\.com$/, '');
      if (sub) return { ats: 'workable', slug: sub, companyName: sub, source: raw };
    }
    const acctIdx = segs.indexOf('accounts');
    const slug = acctIdx !== -1 ? segs[acctIdx + 1] : segs.find((s) => !NON_SLUG_PARTS.has(s.toLowerCase()));
    if (!slug) return { error: `Could not extract Workable slug from "${raw}"` };
    return { ats: 'workable', slug: cleanSlug(slug), companyName: cleanSlug(slug), source: raw };
  }

  // SmartRecruiters: careers.smartrecruiters.com/{slug}, jobs.smartrecruiters.com/{slug}
  if (host.endsWith('smartrecruiters.com')) {
    const compIdx = segs.indexOf('companies');
    const slug = compIdx !== -1 ? segs[compIdx + 1] : segs.find((s) => !NON_SLUG_PARTS.has(s.toLowerCase()));
    if (!slug) return { error: `Could not extract SmartRecruiters slug from "${raw}"` };
    return { ats: 'smartrecruiters', slug: cleanSlug(slug), companyName: cleanSlug(slug), source: raw };
  }

  // Recruitee: {slug}.recruitee.com
  if (host.endsWith('.recruitee.com')) {
    const sub = host.slice(0, -'.recruitee.com'.length).split('.').pop();
    if (!sub || sub === 'www' || sub === 'app') {
      return { error: `Could not extract Recruitee subdomain from "${raw}"` };
    }
    return { ats: 'recruitee', slug: sub, companyName: sub, source: raw };
  }

  return { error: `Unsupported career URL host "${host}". Supported: Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee.` };
}
