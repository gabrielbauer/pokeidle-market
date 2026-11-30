// Synthetic market sanity check: what share of listings does the valuation call a deal?
// usage: node test/valuation.js
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = path.join(__dirname, '..');
const files = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'))).content_scripts.find((c) => c.world === 'MAIN').js;
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  await p.route('https://pokeidle.io/**', (r) => r.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' }));
  await p.addInitScript({ content: files.filter((f) => !/panel|inject/.test(f)).map((f) => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n;\n') });
  await p.goto('https://pokeidle.io/');
  const out = await p.evaluate(async () => {
    const PID = globalThis[Symbol.for('pid')];
    PID.saveSettings({ useServer: false, autoScan: false });
    while (!PID.state.loaded) await new Promise((r) => setTimeout(r, 30));
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
    const rows = []; let id = 1;
    for (let sp = 1; sp <= 120; sp++) for (const moeda of ["gold", "orb"]) { if (moeda === "orb" && sp % 3 === 0) continue;
      const base = moeda === 'gold' ? 2e7 * Math.exp(gauss()) : 5 * Math.exp(gauss() * 0.7);
      const n = 3 + Math.floor(rnd() * 60);
      for (let k = 0; k < n; k++) {
        const nota = 3.5 + rnd() * rnd() * 1.2, lv = rnd() < 0.85 ? 100 + Math.floor(rnd() * 150) : 300 + Math.floor(rnd() * 1500);
        // clearing price, then ask skew: most sellers ask 0-150% more, a few list right at it
        const clear = base * Math.exp(3 * (nota - 3.5)) * (lv > 250 ? Math.pow(lv / 250, 0.8) : 1);
        const ask = clear * (rnd() < 0.15 ? 0.9 + rnd() * 0.15 : 1 + rnd() * 1.5) * Math.exp(gauss() * 0.15);
        rows.push({ id: id++, tipo: 'pokemon', itemId: null, pokemonId: id * 7, qtd: 1, vendedor: 'x', vendedorId: id, moeda, estado: 'aberto',
          preco: moeda === 'orb' ? Math.max(1, Math.round(ask)) : Math.round(ask), criadoEm: Date.now() - 1e6, compravelEm: Date.now() - 1e6, expiraEm: Date.now() + 1e8,
          ficha: { nome: 'S' + sp, speciesId: sp, nota: +nota.toFixed(3), level: lv, potencia: 1, quality: 1.5, shiny: false, ivs: {} }, _clear: clear });
      }
    }
    PID.market._ingestForTest({ t: 'market', aba: 'vitrine', linhas: rows }, null, null);
    await new Promise((r) => setTimeout(r, 2200));
    const deals = await PID.val.dealsAsync();
    const byId = new Map(rows.map((r) => [r.id, r]));
    const valued = deals.filter((d) => d.discount != null && !d.parked);
    const good = valued.filter((d) => d.discount >= 0.15 && !d.suspect);
    const ratio = valued.map((d) => d.v.fair / byId.get(d.r.id)._clear).sort((a, b) => a - b);
    const q = (a, x) => a[Math.floor((a.length - 1) * x)];
    const realCheap = good.filter((d) => d.r.price < byId.get(d.r.id)._clear * 1.0).length;
    return { listings: rows.length, valued: valued.length, deals15: good.length, dealsThatAreAtOrBelowClearing: realCheap, suspect: deals.filter((d) => d.suspect).length,
      fairOverClearing: { p10: q(ratio, 0.1).toFixed(2), p50: q(ratio, 0.5).toFixed(2), p90: q(ratio, 0.9).toFixed(2) }, slope: PID.val.model().slope };
  });
  console.log(JSON.stringify(out, null, 1));
  await b.close();
})();
