// Traker — relays responses captured by capture-main.js (page world) to the service worker.
// Only well-formed messages from this same page are forwarded, at a bounded rate.
let windowStart = 0;
let count = 0;

window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== location.origin) return;
  const m = e.data;
  if (!m || m.__traker !== 1 || typeof m.url !== 'string' || m.url.length > 2048 || !m.data || typeof m.data !== 'object') return;
  const now = Date.now();
  if (now - windowStart > 10_000) { windowStart = now; count = 0; }
  if (++count > 30) return;
  try {
    chrome.runtime.sendMessage({ cmd: 'capture', url: m.url, data: m.data }).catch(() => {});
  } catch { /* extension reloaded: ignore until the page is refreshed */ }
});
