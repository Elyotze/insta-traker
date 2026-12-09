// Traker — offscreen helper. Service workers can't create blob: URLs, which chrome.downloads
// needs to save large backups; this hidden document does it for them.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.target !== 'offscreen') return false;
  if (msg.cmd === 'blobUrl') {
    const url = URL.createObjectURL(new Blob([msg.text], { type: msg.type || 'application/json' }));
    setTimeout(() => URL.revokeObjectURL(url), 120_000);
    reply({ ok: true, url });
    return false;
  }
  if (msg.cmd === 'avatar') {
    // Shrink a profile picture to a small data URL (cached because Instagram picture links expire).
    (async () => {
      try {
        if (!/^https:\/\/([a-z0-9-]+\.)*(cdninstagram\.com|fbcdn\.net)\//i.test(String(msg.url))) throw new Error('hôte refusé');
        const res = await fetch(msg.url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const bmp = await createImageBitmap(await res.blob());
        const size = msg.size || 64;
        const c = new OffscreenCanvas(size, size);
        const ctx = c.getContext('2d');
        const s = Math.min(bmp.width, bmp.height);
        ctx.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, size, size);
        const blob = await c.convertToBlob({ type: 'image/webp', quality: 0.72 });
        const fr = new FileReader();
        fr.onload = () => reply({ ok: true, data: fr.result });
        fr.onerror = () => reply({ ok: false });
        fr.readAsDataURL(blob);
      } catch (e) {
        reply({ ok: false, error: String(e) });
      }
    })();
    return true;
  }
  return false;
});
