// Main-thread cost of the valuation on a market the size of the live one (~23k listings, ~2k real sales).
// usage: node test/perf.js
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = path.join(__dirname, '..');
const files = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'))).content_scripts.find((c) => c.world === 'MAIN').js;
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  // ~4x slower CPU, roughly a UHD 620 laptop under load
  const cdp = await p.context().newCDPSession(p); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  p.on('console', (m) => { if (/slow listener|\[pid\]/.test(m.text())) console.log('[page]', m.text()); });
  await p.route('https://pokeidle.io/**', (r) => r.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' }));
  await p.addInitScript({ content: files.map((f) => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n;\n') });
  await p.goto('https://pokeidle.io/');
  globalThis.__cdp = cdp;
  await p.exposeFunction('__prof', async (on) => { if (on) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.start'); } else { const { profile } = await cdp.send('Profiler.stop'); globalThis.__profile = profile; } });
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
    const T = (fn) => { const t = performance.now(); fn(); return Math.round(performance.now() - t); };
    const longTasks = [];
    new PerformanceObserver((l) => { for (const e of l.getEntries()) longTasks.push(Math.round(e.duration)); }).observe({ type: 'longtask', buffered: false });
    const slow = []; const ow = console.warn; console.warn = (...a) => { if (/slow/.test(a[0])) slow.push(a.join(' ')); ow(...a); };
    const r = { listings: PID.state.open.size, sales: PID.state.events.length };
    r.firstIndexMs = T(() => PID.val.index());
    let t = performance.now(); await PID.val.dealsAsync(); r.firstDealsWallMs = Math.round(performance.now() - t);
    r.firstDealsLongTasks = longTasks.splice(0);
    // a scan page: 24 listings change in a few groups
    PID.market._ingestForTest({ t: 'market', aba: 'vitrine', linhas: rows.slice(5000, 5024).map((x) => ({ ...x, preco: x.preco + 1 })) }, null, null);
    await new Promise((res) => setTimeout(res, 2100));
    r.afterPageIndexMs = T(() => PID.val.index());
    t = performance.now(); await PID.val.dealsAsync(); r.afterPageDealsWallMs = Math.round(performance.now() - t);
    r.swapMs = T(() => PID.val.swapOptions(1e9));
    longTasks.splice(0);
    await window.__prof(true);
    // steady state: pages keep arriving every ~0.5 s for 10 s (like a scan), listeners flush as in the game
    for (let i = 0; i < 20; i++) {
      PID.market._ingestForTest({ t: 'market', aba: 'vitrine', linhas: rows.slice(9000 + i * 24, 9024 + i * 24).map((x) => ({ ...x, preco: x.preco + 2 })) }, null, null);
      await new Promise((res) => setTimeout(res, 500));
    }
    await new Promise((res) => setTimeout(res, 4000));
    r.scanLongTasksMs = longTasks.splice(0);
    await window.__prof(false);
    r.slowWarnings = slow;
    // the game's Itens list with our chips
    const box = document.createElement('div');
    box.innerHTML = Array.from({ length: 30 }, (_, i) => `<button class="cmi-linha" data-item="${70000 + i}"><span class="cmi-precos"></span></button>`).join('');
    document.body.appendChild(box);
    // panel open: time one render of each tab after a data change (cold per-row caches)
    r.panelMs = {};
    r.badgeLongTasks = []; longTasks.splice(0);
    PID.market._ingestForTest({ t: 'market', aba: 'vitrine', linhas: rows.filter((x) => x.ficha.speciesId === 2050).slice(0, 24).map((x) => ({ ...x, preco: x.preco + 1 })) }, null, null);
    await new Promise((res) => setTimeout(res, 6000)); // big group changed: badge -> background refresh
    r.badgeLongTasks = longTasks.splice(0);
    for (const tab of ['deals', 'items', 'swap', 'sales', 'debug']) {
      PID.panel.open(tab);
      PID.market._ingestForTest({ t: 'market', aba: 'vitrine', linhas: rows.slice(12000, 12024).map((x) => ({ ...x, preco: x.preco + 3 })) }, null, null);
      await PID.val.dealsAsync();
      slow.length = 0;
      PID.bump();
      await new Promise((res) => setTimeout(res, 1300));
      r.panelMs[tab] = slow.map((x) => x.replace('[pid] slow listener ', '')).join(' / ') || '<50';
    }
    return r;
  });
  console.log(JSON.stringify(out));
  const prof = globalThis.__profile;
  if (prof) {
    const self = new Map(), byId = new Map(prof.nodes.map((n) => [n.id, n]));
    const dt = prof.timeDeltas; const total = new Map();
    prof.samples.forEach((id, i) => { const n = byId.get(id); const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber + 1}`; self.set(k, (self.get(k) || 0) + (dt[i] || 0)); });
    console.log('top self time (ms):', [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${Math.round(v / 1000)} ${k}`));
  }
  await b.close();
})();
