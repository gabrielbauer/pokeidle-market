// Pricing check on real sales from an events export: the extension learns from the first 70% of the
// price-table sales and prices the last 30%.  usage: node test/pricing-real.js <events.csv>
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = path.join(__dirname, '..');
const files = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'))).content_scripts.find((c) => c.world === 'MAIN').js;
const csv = fs.readFileSync(process.argv[2], 'utf8').split('\n');
const head = JSON.parse('[' + csv[0] + ']');
const parse = (line) => { const out = []; let cur = '', q = false; for (let i = 0; i < line.length; i++) { const c = line[i]; if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out; };
const sales = csv.slice(1).filter(Boolean).map((l) => Object.fromEntries(parse(l).map((v, i) => [head[i], v]))).filter((x) => x.type === 'sale' && x.kind === 'pokemon' && x.nota && x.level).sort((a, b) => a.ts.localeCompare(b.ts));
const cut = Math.floor(sales.length * 0.7);
const toRow = (x, i) => ({ id: 1e7 + i, em: Date.parse(x.ts), tipo: 'pokemon', moeda: x.moeda, bruto: Number(x.price), vendedor: 'v', comprador: 'c', pokemonId: Number(x.pokemonId) || i, ficha: { speciesId: Number(x.speciesId), nota: Number(x.nota), level: Number(x.level), shiny: x.shiny === 'true', potencia: Number(x.potencia) } });
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  await p.route('https://pokeidle.io/**', (r) => r.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' }));
  await p.addInitScript({ content: files.filter((f) => !/panel|inject/.test(f)).map((f) => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n;\n') });
  await p.goto('https://pokeidle.io/');
  const res = await p.evaluate(async ({ train, test }) => {
    const PID = globalThis[Symbol.for('pid')];
    PID.saveSettings({ useServer: false, autoScan: false, salesWindowDays: 30 });
    while (!PID.state.loaded) await new Promise((r) => setTimeout(r, 30));
    PID.market.ingestHistory({ linhas: train });
    await new Promise((r) => setTimeout(r, 2100));
    const errs = [], byBasis = {};
    for (const t of test) {
      const f = { sp: t.ficha.speciesId, shiny: t.ficha.shiny, nota: t.ficha.nota, lv: t.ficha.level, pot: t.ficha.potencia };
      const v = PID.val.valueFor(f, t.moeda);
      if (v.fair == null) continue;
      const e = Math.log(v.fair) - Math.log(t.bruto);
      errs.push(e);
      const k = (v.basis || '').replace(/\d+/g, 'N');
      (byBasis[k] = byBasis[k] || []).push(e);
    }
    const sum = (a) => { const s = a.map(Math.abs).sort((x, y) => x - y), m = a.slice().sort((x, y) => x - y); return { n: a.length, typicalErr: +Math.exp(s[s.length >> 1]).toFixed(2), bias: +Math.exp(m[m.length >> 1]).toFixed(2), within25: Math.round(100 * s.filter((x) => x < Math.log(1.25)).length / s.length) + '%' }; };
    const out = { coverage: Math.round(100 * errs.length / test.length) + '%', all: sum(errs), byBasis: {} };
    for (const [k, a] of Object.entries(byBasis)) out.byBasis[k] = sum(a);
    out.fits = PID.val.index().salesModel.fits;
    return out;
  }, { train: sales.slice(0, cut).map(toRow), test: sales.slice(cut).map(toRow) });
  console.log(JSON.stringify(res, null, 1));
  await b.close();
})();
