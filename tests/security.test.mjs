// Message authorisation, URL filtering and capture validation.
import { createChrome, loadBackground, suite } from './harness.mjs';

const env = createChrome();
const { common } = await loadBackground();
const t = suite('Security');

const listener = env.chrome.runtime.onMessage.fns[0];
const call = (msg, sender) => new Promise((resolve) => {
  const async = listener(msg, { id: 'test-extension', ...sender }, resolve);
  if (!async) setTimeout(() => resolve(undefined), 50);
});
const page = { url: 'chrome-extension://test-extension/dashboard.html' };
const igTab = { url: 'https://www.instagram.com/someone/', tab: { id: 3 } };
const evil = { url: 'https://evil.example/', tab: { id: 4 } };

t.ok((await call({ cmd: 'removeAccount', id: '1' }, igTab))?.error === 'Commande refusée.', 'content scripts cannot run privileged commands');
t.ok((await call({ cmd: 'friendship', action: 'unfollow', pk: '1' }, igTab))?.error === 'Commande refusée.', 'content scripts cannot follow or unfollow');
t.ok((await call({ cmd: 'capture', url: '/x', data: {} }, evil))?.error === 'Commande refusée.', 'other sites are refused');
t.ok((await call({ cmd: 'removeAccount', id: '1' }, { ...page, id: 'other-extension' }))?.error === 'Commande refusée.', 'other extensions are refused');
t.ok((await call({ cmd: 'removeAccount', id: '1' }, page))?.ok === true, 'extension pages keep full access');
t.ok((await call({ cmd: 'relation', username: 'x' }, igTab))?.ok === true, 'content scripts keep their own commands');
t.ok((await call({ cmd: 'friendship', action: 'unfollow', pk: '1; drop' }, page))?.ok === false, 'non-numeric ids are rejected');

t.ok(common.safeImg('https://scontent.cdninstagram.com/v/a.jpg') !== '', 'Instagram CDN images allowed');
t.ok(common.safeImg('https://tracker.example/pixel.gif') === '', 'third-party images blocked');
t.ok(common.safeImg('javascript:alert(1)') === '' && common.safeImg('data:text/html;base64,PHA+') === '', 'script and HTML URLs blocked');
t.ok(common.esc('<img src=x onerror=alert(1)>') === '&lt;img src=x onerror=alert(1)&gt;', 'HTML escaped');
t.ok(common.profileUrl('a"><script>') === 'https://www.instagram.com/a%22%3E%3Cscript%3E/', 'profile links encoded');
t.end();
