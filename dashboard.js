import {
  K, DAY, get, set, getSettings, profileUrl, EVENT_META, ago, timeAgo, fmtDate, fmtNum, esc, avatar,
  installAvatarFallback, send, icon, CHANGELOG,
} from './common.js';
import { parseInstagramExport } from './importer.js';

installAvatarFallback();

const $ = (s, r = document) => r.querySelector(s);
const PAGE = 120;

const ui = {
  acc: null, view: 'activity', q: '', limit: PAGE, pk: null, menu: false, syncMenu: false, settingsTab: 'general', sel: null,
  activity: { type: 'all', range: '30' },
  relations: { seg: 'followers', sort: 'ig', hideVerified: false },
  unfollows: { seg: 'them' },
  stories: { seg: 'loyal' },
  history: { kind: 'followers', a: null, b: null, seg: 'in' },
  compare: { other: null, seg: 'followers' },
};

let D = { accounts: {}, users: {}, settings: null, scan: {}, watch: {}, unseen: {}, queue: null, pics: {}, meta: {}, stories: {} };
let A = null;        // selected account: { state, events, snaps, byPk }
let O = null;        // compared account: { id, state }
let memo = {};       // derived data for the selected account, reset on reload
let lastCsv = null;  // { name, pks } of the current view
const seenAt = {};   // lastSeen captured when an account is opened (to highlight new events)

const VIEWS = {
  activity:  { label: 'Activité', icon: 'activity' },
  relations: { label: 'Relations', icon: 'followers' },
  unfollows: { label: 'Unfollows', icon: 'unfollow' },
  stories:   { label: 'Stories', icon: 'eye' },
  stats:     { label: 'Statistiques', icon: 'chart' },
  history:   { label: 'Historique', icon: 'clock' },
  compare:   { label: 'Comparer', icon: 'compare' },
};

// ================================================================== data

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.get('acc')) ui.acc = p.get('acc');
  const v = p.get('view') || p.get('tab');
  if (v && VIEWS[v]) ui.view = v;
  if (p.get('pk')) ui.pk = p.get('pk');
}
function writeHash() {
  const p = new URLSearchParams({ acc: ui.acc || '', view: ui.view });
  if (ui.pk) p.set('pk', ui.pk);
  history.replaceState(null, '', '#' + p);
}

async function loadAll() {
  const r = await chrome.storage.local.get([K.accounts, K.users, K.scan, K.watch, K.unseen, K.queue, K.pics, K.meta, K.stories]);
  D.accounts = r[K.accounts] || {};
  D.users = r[K.users] || {};
  D.scan = r[K.scan] || {};
  D.watch = r[K.watch] || {};
  D.unseen = r[K.unseen] || {};
  D.queue = r[K.queue] || null;
  D.pics = r[K.pics] || {};
  D.meta = r[K.meta] || {};
  D.stories = r[K.stories] || {};
  // Cached pictures replace expired Instagram links.
  for (const a of Object.values(D.accounts)) if (D.pics[a.id]) a.pic = D.pics[a.id];
  D.settings = await getSettings();
  if (!ui.acc || !D.accounts[ui.acc]) ui.acc = defaultAccount();
  await loadAccount();
}

function defaultAccount() {
  const list = Object.values(D.accounts);
  return (list.find((a) => a.isSelf) || list[0])?.id || null;
}

async function loadAccount() {
  memo = {};
  const id = ui.acc;
  if (!id) { A = null; return; }
  const r = await chrome.storage.local.get([K.state(id), K.events(id), K.snaps(id)]);
  A = { state: r[K.state(id)] || null, events: r[K.events(id)] || [], snaps: r[K.snaps(id)] || [] };
  A.byPk = new Map();
  for (const e of A.events) {
    if (!A.byPk.has(e.pk)) A.byPk.set(e.pk, []);
    A.byPk.get(e.pk).push(e);
  }
  if (!(id in seenAt)) seenAt[id] = D.settings.lastSeen?.[id] || 0;
  if (O && O.id === id) O = null;
}

const acc = () => D.accounts[ui.acc];
// Views shown only when they have something to show.
function viewVisible(k) {
  if (k === 'compare') return Object.keys(D.accounts).length >= 2;
  if (k === 'stories') return !!acc()?.isSelf && Object.keys(D.stories || {}).length > 0;
  return true;
}
const isSelf = () => !!acc()?.isSelf;
const user = (pk) => (D.pics[pk] ? { pk, ...(D.users[pk] || {}), pic: D.pics[pk] } : { pk, ...(D.users[pk] || {}) });
const evOf = (pk) => A?.byPk.get(pk) || [];
const evTime = (e) => e.at || e.t; // exact time when known (Instagram notifications), else detection time
const clock = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
function evVerb(e, self, accName) {
  if (e.type === 'renamed') return `${esc(e.from)} → ${esc(e.to)}`;
  if (e.unavailable) return 'compte indisponible';
  return EVENT_META[e.type].verb(self, accName) + (e.friend === 'lost' ? ' · ami perdu' : e.friend === 'new' ? ' · nouvel ami' : '') + (e.imported ? ' · import' : '');
}
const dur = (ms) => { const a = ago(Date.now() - ms); return a === 'maintenant' ? '< 1 min' : a; };

function sets() {
  if (!memo.sets) memo.sets = { F: new Set(A.state.followers), G: new Set(A.state.following) };
  return memo.sets;
}

function friends() {
  if (!memo.friends) {
    const { G } = sets();
    const sf = A.state.since?.followers || {}, sg = A.state.since?.following || {};
    memo.friends = [];
    A.state.followers.forEach((pk, i) => {
      if (!G.has(pk)) return;
      const a = sf[pk] ?? null, b = sg[pk] ?? null;
      // A friendship starts when the second direction appears.
      memo.friends.push({ pk, i, since: a == null && b == null ? null : Math.max(a || 0, b || 0) });
    });
  }
  return memo.friends;
}

// Latest event matching `filter` for each user, newest first.
function latestBy(filter) {
  const m = new Map();
  for (const e of A.events) if (filter(e)) m.set(e.pk, e);
  return [...m.values()].sort((a, b) => b.t - a.t);
}

// Users who followed then unfollowed within 7 days (typical of follow/unfollow growth tactics).
function fastUnfollowers() {
  if (!memo.fast) {
    const lastGain = new Map(), out = new Map();
    for (const e of A.events) {
      if (e.type === 'follower_gained') lastGain.set(e.pk, e.t);
      else if (e.type === 'follower_lost') {
        const g = lastGain.get(e.pk);
        if (g != null && e.t - g <= 7 * DAY) {
          const x = out.get(e.pk) || { pk: e.pk, n: 0 };
          x.n++; x.t = e.t; x.stay = e.t - g;
          out.set(e.pk, x);
        }
        lastGain.delete(e.pk);
      }
    }
    memo.fast = [...out.values()].sort((a, b) => b.t - a.t);
  }
  return memo.fast;
}

function unstable() {
  if (!memo.unstable) {
    const n = new Map();
    for (const e of A.events) if (e.type === 'follower_lost') n.set(e.pk, (n.get(e.pk) || 0) + 1);
    memo.unstable = [...n].filter(([, c]) => c >= 2).map(([pk, c]) => ({ pk, n: c })).sort((a, b) => b.n - a.n);
  }
  return memo.unstable;
}

function matches(pk, q) {
  if (!q) return true;
  const u = D.users[pk];
  if (!u) return String(pk).includes(q);
  return u.username?.toLowerCase().includes(q) || u.full_name?.toLowerCase().includes(q);
}

function snapDelta(days) {
  const s = A.snaps;
  if (s.length < 2) return null;
  const cut = Date.now() - days * DAY;
  const from = s.find((x) => x.t >= cut) || s[0];
  const to = s[s.length - 1];
  if (from === to) return null;
  return { followers: to.followers - from.followers, following: to.following - from.following };
}

// The list as it was at time t, rebuilt by undoing every later event.
function listAt(kind, t) {
  const gain = kind === 'followers' ? 'follower_gained' : 'following_added';
  const loss = kind === 'followers' ? 'follower_lost' : 'following_removed';
  const s = new Set(A.state[kind]);
  for (let i = A.events.length - 1; i >= 0; i--) {
    const e = A.events[i];
    if (e.t <= t) break;
    if (e.type === gain) s.delete(e.pk);
    else if (e.type === loss) s.add(e.pk);
  }
  return s;
}

// ================================================================== small UI helpers

function toast(msg, action = null) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  t.hidden = false;
  if (action) t.querySelector('button').onclick = () => { t.hidden = true; action.run(); };
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, action ? 6500 : 2600);
}

const seg = (name, items, cur) => `<div class="seg" role="tablist">${items.map(([k, l, c]) =>
  `<button class="${k === cur ? 'on' : ''}" data-seg="${name}:${k}">${l}${c != null ? `<span class="c">${fmtNum(c)}</span>` : ''}</button>`).join('')}</div>`;

function row(pk, { verb = '', aside = '', dot = '', dim = false, unseen = false, title = '' } = {}) {
  const u = user(pk);
  const w = D.watch[pk];
  const ig = u.username
    ? `<a class="icon-btn" href="${profileUrl(u.username)}" target="_blank" rel="noopener" title="Ouvrir sur Instagram">${icon('external', 15)}</a>` : '';
  const sel = ui.sel ? `<span class="ck${ui.sel.has(pk) ? ' on' : ''}">${icon('check', 12)}</span>` : '';
  return `<div class="row${dim ? ' dim' : ''}${unseen ? ' unseen' : ''}${ui.sel ? ' selecting' : ''}${ui.sel?.has(pk) ? ' picked' : ''}" data-pk="${esc(pk)}" tabindex="0"${title ? ` title="${esc(title)}"` : ''}>
    ${sel}<span class="badge-av">${avatar(u, 32)}${dot ? `<span class="dot ${dot}"></span>` : ''}</span>
    <span class="who"><span class="un">${esc(u.username || pk)}</span>${u.verified ? `<span class="ver">${icon('check', 13)}</span>` : ''}${w ? `<span class="star">${icon('star', 12)}</span>` : ''}${verb ? `<span class="verb">${verb}</span>` : ''}<span class="fn">${esc(u.full_name || '')}</span></span>
    <span class="aside">${aside}</span>
    <span class="acts">${followBtn(pk)}<button class="icon-btn${w ? ' on' : ''}" data-star="${esc(pk)}" title="${w ? 'Ne plus surveiller' : 'Surveiller ce compte'}">${icon('star', 15)}</button>${ig}</span>
  </div>`;
}

// Follow / unfollow button, only for the logged-in account (actions are made as that user).
function followBtn(pk, lg = false) {
  if (!isSelf() || !A?.state || !/^\d+$/.test(pk)) return '';
  const following = sets().G.has(pk);
  return following
    ? `<button class="pill-btn${lg ? ' lg' : ''}" data-follow="${esc(pk)}" data-op="unfollow"><span class="t1">Suivi</span><span class="t2">Ne plus suivre</span></button>`
    : `<button class="pill-btn solid${lg ? ' lg' : ''}" data-follow="${esc(pk)}" data-op="follow">${sets().F.has(pk) ? 'Suivre en retour' : 'Suivre'}</button>`;
}

async function onFollowClick(btn) {
  if (btn.classList.contains('busy')) return;
  const pk = btn.dataset.follow, op = btn.dataset.op;
  if ((op === 'unfollow' || op === 'remove') && !btn.classList.contains('confirm')) {
    // Two-step: first click arms, second click confirms (3 s window).
    const orig = btn.innerHTML;
    btn.classList.add('confirm');
    btn.textContent = op === 'remove' ? 'Confirmer le retrait' : 'Confirmer';
    clearTimeout(btn._t);
    btn._t = setTimeout(() => { btn.classList.remove('confirm'); btn.innerHTML = orig; }, 3000);
    return;
  }
  clearTimeout(btn._t);
  btn.classList.remove('confirm');
  btn.classList.add('busy');
  btn.innerHTML = '<span class="spin"></span>';
  await doFriendship(op, pk, true);
}

async function doFriendship(op, pk, undo) {
  const name = user(pk).username || pk;
  const r = await send({ cmd: 'friendship', action: op, pk });
  if (!r?.ok) {
    toast(r?.error || 'Action impossible');
    renderContent();
    if (ui.pk) renderDrawer();
    return;
  }
  const back = undo ? { label: 'Annuler', run: () => doFriendship(op === 'unfollow' ? 'follow' : 'unfollow', pk, false) } : null;
  if (op === 'remove') toast(`${name} ne fait plus partie de tes abonnés`);
  else if (op === 'unfollow') toast(`Tu ne suis plus ${name}`, back);
  else if (r.requested) { toast(`Demande envoyée à ${name}`); renderContent(); if (ui.pk) renderDrawer(); }
  else toast(`Tu suis ${name}`, back);
}

function listHtml(items, render) {
  memo.list = { items, render }; // lets infinite scroll append rows instead of re-rendering everything
  const shown = items.slice(0, ui.limit).map(render).join('');
  return `<div class="panel list">${shown}${items.length > ui.limit ? '<div class="sentinel"></div>' : ''}</div>`;
}

const emptyBox = (title, text = '') => `<div class="panel"><div class="empty"><b>${title}</b>${text}</div></div>`;

function needScan() {
  const running = D.scan.running && D.scan.accountId === ui.acc;
  return emptyBox(running ? 'Premier scan en cours…' : 'Pas encore de données',
    running ? 'Tout s’affichera dès la fin du scan.' : 'Lance un scan complet depuis la barre latérale.');
}

function kpis() {
  const a = acc();
  const d7 = snapDelta(7);
  const fr = friends().length;
  const cut = Date.now() - 7 * DAY;
  let g = 0, l = 0;
  for (let i = A.events.length - 1; i >= 0 && A.events[i].t >= cut; i--) {
    if (A.events[i].type === 'follower_gained') g++;
    if (A.events[i].type === 'follower_lost') l++;
  }
  const delta = (v) => v == null || v === 0 ? '<span class="d">stable sur 7 j</span>'
    : `<span class="d ${v > 0 ? 'up' : 'down'}">${v > 0 ? '+' : ''}${fmtNum(v)} sur 7 j</span>`;
  const fb = A.state.following.length ? Math.round((fr / A.state.following.length) * 100) : 0;
  return `<div class="kpis">
    <div class="kpi"><div class="k">Abonnés</div><div class="v">${fmtNum(a.followerCount ?? A.state.followers.length)}</div>${delta(d7?.followers)}</div>
    <div class="kpi"><div class="k">Abonnements</div><div class="v">${fmtNum(a.followingCount ?? A.state.following.length)}</div>${delta(d7?.following)}</div>
    <div class="kpi"><div class="k">Amis</div><div class="v">${fmtNum(fr)}</div><span class="d" title="Part des abonnements qui suivent en retour">${fb} % de retour</span></div>
    <div class="kpi"><div class="k">7 derniers jours</div><div class="v"><span class="up">+${g}</span> <span class="down">−${l}</span></div><span class="d">abonnés gagnés / perdus</span></div>
  </div>`;
}

// ================================================================== sidebar

function renderSide() {
  renderSwitcher();
  renderSync();
  renderQueue();
  renderNav();
}

function renderSwitcher() {
  const a = acc();
  const list = Object.values(D.accounts).sort((x, y) => (y.isSelf ? 1 : 0) - (x.isSelf ? 1 : 0) || x.username.localeCompare(y.username));
  const btn = a
    ? `<button class="sw-btn${ui.menu ? ' open' : ''}" data-action="menu">${avatar(a, 28)}<span class="meta"><b>${esc(a.username)}</b><span>${a.isSelf ? 'Mon compte' : 'Compte suivi'}</span></span>${icon('chevron', 15)}</button>`
    : `<button class="sw-btn${ui.menu ? ' open' : ''}" data-action="menu"><span class="av" style="--s:28px">${icon('plus', 14)}</span><span class="meta"><b>Ajouter un compte</b><span>Pour commencer</span></span>${icon('chevron', 15)}</button>`;
  const pop = !ui.menu ? '' : `<div class="pop">
    ${list.map((x) => `<button class="opt" data-acc="${esc(x.id)}">${avatar(x, 22)}<b>${esc(x.username)}</b>
      ${x.id !== ui.acc && D.unseen[x.id] ? `<span class="count-badge">${D.unseen[x.id] > 99 ? '99+' : D.unseen[x.id]}</span>` : ''}
      ${x.id === ui.acc ? icon('check', 15) : ''}</button>`).join('')}
    ${list.length ? '<hr>' : ''}
    ${list.some((x) => x.isSelf) ? '' : `<button class="opt" data-action="addSelf">${icon('plus', 15)}<b>Suivre mon compte</b></button>`}
    <form id="addForm"><input id="addInput" type="text" placeholder="Ajouter un @pseudo" autocomplete="off"><button class="btn sm" type="submit">Ajouter</button></form>
    <div class="msg" id="addMsg"></div>
  </div>`;
  $('#switcher').innerHTML = btn + pop;
}

function renderSync() {
  const s = D.scan;
  const a = acc();
  const box = $('#sync');
  if (!a) { box.innerHTML = ''; return; }
  const auto = D.settings?.autoScan !== false;
  const menu = !ui.syncMenu || s.running ? '' : `<div class="pop up">
    <button class="opt" data-action="scan-quick">${icon('bolt', 15)}<b>Scan rapide<small>Nouveaux abonnés · quelques secondes</small></b></button>
    <button class="opt" data-action="scan-full">${icon('refresh', 15)}<b>Scan complet<small>Listes entières · détecte les unfollows</small></b></button>
    ${Object.keys(D.accounts).length > 1 ? `<button class="opt" data-action="scan-all">${icon('followers', 15)}<b>Tous les comptes<small>Scan complet de chaque compte</small></b></button>` : ''}
    <hr>
    <button class="opt" data-action="toggleAuto">${icon(auto ? 'x' : 'clock', 15)}<b>${auto ? 'Désactiver les scans automatiques' : 'Activer les scans automatiques'}<small>${auto ? 'Seuls tes scans manuels seront lancés' : 'Scans rapides et complets selon les réglages'}</small></b></button>
  </div>`;
  if (s.running) {
    const pct = s.total ? Math.min(100, (s.fetched / s.total) * 100) : 0;
    box.innerHTML = `<div class="sync"><div class="sync-main"><span class="sync-dot live"></span>
      <span class="sync-txt"><b>${s.mode === 'quick' ? 'Scan rapide' : 'Scan complet'}${s.username && s.username !== a.username ? ` · ${esc(s.username)}` : ''}</b>
      <span>${esc(s.phase || '')}${s.kind ? ` · ${fmtNum(s.fetched)} / ${fmtNum(s.total)}` : ''}</span></span>
      <button class="icon-btn" data-action="cancel" title="Annuler">${icon('x', 14)}</button></div>
      <div class="bar ${s.total ? '' : 'indet'}"><i style="width:${pct}%"></i></div></div>`;
    return;
  }
  const last = Math.max(a.lastScanAt || 0, a.lastQuickAt || 0);
  const recentErr = s.error && s.finishedAt && Date.now() - s.finishedAt < 3600_000;
  const stale = !last || Date.now() - last > 2 * DAY;
  const dot = recentErr ? 'err' : stale ? 'stale' : 'ok';
  const title = recentErr ? 'Dernier scan en échec' : last ? 'À jour' : 'Jamais scanné';
  box.innerHTML = `<div class="sync"><div class="sync-main"><span class="sync-dot ${dot}"></span>
    <span class="sync-txt" title="Scan complet : ${a.lastScanAt ? fmtDate(a.lastScanAt) : 'jamais'}&#10;Scan rapide : ${a.lastQuickAt ? fmtDate(a.lastQuickAt) : 'jamais'}"><b>${title}</b><span>${last ? timeAgo(last) : 'Lance un premier scan'}${auto ? '' : ' · auto désactivé'}</span></span>
    <button class="icon-btn" data-action="scan-quick" title="Actualiser (scan rapide)">${icon('refresh', 15)}</button>
    <button class="icon-btn" data-action="syncMenu" title="Plus d’options">${icon('chevron', 15)}</button></div>
    ${recentErr ? `<div class="err">${esc(s.error)}</div>` : ''}</div>${menu}`;
}

function renderNav() {
  const nav = $('#nav');
  if (!acc() || !A) { nav.innerHTML = ''; return; }
  const unseen = D.unseen[ui.acc] || 0;
  const counts = {
    activity: unseen && ui.view !== 'activity' ? `<span class="count-badge">${unseen > 99 ? '99+' : unseen}</span>` : '',
    relations: A.state ? `<span class="c">${fmtNum(A.state.followers.length)}</span>` : '',
    unfollows: A.state ? `<span class="c">${fmtNum(latestBy((e) => e.type === 'follower_lost').filter((e) => !e.unavailable && !sets().F.has(e.pk)).length)}</span>` : '',
  };
  nav.innerHTML = Object.entries(VIEWS).filter(([k]) => viewVisible(k)).map(([k, v]) =>
    `<button class="nav-item ${ui.view === k ? 'on' : ''}" data-view="${k}">${icon(v.icon, 16)}<span class="lbl">${v.label}</span>${counts[k] || ''}</button>`).join('');
}

// ================================================================== main

function renderAll() {
  writeHash();
  renderSide();
  if (!acc()) {
    $('#top').innerHTML = '';
    $('#controls').innerHTML = '';
    $('#content').innerHTML = welcome();
    return;
  }
  if (!viewVisible(ui.view)) ui.view = 'activity';
  renderTop();
  renderContent();
  if (ui.pk) renderDrawer();
}

function renderTop() {
  const searchable = ['activity', 'relations', 'unfollows', 'stories', 'history', 'compare'].includes(ui.view);
  $('#top').innerHTML = `<h1>${VIEWS[ui.view].label}<span class="c" id="count"></span></h1><div class="grow"></div>
    ${searchable ? `<label class="search">${icon('search', 15)}<input type="search" id="q" placeholder="Rechercher" value="${esc(ui.q)}" autocomplete="off"></label>` : ''}
    <button class="icon-btn" data-action="csv" id="csvBtn" title="Exporter cette liste (CSV)">${icon('download', 16)}</button>`;
}

const RENDERERS = {
  activity: () => viewActivity(), relations: () => viewRelations(), unfollows: () => viewUnfollows(),
  stories: () => viewStories(), stats: () => viewStats(), history: () => viewHistory(), compare: () => viewCompare(),
};

function renderContent() {
  memo.list = null;
  const r = !A.state && ui.view !== 'compare' ? { controls: '', html: needScan() } : RENDERERS[ui.view]();
  $('#controls').innerHTML = r.controls || '';
  $('#content').innerHTML = r.html;
  const c = $('#count');
  if (c) c.textContent = r.count != null ? fmtNum(r.count) : '';
  lastCsv = r.csv || null;
  renderSelBar();
  const csvBtn = $('#csvBtn');
  if (csvBtn) csvBtn.hidden = !lastCsv;
  observeSentinel();
}

// Infinite scroll: render more rows when the end of the list approaches.
let io = null;
function observeSentinel() {
  io?.disconnect();
  const s = $('#content .sentinel');
  if (!s) return;
  io = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    const from = ui.limit;
    ui.limit += PAGE;
    const list = memo.list;
    if (!list) { renderContent(); return; } // grouped lists (activity): full render
    // Append only the next page of rows: constant cost however deep the list is.
    s.insertAdjacentHTML('beforebegin', list.items.slice(from, ui.limit).map(list.render).join(''));
    if (ui.limit >= list.items.length) { s.remove(); io.disconnect(); }
  }, { rootMargin: '600px' });
  io.observe(s);
}

function welcome() {
  return `<div class="welcome">
    <img src="icons/icon128.png" alt="">
    <h1>Traker</h1>
    <p>Abonnés, unfollows, amis et historique de tes listes Instagram — en local, dans Chrome.</p>
    <ol class="steps">
      <li>Connecte-toi à instagram.com dans Chrome.</li>
      <li>Ajoute ton compte, ou un autre @pseudo depuis le menu en haut à gauche.</li>
      <li>Le premier scan sert de référence ; les suivants montrent les changements.</li>
    </ol>
    <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
      <button class="btn primary" data-action="addSelf">Suivre mon compte</button>
      <button class="btn" data-action="import">${icon('upload', 14)}Restaurer une sauvegarde</button>
    </div>
    <div class="err" id="welcomeMsg" style="margin-top:12px"></div>
    <p class="faint" style="font-size:12px;margin-top:22px">Réinstallation ? Tes sauvegardes automatiques sont dans <b>Téléchargements/Traker</b>.</p>
  </div>`;
}

// ------------------------------------------------------------------ Activité

function viewActivity() {
  const self = isSelf();
  const accName = esc(acc().username);
  const q = ui.q.toLowerCase();
  const range = ui.activity.range;
  const cut = range === 'all' ? 0 : Date.now() - Number(range) * DAY;
  const all = [];
  for (let i = A.events.length - 1; i >= 0; i--) {
    const e = A.events[i];
    if (e.t < cut) break;
    if (q && !(matches(e.pk, q) || e.from?.toLowerCase().includes(q))) continue;
    all.push(e);
  }
  const groups = {
    all: () => true,
    new: (e) => e.type === 'follower_gained',
    unf: (e) => e.type === 'follower_lost',
    friends: (e) => !!e.friend,
    follow: (e) => e.type === 'following_added' || e.type === 'following_removed',
    renamed: (e) => e.type === 'renamed',
  };
  const count = (k) => all.filter(groups[k]).length;
  const type = groups[ui.activity.type] ? ui.activity.type : 'all';
  const ev = all.filter(groups[type]);

  const controls = `${seg('atype', [
    ['all', 'Tout', all.length], ['new', 'Nouveaux', count('new')], ['unf', 'Unfollows', count('unf')],
    ['friends', 'Amis', count('friends')], ['follow', self ? 'Mes abonnements' : 'Abonnements', count('follow')], ['renamed', 'Pseudos', count('renamed')],
  ], type)}<div class="grow"></div>${seg('arange', [['7', '7 j'], ['30', '30 j'], ['90', '90 j'], ['all', 'Tout']], range)}`;

  let html = q ? '' : kpis();
  if (!ev.length) {
    html += A.events.length
      ? emptyBox('Rien ici', 'Aucun changement pour ces filtres.')
      : emptyBox('Référence enregistrée', `Scan de référence du ${fmtDate(A.state.baselineAt, false)}. Les changements apparaîtront après les prochains scans.`);
    return { controls, html, count: 0 };
  }
  const seen = seenAt[ui.acc] || 0;
  let body = '', day = '';
  for (const e of ev.slice(0, ui.limit)) {
    const dk = new Date(e.t).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
    if (dk !== day) { body += `<div class="day">${dk}</div>`; day = dk; }
    const m = EVENT_META[e.type];
    const exact = e.at && dayStr(e.at) !== dayStr(e.t) ? `${new Date(e.at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} ${clock(e.at)}` : clock(evTime(e));
    const title = e.at ? `Abonné le ${fmtDate(e.at)} · détecté le ${fmtDate(e.t)}` : e.unavailable ? 'Supprimé, désactivé, t’a bloqué ou a changé de pseudo' : fmtDate(e.t);
    body += row(e.pk, { verb: evVerb(e, self, accName), dot: e.unavailable ? '' : m.cls, unseen: e.t > seen, aside: exact, title });
  }
  html += `<div class="panel list">${body}${ev.length > ui.limit ? '<div class="sentinel"></div>' : ''}</div>`;
  return { controls, html, count: ev.length, csv: { name: `activite_${type}`, pks: [...new Set(ev.map((e) => e.pk))] } };
}

// ------------------------------------------------------------------ Relations

function relationItems(segKey) {
  const st = A.state;
  const { F, G } = sets();
  const sf = st.since?.followers || {}, sg = st.since?.following || {};
  switch (segKey) {
    case 'followers': return st.followers.map((pk, i) => ({ pk, i, since: sf[pk] ?? null }));
    case 'following': return st.following.map((pk, i) => ({ pk, i, since: sg[pk] ?? null }));
    case 'friends': return friends();
    case 'notBack': return st.following.map((pk, i) => ({ pk, i, since: sg[pk] ?? null })).filter((x) => !F.has(x.pk));
    case 'fans': return st.followers.map((pk, i) => ({ pk, i, since: sf[pk] ?? null })).filter((x) => !G.has(x.pk));
    case 'favorites': return Object.entries(D.watch).sort((a, b) => b[1].t - a[1].t).map(([pk], i) => ({ pk, i, since: null }));
    default: return [];
  }
}

function relationLabel(pk) {
  const { F, G } = sets();
  const self = isSelf();
  if (F.has(pk) && G.has(pk)) return 'ami';
  if (F.has(pk)) return self ? 'te suit' : 'abonné';
  if (G.has(pk)) return self ? 'suivi' : 'abonnement';
  return 'aucun lien';
}

function viewRelations() {
  const self = isSelf();
  const st = A.state;
  const cur = ui.relations.seg;
  const segs = [
    ['followers', 'Abonnés'], ['following', 'Abonnements'], ['friends', 'Amis'],
    ['notBack', self ? 'Ne me suivent pas' : 'Sans retour'], ['fans', self ? 'Je ne suis pas' : 'Non suivis'],
    ['favorites', 'Favoris'],
  ].map(([k, l]) => [k, l, relationItems(k).length]);

  const sortable = cur !== 'favorites';
  const sort = ui.relations.sort;
  const opt = (v, l) => `<option value="${v}" ${sort === v ? 'selected' : ''}>${l}</option>`;
  const canSelect = self && ['following', 'notBack', 'friends'].includes(cur);
  if (!canSelect && ui.sel) ui.sel = null;
  const verifiedBtn = cur === 'notBack'
    ? `<button class="btn sm${ui.relations.hideVerified ? ' primary' : ''}" data-action="toggleVerified" title="Les comptes certifiés suivent rarement en retour">${icon('check', 14)}Sans certifiés</button>` : '';
  const controls = `${seg('rseg', segs, cur)}<div class="grow"></div>${verifiedBtn}${canSelect
    ? `<button class="btn sm${ui.sel ? ' primary' : ''}" data-action="toggleSelect" title="Sélectionner plusieurs comptes à ne plus suivre">${icon('check', 14)}${ui.sel ? 'Terminer' : 'Sélectionner'}</button>` : ''}${sortable
    ? `<select id="rsort" title="Tri">${opt('ig', 'Plus récents (ordre Instagram)')}${opt('detected', 'Détectés récemment')}${opt('az', 'A → Z')}</select>` : ''}`;
  memo.visible = null;

  const q = ui.q.toLowerCase();
  let items = relationItems(cur).filter((x) => matches(x.pk, q));
  if (cur === 'notBack' && ui.relations.hideVerified) items = items.filter((x) => !D.users[x.pk]?.verified);
  if (sortable && sort === 'detected') items = [...items].sort((a, b) => (b.since || 0) - (a.since || 0) || a.i - b.i);
  if (sortable && sort === 'az') items = [...items].sort((a, b) => (D.users[a.pk]?.username || '').localeCompare(D.users[b.pk]?.username || ''));

  const now = Date.now();
  const kind = cur === 'following' || cur === 'notBack' ? 'following' : 'followers';
  const partial = st.complete && !st.complete[kind] && cur !== 'favorites'
    ? '<div class="hint-line">Liste incomplète au dernier scan complet (comptes désactivés ou restreints) : les départs n’y ont pas été comptés.</div>' : '';

  let html;
  if (!items.length) {
    html = cur === 'favorites'
      ? emptyBox('Aucun favori', 'Survole un profil et clique sur l’étoile pour le surveiller : tu seras alerté de chacun de ses changements.')
      : emptyBox('Personne ici', q ? 'Aucun résultat pour cette recherche.' : '');
  } else {
    html = partial + listHtml(items, (x) => {
      if (cur === 'favorites') return row(x.pk, { aside: relationLabel(x.pk), title: D.watch[x.pk]?.note || '' });
      const fresh = x.since && x.since >= now - 7 * DAY;
      return row(x.pk, {
        dot: fresh ? 'gain' : '',
        aside: x.since ? ago(x.since) : '',
        title: x.since ? `Détecté le ${fmtDate(x.since)}` : 'Présent dès le premier scan',
      });
    });
  }
  memo.visible = items.map((x) => x.pk);
  return { controls, html, count: items.length, csv: { name: cur, pks: items.map((x) => x.pk) } };
}

// ------------------------------------------------------------------ bulk selection + queue

function renderSelBar() {
  let bar = $('#selbar');
  if (!ui.sel) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'selbar'; document.body.append(bar); }
  const n = ui.sel.size;
  const all = memo.visible?.length || 0;
  bar.innerHTML = `<span><b>${fmtNum(n)}</b> sélectionné${n > 1 ? 's' : ''}</span>
    ${all ? `<button class="lnk" data-action="selAll">${n >= all ? 'Tout désélectionner' : `Tout sélectionner (${fmtNum(all)})`}</button>` : ''}
    <span class="grow"></span>
    <button class="btn sm ghost" data-action="toggleSelect">Annuler</button>
    <button class="btn sm danger-solid" data-action="bulkUnfollow" ${n ? '' : 'disabled'}>Ne plus suivre${n ? ` (${fmtNum(n)})` : ''}</button>`;
}

function renderQueue() {
  const box = $('#queueBox');
  const q = D.queue;
  if (!box) return;
  if (!q || q.status === 'stopped' && !q.items?.length) { box.innerHTML = ''; return; }
  const total = q.done.length + q.failed.length + q.items.length;
  const pct = total ? ((q.done.length + q.failed.length) / total) * 100 : 0;
  const label = { running: 'Désabonnements en cours', paused: q.reason === 'blocked' ? 'En pause : Instagram limite' : 'En pause : limite de sécurité', done: 'Désabonnements terminés', stopped: 'File arrêtée' }[q.status] || '';
  const sub = q.status === 'paused' && q.pauseUntil ? `reprise vers ${clock(q.pauseUntil)}` : q.status === 'done' ? `${q.done.length} retirés${q.failed.length ? ` · ${q.failed.length} échecs` : ''}` : `${q.done.length} / ${total}${q.error ? ` · ${esc(q.error)}` : ''}`;
  box.innerHTML = `<div class="sync"><div class="sync-main"><span class="sync-dot ${q.status === 'running' ? 'live' : q.status === 'done' ? 'ok' : 'stale'}"></span>
    <span class="sync-txt"><b>${label}</b><span>${sub}</span></span>
    ${['running', 'paused'].includes(q.status) ? `<button class="icon-btn" data-action="queueStop" title="Arrêter">${icon('x', 14)}</button>` : `<button class="icon-btn" data-action="queueClear" title="Masquer">${icon('x', 14)}</button>`}</div>
    ${['running', 'paused'].includes(q.status) ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}</div>`;
}

// ------------------------------------------------------------------ Unfollows

function unfollowItems(segKey) {
  const { F, G } = sets();
  switch (segKey) {
    case 'them': return latestBy((e) => e.type === 'follower_lost').map((e) => ({ pk: e.pk, t: e.t, back: F.has(e.pk), gone: !!e.unavailable }));
    case 'me': return latestBy((e) => e.type === 'following_removed').map((e) => ({ pk: e.pk, t: e.t, back: G.has(e.pk), gone: !!e.unavailable, imported: !!e.imported }));
    case 'friends': {
      const cur = new Set(friends().map((f) => f.pk));
      const byPk = new Map();
      for (const e of A.events) {
        if (e.friend !== 'lost' || cur.has(e.pk)) continue;
        const x = byPk.get(e.pk);
        if (!x || e.t > x.t) byPk.set(e.pk, { pk: e.pk, t: e.t, types: new Set([e.type]) });
        else if (e.t === x.t) x.types.add(e.type);
      }
      return [...byPk.values()].sort((a, b) => b.t - a.t);
    }
    case 'fast': return fastUnfollowers();
    case 'unstable': return unstable();
    default: return [];
  }
}

function viewUnfollows() {
  const self = isSelf();
  const cur = ui.unfollows.seg;
  const segs = [
    ['them', self ? 'Ils m’ont unfollow' : 'Abonnés perdus'],
    ['me', self ? 'J’ai unfollow' : 'Désabonnements'],
    ['friends', 'Amitiés rompues'],
    ['fast', 'Follow / unfollow'],
    ['unstable', 'Instables'],
  ].map(([k, l]) => [k, l, unfollowItems(k).filter((x) => !x.back && !x.gone).length]);
  const hints = {
    them: 'Grisés : revenus depuis, ou comptes indisponibles (supprimés, désactivés ou qui t’ont bloqué).',
    me: self ? 'Grisés : comptes que tu suis de nouveau.' : 'Grisés : suivis de nouveau.',
    friends: 'Abonnements mutuels qui ont été rompus, d’un côté ou des deux.',
    fast: 'Partis moins de 7 jours après s’être abonnés — typique des comptes qui font du follow/unfollow.',
    unstable: 'Partis au moins deux fois.',
  };
  const controls = seg('useg', segs, cur);
  const q = ui.q.toLowerCase();
  const items = unfollowItems(cur).filter((x) => matches(x.pk, q));
  if (!items.length) {
    const txt = A.events.length ? 'Rien à signaler pour l’instant.' : 'Les unfollows apparaîtront après le prochain scan complet.';
    return { controls, html: emptyBox('Personne ici', txt), count: 0 };
  }
  const html = `<div class="hint-line">${hints[cur]}</div>` + listHtml(items, (x) => {
    if (cur === 'fast') return row(x.pk, { dot: 'loss', verb: `resté ${dur(x.stay)}`, aside: (x.n > 1 ? `${x.n}× · ` : '') + ago(x.t), title: `Parti le ${fmtDate(x.t)}` });
    if (cur === 'unstable') return row(x.pk, { dot: 'rem', aside: `${x.n} départs` });
    if (cur === 'friends') {
      const why = x.types.size > 1 ? 'des deux côtés' : x.types.has('follower_lost') ? (self ? 'ne te suit plus' : 'a arrêté de suivre') : (self ? 'tu ne le suis plus' : 'n’est plus suivi');
      return row(x.pk, { dot: 'loss', verb: why, aside: ago(x.t), title: fmtDate(x.t) });
    }
    const dim = x.back || x.gone;
    const aside = x.back ? 'revenu' : x.gone ? 'indisponible' : ago(x.t);
    const title = x.gone ? `Compte introuvable depuis le ${fmtDate(x.t)} : supprimé, désactivé, bloqué ou pseudo changé` : `${x.back ? 'Revenu depuis · parti le ' : ''}${fmtDate(x.t)}${x.imported ? ' · importé de l’export Instagram' : ''}`;
    return row(x.pk, { dot: dim ? '' : cur === 'them' ? 'loss' : 'rem', dim, aside, title });
  });
  return { controls, html, count: items.length, csv: { name: `unfollows_${cur}`, pks: items.map((x) => x.pk) } };
}

// ------------------------------------------------------------------ Stories

function storyStats() {
  if (!memo.story) {
    const stories = Object.values(D.stories || {});
    const count = new Map();
    for (const st of stories) for (const pk of st.viewers) count.set(pk, (count.get(pk) || 0) + 1);
    memo.story = { stories, count, last: Math.max(0, ...stories.map((x) => x.updatedAt || x.t)) };
  }
  return memo.story;
}

function viewStories() {
  const { stories, count, last } = storyStats();
  const n = stories.length;
  const { F } = sets();
  const byCount = (arr) => arr.sort((a, b) => b.c - a.c);
  const lists = {
    loyal: byCount([...count].map(([pk, c]) => ({ pk, c }))),
    absent: A.state.followers.filter((pk) => !count.has(pk)).map((pk) => ({ pk })),
    outside: byCount([...count].filter(([pk]) => !F.has(pk)).map(([pk, c]) => ({ pk, c }))),
  };
  const cur = lists[ui.stories.seg] ? ui.stories.seg : 'loyal';
  const controls = seg('sseg', [['loyal', 'Spectateurs', lists.loyal.length], ['absent', 'Abonnés absents', lists.absent.length], ['outside', 'Non abonnés', lists.outside.length]], cur);
  const hints = {
    loyal: 'Classés par nombre de stories regardées.',
    absent: `Abonnés qui n’ont regardé aucune des stories capturées${n < 3 ? ' — plus il y a de stories, plus cette liste est fiable' : ''}.`,
    outside: 'Regardent tes stories sans te suivre.',
  };
  const q = ui.q.toLowerCase();
  const items = lists[cur].filter((x) => matches(x.pk, q));
  const head = `<div class="hint-line">${fmtNum(n)} stor${n > 1 ? 'ies' : 'y'} capturée${n > 1 ? 's' : ''}${last ? ` · dernière ${timeAgo(last)}` : ''} · ${hints[cur]}</div>`;
  const html = head + (items.length
    ? listHtml(items, (x) => row(x.pk, { aside: x.c ? `${x.c}/${n}` : '', title: x.c ? `A vu ${x.c} de tes ${n} stories capturées` : '' }))
    : emptyBox('Personne ici'));
  return { controls, html, count: items.length, csv: { name: `stories_${cur}`, pks: items.map((x) => x.pk) } };
}

// ------------------------------------------------------------------ Statistiques

function lineChart(points, color) {
  if (points.length < 2) return '<div class="empty" style="padding:28px 0">Deux mesures minimum pour tracer une courbe.</div>';
  const W = 600, H = 150, P = { l: 44, r: 6, t: 6, b: 20 };
  const xs = points.map((p) => p.t), ys = points.map((p) => p.v);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (y0 === y1) { y0 -= 1; y1 += 1; }
  const pad = (y1 - y0) * 0.12; y0 -= pad; y1 += pad;
  const X = (t) => P.l + ((t - x0) / (x1 - x0 || 1)) * (W - P.l - P.r);
  const Y = (v) => P.t + (1 - (v - y0) / (y1 - y0)) * (H - P.t - P.b);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join('');
  const area = `${d}L${X(x1).toFixed(1)},${H - P.b}L${X(x0).toFixed(1)},${H - P.b}Z`;
  const ticks = [y0 + pad, y1 - pad].map(Math.round);
  const id = 'g' + Math.random().toString(36).slice(2, 7);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".14"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    ${ticks.map((v) => `<line class="grid" x1="${P.l}" x2="${W - P.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${P.l - 8}" y="${Y(v) + 4}" text-anchor="end">${fmtNum(v)}</text>`).join('')}
    <path d="${area}" fill="url(#${id})"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>
    <text class="axis" x="${P.l}" y="${H - 3}">${fmtDate(x0, false)}</text>
    <text class="axis" x="${W - P.r}" y="${H - 3}" text-anchor="end">${fmtDate(x1, false)}</text>
  </svg>`;
}

function dailyBars(days = 30) {
  const keyOf = (t) => new Date(t).toLocaleDateString('fr-CA');
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const list = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today); d.setDate(d.getDate() - i);
    list.push({ key: keyOf(d), date: d, g: 0, l: 0 });
  }
  const idx = new Map(list.map((x, i) => [x.key, i]));
  const cut = list[0].date.getTime();
  for (let i = A.events.length - 1; i >= 0 && A.events[i].t >= cut; i--) {
    const e = A.events[i];
    const j = idx.get(keyOf(e.t));
    if (j == null) continue;
    if (e.type === 'follower_gained') list[j].g++;
    if (e.type === 'follower_lost') list[j].l++;
  }
  const max = Math.max(1, ...list.map((x) => Math.max(x.g, x.l)));
  const W = 600, H = 150, mid = H / 2, bw = W / days;
  const bars = list.map((x, i) => {
    const gh = (x.g / max) * (mid - 6), lh = (x.l / max) * (mid - 6);
    const label = `${x.date.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })} : +${x.g} / −${x.l}`;
    return `<g class="day"><title>${label}</title><rect class="hit" x="${i * bw}" y="0" width="${bw}" height="${H}"/>
      ${x.g ? `<rect class="bar-g" x="${i * bw + bw * 0.2}" y="${mid - gh}" width="${bw * 0.6}" height="${gh}" rx="1.5"/>` : ''}
      ${x.l ? `<rect class="bar-l" x="${i * bw + bw * 0.2}" y="${mid + 1}" width="${bw * 0.6}" height="${lh}" rx="1.5"/>` : ''}</g>`;
  }).join('');
  const withNet = list.map((x) => ({ ...x, net: x.g - x.l }));
  const active = withNet.filter((x) => x.g || x.l);
  const best = active.length ? active.reduce((a, b) => (b.net > a.net ? b : a)) : null;
  const worst = active.length ? active.reduce((a, b) => (b.net < a.net ? b : a)) : null;
  const tot = withNet.reduce((s, x) => s + x.net, 0);
  const dn = (x) => x.date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  const sign = (n) => (n > 0 ? '+' : '') + String(n).replace('.', ',');
  return `<div class="card"><h3><span>Abonnés gagnés et perdus par jour</span><span>${days} jours</span></h3>
    <svg class="chart" viewBox="0 0 ${W} ${H}"><line class="grid" x1="0" x2="${W}" y1="${mid}" y2="${mid}"/>${bars}</svg>
    <div class="legend">
      <span>Solde <b class="${tot > 0 ? 'up' : tot < 0 ? 'down' : ''}">${sign(tot)}</b></span>
      ${best && best.net > 0 ? `<span>Meilleur jour <b>${dn(best)}</b> ${sign(best.net)}</span>` : ''}
      ${worst && worst.net < 0 ? `<span>Pire jour <b>${dn(worst)}</b> ${sign(worst.net)}</span>` : ''}
      <span>Moyenne <b>${sign(Math.round((tot / days) * 10) / 10)}</b> / jour</span>
    </div></div>`;
}

function viewStats() {
  const a = acc();
  const s = A.snaps;
  const rows = [['24 h', 1], ['7 jours', 7], ['30 jours', 30], ['Depuis le début', Infinity]].map(([label, days]) => {
    const cut = days === Infinity ? 0 : Date.now() - days * DAY;
    const c = { follower_gained: 0, follower_lost: 0, following_added: 0, following_removed: 0 };
    for (let i = A.events.length - 1; i >= 0 && A.events[i].t >= cut; i--) if (A.events[i].type in c) c[A.events[i].type]++;
    const net = c.follower_gained - c.follower_lost;
    return `<tr><td>${label}</td><td class="up">+${c.follower_gained}</td><td class="down">−${c.follower_lost}</td>
      <td class="${net > 0 ? 'up' : net < 0 ? 'down' : ''}">${net > 0 ? '+' : ''}${net}</td><td>+${c.following_added}</td><td>−${c.following_removed}</td></tr>`;
  }).join('');
  const html = `${kpis()}${dailyBars(30)}
    <div class="grid2">
      <div class="card" style="margin:0"><h3><span>Abonnés</span></h3><div class="big">${fmtNum(a.followerCount)}</div>${lineChart(s.map((x) => ({ t: x.t, v: x.followers })), 'var(--text)')}</div>
      <div class="card" style="margin:0"><h3><span>Abonnements</span></h3><div class="big">${fmtNum(a.followingCount)}</div>${lineChart(s.map((x) => ({ t: x.t, v: x.following })), 'var(--muted)')}</div>
    </div>
    <div class="card"><table class="sum"><thead><tr><th>Période</th><th>Abonnés</th><th>Unfollows</th><th>Solde</th><th>Abonnements</th><th>Désabonnements</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="hint-line">Suivi depuis le ${fmtDate(A.state.baselineAt, false)} · ${fmtNum(s.length)} mesure${s.length > 1 ? 's' : ''}</div>`;
  return { controls: '', html };
}

// ------------------------------------------------------------------ Historique (time machine)

const dayStr = (t) => new Date(t).toLocaleDateString('fr-CA'); // YYYY-MM-DD in local time
const endOfDay = (s) => new Date(s + 'T23:59:59.999').getTime();

function viewHistory() {
  const h = ui.history;
  const min = dayStr(A.state.baselineAt);
  const max = dayStr(Date.now());
  if (!h.b || h.b > max) h.b = max;
  if (!h.a) h.a = dayStr(Math.max(A.state.baselineAt, Date.now() - 7 * DAY));
  if (h.a < min) h.a = min;
  if (h.a > h.b) [h.a, h.b] = [h.b, h.a];

  const SA = listAt(h.kind, endOfDay(h.a));
  const SB = listAt(h.kind, endOfDay(h.b));
  const arrived = [...SB].filter((pk) => !SA.has(pk));
  const left = [...SA].filter((pk) => !SB.has(pk));
  const controls = `${seg('hkind', [['followers', 'Abonnés'], ['following', 'Abonnements']], h.kind)}
    <div class="tm"><input type="date" id="hA" value="${h.a}" min="${min}" max="${max}"><span class="arrow">→</span><input type="date" id="hB" value="${h.b}" min="${min}" max="${max}"></div>
    <div class="grow"></div>${seg('hseg', [['in', 'Arrivés', arrived.length], ['out', 'Partis', left.length]], h.seg)}`;

  const diff = SB.size - SA.size;
  const dn = (s) => new Date(s + 'T12:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  const res = `<div class="tm-res"><span><b>${fmtNum(SA.size)}</b> le ${dn(h.a)}</span><span class="faint">→</span><span><b>${fmtNum(SB.size)}</b> le ${dn(h.b)}</span>
    <span class="${diff > 0 ? 'up' : diff < 0 ? 'down' : 'faint'}">${diff > 0 ? '+' : ''}${fmtNum(diff)}</span></div>`;

  const q = ui.q.toLowerCase();
  const items = (h.seg === 'in' ? arrived : left).filter((pk) => matches(pk, q));
  const type = h.seg === 'in'
    ? (h.kind === 'followers' ? 'follower_gained' : 'following_added')
    : (h.kind === 'followers' ? 'follower_lost' : 'following_removed');
  const from = endOfDay(h.a), to = endOfDay(h.b);
  const when = (pk) => evOf(pk).filter((e) => e.type === type && e.t > from && e.t <= to).pop()?.t;
  const html = res + (items.length
    ? listHtml(items, (pk) => { const t = when(pk); return row(pk, { dot: h.seg === 'in' ? 'gain' : 'loss', aside: t ? dn(dayStr(t)) : '', title: t ? fmtDate(t) : '' }); })
    : emptyBox('Aucun changement', `Données disponibles depuis le ${fmtDate(A.state.baselineAt, false)}.`));
  return { controls, html, count: items.length, csv: { name: `historique_${h.kind}_${h.seg}_${h.a}_${h.b}`, pks: items } };
}

// ------------------------------------------------------------------ Comparer

function viewCompare() {
  const others = Object.values(D.accounts).filter((x) => x.id !== ui.acc);
  if (!others.length) return { controls: '', html: emptyBox('Un seul compte', 'Ajoute un deuxième compte pour comparer leurs abonnés.') };
  if (!ui.compare.other || !D.accounts[ui.compare.other] || ui.compare.other === ui.acc) ui.compare.other = others[0].id;
  const other = D.accounts[ui.compare.other];
  const select = `<select id="cmpOther">${others.map((x) => `<option value="${esc(x.id)}" ${x.id === other.id ? 'selected' : ''}>avec @${esc(x.username)}</option>`).join('')}</select>`;
  if (!O || O.id !== other.id) {
    loadOther(other.id);
    return { controls: select, html: emptyBox('Chargement…') };
  }
  if (!A.state || !O.state) return { controls: select, html: emptyBox('Données manquantes', 'Les deux comptes doivent avoir été scannés au moins une fois.') };
  const ga = new Set(A.state.following);
  const fb = new Set(O.state.followers), gb = new Set(O.state.following);
  const lists = {
    followers: A.state.followers.filter((pk) => fb.has(pk)),
    following: A.state.following.filter((pk) => gb.has(pk)),
    friends: A.state.followers.filter((pk) => ga.has(pk) && fb.has(pk) && gb.has(pk)),
  };
  const cur = lists[ui.compare.seg] ? ui.compare.seg : 'followers';
  const controls = `${select}<div class="grow"></div>${seg('cseg', [['followers', 'Abonnés communs', lists.followers.length], ['following', 'Abonnements communs', lists.following.length], ['friends', 'Amis communs', lists.friends.length]], cur)}`;
  const q = ui.q.toLowerCase();
  const items = lists[cur].filter((pk) => matches(pk, q));
  const html = items.length ? listHtml(items, (pk) => row(pk, {})) : emptyBox('Aucun compte en commun');
  return { controls, html, count: items.length, csv: { name: `commun_${other.username}_${cur}`, pks: items } };
}

async function loadOther(id) {
  const st = await get(K.state(id), null);
  O = { id, state: st };
  if (ui.view === 'compare') renderContent();
}

// ================================================================== profile drawer

function openDrawer(pk) {
  ui.pk = pk;
  writeHash();
  renderDrawer();
  $('#scrim').hidden = false;
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
}

function closeDrawer() {
  ui.pk = null;
  writeHash();
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  $('#scrim').hidden = true;
}

function renderDrawer() {
  const pk = ui.pk;
  if (!pk || !A) return;
  const u = user(pk);
  const self = isSelf();
  const accName = esc(acc().username);
  const st = A.state;
  const F = st ? sets().F.has(pk) : false, G = st ? sets().G.has(pk) : false;
  const w = D.watch[pk];
  const evs = evOf(pk);
  const fast = st ? fastUnfollowers().find((x) => x.pk === pk) : null;
  const unst = st ? unstable().find((x) => x.pk === pk) : null;
  const sinceF = st?.since?.followers?.[pk], sinceG = st?.since?.following?.[pk];
  const names = evs.filter((e) => e.type === 'renamed').map((e) => e.from);

  const chips = [
    F && G ? '<span class="chip yes">Ami</span>' : '',
    `<span class="chip ${F ? 'yes' : ''}">${F ? (self ? 'Te suit' : `Suit @${accName}`) : (self ? 'Ne te suit pas' : `Ne suit pas @${accName}`)}</span>`,
    `<span class="chip ${G ? 'yes' : ''}">${G ? (self ? 'Tu le suis' : `Suivi par @${accName}`) : (self ? 'Tu ne le suis pas' : `Pas suivi par @${accName}`)}</span>`,
    fast ? `<span class="chip warn">Follow/unfollow${fast.n > 1 ? ` ×${fast.n}` : ''}</span>` : '',
    unst && !fast ? `<span class="chip warn">${unst.n} départs</span>` : '',
  ].join('');
  const fact = (label, value) => `<div><span>${label}</span><b>${value}</b></div>`;
  const dateOr = (has, t) => (!has ? '—' : t ? fmtDate(t, false) : 'Avant le suivi');

  const timeline = evs.slice().reverse().map((e) => {
    const m = EVENT_META[e.type];
    return `<div><span class="dot ${e.unavailable ? '' : m.cls}"></span><span>${evVerb(e, self, accName)}</span><span title="${e.at ? `Détecté le ${fmtDate(e.t)}` : ''}">${fmtDate(evTime(e))}</span></div>`;
  }).join('');

  $('#drawer').innerHTML = `
    <div class="dr-top"><button class="icon-btn" data-action="close" title="Fermer (Échap)">${icon('x', 16)}</button></div>
    <div class="dr-id">${avatar(u, 72)}
      <h2>${esc(u.username || pk)}${u.verified ? `<span class="ver">${icon('check', 15)}</span>` : ''}</h2>
      ${u.full_name ? `<div class="muted">${esc(u.full_name)}</div>` : ''}
      ${names.length ? `<div class="faint" style="font-size:12px">Anciennement ${names.map((n) => esc(n)).join(', ')}</div>` : ''}
    </div>
    <div class="dr-actions">
      ${followBtn(pk, true)}
      ${isSelf() && F && /^\d+$/.test(pk) ? `<button class="pill-btn lg ghost-danger" data-follow="${esc(pk)}" data-op="remove" title="Retirer cet abonné : il ne te suivra plus, sans être bloqué ni prévenu">Retirer</button>` : ''}
      ${u.username ? (isSelf()
        ? `<a class="icon-btn" href="${profileUrl(u.username)}" target="_blank" rel="noopener" title="Ouvrir sur Instagram" style="width:34px;height:34px;box-shadow:inset 0 0 0 1px var(--line-strong)">${icon('external', 15)}</a>`
        : `<a class="btn primary" href="${profileUrl(u.username)}" target="_blank" rel="noopener">${icon('external', 14)}Ouvrir sur Instagram</a>`) : ''}
      <button class="icon-btn${w ? ' on' : ''}" data-star="${esc(pk)}" title="${w ? 'Ne plus surveiller' : 'Surveiller ce compte'}" style="width:34px;height:34px;box-shadow:inset 0 0 0 1px var(--line-strong)">${icon('star', 15)}</button>
    </div>
    <div class="chips">${chips}</div>
    <div class="facts">
      ${fact(self ? 'T’a suivi' : 'Abonné depuis', dateOr(F, sinceF))}
      ${fact(self ? 'Tu le suis depuis' : 'Suivi depuis', dateOr(G, sinceG))}
      ${fact('Premier changement', evs.length ? fmtDate(evs[0].t, false) : '—')}
      ${fact('Changements', fmtNum(evs.length))}
      ${isSelf() && Object.keys(D.stories || {}).length ? fact('Stories vues', `${storyStats().count.get(pk) || 0} / ${storyStats().stories.length}`) : ''}
    </div>
    ${w ? `<div class="dr-sec">Note</div><textarea id="note" maxlength="1000" placeholder="Pourquoi tu surveilles ce compte…">${esc(w.note || '')}</textarea>` : ''}
    <div class="dr-sec">Historique</div>
    ${timeline ? `<div class="tl">${timeline}</div>` : `<div class="faint">Aucun changement depuis le début du suivi${st ? ` (${fmtDate(st.baselineAt, false)})` : ''}.</div>`}`;
}

// ================================================================== settings

const SETTINGS_TABS = {
  general: ['Scans', 'refresh'],
  notifications: ['Notifications', 'activity'],
  accounts: ['Comptes', 'followers'],
  data: ['Données', 'download'],
  about: ['À propos', 'clock'],
};

function openSettings(tab) {
  if (tab) ui.settingsTab = tab;
  renderSettings();
  if (!$('#settings').open) $('#settings').showModal();
}

function renderSettings() {
  const s = D.settings;
  const tab = SETTINGS_TABS[ui.settingsTab] ? ui.settingsTab : 'general';
  const choice = (key, opts) => `<div class="seg">${opts.map(([v, l]) =>
    `<button class="${String(s[key]) === String(v) ? 'on' : ''}" data-setv="${key}:${v}">${l}</button>`).join('')}</div>`;
  const toggle = (id, attrs, checked) => `<input type="checkbox" class="switch" id="${id}" ${attrs} ${checked ? 'checked' : ''}>`;
  const notif = (key, label, small) => `<div class="set-row"><label for="n_${key}">${label}${small ? `<small>${small}</small>` : ''}</label>${toggle(`n_${key}`, `data-notify="${key}"`, s.notify[key])}</div>`;

  let body = '';
  if (tab === 'general') {
    const autoOn = s.autoScan !== false;
    body = `
      <div class="set-group"><div class="set-row"><label for="autoScan">Scans automatiques<small>${autoOn ? 'Traker scanne seul en arrière-plan selon les fréquences ci-dessous.' : 'Désactivés : seuls tes scans manuels sont lancés.'}</small></label>
        ${toggle('autoScan', 'data-setting="autoScan"', autoOn)}</div></div>
      <div class="set-group"${autoOn ? '' : ' style="opacity:.45;pointer-events:none"'}><div class="set-row col"><div class="txt">Scan rapide automatique<small>Les ~150 plus récents de chaque liste : nouveaux abonnés en quasi temps réel, très léger.</small></div>
        ${choice('quickScanMinutes', [[0, 'Off'], [30, '30 min'], [60, '1 h'], [120, '2 h'], [240, '4 h']])}</div>
      <div class="set-row col"><div class="txt">Scan complet automatique<small>Listes entières : nécessaire pour détecter les unfollows.</small></div>
        ${choice('fullScanHours', [[0, 'Off'], [6, '6 h'], [12, '12 h'], [24, '24 h'], [48, '48 h']])}</div>
      <div class="set-row"><label for="bgTab">Onglet Instagram en arrière-plan<small>Ouvert puis refermé automatiquement si aucun onglet Instagram n’est ouvert.</small></label>
        ${toggle('bgTab', 'data-setting="allowBackgroundTab"', s.allowBackgroundTab)}</div></div>
      <div class="set-group"><div class="lbl">Sans scan</div>
      <div class="set-row"><label for="passive">Capture pendant la navigation<small>Quand tu ouvres une liste d’abonnés, tes notifications ou les spectateurs d’une story sur instagram.com, Traker enregistre ce qu’Instagram affiche déjà. Aucune requête en plus.</small></label>
        ${toggle('passive', 'data-setting="passiveCapture"', s.passiveCapture)}</div>
      <div class="set-row"><label for="overlay">Relation sur instagram.com<small>Sur chaque profil, une pastille indique s’il te suit, depuis quand, ou s’il t’a unfollow.</small></label>
        ${toggle('overlay', 'data-setting="showOverlay"', s.showOverlay)}</div>
      <div class="set-row"><label for="inbox">Heure exacte des nouveaux abonnés<small>Lit tes notifications Instagram pendant les scans pour dater chaque abonnement à la minute près.</small></label>
        ${toggle('inbox', 'data-setting="readInbox"', s.readInbox)}</div></div>`;
  } else if (tab === 'notifications') {
    body = `<div class="set-group">
      ${notif('lost', 'Unfollows', 'Quelqu’un ne te suit plus')}
      ${notif('friendLost', 'Amitiés rompues', 'Un abonnement mutuel est cassé')}
      ${notif('watched', 'Favoris', 'Tout changement d’un compte surveillé')}
      ${notif('gained', 'Nouveaux abonnés')}
      ${notif('friendNew', 'Nouvelles amitiés')}
      ${notif('theirUnfollows', 'Désabonnements des autres comptes suivis')}
      </div><div class="set-btns"><button class="btn sm" data-action="testNotif">Envoyer une notification de test</button></div>`;
  } else if (tab === 'accounts') {
    const list = Object.values(D.accounts);
    body = `<div class="set-group">${list.length ? list.map((x) => `<div class="acc-row">${avatar(x, 32)}
        <div class="txt"><b>${esc(x.username)}</b><span>${x.isSelf ? 'Mon compte · ' : ''}${x.lastScanAt ? `scanné ${timeAgo(x.lastScanAt)}` : 'jamais scanné'}</span></div>
        <label class="faint" style="font-size:12px" for="auto_${esc(x.id)}">Auto</label>${toggle(`auto_${esc(x.id)}`, `data-auto="${esc(x.id)}" title="Inclure dans les scans automatiques"`, x.auto !== false)}
        <button class="btn sm ghost" data-remove="${esc(x.id)}" title="Retirer ce compte et son historique">${icon('trash', 14)}</button></div>`).join('')
      : '<div class="faint">Aucun compte.</div>'}</div>
      <div class="set-group"><div class="lbl">Ajouter</div><form id="addForm" style="display:flex;gap:8px"><input id="addInput" type="text" placeholder="@pseudo ou lien de profil" style="flex:1"><button class="btn" type="submit">Ajouter</button></form>
      <div class="msg muted" id="addMsg" style="font-size:12px;margin-top:6px"></div></div>`;
  } else if (tab === 'data') {
    body = `<div class="set-group"><div class="stat-grid" id="dataStats"><div><span>Stockage</span><b>…</b></div><div><span>Profils connus</span><b>${fmtNum(Object.keys(D.users).length)}</b></div><div><span>Comptes</span><b>${fmtNum(Object.keys(D.accounts).length)}</b></div></div></div>
      <div class="set-group"><div class="lbl">Export Instagram</div>
        <div class="txt muted" style="font-size:12.5px;line-height:1.55;margin:4px 0 10px">Ajoute la date de chaque abonnement d’avant ton premier scan, et tes anciens désabonnements.</div>
        <ol class="mini-steps">
          <li><a href="https://accountscenter.instagram.com/info_and_permissions/dyi/" target="_blank" rel="noopener">Télécharger tes informations</a> sur Instagram</li>
          <li>« Certaines informations » → <b>Abonnés et abonnements</b>, format <b>JSON</b></li>
          <li>Dépose ici le .zip reçu par e-mail</li>
        </ol>
        <div class="drop" id="drop" data-action="pickExport">${icon('upload', 18)}<span>Glisse le fichier ici ou <u>parcourir</u></span><small>.zip ou fichiers .json</small></div>
        <div id="importRes" class="import-res"></div>
      </div>
      <div class="set-group"><div class="lbl">Sauvegardes</div>
      <div class="set-row"><label for="autoBk">Sauvegarde automatique<small>${D.meta?.lastBackupAt ? `Dernière : ${timeAgo(D.meta.lastBackupAt)} · ` : ''}Téléchargements/Traker, après chaque scan complet et chaque jour. Garde tes données si tu réinstalles l’extension.</small></label>
        ${toggle('autoBk', 'data-setting="autoBackup"', s.autoBackup)}</div>
      <div class="set-row"><div class="txt">Sauvegarder maintenant</div><button class="btn sm" data-action="backupNow">${icon('download', 14)}Sauvegarder</button></div>
      <div class="set-row"><div class="txt">Exporter une copie<small>Choisir où enregistrer le fichier.</small></div><button class="btn sm" data-action="export">${icon('download', 14)}Exporter</button></div>
      <div class="set-row"><div class="txt">Restauration<small>Remplace toutes les données actuelles par une sauvegarde.</small></div><button class="btn sm" data-action="import">${icon('upload', 14)}Restaurer</button></div></div>
      <div class="set-group"><div class="set-row"><label for="pics">Garder les photos de profil<small>Copie miniature des photos des comptes qui changent : elles restent visibles même quand Instagram les retire.</small></label>
        ${toggle('pics', 'data-setting="cachePics"', s.cachePics)}</div></div>`;
    chrome.storage.local.getBytesInUse(null).then((b) => {
      const el = $('#dataStats b');
      if (el) el.textContent = b > 1048576 ? `${(b / 1048576).toFixed(1).replace('.', ',')} Mo` : `${Math.max(1, Math.round(b / 1024))} Ko`;
    }).catch(() => {});
  } else {
    const m = D.meta || {};
    body = `<div class="set-group"><div class="stat-grid">
        <div><span>Version</span><b>${esc(chrome.runtime.getManifest?.().version || '—')}</b></div>
        <div><span>Données</span><b>v${m.schema || '—'}</b></div>
        <div><span>Sauvegarde auto</span><b>${m.lastBackupAt ? timeAgo(m.lastBackupAt) : 'jamais'}</b></div></div></div>
      <div class="set-group"><div class="lbl">Mettre à jour sans rien perdre</div>
        <ol class="mini-steps">
          <li>Remplace les fichiers du dossier Traker par la nouvelle version</li>
          <li>Dans <b>chrome://extensions</b>, clique sur <b>↻</b> (ne supprime pas l’extension)</li>
          <li>Recharge tes onglets Instagram</li>
        </ol>
        <div class="muted" style="font-size:12.5px;line-height:1.6">Supprimer l’extension efface ses données : une copie est gardée dans <b>Téléchargements/Traker</b>, à restaurer depuis l’accueil ou l’onglet Données.</div></div>
      <div class="set-group"><div class="lbl">Raccourcis</div><div class="keys">
        <kbd>⌘ K</kbd><span>Rechercher un profil, une vue, une action</span>
        <kbd>/</kbd><span>Filtrer la liste affichée</span>
        <kbd>Échap</kbd><span>Fermer la fiche, la sélection ou la fenêtre</span>
      </div></div>
      <div class="set-group"><div class="lbl">Nouveautés</div>
        ${CHANGELOG.map((c) => `<div class="cl"><b>${c.v}</b><ul>${c.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul></div>`).join('')}</div>`;
  }

  $('#settings').innerHTML = `<div class="st">
    <nav class="st-nav"><div class="st-title">Réglages</div>
      ${Object.entries(SETTINGS_TABS).map(([k, [l, ic]]) => `<button class="nav-item ${k === tab ? 'on' : ''}" data-stab="${k}">${icon(ic, 15)}<span class="lbl">${l}</span></button>`).join('')}
    </nav>
    <section class="st-body">
      <div class="st-head"><h2>${SETTINGS_TABS[tab][0]}</h2><span class="saved" id="saved">${icon('check', 13)}Enregistré</span>
        <button class="icon-btn" data-action="closeSettings" title="Fermer">${icon('x', 16)}</button></div>
      <div class="st-content">${body}</div>
    </section></div>`;
}

function flashSaved() {
  const el = $('#saved');
  if (!el) return;
  el.classList.add('show');
  clearTimeout(flashSaved.t);
  flashSaved.t = setTimeout(() => el.classList.remove('show'), 1400);
}

// ------------------------------------------------------------------ command palette (⌘K)

const pal = { q: '', idx: 0, items: [] };

function openPalette() {
  pal.q = ''; pal.idx = 0;
  $('#palette').innerHTML = `<div class="pal-in">${icon('search', 17)}<input id="palInput" placeholder="Rechercher un profil, une vue, une action…" autocomplete="off" spellcheck="false"><kbd>Échap</kbd></div>
    <div class="pal-list" id="palList"></div>
    <div class="pal-foot"><span><kbd>↑</kbd><kbd>↓</kbd> naviguer</span><span><kbd>↵</kbd> ouvrir</span></div>`;
  $('#palette').showModal();
  renderPalette();
  $('#palInput').focus();
}

function paletteItems(q) {
  const ql = q.trim().toLowerCase().replace(/^@/, '');
  const has = (s) => !ql || s.toLowerCase().includes(ql);
  const out = [];
  if (A?.state && ql) {
    const pool = new Set([...A.state.followers, ...A.state.following, ...A.byPk.keys()]);
    const hits = [];
    for (const pk of pool) {
      if (!matches(pk, ql)) continue;
      const un = (D.users[pk]?.username || '').toLowerCase();
      hits.push({ pk, score: un === ql ? 0 : un.startsWith(ql) ? 1 : 2 });
      if (hits.length > 300) break;
    }
    hits.sort((a, b) => a.score - b.score).slice(0, 7).forEach(({ pk }) => out.push({
      group: 'Profils', avatar: user(pk), label: user(pk).username || pk, hint: relationLabel(pk), run: () => openDrawer(pk),
    }));
  }
  Object.entries(VIEWS).forEach(([k, v]) => {
    if (viewVisible(k) && acc() && has(v.label)) out.push({ group: 'Aller à', icon: v.icon, label: v.label, run: () => setView(k) });
  });
  [
    ['bolt', 'Scan rapide', () => startScan('quick'), !!acc()],
    ['refresh', 'Scan complet', () => startScan('full'), !!acc()],
    ['plus', 'Ajouter un compte', () => openSettings('accounts'), true],
    ['sliders', 'Réglages', () => openSettings(), true],
    ['activity', 'Notifications', () => openSettings('notifications'), true],
    ['download', 'Sauvegarder les données', () => exportJson(), true],
  ].forEach(([ic, label, run, ok]) => { if (ok && has(label)) out.push({ group: 'Actions', icon: ic, label, run }); });
  Object.values(D.accounts).forEach((x) => {
    if (x.id !== ui.acc && has(x.username)) out.push({ group: 'Comptes', avatar: x, label: x.username, hint: 'basculer', run: () => selectAccount(x.id) });
  });
  return out;
}

function renderPalette() {
  pal.items = paletteItems(pal.q);
  if (pal.idx >= pal.items.length) pal.idx = Math.max(0, pal.items.length - 1);
  let html = '', group = '';
  pal.items.forEach((it, i) => {
    if (it.group !== group) { html += `<div class="pal-group">${it.group}</div>`; group = it.group; }
    html += `<div class="pal-item ${i === pal.idx ? 'on' : ''}" data-pi="${i}">${it.avatar ? avatar(it.avatar, 24) : icon(it.icon, 16)}<b>${esc(it.label)}</b>${it.hint ? `<span>${esc(it.hint)}</span>` : ''}</div>`;
  });
  $('#palList').innerHTML = html || '<div class="empty" style="padding:28px">Aucun résultat</div>';
  $('#palList .pal-item.on')?.scrollIntoView({ block: 'nearest' });
}

function runPalette(i) {
  const it = pal.items[i];
  if (!it) return;
  $('#palette').close();
  it.run();
}

async function saveSettings(patch) {
  const s = await getSettings();
  const next = { ...s, ...patch, notify: { ...s.notify, ...(patch.notify || {}) } };
  await set(K.settings, next);
  D.settings = next;
  flashSaved();
}

// ================================================================== export / import

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function exportCsv() {
  if (!lastCsv) return;
  // Neutralise spreadsheet formulas (=, +, -, @) and quote every cell.
  const cell = (v) => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; return `"${t.replace(/"/g, '""')}"`; };
  const lines = [['username', 'full_name', 'profile_url', 'id', 'verified', 'favorite'].join(',')];
  for (const pk of lastCsv.pks) {
    const u = user(pk);
    lines.push([u.username, u.full_name, u.username ? profileUrl(u.username) : '', pk, !!u.verified, !!D.watch[pk]].map(cell).join(','));
  }
  const safe = (t) => String(t).replace(/[^a-z0-9._-]+/gi, '_').slice(0, 60);
  download(`traker_${safe(acc().username)}_${safe(lastCsv.name)}_${dayStr(Date.now())}.csv`, '﻿' + lines.join('\n'), 'text/csv');
}

async function exportJson() {
  const all = await chrome.storage.local.get(null);
  delete all[K.scan];
  download(`traker_sauvegarde_${dayStr(Date.now())}.json`, JSON.stringify(all), 'application/json');
  toast('Sauvegarde téléchargée');
}

async function importJson(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { toast('Fichier illisible'); return; }
  if (!data || typeof data !== 'object' || !data.accounts || typeof data.accounts !== 'object') {
    toast('Ce fichier n’est pas une sauvegarde Traker'); return;
  }
  const allowed = /^(accounts|users|settings|watch|unseen|followTimes|pics|stories|(state|events|snaps)_\d+)$/;
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  // Keep only known keys with the expected shape; ids must be numeric.
  const shapeOk = (k, v) => {
    if (/^events_/.test(k) || /^snaps_/.test(k)) return Array.isArray(v) && v.every((e) => isObj(e) && Number.isFinite(e.t));
    if (/^state_/.test(k)) return isObj(v) && Array.isArray(v.followers) && Array.isArray(v.following);
    if (k === 'accounts') return isObj(v) && Object.entries(v).every(([id, a]) => /^\d+$/.test(id) && isObj(a) && typeof a.username === 'string');
    return isObj(v);
  };
  const clean = Object.fromEntries(Object.entries(data).filter(([k, v]) => allowed.test(k) && shapeOk(k, v)));
  if (!clean.accounts || !Object.keys(clean.accounts).length) { toast('Sauvegarde invalide ou vide'); return; }
  const n = Object.keys(clean.accounts).length;
  if (!confirm(`Restaurer cette sauvegarde (${n} compte${n > 1 ? 's' : ''}) ?\nToutes les données actuelles de Traker seront remplacées.`)) return;
  await chrome.storage.local.clear();
  await chrome.storage.local.set(clean);
  await send({ cmd: 'restored' });
  $('#settings').close();
  toast('Sauvegarde restaurée');
}

async function importInstagramExport(files) {
  const box = $('#importRes');
  const show = (html, cls = '') => { if (box) { box.className = `import-res ${cls}`; box.innerHTML = html; } };
  show('<span class="spin"></span> Lecture de l’export…');
  let data;
  try { data = await parseInstagramExport(files); } catch (e) { show(esc(e.message), 'err'); return; }
  const r = await send({ cmd: 'importExport', ...data });
  if (!r?.ok) { show(esc(r?.error || 'Import impossible'), 'err'); return; }
  const n = (v, one, many) => `<b>${fmtNum(v)}</b> ${v > 1 ? many : one}`;
  const parts = [
    r.followersDated ? n(r.followersDated, 'abonné daté', 'abonnés datés') : '',
    r.followingDated ? n(r.followingDated, 'abonnement daté', 'abonnements datés') : '',
    r.unfollowedAdded ? n(r.unfollowedAdded, 'ancien désabonnement', 'anciens désabonnements') : '',
  ].filter(Boolean);
  show(`${icon('check', 14)}<span>${parts.length ? parts.join(' · ') : 'Rien de nouveau : tout était déjà daté.'}${r.unmatched ? `<small>${fmtNum(r.unmatched)} comptes de l’export ne sont plus dans tes listes.</small>` : ''}</span>`, 'ok');
  toast('Export Instagram importé');
}

for (const ev of ['dragover', 'dragenter']) document.addEventListener(ev, (e) => {
  const d = e.target.closest?.('#drop');
  if (d) { e.preventDefault(); d.classList.add('over'); }
});
document.addEventListener('dragleave', (e) => { e.target.closest?.('#drop')?.classList.remove('over'); });
document.addEventListener('drop', (e) => {
  const d = e.target.closest?.('#drop');
  if (!d) return;
  e.preventDefault();
  d.classList.remove('over');
  if (e.dataTransfer?.files?.length) importInstagramExport([...e.dataTransfer.files]);
});

// ================================================================== actions

async function toggleWatch(pk) {
  const w = { ...D.watch };
  if (w[pk]) delete w[pk]; else w[pk] = { note: '', t: Date.now() };
  D.watch = w;
  await set(K.watch, w);
  if (w[pk]) send({ cmd: 'cachePics', pks: [pk] });
  toast(w[pk] ? 'Surveillé — tu seras alerté de ses changements' : 'Retiré des favoris');
}

async function selectAccount(id) {
  ui.acc = id; ui.q = ''; ui.limit = PAGE; ui.menu = false; ui.sel = null;
  closeDrawer();
  await loadAccount();
  renderAll();
  markSeen();
}

function setView(v) {
  ui.view = v; ui.q = ''; ui.limit = PAGE; ui.sel = null;
  renderAll();
  const c = $('#content');
  c.classList.remove('enter'); void c.offsetWidth; c.classList.add('enter');
  scrollTo(0, 0);
  markSeen();
}

function markSeen() {
  if (ui.acc && ui.view === 'activity' && document.visibilityState === 'visible' && D.unseen[ui.acc]) send({ cmd: 'markSeen', id: ui.acc });
}

async function startScan(mode) {
  const r = await send({ cmd: 'scan', id: ui.acc, mode });
  if (!r?.ok) toast(r?.error || 'Erreur');
}

async function addSelf(msgEl) {
  if (msgEl) { msgEl.className = msgEl.id === 'addMsg' ? 'msg' : 'muted'; msgEl.textContent = 'Connexion à Instagram…'; }
  const r = await send({ cmd: 'addSelf' });
  if (!r?.ok) {
    if (msgEl) { msgEl.className = msgEl.id === 'addMsg' ? 'msg err' : 'err'; msgEl.textContent = r?.error || 'Erreur'; } else toast(r?.error || 'Erreur');
    return;
  }
  await afterAdd(r.account);
}

async function afterAdd(account) {
  ui.menu = false;
  ui.acc = account.id;
  await send({ cmd: 'scan', id: account.id, mode: 'full' });
  toast(`${account.username} ajouté — premier scan lancé`);
  if ($('#settings').open) setTimeout(renderSettings, 300);
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-follow],[data-star],[data-pk],[data-acc],[data-view],[data-seg],[data-action],[data-stab],[data-setv],[data-remove],[data-pi]');
  if (ui.menu && !e.target.closest('#switcher')) { ui.menu = false; renderSwitcher(); }
  if (ui.syncMenu && !e.target.closest('#sync')) { ui.syncMenu = false; renderSync(); }
  if (!t) return;
  if (e.target.closest('a[href]')) return; // Instagram links open normally

  if (t.dataset.follow) { e.stopPropagation(); return onFollowClick(t); }
  if (t.dataset.star) { e.stopPropagation(); await toggleWatch(t.dataset.star); return; }
  if (t.dataset.pi) return runPalette(Number(t.dataset.pi));
  if (t.dataset.acc) return selectAccount(t.dataset.acc);
  if (t.dataset.view) return setView(t.dataset.view);
  if (t.dataset.stab) { ui.settingsTab = t.dataset.stab; return renderSettings(); }
  if (t.dataset.setv) {
    const [key, val] = t.dataset.setv.split(':');
    await saveSettings({ [key]: Number(val) });
    return renderSettings(), flashSaved();
  }
  if (t.dataset.remove) {
    if (!t.classList.contains('confirm')) {
      t.classList.add('confirm'); t.textContent = 'Retirer';
      clearTimeout(t._t); t._t = setTimeout(() => { t.classList.remove('confirm'); t.innerHTML = icon('trash', 14); }, 3000);
      return;
    }
    await send({ cmd: 'removeAccount', id: t.dataset.remove });
    if (t.dataset.remove === ui.acc) ui.acc = null;
    toast('Compte retiré');
    setTimeout(renderSettings, 250);
    return;
  }
  if (t.dataset.seg) {
    const [name, val] = t.dataset.seg.split(':');
    const map = { atype: ['activity', 'type'], arange: ['activity', 'range'], rseg: ['relations', 'seg'], useg: ['unfollows', 'seg'], sseg: ['stories', 'seg'], hkind: ['history', 'kind'], hseg: ['history', 'seg'], cseg: ['compare', 'seg'] };
    if (!map[name]) return;
    const [k, f] = map[name];
    ui[k][f] = val; ui.limit = PAGE;
    return renderContent();
  }
  if (t.dataset.pk && !t.dataset.action) {
    if (ui.sel) {
      const pk = t.dataset.pk;
      if (ui.sel.has(pk)) ui.sel.delete(pk); else ui.sel.add(pk);
      t.classList.toggle('picked', ui.sel.has(pk));
      t.querySelector('.ck')?.classList.toggle('on', ui.sel.has(pk));
      renderSelBar();
      return;
    }
    return openDrawer(t.dataset.pk);
  }

  switch (t.dataset.action) {
    case 'menu': ui.menu = !ui.menu; ui.syncMenu = false; renderSwitcher(); if (ui.menu) $('#addInput')?.focus(); break;
    case 'syncMenu': ui.syncMenu = !ui.syncMenu; renderSync(); break;
    case 'toggleSelect': ui.sel = ui.sel ? null : new Set(); renderContent(); break;
    case 'toggleAuto': {
      const on = D.settings?.autoScan === false;
      await saveSettings({ autoScan: on });
      ui.syncMenu = false;
      renderSync();
      toast(on ? 'Scans automatiques activés' : 'Scans automatiques désactivés');
      break;
    }
    case 'toggleVerified': ui.relations.hideVerified = !ui.relations.hideVerified; ui.limit = PAGE; renderContent(); break;
    case 'backupNow': {
      t.disabled = true;
      const r = await send({ cmd: 'backupNow' });
      toast(r?.ok ? 'Sauvegarde enregistrée dans Téléchargements/Traker' : r?.error || 'Sauvegarde impossible');
      if ($('#settings').open) setTimeout(renderSettings, 200);
      break;
    }
    case 'selAll': {
      const all = memo.visible || [];
      ui.sel = ui.sel && ui.sel.size >= all.length ? new Set() : new Set(all.filter((pk) => /^\d+$/.test(pk)));
      renderContent();
      break;
    }
    case 'bulkUnfollow': {
      if (!ui.sel?.size) break;
      if (!t.classList.contains('confirm')) {
        t.classList.add('confirm');
        t.textContent = `Confirmer (${fmtNum(ui.sel.size)})`;
        clearTimeout(t._t);
        t._t = setTimeout(() => renderSelBar(), 3500);
        break;
      }
      const r = await send({ cmd: 'queueStart', pks: [...ui.sel] });
      if (!r?.ok) { toast(r?.error || 'Erreur'); break; }
      ui.sel = null;
      renderContent();
      toast(`${fmtNum(r.count)} désabonnement${r.count > 1 ? 's' : ''} programmé${r.count > 1 ? 's' : ''} — environ un toutes les 10 s, 40 par heure maximum`);
      break;
    }
    case 'queueStop': send({ cmd: 'queueStop' }); break;
    case 'queueClear': send({ cmd: 'queueClear' }); break;
    case 'addSelf': addSelf($('#addMsg') || $('#welcomeMsg')); break;
    case 'scan-quick': ui.syncMenu = false; startScan('quick'); break;
    case 'scan-full': ui.syncMenu = false; startScan('full'); break;
    case 'scan-all': ui.syncMenu = false; { const r = await send({ cmd: 'scan', mode: 'full' }); if (!r?.ok) toast(r?.error || 'Erreur'); } break;
    case 'cancel': send({ cmd: 'cancel' }); break;
    case 'csv': exportCsv(); break;
    case 'close': closeDrawer(); break;
    case 'closeSettings': $('#settings').close(); break;
    case 'export': exportJson(); break;
    case 'import': $('#importFile').click(); break;
    case 'pickExport': $('#exportFile').click(); break;
    case 'testNotif': { const r = await send({ cmd: 'testNotification' }); toast(r?.ok ? 'Notification envoyée' : r?.error || 'Erreur'); break; }
  }
});

document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'addForm') return;
  e.preventDefault();
  const input = $('#addInput'), msg = $('#addMsg');
  if (!input.value.trim()) return;
  msg.className = 'msg'; msg.textContent = 'Recherche du compte…';
  const r = await send({ cmd: 'addAccount', username: input.value });
  if (!r?.ok) { msg.className = 'msg err'; msg.textContent = r?.error || 'Erreur'; return; }
  await afterAdd(r.account);
});

let qTimer = null;
document.addEventListener('input', (e) => {
  if (e.target.id === 'q') {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => { ui.q = e.target.value; ui.limit = PAGE; renderContent(); }, 90);
  }
  if (e.target.id === 'note') {
    clearTimeout(e.target._t);
    const pk = ui.pk, val = e.target.value;
    e.target._t = setTimeout(() => {
      if (!D.watch[pk]) return;
      D.watch = { ...D.watch, [pk]: { ...D.watch[pk], note: val.slice(0, 1000) } };
      set(K.watch, D.watch);
    }, 400);
  }
});

document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'rsort') { ui.relations.sort = t.value; ui.limit = PAGE; renderContent(); }
  if (t.id === 'hA' || t.id === 'hB') { if (t.value) ui.history[t.id === 'hA' ? 'a' : 'b'] = t.value; renderContent(); }
  if (t.id === 'cmpOther') { ui.compare.other = t.value; O = null; renderContent(); }
  if (t.id === 'importFile' && t.files[0]) { await importJson(t.files[0]); t.value = ''; }
  if (t.id === 'exportFile' && t.files.length) { await importInstagramExport([...t.files]); t.value = ''; }
  if (t.dataset.setting) {
    await saveSettings({ [t.dataset.setting]: t.type === 'checkbox' ? t.checked : Number(t.value) });
    if (t.dataset.setting === 'autoScan') { renderSettings(); renderSync(); }
  }
  if (t.dataset.notify) await saveSettings({ notify: { [t.dataset.notify]: t.checked } });
  if (t.dataset.auto) {
    const accounts = await get(K.accounts, {});
    if (accounts[t.dataset.auto]) { accounts[t.dataset.auto].auto = t.checked; await set(K.accounts, accounts); flashSaved(); }
  }
});

document.addEventListener('keydown', (e) => {
  const palOpen = $('#palette').open;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (palOpen) $('#palette').close(); else openPalette();
    return;
  }
  if (palOpen) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = pal.items.length;
      if (n) { pal.idx = (pal.idx + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; renderPalette(); }
    } else if (e.key === 'Enter') { e.preventDefault(); runPalette(pal.idx); }
    return;
  }
  if (e.key === 'Escape') {
    if (ui.sel && !ui.pk) { ui.sel = null; renderContent(); }
    if (ui.pk && !$('#settings').open) closeDrawer();
    if (ui.menu) { ui.menu = false; renderSwitcher(); }
    if (ui.syncMenu) { ui.syncMenu = false; renderSync(); }
  }
  if (e.key === 'Enter' && e.target.classList?.contains('row')) openDrawer(e.target.dataset.pk);
  if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
    const q = $('#q'); if (q) { e.preventDefault(); q.focus(); }
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'palInput') { pal.q = e.target.value; pal.idx = 0; renderPalette(); }
});

$('#scrim').addEventListener('click', closeDrawer);
$('#openSettings').innerHTML = `${icon('sliders', 16)}<span class="lbl">Réglages</span>`;
$('#openSettings').addEventListener('click', () => openSettings());
$('#openPalette').innerHTML = `${icon('search', 15)}<span>Rechercher</span><kbd>${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} K</kbd>`;
$('#openPalette').addEventListener('click', openPalette);
$('#palette').addEventListener('click', (e) => { if (e.target === $('#palette')) $('#palette').close(); });
$('#settings').addEventListener('click', (e) => { if (e.target === $('#settings')) $('#settings').close(); });
document.addEventListener('visibilitychange', markSeen);

// ================================================================== live updates

let reloadTimer = null;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const keys = Object.keys(changes);
  if (changes[K.scan]) { D.scan = changes[K.scan].newValue || {}; renderSync(); }
  if (changes[K.queue]) { D.queue = changes[K.queue].newValue || null; renderQueue(); }
  if (changes[K.pics]) D.pics = changes[K.pics].newValue || {};
  if (changes[K.meta]) D.meta = changes[K.meta].newValue || {};
  if (changes[K.stories]) {
    D.stories = changes[K.stories].newValue || {};
    memo.story = null;
    if (acc()) { renderNav(); if (ui.view === 'stories') renderContent(); }
  }
  if (changes[K.unseen]) { D.unseen = changes[K.unseen].newValue || {}; renderNav(); if (ui.menu) renderSwitcher(); }
  if (changes[K.settings]) getSettings().then((s) => { D.settings = s; });
  if (changes[K.watch]) {
    D.watch = changes[K.watch].newValue || {};
    if (acc() && A) {
      renderContent();
      if (ui.pk && document.activeElement?.id !== 'note') renderDrawer();
    }
  }
  const heavy = keys.filter((k) => ![K.scan, K.unseen, K.settings, K.watch, K.queue, K.actions, K.pace, K.pics, K.meta, K.followTimes, K.stories].includes(k));
  if (!heavy.length) return;
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(async () => {
    const prevAcc = ui.acc;
    const y = scrollY;
    await loadAll();
    if (ui.acc !== prevAcc || !acc()) { closeDrawer(); renderAll(); return; }
    renderSide();
    if (!$('#top').innerHTML) renderTop();
    renderContent();
    if (ui.pk && document.activeElement?.id !== 'note') renderDrawer();
    scrollTo(0, y);
  }, 200);
});

// ================================================================== boot

readHash();
await loadAll();
renderAll();
if (D.meta.whatsNew && D.meta.whatsNewSeen !== D.meta.whatsNew) {
  setTimeout(() => toast(`Traker ${D.meta.whatsNew} est installé`, { label: 'Nouveautés', run: () => openSettings('about') }), 600);
  set(K.meta, { ...D.meta, whatsNewSeen: D.meta.whatsNew });
}
if (ui.pk && acc()) openDrawer(ui.pk);
markSeen();
