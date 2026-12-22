import type {
  IPlatformBridge,
  PointerInput,
  SubpackageProgressListener,
  ViewportMetrics,
  VisibilityState,
} from '@squish-craft/platform-adapters';
import {
  GestureDispatcher,
  type PinchGestureEvent,
  type SingleGestureEvent,
} from '@squish-craft/physics-core';
import { DEFAULT_SKU_ID } from '../config/mainCatalog';
import { StageRenderer, type StageDiagnostics } from '../render/WoodStage';
import {
  createRuntimeMetrics,
  GESTURE_LABELS,
  GESTURE_PINCH_CANCEL,
  GESTURE_PINCH_END,
  GESTURE_PINCH_MOVE,
  GESTURE_PINCH_START,
  GESTURE_SINGLE_CANCEL,
  GESTURE_SINGLE_END,
  GESTURE_SINGLE_MOVE,
  GESTURE_SINGLE_START,
  type RuntimeMetrics,
} from './metrics';

const FPS_SAMPLE_WINDOW_MS = 500;
const MAX_PIXEL_RATIO = 2;

export interface GameDiagnostics extends StageDiagnostics {
  readonly target: string;
  readonly skuId: string;
  readonly capabilities: IPlatformBridge['capabilities'];
}

/**
 * Shared game shell. Its hot path is a single pre-bound rAF callback that
 * renders the procedural stage and updates numeric telemetry in place.
 * Platform calls go exclusively through IPlatformBridge.
 */
export class Game {
  readonly bridge: IPlatformBridge;
  readonly dispatcher = new GestureDispatcher();
  readonly metrics: RuntimeMetrics;
  readonly stageRenderer: StageRenderer;

  private readonly viewport: ViewportMetrics;
  private readonly unsubscribers: Array<() => void> = [];
  private animationHandle = 0;
  private running = false;
  private disposed = false;
  private lastFrameMs = 0;
  private fpsFrames = 0;
  private fpsElapsedMs = 0;
  private fpsWorstMs = 0;

  constructor(bridge: IPlatformBridge) {
    this.bridge = bridge;
    const canvas = bridge.createCanvas({ fullscreen: true });
    this.viewport = bridge.getViewport();
    this.stageRenderer = new StageRenderer({
      canvas,
      width: this.viewport.width,
      height: this.viewport.height,
      pixelRatio: Math.min(MAX_PIXEL_RATIO, Math.max(1, this.viewport.pixelRatio)),
    });
    const diagnostics = this.stageRenderer.diagnostics();
    this.metrics = createRuntimeMetrics(
      bridge.target,
      DEFAULT_SKU_ID,
      diagnostics.renderer,
      diagnostics.maxTextureSize,
    );
    this.applyViewport(this.viewport);
    this.unsubscribers.push(
      bridge.onResize(this.handleResize),
      bridge.onVisibilityChange(this.handleVisibility),
      bridge.bindPointerInput(this.handlePointer),
      this.dispatcher.onSingle(this.handleSingle),
      this.dispatcher.onPinch(this.handlePinch),
    );
  }

  get isRunning(): boolean {
    return this.running;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  start(): void {
    if (this.disposed || this.running) return;
    this.running = true;
    this.metrics.paused = false;
    this.lastFrameMs = 0;
    this.fpsFrames = 0;
    this.fpsElapsedMs = 0;
    this.fpsWorstMs = 0;
    this.animationHandle = this.bridge.requestAnimationFrame(this.frame);
  }

  pause(): void {
    if (!this.running) return;
    this.running = false;
    this.metrics.paused = true;
    this.bridge.cancelAnimationFrame(this.animationHandle);
    this.animationHandle = 0;
  }

  resume(): void {
    if (this.disposed || this.running) return;
    this.start();
  }

  diagnostics(): GameDiagnostics {
    return {
      ...this.stageRenderer.diagnostics(),
      target: this.bridge.target,
      skuId: this.metrics.skuId,
      capabilities: this.bridge.capabilities,
    };
  }

  /** Mirrors the small set of route signals the boot layer needs for subpackages. */
  loadSubpackage(name: string, onProgress?: SubpackageProgressListener): Promise<void> {
    return this.bridge.loadSubpackage(name, onProgress);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pause();
    for (let i = 0; i < this.unsubscribers.length; i++) this.unsubscribers[i]!();
    this.unsubscribers.length = 0;
    this.dispatcher.reset();
    this.stageRenderer.dispose();
    this.metrics.disposed = true;
    this.metrics.activePointers = 0;
  }

  // Arrow-function fields are bound once per Game, never per animation frame.
  private readonly frame = (timestampMs: number): void => {
    if (this.disposed || !this.running) return;
    const now = typeof timestampMs === 'number' ? timestampMs : Date.now();
    const rawMs = this.lastFrameMs > 0 ? now - this.lastFrameMs : 0;
    this.lastFrameMs = now;
    const metrics = this.metrics;

    // M0 has no soft-body solver yet; physics.step(dt) will be wired here.
    // Everything below is telemetry-in-place plus the single wood-stage draw.
    this.stageRenderer.render();
    const info = this.stageRenderer.renderer.info.render;
    metrics.drawCalls = info.calls;
    metrics.triangles = info.triangles;
    metrics.frameCount++;
    metrics.activePointers = this.dispatcher.activePointerCount;

    if (rawMs > 0) {
      this.fpsFrames++;
      this.fpsElapsedMs += rawMs;
      if (rawMs > this.fpsWorstMs) this.fpsWorstMs = rawMs;
      if (this.fpsElapsedMs >= FPS_SAMPLE_WINDOW_MS) {
        metrics.fps = (this.fpsFrames * 1000) / this.fpsElapsedMs;
        metrics.frameMsAvg = this.fpsElapsedMs / this.fpsFrames;
        metrics.frameMsMax = this.fpsWorstMs;
        this.fpsFrames = 0;
        this.fpsElapsedMs = 0;
        this.fpsWorstMs = 0;
      }
    }
    this.animationHandle = this.bridge.requestAnimationFrame(this.frame);
  };

  private readonly handlePointer = (sample: PointerInput): void => {
    this.dispatcher.handle(sample);
    this.metrics.activePointers = this.dispatcher.activePointerCount;
  };

  private readonly handleSingle = (event: SingleGestureEvent): void => {
    const metrics = this.metrics;
    metrics.lastGesture = GESTURE_LABELS[event.phase === 'start' ? GESTURE_SINGLE_START : event.phase === 'move' ? GESTURE_SINGLE_MOVE : event.phase === 'end' ? GESTURE_SINGLE_END : GESTURE_SINGLE_CANCEL]!;
    metrics.gesturePhase = event.phase;
    metrics.gestureValue = event.vx;
    metrics.gestureValueSecondary = event.vy;
    metrics.gestureDurationMs = event.durationMs;
  };

  private readonly handlePinch = (event: PinchGestureEvent): void => {
    const metrics = this.metrics;
    metrics.lastGesture = GESTURE_LABELS[event.phase === 'start' ? GESTURE_PINCH_START : event.phase === 'move' ? GESTURE_PINCH_MOVE : event.phase === 'end' ? GESTURE_PINCH_END : GESTURE_PINCH_CANCEL]!;
    metrics.gesturePhase = event.phase;
    metrics.gestureValue = event.scale;
    metrics.gestureValueSecondary = event.velocity;
    metrics.gestureDurationMs = event.durationMs;
  };

  private readonly handleResize = (viewport: ViewportMetrics): void => {
    this.applyViewport(viewport);
  };

  private readonly handleVisibility = (state: VisibilityState): void => {
    this.metrics.visibility = state;
    if (state === 'hide') {
      this.pause();
      this.dispatcher.reset();
      this.metrics.activePointers = 0;
    } else if (!this.disposed) {
      this.resume();
    }
  };

  private applyViewport(viewport: ViewportMetrics): void {
    const metrics = this.metrics;
    metrics.width = viewport.width;
    metrics.height = viewport.height;
    metrics.pixelRatio = Math.min(MAX_PIXEL_RATIO, Math.max(1, viewport.pixelRatio));
    this.stageRenderer.applySize(viewport.width, viewport.height, viewport.pixelRatio);
    metrics.drawingBufferWidth = this.stageRenderer.renderer.domElement.width;
    metrics.drawingBufferHeight = this.stageRenderer.renderer.domElement.height;
    metrics.pixelRatio = this.stageRenderer.renderer.getPixelRatio();
    const info = this.stageRenderer.renderer.info.render;
    metrics.drawCalls = info.calls;
    metrics.triangles = info.triangles;
  }
}
