import type { PlatformTarget } from '@squish-craft/platform-adapters';

export const GESTURE_LABELS: readonly string[] = Object.freeze([
  '等待触控',
  '单指按下',
  '单指移动',
  '单指抬起',
  '单指取消',
  '双指捏合开始',
  '双指捏合移动',
  '双指捏合结束',
  '双指捏合取消',
]);

export const GESTURE_SINGLE_START = 1;
export const GESTURE_SINGLE_MOVE = 2;
export const GESTURE_SINGLE_END = 3;
export const GESTURE_SINGLE_CANCEL = 4;
export const GESTURE_PINCH_START = 5;
export const GESTURE_PINCH_MOVE = 6;
export const GESTURE_PINCH_END = 7;
export const GESTURE_PINCH_CANCEL = 8;

/**
 * Mutable, preallocated frame telemetry. The render loop only writes numbers
 * and constant label references into this object; debug UI reads it on its
 * own low-frequency timer outside requestAnimationFrame.
 */
export interface RuntimeMetrics {
  readonly target: PlatformTarget;
  skuId: string;
  readonly renderer: string;
  readonly maxTextureSize: number;
  fps: number;
  frameMsAvg: number;
  frameMsMax: number;
  /** Frame-interval p50 / p95 over the latest FPS statistics window (ms). */
  frameTimeP50Ms: number;
  frameTimeP95Ms: number;
  frameCount: number;
  drawCalls: number;
  triangles: number;
  width: number;
  height: number;
  pixelRatio: number;
  drawingBufferWidth: number;
  drawingBufferHeight: number;
  /** Render DPR actually applied to the canvas after tier cap, scale and floor. */
  effectiveRenderDpr: number;
  /** Adaptive render-scale multiplier currently active (1 when the knob is off). */
  renderScale: number;
  /** Whether the opt-in stage-2 adaptive render-scale loop is enabled. */
  adaptiveRenderScale: boolean;
  activePointers: number;
  lastGesture: string;
  gesturePhase: string;
  gestureValue: number;
  gestureValueSecondary: number;
  gestureDurationMs: number;
  visibility: string;
  paused: boolean;
  disposed: boolean;
  audioBackend: string;
  physicsStepMs: number;
  physicsStepMsAvg: number;
  physicsStepMsMax: number;
  physicsSteps: number;
  physicsVolumeError: number;
  physicsMaxHeightDeviation: number;
  shardsTotal: number;
  shardsDetached: number;
  particleCount: number;
  particleCapacity: number;
  gridColumns: number;
  gridRows: number;
  qualityTier: string;
  resetCount: number;
  lastResetAtStep: number;
}

export function createRuntimeMetrics(
  target: PlatformTarget,
  skuId: string,
  renderer: string,
  maxTextureSize: number,
): RuntimeMetrics {
  return {
    target,
    skuId,
    renderer,
    maxTextureSize,
    fps: 0,
    frameMsAvg: 0,
    frameMsMax: 0,
    frameTimeP50Ms: 0,
    frameTimeP95Ms: 0,
    frameCount: 0,
    drawCalls: 0,
    triangles: 0,
    width: 0,
    height: 0,
    pixelRatio: 1,
    drawingBufferWidth: 0,
    drawingBufferHeight: 0,
    effectiveRenderDpr: 1,
    renderScale: 1,
    adaptiveRenderScale: false,
    activePointers: 0,
    lastGesture: GESTURE_LABELS[0]!,
    gesturePhase: 'idle',
    gestureValue: 0,
    gestureValueSecondary: 0,
    gestureDurationMs: 0,
    visibility: 'show',
    paused: true,
    disposed: false,
    audioBackend: '未启用',
    physicsStepMs: 0,
    physicsStepMsAvg: 0,
    physicsStepMsMax: 0,
    physicsSteps: 0,
    physicsVolumeError: 0,
    physicsMaxHeightDeviation: 0,
    shardsTotal: 0,
    shardsDetached: 0,
    particleCount: 0,
    particleCapacity: 0,
    gridColumns: 0,
    gridRows: 0,
    qualityTier: 'high',
    resetCount: 0,
    lastResetAtStep: 0,
  };
}

/**
 * In-place insertion sort of the first `count` samples. The frame loop keeps
 * one preallocated Float32Array and calls this only when an FPS window closes,
 * so neither per-frame sampling nor percentile extraction allocates.
 */
export function sortFrameTimePrefix(frameTimes: Float32Array, count: number): void {
  const n = Math.max(0, Math.min(frameTimes.length, Math.floor(count)));
  for (let i = 1; i < n; i++) {
    const value = frameTimes[i]!;
    let j = i - 1;
    while (j >= 0 && frameTimes[j]! > value) {
      frameTimes[j + 1] = frameTimes[j]!;
      j--;
    }
    frameTimes[j + 1] = value;
  }
}

/** Nearest-rank percentile over an ascending prefix; returns 0 for no samples. */
export function percentileOfSortedPrefix(sorted: Float32Array, count: number, percentile: number): number {
  const n = Math.max(0, Math.min(sorted.length, Math.floor(count)));
  if (n <= 0) return 0;
  const p = Number.isFinite(percentile) ? Math.min(1, Math.max(0, percentile)) : 0;
  const rank = Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1));
  const value = sorted[rank];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
