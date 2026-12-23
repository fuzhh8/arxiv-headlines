import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const MAX_SAVED_PAPERS = 5000;
const MAX_FOLLOWS = 300;

function hashSyncCode(syncCode) {
  return createHash('sha256').update(String(syncCode)).digest('hex');
}

function stateObjectKey(syncCode) {
  return `user-state/${hashSyncCode(syncCode)}.json`;
}

function normalisePaperId(value) {
  const id = String(value || '').trim().replace(/v\d+$/i, '');
  return /^\d{4}\.\d{4,5}$|^[a-z-]+(?:\.[A-Z]+)?\/\d{7}$/i.test(id) ? id : '';
}

const CLOCK_SKEW_MS = 5 * 60 * 1000;

// Clocks record when each paper was last added or removed. An ID with a clock
// but no entry is a deletion, which lets it win over another device's old copy.
function validateClock(input) {
  const limit = Date.now() + CLOCK_SKEW_MS;
  return Object.fromEntries(Object.entries(input || {})
    .map(([id, time]) => [normalisePaperId(id), Math.min(Number(time), limit)])
    .filter(([id, time]) => id && Number.isFinite(time) && time > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_SAVED_PAPERS * 2));
}

function validateFollows(input) {
  const limit = Date.now() + CLOCK_SKEW_MS;
  return Object.fromEntries(Object.entries(input && typeof input === 'object' ? input : {})
    .map(([text, time]) => [text.replace(/\s+/g, ' ').trim(), Math.max(-limit, Math.min(Number(time), limit))])
    .filter(([text, time]) => text.length >= 2 && text.length <= 80 && Number.isFinite(time) && time !== 0)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, MAX_FOLLOWS));
}

// Keep in step with mergeSyncStates() in index.html.
export function mergeUserStates(left, right) {
  const merged = { favorites: [], readingStates: {}, favoriteClock: {}, readingClock: {}, follows: {} };
  const sides = [left, right].map(state => ({
    favorites: new Set(state?.favorites || []),
    readingStates: state?.readingStates || {},
    favoriteClock: state?.favoriteClock || {},
    readingClock: state?.readingClock || {},
    follows: state?.follows || {}
  }));
  const [a, b] = sides;

  for (const id of new Set(sides.flatMap(side => [...side.favorites, ...Object.keys(side.favoriteClock)]))) {
    const ta = a.favoriteClock[id] || 0;
    const tb = b.favoriteClock[id] || 0;
    const keep = ta === tb ? a.favorites.has(id) || b.favorites.has(id) : (ta > tb ? a : b).favorites.has(id);
    if (keep) merged.favorites.push(id);
    if (ta || tb) merged.favoriteClock[id] = Math.max(ta, tb);
  }
  for (const id of new Set(sides.flatMap(side => [...Object.keys(side.readingStates), ...Object.keys(side.readingClock)]))) {
    const ta = a.readingClock[id] || 0;
    const tb = b.readingClock[id] || 0;
    const values = [a.readingStates[id], b.readingStates[id]];
    const state = ta === tb
      ? (values.includes('read') ? 'read' : values[0] || values[1])
      : (ta > tb ? values[0] : values[1]);
    if (state) merged.readingStates[id] = state;
    if (ta || tb) merged.readingClock[id] = Math.max(ta, tb);
  }
  // Followed topics: the time each was last changed, negative once removed.
  for (const side of sides) {
    for (const [text, time] of Object.entries(side.follows)) {
      const known = merged.follows[text] || 0;
      if (Math.abs(time) > Math.abs(known) || (time === -known && time > 0)) merged.follows[text] = time;
    }
  }
  return merged;
}

export function validateUserState(input) {
  const favorites = [...new Set(
    (Array.isArray(input?.favorites) ? input.favorites : [])
      .map(normalisePaperId)
      .filter(Boolean)
  )].slice(0, MAX_SAVED_PAPERS);

  const readingStates = {};
  for (const [rawId, state] of Object.entries(input?.readingStates || {})) {
    const id = normalisePaperId(rawId);
    if (id && (state === 'queue' || state === 'read')) readingStates[id] = state;
    if (Object.keys(readingStates).length >= MAX_SAVED_PAPERS) break;
  }

  return {
    schemaVersion: 1,
    favorites,
    readingStates,
    favoriteClock: validateClock(input?.favoriteClock),
    readingClock: validateClock(input?.readingClock),
    follows: validateFollows(input?.follows)
  };
}

export function createUserStore({ root, cacheStore }) {
  const localRoot = join(root, '.private-state');
  const remoteEnabled = cacheStore?.enabled &&
    typeof cacheStore.readObject === 'function' &&
    typeof cacheStore.writeObject === 'function';

  // Serialise read-merge-write per sync code so simultaneous saves both survive.
  const saving = new Map();

  async function readLocal(key) {
    try {
      return JSON.parse(await readFile(join(localRoot, `${key}.json`), 'utf8'));
    } catch (_) {
      return null;
    }
  }

  async function writeLocal(key, value) {
    const path = join(localRoot, `${key}.json`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(value), 'utf8');
  }

  return {
    kind: remoteEnabled ? 's3' : 'filesystem',
    durable: remoteEnabled,

    async loadState(syncCode) {
      const key = stateObjectKey(syncCode);
      const value = remoteEnabled ? await cacheStore.readObject(key) : await readLocal(key);
      if (!value) return null;
      return { ...validateUserState(value), updatedAt: value.updatedAt || null };
    },

    async saveState(syncCode, state) {
      const key = stateObjectKey(syncCode);
      const task = (saving.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
        const stored = remoteEnabled ? await cacheStore.readObject(key) : await readLocal(key);
        const merged = mergeUserStates(stored ? validateUserState(stored) : null, validateUserState(state));
        const value = { ...validateUserState(merged), updatedAt: new Date().toISOString() };
        if (remoteEnabled) await cacheStore.writeObject(key, value);
        else await writeLocal(key, value);
        return value;
      });
      saving.set(key, task);
      try {
        return await task;
      } finally {
        if (saving.get(key) === task) saving.delete(key);
      }
    },
  };
}
