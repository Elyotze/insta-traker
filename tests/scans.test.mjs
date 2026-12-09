// 30 simulated days of quick + full scans: diffing, ordering, renames, friendships.
import { createChrome, loadBackground, suite } from './harness.mjs';

const env = createChrome();
const { bg } = await loadBackground();
const t = suite('Scans');

const U = (i, name) => ({ pk: String(1000 + i), username: name || `user${i}`, full_name: '', pic: '', verified: false, private: false });
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const DAY = 864e5, T0 = Date.now() - 30 * DAY, realNow = Date.now;
let F = Array.from({ length: 300 }, (_, i) => U(i));
let G = Array.from({ length: 120 }, (_, i) => U(250 + i));
let next = 600;
const acc = { id: '42', username: 'me', isSelf: true };
const run = (time, mode) => {
  Date.now = () => time;
  const cut = (l) => (mode === 'quick' ? l.slice(0, 150) : l);
  return bg.commitScan({ ...acc, followerCount: F.length, followingCount: G.length }, cut(F), cut(G), mode);
};

t.ok((await run(T0, 'full')).summary.baseline, 'first scan is the baseline');
let quickLosses = 0;
for (let d = 1; d <= 30; d++) {
  const now = T0 + d * DAY;
  for (let k = Math.floor(rnd() * 7); k > 0; k--) F.unshift(U(next++));
  for (let k = Math.floor(rnd() * 4); k > 0; k--) F.splice(Math.floor(rnd() * F.length), 1);
  if (rnd() < 0.4) { const u = F[Math.floor(rnd() * 20)]; if (!G.some((g) => g.pk === u.pk)) G.unshift(u); }
  if (rnd() < 0.25) G.splice(Math.floor(rnd() * G.length), 1);
  if (d === 12) { F = F.map((u) => (u.pk === '1260' ? { ...u, username: 'renamed' } : u)); G = G.map((u) => (u.pk === '1260' ? { ...u, username: 'renamed' } : u)); }
  const q = await run(now - DAY / 2, 'quick');
  quickLosses += q.summary.lost + q.summary.removed;
  await run(now, 'full');
}
Date.now = realNow;

const st = env.store.state_42, evs = env.store.events_42;
t.ok(quickLosses === 0, 'quick scans never report a departure');
t.ok(st.followers.length === F.length && st.following.length === G.length, 'stored lists match Instagram');
t.ok(st.followers.slice(0, 20).join() === F.slice(0, 20).map((u) => u.pk).join(), 'Instagram order is preserved');
t.ok(evs.every((e, i) => !i || evs[i - 1].t <= e.t), 'history is chronological');
t.ok(evs.filter((e) => e.type === 'renamed').length === 1, 'a rename produces exactly one event');
t.ok(evs.some((e) => e.friend === 'lost') && evs.some((e) => e.friend === 'new'), 'friendships gained and lost are tagged');
const perDay = {};
for (const e of evs.filter((x) => x.type === 'follower_gained')) { const k = `${e.pk}@${Math.floor((e.t - T0) / DAY)}`; perDay[k] = (perDay[k] || 0) + 1; }
t.ok(Object.values(perDay).every((n) => n === 1), 'no duplicate gain between quick and full scans');

// Incomplete full list (deactivated accounts): no false unfollows.
const partial = await bg.commitScan({ ...acc, followerCount: F.length + 500, followingCount: G.length }, F.slice(0, 100), G, 'full');
t.ok(partial.summary.lost === 0 && partial.summary.partial, 'an incomplete list never produces unfollows');
t.end();
