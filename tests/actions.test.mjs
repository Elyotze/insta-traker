// Follow / unfollow queue, remove follower, profile relation, backup and data migration.
import { createChrome, loadBackground, suite, slim } from './harness.mjs';

const realTimeout = setTimeout;
globalThis.setTimeout = (fn) => realTimeout(fn, 0); // instant waits
const env = createChrome();
const { bg } = await loadBackground();
const t = suite('Actions, backup & migration');
const store = env.store;

const acc = { id: '42', username: 'me', isSelf: true, followerCount: 3, followingCount: 5 };
store.accounts = { 42: acc };
await bg.commitScan(acc, [1, 2, 3].map((i) => slim(i)), [1, 500, 501, 502, 503].map((i) => slim(i)), 'full');

env.pageAction = (action, pk) => (pk === '502'
  ? { ok: false, status: 400, data: { status: 'fail', message: 'user not found' } }
  : { ok: true, via: 'site', data: { friendship_status: { following: action === 'follow' } } });
store.queue = { action: 'unfollow', items: ['500', '501', '502'], done: [], failed: [], status: 'running' };
await bg.processQueue();
t.ok(store.queue.status === 'done' && store.queue.done.length === 2 && store.queue.failed[0]?.pk === '502', 'queue completes and reports failures');
t.ok(!store.state_42.following.includes('500') && store.state_42.following.includes('502'), 'lists updated only for successful actions');
t.ok(env.log.notifications.some((n) => n.startsWith('Désabonnements terminés')), 'end-of-queue notification');

store.actionLog = Array.from({ length: 40 }, (_, i) => Date.now() - (i + 1) * 60e3);
store.queue = { action: 'unfollow', items: ['503'], done: [], failed: [], status: 'running' };
await bg.processQueue();
t.ok(store.queue.status === 'paused' && store.queue.reason === 'limit' && env.log.alarms.some(([n]) => n === 'traker-queue'), 'hourly safety limit pauses and schedules a resume');

store.actionLog = [];
env.pageAction = () => ({ ok: false, status: 429, data: { status: 'fail', message: 'Please wait a few minutes before you try again.' } });
store.queue = { action: 'unfollow', items: ['503'], done: [], failed: [], status: 'running' };
await bg.processQueue();
t.ok(store.queue.status === 'paused' && store.queue.reason === 'blocked' && store.queue.items.length === 1, 'an Instagram block pauses without losing the item');

await bg.applyLocalFriendship('1', { action: 'remove', following: true, requested: false });
const last = store.events_42.at(-1);
t.ok(!store.state_42.followers.includes('1') && last.removed && last.friend === 'lost', 'remove follower updates list and history');

store.settings = { showOverlay: true };
store.users['2'].username = 'user2';
t.ok((await bg.relationFor('USER2')).followsYou, 'profile relation: follows you (case-insensitive)');
t.ok((await bg.relationFor('nobody')).known === false, 'profile relation: unknown account');
store.settings = { showOverlay: false };
t.ok((await bg.relationFor('user2')).disabled, 'profile relation can be switched off');

const b = await bg.backupNow();
const d = env.log.downloads[0];
t.ok(b.ok && d.filename === 'Traker/traker-sauvegarde.json' && d.conflictAction === 'overwrite' && d.saveAs === false, 'backup written silently to Downloads/Traker');

store.accounts['77'] = { id: '77', username: 'old' };
store.state_77 = { followers: ['1'], following: [] };
store.meta = { schema: 1 };
await bg.migrate();
t.ok(store.state_77.gone && store.state_77.since && store.meta.schema === 3, 'old data is migrated in place');
t.end();
