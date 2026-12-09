// Passive capture, exact follow times from notifications, and import of Instagram's export.
import { createChrome, loadBackground, suite, igUser as U, slim } from './harness.mjs';

const env = createChrome();
const { bg } = await loadBackground();
const t = suite('Capture & import');
const store = env.store;
const IG = 'https://www.instagram.com';
const acc = { id: '42', username: 'me', isSelf: true, followerCount: 5, followingCount: 3 };
store.accounts = { 42: acc };
await bg.commitScan(acc, [1, 2, 3, 4, 5].map((i) => slim(i)), [3, 4, 5].map((i) => slim(i)), 'full');

await bg.handleCapture(`${IG}/api/v1/friendships/42/followers/?count=12`, { users: [U(99, 'newbie'), U(1), U(3, 'user3_new'), U(2)] });
let st = store.state_42, evs = store.events_42;
t.ok(st.followers[0] === '99' && st.followers.length === 6, 'first page of a list adds newcomers on top');
t.ok(evs.some((e) => e.type === 'follower_gained' && e.pk === '99'), 'newcomer recorded as a new follower');
t.ok(evs.some((e) => e.type === 'renamed' && e.to === 'user3_new'), 'rename detected while browsing');
t.ok(!evs.some((e) => e.type === 'follower_lost') && store.snaps_42.length === 1, 'browsing never reports departures nor adds measurements');

await bg.handleCapture(`${IG}/api/v1/friendships/42/followers/?max_id=12`, { users: [U(4), U(777)] });
t.ok(!store.state_42.followers.includes('777'), 'deeper pages do not add unknown users');

await bg.handleCapture(`${IG}/api/v1/friendships/555/following/`, { users: [U(5, 'other_name'), U(888, 'other')] });
t.ok(store.users['5'].username === 'user5' && store.users['888']?.username === 'other', 'another account’s list only fills gaps in the cache');

const at = Date.now() - 20 * 60e3;
await bg.handleCapture(`${IG}/api/v1/news/inbox/`, { new_stories: [
  { story_type: 101, args: { profile_id: 99, timestamp: at / 1000 } },
  { story_type: 101, args: { profile_id: 100, timestamp: (Date.now() - 5 * 60e3) / 1000, inline_follow: { user_info: { username: 'fresh' } } } },
] });
st = store.state_42; evs = store.events_42;
t.ok(Math.abs(st.since.followers['99'] - at) < 1000, 'notification gives the exact follow time');
t.ok(Math.abs(evs.find((e) => e.pk === '99').at - at) < 1000, 'exact time backfilled on the event');

const F2 = [U(100, 'fresh'), U(99, 'newbie'), U(1), U(3, 'user3_new'), U(4), U(5)].map((u) => slim(u.pk, u.username));
const r = await bg.commitScan({ ...acc, followerCount: 6 }, F2, [3, 4, 5].map((i) => slim(i, i === 3 ? 'user3_new' : undefined)), 'full');
t.ok(r.newEvents.find((e) => e.pk === '100')?.at < Date.now(), 'next scan uses the exact time');
t.ok(r.newEvents.some((e) => e.type === 'follower_lost' && e.pk === '2'), 'full scan still detects real unfollows');

await bg.handleCapture(`${IG}/api/v1/friendships/destroy/4/`, { status: 'ok', friendship_status: { following: false } });
t.ok(!store.state_42.following.includes('4') && store.events_42.at(-1).friend === 'lost', 'unfollow made on instagram.com is recorded');

const ts = Date.now() - 400 * 864e5;
const res = await bg.applyExport({
  followers: [{ username: 'user1', ts }, { username: 'unknown_user', ts }],
  following: [{ username: 'user5', ts }],
  unfollowed: [{ username: 'old_friend', ts }, { username: 'old_friend', ts }],
});
t.ok(res.followersDated === 1 && res.followingDated === 1 && res.unmatched === 1, 'export dates known users only');
t.ok(store.events_42[0].pk === 'u:old_friend' && res.unfollowedAdded === 1, 'past unfollows imported once, in order');

const big = Array.from({ length: 5000 }, (_, i) => U(10000 + i));
await bg.handleCapture(`${IG}/api/v1/friendships/999/followers/`, { users: big });
t.ok(Object.keys(store.users).length < 2000, 'oversized captured payloads are truncated');
t.end();
