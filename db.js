// IndexedDB storage (page origin, own database). Falls back to memory-only if IndexedDB is blocked.
//   listings : every listing ever seen, latest state  (key id; index status)
//   events   : inferred history (gone/expired/cancelled/relist/edit/partial)  (key uk = PID.eventKey; index ts)
//   outbox   : batches waiting for the shared server
//   medias   : item 7-day average snapshots, stored only when they change  (key [itemId, ts])
//   items    : itemId -> {nome, icone, categoria}
//   auctions : banned-account auctions, latest state
(function () {
  'use strict';
  const PID = globalThis[Symbol.for('pid')];
  const NAME = 'pid-market', VER = 2;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve) => {
      let req;
      try { req = indexedDB.open(NAME, VER); } catch (e) { console.warn('[pid] IndexedDB unavailable', e); return resolve(null); }
      req.onupgradeneeded = (ev) => {
        const db = req.result, tx = req.transaction;
        if (ev.oldVersion < 1) {
          const l = db.createObjectStore('listings', { keyPath: 'id' });
          l.createIndex('status', 'status');
          db.createObjectStore('medias', { keyPath: ['itemId', 'ts'] });
          db.createObjectStore('items', { keyPath: 'itemId' });
          db.createObjectStore('auctions', { keyPath: 'id' });
        }
        // v2: events keyed by a stable key (shared across profiles) + an outbox for the server
        const mkEvents = () => { const e = db.createObjectStore('events', { keyPath: 'uk' }); e.createIndex('ts', 'ts'); return e; };
        if (ev.oldVersion < 2) {
          db.createObjectStore('outbox', { keyPath: 'k', autoIncrement: true });
          if (db.objectStoreNames.contains('events')) {
            tx.objectStore('events').getAll().onsuccess = (g) => {
              const old = g.target.result || [];
              db.deleteObjectStore('events');
              const e = mkEvents();
              for (const o of old) { delete o.eid; o.uk = PID.eventKey(o); e.put(o); }
            };
          } else mkEvents();
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { console.warn('[pid] IndexedDB open failed', req.error); resolve(null); };
      req.onblocked = () => console.warn('[pid] IndexedDB blocked by another tab');
    });
    return dbp;
  }

  const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

  async function tx(store, mode, fn) {
    const db = await open();
    if (!db) return null;
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      let out;
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
      out = fn(t.objectStore(store));
    });
  }

  PID.db = {
    open,
    async available() { return !!(await open()); },
    async getAll(store, index, query) {
      const db = await open();
      if (!db) return [];
      const s = db.transaction(store, 'readonly').objectStore(store);
      return wrap(index ? s.index(index).getAll(query) : s.getAll(query));
    },
    // Structured-cloning thousands of listings in one transaction blocks the page for seconds:
    // write in chunks and yield to the main thread between them.
    async putMany(store, arr) {
      for (let i = 0; i < arr.length; i += 100) {
        if (i) await PID.yieldNow();
        await tx(store, 'readwrite', (s) => { for (let j = i; j < Math.min(i + 100, arr.length); j++) s.put(arr[j]); });
      }
    },
    // Adds and writes the generated key back on each object (so it can be updated later).
    async addMany(store, arr) {
      if (!arr.length) return;
      await tx(store, 'readwrite', (s) => { for (const o of arr) { const r = s.add(o); r.onsuccess = () => { o.eid = r.result; }; } });
    },
    async count(store) {
      const db = await open();
      if (!db) return 0;
      return wrap(db.transaction(store, 'readonly').objectStore(store).count());
    },
    del(store, keys) { return tx(store, 'readwrite', (s) => { for (const k of keys) s.delete(k); }); },
    clear(store) { return tx(store, 'readwrite', (s) => s.clear()); },
    async since(store, index, ts) {
      const db = await open();
      if (!db) return [];
      return wrap(db.transaction(store, 'readonly').objectStore(store).index(index).getAll(IDBKeyRange.lowerBound(ts)));
    },
  };
})();
