// Story viewers captured from instagram.com.
import { createChrome, loadBackground, suite, igUser as U } from './harness.mjs';

const env = createChrome();
const { bg } = await loadBackground();
const t = suite('Stories');
const IG = 'https://www.instagram.com/api/v1/media';

await bg.handleCapture(`${IG}/3333_42/list_reel_media_viewer/`, { users: [U(1), U(2)], user_count: 5 });
await bg.handleCapture(`${IG}/3333_42/list_reel_media_viewer/?max_id=x`, { users: [U(2), U(3)] });
await bg.handleCapture(`${IG}/4444/list_reel_media_viewer/`, { viewers: [{ user: U(1) }, { user: U(9) }] });
await bg.handleCapture(`${IG}/5555/list_reel_media_viewer/`, { status: 'ok' });
const s = env.store.stories;
t.ok(s['3333'].viewers.join() === '1,2,3' && s['3333'].total === 5, 'pages merged without duplicates');
t.ok(s['4444'].viewers.join() === '1,9', 'nested { user } responses supported');
t.ok(env.store.users['9']?.username === 'user9', 'viewers added to the profile cache');
t.ok(!s['5555'], 'empty responses ignored');
t.end();
