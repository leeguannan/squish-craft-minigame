import test from 'node:test';
import assert from 'node:assert/strict';
import { WebBridge } from '../packages/platform-adapters/src/web';
import { WeChatBridge } from '../packages/platform-adapters/src/wechat';

test('web vibrateShort stays quiet until the document has user activation, then maps tiers', () => {
  const calls: Array<number | number[]> = [];
  const nav = {
    vibrate(pattern: number | number[]) {
      calls.push(pattern);
      return true;
    },
    userActivation: { hasBeenActive: false },
  };
  const bridge = new WebBridge({ host: { navigator: nav }, global: {} });
  assert.equal(bridge.vibrateShort('heavy'), false);
  assert.equal(calls.length, 0, 'no console-blocked vibrate attempt before activation');
  nav.userActivation.hasBeenActive = true;
  assert.equal(bridge.vibrateShort('heavy'), true);
  assert.equal(bridge.vibrateShort('medium'), true);
  assert.equal(bridge.vibrateShort('light'), true);
  assert.deepEqual(calls, [35, 20, 10]);
  assert.equal(bridge.vibrate('light'), true);
  assert.equal(bridge.vibrateShort('heavy'), true);
});

test('web vibrateShort degrades quietly when unsupported, throwing, or without userActivation API', () => {
  const silent = new WebBridge({ host: { navigator: {} }, global: {} });
  assert.equal(silent.vibrateShort('heavy'), false);

  const throwing = new WebBridge({
    host: { navigator: { vibrate() { throw new Error('blocked'); } } },
    global: {},
  });
  assert.equal(throwing.vibrateShort('heavy'), false);

  const legacyCalls: number[] = [];
  const legacy = new WebBridge({
    host: { navigator: { vibrate: (pattern: number) => (legacyCalls.push(pattern), false) } },
    global: {},
  });
  assert.equal(legacy.vibrateShort('medium'), false, 'host returning false stays false');
  assert.deepEqual(legacyCalls, [20]);
});

test('wechat vibrateShort routes typed tiers through wx.vibrateShort and audio through createWebAudioContext', () => {
  const vibrations: string[] = [];
  const fakeContext = { state: 'suspended' };
  const host = {
    vibrateShort(options: { type: 'heavy' | 'medium' | 'light' }) { vibrations.push(options.type); },
    createWebAudioContext() { return fakeContext; },
  };
  const bridge = new WeChatBridge({ host, global: {} });
  assert.equal(bridge.capabilities.webaudio, true);
  assert.equal(bridge.capabilities.vibration, true);
  assert.equal(bridge.createAudioContext(), fakeContext);
  assert.equal(bridge.vibrateShort('light'), true);
  assert.equal(bridge.vibrateShort('medium'), true);
  assert.equal(bridge.vibrateShort('heavy'), true);
  assert.deepEqual(vibrations, ['light', 'medium', 'heavy']);

  const bare = new WeChatBridge({ host: {}, global: {} });
  assert.equal(bare.capabilities.webaudio, false);
  assert.equal(bare.capabilities.vibration, false);
  assert.equal(bare.createAudioContext(), null);
  assert.equal(bare.vibrateShort('heavy'), false);

  const throwing = new WeChatBridge({
    host: {
      vibrateShort() { throw new Error('not supported'); },
      createWebAudioContext() { throw new Error('no audio'); },
    },
    global: {},
  });
  assert.equal(throwing.vibrateShort('heavy'), false);
  assert.equal(throwing.createAudioContext(), null);
});
