// Detail screen cost on a live-sized market: saved Pokémon page + 31k listings, 4x CPU throttling,
// data streaming in like a scan. Reports slow DOM updates / listeners and long tasks.
// usage: node test/ficha-perf.js <dir with saved html> <dir with unzipped *_files>
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const [UP, ASSETS] = process.argv.slice(2);
const EXT = path.join(__dirname, '..');
const files = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'))).content_scripts.find((c) => c.world === 'MAIN').js;
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1600, height: 900 } });
  const cdp = await p.context().newCDPSession(p); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const warns = []; p.on('console', (m) => { if (/slow/.test(m.text())) warns.push(m.text()); });
  await p.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === 'pokeidle.io' && route.request().resourceType() === 'document') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(UP, '89985127-pokemon.html')) });
    if (u.hostname === 'pokeidle.io' && /\.css$/.test(u.pathname)) { const f = path.join(ASSETS, decodeURIComponent(u.pathname.slice(1))); return fs.existsSync(f) ? route.fulfill({ body: fs.readFileSync(f), contentType: 'text/css' }) : route.abort(); }
    return route.abort();
  });
  await p.addInitScript({ content: files.map((f) => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n;\n') });
  await p.goto('https://pokeidle.io/pokemon');
  await p.exposeFunction('__prof', async (on) => { if (on) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); } else { const { profile } = await cdp.send('Profiler.stop'); globalThis.__profile = profile; } });
  const out = await p.evaluate(async () => {
    const PID = globalThis[Symbol.for('pid')];
    PID.saveSettings({ useServer: false, autoScan: false });
    while (!PID.state.loaded) await new Promise((r) => setTimeout(r, 30));
    let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const rows = [], hist = []; let id = 1;
    // 450 species x 2 currencies, skewed group sizes (a few huge groups like the live market)
    for (let sp = 1; sp <= 450; sp++) for (const moeda of ['gold', 'orb']) {
      const n = Math.max(2, Math.round(Math.pow(rnd(), 6) * 180));
      for (let k = 0; k < n; k++) {
        const nota = 3.5 + rnd() * rnd() * 1.2, lv = rnd() < 0.85 ? 100 + Math.floor(rnd() * 150) : 300 + Math.floor(rnd() * 1500);
        const base = moeda === 'gold' ? 2e7 : 5;
        rows.push({ id: id++, tipo: 'pokemon', itemId: null, pokemonId: id * 7, qtd: 1, vendedor: 'x', vendedorId: id, moeda, estado: 'aberto',
          preco: Math.max(1, Math.round(base * Math.exp(3 * (nota - 3.5)) * (1 + rnd() * 1.5))), criadoEm: Date.now() - 1e6, compravelEm: Date.now() - 1e6, expiraEm: Date.now() + 1e8,
          ficha: { nome: 'S' + sp, speciesId: sp, nota: +nota.toFixed(3), level: lv, potencia: 1, quality: 1.5, shiny: false, ivs: {} } });
        if (rnd() < 0.09) hist.push({ id: 9e6 + id, em: Date.now() - rnd() * 4 * 864e5, tipo: 'pokemon', moeda, bruto: Math.max(1, Math.round(base * Math.exp(3 * (nota - 3.5)))), vendedor: 'v', comprador: 'c', pokemonId: id * 13, ficha: { speciesId: sp, nota: +nota.toFixed(3), level: lv, shiny: false } });
      }
    }
    // like the live market: a few very large groups (common species) ...
    for (const sp of [2050, 2022, 2048]) for (const moeda of ['gold', 'orb']) for (let k = 0; k < 700; k++) {
      const nota = 3.5 + rnd() * rnd() * 0.8;
      rows.push({ id: id++, tipo: 'pokemon', itemId: null, pokemonId: id * 7, qtd: 1, vendedor: 'x', vendedorId: id, moeda, estado: 'aberto',
        preco: moeda === 'gold' ? Math.round(2.5e7 * (1 + rnd())) : 4 + Math.floor(rnd() * 4), criadoEm: Date.now() - 1e6, compravelEm: Date.now() - 1e6, expiraEm: Date.now() + 1e8,
        ficha: { nome: 'Big' + sp, speciesId: sp, nota: +nota.toFixed(3), level: 100, potencia: 1, quality: 1.5, shiny: false, ivs: {} } });
      if (rnd() < 0.2) hist.push({ id: 8e6 + id, em: Date.now() - rnd() * 864e5, tipo: 'pokemon', moeda, bruto: moeda === 'gold' ? 2.5e7 : 4, vendedor: 'v', comprador: 'c', pokemonId: id * 13, ficha: { speciesId: sp, nota: +nota.toFixed(3), level: 100, shiny: false } });
    }
    // ... and 30 items with ~3000 listings and ~2600 sales (names only, like the price table)
    const items = [];
    for (let it = 0; it < 30; it++) {
      const itemId = 70000 + it, nome = 'Item ' + it;
      for (let k = 0; k < 100; k++) items.push({ id: id++, tipo: 'item', itemId, pokemonId: null, qtd: 1 + Math.floor(rnd() * 50), vendedor: 'i', vendedorId: id, moeda: rnd() < 0.7 ? 'gold' : 'orb', estado: 'aberto', preco: 1, criadoEm: Date.now() - 1e7, compravelEm: Date.now() - 1e7, expiraEm: null, ficha: { nome, categoria: 'stone' } });
      for (let k = 0; k < 87; k++) hist.push({ id: 7e6 + it * 1000 + k, em: Date.now() - rnd() * 864e5, tipo: 'item', descricao: `${1 + Math.floor(rnd() * 100)}× ${nome}`, moeda: rnd() < 0.7 ? 'gold' : 'orb', bruto: 1e5 + Math.floor(rnd() * 1e7), vendedor: 'a', comprador: 'b', pokemonId: null, ficha: null });
    }
    for (const r of items) r.preco = r.moeda === 'gold' ? 1e5 + Math.floor(rnd() * 1e6) : 1 + Math.floor(rnd() * 200);
    const medias = {}; for (let it = 0; it < 30; it++) medias[70000 + it] = { gold: { media: 5e5, unidades: 900 }, orb: { media: 100, unidades: 300 } };
    PID.market._ingestForTest({ t: 'market', aba: 'vitrine', linhas: rows }, null, null);
    PID.market._ingestForTest({ t: 'market', aba: 'item', linhas: items }, null, null);
    PID.market._ingestForTest({ t: 'market', aba: 'itens', resumo: {}, medias }, null, null);
    PID.market.ingestHistory({ linhas: hist });

    // the detail page shows species 2023 (Brave Nidoking): give it a big group + sales too
    for (let k = 0; k < 900; k++) { const nota = 3.5 + Math.random() * 0.6; rows.push({ id: 5e6 + k, tipo: 'pokemon', itemId: null, pokemonId: 9e7 + k, qtd: 1, vendedor: 'x', vendedorId: k, moeda: k % 2 ? 'orb' : 'gold', estado: 'aberto', preco: k % 2 ? 4 + (k % 5) : 2.5e7 + k * 1e4, criadoEm: Date.now() - 1e6, compravelEm: Date.now() - 1e6, expiraEm: Date.now() + 1e8, ficha: { nome: 'Brave Nidoking', speciesId: 2023, nota: +nota.toFixed(3), level: 100, potencia: 1, quality: 1.5, shiny: false, ivs: {} } });
      if (k % 4 === 0) hist.push({ id: 6e6 + k, em: Date.now() - Math.random() * 864e5, tipo: 'pokemon', moeda: k % 2 ? 'orb' : 'gold', bruto: k % 2 ? 5 : 2.6e7, vendedor: 'v', comprador: 'c', pokemonId: 8e7 + k, ficha: { speciesId: 2023, nota: +nota.toFixed(3), level: 100, shiny: false } }); }
    PID.market._ingestForTest({ t: 'market', aba: 'vitrine', linhas: rows }, null, null);
    PID.market._ingestForTest({ t: 'market', aba: 'item', linhas: items }, null, null);
    PID.market._ingestForTest({ t: 'market', aba: 'itens', resumo: {}, medias }, null, null);
    PID.market.ingestHistory({ linhas: hist });
    await PID.val.dealsAsync();
    await PID.market.flush(); // the first save of every listing is a one-off: measure normal operation
    document.querySelector('#ficha .fi-nota-num').dataset.nota = '3.95'; // premium: comparables path
    const f = PID.inject.parseFicha(document.getElementById('ficha'));
    const T = (fn, n = 5) => { const t = performance.now(); for (let i = 0; i < n; i++) fn(); return Math.round((performance.now() - t) / n); };
    const parts = { valueBothExplain: T(() => PID.val.valueBoth(f, undefined, true)), valueBothPlain: T(() => PID.val.valueBoth(f)), valueForGold: T(() => PID.val.valueFor(f, 'gold')) };
    console.log('slow-parts ' + JSON.stringify(parts));
    const longTasks = [];
    new PerformanceObserver((l) => { for (const e of l.getEntries()) longTasks.push(Math.round(e.duration)); }).observe({ type: 'longtask' });
    await window.__prof(true);
    // 20 s of a scan: a page of listings every 0.5 s
    for (let i = 0; i < 40; i++) {
      PID.market._ingestForTest({ t: 'market', aba: 'vitrine', linhas: rows.slice(9000 + i * 24, 9024 + i * 24).map((x) => ({ ...x, preco: x.preco + 2 })) }, null, null);
      await new Promise((r) => setTimeout(r, 500));
    }
    await new Promise((r) => setTimeout(r, 3000));
    await window.__prof(false);
    const why = document.querySelector('.pid-why');
    const shownBefore = !!why && !why.hidden;
    // close the detail screen like the game might (no 'hidden' class: display none)
    document.getElementById('ficha').style.display = 'none';
    await new Promise((r) => setTimeout(r, 900));

    return { listings: PID.state.open.size, longTasks, whyShownWithModal: shownBefore, whyHiddenAfterClose: !why || why.hidden };
  });
  console.log(JSON.stringify({ ...out, slow: warns }));
  const prof = globalThis.__profile;
  if (prof && process.env.PROF) {
    const byId = new Map(prof.nodes.map((n) => [n.id, n])), parent = new Map();
    for (const n of prof.nodes) for (const c of n.children || []) parent.set(c, n.id);
    const self = new Map(), total = new Map();
    const name = (n) => `${n.callFrame.functionName || '(anon)'}:${n.callFrame.lineNumber + 1}`;
    prof.samples.forEach((id, i) => {
      const dt = prof.timeDeltas[i] || 0; const n = byId.get(id); self.set(name(n), (self.get(name(n)) || 0) + dt);
      const seen = new Set(); let cur = id; while (cur != null) { const k = name(byId.get(cur)); if (!seen.has(k)) { total.set(k, (total.get(k) || 0) + dt); seen.add(k); } cur = parent.get(cur); }
    });
    const top = (m) => [...m.entries()].filter(([k]) => !/^\((idle|program|root)\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${Math.round(v / 1000)} ${k}`);
    console.log('self:', top(self)); console.log('total (inclusive):', top(total));
  }
  await b.close();
})();
