// Shared helpers between the service worker, the popup and the dashboard.

export const K = {
  accounts: 'accounts',      // { [id]: Account }
  users: 'users',            // { [pk]: { username, full_name, pic, verified, private } }
  settings: 'settings',
  scan: 'scanStatus',        // live scan progress
  watch: 'watch',            // { [pk]: { note, t } } favourites / watched profiles
  unseen: 'unseen',          // { [accountId]: number } events not seen yet
  actions: 'actionLog',      // timestamps of follow/unfollow actions (rate limiting)
  followTimes: 'followTimes', // { [pk]: ms } exact follow time from Instagram notifications
  queue: 'queue',            // bulk unfollow queue
  pace: 'pace',              // scan speed factor after a rate limit
  meta: 'meta',              // { schema, lastBackupAt, whatsNew, … }
  pics: 'pics',              // { [pk]: dataURL } small cached profile pictures
  stories: 'stories',        // { [mediaId]: { t, viewers: [pk], total } } captured story viewers
  state: (id) => `state_${id}`,   // current lists + detection dates
  events: (id) => `events_${id}`, // append-only history
  snaps: (id) => `snaps_${id}`,   // counts over time
};

export const DEFAULT_SETTINGS = {
  autoScan: true,            // master switch for all automatic scans
  quickScanMinutes: 60,      // 0 = off. Reads only the most recent ~150 of each list.
  fullScanHours: 24,         // 0 = off. Reads the whole lists (needed to detect unfollows).
  allowBackgroundTab: true,  // open an Instagram tab in background if none is open
  passiveCapture: true,      // record what Instagram loads while you browse
  readInbox: true,           // read Instagram notifications during scans for exact follow times
  showOverlay: true,         // show the relation on instagram.com profiles
  autoBackup: true,          // keep a backup in Downloads/Traker
  cachePics: true,           // keep small copies of profile pictures
  notify: {
    lost: true,              // someone unfollowed
    friendLost: true,        // a mutual follow was broken
    gained: false,           // new follower
    friendNew: false,        // new mutual follow
    watched: true,           // anything about a favourite
    theirUnfollows: false,   // a tracked (other) account unfollowed someone
  },
  lastSeen: {},              // { [accountId]: timestamp }
};

export const DAY = 864e5;

export async function get(key, def) {
  const r = await chrome.storage.local.get(key);
  return r[key] ?? def;
}

export async function set(key, val) {
  await chrome.storage.local.set({ [key]: val });
}

export async function getSettings() {
  const raw = await get(K.settings, {});
  const s = { ...DEFAULT_SETTINGS, ...raw, notify: { ...DEFAULT_SETTINGS.notify, ...(raw.notify || {}) } };
  if (raw.fullScanHours == null && raw.autoScanHours != null) s.fullScanHours = raw.autoScanHours; // v1 setting
  return s;
}

export function profileUrl(username) {
  return `https://www.instagram.com/${encodeURIComponent(username)}/`;
}

// Event types. `verb(self, acc)` describes the event from the point of view of the user in the row.
export const EVENT_META = {
  follower_gained:   { cls: 'gain', label: 'Nouveaux abonnés', verb: (self, acc) => self ? 't’a suivi' : `suit @${acc}` },
  follower_lost:     { cls: 'loss', label: 'Unfollows',        verb: (self, acc) => self ? 'ne te suit plus' : `ne suit plus @${acc}` },
  following_added:   { cls: 'add',  label: 'Abonnements',      verb: (self, acc) => self ? 'tu le suis' : `suivi par @${acc}` },
  following_removed: { cls: 'rem',  label: 'Désabonnements',   verb: (self, acc) => self ? 'tu ne le suis plus' : `plus suivi par @${acc}` },
  renamed:           { cls: 'ren',  label: 'Pseudos',          verb: () => 'a changé de pseudo' },
};

export function ago(t) {
  if (!t) return '—';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'maintenant';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} j`;
  const mo = Math.round(d / 30);
  if (mo < 12) return `${mo} mois`;
  return `${Math.round(mo / 12)} an${mo >= 24 ? 's' : ''}`;
}

export function timeAgo(t) {
  const a = ago(t);
  return a === 'maintenant' || a === '—' ? (a === 'maintenant' ? 'à l’instant' : a) : `il y a ${a}`;
}

export function fmtDate(t, withTime = true) {
  if (!t) return '—';
  const o = { day: 'numeric', month: 'short', year: 'numeric' };
  if (withTime) Object.assign(o, { hour: '2-digit', minute: '2-digit' });
  return new Date(t).toLocaleString('fr-FR', o);
}

export function fmtNum(n) {
  if (n == null || Number.isNaN(n)) return '—';
  return Number(n).toLocaleString('fr-FR');
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Avatar HTML with a neutral initial fallback (Instagram CDN images can refuse to load cross-origin).
// Only Instagram's CDNs or our own small cached copies: a forged link can't make the page
// load anything from a third-party server.
const IMG_HOST = /^https:\/\/([a-z0-9-]+\.)*(cdninstagram\.com|fbcdn\.net)\//i;
export function safeImg(url) {
  const u = String(url || '');
  if (/^data:image\/(webp|png|jpeg);base64,[a-z0-9+/=]+$/i.test(u) && u.length < 40_000) return u;
  return IMG_HOST.test(u) ? u : '';
}

export function avatar(user, size = 32) {
  const name = user?.username || '?';
  const initial = esc(name.replace(/[^a-z0-9]/gi, '').charAt(0).toUpperCase() || '?');
  const src = safeImg(user?.pic);
  const img = src
    ? `<img src="${esc(src)}" referrerpolicy="no-referrer" loading="lazy" alt="" data-fallback>`
    : '';
  return `<span class="av" style="--s:${size}px"><span class="av-i">${initial}</span>${img}</span>`;
}

export function installAvatarFallback(root = document) {
  root.addEventListener('error', (e) => {
    const t = e.target;
    if (t instanceof HTMLImageElement && t.hasAttribute('data-fallback')) t.remove();
  }, true);
}

// Never rejects: errors (e.g. service worker unreachable) come back as { ok:false, error }.
export async function send(msg) {
  try {
    const r = await chrome.runtime.sendMessage(msg);
    return r ?? { ok: false, error: 'Pas de réponse de l’extension. Recharge-la dans chrome://extensions.' };
  } catch (e) {
    return { ok: false, error: 'Extension injoignable : ' + e.message + ' — recharge-la dans chrome://extensions.' };
  }
}

// Minimal stroke icon set (24×24 grid).
const ICONS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  sliders: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  star: '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  download: '<path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14"/>',
  upload: '<path d="M12 16V5m0 0-4 4m4-4 4 4M5 20h14"/>',
  bolt: '<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7M20 4v5h-5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  activity: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
  followers: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14.5A6.5 6.5 0 0 1 21.5 20"/>',
  following: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6"/>',
  friends: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7.5 2.8C19.5 15.4 12 20 12 20z"/>',
  unfollow: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 11h6"/>',
  oneway: '<path d="M4 8h14m0 0-3-3m3 3-3 3M20 16H6m0 0 3-3m-3 3 3 3"/>',
  chart: '<path d="M4 20V11M10 20V5M16 20v-6M21 20H3"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  compare: '<circle cx="9" cy="12" r="5.5"/><circle cx="15" cy="12" r="5.5"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
};
export function icon(name, size = 16) {
  return `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

// Shown in Réglages → À propos (newest first).
export const CHANGELOG = [
  { v: '3.2.1', items: [
    'Disponible sur le Chrome Web Store',
    'Fiche profil : boutons mieux disposés',
  ] },
  { v: '3.2.0', items: [
    'Interrupteur général des scans automatiques (réglages et menu de synchronisation)',
    'Sécurité renforcée : commandes réservées au tableau de bord, CSP stricte, images filtrées, export CSV protégé',
    'Nouvelle icône',
  ] },
  { v: '3.1.0', items: [
    'Spectateurs de stories : fidèles, abonnés qui ne regardent jamais, spectateurs non abonnés',
    'Pastille sur instagram.com déplacée au-dessus du bouton Messages',
    'Listes très longues : défilement plus fluide (ajout progressif des lignes)',
  ] },
  { v: '3.0.0', items: [
    '« Ne plus suivre » corrigé : passe par le code d’Instagram lui-même',
    'Retirer un abonné depuis sa fiche',
    'Désabonnement groupé : sélection multiple, file d’attente espacée et limitée',
    'Relation affichée directement sur les profils instagram.com',
    'Sauvegarde automatique dans Téléchargements/Traker et restauration dès l’accueil',
    'Photos de profil conservées même quand les liens Instagram expirent',
    'Scans complets plus rapides avec rythme adaptatif',
  ] },
  { v: '2.2.0', items: [
    'Capture pendant la navigation sur instagram.com',
    'Heure exacte des nouveaux abonnés via les notifications Instagram',
    'Comptes indisponibles distingués des vrais unfollows',
    'Import de l’export officiel Instagram',
  ] },
  { v: '2.0.0', items: [
    'Nouvelle interface, recherche ⌘K, fiche profil',
    'Scans rapides et complets automatiques, notifications, favoris',
    'Unfollows, amis, statistiques, historique, comparaison de comptes',
  ] },
];
