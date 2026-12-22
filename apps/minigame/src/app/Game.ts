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
  type SquishPhysics,
} from '@squish-craft/physics-core';
import type { SkuManifest } from '@squish-craft/sku-schema';
import { DEFAULT_SKU_ID, getMainPackageSku } from '../config/mainCatalog';
import { PhysicsController } from '../physics/PhysicsController';
import { BagRenderer, type LocalPoint } from '../render/BagRenderer';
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
const MAX_FRAME_DT_SEC = 1 / 30;
const DEFAULT_FRAME_DT_SEC = 1 / 60;
const ADAPTIVE_MIN_SCALE = 0.65;
const ADAPTIVE_STEP = 0.15;
const ADAPTIVE_FPS_THRESHOLD = 52;

const perfHost = globalThis.performance;
const perfNow: () => number =
  perfHost && typeof perfHost.now === 'function' ? () => perfHost.now() : () => Date.now();

export interface GameDiagnostics extends StageDiagnostics {
  readonly target: string;
  readonly skuId: string;
  readonly capabilities: IPlatformBridge['capabilities'];
}

/**
 * Shared game shell for every target. rAF runs one pre-bound callback:
 * gesture state -> pure physics.step(dt) -> four-layer bag render.
 * Platform APIs reach this class only through IPlatformBridge.
 */
export class Game {
  readonly bridge: IPlatformBridge;
  readonly dispatcher = new GestureDispatcher();
  readonly metrics: RuntimeMetrics;
  readonly stageRenderer: StageRenderer;
  readonly manifest: SkuManifest;
  readonly physicsController: PhysicsController;
  readonly physics: SquishPhysics;
  readonly bagRenderer: BagRenderer;

  private readonly viewport: ViewportMetrics;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly singlePoint: LocalPoint = { x: 0, y: 0 };
  private readonly vectorPoint: LocalPoint = { x: 0, y: 0 };
  private animationHandle = 0;
  private running = false;
  private disposed = false;
  private lastFrameMs = 0;
  private fpsFrames = 0;
  private fpsElapsedMs = 0;
  private fpsWorstMs = 0;
  private stepMsAccum = 0;
  private stepMsWorst = 0;
  private qualityScale = 1;
  private slowWindows = 0;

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
    this.manifest = getMainPackageSku(DEFAULT_SKU_ID);
    this.physicsController = new PhysicsController(this.manifest);
    this.physics = this.physicsController.physics;
    this.bagRenderer = new BagRenderer(
      this.stageRenderer.renderer,
      bridge,
      this.manifest,
      this.physics,
    );
    this.metrics.shardsTotal = this.physics.shardCount;
    this.metrics.shardsDetached = this.physics.detachedCount;
    this.metrics.particleCount = this.physics.particleCount;
    this.metrics.gridColumns = this.physics.nx;
    this.metrics.gridRows = this.physics.ny;
    this.applyViewport(this.viewport);
    // Compile every material and validate the full compositing path at boot.
    this.renderOnce();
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
    this.stepMsAccum = 0;
    this.stepMsWorst = 0;
    this.animationHandle = this.bridge.requestAnimationFrame(this.frame);
  }

  pause(): void {
    if (!this.running) return;
    this.running = false;
    this.metrics.paused = true;
    this.bridge.cancelAnimationFrame(this.animationHandle);
    this.animationHandle = 0;
    this.clearInteraction();
  }

  resume(): void {
    if (this.disposed || this.running) return;
    this.start();
  }

  /** Re-soften the current SKU without rebuilding renderer resources. */
  resetSquish(): void {
    this.dispatcher.reset();
    this.physicsController.reset();
    this.metrics.activePointers = 0;
    this.metrics.lastGesture = GESTURE_LABELS[0]!;
    this.metrics.gesturePhase = 'idle';
    this.metrics.gestureValue = 0;
    this.metrics.gestureValueSecondary = 0;
    this.metrics.gestureDurationMs = 0;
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
    this.pause();
    this.disposed = true;
    for (let i = 0; i < this.unsubscribers.length; i++) this.unsubscribers[i]!();
    this.unsubscribers.length = 0;
    this.dispatcher.reset();
    this.bagRenderer.dispose();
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
    const dt = rawMs > 0 ? Math.min(rawMs / 1000, MAX_FRAME_DT_SEC) : DEFAULT_FRAME_DT_SEC;
    const physics = this.physics;

    this.physicsController.beforeStep(dt);
    const stepStart = perfNow();
    physics.step(dt);
    const stepMs = perfNow() - stepStart;
    metrics.physicsStepMs = stepMs;
    metrics.physicsSteps = physics.stepIndex;
    metrics.physicsVolumeError = physics.volumeError;
    metrics.shardsDetached = physics.detachedCount;

    this.renderOnce();
    metrics.frameCount++;
    metrics.activePointers = this.dispatcher.activePointerCount;

    if (rawMs > 0) {
      this.fpsFrames++;
      this.fpsElapsedMs += rawMs;
      this.stepMsAccum += stepMs;
      if (rawMs > this.fpsWorstMs) this.fpsWorstMs = rawMs;
      if (stepMs > this.stepMsWorst) this.stepMsWorst = stepMs;
      if (this.fpsElapsedMs >= FPS_SAMPLE_WINDOW_MS) {
        const measuredFps = (this.fpsFrames * 1000) / this.fpsElapsedMs;
        metrics.fps = measuredFps;
        metrics.frameMsAvg = this.fpsElapsedMs / this.fpsFrames;
        metrics.frameMsMax = this.fpsWorstMs;
        metrics.physicsStepMsAvg = this.stepMsAccum / this.fpsFrames;
        metrics.physicsStepMsMax = this.stepMsWorst;
        metrics.physicsMaxHeightDeviation = physics.getMaxHeightDeviation();
        if (measuredFps < ADAPTIVE_FPS_THRESHOLD) {
          this.slowWindows++;
          if (this.slowWindows >= 2 && this.qualityScale > ADAPTIVE_MIN_SCALE) {
            this.qualityScale = Math.max(ADAPTIVE_MIN_SCALE, this.qualityScale - ADAPTIVE_STEP);
            this.slowWindows = 0;
            this.applyViewport(this.viewport);
          }
        } else {
          this.slowWindows = 0;
        }
        this.fpsFrames = 0;
        this.fpsElapsedMs = 0;
        this.fpsWorstMs = 0;
        this.stepMsAccum = 0;
        this.stepMsWorst = 0;
      }
    }
    this.animationHandle = this.bridge.requestAnimationFrame(this.frame);
  };

  private renderOnce(): void {
    const renderer = this.stageRenderer.renderer;
    this.bagRenderer.render(renderer, this.stageRenderer.stage.scene, this.stageRenderer.stage.camera);
    const info = renderer.info.render;
    this.metrics.drawCalls = info.calls;
    this.metrics.triangles = info.triangles;
  }

  private clearInteraction(): void {
    this.dispatcher.reset();
    this.physicsController.clearInputs();
    this.metrics.activePointers = 0;
  }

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
    if (event.phase === 'end' || event.phase === 'cancel') {
      this.physicsController.applySingle(event.phase, 0, 0, 0, 0);
      return;
    }
    this.bagRenderer.screenToLocal(event.x, event.y, this.singlePoint);
    this.bagRenderer.screenVectorToLocal(event.vx, event.vy, this.vectorPoint);
    this.physicsController.applySingle(
      event.phase,
      this.singlePoint.x,
      this.singlePoint.y,
      this.vectorPoint.x,
      this.vectorPoint.y,
    );
  };

  private readonly handlePinch = (event: PinchGestureEvent): void => {
    const metrics = this.metrics;
    metrics.lastGesture = GESTURE_LABELS[event.phase === 'start' ? GESTURE_PINCH_START : event.phase === 'move' ? GESTURE_PINCH_MOVE : event.phase === 'end' ? GESTURE_PINCH_END : GESTURE_PINCH_CANCEL]!;
    metrics.gesturePhase = event.phase;
    metrics.gestureValue = event.scale;
    metrics.gestureValueSecondary = event.velocity;
    metrics.gestureDurationMs = event.durationMs;
    if (event.phase === 'end' || event.phase === 'cancel') {
      this.physicsController.applyPinch(event.phase, 0, 0, 0, 0, 0, 1, 0);
      return;
    }
    this.bagRenderer.screenToLocal(event.centerX, event.centerY, this.singlePoint);
    this.bagRenderer.screenVectorToLocal(event.axisX, event.axisY, this.vectorPoint);
    const axisVectorLength = Math.hypot(this.vectorPoint.x, this.vectorPoint.y);
    const axisX = axisVectorLength > 1e-6 ? this.vectorPoint.x / axisVectorLength : 1;
    const axisY = axisVectorLength > 1e-6 ? this.vectorPoint.y / axisVectorLength : 0;
    this.physicsController.applyPinch(
      event.phase,
      this.singlePoint.x,
      this.singlePoint.y,
      event.distance * axisVectorLength,
      event.velocity * axisVectorLength,
      -event.rotation,
      axisX,
      axisY,
    );
  };

  private readonly handleResize = (viewport: ViewportMetrics): void => {
    this.applyViewport(viewport);
  };

  private readonly handleVisibility = (state: VisibilityState): void => {
    this.metrics.visibility = state;
    if (state === 'hide') {
      this.pause();
    } else if (!this.disposed) {
      this.resume();
    }
  };

  private applyViewport(viewport: ViewportMetrics): void {
    const metrics = this.metrics;
    const baseRatio = Math.min(MAX_PIXEL_RATIO, Math.max(1, viewport.pixelRatio));
    const ratio = Math.max(1, baseRatio * this.qualityScale);
    metrics.width = viewport.width;
    metrics.height = viewport.height;
    this.stageRenderer.applySize(viewport.width, viewport.height, ratio);
    const canvas = this.stageRenderer.renderer.domElement;
    metrics.drawingBufferWidth = canvas.width;
    metrics.drawingBufferHeight = canvas.height;
    metrics.pixelRatio = this.stageRenderer.renderer.getPixelRatio();
    this.bagRenderer.resize(canvas.width, canvas.height);
  }
}
