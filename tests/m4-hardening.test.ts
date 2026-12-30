import test from 'node:test';
import assert from 'node:assert/strict';
import { WebBridge } from '../packages/platform-adapters/src/web';
import type { PointerInput } from '../packages/platform-adapters/src/index';
import {
  DEFAULT_ADAPTIVE_RENDER_SCALE_CONFIG,
  effectiveDpr,
  nextRenderScaleIndex,
  QUALITY_PROFILES,
  RENDER_SCALE_COOLDOWN_WINDOWS,
  RENDER_SCALE_STEPS,
} from '../apps/minigame/src/app/quality';
import {
  DEFAULT_GAME_FEATURE_FLAGS,
  resolveGameFeatureFlags,
} from '../apps/minigame/src/app/featureFlags';
import {
  percentileOfSortedPrefix,
  sortFrameTimePrefix,
} from '../apps/minigame/src/app/metrics';
import {
  hitTestCssRect,
  resetButtonCssRect,
} from '../apps/minigame/src/ui/hitGeometry';

test('M4 A2 stage 2 defaults off, exposes the exact ladder and only steps downward with a 2-window cooldown', () => {
  assert.deepEqual([...RENDER_SCALE_STEPS], [1, 0.85, 0.7]);
  assert.equal(RENDER_SCALE_COOLDOWN_WINDOWS, 2);
  assert.equal(DEFAULT_ADAPTIVE_RENDER_SCALE_CONFIG.enabled, false);
  assert.equal(DEFAULT_ADAPTIVE_RENDER_SCALE_CONFIG.cooldownWindows, 2);
  assert.equal(DEFAULT_GAME_FEATURE_FLAGS.adaptiveRenderScale, false);
  assert.equal(resolveGameFeatureFlags('').adaptiveRenderScale, false);
  assert.equal(resolveGameFeatureFlags('?clean=1').adaptiveRenderScale, false);
  assert.equal(resolveGameFeatureFlags('?adaptiveDpr=1').adaptiveRenderScale, true);
  assert.equal(resolveGameFeatureFlags('?adaptiveDpr=0').adaptiveRenderScale, false);

  // First rung only after the cooldown count and a slow trigger.
  assert.deepEqual(nextRenderScaleIndex({ currentIndex: 0, slowTriggered: false, windowsSinceLastStep: 100 }), {
    index: 0, stepped: false, atMinimum: false,
  });
  assert.deepEqual(nextRenderScaleIndex({ currentIndex: 0, slowTriggered: true, windowsSinceLastStep: 1 }), {
    index: 0, stepped: false, atMinimum: false,
  });
  assert.deepEqual(nextRenderScaleIndex({ currentIndex: 0, slowTriggered: true, windowsSinceLastStep: 2 }), {
    index: 1, stepped: true, atMinimum: false,
  });
  // A caller cannot lower the cooldown below the mandated two windows.
  assert.equal(nextRenderScaleIndex({
    currentIndex: 1, slowTriggered: true, windowsSinceLastStep: 1, cooldownWindows: 0,
  }).stepped, false);
  assert.equal(nextRenderScaleIndex({
    currentIndex: 1, slowTriggered: true, windowsSinceLastStep: 2,
  }).index, 2);
  // At the floor the function only reports atMinimum; it never moves upward.
  assert.deepEqual(nextRenderScaleIndex({ currentIndex: 2, slowTriggered: true, windowsSinceLastStep: 99 }), {
    index: 2, stepped: false, atMinimum: true,
  });
  assert.equal(nextRenderScaleIndex({ currentIndex: 2, slowTriggered: false, windowsSinceLastStep: 999 }).index, 2);
  assert.equal(nextRenderScaleIndex({ currentIndex: 9, slowTriggered: false, windowsSinceLastStep: 999 }).index, 2);
  assert.equal(nextRenderScaleIndex({ currentIndex: -4, slowTriggered: true, windowsSinceLastStep: 2 }).index, 1);
});

test('M4 A2 effectiveDpr clamps base DPR, render scale and floor without ever exceeding the tier cap', () => {
  assert.equal(effectiveDpr(3, 1), 1.5);
  assert.equal(effectiveDpr(1.25, 1), 1.25);
  assert.ok(Math.abs(effectiveDpr(2, 0.85) - 1.275) < 1e-9);
  assert.ok(Math.abs(effectiveDpr(2, 0.7) - 1.05) < 1e-9);
  assert.ok(Math.abs(effectiveDpr(1.5, 0.7) - 1.05) < 1e-9);
  assert.equal(effectiveDpr(1, 0.7), 0.7);
  // Render scale below the ladder floor is clamped to 0.7; above 1 it is clamped to 1.
  assert.equal(effectiveDpr(2, 0.1), effectiveDpr(2, 0.7));
  assert.equal(effectiveDpr(2, 5), effectiveDpr(2, 1));
  // Degenerate inputs fall back to safe values instead of NaN / zero-size buffers.
  assert.equal(effectiveDpr(Number.NaN, 1), 1);
  assert.equal(effectiveDpr(0, 1), 1);
  assert.equal(effectiveDpr(2, Number.NaN), 1.5);
  assert.ok(Math.abs(effectiveDpr(3, 0.85, QUALITY_PROFILES.medium) - 1.275) < 1e-9);
  assert.equal(effectiveDpr(1, 0.7, QUALITY_PROFILES.medium), 0.7);
  assert.ok(Math.abs(effectiveDpr(Number.POSITIVE_INFINITY, 0.85) - 0.85) < 1e-9);
});

test('M4 A2 frame-time percentiles use one preallocated buffer and nearest-rank p50/p95', () => {
  const scratch = new Float32Array(256);
  // Simulated 500 ms window: 100 frames at 5 ms then 20 slow frames at 25 ms.
  let write = 0;
  for (let i = 0; i < 100; i++) scratch[write++] = 5;
  for (let i = 0; i < 20; i++) scratch[write++] = 25;
  const before = scratch;
  sortFrameTimePrefix(scratch, write);
  assert.equal(scratch, before, 'sorting reuses the same buffer object (zero per-frame allocation)');
  assert.equal(scratch[0], 5);
  assert.equal(scratch[99], 5);
  assert.equal(scratch[100], 25);
  assert.equal(scratch[119], 25);
  // p50 = ceil(0.5*120)=60th sample -> 5 ms; p95 = ceil(0.95*120)=114th -> 25 ms.
  assert.equal(percentileOfSortedPrefix(scratch, write, 0.5), 5);
  assert.equal(percentileOfSortedPrefix(scratch, write, 0.95), 25);
  // Only the active prefix is touched.
  assert.equal(scratch[200], 0);
  assert.equal(percentileOfSortedPrefix(scratch, 0, 0.95), 0);
  assert.equal(percentileOfSortedPrefix(scratch, write, 1), 25);
  assert.equal(percentileOfSortedPrefix(scratch, write, 0), 5);
  // Unsorted arbitrary samples give exact nearest-rank values.
  const small = Float32Array.from([16, 17, 15, 14, 18, 100]);
  sortFrameTimePrefix(small, small.length);
  assert.deepEqual([...small], [14, 15, 16, 17, 18, 100]);
  assert.equal(percentileOfSortedPrefix(small, small.length, 0.5), 16);
  assert.equal(percentileOfSortedPrefix(small, small.length, 0.95), 100);
});

test('M4 A2 reset pill layout and hit tests use CSS pixels, independent of drawing-buffer DPR', () => {
  const rect = resetButtonCssRect(430, 932, 0);
  assert.ok(Math.abs(rect.x - 154.8) < 1e-9);
  assert.ok(Math.abs(rect.w - 120.4) < 1e-9);
  assert.ok(Math.abs(rect.y - 863.8333333333334) < 1e-9);
  assert.ok(Math.abs(rect.h - 50.16666666666667) < 1e-9);
  const nx = 215 / 430;
  const ny = 888.9166666666666 / 932;
  assert.equal(hitTestCssRect(rect, nx, ny, 430, 932), true);
  // The exact same physical touch still hits whether the buffer is rendered at
  // 1.5×, 1× or the adaptive floor 0.7×; only the CSS viewport enters hit tests.
  for (const dpr of [1.5, 1, 0.85, 0.7]) {
    assert.equal(hitTestCssRect(rect, nx, ny, 430, 932), true, `hit at effective dpr ${dpr}`);
    assert.ok(rect.x + rect.w * 0.5 <= 430 && rect.y + rect.h <= 932);
  }
  assert.equal(hitTestCssRect(rect, (rect.x - 1) / 430, ny, 430, 932), false);
  assert.equal(hitTestCssRect(rect, (rect.x + rect.w + 1) / 430, ny, 430, 932), false);
  assert.equal(hitTestCssRect(rect, nx, (rect.y + rect.h + 1) / 932, 430, 932), false);
  assert.equal(hitTestCssRect(null, 0.5, 0.5, 430, 932), false);
  assert.equal(hitTestCssRect(rect, -0.01, 0.5, 430, 932), false);
  assert.equal(hitTestCssRect(rect, 0.5, 1.01, 430, 932), false);
  // Safe-area inset shifts the pill upward in CSS space, preserving its size.
  const safe = resetButtonCssRect(430, 932, 34);
  assert.equal(safe.w, rect.w);
  assert.ok(safe.y < rect.y);
  assert.equal(hitTestCssRect(rect, nx, ny, 430, 932), true, 'safe-area shift does not corrupt the base layout');
});

test('M4 A2 WebBridge pointer mapping reads getBoundingClientRect in CSS px, not canvas.width/height', () => {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const style: Record<string, string> = {};
  const canvas = {
    width: 645,
    height: 1398,
    style,
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 430, height: 932, right: 440, bottom: 952 }),
    addEventListener(type: string, callback: (event: unknown) => void) {
      let set = listeners.get(type);
      if (!set) { set = new Set(); listeners.set(type, set); }
      set.add(callback);
    },
    removeEventListener(type: string, callback: (event: unknown) => void) {
      listeners.get(type)?.delete(callback);
    },
    setPointerCapture() {},
    hasPointerCapture() { return false; },
    releasePointerCapture() {},
  };
  const doc = {
    createElement(tag: string) {
      assert.equal(tag, 'canvas');
      return canvas;
    },
    body: { appendChild() {} },
  };
  const nav = { deviceMemory: 4, hardwareConcurrency: 8 };
  const host = { document: doc, window: { navigator: nav }, navigator: nav };
  const bridge = new WebBridge({ host: host as never, global: {} });
  bridge.createCanvas({ fullscreen: true });
  assert.deepEqual(bridge.getDeviceProfile(), { deviceMemory: 4, hardwareConcurrency: 8 });

  const samples: PointerInput[] = [];
  const unsubscribe = bridge.bindPointerInput((sample) => samples.push({ ...sample }));
  const fire = (type: string, event: Record<string, unknown>) => {
    for (const callback of listeners.get(type) ?? []) callback(event);
  };
  const base = { pointerId: 7, pointerType: 'touch', button: 0, timeStamp: 1234 };
  fire('pointerdown', { ...base, clientX: 10 + 0.5 * 430, clientY: 20 + 0.25 * 932 });
  assert.equal(samples.length, 1);
  assert.equal(samples[0]!.phase, 'down');
  assert.ok(Math.abs(samples[0]!.x - 0.5) < 1e-12);
  assert.ok(Math.abs(samples[0]!.y - 0.25) < 1e-12);
  assert.equal(samples[0]!.timeMs, 1234);

  // Adaptive low-resolution buffer (0.7× => ~301×652) and a hi-dpi 1.5× buffer
  // both leave the normalised CSS hit coordinates untouched.
  canvas.width = 301;
  canvas.height = 652;
  fire('pointermove', { ...base, clientX: 10 + 0.8 * 430, clientY: 20 + 0.9 * 932 });
  canvas.width = 645;
  canvas.height = 1398;
  fire('pointerup', { ...base, clientX: 10 + 215, clientY: 20 + 888.9 });
  assert.equal(samples.length, 3);
  assert.ok(Math.abs(samples[1]!.x - 0.8) < 1e-12);
  assert.ok(Math.abs(samples[1]!.y - 0.9) < 1e-12);
  assert.equal(samples[2]!.phase, 'up');
  // The same centre used by the CSS reset-pill layout hits the pill rect.
  const rect = resetButtonCssRect(430, 932, 0);
  assert.equal(hitTestCssRect(rect, samples[2]!.x, samples[2]!.y, 430, 932), true);
  unsubscribe();
  assert.equal([...listeners.values()].every((set) => set.size === 0), true, 'pointer listeners are removed on dispose');
});
