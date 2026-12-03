// Stones on real data: open stone listings + real stone sales from a DB export, priced "as of" the export.
// usage: node test/stones.js <stones.json> <dir with saved html> <dir with unzipped *_files> <out dir>
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const [DATA, UP, ASSETS, OUT] = process.argv.slice(2);
const EXT = path.join(__dirname, '..');
const files = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'))).content_scripts.find((c) => c.world === 'MAIN').js;
const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
data.myNicks = process.env.MY_NICKS || '';
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await p.route('**/*', (route) => { const u = new URL(route.request().url());
    if (u.hostname === 'pokeidle.io' && route.request().resourceType() === 'document') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(UP, '89985127-pokemon.html')) });
    if (u.hostname === 'pokeidle.io' && /\.(css|png)$/.test(u.pathname)) { const rel = u.pathname.startsWith('/img/') || u.pathname.startsWith('/assets/site/assets/ui/') ? 'pokemon_files/' + path.basename(u.pathname) : decodeURIComponent(u.pathname.slice(1)); const f = path.join(ASSETS, rel); return fs.existsSync(f) ? route.fulfill({ body: fs.readFileSync(f), contentType: u.pathname.endsWith('.css') ? 'text/css' : 'image/png' }) : route.abort(); }
    return route.abort(); });
  await p.addInitScript({ content: files.map((f) => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n;\n') });
  await p.goto('https://pokeidle.io/pokemon');
  const res = await p.evaluate(async (data) => {
    const PID = globalThis[Symbol.for('pid')];
    PID.saveSettings({ useServer: false, autoScan: false });
    while (!PID.state.loaded) await new Promise((r) => setTimeout(r, 30));
    PID.val._now = data.now;
    if (data.myNicks) PID.saveSettings({ myNicks: data.myNicks });
    PID.market._ingestForTest({ t: 'market', aba: 'item', linhas: data.rows }, null, null);
    PID.market.ingestHistory({ linhas: data.hist });
    await new Promise((r) => setTimeout(r, 2200));
    PID.val.index();
    const qs = PID.val.stoneQuotes().filter((q) => q.sales || q.book);
    return qs.map((q) => ({ stone: q.name, sold24h: q.units24h, salesPrice: q.ref && Math.round(q.ref), wall: q.wall, intruders: q.bookIntruders?.length ? `${q.bookIntruders.length} (${q.intruderUnits} un)` : '', fair: q.fair && Math.round(q.fair), listAt: q.list, mode: q.mode, conf: q.conf }));
  }, data);
  console.table(res);
  // panel tab + one stone's detail
  await p.evaluate(() => { document.getElementById('ficha').classList.add('hidden'); globalThis[Symbol.for('pid')].panel.open('stones'); });
  await p.waitForTimeout(800);
  await p.mouse.click(300, 236); // first stone row (inside the panel's closed shadow root)
  await p.waitForTimeout(600);
  await p.screenshot({ path: path.join(OUT, 'stones-panel.png') });
  // "Novo anúncio" for a stone (markup as the game renders it)
  const sug = await p.evaluate(async () => {
    const PID = globalThis[Symbol.for('pid')];
    document.getElementById('pid-panel-host')?.remove();
    const id = PID.val.stoneQuotes()[0].itemId;
    const d = document.createElement('div');
    d.className = 'modal-caixa caixa-confirmar';
    d.style.cssText = 'position:fixed;left:30px;top:30px;width:480px;z-index:99999;background:#3a2029;color:#fff;padding:12px';
    d.innerHTML = `<div class="dlg-ator novo"><span class="dlg-ator-arte"><span class="dlg-ator-fig" data-dlg-item="${id}" data-dlg-px="44"></span></span><span class="dlg-ator-nome">Pedra</span></div>
      <div class="cm-form"><label>Preço por unidade <input id="cm-preco" type="number" value="1"></label>
      <div class="cm-moedas"><button type="button" class="cm-moeda on" data-moeda="gold">Coins</button><button type="button" class="cm-moeda" data-moeda="orb">Gemas</button></div></div>`;
    document.body.appendChild(d);
    await new Promise((r) => setTimeout(r, 600));
    const box = d.querySelector('.pid-sug'); box?.querySelector('button[data-m]')?.click();
    return { text: box?.innerText, value: d.querySelector('#cm-preco').value };
  });
  console.log('dialog:', JSON.stringify(sug));
  await p.screenshot({ path: path.join(OUT, 'stones-dialog.png'), clip: { x: 0, y: 0, width: 560, height: 360 } });
  await b.close();
})();
