'use strict';
// Merging two copies of the roadmap (this PC vs. the cloud, or the UI vs. the
// main process). Every category, project and item carries `_m`, the time it was
// last changed, and deletions leave a tombstone in `deleted` ({ id: time }).
// For each record the newer change wins; a deletion wins over any edit made
// before it. The merge is order-independent, so syncing repeatedly is safe.

const TOMBSTONE_TTL_MS = 180 * 864e5;
const COLLECTIONS = ['categories', 'projects', 'items'];

function mergeStates(a, b, { now = Date.now() } = {}) {
  // `b` wins exact ties and supplies the settings (callers pass the local copy as `b`).
  const deleted = { ...(a.deleted || {}) };
  for (const [id, at] of Object.entries(b.deleted || {})) {
    if (!deleted[id] || at > deleted[id]) deleted[id] = at;
  }

  const out = { version: 1, settings: b.settings || a.settings, deleted };
  for (const key of COLLECTIONS) {
    const map = new Map();
    for (const e of a[key] || []) map.set(e.id, e);
    for (const e of b[key] || []) {
      const prev = map.get(e.id);
      if (!prev || (e._m || '') >= (prev._m || '')) map.set(e.id, e);
    }
    out[key] = [];
    for (const e of map.values()) {
      const gone = deleted[e.id];
      if (gone && gone >= (e._m || '')) continue;
      if (gone) delete deleted[e.id]; // edited (or restored) after it was deleted
      out[key].push(e);
    }
  }

  const cutoff = new Date(now - TOMBSTONE_TTL_MS).toISOString();
  for (const [id, at] of Object.entries(deleted)) if (at < cutoff) delete deleted[id];
  return out;
}

// The part of the state that syncs between computers (settings stay per-PC).
function syncPayload(state) {
  return { version: 1, categories: state.categories, projects: state.projects, items: state.items, deleted: state.deleted };
}

// Stable comparison of the synced part of two states.
function sameContent(a, b) {
  const key = (s) => {
    const sorted = (list) => [...(list || [])].sort((x, y) => (x.id < y.id ? -1 : 1));
    const del = Object.keys(s.deleted || {}).sort().map((k) => [k, s.deleted[k]]);
    return JSON.stringify([sorted(s.categories), sorted(s.projects), sorted(s.items), del]);
  };
  return key(a) === key(b);
}

module.exports = { mergeStates, syncPayload, sameContent };
