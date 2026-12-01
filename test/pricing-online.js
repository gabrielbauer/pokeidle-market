// Online pricing check on real sales: every half hour of sales is priced "as of" its start, using only
// the sales before it (like the live extension).  usage: node test/pricing-online.js <sales.json> [fromFraction]
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = path.join(__dirname, '..');
const files = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'))).content_scripts.find((c) => c.world === 'MAIN').js;
const sales = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).sort((a, b) => a.ts - b.ts);
const from = Number(process.argv[3] || 0.6);
const toRow = (x, i) => ({ id: 1e7 + i, em: x.ts, tipo: 'pokemon', moeda: x.moeda, bruto: x.price, vendedor: 'v', comprador: 'c', pokemonId: x.pid || i, ficha: { speciesId: x.sp, nota: x.nota, level: x.lv, shiny: !!x.shiny, potencia: x.pot } });
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  await p.route('https://pokeidle.io/**', (r) => r.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' }));
  await p.addInitScript({ content: files.filter((f) => !/panel|inject/.test(f)).map((f) => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n;\n') });
  await p.goto('https://pokeidle.io/');
  const res = await p.evaluate(async ({ rows, from }) => {
    const PID = globalThis[Symbol.for('pid')];
    PID.saveSettings({ useServer: false, autoScan: false });
    while (!PID.state.loaded) await new Promise((r) => setTimeout(r, 30));
    const start = rows[Math.floor(rows.length * from)].em, end = rows[rows.length - 1].em, STEP = 1800e3;
    let k = 0;
    const seg = {}, add = (key, e) => (seg[key] = seg[key] || []).push(e);
    for (let t = start; t < end; t += STEP) {
      const batch = [];
      while (k < rows.length && rows[k].em < t) batch.push(rows[k++]);
      PID.market.ingestHistory({ linhas: batch });
      PID.val._now = t;
      await new Promise((r) => setTimeout(r, 2050));
      PID.val.index();
      for (let j = k; j < rows.length && rows[j].em < t + STEP; j++) {
        const x = rows[j], f = { sp: x.ficha.speciesId, shiny: x.ficha.shiny, nota: x.ficha.nota, lv: x.ficha.level, pot: x.ficha.potencia };
        const v = PID.val.valueFor(f, x.moeda);
        if (v.fair == null) { add('_uncovered', 0); continue; }
        const e = Math.log(v.fair) - Math.log(x.bruto);
        const tier = v.commodity ? 'commodity' : f.shiny ? 'shiny' : f.lv > 250 ? 'lv>250' : 'nota>=3.7';
        add('ALL', e); add(x.moeda + ' ' + tier, e);
        if (v.range) add('_inRange', (x.bruto >= v.range[0] && x.bruto <= v.range[1]) ? 1 : 0);
      }
    }
    const out = {};
    for (const [key, a] of Object.entries(seg)) {
      if (key.startsWith('_')) { out[key] = key === '_inRange' ? Math.round(100 * a.reduce((x, y) => x + y, 0) / a.length) + '% of ' + a.length : a.length; continue; }
      const s = a.map(Math.abs).sort((x, y) => x - y), m = a.slice().sort((x, y) => x - y);
      out[key] = `n ${a.length} typical x${Math.exp(s[s.length >> 1]).toFixed(2)} bias x${Math.exp(m[m.length >> 1]).toFixed(2)} within25% ${Math.round(100 * s.filter((x) => x < Math.log(1.25)).length / s.length)}%`;
    }
    return out;
  }, { rows: sales.map(toRow), from });
  console.log(JSON.stringify(res, null, 1));
  await b.close();
})();
