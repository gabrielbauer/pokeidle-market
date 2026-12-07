// Valuation (v1, explainable). Two estimates per currency, combined conservatively:
//   ask   = the cheapest realistic listing that is at least as good (same species/variant + shiny,
//           nota >= and level >=). Nobody should pay more than that for an equal Pokémon.
//   sales = median of inferred sales (listings that vanished before expiring, not relisted) with a
//           similar nota and level over the last N days.
//   fair  = min(sales, ask) when both exist, else whichever exists. When the other currency has data
//           and this one has none, a converted value is offered (labelled "conv").
(function () {
  'use strict';
  const PID = globalThis[Symbol.for('pid')];
  const U = PID.util;
  const S = PID.state;
  const DAY = 86400000;
  // 'sale' = confirmed by the game's price table. Inferred sales ('gone' / 'partial') were checked against it:
// only ~55% of 'gone' were real sales, so they are used only when the price table is switched off.
const SALE_TYPES_ALL = new Set(['sale', 'gone', 'partial']), SALE_TYPES_REAL = new Set(['sale']);
const saleTypes = () => (PID.settings.scanHistory ? SALE_TYPES_REAL : SALE_TYPES_ALL);
  const FALLBACK_RATE = 5.1e6;

  let cache = { v: -1, at: 0, idx: null };

  // ---------------------------------------------------------------- incremental index
  // Rebuilt at most every 2 s while data streams in, but only groups whose listings changed are
  // recomputed: each group carries a cheap signature (count + hash of id/price/nota/level + settings).
  const groupCache = new Map(); // gk -> group
  const h32 = (x) => Math.imul((Math.round(x) % 2147483647) | 0, 2654435761) >>> 0;
  const settingsKey = () => { const st = PID.settings; return [st.parkedFactor, st.fairQuantile, st.freeLevel, st.minComps, st.minSales, st.notaWindow, st.neighbours, st.salesWindowDays, st.maxDeal, st.scanHistory, st.salesHalfLifeH, st.modelHalfLifeH, st.commodityNota, st.floorHours].join(','); };

  // A generator so the same code runs either in one go (index(), for synchronous callers) or in
  // ~25 ms slices that yield to the page (indexAsync(), used by the background refresh).
  function* buildGen() {
    const st = PID.settings, skey = settingsKey();
    let t0 = performance.now();
    const tick = () => performance.now() - t0 > 25;
    const tmp = new Map(), itemsOpen = new Map(), byPid = new Map();
    let n = 0;
    for (const r of S.open.values()) {
      if ((++n & 2047) === 0 && tick()) { yield; t0 = performance.now(); }
      if (!(r.price > 0)) continue;
      let t = tmp.get(r.gk);
      if (!t) tmp.set(r.gk, (t = { all: [], h: 0 }));
      t.all.push(r);
      t.h = (t.h + h32(r.id) + 3 * h32(r.price) + 5 * h32((r.f.nota ?? 0) * 1000) + 7 * h32(r.f.lv ?? 0)) % 4294967296;
      if (r.kind === 'pokemon' && r.f.pid != null) byPid.set(r.f.pid, r);
      if (r.kind === 'item') {
        let it = itemsOpen.get(r.f.itemId);
        if (!it) itemsOpen.set(r.f.itemId, (it = { gold: [], orb: [] }));
        it[r.moeda]?.push(r);
      }
    }
    for (const it of itemsOpen.values()) { it.gold.sort((x, y) => x.price - y.price); it.orb.sort((x, y) => x.price - y.price); }
    const groups = new Map();
    for (const [gk, t] of tmp) {
      const sig = `${t.all.length}:${t.h}:${skey}`;
      let g = groupCache.get(gk);
      if (!g || g.sig !== sig) {
        g = { sig, all: t.all, list: [], cap: Infinity };
        const prices = U.sorted(g.all.map((r) => r.price));
        g.lowQ = U.quantile(prices, 0.25);
        g.med = U.quantile(prices, 0.5);
        g.cap = prices.length >= 4 ? st.parkedFactor * g.lowQ : Infinity;
        // absurdly low for its group (e.g. a gem price inside the coin market): never a reference
        g.floor = prices.length >= 4 ? g.med / 200 : 0;
        g.list = g.all.filter((r) => r.price <= g.cap && r.price >= g.floor).sort((a, b) => (b.f.nota ?? -1) - (a.f.nota ?? -1));
        g.lve = g.list.map((r) => lvEff(r.f.lv)); // effective level, aligned with g.list
        g.lnl = g.lve.map((x) => Math.log(x));
        g.min = g.list.length ? Math.min(...g.list.map((r) => r.price)) : prices[0];
        groupCache.set(gk, g);
      }
      groups.set(gk, g);
      if (tick()) { yield; t0 = performance.now(); }
    }
    for (const gk of groupCache.keys()) if (!groups.has(gk)) groupCache.delete(gk);
    const since = clock() - st.salesWindowDays * DAY;
    const sales = new Map(), salesSig = new Map(), itemSales = [];
    let realSales = 0;
    yield; t0 = performance.now();
    for (const e of S.events) {
      if (e.type === 'sale' && e.ts >= clock() - 30 * DAY) realSales++;
      if (e.ts < since || !saleTypes().has(e.type) || !(e.price > 0) || e.stack) continue;
      if (e.kind === 'item') { itemSales.push(e); continue; }
      const g = groups.get(e.gk);
      if (g && (e.price < g.floor || e.price > g.cap)) continue; // mislabelled currency or troll price
      let a = sales.get(e.gk);
      if (!a) sales.set(e.gk, (a = []));
      a.push(e);
      salesSig.set(e.gk, ((salesSig.get(e.gk) || 0) + h32(e.ts) + 3 * h32(e.price)) % 4294967296);
    }
    yield; t0 = performance.now();
    // item sales by item + currency (rows of the price table carry only the item's name: resolve it once)
    const byName = new Map([...S.items.values()].map((i) => [String(i.nome).toLowerCase(), i.itemId]));
    const itemSalesBy = new Map();
    for (const e of itemSales) {
      const id = e.f.itemId ?? byName.get(String(e.f.nome).toLowerCase());
      if (id == null) continue;
      const k = id + '|' + e.moeda;
      let a = itemSalesBy.get(k);
      if (!a) itemSalesBy.set(k, (a = []));
      a.push(e);
    }
    // market-wide commodity floor per currency: median of commodity real sales in the last few hours
    const floorOf = (moeda) => {
      const now = clock(), all = [];
      for (const [gk, a] of sales) if (gk.startsWith(`p|${moeda}|`) && gk.endsWith('|0')) for (const e of a) if (e.type === 'sale' && isCommodity(e.f)) all.push(e);
      for (const h of [st.floorHours, 12, 48]) {
        const w = all.filter((e) => now - e.ts <= h * HOUR).map((e) => e.price);
        if (w.length >= 10) {
          const p = U.sorted(w), med = U.quantile(p, 0.5);
          // rounded, so the value (and every cached commodity group) only moves when the floor moves
          const r = moeda === 'orb' ? Math.max(1, Math.round(med)) : Math.round(med / 1e5) * 1e5;
          return { value: r, n: w.length, hours: h, p25: U.quantile(p, 0.25), p75: U.quantile(p, 0.75) };
        }
      }
      return null;
    };
    const floor = { gold: floorOf('gold'), orb: floorOf('orb') };
    const model = yield* fitModelGen(groups);
    yield;
    const salesModel = fitSalesModel(sales, model);
    salesModel.key += `|floor:${floor.gold?.value}:${floor.orb?.value}`;
    return { groups, sales, salesSig, itemsOpen, itemSales, itemSalesBy, itemMemo: new Map(), byPid, realSales, rate: rate(), model, salesModel, floor, slopeKey: model.key };
  }

  // ---------------------------------------------------------------- price curve
  // ln(price) = a_group + b*nota + c*ln(lvEff/freeLevel)
  // b, c: shared by every species of a currency (pooled within-group regression, outliers trimmed);
  // a_group: a LOW quantile of the group's residuals, because cheap asks sell and expensive ones sit.
  const lnL = (lv) => Math.log(lvEff(lv) / PID.settings.freeLevel);
  function ols2(pts) { // pts: [dx, dl, dy] already demeaned
    let sxx = 0, sll = 0, sxl = 0, sxy = 0, sly = 0;
    for (const [x, l, y] of pts) { sxx += x * x; sll += l * l; sxl += x * l; sxy += x * y; sly += l * y; }
    const det = sxx * sll - sxl * sxl;
    if (Math.abs(det) < 1e-9) return { b: sxx > 1e-9 ? sxy / sxx : 0, c: 0 };
    return { b: (sxy * sll - sly * sxl) / det, c: (sly * sxx - sxy * sxl) / det };
  }
  let slopeCache = { at: 0, skey: '', slope: null };
  const aCache = new Map(); // gk -> { key, val }
  function* fitSlopesGen(groups) {
    const slope = {};
    let t0 = performance.now();
    for (const moeda of ['gold', 'orb']) {
      let pts = [];
      for (const [gk, g] of groups) {
        if (performance.now() - t0 > 25) { yield; t0 = performance.now(); }
        if (!gk.startsWith(`p|${moeda}|`) || g.list.length < 6) continue;
        const xs = g.list.filter((r) => r.f.nota != null);
        if (xs.length < 6) continue;
        const v = xs.map((r) => [r.f.nota, lnL(r.f.lv), Math.log(r.price)]);
        const m = [0, 1, 2].map((i) => v.reduce((a, p) => a + p[i], 0) / v.length);
        for (const p of v) pts.push([p[0] - m[0], p[1] - m[1], p[2] - m[2]]);
      }
      let fit = { b: 0, c: 0 };
      for (let it = 0; it < 3 && pts.length >= 20; it++) {
        fit = ols2(pts);
        const res = pts.map(([x, l, y]) => Math.abs(y - fit.b * x - fit.c * l));
        const cut = 2.5 * (U.median(res) || 1);
        pts = pts.filter((p, i) => res[i] <= cut);
        yield; t0 = performance.now();
      }
      // rounded, so tiny refits don't invalidate every group's cached values
      fit.b = Math.round(Math.min(Math.max(fit.b, 0), 12) * 1000) / 1000; // better nota / level is never worth less
      fit.c = Math.round(Math.min(Math.max(fit.c, 0), 3) * 1000) / 1000;
      slope[moeda] = { ...fit, n: pts.length };
    }
    return slope;
  }
  function* fitModelGen(groups) {
    const st = PID.settings, skey = settingsKey();
    let t0 = performance.now();
    // the slopes describe the whole market and barely move: refit at most once a minute
    if (!slopeCache.slope || slopeCache.skey !== skey || Date.now() - slopeCache.at > 60000) { slopeCache = { at: Date.now(), skey, slope: yield* fitSlopesGen(groups) }; yield; t0 = performance.now(); }
    const slope = slopeCache.slope;
    const key = ['gold', 'orb'].map((m) => `${slope[m].b},${slope[m].c}`).join('|');
    const out = { slope, a: new Map(), key };
    for (const [gk, g] of groups) {
      if (!gk.startsWith('p|') || g.list.length < st.minComps) continue;
      const fit = slope[gk.startsWith('p|gold|') ? 'gold' : 'orb'];
      const ck = g.sig + '|' + key;
      let c = aCache.get(gk);
      if (!c || c.key !== ck) {
        const notas = g.list.map((r) => r.f.nota).filter((x) => x != null);
        const nMean = notas.length ? notas.reduce((a, x) => a + x, 0) / notas.length : 0;
        const res = U.sorted(g.list.map((r) => Math.log(r.price) - fit.b * (r.f.nota ?? nMean) - fit.c * lnL(r.f.lv)));
        c = { key: ck, val: { a: U.quantile(res, st.fairQuantile), nMean, n: g.list.length } };
        aCache.set(gk, c);
        if (performance.now() - t0 > 25) { yield; t0 = performance.now(); }
      }
      out.a.set(gk, c.val);
    }
    for (const gk of aCache.keys()) if (!groups.has(gk)) aCache.delete(gk);
    return out;
  }
  // ---------------------------------------------------------------- price model fitted on REAL sales
  // ln(sale price) = A_species + b*nota + c*ln(lvEff/freeLevel), per currency and shiny.
  // Checked on the price table (fit on the first 70% of 2.4k sales, predict the last 30%):
  //   comparable real sales (>= 3)  : covers 64%, typical error x1.22
  //   this model                    : covers 100%, typical error x1.33
  //   comparable, else this model   : covers 100%, typical error x1.28   <- used
  // A_species is the species' median residual, shrunk toward the market-wide one when it has few sales
  // (most common species trade at the same floor: ~25M coins / 4-5 gems).
  const SHRINK_K = 5;
  const HOUR = 3600000;
  const clock = () => PID.val?._now ?? Date.now(); // tests can price 'as of' a past moment
  // weighted quantile of [value, weight] pairs
  const wq = (pairs, q) => {
    const s = pairs.filter(([v, w]) => Number.isFinite(v) && w > 0).sort((a, b) => a[0] - b[0]);
    const tot = s.reduce((a, [, w]) => a + w, 0);
    let acc = 0;
    for (const [v, w] of s) { acc += w; if (acc >= tot * q) return v; }
    return s.length ? s[s.length - 1][0] : null;
  };
  const decay = (ts, now, halfH) => Math.pow(0.5, (now - ts) / (halfH * HOUR));
  // v2.1 commodity tier: common Pokémon trade at one market-wide floor whatever the species
  const isCommodity = (f) => f.nota != null && f.nota < PID.settings.commodityNota && (U.num(f.lv) ?? 100) <= PID.settings.freeLevel && !f.shiny;
  function fitSalesModel(sales, model) {
    const out = { fits: {}, A: new Map(), key: '' };
    const keyParts = [];
    for (const moeda of ['gold', 'orb']) for (const shiny of ['0', '1']) {
      const gks = [...sales.keys()].filter((gk) => gk.startsWith(`p|${moeda}|`) && gk.endsWith('|' + shiny));
      let pts = [];
      for (const gk of gks) {
        const L = sales.get(gk).filter((e) => e.type === 'sale' && e.f.nota != null);
        if (L.length < 4) continue;
        const v = L.map((e) => [e.f.nota, lnL(e.f.lv), Math.log(e.price)]);
        const m = [0, 1, 2].map((i) => v.reduce((a, p) => a + p[i], 0) / v.length);
        for (const p of v) pts.push([p[0] - m[0], p[1] - m[1], p[2] - m[2]]);
      }
      let fit;
      if (pts.length >= 40) {
        fit = ols2(pts);
        const res = pts.map(([x, l, y]) => Math.abs(y - fit.b * x - fit.c * l));
        const cut = 2.5 * (U.median(res) || 1);
        pts = pts.filter((p, i) => res[i] <= cut);
        fit = ols2(pts);
        fit.b = Math.round(Math.min(Math.max(fit.b, 0), 12) * 1000) / 1000;
        fit.c = Math.round(Math.min(Math.max(fit.c, 0), 3) * 1000) / 1000;
      } else {
        const sl = model.slope[moeda] || { b: 1.2, c: 0.8 }; // too few sales: borrow the asks curve's slopes
        fit = { b: sl.b, c: sl.c, borrowed: true };
      }
      const resid = (e) => Math.log(e.price) - fit.b * (e.f.nota ?? 0) - fit.c * lnL(e.f.lv);
      const all = [];
      for (const gk of gks) for (const e of sales.get(gk)) if (e.type === 'sale' && e.f.nota != null) all.push(resid(e));
      if (!all.length) continue;
      const now = clock(), H = PID.settings.modelHalfLifeH;
      const wAll = [];
      for (const gk of gks) for (const e of sales.get(gk)) if (e.type === 'sale' && e.f.nota != null) wAll.push([resid(e), decay(e.ts, now, H)]);
      const aM = wq(wAll, 0.5);
      out.fits[moeda + shiny] = { ...fit, aM, n: all.length };
      keyParts.push(`${moeda}${shiny}:${fit.b},${fit.c},${Math.round(aM * 50)}`);
      for (const gk of gks) {
        const r = sales.get(gk).filter((e) => e.type === 'sale' && e.f.nota != null).map((e) => [resid(e), decay(e.ts, now, H)]);
        if (r.length) { const w = r.reduce((a, x) => a + x[1], 0); out.A.set(gk, { a: (w * wq(r, 0.5) + SHRINK_K * aM) / (w + SHRINK_K), n: r.length }); }
      }
    }
    out.key = keyParts.join('|');
    return out;
  }
  function salesPrediction(idx, gk, moeda, f) {
    const sm = idx.salesModel, fit = sm.fits[moeda + (f.shiny ? '1' : '0')], A = sm.A.get(gk);
    if (!fit || !A || f.nota == null) return null;
    return { value: Math.exp(A.a + fit.b * f.nota + fit.c * lnL(f.lv)), n: A.n };
  }
  function curve(idx, gk, moeda, f) {
    const m = idx.model.a.get(gk), sl = idx.model.slope[moeda];
    if (!m || !sl) return null;
    return Math.exp(m.a + sl.b * (f.nota ?? m.nMean) + sl.c * lnL(f.lv));
  }

  const runSync = (gen) => { let r; while (!(r = gen.next()).done); return r.value; };
  function index() {
    // Rebuilding is cheap but not free; at most every 2 s while data streams in.
    if (!cache.idx || (cache.v !== PID.version && Date.now() - cache.at > 2000)) {
      const v = PID.version;
      cache = { v, at: Date.now(), idx: runSync(buildGen()) };
    }
    return cache.idx;
  }
  // For UI code: the current index, refreshed in the background when stale (only a cold start builds
  // synchronously).
  function current() {
    if (!cache.idx) return index();
    if (cache.v !== PID.version) indexAsync();
    return cache.idx;
  }
  let asyncBuild = null;
  function indexAsync() {
    if (cache.idx && (cache.v === PID.version || Date.now() - cache.at <= 2000)) return Promise.resolve(cache.idx);
    if (!asyncBuild) {
      asyncBuild = (async () => {
        const v = PID.version, gen = buildGen();
        let r;
        while (!(r = gen.next()).done) await PID.yieldNow();
        // a synchronous index() may have finished a newer build meanwhile
        if (!cache.idx || cache.v <= v) cache = { v, at: Date.now(), idx: r.value };
        PID.emitUi(); // views that used the stale index redraw (not a data change: no loop)
        return cache.idx;
      })().finally(() => { asyncBuild = null; });
    }
    return asyncBuild;
  }

  // Gold per gem from the items' 7-day sold averages, volume-weighted.
  function rate() {
    const pairs = [];
    for (const m of S.medias.values()) {
      const g = m.gold, o = m.orb;
      if (!g || !o || !(g.media > 0) || !(o.media >= 5)) continue; // tiny gem prices are too coarse
      if ((g.unidades ?? 0) < 20 || (o.unidades ?? 0) < 20) continue;
      pairs.push([g.media / o.media, Math.min(g.unidades, o.unidades)]);
    }
    const v = U.weightedMedian(pairs);
    return { value: v ?? FALLBACK_RATE, n: pairs.length, live: v != null, min: pairs.length ? Math.min(...pairs.map((p) => p[0])) : null, max: pairs.length ? Math.max(...pairs.map((p) => p[0])) : null };
  }

  // Level only matters above ~250 (it's cheap to train up to there): below that all levels count as equal.
  const lvEff = (lv) => Math.max(U.num(lv) ?? 100, PID.settings.freeLevel);
  const atLeastAsGood = (o, f) => {
    if (f.nota != null && o.f.nota != null) { if (o.f.nota < f.nota - 0.0005) return false; }
    else if ((o.f.pot ?? 0) < (f.pot ?? 0) || (o.f.q ?? 0) < (f.q ?? 0)) return false; // no nota (legendaries)
    return lvEff(o.f.lv) >= lvEff(f.lv);
  };
  // Similarity: 0.25 nota ~ 1.5x effective level ~ 1 unit.
  const dist = (o, f) => (f.nota != null && o.f.nota != null ? Math.abs(o.f.nota - f.nota) / 0.25 : 1) + Math.abs(Math.log(lvEff(o.f.lv) / lvEff(f.lv))) / Math.log(1.5);

  // Price a seller should put to sell soon: just under the reference.
  function undercut(v, moeda) {
    if (v == null) return null;
    if (moeda === 'orb') return Math.max(1, v >= 4 ? Math.floor(v) - 1 : Math.floor(v));
    const x = v * 0.98, mag = 10 ** (Math.floor(Math.log10(x)) - 2); // 3 significant digits
    return Math.max(2, Math.floor(x / mag) * mag);
  }

  // f: pokemon features {sp, shiny, nota, lv, pot, q, pid}; exclude: listing id to leave out.
  // explain: also record the reasoning (candidates, comparable sales with their adjustment and weight,
  // floor, model parameters, cap) for the "Raciocínio do valor" panel. Off for the deals table.
  function valueFor(f, moeda, exclude, idxArg, explain) {
    const st = PID.settings, idx = idxArg || current();
    const gk = PID.groupKey('pokemon', moeda, f);
    const g = idx.groups.get(gk);
    const out = { moeda, gk, groupN: 0, nBetter: 0, ask: null, askId: null, similarFrom: null, near: null, sales: null, fair: null, basis: null, conf: 'none', cheapest: g?.min ?? null, parkedCap: g?.cap ?? null, list: null };
    const nb = [];
    if (g) {
      const fe = lvEff(f.lv), lnF = Math.log(fe), LN15 = Math.log(1.5), hasNota = f.nota != null;
      const lst = g.list, lve = g.lve, lnl = g.lnl;
      for (let i = 0; i < lst.length; i++) {
        const o = lst[i];
        if (o.id === exclude || (f.pid != null && o.f.pid === f.pid)) continue;
        out.groupN++;
        const on = o.f.nota;
        const better = hasNota && on != null ? on >= f.nota - 0.0005 && lve[i] >= fe : atLeastAsGood(o, f);
        if (better) {
          out.nBetter++;
          if (out.ask == null || o.price < out.ask) { out.ask = o.price; out.askId = o.id; }
        } else if (hasNota && on != null && on >= f.nota - st.notaWindow && lve[i] >= fe / 1.5) {
          if (out.similarFrom == null || o.price < out.similarFrom) out.similarFrom = o.price; // slightly worse: a floor
        }
        const d = (hasNota && on != null ? Math.abs(on - f.nota) / 0.25 : 1) + Math.abs(lnl[i] - lnF) / LN15;
        if (d <= 2.5) nb.push([d, o.price]);
      }
    }
    if (nb.length >= 3) {
      nb.sort((x, y) => x[0] - y[0]);
      const k = U.sorted(nb.slice(0, st.neighbours).map((x) => x[1]));
      out.near = { n: k.length, median: U.quantile(k, 0.5), p25: U.quantile(k, 0.25), p75: U.quantile(k, 0.75) };
    }
    // Comparable sales (v2.1): same species/variant + shiny + currency, nota within +-0.6 and level within
    // 2x; each price is moved to this Pokémon's nota and level with the measured slopes, and recent sales
    // weigh more (half-life salesHalfLifeH). Checked on 3.8k real sales: removes the 17-27% undervaluation
    // of high-nota / high-level Pokémon that plain comparables had.
    const fit = idx.salesModel.fits[moeda + (f.shiny ? '1' : '0')] || idx.model.slope[moeda] || { b: 1.2, c: 0.8 };
    const lnF = lnL(f.lv), now = clock();
    const pool = (idx.sales.get(gk) || []).filter((e) =>
      (f.nota == null || e.f.nota == null || Math.abs(e.f.nota - f.nota) <= 0.6) && Math.abs(lnL(e.f.lv) - lnF) <= Math.log(2));
    // real sales from the game's price table win; inferred ones only fill in when there are too few
    const real = pool.filter((e) => e.type === 'sale');
    const sl = real.length >= st.minSales ? real : pool;
    if (sl.length) {
      // 8 days of sales: moving comparables by the full nota slope overshot premium Pokémon by ~11%;
      // damped (notaAdjust 0.6) it is unbiased. The level adjustment stays in full.
      const kb = fit.b * st.notaAdjust;
      const adj = sl.map((e) => [Math.exp(Math.log(e.price) + (f.nota != null && e.f.nota != null ? kb * (f.nota - e.f.nota) : 0) + fit.c * (lnF - lnL(e.f.lv))), decay(e.ts, now, st.salesHalfLifeH)]);
      if (explain) out.comps = sl.map((e, i) => ({ ts: e.ts, price: e.price, adj: adj[i][0], w: adj[i][1], nota: e.f.nota, lv: e.f.lv, seller: e.seller, buyer: e.buyer, real: e.type === 'sale' }));
      const raw = U.sorted(sl.map((e) => e.price));
      const recent = sl.filter((e) => now - e.ts < 6 * HOUR).map((e) => e.price), older = sl.filter((e) => now - e.ts >= 6 * HOUR).map((e) => e.price);
      out.sales = {
        n: sl.length, real: real.length, onlyReal: sl === real, median: wq(adj, 0.5), min: raw[0], max: raw[raw.length - 1],
        p25: wq(adj, 0.25), p75: wq(adj, 0.75),
        trend: recent.length >= 2 && older.length >= 2 ? U.median(recent) / U.median(older) - 1 : null,
        last: sl.slice(-8).reverse(),
      };
    }
    // base, best evidence first: comparable real sales (>= 3); else the model fitted on real sales, when
    // the species has >= 2 of them; else the asks curve; else similar asks. Never above the cheapest
    // equal-or-better listing.
    out.curve = curve(idx, gk, moeda, f);
    out.model = salesPrediction(idx, gk, moeda, f);
    const fl = idx.floor?.[moeda];
    out.commodity = isCommodity(f) && !!fl;
    // Common Pokémon: the species' own common sales of the last 24 h when there are enough (8 days of data:
    // gems x1.54 -> x1.40, coins unchanged), else the market-wide floor.
    let spC = null;
    if (isCommodity(f)) {
      const day = (idx.sales.get(gk) || []).filter((e) => e.type === 'sale' && isCommodity(e.f) && now - e.ts <= 24 * HOUR);
      if (day.length >= st.speciesFloorMin) {
        const w = day.map((e) => [e.price, decay(e.ts, now, st.salesHalfLifeH)]);
        spC = { value: wq(w, 0.5), n: day.length, p25: wq(w, 0.25), p75: wq(w, 0.75) };
        if (moeda === 'orb') spC.value = Math.max(1, Math.round(spC.value));
        out.commodity = true;
      }
    }
    out.speciesFloor = spC;
    const cands = [];
    if (spC) { cands.push([spC.value, `vendas comuns da espécie (${spC.n}, 24h)`]); out.range = [spC.p25, spC.p75]; }
    else if (out.commodity) { cands.push([fl.value, `piso do mercado (${fl.n} vendas comuns, ${fl.hours}h)`]); out.range = [fl.p25, fl.p75]; }
    else if (out.sales && out.sales.n >= st.minSales) { cands.push([out.sales.median, out.sales.onlyReal ? `${out.sales.n} vendas reais comparáveis` : `${out.sales.n} vendas comparáveis (inferidas)`]); out.range = [out.sales.p25, out.sales.p75]; }
    else if (out.model && out.model.n >= 1) cands.push([out.model.value, `modelo de vendas reais (${out.model.n} da espécie)`]);
    else if (out.curve != null) cands.push([out.curve, `curva da espécie (p${Math.round(st.fairQuantile * 100)})`]);
    else if (out.near) cands.push([out.near.p25, `p25 de ${out.near.n} similares`]);
    if (out.ask != null) cands.push([out.ask, 'mais barato igual ou melhor']);
    if (explain) {
      const A = idx.salesModel.A.get(gk), sfit = idx.salesModel.fits[moeda + (f.shiny ? '1' : '0')];
      out.why = { cands: cands.map(([v, l]) => ({ value: v, label: l })), fit, notaAdjust: st.notaAdjust, speciesFloor: spC, floor: fl || null, modelA: A || null, modelFit: sfit || null,
        lnL: lnF, nota: f.nota, commodityRule: { nota: st.commodityNota, level: st.freeLevel }, halfLife: st.salesHalfLifeH, minSales: st.minSales, rawFair: null };
    }
    if (cands.length) {
      cands.sort((x, y) => x[0] - y[0]);
      [out.fair, out.basis] = cands[0];
      if (explain) { out.why.rawFair = out.fair; out.why.capped = out.basis === 'mais barato igual ou melhor' && cands.length > 1; }
      if (moeda === 'orb') out.fair = Math.max(1, Math.round(out.fair)); // gems are whole numbers
    }
    if (out.fair != null) {
      const floor = out.similarFrom != null ? Math.min(out.similarFrom, out.fair) : 0;
      out.list = Math.max(undercut(out.fair, moeda), floor);
    }
    const enoughAsks = out.groupN + 1 >= st.minComps;
    if (out.basis?.startsWith('piso')) { out.conf = fl.n >= 30 ? 'high' : 'ok'; return out; }
    if (out.basis?.startsWith('vendas comuns')) { out.conf = spC.n >= 15 ? 'high' : 'ok'; return out; }
    if (out.sales?.onlyReal && out.sales.n >= st.minSales && out.basis?.includes('comparáveis')) { out.conf = f.shiny ? 'low' : out.sales.n >= 2 * st.minSales ? 'high' : 'ok'; return out; }
    if (out.basis?.startsWith('modelo')) { out.conf = f.shiny || out.model.n < 5 ? 'low' : 'ok'; return out; }
    out.conf = out.fair == null ? 'none'
      : (out.sales && out.sales.n >= 2 * st.minSales && enoughAsks) ? 'high'
        : (enoughAsks || (out.sales && out.sales.n >= st.minSales)) ? 'ok' : 'low';
    return out;
  }

  // Both currencies, with a converted value where one is missing.
  function valueBoth(f, exclude, explain) {
    const r = current().rate;
    const gold = valueFor(f, 'gold', exclude, undefined, explain), orb = valueFor(f, 'orb', exclude, undefined, explain);
    if (gold.fair == null && orb.fair != null) { gold.conv = orb.fair * r.value; gold.list = undercut(gold.conv, 'gold'); gold.listConv = true; }
    if (orb.fair == null && gold.fair != null) { orb.conv = Math.max(1, Math.round(gold.fair / r.value)); orb.list = undercut(orb.conv, 'orb'); orb.listConv = true; }
    return { gold, orb, rate: r };
  }

  // Every open Pokémon listing with its value and deal %.
  // Computed in the background, group by group, yielding every ~25 ms so no task blocks the page; groups
  // whose listings, sales and curve are unchanged reuse their previous results. deals() never blocks:
  // it returns the last finished result and starts a refresh when the data changed; PID.emitUi() tells
  // the UI when the refresh is done.
  const dealGroupCache = new Map(); // gk -> { key, list }
  let dealsState = { idx: null, list: [], map: new Map() };
  let dealsJob = null;
  function dealOf(idx, g, r, st) {
    const v = valueFor(r.f, r.moeda, r.id, idx);
    const parked = r.price > g.cap;
    const usable = v.fair != null && (v.groupN + 1 >= st.minComps || (v.sales && v.sales.n >= st.minSales) || v.basis?.startsWith('modelo') || v.commodity);
    let discount = usable ? 1 - r.price / v.fair : null;
    // gem prices are whole numbers: a 1-gem gap is noise
    if (discount != null && r.moeda === 'orb' && discount > 0 && v.fair - r.price < 2) discount = 0;
    // A huge "discount" is far more likely a valuation gap than a real bargain: flag it for a manual check.
    const suspect = (discount != null && discount * 100 > st.maxDeal) || r.price < g.floor;
    return { r, v, parked, discount, suspect };
  }
  async function refreshDeals(idx) {
    const st = PID.settings, out = [], seen = new Set();
    let t0 = performance.now();
    const pause = async () => { if (performance.now() - t0 > 25) { await PID.yieldNow(); t0 = performance.now(); } };
    for (const [gk, g] of idx.groups) {
      if (!gk.startsWith('p|')) continue;
      seen.add(gk);
      const key = `${g.sig}|${idx.salesSig.get(gk) || 0}|${idx.slopeKey}|${idx.model.a.get(gk)?.a ?? ''}|${idx.salesModel.key}`;
      let c = dealGroupCache.get(gk);
      if (!c || c.key !== key) {
        // big groups cost O(n^2): value them listing by listing, yielding inside the group too
        const list = [];
        for (const r of g.all) {
          if (r.kind !== 'pokemon') continue;
          list.push(dealOf(idx, g, r, st));
          await pause();
        }
        c = { key, list };
        dealGroupCache.set(gk, c);
      }
      for (const d of c.list) out.push(d);
      await pause();
    }
    for (const gk of dealGroupCache.keys()) if (!seen.has(gk)) dealGroupCache.delete(gk);
    dealsState = { idx, list: out, map: new Map(out.map((d) => [d.r.id, d])) };
    PID.emitUi();
  }
  // Background work starts in a task of its own: never inside the UI listener that asked (an async
  // function runs synchronously up to its first await, i.e. a whole first slice).
  const nextTask = () => new Promise((r) => setTimeout(r, 0));
  function deals() {
    if (!cache.idx || cache.v !== PID.version) {
      // stale or cold: rebuild in slices, then refresh deals; until then answer with the last result
      if (!dealsJob) dealsJob = nextTask().then(() => indexAsync()).then((idx) => (dealsState.idx !== idx ? refreshDeals(idx) : null)).catch((e) => console.warn('[pid] deals', e)).finally(() => { dealsJob = null; });
      return dealsState.list;
    }
    const idx = cache.idx;
    if (dealsState.idx !== idx && !dealsJob) dealsJob = nextTask().then(() => refreshDeals(idx)).catch((e) => console.warn('[pid] deals', e)).finally(() => { dealsJob = null; });
    return dealsState.list;
  }
  // Fresh deals (waits for the background refresh). For tests and exports.
  async function dealsAsync() {
    for (let i = 0; i < 50; i++) {
      deals();
      if (!dealsJob && dealsState.idx === cache.idx && cache.v === PID.version) return dealsState.list;
      if (dealsJob) await dealsJob; else await indexAsync();
      if (cache.v !== PID.version && Date.now() - cache.at <= 2000) await new Promise((r) => setTimeout(r, 2050 - (Date.now() - cache.at)));
    }
    return dealsState.list;
  }
  const dealById = (id) => {
    const r = S.open.get(id);
    if (!r) return null;
    if (r.kind === 'item') return itemDeal(r);
    deals();
    return dealsState.map.get(id) || null;
  };

  // Items: the game's own 7-day sold average is the fair value; inferred partial sales are shown beside it.
  function itemValue(itemId, moeda) {
    const idx0 = current(), mk = itemId + '|' + moeda;
    const hit = idx0.itemMemo.get(mk);
    if (hit) return hit;
    const val = itemValueRaw(itemId, moeda);
    idx0.itemMemo.set(mk, val);
    return val;
  }
  function itemValueRaw(itemId, moeda) {
    const m = S.medias.get(Number(itemId));
    const avg = m?.[moeda] ?? null;
    const rs = S.resumo[String(itemId)] || m?.resumo || null;
    const idx = current();
    const open = idx.itemsOpen.get(Number(itemId))?.[moeda] || [];
    const since = Date.now() - PID.settings.salesWindowDays * DAY;
    void since;
    const sales = idx.itemSalesBy.get(Number(itemId) + '|' + moeda) || [];
    const units = sales.reduce((a, e) => a + (e.qty || 1), 0);
    const real = sales.filter((e) => e.type === 'sale'), realUnits = real.reduce((a, e) => a + (e.qty || 1), 0);
    const last = real.slice(-20), lastUnits = last.reduce((a, e) => a + (e.qty || 1), 0);
    return {
      realUnits, realAvg: realUnits ? real.reduce((a, e) => a + e.price * (e.qty || 1), 0) / realUnits : null,
      recentAvg: lastUnits ? last.reduce((a, e) => a + e.price * (e.qty || 1), 0) / lastUnits : null, // last 20 real sales
      gemListings: null,
      itemId: Number(itemId), moeda, fair: avg?.media ?? null, soldUnits7d: avg?.unidades ?? null,
      minAsk: open[0]?.price ?? U.num(moeda === 'gold' ? rs?.minGold : rs?.minOrb),
      listings: open.length, unitsListed: open.reduce((a, r) => a + (r.qtd || 1), 0),
      inferredUnits: units, inferredAvg: units ? sales.reduce((a, e) => a + e.price * (e.qty || 1), 0) / units : null,
    };
  }
  function itemDeal(r) {
    const v = itemValue(r.f.itemId, r.moeda);
    const usable = v.fair > 0 && (v.soldUnits7d ?? 0) >= 10;
    return { r, v, parked: false, discount: usable ? 1 - r.price / v.fair : null };
  }

  // ---------------------------------------------------------------- stones: price to list at (coins)
  // Checked on 15.5 h of real stone sales (76 checkpoints, predicting the next 3 h's unit price):
  //   count median ×1.10 · unit-weighted ×1.08 · + intruders out + recency ×1.07 · book wall ×1.06 ·
  //   min(clean sales, wall) ×1.07 with no bias  <- fair value
  // Intruders: sales far below the unit-weighted price (often tiny lots), and cheap listings under 80% of
  // it, which get bought at once and say nothing about where the real stock (the "wall") is.
  const isStone = (id) => S.items.get(Number(id))?.categoria === 'stone';
  function stoneQuote(itemId, idxArg) {
    const idx = idxArg || current(), id = Number(itemId), now = clock();
    const sales = (idx.itemSalesBy.get(id + '|gold') || []).filter((e) => e.type === 'sale' && e.price > 0);
    // your own listings (any of your accounts) are not competition: leave them out of the book
    const mine = PID.myNicks();
    const book = (idx.itemsOpen.get(id)?.gold || []).filter((r) => !mine.has(String(r.seller ?? '').toLowerCase()));
    const out = { itemId: id, name: S.items.get(id)?.nome ?? '#' + id, sales: sales.length, book: book.length, ref: null, wall: null, fair: null, list: null, mode: null };
    out.bookUnits = book.reduce((a, r) => a + (r.qtd || 1), 0);
    out.mine = (idx.itemsOpen.get(id)?.gold || []).filter((r) => mine.has(String(r.seller ?? '').toLowerCase()));
    if (sales.length) {
      const all = sales.map((e) => [e.price, e.qty || 1]);
      const m0 = wq(all, 0.5);
      out.saleIntruders = sales.filter((e) => e.price < 0.5 * m0 || e.price > 2 * m0);
      const clean = sales.filter((e) => e.price >= 0.5 * m0 && e.price <= 2 * m0);
      const w = clean.map((e) => [e.price, (e.qty || 1) * decay(e.ts, now, 6)]);
      out.ref = wq(w, 0.5); out.refP25 = wq(w, 0.25); out.refP75 = wq(w, 0.75);
      const day = sales.filter((e) => now - e.ts <= 24 * HOUR);
      out.units24h = day.reduce((a, e) => a + (e.qty || 1), 0);
      out.lots24h = day.length;
      out.recent = sales.slice(-12).reverse();
    }
    if (book.length) {
      const cut = out.ref != null ? 0.8 * out.ref : 0;
      out.bookIntruders = book.filter((r) => r.price < cut);
      out.intruderUnits = out.bookIntruders.reduce((a, r) => a + (r.qtd || 1), 0);
      let cum = 0;
      for (const r of book) {
        if (r.price < cut) continue;
        cum += r.qtd || 1;
        if (cum >= Math.max(30, 0.02 * out.bookUnits)) { out.wall = r.price; out.wallId = r.id; break; }
      }
      out.cheapest = book[0].price;
    }
    if (out.ref != null && out.wall != null) out.fair = Math.min(out.ref, out.wall);
    else out.fair = out.ref ?? out.wall;
    // price to list at: first in line under the wall when the wall is where things sell; in thin markets
    // (wall far above the trades) the clean sales price, since the asks above it do not sell
    if (out.wall != null && (out.ref == null || out.wall <= out.ref * 1.05)) { out.list = Math.max(1, out.wall - 1); out.mode = 'wall'; }
    else if (out.ref != null) { out.list = Math.round(out.ref); out.mode = 'sales'; }
    if (out.list != null) out.receive = Math.floor(out.list * (1 - PID.settings.goldFeePct / 100));
    out.conf = out.sales >= 20 && out.book >= 10 ? 'high' : out.sales >= 5 ? 'ok' : out.fair != null ? 'low' : 'none';
    return out;
  }
  function stoneQuotes() {
    const idx = current(), ids = new Set();
    for (const i of S.items.values()) if (i.categoria === 'stone') ids.add(i.itemId);
    return [...ids].map((id) => stoneQuote(id, idx)).sort((a, b) => (b.units24h || 0) - (a.units24h || 0));
  }

  // ---------------------------------------------------------------- coins -> gems
  // Buy an item with coins at the cheapest asks, sell it for gems just under the cheapest gem ask
  // (never above what it really sells for), pay the market fee. Lower coins-per-gem = better.
  let swapCache = { idx: null, budget: undefined, fee: null, val: null };
  function swapOptions(budget) {
    const idx = current();
    if (swapCache.idx === idx && swapCache.budget === budget && swapCache.fee === PID.settings.gemFeePct) return swapCache.val;
    const val = swapOptionsUncached(budget, idx);
    swapCache = { idx, budget, fee: PID.settings.gemFeePct, val };
    return val;
  }
  function swapOptionsUncached(budget, idx) {
    const st = PID.settings, fee = st.gemFeePct / 100, rate = idx.rate.value;
    const ids = new Set([...idx.itemsOpen.entries()].filter(([, it]) => it.gold.length).map(([id]) => id));
    const out = [];
    for (const id of ids) {
      const rs = S.resumo[String(id)];
      if (rs && !(U.num(rs.minGold) > 0)) continue; // the game's summary says: no coin listing right now
      const g = itemValue(id, 'gold'), o = itemValue(id, 'orb');
      const gemRef = o.recentAvg ?? o.fair; // what it actually sells for in gems
      if (!(gemRef > 0)) continue;
      const sell = Math.max(1, Math.floor(o.minAsk != null ? Math.min(o.minAsk - 1, gemRef) : gemRef));
      const net = Math.floor(sell * (1 - fee));
      if (net < 1) continue;
      const asks = idx.itemsOpen.get(id)?.gold || [];
      // walk the coin asks while each unit still beats the market rate, within the budget
      let spent = 0, units = 0;
      const steps = [];
      // selling more than ~1 day of gem sales at once would push the gem price down
      const perDay = o.soldUnits7d ? Math.max(1, Math.round(o.soldUnits7d / 7)) : 1;
      for (const r of asks) {
        if (units >= perDay) break;
        const cpg = r.price / net;
        if (cpg > rate * 1.5) break;
        const can = Math.min(r.qtd || 1, perDay - units, budget != null ? Math.floor((budget - spent) / r.price) : Infinity);
        if (can <= 0) break;
        spent += can * r.price; units += can;
        steps.push({ id: r.id, price: r.price, qty: can, seller: r.seller });
      }
      const best = asks[0];
      if (!best) continue;
      out.push({
        itemId: id, name: S.items.get(id)?.nome ?? '#' + id,
        buy: best.price, sell, net, coinsPerGem: best.price / net, vsRate: best.price / net / rate - 1,
        gemSold7d: o.soldUnits7d, gemListed: o.unitsListed, gemRefBasis: o.recentAvg != null ? 'últimas vendas reais' : 'média 7d',
        units, spent, gems: units * net, steps, perDay,
      });
    }
    return { rate, fee, options: out.sort((a, b) => a.coinsPerGem - b.coinsPerGem) };
  }

  PID.val = { isStone, stoneQuote, stoneQuotes, newestSaleTs: () => { for (let i = S.events.length - 1; i >= 0; i--) if (S.events[i].type === 'sale') return S.events[i].ts; return null; }, listingByPid: (pid) => current().byPid.get(pid) || null, realSaleCount: () => current().realSales, dealsAsync, swapOptions, model: () => current().model, undercut, lvEff, index, rate: () => current().rate, valueFor, valueBoth, deals, dealById, itemValue, itemDeal, FALLBACK_RATE };
})();
