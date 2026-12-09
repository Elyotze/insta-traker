// Reads Instagram's "Download your information" export (JSON format), as a .zip or loose .json files.
// Keeps only followers / following / recently unfollowed, with their timestamps.

const WANT = /(^|\/)(followers_\d+|following|recently_unfollowed_(profiles|accounts))\.json$/i;

export async function parseInstagramExport(files) {
  const docs = [];
  let sawHtml = false;
  for (const f of files) {
    if (/\.zip$/i.test(f.name) || f.type === 'application/zip') {
      for (const e of await unzip(f, (n) => WANT.test(n) || /followers_and_following\/.*\.html$/i.test(n))) {
        if (/\.html$/i.test(e.name)) sawHtml = true; else docs.push(e);
      }
    } else if (/\.json$/i.test(f.name)) {
      docs.push({ name: f.name, text: await f.text() });
    } else if (/\.html$/i.test(f.name)) {
      sawHtml = true;
    }
  }
  const out = { followers: [], following: [], unfollowed: [] };
  for (const d of docs) {
    const base = d.name.split('/').pop().toLowerCase();
    const kind = base.startsWith('followers_') ? 'followers' : base === 'following.json' ? 'following' : base.startsWith('recently_unfollowed') ? 'unfollowed' : null;
    if (!kind) continue;
    let json;
    try { json = JSON.parse(d.text); } catch { continue; }
    out[kind].push(...entries(json));
  }
  const total = out.followers.length + out.following.length + out.unfollowed.length;
  if (!total) {
    throw new Error(sawHtml
      ? 'Cet export est au format HTML. Redemande-le à Instagram au format JSON.'
      : 'Aucune liste d’abonnés ou d’abonnements trouvée dans ces fichiers.');
  }
  return out;
}

// Both shapes exist: a bare array (followers_1.json) or { relationships_xxx: [...] }.
function entries(json) {
  const arr = Array.isArray(json) ? json : Object.values(json || {}).find(Array.isArray) || [];
  const res = [];
  for (const item of arr) {
    const sld = item?.string_list_data?.[0] || {};
    const fromHref = String(sld.href || '').replace(/\/+$/, '').split('/').pop();
    const username = String(sld.value || item?.title || (fromHref === '_u' ? '' : fromHref) || '').trim().toLowerCase();
    const ts = Number(sld.timestamp) * 1000;
    if (username && ts > 0) res.push({ username, ts });
  }
  return res;
}

// Minimal ZIP reader: central directory + DecompressionStream, reading only the wanted entries.
export async function unzip(file, want) {
  const tailSize = Math.min(file.size, 65557);
  const tail = new DataView(await file.slice(file.size - tailSize).arrayBuffer());
  let eocd = -1;
  for (let i = tailSize - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Archive ZIP illisible.');
  const count = tail.getUint16(eocd + 10, true);
  const cdSize = tail.getUint32(eocd + 12, true);
  const cdOff = tail.getUint32(eocd + 16, true);
  if (cdOff === 0xffffffff || count === 0xffff) {
    throw new Error('Archive trop volumineuse. Dans l’export Instagram, ne sélectionne que « Abonnés et abonnements ».');
  }
  const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const dec = new TextDecoder();
  const out = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= cd.byteLength; n++) {
    if (cd.getUint32(p, true) !== 0x02014b50) break;
    const method = cd.getUint16(p + 10, true);
    const csize = cd.getUint32(p + 20, true);
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    const lho = cd.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/') || !want(name)) continue;
    const lh = new DataView(await file.slice(lho, lho + 30).arrayBuffer());
    const start = lho + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    const raw = file.slice(start, start + csize);
    let text;
    if (method === 0) text = await raw.text();
    else if (method === 8) text = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    else continue;
    out.push({ name, text });
  }
  return out;
}
