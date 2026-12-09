// Reading Instagram's data export (.zip built on the fly, .json, HTML refused).
import { createChrome, loadBackground, suite } from './harness.mjs';

createChrome();
const { importer } = await loadBackground();
const t = suite('Instagram export');

// Minimal ZIP writer (deflate) to build fixtures without binary files in the repo.
async function zip(entries) {
  const enc = new TextEncoder();
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const parts = [], central = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const raw = enc.encode(text), nm = enc.encode(name);
    const data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(8, 8, true);
    h.setUint32(14, crc32(raw), true); h.setUint32(18, data.length, true); h.setUint32(22, raw.length, true); h.setUint16(26, nm.length, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(10, 8, true);
    c.setUint32(16, crc32(raw), true); c.setUint32(20, data.length, true); c.setUint32(24, raw.length, true); c.setUint16(28, nm.length, true); c.setUint32(42, offset, true);
    parts.push(new Uint8Array(h.buffer), nm, data);
    central.push(new Uint8Array(c.buffer), nm);
    offset += 30 + nm.length + data.length;
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const blob = new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
  blob.name = 'export.zip';
  return blob;
}
const file = (name, text) => Object.assign(new Blob([text]), { name });

const followers = JSON.stringify(Array.from({ length: 300 }, (_, i) => ({ string_list_data: [{ href: `https://www.instagram.com/user${i}`, value: `user${i}`, timestamp: 1600000000 + i }] })));
const following = JSON.stringify({ relationships_following: Array.from({ length: 120 }, (_, i) => ({ title: `pal${i}`, string_list_data: [{ href: `https://www.instagram.com/_u/pal${i}`, timestamp: 1650000000 + i }] })) });
const unfollowed = JSON.stringify({ relationships_unfollowed_users: [{ string_list_data: [{ value: 'oldie', timestamp: 1700000000 }] }] });

const r = await importer.parseInstagramExport([await zip([
  ['connections/followers_and_following/followers_1.json', followers],
  ['connections/followers_and_following/following.json', following],
  ['connections/followers_and_following/recently_unfollowed_profiles.json', unfollowed],
  ['media/photo.txt', 'x'.repeat(5000)],
])]);
t.ok(r.followers.length === 300 && r.following.length === 120 && r.unfollowed.length === 1, '.zip export read, media ignored');
t.ok(r.following[3].username === 'pal3' && r.following[3].ts === 1650000003000, 'new export format (username in title) supported');

const j = await importer.parseInstagramExport([file('following.json', following)]);
t.ok(j.following.length === 120, 'loose .json files supported');

let msg = '';
try { await importer.parseInstagramExport([await zip([['connections/followers_and_following/followers_1.html', '<html></html>']])]); } catch (e) { msg = e.message; }
t.ok(/HTML/.test(msg), 'HTML export refused with a clear message');
t.end();
