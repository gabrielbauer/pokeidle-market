// End-to-end check against the saved game pages, with a mock game socket + mock market server.
// usage: node test/e2e.js <uploads dir> <out dir>
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const [UP, OUT, ASSETS] = process.argv.slice(2);
const EXT = path.join(__dirname, '..');
const FILES = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'))).content_scripts.find((c) => c.world === 'MAIN').js;
const extSrc = FILES.map((f) => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n;\n');

// Mock socket + server, installed before the extension (so the hook subclasses it).
const MOCK = `
(() => {
  const DB = (globalThis.__mk = { gold: [], orb: [], items: {}, medias: {}, sent: [] });
  class MockWS extends EventTarget {
    constructor(url) { super(); this.url = url; this.readyState = 1; }
    send(data) {
      const m = JSON.parse(data); DB.sent.push(m);
      const reply = (o) => setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(o) })), 20);
      if (m.t === 'market.listar') {
        const all = DB[m.moeda].slice().sort((a, b) => a.preco - b.preco), per = 24;
        reply({ t: 'market', aba: 'vitrine', total: all.length, pagina: m.pagina, porPagina: per, ordem: m.ordem, criterios: m.criterios, linhas: all.slice(m.pagina * per, m.pagina * per + per) });
      } else if (m.t === 'market.itens') {
        const resumo = {};
        for (const [id, rows] of Object.entries(DB.items)) {
          const g = rows.filter((r) => r.moeda === 'gold'), o = rows.filter((r) => r.moeda === 'orb');
          resumo[id] = { anuncios: rows.length, unidades: rows.reduce((a, r) => a + r.qtd, 0), minGold: g.length ? Math.min(...g.map((r) => r.preco)) : null, minOrb: o.length ? Math.min(...o.map((r) => r.preco)) : null };
        }
        reply({ t: 'market', aba: 'itens', resumo, medias: DB.medias });
      } else if (m.t === 'market.historicoGlobal') {
        const all = (DB.hist || []).filter((l) => !m.tipo || l.tipo === m.tipo), per = 30;
        reply({ t: 'market', aba: 'historicoGlobal', pagina: m.pagina, seq: m.seq, porPagina: per, temMais: (m.pagina + 1) * per < all.length, linhas: all.slice(m.pagina * per, m.pagina * per + per) });
      } else if (m.t === 'market.item') {
        reply({ t: 'market', aba: 'item', itemId: m.itemId, moeda: m.moeda, linhas: (DB.items[m.itemId] || []).filter((r) => r.moeda === m.moeda) });
      }
    }
    close() {}
  }
  globalThis.WebSocket = MockWS;
})();`;

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === 'pokeidle.io' && route.request().resourceType() === 'document') {
      const file = { '/market': '854ab896-market_coins.html', '/pokemon': '89985127-pokemon.html' }[u.pathname];
      return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(UP, file)) });
    }
    const asset = (rel) => { const f = path.join(ASSETS, rel); return fs.existsSync(f) ? route.fulfill({ body: fs.readFileSync(f), contentType: rel.endsWith('.css') ? 'text/css' : rel.endsWith('.svg') ? 'image/svg+xml' : rel.endsWith('.gif') ? 'image/gif' : 'image/png' }) : route.abort(); };
    if (u.hostname === 'pokeidle.io' && /\.(png|gif|jpe?g|webp|css|svg)$/.test(u.pathname)) {
      if (u.pathname.startsWith('/img/') || u.pathname.startsWith('/assets/site/assets/ui/')) return asset('pokemon_files/' + path.basename(u.pathname));
      return asset(decodeURIComponent(u.pathname.slice(1)));
    }
    return route.abort(); // no game scripts: keep the saved DOM static
  });
  await ctx.addInitScript({ content: MOCK + '\n' + extSrc });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (/pid|error/i.test(m.text())) console.log('[page]', m.text()); });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));

  // ---------- market page: build a realistic dataset from the saved cards
  await page.goto('https://pokeidle.io/market');
  const cards = await page.evaluate(() => [...document.querySelectorAll('.cm-card')].map((c) => ({
    id: Number(c.querySelector('[data-fav]')?.dataset.fav),
    nome: c.querySelector('.cm-nome-txt')?.textContent.trim(),
    lv: Number((c.querySelector('.cm-sub')?.textContent || '').replace(/\D/g, '')),
    pot: Number((c.querySelector('.cm-pot')?.textContent || '').replace(/\D/g, '')),
    nota: Number((c.querySelector('.pk-selo-n')?.textContent || '').replace('N ', '').replace(',', '.')),
    preco: Number(c.querySelector('.cm-preco')?.title.replace(/\D/g, '')),
  })));
  console.log('cards on saved market page:', cards.length, cards.slice(0, 3));

  const result = await page.evaluate(async (cards) => {
    const PID = globalThis[Symbol.for('pid')], DB = globalThis.__mk;
    const now = Date.now();
    const spOf = new Map(); let nextSp = 2500;
    const row = (o) => ({
      id: o.id, expiraEm: now + 3 * 864e5, dias: 3, vendedor: o.seller || 'S' + o.id, vendedorId: o.sellerId || o.id, tipo: 'pokemon', itemId: null, pokemonId: o.pid || o.id * 10, qtd: 1,
      ficha: { id: o.pid || o.id * 10, nome: o.nome, nota: o.nota, level: o.lv, potencia: o.pot, quality: 1.5, shiny: !!o.shiny, speciesId: o.sp, looktype: 60000, ivTotal: 100, refinoTotal: 0, ivs: {}, stats: {} },
      preco: o.preco, moeda: o.moeda || 'gold', estado: 'aberto', criadoEm: now - 36e5, compravelEm: now - 35e5, comprador: null, favoritos: 0,
    });
    let id = 9000000;
    for (const c of cards) {
      if (!spOf.has(c.nome)) spOf.set(c.nome, nextSp++);
      const sp = spOf.get(c.nome);
      DB.gold.push(row({ ...c, sp }));
      // comparables: 6 per species, a bit better and pricier, plus one parked troll price
      for (let k = 0; k < 6; k++) DB.gold.push(row({ id: id++, nome: c.nome, sp, lv: c.lv, pot: c.pot, nota: +(c.nota + 0.05 * (k + 1)).toFixed(3), preco: Math.round(c.preco * (1.2 + 0.1 * k)) }));
      DB.gold.push(row({ id: id++, nome: c.nome, sp, lv: c.lv, pot: c.pot, nota: c.nota + 1, preco: 20e9 }));
    }
    // Brave Nidoking (species 2023) for the ficha page, in both currencies
    const nk = [];
    for (let k = 0; k < 10; k++) nk.push(row({ id: id++, nome: 'Brave Nidoking', sp: 2023, lv: 100, pot: 3 + (k % 2), nota: +(3.5 + 0.08 * k).toFixed(3), preco: 15e6 + k * 2e6 }));
    for (let k = 0; k < 6; k++) nk.push(row({ id: id++, nome: 'Brave Nidoking', sp: 2023, lv: 100, pot: 4, nota: +(3.55 + 0.05 * k).toFixed(3), preco: 3 + k, moeda: 'orb' }));
    for (const r of nk) DB[r.moeda].push(r);
    // Leavanny (gems): a cluster at 5-8 gems around Lv 100-200 plus very high-level expensive ones
    for (let k = 0; k < 8; k++) DB.orb.push(row({ id: id++, nome: 'Leavanny', sp: 542, lv: 100 + k * 12, pot: 1 + (k % 2), nota: +(3.52 + 0.03 * k).toFixed(3), preco: 5 + (k % 4), moeda: 'orb' }));
    for (let k = 0; k < 4; k++) DB.orb.push(row({ id: id++, nome: 'Leavanny', sp: 542, lv: 1031 + k * 40, pot: 5, nota: 3.9, preco: 190 + k * 30, moeda: 'orb' }));
    // items
    const it = (id, itemId, moeda, preco, qtd) => ({ id, expiraEm: null, vendedor: 'I' + id, vendedorId: id, tipo: 'item', itemId, pokemonId: null, qtd, ficha: { npc: 0, nome: itemId === 70011 ? 'Key Fragment' : 'AoE TM Disk Piece', icone: '', categoria: 'key-item' }, preco, moeda, estado: 'aberto', criadoEm: now - 1e7, compravelEm: now - 1e7 });
    DB.items = { 70011: [it(1, 70011, 'gold', 850e6, 4), it(2, 70011, 'gold', 700e6, 1), it(3, 70011, 'orb', 198, 3)], 40530: [it(4, 40530, 'gold', 30e6, 2), it(5, 40530, 'orb', 6, 10)] };
    // price table: 70 real Nidoking sales (coins) at ~16-19M, 40 item sales, plus deposits and an auction row to ignore
    DB.hist = [];
    for (let k = 0; k < 70; k++) DB.hist.push({ id: 500000 + k, em: now - k * 3600e3, tipo: 'pokemon', moeda: 'gold', qtd: 1, bruto: 16e6 + (k % 4) * 1e6, vendedor: 'v' + k, comprador: 'c' + k, pokemonId: 777000 + k, ficha: { speciesId: 2023, nome: 'Brave Nidoking', nota: 3.6 + (k % 5) * 0.03, level: 100, shiny: false, potencia: 3, quality: 1.5 } });
    // real format: no itemId / qtd, ficha null, quantity and name only in descricao
    for (let k = 0; k < 40; k++) DB.hist.push({ id: 600000 + k, em: now - k * 1800e3, tipo: 'item', descricao: `${1 + (k % 3)}× Key Fragment`, moeda: k % 2 ? 'orb' : 'gold', bruto: (k % 2 ? 175 : 800e6) * (1 + (k % 3)), vendedor: 'iv' + k, comprador: 'ic' + k, pokemonId: null, ficha: null });
    DB.hist.push({ id: 1, em: now, tipo: 'deposito', moeda: 'orb', bruto: 100 }, { id: 2, em: now, tipo: 'pokemon', moeda: 'orb', bruto: 9999, leilao: true, ficha: { speciesId: 2023, leilao: true } });
    DB.medias = { 70011: { gold: { media: 842640636, unidades: 1912 }, orb: { media: 179, unidades: 11562 } }, 40530: { gold: { media: 32e6, unidades: 300 }, orb: { media: 6, unidades: 900 } } };

    // game socket + hello
    const ws = new WebSocket('wss://pokeidle.io/ws');
    let gameSaw = 0;
    ws.addEventListener('message', () => gameSaw++); // the "game" listener: must not see our replies
    ws.send(JSON.stringify({ t: 'hello', nick: 'x', token: 't', delta: 1 }));
    PID.state.helloAt -= 7000;
    PID.saveSettings({ autoScan: false, delayMs: 300, jitterMs: 0 });
    while (!PID.state.loaded) await new Promise((r) => setTimeout(r, 50));
    await PID.market.wipe();

    const t0 = Date.now();
    await PID.market.runScan();
    const scan1 = { ms: Date.now() - t0, result: PID.state.scan.lastResult, open: PID.state.open.size, sent: DB.sent.length, gameSaw };

    // simulate market activity: 4 Nidokings sold (gone), one relisted by same seller, one expired, item partial sale
    const gold = DB.gold;
    const nkGold = gold.filter((r) => r.ficha.speciesId === 2023);
    const sold = nkGold.slice(0, 4);
    DB.gold = gold.filter((r) => !sold.includes(r));
    const exp = DB.gold.find((r) => r.ficha.speciesId !== 2023); exp.expiraEm = Date.now() - 1000;
    DB.gold = DB.gold.filter((r) => r !== exp);
    DB.items[70011][0].qtd = 1; // 3 units sold
    nkGold[5].preco += 1e6; // price edit
    // a seller edits a coin listing into gems (same listing id)
    const sw = DB.gold.find((r) => r.ficha.nome === 'Camerupt');
    DB.gold = DB.gold.filter((r) => r !== sw);
    DB.orb.push({ ...sw, preco: 114, moeda: 'orb' });
    globalThis.__swId = sw.id;
    await PID.market.runScan();
    // relist one sold Nidoking (same pokemonId + seller) as a new listing
    DB.gold.push({ ...sold[3], id: 99999999, preco: sold[3].preco + 5e5 });
    await PID.market.runScan();
    await PID.market.flush();
    const types = {}; for (const e of PID.state.events) types[e.type] = (types[e.type] || 0) + 1;
    const deals = await PID.val.dealsAsync();
    const good = deals.filter((d) => d.discount != null && d.discount >= 0.15).length;
    const parked = deals.filter((d) => d.parked).length;
    const realSales = PID.state.events.filter((e) => e.type === 'sale').length;
    const nkVal = PID.val.valueFor({ sp: 2023, shiny: false, nota: 3.66, lv: 100 }, 'gold');
    const swap = PID.val.swapOptions(5e9).options.map((o) => ({ name: o.name, buy: o.buy, sell: o.sell, net: o.net, cpg: Math.round(o.coinsPerGem), vsRate: Math.round(o.vsRate * 100), units: o.units, gems: o.gems }));
    const kf = PID.val.itemValue(70011, 'orb');
    const itemSales = PID.state.events.filter((e) => e.type === 'sale' && e.kind === 'item');
    globalThis.__extra = { itemSales: itemSales.length, itemSaleSample: itemSales[0] && { itemId: itemSales[0].f.itemId, qty: itemSales[0].qty, price: itemSales[0].price }, keyFragOrb: { realUnits: kf.realUnits, realAvg: kf.realAvg }, realSales, nkFair: nkVal.fair, nkBasis: nkVal.basis, nkConf: nkVal.conf, swap };
    const swr = PID.state.open.get(globalThis.__swId);
    const switched = { moeda: swr?.moeda, gk: swr?.gk, price: swr?.price };
    const suspects = (await PID.val.dealsAsync()).filter((d) => d.suspect).length;
    const leav = (await PID.val.dealsAsync()).filter((d) => d.r.f.sp === 542).map((d) => [d.r.f.lv, d.r.price, Math.round(d.v.fair), d.discount == null ? null : Math.round(d.discount * 100)]);
    return { extra: globalThis.__extra, switched, suspects, leav, scan1, types, open: PID.state.open.size, deals: deals.length, good, parked, rate: PID.val.rate(), stored: await PID.db.count('events'), gameSaw };
  }, cards);
  console.log(JSON.stringify(result, null, 1));

  // fake Itens list (same markup as the game's cmi-linha rows)
  const chips = await page.evaluate(async () => {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:20px;top:20px;width:520px;z-index:99999;background:#2a1820;padding:10px';
    box.innerHTML = [[70011, 'Key Fragment', '842.404.980', 181], [40530, 'AoE TM Disk Piece', '30.000.000', 6]].map(([id, n, g, o]) => `<button class="cmi-linha" data-item="${id}"><span class="cmi-ico"></span><span class="cmi-nome"><b>${n}</b><i>164 listing(s)</i></span><span class="cmi-precos"><span class="cmi-de"><i>From:</i>${g}</span><span class="cmi-de"><i>From:</i>${o}</span></span></button>`).join('');
    document.body.appendChild(box);
    await new Promise((r) => setTimeout(r, 400));
    return [...box.querySelectorAll('.pid-swap')].map((c) => c.textContent + ' | ' + c.title.slice(0, 110));
  });
  console.log('item chips:', chips);
  await page.evaluate(() => { const u = JSON.parse(localStorage.getItem('pid.ui')); u.open = false; localStorage.setItem('pid.ui', JSON.stringify(u)); globalThis[Symbol.for('pid')].panel && document.getElementById('pid-panel-host')?.remove(); });
  await page.screenshot({ path: path.join(OUT, 'itens.png'), clip: { x: 0, y: 0, width: 620, height: 420 } });
  // persist db for the ficha page (same origin), then check cards got badges
  await page.waitForTimeout(600);
  const badges = await page.evaluate(() => [...document.querySelectorAll('.cm-card .pid-badge')].map((b) => b.textContent));
  console.log('badges:', badges.length, badges.slice(0, 6));
  await page.evaluate(() => { document.querySelector('.cm-card').scrollIntoView(); });
  await page.screenshot({ path: path.join(OUT, 'market.png') });
  await page.evaluate(() => globalThis[Symbol.for('pid')].panel.open('deals'));
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, 'panel.png') });

  // ---------- pokemon detail page: data comes back from IndexedDB
  await page.evaluate(() => { const u = JSON.parse(localStorage.getItem('pid.ui')); u.open = false; localStorage.setItem('pid.ui', JSON.stringify(u)); });
  await page.goto('https://pokeidle.io/pokemon');
  await page.waitForTimeout(1200);
  const ficha = await page.evaluate(() => {
    const PID = globalThis[Symbol.for('pid')];
    return { parsed: PID.inject.parseFicha(document.getElementById('ficha')), open: PID.state.open.size, events: PID.state.events.length, card: document.querySelector('#ficha .pidv')?.innerText };
  });
  console.log(JSON.stringify(ficha, null, 1));
  await page.evaluate(() => document.querySelector('#ficha .pidv')?.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: path.join(OUT, 'ficha.png') });
  // "Raciocínio do valor" panel: commodity case, then a high-nota (comparables) case
  await page.evaluate(() => document.querySelector('#ficha .fi-heroi')?.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(900);
  const why1 = await page.evaluate(() => document.querySelector('.pid-why')?.innerText.slice(0, 400));
  console.log('why (commodity):', JSON.stringify(why1));
  await page.screenshot({ path: path.join(OUT, 'why-commodity.png') });
  await page.evaluate(() => { const n = document.querySelector('.fi-nota-num'); n.dataset.nota = '3.95'; n.textContent = '3,950'; });
  await page.waitForTimeout(900);
  const why2 = await page.evaluate(() => document.querySelector('.pid-why')?.innerText.slice(0, 600));
  console.log('why (comparables):', JSON.stringify(why2));
  await page.screenshot({ path: path.join(OUT, 'why-comps.png') });
  await page.evaluate(() => document.querySelector('.pid-why button[data-a="orb"]').click());
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, 'why-gems.png') });
  // close (x), then reopen from the market value card
  // like a game modal: everything in <body> except the detail screen becomes inert
  await page.evaluate(() => { for (const el of document.body.children) if (el.id !== 'ficha') el.inert = true; });
  // real mouse clicks (page.mouse), not el.click(): inert only blocks real input
  const box = await page.evaluate(() => { const r = document.querySelector('.pid-why button[data-a="gold"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await page.mouse.click(box.x, box.y); await page.waitForTimeout(500);
  console.log('why click under inert body:', await page.evaluate(() => document.querySelector('.pid-why button[data-a="gold"]').classList.contains('on')));
  const cbox = await page.evaluate(() => { const r = document.querySelector('.pid-why button[data-a="close"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await page.mouse.click(cbox.x, cbox.y); await page.waitForTimeout(700);
  console.log('why closed by real click:', await page.evaluate(() => document.querySelector('.pid-why').hidden));
  await page.evaluate(() => { for (const el of document.body.children) el.inert = false; document.querySelector('#ficha .pid-why-open')?.click(); });
  await page.waitForTimeout(700);
  const closeTest = await page.evaluate(async () => {
    const w = () => new Promise((r) => setTimeout(r, 600));
    document.querySelector('.pid-why button[data-a="close"]').click(); await w();
    const closed = { panelHidden: document.querySelector('.pid-why').hidden, reopenButton: !!document.querySelector('#ficha .pid-why-open') };
    document.querySelector('#ficha .pid-why-open').click(); await w();
    return { closed, reopened: { panelVisible: !document.querySelector('.pid-why').hidden, reopenButtonGone: !document.querySelector('#ficha .pid-why-open') } };
  });
  console.log('why close/reopen:', JSON.stringify(closeTest));
  // a "Novo anúncio" form as the game renders it (passoPreco)
  const sug = await page.evaluate(async () => {
    document.getElementById('ficha').classList.add('hidden');
    const d = document.createElement('div');
    d.className = 'modal-caixa caixa-confirmar';
    d.style.cssText = 'position:fixed;left:30px;top:30px;width:480px;z-index:99999;background:#3a2029;color:#fff;padding:12px';
    d.innerHTML = `<div class="dlg-ator novo"><span class="dlg-ator-nome">Brave Nidoking</span><span class="dlg-ator-sub">Nv 100</span></div>
      <div class="cm-form"><label>Preço por unidade <input id="cm-preco" type="number" value="1"></label>
      <div class="cm-moedas"><button type="button" class="cm-moeda on" data-moeda="gold">Coins</button><button type="button" class="cm-moeda" data-moeda="orb">Gemas</button></div></div>`;
    document.body.appendChild(d);
    const inp = d.querySelector('#cm-preco'); let inputs = 0; inp.oninput = () => inputs++;
    d.querySelector('.cm-moedas').onclick = (ev) => { for (const b of d.querySelectorAll('.cm-moeda')) b.classList.toggle('on', b === ev.target.closest('.cm-moeda')); };
    await new Promise((r) => setTimeout(r, 400));
    const box = d.querySelector('.pid-sug');
    box?.querySelector('button[data-m="orb"]')?.click();
    return { text: box?.innerText, value: inp.value, inputs, orbOn: d.querySelector('.cm-moeda[data-moeda="orb"]').classList.contains('on') };
  });
  console.log('listing dialog:', JSON.stringify(sug, null, 1));
  await page.screenshot({ path: path.join(OUT, 'anuncio.png'), clip: { x: 0, y: 0, width: 560, height: 330 } });
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
