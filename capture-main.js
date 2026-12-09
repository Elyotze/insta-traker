// Traker — passive capture (runs in the instagram.com page world).
// Instagram already downloads follower lists, notifications and follow/unfollow results while
// you browse. This copies those responses (read-only) to the extension so history keeps
// growing between scans, without a single extra request.
(() => {
  if (window.__trakerCapture) return;
  window.__trakerCapture = true;

  const RX = /\/api\/v1\/(friendships\/(\d+\/(followers|following)|destroy\/\d+|create\/\d+|remove_follower\/\d+)\/|news\/inbox\/|media\/\d+(_\d+)?\/list_reel_media_viewer\/)/;
  const MAX = 3_000_000;

  const post = (url, data) => {
    try { window.postMessage({ __traker: 1, url: String(url), data }, location.origin); } catch { /* ignore */ }
  };
  const postText = (url, text) => {
    if (!text || text.length > MAX) return;
    try { post(url, JSON.parse(text.replace(/^for \(;;\);/, ''))); } catch { /* not JSON */ }
  };

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === 'string' ? args[0] : args[0] instanceof URL ? args[0].href : args[0]?.url;
      if (url && RX.test(url) && res.ok) res.clone().text().then((t) => postText(url, t)).catch(() => {});
    } catch { /* never break Instagram */ }
    return res;
  };

  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__trakerUrl = url;
    return open.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...a) {
    const url = this.__trakerUrl;
    if (url && RX.test(String(url))) {
      this.addEventListener('load', () => {
        try {
          if (this.status < 200 || this.status >= 300) return;
          if (this.responseType === '' || this.responseType === 'text') postText(url, this.responseText);
          else if (this.responseType === 'json' && this.response) post(url, this.response);
        } catch { /* ignore */ }
      });
    }
    return send.apply(this, a);
  };
})();
