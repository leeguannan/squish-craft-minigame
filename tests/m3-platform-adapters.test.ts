import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { WebBridge } from '../packages/platform-adapters/src/web';
import { WeChatBridge } from '../packages/platform-adapters/src/wechat';
import { DouyinBridge } from '../packages/platform-adapters/src/douyin';
import { QuickGameBridge } from '../packages/platform-adapters/src/quickgame';

const root = fileURLToPath(new URL('../', import.meta.url));

test('WebBridge persistence, on-demand subpackage fetch and clearly marked local ad simulation', async () => {
  const store = new Map<string, string>();
  const calls: string[] = [];
  const scope = {
    fetch: async (url: string) => {
      calls.push(url);
      if (url.includes('missing')) return { ok: false, status: 404, text: async () => '' };
      return { ok: true, text: async () => '{"id":"lava_fried_egg"}' };
    },
  };
  const host = {
    window: {
      localStorage: {
        getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
        setItem: (key: string, value: string) => { store.set(key, value); },
      },
    },
    navigator: {},
  };
  const bridge = new WebBridge({ host, global: scope });
  assert.equal(bridge.readStorage('k'), null);
  bridge.writeStorage('k', 'v');
  assert.equal(bridge.readStorage('k'), 'v');

  assert.equal(await bridge.readSubpackageFile('skus/lava_fried_egg/manifest.json'), '{"id":"lava_fried_egg"}');
  assert.equal(calls[0], './skus/lava_fried_egg/manifest.json');
  await assert.rejects(bridge.readSubpackageFile('missing'), /HTTP 404/);

  assert.deepEqual(await bridge.showRewardedAd('unlock_sku'), { completed: true, simulated: true, reason: 'web_simulation' });
  assert.deepEqual(await bridge.showInterstitialAd(), { shown: false, simulated: true, reason: 'web_simulation' });
  assert.equal(bridge.capabilities.rewardedAd, false, 'web still declares no real ad network capability');

  const broken = new WebBridge({ host: { navigator: {} }, global: {} });
  broken.writeStorage('x', 'y');
  assert.equal(broken.readStorage('x'), null);
  await assert.rejects(broken.readSubpackageFile('a'));
});

function fakeAd() {
  const state = { shown: 0, loads: 0, mode: 'fail-show' as 'fail-show' | 'ok', closers: [] as Array<(r?: { isEnded?: boolean }) => void> };
  const ad = {
    onClose(cb: (r?: { isEnded?: boolean }) => void) { state.closers.push(cb); },
    offClose(cb: (r?: { isEnded?: boolean }) => void) { state.closers = state.closers.filter((c) => c !== cb); },
    onError() {},
    offError() {},
    show() {
      state.shown++;
      if (state.mode === 'ok') return Promise.resolve();
      return Promise.reject(new Error('not loaded'));
    },
    load() { state.loads++; state.mode = 'ok'; return Promise.resolve(); },
  };
  return { ad, state };
}

test('DouyinBridge uses tt storage/file system, rewards only after an ended video, and exposes the recorder', async () => {
  const store = new Map<string, string>();
  const { ad, state } = fakeAd();
  const stopListeners: Array<(r: { videoPath: string }) => void> = [];
  const started: number[] = [];
  const host = {
    getStorageSync: (key: string) => store.get(key) ?? '',
    setStorageSync: (key: string, value: string) => { store.set(key, value); },
    getFileSystemManager: () => ({ readFile: (opts: any) => opts.success({ data: '{"ok":true}' }) }),
    createRewardedVideoAd: () => ad,
    getGameRecorderManager: () => ({
      start: (o: { duration: number }) => started.push(o.duration),
      stop: () => { for (const cb of stopListeners) cb({ videoPath: '/tmp/clip.mp4' }); },
      onStop: (cb: (r: { videoPath: string }) => void) => { stopListeners.push(cb); },
      offStop: () => {},
    }),
  };
  const bridge = new DouyinBridge({ host, global: {}, ads: { rewardedAdUnitId: 'rewarded-unit' } });
  assert.equal(bridge.capabilities.rewardedAd, true);
  assert.equal(bridge.capabilities.gameRecorder, true);
  bridge.writeStorage('save', '{"version":1}');
  assert.equal(bridge.readStorage('save'), '{"version":1}');
  assert.equal(await bridge.readSubpackageFile('skus/x/manifest.json'), '{"ok":true}');

  const pending = bridge.showRewardedAd('unlock_sku');
  await Promise.resolve();
  state.closers.forEach((cb) => cb({ isEnded: false }));
  assert.deepEqual(await pending, { completed: false, simulated: false, reason: 'skipped' });

  const rewarded = bridge.showRewardedAd('unlock_sku');
  await Promise.resolve();
  state.closers.forEach((cb) => cb({ isEnded: true }));
  assert.deepEqual(await rewarded, { completed: true, simulated: false, reason: 'watched' });

  const recorder = bridge.getRecorder();
  assert.ok(recorder);
  const paths: string[] = [];
  const off = recorder.onStop((videoPath) => paths.push(videoPath));
  recorder.start({ durationSec: 30 });
  recorder.stop();
  off();
  assert.deepEqual(started, [30]);
  assert.deepEqual(paths, ['/tmp/clip.mp4']);
  assert.equal(await bridge.showInterstitialAd().then((r) => r.shown), false, 'unconfigured interstitial stays silent');
});

test('QuickGameBridge runs on qg or the harmony has namespace with storage, subpackage and ad calls', async () => {
  const store = new Map<string, string>();
  const { ad, state } = fakeAd();
  const calls: string[] = [];
  const host = {
    getStorageSync: (key: string) => store.get(key) ?? null,
    setStorageSync: (key: string, value: string) => { store.set(key, value); },
    getFileSystemManager: () => ({ readFile: (opts: any) => opts.success({ data: 'manifest-body' }) }),
    loadSubpackage: (opts: { name: string; success: () => void }) => { calls.push(`load:${opts.name}`); opts.success(); return undefined; },
    createRewardedVideoAd: (opts: { adUnitId: string }) => { calls.push(`reward:${opts.adUnitId}`); return ad; },
    createInterstitialAd: () => ({ show: () => Promise.resolve() }),
  };
  for (const target of ['harmony', 'xiaomi'] as const) {
    const scope = target === 'harmony' ? { has: host } : { qg: host };
    const bridge = new QuickGameBridge(target, {
      host: target === 'xiaomi' ? host : undefined,
      global: scope,
      ads: { rewardedAdUnitId: 'r', interstitialAdUnitId: 'i' },
    });
    assert.equal(bridge.target, target);
    bridge.writeStorage('k', target);
    assert.equal(bridge.readStorage('k'), target);
    await bridge.loadSubpackage('sku_lava_fried_egg');
    assert.equal(await bridge.readSubpackageFile('skus/lava_fried_egg/manifest.json'), 'manifest-body');
    const pending = bridge.showRewardedAd('unlock_sku');
    await Promise.resolve();
    state.mode = 'ok';
    state.closers.forEach((cb) => cb({ isEnded: true }));
    assert.equal((await pending).completed, true);
    assert.deepEqual(await bridge.showInterstitialAd(), { shown: true, simulated: false, reason: 'shown' });
    assert.equal(bridge.getRecorder(), null);
  }
  assert.ok(calls.includes('load:sku_lava_fried_egg'));
  assert.ok(calls.includes('reward:r'));

  const bare = new QuickGameBridge('xiaomi', { host: {}, global: {} });
  assert.equal(bare.readStorage('k'), null);
  assert.deepEqual(await bare.showRewardedAd('unlock_sku'), { completed: false, simulated: false, reason: 'not_supported' });
  await assert.rejects(bare.loadSubpackage('sku_x'), /qg.loadSubpackage is unavailable/);
});

test('every target export maps to its own adapter entry', () => {
  const pkg = JSON.parse(readFileSync(path.join(root, 'packages/platform-adapters/package.json'), 'utf8'));
  const mapping: Record<string, string> = {
    'squish-wx': './src/entries/wx.ts',
    'squish-tt': './src/entries/tt.ts',
    'squish-harmony': './src/entries/harmony.ts',
    'squish-xiaomi': './src/entries/xiaomi.ts',
    default: './src/entries/web.ts',
  };
  assert.deepEqual(pkg.exports['./target'], mapping);
  const expectedAdapter: Record<string, string> = {
    'squish-wx': 'wechat', 'squish-tt': 'douyin', 'squish-harmony': 'quickgame', 'squish-xiaomi': 'quickgame', default: 'web',
  };
  for (const [condition, file] of Object.entries(mapping)) {
    const source = readFileSync(path.join(root, 'packages/platform-adapters', file), 'utf8');
    assert.match(source, /createPlatformBridge/, `${condition} entry must export the factory`);
    const adapters = [...source.matchAll(/from ['"]\.\.\/(web|wechat|douyin|quickgame)['"]/g)].map((m) => m[1]);
    assert.deepEqual(adapters, [expectedAdapter[condition]], `${condition} entry imports only its own adapter`);
  }
});

test('WeChat and Douyin read post-subpackage manifests by the same root-relative POSIX path after load', async () => {
  const catalog = JSON.parse(readFileSync(path.join(root, 'apps/minigame/assets/skus/catalog.json'), 'utf8')) as {
    items: Array<{ id: string; entry: string }>;
  };
  for (const item of catalog.items) {
    assert.equal(
      item.entry,
      `skus/${item.id}/manifest.json`,
      `${item.id} entry must be the code-package root path shared by dist/wx and dist/tt`,
    );
    assert.equal(item.entry.includes('./') || item.entry.includes('../') || item.entry.startsWith('/'), false);
  }

  const wxPaths: string[] = [];
  const wxBridge = new WeChatBridge({
    host: {
      getFileSystemManager: () => ({
        readFile: (options: { filePath: string; encoding: string; success: (result: { data: string }) => void; fail: (error: Error) => void }) => {
          wxPaths.push(options.filePath);
          options.success({ data: '{"id":"lava_fried_egg"}' });
        },
      }),
    },
    global: {},
  });
  assert.equal(await wxBridge.readSubpackageFile('skus/lava_fried_egg/manifest.json'), '{"id":"lava_fried_egg"}');
  assert.deepEqual(wxPaths, ['skus/lava_fried_egg/manifest.json']);

  const ttEvents: string[] = [];
  const ttBridge = new DouyinBridge({
    host: {
      loadSubpackage: (options: { name: string; success: () => void }) => {
        ttEvents.push(`load:${options.name}`);
        options.success();
        return undefined;
      },
      getFileSystemManager: () => ({
        readFile: (options: { filePath: string; encoding: string; success: (result: { data: string }) => void; fail: (error: Error) => void }) => {
          ttEvents.push(`read:${options.filePath}`);
          options.success({ data: '{"id":"lava_fried_egg"}' });
        },
      }),
    },
    global: {},
  });
  await ttBridge.loadSubpackage('sku_lava_fried_egg');
  assert.equal(await ttBridge.readSubpackageFile('skus/lava_fried_egg/manifest.json'), '{"id":"lava_fried_egg"}');
  assert.deepEqual(ttEvents, ['load:sku_lava_fried_egg', 'read:skus/lava_fried_egg/manifest.json']);
});
