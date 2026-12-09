// Test harness: an in-memory Chrome API and a loader for the service worker.
import { mkdtempSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const event = () => {
  const fns = [];
  return { fns, addListener: (f) => fns.push(f), removeListener: (f) => { const i = fns.indexOf(f); if (i >= 0) fns.splice(i, 1); } };
};

export function createChrome() {
  const store = {};
  const log = { notifications: [], alarms: [], downloads: [] };
  const env = { store, log, pageAction: () => ({ ok: true, via: 'site', data: {} }) };
  const downloadsChanged = event();
  env.chrome = {
    storage: {
      local: {
        async get(k) {
          if (k == null) return structuredClone(store);
          const r = {};
          for (const key of [].concat(k)) if (key in store) r[key] = structuredClone(store[key]);
          return r;
        },
        async set(o) { Object.assign(store, structuredClone(o)); },
        async remove(keys) { for (const key of [].concat(keys)) delete store[key]; },
        async clear() { for (const key of Object.keys(store)) delete store[key]; },
      },
      onChanged: event(),
    },
    runtime: {
      id: 'test-extension', onInstalled: event(), onStartup: event(), onMessage: event(),
      getURL: (p = '') => `chrome-extension://test-extension/${p}`,
      getManifest: () => ({ version: '0.0.0-test' }),
      getPlatformInfo: async () => ({}), getContexts: async () => [{}],
      sendMessage: async (m) => (m.cmd === 'blobUrl' ? { ok: true, url: 'blob:test' } : { ok: false }),
    },
    alarms: { create: (n, o) => log.alarms.push([n, o]), clear: async () => {}, onAlarm: event() },
    notifications: { onClicked: event(), create: (id, o) => log.notifications.push(`${o.title} | ${o.message}`) },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {} },
    tabs: { onUpdated: event(), query: async () => [{ id: 1, status: 'complete' }], create: async () => ({ id: 2 }), remove: async () => {}, get: async () => ({ status: 'complete' }) },
    scripting: {
      executeScript: async ({ func, args }) => [{ result: func.name === 'pageAction' ? env.pageAction(...args) : { ok: true, status: 200, data: {}, me: '42' } }],
    },
    downloads: {
      setUiOptions: async () => {}, erase: async () => {}, onChanged: downloadsChanged,
      download: async (o) => { log.downloads.push(o); setTimeout(() => downloadsChanged.fns.forEach((f) => f({ id: 1, state: { current: 'complete' } })), 0); return 1; },
    },
    offscreen: { createDocument: async () => {} },
  };
  globalThis.chrome = env.chrome;
  return env;
}

// Loads background.js as an ES module with its internals exported for testing.
export async function loadBackground() {
  const dir = mkdtempSync(join(tmpdir(), 'traker-test-'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  copyFileSync(join(root, 'common.js'), join(dir, 'common.js'));
  copyFileSync(join(root, 'importer.js'), join(dir, 'importer.js'));
  writeFileSync(join(dir, 'background.js'), readFileSync(join(root, 'background.js'), 'utf8')
    + '\nexport { commitScan, captureList, captureInbox, applyExport, handleCapture, processQueue, backupNow, migrate, relationFor, applyLocalFriendship };\n');
  const bg = await import(pathToFileURL(join(dir, 'background.js')).href);
  const common = await import(pathToFileURL(join(dir, 'common.js')).href);
  const importer = await import(pathToFileURL(join(dir, 'importer.js')).href);
  await new Promise((r) => setTimeout(r, 0)); // let start-up tasks (migration) settle
  return { bg, common, importer };
}

export function suite(name) {
  let failed = 0;
  console.log(name);
  return {
    ok(cond, msg) { console.log(cond ? `  ✓ ${msg}` : `  ✗ ${msg}`); if (!cond) failed++; },
    end() { if (failed) process.exitCode = 1; },
  };
}

// User object as returned by Instagram, and as stored by Traker.
export const igUser = (i, name) => ({ pk: i, username: name || `user${i}`, full_name: '', profile_pic_url: '', is_verified: false, is_private: false });
export const slim = (i, name) => ({ pk: String(i), username: name || `user${i}`, full_name: '', pic: '', verified: false, private: false });
