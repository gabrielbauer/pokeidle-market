// Multi-profile test: the real unpacked extension in TWO separate Chromium profiles, the real local
// server (SQLite), and a mocked game WebSocket (Playwright routeWebSocket).
// usage: node test/profiles.js <dir with saved html> <scratch dir>   (server must run on :47321)
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const [UP, TMP] = process.argv.slice(2);
const EXT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// one shared fake market
const now = Date.now();
const row = (id, nome, sp, nota, preco, moeda = 'gold') => ({
  id, expiraEm: now + 3 * 864e5, dias: 3, vendedor: 'S' + id, vendedorId: id, tipo: 'pokemon', itemId: null, pokemonId: id * 10, qtd: 1,
  ficha: { id: id * 10, nome, nota, level: 100, potencia: 2, quality: 1.5, shiny: false, speciesId: sp, looktype: 60000 + sp, ivTotal: 100, ivs: {}, stats: {} },
  preco, moeda, estado: 'aberto', criadoEm: now - 36e5, compravelEm: now - 35e5,
});
const MARKET = { gold: [], orb: [] };
for (let k = 0; k < 60; k++) MARKET.gold.push(row(5000 + k, 'Brave Nidoking', 2023, +(3.5 + k * 0.01).toFixed(3), 20e6 + k * 5e5));
for (let k = 0; k < 30; k++) MARKET.orb.push(row(6000 + k, 'Brave Nidoking', 2023, +(3.5 + k * 0.02).toFixed(3), 4 + (k % 5), 'orb'));
let served = { a: 0, b: 0 };

async function profile(name) {
  const ctx = await chromium.launchPersistentContext(path.join(TMP, 'profile-' + name), {
    headless: true, channel: 'chromium', args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  await ctx.route('https://pokeidle.io/**', (route) => {
    const u = new URL(route.request().url());
    if (route.request().resourceType() === 'document') {
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><title>x</title></head><body><h1>game</h1><script>window.ws=new WebSocket("wss://pokeidle.io/ws");ws.onopen=()=>ws.send(JSON.stringify({t:"hello",nick:"' + name + '-nick",token:"x",delta:1}));window.gameSaw=0;ws.onmessage=e=>{if(e.data.includes("\\"market\\""))gameSaw++;};</script></body></html>' });
    }
    return route.abort();
  });
  await ctx.routeWebSocket('wss://pokeidle.io/ws', (ws) => {
    ws.onMessage((data) => {
      const m = JSON.parse(String(data));
      if (m.t === 'market.listar') {
        served[name]++;
        const all = MARKET[m.moeda].slice().sort((x, y) => x.preco - y.preco), per = 24;
        ws.send(JSON.stringify({ t: 'market', aba: 'vitrine', total: all.length, pagina: m.pagina, porPagina: per, ordem: m.ordem, criterios: [], linhas: all.slice(m.pagina * per, m.pagina * per + per) }));
      } else if (m.t === 'market.itens') ws.send(JSON.stringify({ t: 'market', aba: 'itens', resumo: {}, medias: { 70011: { gold: { media: 842640636, unidades: 1912 }, orb: { media: 179, unidades: 11562 } } } }));
    });
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`[${name} pageerror]`, e.message));
  page.on('console', (m) => { if (/\[pid\]/.test(m.text())) console.log(`[${name}]`, m.text()); });
  await page.goto('https://pokeidle.io/');
  return { ctx, page };
}

const state = (page) => page.evaluate(() => {
  const PID = globalThis[Symbol.for('pid')];
  if (!PID?.syncState) return { loaded: false };
  const y = PID.syncState;
  return { connected: y.connected, err: y.lastError, lease: y.lease.granted, holder: y.lease.nick, seq: y.seq, open: PID.state.open.size, events: PID.state.events.length, scanEnd: PID.state.scan.lastEnd, gameSaw: window.gameSaw };
});

(async () => {
  const A = await profile('a');
  const B = await profile('b');
  // speed up: settings per profile (shorter scan interval doesn't matter: the first scan starts at once)
  for (const P of [A, B]) await P.page.evaluate(() => globalThis[Symbol.for('pid')].saveSettings({ delayMs: 300, jitterMs: 0 }));

  for (let i = 0; i < 16; i++) {
    await sleep(3000);
    const [a, b] = [await state(A.page), await state(B.page)];
    console.log(`t=${(i + 1) * 3}s A`, JSON.stringify(a), '\n        B', JSON.stringify(b), '\n        served', JSON.stringify(served));
    if (a.scanEnd && (a.open > 0 && b.open > 0) && (a.scanEnd || b.scanEnd) && i > 6) break;
  }
  // one profile sees a sale: remove 3 listings, scan twice with the scanner, the other must get the events
  const scannerPage = (await state(A.page)).lease ? A.page : B.page;
  const otherPage = scannerPage === A.page ? B.page : A.page;
  MARKET.gold.splice(0, 3);
  for (let k = 0; k < 2; k++) await scannerPage.evaluate(() => globalThis[Symbol.for('pid')].market.runScan());
  await scannerPage.evaluate(() => globalThis[Symbol.for('pid')].market.flush());
  // the other profile pulls on its own 15 s sync loop: wait for it (a manual tick is skipped while one runs)
  let other;
  for (let i = 0; i < 20; i++) {
    await otherPage.evaluate(() => globalThis[Symbol.for('pid')].sync.tick());
    other = await otherPage.evaluate(() => { const S = globalThis[Symbol.for('pid')].state; return { open: S.open.size, gone: S.events.filter((e) => e.type === 'gone').length }; });
    if (other.gone >= 3) break;
    await sleep(1000);
  }
  console.log('other profile after sync:', JSON.stringify(other));
  const health = await (await fetch('http://127.0.0.1:47321/health')).json();
  console.log('server:', JSON.stringify(health));
  await A.ctx.close(); await B.ctx.close();
})().catch((e) => { console.error(e); process.exit(1); });
