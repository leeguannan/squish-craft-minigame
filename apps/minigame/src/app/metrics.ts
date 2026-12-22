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
  readonly skuId: string;
  readonly renderer: string;
  readonly maxTextureSize: number;
  fps: number;
  frameMsAvg: number;
  frameMsMax: number;
  frameCount: number;
  drawCalls: number;
  triangles: number;
  width: number;
  height: number;
  pixelRatio: number;
  drawingBufferWidth: number;
  drawingBufferHeight: number;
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
    frameCount: 0,
    drawCalls: 0,
    triangles: 0,
    width: 0,
    height: 0,
    pixelRatio: 1,
    drawingBufferWidth: 0,
    drawingBufferHeight: 0,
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
