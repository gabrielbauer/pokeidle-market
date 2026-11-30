// Auto-update check: installed copy of the extension, bump the version on disk, the profile must reload
// itself and the game tab, and the stored data must survive.  usage: node test/autoupdate.js <scratch dir>
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), cp = require('child_process');
const TMP = process.argv[2];
const INST = path.join(TMP, 'installed-ext');
fs.rmSync(INST, { recursive: true, force: true });
cp.execSync(`cp -r ${path.join(__dirname, '..')} ${INST} && rm -rf ${INST}/test ${INST}/server`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const ctx = await chromium.launchPersistentContext(path.join(TMP, 'profile-upd'), { headless: true, channel: 'chromium', args: [`--disable-extensions-except=${INST}`, `--load-extension=${INST}`] });
  await ctx.route('https://pokeidle.io/**', (r) => r.fulfill({ contentType: 'text/html', body: '<html><body>game</body></html>' }));
  const page = await ctx.newPage();
  await page.goto('https://pokeidle.io/');
  await sleep(1500);
  const before = await page.evaluate(async () => {
    const PID = globalThis[Symbol.for('pid')];
    PID.saveSettings({ useServer: false });
    while (!PID.state.loaded) await new Promise((r) => setTimeout(r, 30));
    PID.market._ingestForTest({ t: 'market', aba: 'vitrine', linhas: [{ id: 42, tipo: 'pokemon', pokemonId: 420, qtd: 1, moeda: 'gold', preco: 1e6, vendedorId: 1, ficha: { nome: 'Keep', speciesId: 1, nota: 3.6, level: 100 } }] }, null, null);
    await PID.market.flush();
    window.__marker = 'old page';
    return { open: PID.state.open.size };
  });
  const m = JSON.parse(fs.readFileSync(path.join(INST, 'manifest.json')));
  const from = m.version; m.version = '99.0.0';
  fs.writeFileSync(path.join(INST, 'manifest.json'), JSON.stringify(m, null, 2));
  console.log('stored', before, `| version on disk ${from} -> 99.0.0, waiting for the alarm…`);
  let after = null;
  for (let i = 0; i < 30 && !after; i++) {
    await sleep(5000);
    try {
      after = await page.evaluate(() => (window.__marker ? null : { reloaded: true }));
    } catch { /* navigating */ }
  }
  await sleep(2500);
  const state = await page.evaluate(async () => {
    const PID = globalThis[Symbol.for('pid')];
    while (!PID?.state?.loaded) await new Promise((r) => setTimeout(r, 50));
    return { reloaded: !window.__marker, kept: !!PID.state.open.get(42) };
  });
  const sw = ctx.serviceWorkers()[0];
  const ver = sw ? await sw.evaluate(() => chrome.runtime.getManifest().version) : '?';
  console.log('after:', JSON.stringify({ ...state, runningVersion: ver }));
  await ctx.close();
})().catch((e) => { console.error(e); process.exit(1); });
