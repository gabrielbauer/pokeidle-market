// Shared namespace, settings, helpers. Runs in the page (MAIN world) at document_start.
(function () {
  'use strict';
  const KEY = Symbol.for('pid');
  if (globalThis[KEY]) return;
  const PID = (globalThis[KEY] = {});

  const DEFAULTS = {
    autoScan: true,
    intervalMin: 7,
    delayMs: 450,            // between our requests (+ jitter)
    jitterMs: 200,
    timeoutMs: 10000,
    retries: 2,
    pokemonMoedas: ['gold', 'orb'],
    scanItems: true,
    scanHistory: true,          // the game's global price table (real completed sales)
    historyPagesBackfill: 150,  // first runs: walk back this many pages per type per scan
    historyPagesIncremental: 20,
    gemFeePct: 15,              // market fee when selling for gems (the game uses bands; adjust if needed)
    goldFeePct: 15,
    myNicks: '',                // extra nicks of your own accounts (comma separated), left out of the stone order books
    maxPages: 800,
    // valuation
    minDeal: 15,
    maxDeal: 60,             // deals bigger than this are flagged 'check' (likely a valuation gap)             // % below fair value to count as a good deal
    minComps: 5,             // comparable listings needed before a deal % is shown
    parkedFactor: 5,         // asks above N x the group's lower quartile are ignored
    salesWindowDays: 14,
    notaWindow: 0.35,        // sales within +-this nota count as comparable
    minSales: 3,
    salesHalfLifeH: 4,       // comparable sales: weight halves every N hours (prices drift within a day)
    modelHalfLifeH: 6,       // sales model intercepts: same idea
    commodityNota: 3.7,      // below this nota (level <= 250, not shiny) a Pokémon trades at the market floor
    floorHours: 3,
    speciesFloorMin: 5,      // common Pokémon: the species' own common sales of 24 h are used from this many on
    notaAdjust: 0.6,         // comparables: share of the nota slope applied when moving them to this Pokémon's nota           // the floor is the median commodity sale of the last N hours
    freeLevel: 250,
    fairQuantile: 0.2,       // where the species' price curve sits among its listings (low = cheap asks define value)          // levels up to this count as equal
    neighbours: 8,           // similar listings used for the 'median of similar' estimate
    // shared database (local server, one for every browser profile)
    serverUrl: 'http://127.0.0.1:47321',
    useServer: true,
    scanWhenServerDown: true, // without the server each profile scans on its own
    // debug
    logAll: false,           // debug only: catalog every frame type (with samples), not only market frames
    ignoreTypes: ['ping', 'pong', 'batalha'],
  };
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('pid.settings') || '{}'); } catch { /* blocked */ }
  PID.DEFAULTS = DEFAULTS;
  PID.settings = { ...DEFAULTS, ...saved };
  // saveSettings stores the whole object, so saved values outlive changed defaults: migrate by version.
  const SETTINGS_VERSION = 2;
  if ((saved.settingsVersion ?? 1) < SETTINGS_VERSION) {
    PID.settings.logAll = false; // v2: the frame catalog is debug-only (it parsed every WebSocket frame)
    PID.settings.settingsVersion = SETTINGS_VERSION;
    try { localStorage.setItem('pid.settings', JSON.stringify(PID.settings)); } catch { /* ignore */ }
  }
  PID.saveSettings = (patch) => {
    Object.assign(PID.settings, patch);
    try { localStorage.setItem('pid.settings', JSON.stringify(PID.settings)); } catch { /* ignore */ }
    PID.bump();
  };

  // ---------- change notification (debounced)
  // PID.version     : data changed (listings, events, settings). Valuation caches key on it.
  // PID.viewVersion : something to redraw. Also bumped by PID.emitUi() (e.g. background deals finished),
  //                   which must NOT count as a data change or it would retrigger the work it reports.
  // Listeners: PID.subscribe(fn, { label, ui }). UI listeners are skipped while the tab is hidden; one
  // flush runs when it becomes visible again. Each listener is timed; slow ones are reported.
  const listeners = [];
  const DEBOUNCE_MS = 1000;
  let timer = null, skippedUi = false;
  PID.version = 0;
  PID.viewVersion = 0;
  PID.subscribe = (fn, opts) => {
    const o = typeof opts === 'string' ? { label: opts } : (opts || {});
    const l = { fn, label: o.label || fn.name || 'listener', ui: !!o.ui }; // label may be a function (current state)
    listeners.push(l);
    return () => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
  };
  function flush() {
    timer = null;
    const hidden = document.hidden;
    for (const l of listeners) {
      if (l.ui && hidden) { skippedUi = true; continue; }
      const t0 = performance.now();
      try { l.fn(); } catch (e) { console.warn('[pid]', l.label, e); }
      const ms = performance.now() - t0;
      if (ms > 50) console.warn('[pid] slow listener', Math.round(ms), typeof l.label === 'function' ? l.label() : l.label);
    }
  }
  const schedule = () => { if (!timer) timer = setTimeout(flush, DEBOUNCE_MS); };
  PID.bump = () => { PID.version++; PID.viewVersion++; schedule(); };
  PID.emitUi = () => { PID.viewVersion++; schedule(); };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && skippedUi) { skippedUi = false; schedule(); }
  });
  // Yield to the main thread between chunks of work.
  PID.yieldNow = () => (globalThis.scheduler?.yield ? globalThis.scheduler.yield() : new Promise((r) => setTimeout(r, 0)));

  // Stable identity of an event, the same in every profile, so duplicates collapse on the server.
  PID.eventKey = (e) => {
    if (e.type === 'edit') return `edit|${e.id}|${e.old}|${e.price}|${e.newMoeda || e.moeda}`;
    if (e.type === 'partial') return `partial|${e.id}|${e.left}|${e.qty}`;
    return `close|${e.id}`; // gone / expired / cancelled, later relist / reappeared
  };

  // Coin balance shown by the game (market wallet #cm-gold), remembered for when the market is closed.
  PID.balance = () => {
    const el = document.getElementById('cm-gold');
    const v = el ? Number(el.textContent.replace(/\D/g, '')) : NaN;
    if (Number.isFinite(v) && v > 0) { try { localStorage.setItem('pid.gold', JSON.stringify({ v, at: Date.now() })); } catch { /* ignore */ } return { gold: v, at: Date.now(), live: true }; }
    try { const o = JSON.parse(localStorage.getItem('pid.gold')); if (o) return { gold: o.v, at: o.at, live: false }; } catch { /* ignore */ }
    return null;
  };

  // Your own game nicks: this profile's, the ones every profile reported to the shared server, and the setting.
  PID.myNicks = () => {
    const out = new Set();
    if (PID.state?.nick) out.add(PID.state.nick.toLowerCase());
    for (const n of PID.syncState?.nicks || []) out.add(String(n).toLowerCase());
    for (const n of String(PID.settings.myNicks || '').split(',')) if (n.trim()) out.add(n.trim().toLowerCase());
    return out;
  };

  // ---------- helpers
  const U = (PID.util = {});
  U.num = (v) => {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  U.sorted = (a) => [...a].sort((x, y) => x - y);
  U.quantile = (sorted, q) => {
    if (!sorted.length) return null;
    const p = (sorted.length - 1) * q, lo = Math.floor(p), hi = Math.ceil(p);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (p - lo);
  };
  U.median = (arr) => U.quantile(U.sorted(arr), 0.5);
  U.weightedMedian = (pairs) => { // [[value, weight]]
    const s = pairs.filter(([v, w]) => Number.isFinite(v) && w > 0).sort((a, b) => a[0] - b[0]);
    const tot = s.reduce((a, [, w]) => a + w, 0);
    let acc = 0;
    for (const [v, w] of s) { acc += w; if (acc >= tot / 2) return v; }
    return null;
  };
  U.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  U.short = (n) => {
    if (n == null || !Number.isFinite(n)) return '–';
    const a = Math.abs(n);
    const f = (x, d) => String(+x.toFixed(d));
    if (a >= 1e9) return f(n / 1e9, a >= 1e10 ? 1 : 2) + 'B';
    if (a >= 1e6) return f(n / 1e6, a >= 1e7 ? 0 : 1) + 'M';
    if (a >= 1e3) return f(n / 1e3, 0) + 'k';
    return f(n, a < 10 ? 1 : 0);
  };
  // The game's own coin/gem icons (served by pokeidle.io).
  U.ICON = { gold: '/assets/site/assets/ui/moeda-ouro.png', orb: '/img/moeda-gema.png' };
  U.icon = (moeda, px = 14) => (moeda === 'orb' || moeda === 'gold' ? `<img src="${U.ICON[moeda]}" alt="${moeda === 'orb' ? 'gemas' : 'coins'}" style="width:${px}px;height:${px}px;vertical-align:-2px;image-rendering:pixelated;margin:0 2px">` : '');
  // exact amount (stones compete coin by coin): 41.126 instead of 41k
  U.exact = (n, moeda, px) => (n == null || !Number.isFinite(n) ? '–' : Math.round(n).toLocaleString('pt-BR') + (moeda ? U.icon(moeda, px) : ''));
  U.money = (n, moeda, px) => (n == null || !Number.isFinite(n) ? '–' : U.short(n) + (moeda ? U.icon(moeda, px) : ''));
  U.pct = (x) => (x == null || !Number.isFinite(x) ? '–' : Math.round(x * 100) + '%');
  U.ago = (t) => {
    if (!t) return 'never';
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 90) return s + 's ago';
    if (s < 5400) return Math.round(s / 60) + ' min ago';
    if (s < 172800) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  };
  U.download = (name, text, type = 'application/json') => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  // Timer that isn't throttled in background tabs (Worker), with a setTimeout safety net.
  U.sleep = (() => {
    let worker = null, n = 0;
    const waiters = new Map();
    try {
      const src = 'onmessage=e=>setTimeout(()=>postMessage(e.data.id),e.data.ms)';
      worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      worker.onmessage = (e) => { const r = waiters.get(e.data); if (r) { waiters.delete(e.data); r(); } };
      worker.onerror = () => { worker = null; };
    } catch { worker = null; }
    return (ms) => new Promise((resolve) => {
      let done = false;
      const fin = () => { if (!done) { done = true; resolve(); } };
      if (worker) { const id = ++n; waiters.set(id, fin); worker.postMessage({ id, ms }); }
      setTimeout(fin, ms + (worker ? 3000 : 0));
    });
  })();

  // Repeating timer for data work (persist, server sync, scanner lease, scan scheduling). Uses the Worker
  // timer, so a hidden tab isn't throttled to once a minute: the scanner's lease (60 s) stays renewed.
  PID.every = (ms, fn) => {
    (async () => { for (;;) { await U.sleep(ms); try { await fn(); } catch (e) { console.warn('[pid]', e); } } })();
  };
})();
