// Sync with the shared local database server (server/pid_server.py), used by every browser profile.
//  - push: local changes -> POST /ingest (kept in an IndexedDB outbox while the server is down)
//  - pull: GET /changes?since=seq every 15 s -> merged into memory and the local cache
//  - lease: only the profile holding the scanner lease runs automatic scans
//  - first contact: this profile's existing local data is uploaded once
(function () {
  'use strict';
  const PID = globalThis[Symbol.for('pid')];
  const U = PID.util, S = PID.state;

  let clientId = null;
  try { clientId = localStorage.getItem('pid.client'); if (!clientId) { clientId = Math.random().toString(36).slice(2, 10); localStorage.setItem('pid.client', clientId); } } catch { clientId = Math.random().toString(36).slice(2, 10); }
  const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };

  const st = (PID.syncState = {
    client: clientId, connected: false, lastOk: 0, lastError: null, seq: lsGet('pid.seq', 0),
    lease: { granted: false, nick: null, holder: null }, outbox: 0, uploading: null, counts: null, nicks: lsGet('pid.nicks', []),
  });

  // ---------- transport: page -> bridge.js (isolated world) -> bg.js -> localhost
  let n = 0;
  const waiting = new Map();
  addEventListener('message', (ev) => {
    const m = ev.data;
    if (ev.source !== window || !m || m.__pid !== 'res') return;
    const w = waiting.get(m.id);
    if (w) { waiting.delete(m.id); m.ok ? w.resolve(m.data) : w.reject(new Error(m.error || 'failed')); }
  });
  function call(path, method = 'GET', body) {
    const id = 'r' + ++n;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      postMessage({ __pid: 'req', id, url: PID.settings.serverUrl.replace(/\/$/, '') + path, method, body }, location.origin);
      U.sleep(30000).then(() => { if (waiting.delete(id)) reject(new Error('server timeout')); });
    });
  }
  const ok = () => { st.connected = true; st.lastOk = Date.now(); st.lastError = null; };
  const fail = (e) => {
    if (st.connected) PID.bump();
    st.connected = false; st.lastError = e.message;
    // The extension was reloaded (update) but this page still has the old bridge: reload the page once.
    if (/sendMessage|context invalidated|runtime/i.test(e.message)) {
      let last = 0;
      try { last = Number(sessionStorage.getItem('pid.orphanReload')) || 0; } catch { /* ignore */ }
      if (Date.now() - last > 10 * 60000) {
        try { sessionStorage.setItem('pid.orphanReload', String(Date.now())); } catch { /* ignore */ }
        st.lastError = 'extension was updated: reloading the page';
        PID.bump();
        setTimeout(() => location.reload(), 1500);
      }
    }
  };

  // ---------- push
  const empty = (b) => !['listings', 'events', 'medias', 'items', 'auctions'].some((k) => b[k]?.length);
  // Large batches (a whole scan's listings) are sent in pieces: each postMessage structured-clones its
  // payload on the main thread, so one 24k-listing message would block the page for seconds.
  function pieces(batch, size = 500) {
    const out = [];
    for (const k of ['listings', 'events', 'medias', 'items', 'auctions']) {
      const a = batch[k] || [];
      for (let i = 0; i < a.length; i += size) out.push({ [k]: a.slice(i, i + size) });
    }
    return out;
  }
  async function push(batch) {
    if (empty(batch) || !PID.settings.useServer) return;
    const parts = pieces(batch);
    for (let i = 0; i < parts.length; i++) {
      if (i) await PID.yieldNow();
      try { await call('/ingest', 'POST', { client: clientId, ...parts[i] }); ok(); } catch (e) {
        fail(e);
        // keep the rest for later, in one outbox entry
        const rest = {};
        for (const p of parts.slice(i)) for (const [k, v] of Object.entries(p)) (rest[k] = rest[k] || []).push(...v);
        try { await PID.db.putMany('outbox', [{ at: Date.now(), batch: rest }]); st.outbox++; } catch { /* ignore */ }
        return;
      }
    }
  }
  async function drainOutbox() {
    const items = await PID.db.getAll('outbox');
    st.outbox = items.length;
    for (const it of items) {
      for (const p of pieces(it.batch)) { await call('/ingest', 'POST', { client: clientId, ...p }); await PID.yieldNow(); }
      await PID.db.del('outbox', [it.k]);
      st.outbox--;
    }
  }

  // ---------- one-time upload of this profile's local history
  async function uploadLocal() {
    const key = 'pid.uploaded:' + PID.settings.serverUrl;
    if (lsGet(key, false)) return;
    st.uploading = 'reading local data';
    PID.bump();
    const stores = ['listings', 'events', 'medias', 'items', 'auctions'];
    for (const s of stores) {
      const all = await PID.db.getAll(s);
      for (let i = 0; i < all.length; i += 2000) {
        st.uploading = `${s} ${Math.min(i + 2000, all.length)}/${all.length}`;
        PID.bump();
        await call('/ingest', 'POST', { client: clientId, [s]: all.slice(i, i + 2000) });
      }
    }
    lsSet(key, true);
    st.uploading = null;
  }

  // ---------- pull
  async function pull() {
    for (let guard = 0; guard < 200; guard++) {
      const ch = await call(`/changes?since=${st.seq}&limit=5000`);
      ok();
      PID.market.mergeRemote(ch);
      st.seq = ch.seq;
      lsSet('pid.seq', st.seq);
      if (!ch.more) break;
    }
  }

  // ---------- lease
  async function lease() {
    const want = PID.settings.autoScan && PID.market.canSend();
    const r = await call('/lease', 'POST', { client: clientId, nick: S.nick || clientId, want });
    ok();
    const changed = r.granted !== st.lease.granted || r.nick !== st.lease.nick;
    st.lease = r;
    // nicks of all your profiles (each reports its own when renewing the lease): remembered locally too
    if (Array.isArray(r.nicks) && r.nicks.length) { st.nicks = r.nicks; lsSet('pid.nicks', r.nicks); }
    if (changed) PID.bump();
  }

  let busy = false, lastCounts = 0;
  async function tick() {
    if (busy || !S.loaded || !PID.settings.useServer) return;
    busy = true;
    try {
      await uploadLocal();
      await lease(); // every tick (15 s): cheap, and a free lease is picked up quickly
      await drainOutbox();
      await pull();
      if (Date.now() - lastCounts > 60000) { lastCounts = Date.now(); st.counts = (await call('/health')).counts; }
    } catch (e) { fail(e); st.uploading = null; } finally { busy = false; }
  }
  PID.every(15000, tick);
  setTimeout(tick, 1500);
  setTimeout(tick, 7500); // right after the game's hello + 6 s, to take a free lease at once

  PID.sync = {
    push, call, tick,
    // Automatic scans: with the server only the lease holder; without it, per setting.
    mayScan() {
      if (!PID.settings.useServer) return true;
      if (st.connected) return !!st.lease.granted;
      if (/sendMessage|context invalidated|runtime/i.test(st.lastError || '')) return false; // stale page, not a server outage
      return PID.settings.scanWhenServerDown;
    },
    async resetAndReupload() { lsSet('pid.uploaded:' + PID.settings.serverUrl, false); st.seq = 0; lsSet('pid.seq', 0); await tick(); },
  };
})();
