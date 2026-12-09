import { K, get, getSettings, profileUrl, EVENT_META, ago, timeAgo, fmtNum, esc, avatar, installAvatarFallback, send, icon } from './common.js';

installAvatarFallback();
const app = document.getElementById('app');
let selected = null;

function openDashboard(hash = '') {
  chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') + hash });
  window.close();
}

async function render() {
  const [accounts, scan, users, settings, unseen, pics] = await Promise.all([
    get(K.accounts, {}), get(K.scan, {}), get(K.users, {}), getSettings(), get(K.unseen, {}), get(K.pics, {}),
  ]);
  for (const [pk, data] of Object.entries(pics)) { if (users[pk]) users[pk].pic = data; if (accounts[pk]) accounts[pk].pic = data; }
  const list = Object.values(accounts).sort((a, b) => (b.isSelf ? 1 : 0) - (a.isSelf ? 1 : 0));

  if (!list.length) {
    app.innerHTML = `<div class="empty"><b>Traker</b>Connecte-toi à instagram.com dans Chrome, puis :</div>
      <button class="btn primary block" id="addSelf">Suivre mon compte</button>
      <div id="msg" class="muted" style="font-size:12px"></div>`;
    document.getElementById('addSelf').onclick = async (ev) => {
      const btn = ev.currentTarget, msg = document.getElementById('msg');
      btn.disabled = true;
      msg.className = 'muted'; msg.textContent = 'Connexion à Instagram…';
      const r = await send({ cmd: 'addSelf' });
      btn.disabled = false;
      if (!r?.ok) { msg.className = 'err'; msg.textContent = r?.error || 'Erreur'; return; }
      selected = r.account.id;
      await send({ cmd: 'scan', id: r.account.id, mode: 'full' });
    };
    return;
  }

  if (!selected || !accounts[selected]) selected = list[0].id;
  const a = accounts[selected];
  const [events, state] = await Promise.all([get(K.events(a.id), []), get(K.state(a.id), null)]);
  const self = !!a.isSelf;
  const seen = settings.lastSeen?.[a.id] || 0;
  const cut = Date.now() - 7 * 864e5;
  let g = 0, l = 0;
  for (let i = events.length - 1; i >= 0 && events[i].t >= cut; i--) {
    if (events[i].type === 'follower_gained') g++;
    if (events[i].type === 'follower_lost') l++;
  }
  let friends = 0;
  if (state) { const G = new Set(state.following); friends = state.followers.filter((pk) => G.has(pk)).length; }
  const last = Math.max(a.lastScanAt || 0, a.lastQuickAt || 0);

  const scanHtml = scan.running
    ? `<div class="scan"><div class="line"><span>${scan.mode === 'quick' ? 'Scan rapide' : 'Scan complet'} · ${esc(scan.phase || '')}${scan.kind ? ` ${fmtNum(scan.fetched)}/${fmtNum(scan.total)}` : ''}</span>
        <button class="icon-btn" id="cancel" title="Annuler" style="width:22px;height:22px">${icon('x', 13)}</button></div>
        <div class="bar ${scan.total ? '' : 'indet'}"><i style="width:${scan.total ? Math.min(100, (scan.fetched / scan.total) * 100) : 0}%"></i></div></div>`
    : `<div class="btns">
        <button class="btn primary sm" id="quick">${icon('bolt', 14)}Scan rapide</button>
        <button class="btn sm" id="full">${icon('refresh', 14)}Complet</button></div>
        ${scan.error && scan.finishedAt && Date.now() - scan.finishedAt < 3600_000 ? `<div class="err">${esc(scan.error)}</div>` : ''}`;

  const recent = events.slice(-6).reverse();
  const feed = recent.length ? recent.map((e) => {
    const u = users[e.pk] || {};
    const m = EVENT_META[e.type];
    const verb = e.type === 'renamed' ? `${esc(e.from)} → ${esc(e.to)}` : e.unavailable ? 'compte indisponible' : m.verb(self, esc(a.username));
    return `<a class="row${e.t > seen ? ' unseen' : ''}" ${u.username ? `href="${profileUrl(u.username)}" target="_blank" rel="noopener"` : ''}>
      <span class="badge-av">${avatar(u, 28)}<span class="dot ${m.cls}"></span></span>
      <span class="who"><span class="un">${esc(u.username || e.pk)}</span><span class="verb">${verb}</span></span>
      <span class="aside">${ago(e.at || e.t)}</span></a>`;
  }).join('') : `<div class="empty">${a.lastScanAt ? 'Aucun changement pour l’instant.' : 'Lance un premier scan.'}</div>`;

  app.innerHTML = `
    <div class="head">${avatar(a, 36)}
      <div class="who"><b>${esc(a.username)}</b><span>${last ? `Mis à jour ${timeAgo(last)}` : 'Jamais scanné'}</span></div>
      ${list.length > 1 ? `<select id="acc">${list.map((x) => `<option value="${esc(x.id)}" ${x.id === a.id ? 'selected' : ''}>${esc(x.username)}${unseen[x.id] && x.id !== a.id ? ` (${unseen[x.id]})` : ''}</option>`).join('')}</select>` : ''}
      <button class="icon-btn" id="open" title="Tableau de bord">${icon('external', 16)}</button>
    </div>
    <div class="nums">
      <div><b>${fmtNum(a.followerCount)}</b><span>abonnés</span></div>
      <div><b>${fmtNum(a.followingCount)}</b><span>abonnements</span></div>
      <div><b>${state ? fmtNum(friends) : '—'}</b><span>amis</span></div>
      <div><b><span class="up">+${g}</span> <span class="down">−${l}</span></b><span>7 jours</span></div>
    </div>
    ${scanHtml}
    <div class="feed"><h4>Derniers changements</h4><div class="list">${feed}</div></div>`;

  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  on('open', () => openDashboard(`#acc=${a.id}&view=activity`));
  on('quick', () => send({ cmd: 'scan', id: a.id, mode: 'quick' }));
  on('full', () => send({ cmd: 'scan', id: a.id, mode: 'full' }));
  on('cancel', () => send({ cmd: 'cancel' }));
  const sel = document.getElementById('acc');
  if (sel) sel.onchange = () => { selected = sel.value; render(); };
}

let t = null;
chrome.storage.onChanged.addListener(() => { clearTimeout(t); t = setTimeout(render, 120); });
render();
