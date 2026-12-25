/**
 * Persistent delta state manager for `onlyNewSinceLastRun`.
 * Stores compact arrays of seen job IDs per `ats:slug` key, capped to prevent KV bloat.
 */

const MAX_SEEN_PER_COMPANY = 10_000;

export function stateKeyFor(target) {
  return `${target.ats}:${target.slug}`.toLowerCase();
}

export function sanitizeStoreName(name) {
  const cleaned = String(name || 'ats-hiring-signal-state')
    .trim()
    .replace(/[^a-zA-Z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || 'ats-hiring-signal-state';
}

export class MemoryDeltaStore {
  constructor() {
    this.map = new Map();
  }
  async getSeen(key) {
    return new Set(this.map.get(key) || []);
  }
  async saveSeen(key, idList) {
    this.map.set(key, idList.slice(-MAX_SEEN_PER_COMPANY));
  }
}

export class ApifyKvDeltaStore {
  constructor(kvStore) {
    this.kvStore = kvStore;
  }
  async getSeen(key) {
    const safeKey = `seen-${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const data = await this.kvStore.getValue(safeKey);
    if (Array.isArray(data)) return new Set(data.map(String));
    if (data && Array.isArray(data.ids)) return new Set(data.ids.map(String));
    return new Set();
  }
  async saveSeen(key, idList) {
    const safeKey = `seen-${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const trimmed = Array.from(new Set(idList.map(String))).slice(-MAX_SEEN_PER_COMPANY);
    await this.kvStore.setValue(safeKey, {
      updatedAt: new Date().toISOString(),
      count: trimmed.length,
      ids: trimmed,
    });
  }
}

/**
 * Filter a list of jobs to only unseen job IDs (when `onlyNewSinceLastRun` is true),
 * while returning the updated seen ID list to persist after a successful run.
 */
export function partitionDelta(jobs, seenSet, onlyNewSinceLastRun) {
  const currentIds = jobs.map((j) => String(j.jobId));
  const mergedSeen = [...seenSet, ...currentIds];
  const annotated = jobs.map((j) => ({
    ...j,
    isNew: !seenSet.has(String(j.jobId)),
  }));
  const selected = onlyNewSinceLastRun ? annotated.filter((j) => j.isNew) : annotated;
  return { selected, mergedSeen };
}
