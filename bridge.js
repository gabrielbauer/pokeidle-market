// Isolated-world relay: page (MAIN world) <-> background worker. Only forwards requests to localhost.
window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (ev.source !== window || !m || m.__pid !== 'req') return;
  const done = (res) => window.postMessage({ __pid: 'res', id: m.id, ...res }, location.origin);
  try {
    chrome.runtime.sendMessage({ __pid: 'fetch', url: m.url, method: m.method, body: m.body }, (res) => {
      if (chrome.runtime.lastError) done({ ok: false, error: chrome.runtime.lastError.message });
      else done(res || { ok: false, error: 'no reply' });
    });
  } catch (e) { done({ ok: false, error: String(e.message || e) }); } // extension reloaded: page needs a reload
});
