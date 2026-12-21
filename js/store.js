/* Settings and marks in localStorage; games and replays in IndexedDB. Both work as "empty" when the browser blocks them. */
export const settings = { get: (k, d) => { try { const v = localStorage.getItem('climb2.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('climb2.' + k, JSON.stringify(v)); } catch { /* private mode */ } } };
const db = new Promise(res => { try { const q = indexedDB.open('climb2', 1); q.onupgradeneeded = () => q.result.createObjectStore('kv'); q.onsuccess = () => res(q.result); q.onerror = () => res(null); } catch { res(null); } });
const run = async (mode, fn) => { const d = await db; if (!d) return undefined; return new Promise(res => { const q = fn(d.transaction('kv', mode).objectStore('kv')); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); }); };
export const cache = { get: k => run('readonly', s => s.get(k)), set: (k, v) => run('readwrite', s => s.put(v, k)) };
