// Background service worker: the only part allowed to talk to the local database server
// (the game page's CSP can't block it). Requests come from bridge.js.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg || msg.__pid !== 'fetch') return;
  const { url, method = 'GET', body } = msg;
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) { reply({ ok: false, error: 'only localhost' }); return; }
  fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
    .then(async (r) => reply(r.ok ? { ok: true, data: await r.json() } : { ok: false, error: 'HTTP ' + r.status }))
    .catch((e) => reply({ ok: false, error: String(e.message || e) }));
  return true; // async reply
});

// ---------------------------------------------------------------- auto-update
// Unpacked extensions are read from disk. When update.sh drops a new version into the folder, every
// profile notices within a minute: it reloads the extension and then the game tab(s).
// Stored data is untouched: it lives in the local server's SQLite file and in pokeidle.io's IndexedDB.
async function checkForUpdate() {
  try {
    const disk = await (await fetch(chrome.runtime.getURL('manifest.json') + '?t=' + Date.now(), { cache: 'no-store' })).json();
    const running = chrome.runtime.getManifest().version;
    if (disk.version && disk.version !== running) {
      await chrome.storage.local.set({ reloadTabsAfterUpdate: { from: running, to: disk.version, at: Date.now() } });
      chrome.runtime.reload();
    }
  } catch (e) { /* a half-copied folder: try again next minute */ }
}
async function afterUpdate() {
  const { reloadTabsAfterUpdate: u } = await chrome.storage.local.get('reloadTabsAfterUpdate');
  if (!u) return;
  await chrome.storage.local.remove('reloadTabsAfterUpdate');
  // let the new version finish registering its content scripts first, or the tab gets the old ones
  await new Promise((r) => setTimeout(r, 4000));
  const tabs = await chrome.tabs.query({ url: 'https://pokeidle.io/*' });
  for (const t of tabs) chrome.tabs.reload(t.id);
}
chrome.alarms.create('pid-update', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'pid-update') checkForUpdate(); });
chrome.runtime.onStartup.addListener(afterUpdate);
chrome.runtime.onInstalled.addListener(afterUpdate);
afterUpdate();
