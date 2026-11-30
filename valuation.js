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

  function build() {
    const st = PID.settings;
    const groups = new Map();
    for (const r of S.open.values()) {
      if (!(r.price > 0)) continue;
      let g = groups.get(r.gk);
      if (!g) groups.set(r.gk, (g = { all: [], list: [], cap: Infinity }));
      g.all.push(r);
    }
    for (const g of groups.values()) {
      const prices = U.sorted(g.all.map((r) => r.price));
      g.lowQ = U.quantile(prices, 0.25);
      g.med = U.quantile(prices, 0.5);
      g.cap = prices.length >= 4 ? st.parkedFactor * g.lowQ : Infinity;
      // absurdly low for its group (e.g. a gem price inside the coin market): never a reference
      g.floor = prices.length >= 4 ? g.med / 200 : 0;
      g.list = g.all.filter((r) => r.price <= g.cap && r.price >= g.floor).sort((a, b) => (b.f.nota ?? -1) - (a.f.nota ?? -1));
      g.min = g.list.length ? Math.min(...g.list.map((r) => r.price)) : prices[0];
    }
    const since = Date.now() - st.salesWindowDays * DAY;
    const sales = new Map();
    for (const e of S.events) {
      if (e.ts < since || !saleTypes().has(e.type) || !(e.price > 0) || e.stack) continue;
      const g = groups.get(e.gk);
      if (g && (e.price < g.floor || e.price > g.cap)) continue; // mislabelled currency or troll price
      let a = sales.get(e.gk);
      if (!a) sales.set(e.gk, (a = []));
      a.push(e);
    }
    return { groups, sales, rate: rate(), model: fitModel(groups) };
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
  function fitModel(groups) {
    const st = PID.settings, out = { slope: {}, a: new Map() };
    for (const moeda of ['gold', 'orb']) {
      const gs = [...groups.entries()].filter(([gk, g]) => gk.startsWith(`p|${moeda}|`) && g.list.length >= 6);
      let pts = [];
      for (const [, g] of gs) {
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
      }
      fit.b = Math.min(Math.max(fit.b, 0), 12); // better nota / level is never worth less
      fit.c = Math.min(Math.max(fit.c, 0), 3);
      out.slope[moeda] = { ...fit, n: pts.length };
      for (const [gk, g] of groups) {
        if (!gk.startsWith(`p|${moeda}|`) || g.list.length < st.minComps) continue;
        const notas = g.list.map((r) => r.f.nota).filter((x) => x != null);
        const nMean = notas.length ? notas.reduce((a, x) => a + x, 0) / notas.length : 0;
        const res = U.sorted(g.list.map((r) => Math.log(r.price) - fit.b * (r.f.nota ?? nMean) - fit.c * lnL(r.f.lv)));
        out.a.set(gk, { a: U.quantile(res, st.fairQuantile), nMean, n: g.list.length });
      }
    }
    return out;
  }
  function curve(idx, gk, moeda, f) {
    const m = idx.model.a.get(gk), sl = idx.model.slope[moeda];
    if (!m || !sl) return null;
    return Math.exp(m.a + sl.b * (f.nota ?? m.nMean) + sl.c * lnL(f.lv));
  }

  function index() {
    // Rebuilding is cheap but not free; at most every 2 s while data streams in.
    if (cache.v !== PID.version && Date.now() - cache.at > 2000) cache = { v: PID.version, at: Date.now(), idx: build(), deals: null };
    if (!cache.idx) cache = { v: PID.version, at: Date.now(), idx: build(), deals: null };
    return cache.idx;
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
  function valueFor(f, moeda, exclude) {
    const st = PID.settings, idx = index();
    const gk = PID.groupKey('pokemon', moeda, f);
    const g = idx.groups.get(gk);
    const out = { moeda, gk, groupN: 0, nBetter: 0, ask: null, askId: null, similarFrom: null, near: null, sales: null, fair: null, basis: null, conf: 'none', cheapest: g?.min ?? null, parkedCap: g?.cap ?? null, list: null };
    const nb = [];
    if (g) {
      for (const o of g.list) {
        if (o.id === exclude || (f.pid != null && o.f.pid === f.pid)) continue;
        out.groupN++;
        if (atLeastAsGood(o, f)) {
          out.nBetter++;
          if (out.ask == null || o.price < out.ask) { out.ask = o.price; out.askId = o.id; }
        } else if (f.nota != null && o.f.nota != null && o.f.nota >= f.nota - st.notaWindow && lvEff(o.f.lv) >= lvEff(f.lv) / 1.5) {
          if (out.similarFrom == null || o.price < out.similarFrom) out.similarFrom = o.price; // slightly worse: a floor
        }
        const d = dist(o, f);
        if (d <= 2.5) nb.push([d, o.price]);
      }
    }
    if (nb.length >= 3) {
      nb.sort((x, y) => x[0] - y[0]);
      const k = U.sorted(nb.slice(0, st.neighbours).map((x) => x[1]));
      out.near = { n: k.length, median: U.quantile(k, 0.5), p25: U.quantile(k, 0.25), p75: U.quantile(k, 0.75) };
    }
    const fl = lvEff(f.lv);
    const comparable = (idx.sales.get(gk) || []).filter((e) =>
      (f.nota == null || e.f.nota == null || Math.abs(e.f.nota - f.nota) <= st.notaWindow) &&
      (lvEff(e.f.lv) >= fl / 1.25 && lvEff(e.f.lv) <= fl * 1.25));
    // real sales from the game's price table win; inferred ones only fill in when there are too few
    const real = comparable.filter((e) => e.type === 'sale');
    const sl = real.length >= st.minSales ? real : comparable;
    if (sl.length) {
      const prices = U.sorted(sl.map((e) => e.price));
      const now = Date.now();
      const recent = sl.filter((e) => now - e.ts < 3 * DAY).map((e) => e.price), older = sl.filter((e) => now - e.ts >= 3 * DAY).map((e) => e.price);
      out.sales = {
        n: sl.length, real: real.length, onlyReal: sl === real, median: U.quantile(prices, 0.5), min: prices[0], max: prices[prices.length - 1],
        p25: U.quantile(prices, 0.25), p75: U.quantile(prices, 0.75),
        trend: recent.length >= 2 && older.length >= 2 ? U.median(recent) / U.median(older) - 1 : null,
        last: sl.slice(-8).reverse(),
      };
    }
    // base: inferred sales when there are enough, else the species' price curve, else similar asks;
    // never above the cheapest equal-or-better listing.
    out.curve = curve(idx, gk, moeda, f);
    const cands = [];
    if (out.sales && out.sales.n >= st.minSales) cands.push([out.sales.median, out.sales.onlyReal ? `mediana de ${out.sales.n} vendas reais` : `mediana de ${out.sales.n} vendas (inferidas)`]);
    else if (out.curve != null) cands.push([out.curve, `curva da espécie (p${Math.round(st.fairQuantile * 100)})`]);
    else if (out.near) cands.push([out.near.p25, `p25 de ${out.near.n} similares`]);
    if (out.ask != null) cands.push([out.ask, 'mais barato igual ou melhor']);
    if (cands.length) {
      cands.sort((x, y) => x[0] - y[0]);
      [out.fair, out.basis] = cands[0];
      if (moeda === 'orb') out.fair = Math.max(1, Math.round(out.fair)); // gems are whole numbers
    }
    if (out.fair != null) {
      const floor = out.similarFrom != null ? Math.min(out.similarFrom, out.fair) : 0;
      out.list = Math.max(undercut(out.fair, moeda), floor);
    }
    const enoughAsks = out.groupN + 1 >= st.minComps;
    if (out.sales?.onlyReal && out.sales.n >= st.minSales) { out.conf = out.sales.n >= 2 * st.minSales ? 'high' : 'ok'; return out; }
    out.conf = out.fair == null ? 'none'
      : (out.sales && out.sales.n >= 2 * st.minSales && enoughAsks) ? 'high'
        : (enoughAsks || (out.sales && out.sales.n >= st.minSales)) ? 'ok' : 'low';
    return out;
  }

  // Both currencies, with a converted value where one is missing.
  function valueBoth(f, exclude) {
    const r = index().rate;
    const gold = valueFor(f, 'gold', exclude), orb = valueFor(f, 'orb', exclude);
    if (gold.fair == null && orb.fair != null) { gold.conv = orb.fair * r.value; gold.list = undercut(gold.conv, 'gold'); gold.listConv = true; }
    if (orb.fair == null && gold.fair != null) { orb.conv = Math.max(1, Math.round(gold.fair / r.value)); orb.list = undercut(orb.conv, 'orb'); orb.listConv = true; }
    return { gold, orb, rate: r };
  }

  // Every open Pokémon listing with its value and deal %.
  function deals() {
    index();
    if (cache.deals) return cache.deals;
    const st = PID.settings, out = [];
    for (const r of S.open.values()) {
      if (r.kind !== 'pokemon' || !(r.price > 0)) continue;
      const v = valueFor(r.f, r.moeda, r.id);
      const g = index().groups.get(r.gk);
      const parked = g ? r.price > g.cap : false;
      const usable = v.fair != null && (v.groupN + 1 >= st.minComps || (v.sales && v.sales.n >= st.minSales));
      let discount = usable ? 1 - r.price / v.fair : null;
      // gem prices are whole numbers: a 1-gem gap is noise
      if (discount != null && r.moeda === 'orb' && discount > 0 && v.fair - r.price < 2) discount = 0;
      // A huge "discount" is far more likely a valuation gap than a real bargain: flag it for a manual check.
      const suspect = (discount != null && discount * 100 > st.maxDeal) || (g && r.price < g.floor);
      out.push({ r, v, parked, discount, suspect });
    }
    cache.deals = out;
    cache.dealMap = new Map(out.map((d) => [d.r.id, d]));
    return out;
  }
  const dealById = (id) => {
    const r = S.open.get(id);
    if (!r) return null;
    if (r.kind === 'item') return itemDeal(r);
    deals();
    return cache.dealMap.get(id) || null;
  };

  // Items: the game's own 7-day sold average is the fair value; inferred partial sales are shown beside it.
  function itemValue(itemId, moeda) {
    const m = S.medias.get(Number(itemId));
    const avg = m?.[moeda] ?? null;
    const rs = S.resumo[String(itemId)] || m?.resumo || null;
    const open = [...S.open.values()].filter((r) => r.kind === 'item' && r.f.itemId === Number(itemId) && r.moeda === moeda).sort((a, b) => a.price - b.price);
    const since = Date.now() - PID.settings.salesWindowDays * DAY;
    const nm = String(S.items.get(Number(itemId))?.nome ?? '').toLowerCase();
    const sales = S.events.filter((e) => e.kind === 'item' && (e.f.itemId === Number(itemId) || (e.f.itemId == null && nm && String(e.f.nome).toLowerCase() === nm)) && e.moeda === moeda && e.ts >= since && saleTypes().has(e.type) && !e.stack);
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

  // ---------------------------------------------------------------- coins -> gems
  // Buy an item with coins at the cheapest asks, sell it for gems just under the cheapest gem ask
  // (never above what it really sells for), pay the market fee. Lower coins-per-gem = better.
  function swapOptions(budget) {
    const st = PID.settings, fee = st.gemFeePct / 100, rate = index().rate.value;
    const ids = new Set([...S.open.values()].filter((r) => r.kind === 'item' && r.moeda === 'gold').map((r) => r.f.itemId));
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
      const asks = [...S.open.values()].filter((r) => r.kind === 'item' && r.moeda === 'gold' && r.f.itemId === id).sort((a, b) => a.price - b.price);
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

  PID.val = { swapOptions, model: () => index().model, undercut, lvEff, index, rate: () => index().rate, valueFor, valueBoth, deals, dealById, itemValue, itemDeal, FALLBACK_RATE };
})();
