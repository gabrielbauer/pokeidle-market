// Hidden tab: UI listeners are skipped, data work continues, one catch-up flush when visible again.
// usage: node test/hidden.js
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const EXT = path.join(__dirname, '..');
const files = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'))).content_scripts.find((c) => c.world === 'MAIN').js;
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  await p.route('https://pokeidle.io/**', (r) => r.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' }));
  // a controllable document.hidden, installed before the extension
  await p.addInitScript({ content: `(() => { let h = false; Object.defineProperty(document, 'hidden', { get: () => h, configurable: true });
    window.__setHidden = (v) => { h = v; document.dispatchEvent(new Event('visibilitychange')); }; })();\n` + files.map((f) => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n;\n') });
  await p.goto('https://pokeidle.io/');
  const out = await p.evaluate(async () => {
    const PID = globalThis[Symbol.for('pid')];
    PID.saveSettings({ useServer: false, autoScan: false });
    while (!PID.state.loaded) await new Promise((r) => setTimeout(r, 30));
    let ui = 0, data = 0;
    PID.subscribe(() => ui++, { label: 'test ui', ui: true });
    PID.subscribe(() => data++, { label: 'test data' });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    window.__setHidden(true);
    for (let i = 0; i < 3; i++) { PID.bump(); await wait(1200); }
    const hidden = { ui, data };
    window.__setHidden(false);
    await wait(1300);
    return { hidden, afterVisible: { ui, data }, logAll: PID.settings.logAll, settingsVersion: PID.settings.settingsVersion };
  });
  console.log(JSON.stringify(out));
  await b.close();
})();
