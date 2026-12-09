// Traker — on instagram.com profiles, a small pill shows your relation with that account
// (follows you since…, unfollowed you…, friend, favourite). Click it to open the profile in Traker.
(() => {
  if (window.__trakerOverlay) return;
  window.__trakerOverlay = true;

  const RESERVED = new Set(['explore', 'reels', 'reel', 'direct', 'accounts', 'p', 'stories', 'tv', 'about', 'legal',
    'developer', 'web', 'emails', 'challenge', 'session', 'privacy', 'terms', 'directory', 'your_activity',
    'notifications', 'lite', 'api', 'oauth', 'graphql', 'static', 'data', 'nametag', 'create', 'live', 'ar']);
  let current = null;
  let hiddenFor = null;
  let host = null;

  const usernameFromPath = () => {
    const m = location.pathname.match(/^\/([A-Za-z0-9._]{1,30})\/?(?:(?:reels|tagged|saved|followers|following|related_profiles)\/?)?$/);
    return m && !RESERVED.has(m[1].toLowerCase()) ? m[1] : null;
  };

  const fmt = (t) => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
  const ago = (t) => {
    const d = Math.round((Date.now() - t) / 864e5);
    if (d < 1) return 'aujourd’hui';
    if (d < 30) return `il y a ${d} j`;
    if (d < 365) return `il y a ${Math.round(d / 30)} mois`;
    return `il y a ${Math.round(d / 365)} an${d >= 730 ? 's' : ''}`;
  };

  function describe(r) {
    if (r.noSelf || r.noData || r.isSelf) return null;
    const star = r.watched ? '★ ' : '';
    const since = r.since ? ` depuis le ${fmt(r.since)}` : '';
    if (r.followsYou && r.youFollow) return { tone: 'ok', text: `${star}Ami · te suit${since}` };
    if (r.followsYou) return { tone: 'ok', text: `${star}Te suit${since}` };
    if (r.lostAt && !r.unavailable) return { tone: 'bad', text: `${star}T’a unfollow ${ago(r.lostAt)}${r.fast ? ' · follow/unfollow' : ''}` };
    if (r.youFollow) return { tone: 'warn', text: `${star}Ne te suit pas en retour` };
    return { tone: 'muted', text: `${star}Ne te suit pas` };
  }

  function ensureHost() {
    if (host?.isConnected) return host;
    host = document.createElement('div');
    host.id = 'traker-pill';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      :host { all: initial; position: fixed; right: 20px; bottom: 84px; z-index: 2147483000; } /* above Instagram's Messages button */
      .p { display: flex; align-items: center; gap: 8px; height: 36px; padding: 0 6px 0 12px; border-radius: 999px;
        font: 500 13px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; letter-spacing: -.01em;
        background: rgba(255,255,255,.92); color: #0a0a0a; border: 1px solid rgba(0,0,0,.08);
        box-shadow: 0 8px 28px -8px rgba(0,0,0,.25); backdrop-filter: blur(12px); cursor: pointer;
        animation: in .25s cubic-bezier(.2,.8,.2,1); max-width: min(420px, calc(100vw - 40px)); }
      @media (prefers-color-scheme: dark) { .p { background: rgba(24,24,27,.92); color: #fafafa; border-color: rgba(255,255,255,.1); } }
      @keyframes in { from { opacity: 0; transform: translateY(6px); } }
      .d { width: 7px; height: 7px; border-radius: 50%; flex: none; background: #a1a1aa; }
      .ok .d { background: #22c55e; } .bad .d { background: #f43f5e; } .warn .d { background: #f59e0b; }
      .t { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .b { font-weight: 650; opacity: .45; font-size: 11px; letter-spacing: .02em; }
      .x { all: unset; width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; opacity: .45; cursor: pointer; font-size: 15px; }
      .x:hover { opacity: 1; background: rgba(127,127,127,.15); }
    </style><div class="p" title="Ouvrir dans Traker"><span class="d"></span><span class="t"></span><span class="b">TRAKER</span><button class="x" title="Masquer">×</button></div>`;
    root.querySelector('.x').addEventListener('click', (e) => { e.stopPropagation(); hiddenFor = current; host.remove(); });
    root.querySelector('.p').addEventListener('click', () => {
      const r = host.__r;
      if (r?.pk) chrome.runtime.sendMessage({ cmd: 'openDashboard', accId: r.accId, pk: r.pk }).catch(() => {});
    });
    return host;
  }

  async function update() {
    const u = usernameFromPath();
    if (u === current) return;
    current = u;
    if (!u || hiddenFor === u) { host?.remove(); return; }
    let r;
    try { r = await chrome.runtime.sendMessage({ cmd: 'relation', username: u }); } catch { return; }
    if (u !== current) return;
    const d = r?.ok && !r.disabled ? describe(r) : null;
    if (!d) { host?.remove(); return; }
    const h = ensureHost();
    h.__r = r;
    const p = h.shadowRoot.querySelector('.p');
    p.className = `p ${d.tone}`;
    p.querySelector('.t').textContent = d.text;
    if (!h.isConnected) document.documentElement.append(h);
  }

  // Instagram is a single-page app: watch URL changes.
  setInterval(update, 700);
  update();
})();
