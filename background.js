// Traker service worker: talks to Instagram through an instagram.com tab (so the
// user's own session cookies are used), scans followers/following, diffs them
// against the previous scan, keeps a full history and sends notifications.

import { K, get, set, getSettings } from './common.js';

const IG = 'https://www.instagram.com';
const ALARM = 'traker-autoscan';
const PAGE_SIZE = 50;
const QUICK_LIMIT = 150; // quick scan: most recent N of each list (Instagram returns newest first)

class IgError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// ---------------------------------------------------------------- lifecycle

chrome.runtime.onInstalled.addListener(() => { ensureAlarm(); updateBadge(); });
chrome.runtime.onStartup.addListener(() => { ensureAlarm(); updateBadge(); });

// If the worker restarted, any "running" scan from before is dead.
let running = false;
get(K.scan).then((s) => {
  if (s?.running && !running) set(K.scan, { ...s, running: false, error: 'Scan interrompu (Chrome a mis l’extension en veille). Relance-le.' });
});

function ensureAlarm() {
  // Every 15 min, each account gets a full or quick scan when it is due.
  chrome.alarms.create(ALARM, { periodInMinutes: 15, delayInMinutes: 1 });
}

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== ALARM) return;
  maybeBackup(24 * 3600_000).catch(() => {});
  if (running) return;
  const s = await getSettings();
  if (!s.autoScan) return; // automatic scans switched off: only manual scans run
  const now = Date.now();
  const slack = 2 * 60_000;
  const jobs = [];
  for (const acc of Object.values(await get(K.accounts, {}))) {
    if (acc.auto === false) continue;
    const lastFull = acc.lastScanAt || 0;
    const lastAny = Math.max(lastFull, acc.lastQuickAt || 0);
    if (s.fullScanHours && now - lastFull >= s.fullScanHours * 3600_000 - slack) jobs.push({ id: acc.id, mode: 'full' });
    else if (s.quickScanMinutes && now - lastAny >= s.quickScanMinutes * 60_000 - slack) jobs.push({ id: acc.id, mode: 'quick' });
  }
  if (jobs.length) runScans(jobs, { auto: true });
});

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== QUEUE_ALARM) return;
  const q = await get(K.queue, null);
  if (q?.status === 'paused') { await set(K.queue, { ...q, status: 'running', pauseUntil: null }); processQueue(); }
});
// Worker restarted in the middle of a queue: resume it.
get(K.queue, null).then((q) => { if (q?.status === 'running') processQueue(); });

chrome.notifications.onClicked.addListener((nid) => {
  const [, accId] = nid.split('|');
  chrome.tabs.create({ url: chrome.runtime.getURL(`dashboard.html#acc=${accId || ''}&view=activity`) });
  chrome.notifications.clear(nid);
});

// ---------------------------------------------------------------- messages

// Who may ask what: extension pages (dashboard, popup) get every command; the content scripts
// running on instagram.com only get the three they need. Anything else is refused.
const EXT_ORIGIN = chrome.runtime.getURL('');
const CONTENT_SCRIPT_CMDS = new Set(['capture', 'relation', 'openDashboard']);
function allowed(msg, sender) {
  if (!msg || typeof msg.cmd !== 'string' || sender.id !== chrome.runtime.id) return false;
  const url = sender.url || '';
  if (url.startsWith(EXT_ORIGIN)) return true;
  return url.startsWith('https://www.instagram.com/') && CONTENT_SCRIPT_CMDS.has(msg.cmd);
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.target === 'offscreen') return false; // handled by offscreen.js
  if (!allowed(msg, sender)) { reply({ ok: false, error: 'Commande refusée.' }); return false; }
  handle(msg, sender).then(reply, (e) => reply({ ok: false, error: e.message, code: e.code }));
  return true; // async
});

async function handle(msg, sender = {}) {
  switch (msg.cmd) {
    case 'addSelf': {
      const acc = await withTab(fetchSelf);
      acc.isSelf = true;
      await saveAccount(acc);
      return { ok: true, account: acc };
    }
    case 'addAccount': {
      const username = String(msg.username || '').trim().replace(/^@/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//, '').replace(/[/?#].*$/, '');
      if (!username) throw new Error('Pseudo vide.');
      const acc = await withTab(() => fetchAccountByUsername(username));
      if (lastMe && acc.id === String(lastMe)) acc.isSelf = true;
      await saveAccount(acc);
      return { ok: true, account: acc };
    }
    case 'removeAccount': {
      const accounts = await get(K.accounts, {});
      delete accounts[msg.id];
      await set(K.accounts, accounts);
      await chrome.storage.local.remove([K.state(msg.id), K.events(msg.id), K.snaps(msg.id)]);
      updateBadge();
      return { ok: true };
    }
    case 'scan': {
      if (running) return { ok: false, error: 'Un scan est déjà en cours.' };
      const accounts = await get(K.accounts, {});
      const ids = msg.id ? [msg.id] : Object.keys(accounts);
      if (!ids.length) throw new Error('Aucun compte suivi.');
      runScans(ids.map((id) => ({ id, mode: msg.mode === 'quick' ? 'quick' : 'full' })), { auto: false });
      return { ok: true };
    }
    case 'cancel':
      cancelRequested = true;
      return { ok: true };
    case 'markSeen': {
      const settings = await getSettings();
      settings.lastSeen = { ...settings.lastSeen, [msg.id]: Date.now() };
      await set(K.settings, settings);
      updateBadge();
      return { ok: true };
    }
    case 'restored':
      await locked(migrate);
      ensureAlarm();
      await updateBadge();
      return { ok: true };
    case 'backupNow':
      return backupNow();
    case 'relation':
      return relationFor(msg.username);
    case 'openDashboard': {
      const id = (v) => (/^\d{1,30}$/.test(String(v || '')) ? String(v) : '');
      const p = new URLSearchParams({ acc: id(msg.accId), view: 'relations' });
      if (id(msg.pk)) p.set('pk', id(msg.pk));
      await chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html#' + p) });
      return { ok: true };
    }
    case 'cachePics':
      cachePics(Array.isArray(msg.pks) ? msg.pks : []).catch(() => {});
      return { ok: true };
    case 'friendship': {
      const pk = String(msg.pk || '');
      if (!/^\d+$/.test(pk) || !['follow', 'unfollow', 'remove'].includes(msg.action)) throw new Error('Requête invalide.');
      const result = await withTab(() => friendshipAction(msg.action, pk));
      await locked(() => applyLocalFriendship(pk, result));
      return { ok: true, ...result };
    }
    case 'capture': {
      // Only accept data relayed by our content script running on instagram.com, of bounded size.
      if (!sender.tab || !/^https:\/\/www\.instagram\.com\//.test(sender.url || '')) return { ok: false };
      if (typeof msg.url !== 'string' || msg.url.length > 2048 || !msg.data || typeof msg.data !== 'object') return { ok: false };
      const settings = await getSettings();
      if (!settings.passiveCapture) return { ok: true, skipped: true };
      await handleCapture(msg.url, msg.data);
      return { ok: true };
    }
    case 'importExport': {
      if (running) throw new Error('Un scan est en cours : attends qu’il se termine.');
      return { ok: true, ...(await locked(() => applyExport(msg))) };
    }
    case 'queueStart': {
      const pks = [...new Set((msg.pks || []).map(String))].filter((x) => /^\d+$/.test(x)).slice(0, 500);
      if (!pks.length) throw new Error('Aucun compte sélectionné.');
      const q = await get(K.queue, null);
      if (q && ['running', 'paused'].includes(q.status)) throw new Error('Une file de désabonnement est déjà en cours.');
      await set(K.queue, { action: 'unfollow', items: pks, done: [], failed: [], status: 'running', startedAt: Date.now() });
      processQueue();
      return { ok: true, count: pks.length };
    }
    case 'queueStop': {
      const q = await get(K.queue, null);
      if (q) await set(K.queue, { ...q, status: 'stopped', pauseUntil: null });
      chrome.alarms.clear(QUEUE_ALARM);
      return { ok: true };
    }
    case 'queueClear':
      await chrome.storage.local.remove(K.queue);
      return { ok: true };
    case 'testNotification':
      chrome.notifications.create(`traker||${Date.now()}`, {
        type: 'basic', iconUrl: 'icons/icon128.png', title: 'Traker', message: 'Les notifications fonctionnent.',
      });
      return { ok: true };
    default:
      throw new Error('Commande inconnue : ' + msg.cmd);
  }
}

async function saveAccount(acc) {
  const accounts = await get(K.accounts, {});
  accounts[acc.id] = { ...(accounts[acc.id] || { addedAt: Date.now(), auto: true }), ...acc };
  await set(K.accounts, accounts);
}

// ---------------------------------------------------------------- Instagram tab bridge

let tabCtx = null; // { tabId, created }

async function acquireTab() {
  const tabs = await chrome.tabs.query({ url: IG + '/*' });
  const pick = tabs.find((t) => t.status === 'complete' && !t.discarded) || tabs.find((t) => !t.discarded);
  if (pick) return { tabId: pick.id, created: false };
  const settings = await getSettings();
  if (!settings.allowBackgroundTab) {
    throw new IgError('notab', 'Ouvre instagram.com dans un onglet Chrome (ou autorise l’onglet en arrière-plan dans les réglages).');
  }
  const tab = await chrome.tabs.create({ url: IG + '/', active: false });
  await waitTabComplete(tab.id);
  return { tabId: tab.id, created: true };
}

function waitTabComplete(tabId, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new IgError('notab', 'Instagram met trop de temps à charger.')); }, timeout);
    const listener = (id, info) => { if (id === tabId && info.status === 'complete') { cleanup(); resolve(); } };
    const cleanup = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(listener); };
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId).then((t) => { if (t.status === 'complete') { cleanup(); resolve(); } }).catch(() => {});
  });
}

const createdTabs = new Set(); // tabs we opened ourselves, closed when done

async function useTab() {
  tabCtx = await acquireTab();
  if (tabCtx.created) createdTabs.add(tabCtx.tabId);
}

async function withTab(fn) {
  const outer = !tabCtx;
  if (outer) await useTab();
  try {
    return await fn();
  } finally {
    if (outer) {
      for (const id of createdTabs) chrome.tabs.remove(id).catch(() => {});
      createdTabs.clear();
      tabCtx = null;
    }
  }
}

// Runs inside the instagram.com page: same-origin fetch with the user's cookies.
// mode 'json'    → Instagram web API call, returns parsed JSON.
// mode 'profile' → profile page HTML, parsed in the page (id + og: meta tags).
// Read-only (GET). Actions go through pageAction(), which uses Instagram's own client.
async function pageFetch(path, mode) {
  if (typeof path !== 'string' || !path.startsWith('/')) return { ok: false, status: 0, error: 'chemin invalide' };
  const cookie = (name) => (document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)')) || [])[1] || null;
  const me = cookie('ds_user_id');
  try {
    const api = {
      'accept': 'application/json',
      'x-ig-app-id': '936619743392459',
      'x-asbd-id': '129477',
      'x-csrftoken': cookie('csrftoken') || '',
      'x-requested-with': 'XMLHttpRequest',
    };
    const r = await fetch(path, { credentials: 'include', headers: mode === 'profile' ? { accept: 'text/html' } : api });
    const text = await r.text();
    let data = null;
    if (mode === 'profile') {
      if (r.ok) {
        const doc = new DOMParser().parseFromString(text, 'text/html');
        const meta = (p) => doc.querySelector(`meta[property="${p}"]`)?.getAttribute('content') || '';
        const id = (text.match(/"profile_id":"(\d+)"/) || [])[1] || null;
        data = { found: !!id, id, title: meta('og:title'), desc: meta('og:description'), image: meta('og:image') };
      }
    } else {
      try { data = JSON.parse(text); } catch { /* HTML login page etc. */ }
    }
    return { ok: r.ok, status: r.status, data, me, redirected: r.redirected, url: r.url };
  } catch (e) {
    return { ok: false, status: 0, error: String(e), me };
  }
}

async function pageCall(path, mode = 'json') {
  if (!tabCtx) throw new Error('internal: no tab');
  const [inj] = await chrome.scripting.executeScript({ target: { tabId: tabCtx.tabId }, func: pageFetch, args: [path, mode] });
  if (!inj || inj.result == null) throw new Error('le script n’a pas pu s’exécuter dans l’onglet Instagram');
  if (inj.result.me) lastMe = inj.result.me;
  return inj.result;
}

let lastMe = null; // ds_user_id cookie seen in the Instagram tab (logged-in user id), when readable

async function api(path, mode = 'json') {
  for (let attempt = 0; attempt < 5; attempt++) {
    checkCancel();
    let res;
    try {
      res = await pageCall(path, mode);
    } catch (e) {
      // Tab closed / navigated away: grab another one and retry.
      if (attempt >= 3) throw new IgError('notab', 'Onglet Instagram inaccessible : ' + e.message);
      await useTab();
      await sleep(2000);
      continue;
    }
    const d = res?.data;
    if (res?.ok && d && d.status !== 'fail') return d;

    const msg = d?.message || res?.error || `HTTP ${res?.status}`;
    console.warn('[Traker]', path, res?.status, msg);
    const htmlInsteadOfJson = res?.ok && !d; // Instagram served the login page
    if (d?.require_login || /login_required/i.test(msg) || /accounts\/login/.test(res?.url || '') ||
        ((res.status === 401 || res.status === 403 || htmlInsteadOfJson) && !res.me)) {
      throw new IgError('login', 'Tu n’es pas connecté à Instagram dans Chrome. Connecte-toi sur instagram.com, recharge la page, puis réessaie.');
    }
    if (d?.message === 'checkpoint_required' || d?.checkpoint_url) {
      throw new IgError('checkpoint', 'Instagram demande une vérification de sécurité. Ouvre instagram.com pour la valider.');
    }
    if (res.status === 404) throw new IgError('notfound', 'Compte introuvable.');
    if (/not authorized|private/i.test(msg)) throw new IgError('private', 'Compte privé : tu dois le suivre pour voir ses listes.');
    if (res.status === 429 || /wait a few minutes|rate limit|spam/i.test(msg)) {
      // Outside a scan (adding an account), don't make the user wait minutes in silence.
      if (!running) throw new IgError('rate', 'Instagram limite temporairement les requêtes. Réessaie dans quelques minutes.');
      await slowDown();
      const wait = 90_000 * (attempt + 1);
      await progress({ phase: `Limite Instagram atteinte — pause de ${Math.round(wait / 60000 * 10) / 10} min…` });
      await sleep(wait);
      continue;
    }
    // Only transient failures are retried; any other refusal is reported right away.
    if ((res.status === 0 || res.status >= 500 || htmlInsteadOfJson) && attempt < 3) {
      await sleep(3000 * (attempt + 1));
      continue;
    }
    throw new IgError('http', `Instagram a refusé la requête (${res.status || 'réseau'}) : ${msg}`);
  }
  throw new IgError('rate', 'Instagram limite les requêtes. Réessaie plus tard.');
}

function slimUser(u) {
  return {
    pk: String(u.pk ?? u.pk_id ?? u.id),
    username: u.username,
    full_name: u.full_name || '',
    pic: u.profile_pic_url || '',
    verified: !!u.is_verified,
    private: !!u.is_private,
  };
}

// Logged-in account: username from the endpoint behind instagram.com's "Edit profile" page.
async function fetchSelf() {
  const d = await api('/api/v1/accounts/edit/web_form_data/');
  const username = d?.form_data?.username;
  if (!username) {
    throw new IgError('login', 'Impossible de lire ton pseudo depuis Instagram. Ajoute-le à la main avec le champ « @pseudo » du tableau de bord.');
  }
  const acc = await fetchAccountByUsername(username);
  acc.isSelf = true;
  return acc;
}

// Fresh profile info before a scan. Falls back gracefully if the username changed.
async function refreshAccount(known) {
  try {
    const info = await fetchAccountByUsername(known.username);
    if (info.id === known.id) return info;
  } catch (e) {
    if (e.code !== 'notfound') throw e;
  }
  if (known.isSelf) {
    const me = await fetchSelf().catch(() => null);
    if (me?.id === known.id) return me;
  }
  return { id: known.id }; // keep stored info; lists are fetched by id anyway
}

// Profile info from the public profile page (web_profile_info was removed from the web API).
// Counters come from og:description, e.g. "1,234 followers, 56 suivis, 7 publications"
// — exact below 10k, rounded above ("12.3K", "686M"); the scan then uses the real list sizes.
async function fetchAccountByUsername(username) {
  const p = await api(`/${encodeURIComponent(username)}/`, 'profile');
  if (!p?.found) throw new IgError('notfound', `Compte @${username} introuvable.`);
  const [followers, following, media] = p.desc.split(/,\s+/).slice(0, 3).map(parseCount);
  const t = p.title.match(/^(.*?)\s*\(@([^)]+)\)/);
  return {
    id: String(p.id),
    username: t?.[2] || username,
    full_name: t?.[1] || '',
    pic: p.image || '',
    followerCount: followers?.value,
    followingCount: following?.value,
    mediaCount: media?.value,
    countsApprox: !!(followers?.approx || following?.approx),
  };
}

function parseCount(part) {
  const m = String(part || '').match(/^\s*(\d[\d.,\u00a0\u202f ]*\d|\d)\s*(k|m|md|b|mio|mrd)?(?=\s|$)/i);
  if (!m) return null;
  const suffix = (m[2] || '').toLowerCase();
  const num = m[1].replace(/[\s\u00a0\u202f]/g, '');
  if (!suffix) return { value: Number(num.replace(/[.,]/g, '')), approx: false };
  const mult = { k: 1e3, m: 1e6, mio: 1e6, md: 1e9, b: 1e9, mrd: 1e9 }[suffix];
  return { value: Math.round(parseFloat(num.replace(',', '.')) * mult), approx: true };
}

async function fetchList(acc, kind, onCount, limit = Infinity) {
  const out = [];
  const seen = new Set();
  let maxId = null;
  let pages = 0;
  do {
    const q = new URLSearchParams({ count: String(PAGE_SIZE) });
    if (kind === 'followers') q.set('search_surface', 'follow_list_page');
    if (maxId) q.set('max_id', String(maxId));
    const d = await api(`/api/v1/friendships/${acc.id}/${kind}/?${q}`);
    for (const raw of d.users || []) {
      const u = slimUser(raw);
      if (seen.has(u.pk)) continue;
      seen.add(u.pk);
      out.push(u);
    }
    maxId = d.next_max_id || null;
    pages++;
    await onCount(out.length);
    if (maxId) {
      await sleep(jitter(600, 1200) * paceFactor);
      if (pages % 40 === 0) await sleep(jitter(8000, 14000) * paceFactor); // breathe to stay under rate limits
    }
  } while (maxId && out.length < limit);
  return out;
}

// ---------------------------------------------------------------- scanning

let cancelRequested = false;

function checkCancel() {
  if (cancelRequested) throw new IgError('cancel', 'Scan annulé.');
}

async function progress(patch) {
  const cur = await get(K.scan, {});
  await set(K.scan, { ...cur, ...patch, updatedAt: Date.now() });
}

// jobs: [{ id, mode: 'quick' | 'full' }]
async function runScans(jobs, { auto }) {
  if (running) return;
  running = true;
  cancelRequested = false;
  await set(K.scan, { running: true, auto, startedAt: Date.now(), phase: 'Préparation…', error: null });
  const results = [];
  try {
    await withTab(async () => {
      for (const job of jobs) {
        checkCancel();
        try {
          results.push(await scanAccount(job.id, job.mode));
        } catch (e) {
          if (['cancel', 'login', 'checkpoint', 'notab'].includes(e.code)) throw e;
          results.push({ id: job.id, error: e.message });
        }
      }
    });
    const errs = results.filter((r) => r.error);
    await set(K.scan, {
      running: false, auto, finishedAt: Date.now(), results,
      error: errs.length ? errs.map((r) => r.error).join(' · ') : null,
    });
  } catch (e) {
    await set(K.scan, { running: false, auto, finishedAt: Date.now(), results, error: e.code === 'cancel' ? null : e.message, code: e.code });
  } finally {
    running = false;
    cancelRequested = false;
    updateBadge();
    afterScans(results).catch((e) => console.warn('[Traker] after scans', e));
  }
}

// Housekeeping once scans are done: keep pictures of people who changed, and back up.
async function afterScans(results) {
  const pks = [];
  const [accounts, watch] = await Promise.all([get(K.accounts, {}), get(K.watch, {})]);
  for (const r of results) {
    if (r.error) continue;
    pks.push(r.id);
    const ev = await get(K.events(r.id), []);
    for (let i = ev.length - 1; i >= 0 && pks.length < 200 && Date.now() - ev[i].t < 3 * 864e5; i--) pks.push(ev[i].pk);
  }
  pks.push(...Object.keys(watch), ...Object.keys(accounts));
  await cachePics(pks.filter((pk) => /^\d+$/.test(pk)));
  if (results.some((r) => !r.error && r.mode === 'full')) await maybeBackup(3600_000);
}

async function scanAccount(id, mode = 'full') {
  const accounts = await get(K.accounts, {});
  const known = accounts[id];
  if (!known) throw new Error('Compte inconnu.');
  const hasState = !!(await get(K.state(id), null));
  if (mode === 'quick' && !hasState) mode = 'full'; // a quick scan needs a reference
  const quick = mode === 'quick';

  await progress({ accountId: id, username: known.username, mode, phase: 'Profil', kind: null, fetched: 0, total: 0 });
  const info = await refreshAccount(known);
  const acc = { ...known, ...info };
  const limit = quick ? QUICK_LIMIT : Infinity;
  const total = (n) => (quick ? Math.min(QUICK_LIMIT, n || QUICK_LIMIT) : n || 0);

  await progress({ username: acc.username, kind: 'followers', phase: 'Abonnés', fetched: 0, total: total(acc.followerCount) });
  const followers = await fetchList(acc, 'followers', (n) => progress({ fetched: n }), limit);

  await progress({ kind: 'following', phase: 'Abonnements', fetched: 0, total: total(acc.followingCount) });
  const following = await fetchList(acc, 'following', (n) => progress({ fetched: n }), limit);

  if (acc.isSelf && (await getSettings()).readInbox) {
    // Instagram's notifications carry the exact time of each new follow.
    const inbox = await api('/api/v1/news/inbox/').catch(() => null);
    if (inbox) await captureInbox(inbox).catch((e) => console.warn('[Traker] inbox', e));
  }

  await progress({ phase: 'Analyse', kind: null });
  const { summary, newEvents } = await locked(() => commitScan(acc, followers, following, mode));
  if (!quick && newEvents.length) {
    await progress({ phase: 'Vérification des départs' });
    await checkUnavailable(acc, newEvents).catch((e) => console.warn('[Traker] unavailable check', e));
  }

  // Rounded counters ("12.3K") never overwrite exact values; a full scan gives the real list sizes.
  const fresh = { ...info };
  if (acc.countsApprox) { delete fresh.followerCount; delete fresh.followingCount; }
  const exact = !quick && acc.countsApprox ? { followerCount: followers.length, followingCount: following.length } : {};
  const all = await get(K.accounts, {});
  all[id] = { ...all[id], ...fresh, ...exact, [quick ? 'lastQuickAt' : 'lastScanAt']: Date.now(), lastSummary: summary };
  await set(K.accounts, all);

  notifyChanges(all[id], newEvents).catch((e) => console.warn('[Traker] notification', e));
  return { id, username: acc.username, mode, ...summary };
}

// A list is "complete" if we got (nearly) as many users as the profile counter says.
// Deactivated / restricted accounts make the counter slightly larger than the list.
function isComplete(got, expected) {
  if (!expected) return true;
  return got >= expected * 0.97 || expected - got <= 10;
}

// mode: 'full' (whole lists), 'quick' (top of the lists), 'passive' (data captured while browsing).
async function commitScan(acc, followers, following, mode = 'full') {
  const quick = mode !== 'full';
  const now = Date.now();
  const [state, events, snaps, users, followTimes] = await Promise.all([
    get(K.state(acc.id), null),
    get(K.events(acc.id), []),
    get(K.snaps(acc.id), []),
    get(K.users, {}),
    acc.isSelf ? get(K.followTimes, {}) : {},
  ]);

  const newEvents = [];
  // Profile cache + username changes
  const done = new Set();
  for (const u of [...followers, ...following]) {
    if (done.has(u.pk)) continue;
    done.add(u.pk);
    const prev = users[u.pk];
    if (!u.username) continue;
    if (prev && state && prev.username && prev.username !== u.username) {
      newEvents.push({ t: now, type: 'renamed', pk: u.pk, from: prev.username, to: u.username });
    }
    users[u.pk] = { username: u.username, full_name: u.full_name, pic: u.pic, verified: u.verified, private: u.private };
  }

  // Quick scans only see the top of each list: they add newcomers but never conclude a departure.
  const fComplete = !quick && isComplete(followers.length, acc.followerCount);
  const gComplete = !quick && isComplete(following.length, acc.followingCount);

  const next = {
    followers: followers.map((u) => u.pk),
    following: following.map((u) => u.pk),
    since: { followers: {}, following: {} },
    gone: state?.gone || { followers: {}, following: {} },
    baselineAt: state?.baselineAt || now,
    scannedAt: quick ? state.scannedAt : now,
    quickAt: mode === 'quick' ? now : state?.quickAt,
    passiveAt: mode === 'passive' ? now : state?.passiveAt,
    complete: quick ? (state.complete || { followers: true, following: true }) : { followers: fComplete, following: gComplete },
  };

  const summary = { gained: 0, lost: 0, added: 0, removed: 0, baseline: !state, quick, partial: !quick && (!fComplete || !gComplete) };

  const diff = (kind, list, complete, gainType, lossType, gainKey, lossKey) => {
    const prevList = state?.[kind] || [];
    const prevSince = state?.since?.[kind] || {};
    const prevSet = new Set(prevList);
    const curSet = new Set(list);
    for (const pk of list) {
      if (!state) { next.since[kind][pk] = null; continue; } // baseline: date unknown
      if (prevSet.has(pk)) { next.since[kind][pk] = prevSince[pk] ?? null; continue; }
      // Exact time from Instagram's notifications when we have one newer than our last look.
      const lastLook = Math.max(state.scannedAt || 0, state.quickAt || 0, state.passiveAt || 0, state.baselineAt || 0);
      const at = kind === 'followers' && followTimes[pk] > lastLook - 3600_000 && followTimes[pk] <= now ? followTimes[pk] : null;
      next.since[kind][pk] = at || now;
      delete next.gone[kind][pk];
      newEvents.push(at ? { t: now, at, type: gainType, pk } : { t: now, type: gainType, pk });
      summary[gainKey]++;
    }
    if (!state) return;
    for (const pk of prevList) {
      if (curSet.has(pk)) continue;
      if (!complete) {
        // Not seen this time but we can't be sure they left: keep them, in their previous order.
        next[kind].push(pk);
        next.since[kind][pk] = prevSince[pk] ?? null;
        continue;
      }
      next.gone[kind][pk] = now;
      newEvents.push({ t: now, type: lossType, pk });
      summary[lossKey]++;
    }
  };

  diff('followers', next.followers, fComplete, 'follower_gained', 'follower_lost', 'gained', 'lost');
  diff('following', next.following, gComplete, 'following_added', 'following_removed', 'added', 'removed');

  // Friendships (mutual follow): tag events that create or break one.
  if (state) {
    const prevF = new Set(state.followers), prevG = new Set(state.following);
    const curF = new Set(next.followers), curG = new Set(next.following);
    for (const e of newEvents) {
      if ((e.type === 'follower_lost' && prevG.has(e.pk)) || (e.type === 'following_removed' && prevF.has(e.pk))) e.friend = 'lost';
      if ((e.type === 'follower_gained' && curG.has(e.pk)) || (e.type === 'following_added' && curF.has(e.pk))) e.friend = 'new';
    }
  }
  const followingSet = new Set(next.following);
  summary.friends = next.followers.filter((pk) => followingSet.has(pk)).length;

  if (mode === 'full') {
    snaps.push({
      t: now,
      followers: acc.countsApprox ? followers.length : (acc.followerCount ?? followers.length),
      following: acc.countsApprox ? following.length : (acc.followingCount ?? following.length),
    });
  } else if (mode === 'quick' && !acc.countsApprox && acc.followerCount != null) {
    snaps.push({ t: now, followers: acc.followerCount, following: acc.followingCount, quick: true });
  }

  const allEvents = events.concat(newEvents);
  await chrome.storage.local.set({
    [K.state(acc.id)]: next,
    [K.events(acc.id)]: allEvents.length > 100000 ? allEvents.slice(-100000) : allEvents,
    [K.snaps(acc.id)]: snaps.length > 20000 ? snaps.slice(-20000) : snaps,
    [K.users]: users,
  });
  return { summary, newEvents };
}

// ---------------------------------------------------------------- notifications

async function notifyChanges(acc, newEvents) {
  if (!newEvents.length) return;
  const [settings, watch, users] = await Promise.all([getSettings(), get(K.watch, {}), get(K.users, {})]);
  const n = settings.notify;
  const self = !!acc.isSelf;
  const pre = self ? '' : `@${acc.username} · `;
  const name = (pk) => '@' + (users[pk]?.username || pk);
  const names = (evs) => {
    const list = [...new Set(evs.map((e) => e.pk))].map(name);
    return list.length <= 3 ? list.join(', ') : `${list.slice(0, 2).join(', ')} et ${list.length - 2} autres`;
  };
  const plural = (evs, one, many) => (new Set(evs.map((e) => e.pk)).size > 1 ? many : one);
  const describe = (e) => ({
    follower_gained: self ? 's’est abonné à toi' : `s’est abonné à @${acc.username}`,
    follower_lost: self ? 'ne te suit plus' : `ne suit plus @${acc.username}`,
    following_added: self ? 'tu t’es abonné' : `@${acc.username} s’est abonné`,
    following_removed: self ? 'tu t’es désabonné' : `@${acc.username} s’est désabonné`,
    renamed: `a changé de pseudo : @${e.from} → @${e.to}`,
  }[e.type]);

  const out = [];
  const used = new Set();
  const take = (filter) => newEvents.filter((e) => !used.has(e) && !e.unavailable && filter(e));
  const mark = (evs) => evs.forEach((e) => used.add(e));

  if (n.watched) {
    const evs = take((e) => watch[e.pk]);
    if (evs.length > 3) out.push({ title: `${pre}★ Favoris`, message: `${evs.length} changements : ${names(evs)}` });
    else evs.forEach((e) => out.push({ title: `${pre}★ ${name(e.pk)}`, message: describe(e) }));
    mark(evs);
  }
  if (n.friendLost) {
    const evs = take((e) => e.friend === 'lost');
    if (evs.length) out.push({ title: `${pre}Amitié rompue`, message: `${names(evs)} — l’abonnement n’est plus mutuel` });
    mark(evs);
  }
  if (n.lost) {
    const evs = take((e) => e.type === 'follower_lost');
    if (evs.length) out.push({ title: `${pre}${evs.length > 1 ? `${evs.length} unfollows` : 'Unfollow'}`, message: `${names(evs)} ${plural(evs, self ? 'ne te suit plus' : 'ne suit plus ce compte', self ? 'ne te suivent plus' : 'ne suivent plus ce compte')}` });
    mark(evs);
  }
  if (n.theirUnfollows && !self) {
    const evs = take((e) => e.type === 'following_removed');
    if (evs.length) out.push({ title: `${pre}Désabonnement${evs.length > 1 ? 's' : ''}`, message: `@${acc.username} ne suit plus ${names(evs)}` });
    mark(evs);
  }
  if (n.friendNew) {
    const evs = take((e) => e.friend === 'new');
    if (evs.length) out.push({ title: `${pre}Nouvel${evs.length > 1 ? 'les' : ''} amitié${evs.length > 1 ? 's' : ''}`, message: `${names(evs)} — abonnement mutuel` });
    mark(evs);
  }
  if (n.gained) {
    const evs = take((e) => e.type === 'follower_gained');
    if (evs.length) out.push({ title: `${pre}${evs.length > 1 ? `${evs.length} nouveaux abonnés` : 'Nouvel abonné'}`, message: names(evs) });
    mark(evs);
  }

  const stamp = Date.now();
  out.slice(0, 5).forEach((x, i) => chrome.notifications.create(`traker|${acc.id}|${stamp}|${i}`, {
    type: 'basic', iconUrl: 'icons/icon128.png', title: x.title, message: x.message, priority: 1,
  }));
}

// ---------------------------------------------------------------- follow / unfollow

// Safety limits so Instagram doesn't flag the account ("action blocked").
const ACTION_GAP = 4000;          // ms between two actions
const ACTION_HOURLY_LIMIT = 40;
let lastActionAt = 0;
let actionChain = Promise.resolve();

function friendshipAction(action, pk) {
  // Serialize actions: one at a time, spaced out.
  const run = actionChain.then(() => doFriendshipAction(action, pk));
  actionChain = run.catch(() => {});
  return run;
}

// Runs in the instagram.com page itself (MAIN world): uses Instagram's own client code, which
// adds the anti-forgery tokens (fb_dtsg / jazoest) and headers its API requires for actions.
async function pageAction(action, pk) {
  const fnName = { unfollow: 'unfollowUser', follow: 'followUser', remove: 'removeFollower' }[action];
  const req = (name) => { try { return window.require && window.require(name); } catch { return null; } };
  let siteErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const api = req('PolarisSharedAPI');
    if (api && typeof api[fnName] === 'function') {
      try {
        const r = await api[fnName](pk);
        const d = r && (r.data || r);
        return { ok: true, via: 'site', status: r?.statusCode || 200, data: JSON.parse(JSON.stringify(d || {})) };
      } catch (e) {
        const d = e?.responseObject || e?.data || null;
        return { ok: false, via: 'site', status: e?.statusCode || e?.status || 0, data: d ? JSON.parse(JSON.stringify(d)) : null, error: String(e?.message || e).slice(0, 300) };
      }
    }
    await new Promise((r) => setTimeout(r, 1200)); // client code still loading
  }
  siteErr = 'module Instagram indisponible';
  // Fallback: rebuild the same request as the site.
  try {
    const cookie = (n) => (document.cookie.match(new RegExp('(?:^|;\\s*)' + n + '=([^;]+)')) || [])[1] || '';
    const dtsg = req('DTSGInitialData')?.token || req('DTSG')?.getToken?.() || '';
    const rev = String(req('SiteData')?.server_revision || '');
    const path = action === 'remove' ? `/api/v1/friendships/remove_follower/${pk}/` : `/api/v1/friendships/${action === 'unfollow' ? 'destroy' : 'create'}/${pk}/`;
    const body = new URLSearchParams({ container_module: 'profile', nav_chain: '', user_id: pk });
    if (dtsg) { body.set('fb_dtsg', dtsg); body.set('jazoest', '2' + [...dtsg].reduce((n, c) => n + c.charCodeAt(0), 0)); }
    const headers = {
      'accept': '*/*', 'content-type': 'application/x-www-form-urlencoded', 'x-requested-with': 'XMLHttpRequest',
      'x-csrftoken': cookie('csrftoken'), 'x-ig-app-id': '936619743392459', 'x-asbd-id': '129477',
      'x-ig-www-claim': sessionStorage.getItem('www-claim-v2') || '0',
    };
    if (rev) headers['x-instagram-ajax'] = rev;
    const r = await fetch(path, { method: 'POST', credentials: 'include', headers, body: body.toString() });
    const t = await r.text();
    let d = null;
    try { d = JSON.parse(t.replace(/^for \(;;\);/, '')); } catch { /* HTML */ }
    return { ok: r.ok && d?.status === 'ok', via: 'fetch', status: r.status, data: d, error: d ? d.message : 'réponse inattendue d’Instagram', siteErr };
  } catch (e) {
    return { ok: false, status: 0, error: String(e), siteErr };
  }
}

async function doFriendshipAction(action, pk) {
  const now = Date.now();
  const log = (await get(K.actions, [])).filter((t) => now - t < 3600_000);
  if (log.length >= ACTION_HOURLY_LIMIT) {
    throw new IgError('rate', `Limite de sécurité atteinte (${ACTION_HOURLY_LIMIT} actions par heure) pour éviter un blocage Instagram. Réessaie un peu plus tard.`);
  }
  const wait = lastActionAt + ACTION_GAP - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));

  if (!tabCtx) throw new Error('internal: no tab');
  const [inj] = await chrome.scripting.executeScript({ target: { tabId: tabCtx.tabId }, world: 'MAIN', func: pageAction, args: [action, pk] });
  const res = inj?.result || { ok: false, error: 'script non exécuté' };
  lastActionAt = Date.now();
  await set(K.actions, [...log, lastActionAt]);

  const d = res.data || {};
  if (!res.ok || (d.status && d.status !== 'ok')) {
    const msg = d.message || d.feedback_message || res.error || `HTTP ${res.status}`;
    console.warn('[Traker] friendship', action, pk, res.via, res.status, msg, res.siteErr || '');
    if (res.status === 429 || /wait|few minutes|patiente|action.?block|feedback_required|spam|limit/i.test(msg) || d.feedback_title || d.spam) {
      throw new IgError('rate', 'Instagram a temporairement bloqué cette action. Attends avant de réessayer.');
    }
    if (res.status === 401 || d.require_login || /login/i.test(msg)) throw new IgError('login', 'Tu n’es pas connecté à Instagram dans Chrome.');
    throw new IgError('http', `Instagram a refusé l’action : ${msg}`);
  }
  const fs = d.friendship_status || {};
  if (action === 'unfollow') return { action, following: false, requested: false };
  if (action === 'remove') return { action, following: !!fs.following, requested: false };
  const requested = !!fs.outgoing_request || d.result === 'requested';
  return { action, following: !requested && fs.following !== false, requested };
}

// Reflect the change immediately in the logged-in account's data (no need to wait for a scan).
async function applyLocalFriendship(pk, { action, following, requested }) {
  if (requested) return;
  const accounts = await get(K.accounts, {});
  const self = Object.values(accounts).find((a) => a.isSelf && (!lastMe || a.id === String(lastMe)));
  if (!self) return;
  const [state, events] = await Promise.all([get(K.state(self.id), null), get(K.events(self.id), [])]);
  if (!state) return;
  const now = Date.now();
  const has = state.following.includes(pk);
  const isFollower = state.followers.includes(pk);
  state.since = state.since || { followers: {}, following: {} };
  state.gone = state.gone || { followers: {}, following: {} };
  let e = null;
  if (action === 'unfollow' && has) {
    state.following = state.following.filter((x) => x !== pk);
    delete state.since.following[pk];
    state.gone.following[pk] = now;
    e = { t: now, type: 'following_removed', pk, manual: true };
    if (isFollower) e.friend = 'lost';
    self.followingCount = Math.max(0, (self.followingCount || 1) - 1);
  } else if (action === 'remove' && isFollower) {
    state.followers = state.followers.filter((x) => x !== pk);
    delete state.since.followers[pk];
    state.gone.followers[pk] = now;
    e = { t: now, type: 'follower_lost', pk, manual: true, removed: true };
    if (has) e.friend = 'lost';
    self.followerCount = Math.max(0, (self.followerCount || 1) - 1);
  } else if (action === 'follow' && following && !has) {
    state.following.unshift(pk);
    state.since.following[pk] = now;
    delete state.gone.following[pk];
    e = { t: now, type: 'following_added', pk, manual: true };
    if (isFollower) e.friend = 'new';
    self.followingCount = (self.followingCount || 0) + 1;
  }
  if (!e) return;
  accounts[self.id] = self;
  await chrome.storage.local.set({ [K.state(self.id)]: state, [K.events(self.id)]: events.concat(e), [K.accounts]: accounts });
}

// ---------------------------------------------------------------- data lock

// Scans, captures, imports and follow actions all read-modify-write the same keys: one at a time.
let lockChain = Promise.resolve();
function locked(fn) {
  const run = lockChain.then(fn);
  lockChain = run.catch(() => {});
  return run;
}

// ---------------------------------------------------------------- passive capture

const CAPTURE_MAX_ITEMS = 1000;
async function handleCapture(url, data) {
  let u;
  try { u = new URL(url, IG); } catch { return; }
  if (u.origin !== IG) return;
  for (const k of ['users', 'viewers', 'new_stories', 'old_stories', 'priority_stories']) {
    if (Array.isArray(data[k]) && data[k].length > CAPTURE_MAX_ITEMS) data[k] = data[k].slice(0, CAPTURE_MAX_ITEMS);
  }
  let m;
  if ((m = u.pathname.match(/^\/api\/v1\/friendships\/(\d+)\/(followers|following)\/$/)) && Array.isArray(data.users)) {
    return captureList(m[1], m[2], data.users, !u.searchParams.get('max_id'));
  }
  if (u.pathname.startsWith('/api/v1/news/inbox')) return captureInbox(data);
  if ((m = u.pathname.match(/^\/api\/v1\/media\/(\d+)(?:_\d+)?\/list_reel_media_viewer\/$/))) return captureStoryViewers(m[1], data);
  if ((m = u.pathname.match(/^\/api\/v1\/friendships\/(destroy|create|remove_follower)\/(\d+)\/$/)) && data.status === 'ok') {
    // Follow / unfollow / remove follower done on instagram.com (or by Traker through the page).
    const fs = data.friendship_status || {};
    const action = { destroy: 'unfollow', create: 'follow', remove_follower: 'remove' }[m[1]];
    return locked(() => applyLocalFriendship(m[2], { action, following: action === 'follow' && !fs.outgoing_request, requested: !!fs.outgoing_request }));
  }
}

// A page of followers/following the user just opened on Instagram.
async function captureList(id, kind, rawUsers, top) {
  const list = rawUsers.map(slimUser).filter((x) => /^\d+$/.test(x.pk) && x.username);
  if (!list.length) return;
  const result = await locked(async () => {
    const accounts = await get(K.accounts, {});
    const acc = accounts[id];
    if (!acc) {
      // Someone else's list: just fill gaps in the profile cache (never overwrite tracked data).
      const users = await get(K.users, {});
      let added = 0;
      for (const x of list) if (!users[x.pk]) { users[x.pk] = { username: x.username, full_name: x.full_name, pic: x.pic, verified: x.verified, private: x.private }; added++; }
      if (added) await set(K.users, users);
      return null;
    }
    const [state, users] = await Promise.all([get(K.state(id), null), get(K.users, {})]);
    if (!state) return null;
    const obj = (pk) => ({ pk, ...(users[pk] || {}) });
    const known = new Set(state[kind]);
    const seen = new Map(list.map((x) => [x.pk, x]));
    // First page = newest first: unknown users there are new. Deeper pages only refresh known users.
    const kindList = top
      ? [...list, ...state[kind].filter((pk) => !seen.has(pk)).map(obj)]
      : state[kind].map((pk) => seen.get(pk) || obj(pk));
    if (!top) list.forEach((x) => { if (!known.has(x.pk)) seen.delete(x.pk); });
    const other = (kind === 'followers' ? state.following : state.followers).map(obj);
    const { newEvents } = await commitScan(acc, kind === 'followers' ? kindList : other, kind === 'following' ? kindList : other, 'passive');
    if (newEvents.length) {
      accounts[id] = { ...acc, lastPassiveAt: Date.now() };
      await set(K.accounts, accounts);
    }
    return { acc: accounts[id], newEvents };
  });
  if (result?.newEvents.length) {
    notifyChanges(result.acc, result.newEvents).catch(() => {});
    updateBadge();
  }
}

// Instagram notifications: "X started following you" with the exact timestamp.
async function captureInbox(data) {
  const stories = [...(data.priority_stories || []), ...(data.new_stories || []), ...(data.old_stories || [])];
  const follows = stories
    .filter((st) => st && st.story_type === 101 && st.args?.profile_id && st.args?.timestamp)
    .map((st) => ({ pk: String(st.args.profile_id), at: Math.round(Number(st.args.timestamp) * 1000), info: st.args.inline_follow?.user_info }))
    .filter((f) => /^\d+$/.test(f.pk) && f.at > 1e12 && f.at <= Date.now() + 60_000);
  if (!follows.length) return;
  await locked(async () => {
    const [followTimes, users, accounts] = await Promise.all([get(K.followTimes, {}), get(K.users, {}), get(K.accounts, {})]);
    for (const f of follows) {
      if (!followTimes[f.pk] || followTimes[f.pk] < f.at) followTimes[f.pk] = f.at;
      if (!users[f.pk] && f.info?.username) users[f.pk] = { username: f.info.username, full_name: f.info.full_name || '', pic: f.info.profile_pic_url || '', verified: !!f.info.is_verified, private: !!f.info.is_private };
    }
    const keys = Object.keys(followTimes);
    if (keys.length > 5000) keys.sort((a, b) => followTimes[a] - followTimes[b]).slice(0, keys.length - 5000).forEach((k) => delete followTimes[k]);
    const toSave = { [K.followTimes]: followTimes, [K.users]: users };

    // Backfill exact times on the logged-in account's data.
    const self = Object.values(accounts).find((a) => a.isSelf && (!lastMe || a.id === String(lastMe)));
    if (self) {
      const [state, events] = await Promise.all([get(K.state(self.id), null), get(K.events(self.id), [])]);
      if (state) {
        const F = new Set(state.followers);
        let changed = false;
        for (const f of follows) {
          if (!F.has(f.pk)) continue;
          const since = state.since?.followers?.[f.pk];
          if (since == null || f.at < since) { state.since.followers[f.pk] = f.at; changed = true; }
          for (let i = events.length - 1; i >= 0; i--) {
            const e = events[i];
            if (e.pk !== f.pk || e.type !== 'follower_gained') continue;
            if (!e.at && e.t >= f.at && e.t - f.at < 14 * 864e5) { e.at = f.at; changed = true; }
            break;
          }
        }
        if (changed) Object.assign(toSave, { [K.state(self.id)]: state, [K.events(self.id)]: events });
      }
    }
    await chrome.storage.local.set(toSave);
  });
}

// Viewers of one of your stories, captured when you open the viewers list on instagram.com.
const STORIES_MAX = 400;
async function captureStoryViewers(mediaId, data) {
  const raw = data.users || data.viewers || data.reel_viewers || [];
  const list = raw.map((x) => x?.user || x).filter((x) => x && x.username && (x.pk ?? x.pk_id ?? x.id) != null).map(slimUser)
    .filter((x) => /^\d+$/.test(x.pk));
  if (!list.length) return;
  await locked(async () => {
    const [stories, users] = await Promise.all([get(K.stories, {}), get(K.users, {})]);
    const st = stories[mediaId] || { t: Date.now(), viewers: [] };
    const seen = new Set(st.viewers);
    for (const x of list) {
      if (!seen.has(x.pk)) { st.viewers.push(x.pk); seen.add(x.pk); }
      if (!users[x.pk]) users[x.pk] = { username: x.username, full_name: x.full_name, pic: x.pic, verified: x.verified, private: x.private };
    }
    const total = Number(data.user_count ?? data.total_viewer_count ?? data.viewer_count);
    if (total > 0) st.total = total;
    st.updatedAt = Date.now();
    stories[mediaId] = st;
    const ids = Object.keys(stories);
    if (ids.length > STORIES_MAX) ids.sort((a, b) => stories[a].t - stories[b].t).slice(0, ids.length - STORIES_MAX).forEach((k) => delete stories[k]);
    await chrome.storage.local.set({ [K.stories]: stories, [K.users]: users });
  });
}

// ---------------------------------------------------------------- unavailable accounts

// A user missing from a list may have deleted/deactivated their account (or blocked you) rather
// than unfollowed. Their profile page then no longer exists: flag those departures.
const UNAVAILABLE_CHECKS = 12;
async function checkUnavailable(acc, newEvents) {
  const losses = newEvents.filter((e) => e.type === 'follower_lost' || e.type === 'following_removed');
  if (!losses.length) return;
  const users = await get(K.users, {});
  const checked = new Map();
  for (const e of losses) {
    if (checked.size >= UNAVAILABLE_CHECKS) break;
    if (checked.has(e.pk)) continue;
    const name = users[e.pk]?.username;
    if (!name) continue;
    let gone = false;
    try {
      await fetchAccountByUsername(name); // profile still exists: a real unfollow
    } catch (err) {
      if (err.code === 'notfound') gone = true;
      else if (['cancel', 'login', 'notab'].includes(err.code)) throw err;
    }
    checked.set(e.pk, gone);
    await sleep(jitter(800, 1600));
  }
  const flagged = [...checked].filter(([, g]) => g).map(([pk]) => pk);
  if (!flagged.length) return;
  const set_ = new Set(flagged);
  losses.forEach((e) => { if (set_.has(e.pk)) e.unavailable = true; });
  await locked(async () => {
    const events = await get(K.events(acc.id), []);
    const ts = new Set(losses.map((e) => e.t));
    for (let i = events.length - 1; i >= 0 && ts.has(events[i].t); i--) {
      if (set_.has(events[i].pk) && (events[i].type === 'follower_lost' || events[i].type === 'following_removed')) events[i].unavailable = true;
    }
    await set(K.events(acc.id), events);
  });
}

// ---------------------------------------------------------------- import of Instagram's data export

// msg: { followers: [{ username, ts }], following: [...], unfollowed: [...] } — ts in ms.
async function applyExport(msg) {
  const accounts = await get(K.accounts, {});
  const self = Object.values(accounts).find((a) => a.isSelf);
  if (!self) throw new Error('Ajoute d’abord ton propre compte (Suivre mon compte), puis importe l’export.');
  const [state, events, users] = await Promise.all([get(K.state(self.id), null), get(K.events(self.id), []), get(K.users, {})]);
  if (!state) throw new Error('Lance d’abord un scan complet de ton compte, puis importe l’export.');
  const clean = (arr) => (Array.isArray(arr) ? arr : [])
    .map((x) => ({ username: String(x?.username || '').trim().toLowerCase(), ts: Number(x?.ts) }))
    .filter((x) => /^[a-z0-9._]{1,30}$/.test(x.username) && x.ts > 1e12 && x.ts <= Date.now() + 864e5);
  const byName = new Map();
  for (const [pk, u] of Object.entries(users)) if (u?.username) byName.set(u.username.toLowerCase(), pk);
  const res = { followersDated: 0, followingDated: 0, unfollowedAdded: 0, unmatched: 0 };

  const dateList = (rows, kind, counter) => {
    const inList = new Set(state[kind]);
    for (const r of clean(rows)) {
      const pk = byName.get(r.username);
      if (!pk || !inList.has(pk)) { res.unmatched++; continue; }
      // Only fill users present before tracking started (date unknown); never override a known date.
      if (state.since[kind][pk] == null) { state.since[kind][pk] = r.ts; res[counter]++; }
    }
  };
  state.since = state.since || { followers: {}, following: {} };
  dateList(msg.followers, 'followers', 'followersDated');
  dateList(msg.following, 'following', 'followingDated');

  // Past unfollows made by the user: become history entries ("J'ai unfollow").
  const existing = new Set(events.filter((e) => e.type === 'following_removed').map((e) => `${e.pk}|${Math.round(e.t / 864e5)}`));
  for (const r of clean(msg.unfollowed)) {
    let pk = byName.get(r.username);
    if (!pk) { pk = `u:${r.username}`; if (!users[pk]) users[pk] = { username: r.username, full_name: '', pic: '' }; }
    const key = `${pk}|${Math.round(r.ts / 864e5)}`;
    if (existing.has(key)) continue;
    existing.add(key);
    events.push({ t: r.ts, type: 'following_removed', pk, imported: true });
    res.unfollowedAdded++;
  }
  events.sort((a, b) => a.t - b.t);
  state.importedAt = Date.now();
  await chrome.storage.local.set({ [K.state(self.id)]: state, [K.events(self.id)]: events, [K.users]: users });
  return res;
}

// ---------------------------------------------------------------- bulk unfollow queue

const QUEUE_ALARM = 'traker-queue';
let queueBusy = false;

async function processQueue() {
  if (queueBusy) return;
  queueBusy = true;
  try {
    for (;;) {
      const q = await get(K.queue, null);
      if (!q || q.status !== 'running') return;
      if (!q.items.length) {
        await set(K.queue, { ...q, status: 'done', finishedAt: Date.now() });
        const n = q.done.length;
        chrome.notifications.create(`traker||${Date.now()}`, { type: 'basic', iconUrl: 'icons/icon128.png', title: 'Désabonnements terminés', message: `${n} compte${n > 1 ? 's' : ''} retiré${n > 1 ? 's' : ''}${q.failed.length ? ` · ${q.failed.length} en échec` : ''}.` });
        return;
      }
      if (running) { await sleepQueue(5000); continue; } // let the scan finish first

      // Respect the hourly safety limit: pause until the oldest action leaves the window.
      const now = Date.now();
      const log = (await get(K.actions, [])).filter((t) => now - t < 3600_000).sort((a, b) => a - b);
      if (log.length >= ACTION_HOURLY_LIMIT) {
        const until = log[0] + 3600_000 + 30_000;
        await set(K.queue, { ...q, status: 'paused', pauseUntil: until, reason: 'limit' });
        chrome.alarms.create(QUEUE_ALARM, { when: until });
        return;
      }

      const pk = q.items[0];
      try {
        const result = await withTab(() => friendshipAction(q.action, pk));
        await locked(() => applyLocalFriendship(pk, result));
        const cur = await get(K.queue, null);
        await set(K.queue, { ...cur, items: cur.items.filter((x) => x !== pk), done: [...cur.done, pk] });
      } catch (e) {
        const cur = await get(K.queue, null);
        if (e.code === 'rate') {
          const until = Date.now() + 30 * 60_000;
          await set(K.queue, { ...cur, status: 'paused', pauseUntil: until, reason: 'blocked' });
          chrome.alarms.create(QUEUE_ALARM, { when: until });
          return;
        }
        if (e.code === 'login' || e.code === 'notab') {
          await set(K.queue, { ...cur, status: 'stopped', error: e.message });
          return;
        }
        await set(K.queue, { ...cur, items: cur.items.filter((x) => x !== pk), failed: [...cur.failed, { pk, error: e.message }] });
      }
      // Human-like spacing between bulk actions.
      await sleepQueue(jitter(9000, 16000));
    }
  } catch (e) {
    console.warn('[Traker] queue', e);
  } finally {
    queueBusy = false;
  }
}

// Like sleep(), but not tied to scan cancellation.
async function sleepQueue(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, Math.min(10000, end - Date.now())));
    await chrome.runtime.getPlatformInfo();
    const q = await get(K.queue, null);
    if (!q || q.status !== 'running') return;
  }
}

// ---------------------------------------------------------------- adaptive scan pace

// Faster by default; slows down automatically for a few hours after Instagram rate-limits us.
let paceFactor = 1;
get(K.pace, null).then((p) => { if (p && p.until > Date.now()) paceFactor = p.factor; });
async function slowDown() {
  paceFactor = Math.min(4, paceFactor * 2);
  await set(K.pace, { factor: paceFactor, until: Date.now() + 6 * 3600_000 });
}

// ---------------------------------------------------------------- data schema & migrations

// Bump SCHEMA and add a step in migrate() whenever stored data changes shape: updates then
// upgrade existing data in place instead of losing it.
const SCHEMA = 3;

async function migrate() {
  const meta = await get(K.meta, {});
  let v = meta.schema || 1;
  if (v < 3) {
    const accounts = await get(K.accounts, {});
    for (const id of Object.keys(accounts)) {
      const st = await get(K.state(id), null);
      if (!st) continue;
      st.since = st.since || { followers: {}, following: {} };
      st.gone = st.gone || { followers: {}, following: {} };
      st.complete = st.complete || { followers: true, following: true };
      await set(K.state(id), st);
    }
    v = 3;
  }
  await set(K.meta, { ...(await get(K.meta, {})), schema: v });
}

chrome.runtime.onInstalled.addListener(async (d) => {
  await locked(migrate);
  if (d.reason === 'update' && d.previousVersion !== chrome.runtime.getManifest().version) {
    await set(K.meta, { ...(await get(K.meta, {})), updatedFrom: d.previousVersion, whatsNew: chrome.runtime.getManifest().version });
  }
});
locked(migrate).catch((e) => console.warn('[Traker] migrate', e));

// ---------------------------------------------------------------- offscreen helper

async function ensureOffscreen() {
  try {
    const ctx = await chrome.runtime.getContexts?.({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (ctx?.length) return;
  } catch { /* older Chrome */ }
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html', reasons: ['BLOBS'],
      justification: 'Créer les fichiers de sauvegarde et réduire les photos de profil.',
    });
  } catch (e) {
    if (!/single offscreen|already exists/i.test(String(e?.message || e))) throw e;
  }
}

async function offscreen(msg) {
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
}

// ---------------------------------------------------------------- automatic backup

// Uninstalling an extension wipes its storage: Traker keeps a copy in Downloads/Traker that
// can be restored after a reinstall (welcome screen → Restaurer).
const BACKUP_FILE = 'Traker/traker-sauvegarde.json';
const VOLATILE = [K.scan, K.queue, K.pace, K.actions];
let backupBusy = false;

async function backupNow() {
  if (backupBusy) return { ok: false, error: 'Sauvegarde déjà en cours.' };
  backupBusy = true;
  try {
    const all = await chrome.storage.local.get(null);
    if (!all[K.accounts] || !Object.keys(all[K.accounts]).length) return { ok: false, error: 'Rien à sauvegarder.' };
    for (const k of VOLATILE) delete all[k];
    delete all[K.meta];
    const text = JSON.stringify({ traker: { version: chrome.runtime.getManifest().version, schema: SCHEMA, at: Date.now() }, ...all });
    const r = await offscreen({ cmd: 'blobUrl', text });
    if (!r?.url) throw new Error('fichier non créé');
    let uiOff = false;
    try { await chrome.downloads.setUiOptions({ enabled: false }); uiOff = true; } catch { /* Chrome < 115 */ }
    let id;
    try {
      id = await chrome.downloads.download({ url: r.url, filename: BACKUP_FILE, conflictAction: 'overwrite', saveAs: false });
      await waitDownload(id);
    } finally {
      if (uiOff) chrome.downloads.setUiOptions({ enabled: true }).catch(() => {});
    }
    chrome.downloads.erase({ id }).catch(() => {}); // keep the file, drop the history entry
    await set(K.meta, { ...(await get(K.meta, {})), lastBackupAt: Date.now(), lastBackupSize: text.length, lastBackupError: null });
    return { ok: true, size: text.length };
  } catch (e) {
    await set(K.meta, { ...(await get(K.meta, {})), lastBackupError: String(e?.message || e) });
    return { ok: false, error: 'Sauvegarde impossible : ' + (e?.message || e) };
  } finally {
    backupBusy = false;
  }
}

function waitDownload(id, timeout = 60_000) {
  return new Promise((resolve, reject) => {
    const done = (fn, v) => { clearTimeout(t); chrome.downloads.onChanged.removeListener(on); fn(v); };
    const on = (d) => {
      if (d.id !== id || !d.state) return;
      if (d.state.current === 'complete') done(resolve);
      else if (d.state.current === 'interrupted') done(reject, new Error(d.error?.current || 'téléchargement interrompu'));
    };
    const t = setTimeout(() => done(resolve), timeout);
    chrome.downloads.onChanged.addListener(on);
  });
}

async function maybeBackup(minAgeMs) {
  const s = await getSettings();
  if (!s.autoBackup) return;
  const meta = await get(K.meta, {});
  if (Date.now() - (meta.lastBackupAt || 0) < minAgeMs) return;
  await backupNow();
}

// ---------------------------------------------------------------- profile pictures cache

// Instagram picture links expire after a few days: keep a tiny copy of the ones that matter
// (people who came or left, favourites, tracked accounts).
const PICS_MAX = 4000;
let picsBusy = false;

async function cachePics(pks) {
  const s = await getSettings();
  if (!s.cachePics || picsBusy) return;
  picsBusy = true;
  try {
    const [users, accounts] = await Promise.all([get(K.users, {}), get(K.accounts, {})]);
    const pics = await get(K.pics, {});
    const cdn = /^https:\/\/([a-z0-9-]+\.)*(cdninstagram\.com|fbcdn\.net)\//i;
    const urlOf = (pk) => [users[pk]?.pic, accounts[pk]?.pic].find((u) => cdn.test(String(u || '')));
    const todo = [...new Set(pks.map(String))].filter((pk) => urlOf(pk) && !pics[pk]).slice(0, 80);
    if (!todo.length) return;
    for (let i = 0; i < todo.length; i += 4) {
      await Promise.all(todo.slice(i, i + 4).map(async (pk) => {
        const r = await offscreen({ cmd: 'avatar', url: urlOf(pk), size: 64 }).catch(() => null);
        if (r?.ok && typeof r.data === 'string' && r.data.length < 20_000) pics[pk] = r.data;
      }));
    }
    const keys = Object.keys(pics);
    if (keys.length > PICS_MAX) keys.slice(0, keys.length - PICS_MAX).forEach((k) => delete pics[k]);
    await set(K.pics, pics);
  } finally {
    picsBusy = false;
  }
}

// ---------------------------------------------------------------- instagram.com overlay

// Relation between the logged-in account and the profile being viewed on instagram.com.
async function relationFor(username) {
  const s = await getSettings();
  if (!s.showOverlay) return { ok: true, disabled: true };
  const name = String(username || '').toLowerCase();
  const [accounts, users, watch] = await Promise.all([get(K.accounts, {}), get(K.users, {}), get(K.watch, {})]);
  const self = Object.values(accounts).find((a) => a.isSelf);
  if (!self) return { ok: true, noSelf: true };
  if (self.username?.toLowerCase() === name) return { ok: true, isSelf: true };
  let pk = null;
  for (const [id, u] of Object.entries(users)) if (u?.username?.toLowerCase() === name) { pk = id; break; }
  const state = await get(K.state(self.id), null);
  if (!state) return { ok: true, noData: true };
  if (!pk) return { ok: true, known: false, followsYou: false, youFollow: false };
  const events = (await get(K.events(self.id), [])).filter((e) => e.pk === pk);
  const lost = [...events].reverse().find((e) => e.type === 'follower_lost');
  let fast = false, lastGain = null;
  for (const e of events) {
    if (e.type === 'follower_gained') lastGain = e.t;
    if (e.type === 'follower_lost' && lastGain && e.t - lastGain <= 7 * 864e5) fast = true;
  }
  return {
    ok: true, known: true, pk, accId: self.id,
    followsYou: state.followers.includes(pk), youFollow: state.following.includes(pk),
    since: state.since?.followers?.[pk] ?? null, followingSince: state.since?.following?.[pk] ?? null,
    lostAt: lost?.t || null, unavailable: !!lost?.unavailable, watched: !!watch[pk], fast, changes: events.length,
  };
}

// ---------------------------------------------------------------- badge

async function updateBadge() {
  const [accounts, settings] = await Promise.all([get(K.accounts, {}), getSettings()]);
  const unseen = {};
  let total = 0;
  for (const id of Object.keys(accounts)) {
    const ev = await get(K.events(id), []);
    const since = settings.lastSeen?.[id] || 0;
    let n = 0;
    for (let i = ev.length - 1; i >= 0 && ev[i].t > since; i--) n++;
    unseen[id] = n;
    total += n;
  }
  await set(K.unseen, unseen);
  await chrome.action.setBadgeBackgroundColor({ color: '#111111' });
  await chrome.action.setBadgeTextColor?.({ color: '#ffffff' });
  await chrome.action.setBadgeText({ text: total ? (total > 99 ? '99+' : String(total)) : '' });
}

// ---------------------------------------------------------------- utils

function jitter(min, max) { return Math.round(min + Math.random() * (max - min)); }

// Sleep while keeping the MV3 service worker alive (extension API calls reset the idle timer).
async function sleep(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    checkCancel();
    await new Promise((r) => setTimeout(r, Math.min(15000, end - Date.now())));
    await chrome.runtime.getPlatformInfo();
  }
}
