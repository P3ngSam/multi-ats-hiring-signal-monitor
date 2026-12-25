# Multi-ATS Hiring Signal & Delta Monitor (6 ATS · Clay / n8n / Make / MCP)

Monitor live job openings across **6 major Applicant Tracking Systems** using **official, public, unauthenticated JSON APIs** — zero headless browsers, zero proxies, zero login cookies, and **$0 charged for failed, empty, duplicate, or filtered-out jobs**.

## Supported ATS (Auto-Detected From Any Career URL)

| ATS | Example Input URL | Shorthand |
| :--- | :--- | :--- |
| **Greenhouse** | `https://boards.greenhouse.io/figma` or `https://job-boards.greenhouse.io/stripe` | `greenhouse:figma` |
| **Lever** (US & EU) | `https://jobs.lever.co/ro` or `https://jobs.eu.lever.co/acme` | `lever:ro` |
| **Ashby** | `https://jobs.ashbyhq.com/linear` | `ashby:linear` |
| **Workable** | `https://apply.workable.com/acme/` | `workable:acme` |
| **SmartRecruiters** | `https://careers.smartrecruiters.com/Canva` | `smartrecruiters:Canva` |
| **Recruitee** | `https://bunq.recruitee.com/` | `recruitee:bunq` |

## Why GTM, Recruiting & Clay/n8n Teams Use This Actor

1. **6 ATS in One Actor** — Mix Greenhouse, Lever, Ashby, Workable, SmartRecruiters, and Recruitee in a single `companies` array.
2. **True Delta Monitoring (`onlyNewSinceLastRun`)** — Stores seen job IDs in a named Apify Key-Value Store (`stateStoreName`). Scheduled daily/hourly runs output and bill **only brand-new postings** — slashing credit spend by 90%+.
3. **Filter BEFORE Billing** — Apply `titleInclude`, `titleExclude`, `departmentInclude`, `locationInclude`, `remoteOnly`, `minSalary`, and `postedWithinDays` **before** any item is pushed or billed.
4. **Pay Only For Value (`job-delivered`)** — Empty runs, 404/invalid slugs, duplicate jobs, and filtered-out rows cost **$0.00**.
5. **Slim, Clay/n8n/MCP-Ready JSON + Optional Webhook** — Normalized flat schema with salary parsing fallback and optional `POST` webhook firing only when `totalDelivered > 0`.

## Example Input

```json
{
  "companies": [
    "https://boards.greenhouse.io/figma",
    "https://jobs.ashbyhq.com/linear",
    "https://jobs.lever.co/ro",
    "https://careers.smartrecruiters.com/Canva",
    "https://bunq.recruitee.com/"
  ],
  "onlyNewSinceLastRun": true,
  "stateStoreName": "ats-hiring-signal-state",
  "titleInclude": ["Engineer", "Sales", "Account Executive", "AI"],
  "titleExclude": ["Intern"],
  "remoteOnly": false,
  "includeDescription": false
}
```

## Example Output Item

```json
{
  "uid": "ashby:linear:d3bc1ced-3ce4-4086-a050-555055dbb1ff",
  "ats": "ashby",
  "companySlug": "linear",
  "companyName": "linear",
  "jobId": "d3bc1ced-3ce4-4086-a050-555055dbb1ff",
  "title": "Senior / Staff Fullstack Engineer",
  "department": "Product",
  "team": "Engineering",
  "location": "Europe",
  "country": null,
  "secondaryLocations": [],
  "isRemote": true,
  "workplaceType": "Remote",
  "employmentType": "FullTime",
  "salaryMin": null,
  "salaryMax": null,
  "salaryCurrency": null,
  "salaryInterval": null,
  "salaryText": null,
  "postedAt": "2021-04-27T20:13:45.158Z",
  "updatedAt": "2021-04-27T20:13:45.158Z",
  "applyUrl": "https://jobs.ashbyhq.com/linear/d3bc1ced-3ce4-4086-a050-555055dbb1ff/application",
  "jobUrl": "https://jobs.ashbyhq.com/linear/d3bc1ced-3ce4-4086-a050-555055dbb1ff",
  "descriptionPreview": null,
  "isNew": true,
  "scrapedAt": "2026-12-25T02:00:00.000Z"
}
```

## Pricing (Pay-Per-Event)

- **Billable event**: `job-delivered` — recommended **`$0.0015` per delivered matching job (`$1.50 / 1,000` jobs)**
- **Failed companies / empty runs / filtered-out jobs / already-seen jobs**: **`$0.00`**

## Run Summary (`OUTPUT` Record)

Every run writes an `OUTPUT` JSON summary in the default Key-Value Store containing `companiesOk`, `companiesFailed`, `totalFetched`, `totalMatched`, `totalNew`, `totalDelivered`, `totalCharged`, `webhookStatus`, `perCompany`, and `errors` — so Clay/n8n workflows can distinguish an empty delta from an invalid slug.
