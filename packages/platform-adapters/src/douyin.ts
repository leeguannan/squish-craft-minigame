import type {
  AdPlacement,
  AudioInterruptionListener,
  BridgeCreateOptions,
  CanvasOptions,
  CanvasSurface,
  FrameCallback,
  GameRecorderBridge,
  HapticStrength,
  IPlatformBridge,
  InterstitialAdResult,
  PlatformAdsConfig,
  PlatformCapabilities,
  PlatformTarget,
  PointerInputListener,
  PointerPhase,
  ResizeListener,
  RewardedAdResult,
  SharePayload,
  SubpackageProgressListener,
  ViewportMetrics,
  VisibilityListener,
} from './bridge';
import { normalizeMenuButtonRect } from './bridge';

export interface TtCanvasLike {
  width: number;
  height: number;
  getContext(contextId: string, options?: unknown): unknown;
}

export interface TtTouchLike { readonly identifier: number; readonly clientX: number; readonly clientY: number; }
export interface TtTouchEventLike {
  readonly changedTouches?: readonly TtTouchLike[];
  readonly touches?: readonly TtTouchLike[];
  readonly timeStamp?: number;
}
export interface TtWindowInfoLike {
  readonly windowWidth: number;
  readonly windowHeight: number;
  readonly pixelRatio: number;
  readonly statusBarHeight?: number;
  readonly safeArea?: { readonly top: number; readonly bottom: number };
}
export interface TtAdLike {
  show?(): Promise<void> | void;
  load?(): Promise<void> | void;
  onClose?(callback: (result?: { readonly isEnded?: boolean }) => void): void;
  offClose?(callback: (result?: { readonly isEnded?: boolean }) => void): void;
  onError?(callback: (error: unknown) => void): void;
  offError?(callback: (error: unknown) => void): void;
}
export interface TtRecorderLike {
  start?(options: { readonly duration: number }): void;
  stop?(): void;
  onStop?(callback: (result?: { readonly videoPath?: string; readonly tempFilePath?: string }) => void): void;
  offStop?(callback: (result?: Record<string, unknown>) => void): void;
}
export interface TtRuntimeLike {
  createCanvas?(): TtCanvasLike;
  getWindowInfo?(): TtWindowInfoLike;
  getSystemInfoSync?(): TtWindowInfoLike;
  getMenuButtonBoundingClientRect?(): {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  createWebAudioContext?(): unknown;
  createInnerAudioContext?(): unknown;
  vibrateShort?(options: { readonly type?: HapticStrength } | HapticStrength): void;
  onShow?(callback: () => void): void;
  offShow?(callback: () => void): void;
  onHide?(callback: () => void): void;
  offHide?(callback: () => void): void;
  onAudioInterruptionBegin?(callback: () => void): void;
  offAudioInterruptionBegin?(callback: () => void): void;
  onAudioInterruptionEnd?(callback: () => void): void;
  offAudioInterruptionEnd?(callback: () => void): void;
  onWindowResize?(callback: (result: TtWindowInfoLike) => void): void;
  offWindowResize?(callback: (result: TtWindowInfoLike) => void): void;
  onTouchStart?(callback: (event: TtTouchEventLike) => void): void;
  onTouchMove?(callback: (event: TtTouchEventLike) => void): void;
  onTouchEnd?(callback: (event: TtTouchEventLike) => void): void;
  onTouchCancel?(callback: (event: TtTouchEventLike) => void): void;
  offTouchStart?(callback: (event: TtTouchEventLike) => void): void;
  offTouchMove?(callback: (event: TtTouchEventLike) => void): void;
  offTouchEnd?(callback: (event: TtTouchEventLike) => void): void;
  offTouchCancel?(callback: (event: TtTouchEventLike) => void): void;
  loadSubpackage?(options: {
    readonly name: string;
    readonly success?: () => void;
    readonly fail?: (error: unknown) => void;
  }): { onProgressUpdate?(callback: (result: { readonly progress: number }) => void): void } | void;
  shareAppMessage?(options: Record<string, unknown>): void;
  getGameRecorderManager?(): TtRecorderLike;
  getFileSystemManager?(): {
    readFile?(options: {
      readonly filePath: string;
      readonly encoding: string;
      readonly success: (result: { readonly data: unknown }) => void;
      readonly fail: (error: unknown) => void;
    }): void;
  };
  getStorageSync?(key: string): unknown;
  setStorageSync?(key: string, value: string): void;
  createRewardedVideoAd?(options: { readonly adUnitId: string }): TtAdLike;
  createInterstitialAd?(options: { readonly adUnitId: string }): TtAdLike;
}

type TtScope = {
  tt?: TtRuntimeLike;
  requestAnimationFrame?: (callback: FrameCallback) => number;
  cancelAnimationFrame?: (handle: number) => void;
  setTimeout?: (callback: () => void, delayMs: number) => number;
  clearTimeout?: (handle: number) => void;
  performance?: { now(): number };
};

interface MutablePointerSample { pointerId: number; phase: PointerPhase; x: number; y: number; timeMs: number; }

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'errMsg' in error) return String((error as { errMsg: unknown }).errMsg);
  return String(error);
}

/** Douyin Mini Game adapter: the only module in the tt build that touches `tt.*`. */
export class DouyinBridge implements IPlatformBridge {
  readonly target: PlatformTarget = 'tt';
  readonly capabilities: PlatformCapabilities;
  private readonly host: TtRuntimeLike;
  private readonly scope: TtScope;
  private readonly ads: PlatformAdsConfig;
  private readonly sample: MutablePointerSample = { pointerId: -1, phase: 'down', x: 0, y: 0, timeMs: 0 };
  private readonly rewardedAds = new Map<string, TtAdLike>();
  private interstitialAd: TtAdLike | null = null;
  private primaryCanvas: TtCanvasLike | null = null;
  private recorder: GameRecorderBridge | null = null;
  private viewWidth = 375;
  private viewHeight = 667;

  constructor(options: BridgeCreateOptions = {}) {
    this.scope = (options.global as TtScope | undefined) ?? (globalThis as unknown as TtScope);
    const host = (options.host as TtRuntimeLike | undefined) ?? this.scope.tt;
    if (!host || typeof host !== 'object') throw new Error('DouyinBridge requires the tt runtime (global tt or options.host)');
    this.host = host;
    this.ads = options.ads ?? {};
    this.capabilities = Object.freeze({
      webgl2: typeof host.createCanvas === 'function',
      webaudio: typeof host.createWebAudioContext === 'function',
      audioFallback: typeof host.createInnerAudioContext === 'function',
      vibration: typeof host.vibrateShort === 'function',
      rewardedAd: typeof host.createRewardedVideoAd === 'function',
      gameRecorder: typeof host.getGameRecorderManager === 'function',
      subpackages: typeof host.loadSubpackage === 'function',
      share: typeof host.shareAppMessage === 'function',
      safeArea: typeof host.getWindowInfo === 'function' || typeof host.getSystemInfoSync === 'function',
    });
    this.readViewport();
  }

  createCanvas(options: CanvasOptions = {}): CanvasSurface {
    if (typeof this.host.createCanvas !== 'function') throw new Error('tt.createCanvas is unavailable in this runtime');
    const wantsPrimary = options.fullscreen !== false;
    let canvas: TtCanvasLike;
    if (wantsPrimary && this.primaryCanvas) canvas = this.primaryCanvas;
    else {
      canvas = this.host.createCanvas();
      if (
        typeof canvas !== 'object' || canvas === null || typeof canvas.getContext !== 'function'
      ) throw new Error('tt.createCanvas did not return a canvas with getContext()');
      if (wantsPrimary) {
        this.primaryCanvas = canvas;
        canvas.width = Math.max(1, Math.round(this.viewWidth * this.getPixelRatio()));
        canvas.height = Math.max(1, Math.round(this.viewHeight * this.getPixelRatio()));
      }
    }
    return {
      native: canvas,
      get width() { return canvas.width; },
      get height() { return canvas.height; },
    };
  }

  getViewport(): ViewportMetrics { return this.readViewport(); }

  createAudioContext(): unknown | null {
    try {
      const creator = this.host.createWebAudioContext;
      if (typeof creator !== 'function') return null;
      return creator.call(this.host);
    } catch {
      return null;
    }
  }

  vibrate(strength: HapticStrength): boolean { return this.vibrateShort(strength); }

  vibrateShort(strength: HapticStrength): boolean {
    if (typeof this.host.vibrateShort !== 'function') return false;
    try {
      this.host.vibrateShort({ type: strength });
      return true;
    } catch {
      return false;
    }
  }

  onAudioInterruption(listener: AudioInterruptionListener): () => void {
    const host = this.host;
    const onBegin = (): void => listener(true);
    const onEnd = (): void => listener(false);
    if (typeof host.onAudioInterruptionBegin === 'function') host.onAudioInterruptionBegin(onBegin);
    if (typeof host.onAudioInterruptionEnd === 'function') host.onAudioInterruptionEnd(onEnd);
    return () => {
      if (typeof host.offAudioInterruptionBegin === 'function') host.offAudioInterruptionBegin(onBegin);
      if (typeof host.offAudioInterruptionEnd === 'function') host.offAudioInterruptionEnd(onEnd);
    };
  }

  requestAnimationFrame(callback: FrameCallback): number {
    const scope = this.scope;
    if (typeof scope.requestAnimationFrame === 'function') return scope.requestAnimationFrame.call(scope, callback);
    if (typeof scope.setTimeout === 'function') return scope.setTimeout(() => callback(Date.now()), 16);
    return Number(globalThis.setTimeout(() => callback(Date.now()), 16));
  }

  cancelAnimationFrame(handle: number): void {
    const scope = this.scope;
    if (typeof scope.cancelAnimationFrame === 'function') { scope.cancelAnimationFrame.call(scope, handle); return; }
    if (typeof scope.clearTimeout === 'function') { scope.clearTimeout.call(scope, handle); return; }
    clearTimeout(handle);
  }

  onResize(listener: ResizeListener): () => void {
    const host = this.host;
    if (typeof host.onWindowResize !== 'function') return () => undefined;
    const onResize = (): void => listener(this.readViewport());
    host.onWindowResize(onResize);
    return () => { if (typeof host.offWindowResize === 'function') host.offWindowResize(onResize); };
  }

  onVisibilityChange(listener: VisibilityListener): () => void {
    const host = this.host;
    const onShow = (): void => listener('show');
    const onHide = (): void => listener('hide');
    if (typeof host.onShow === 'function') host.onShow(onShow);
    if (typeof host.onHide === 'function') host.onHide(onHide);
    return () => {
      if (typeof host.offShow === 'function') host.offShow(onShow);
      if (typeof host.offHide === 'function') host.offHide(onHide);
    };
  }

  bindPointerInput(listener: PointerInputListener): () => void {
    const host = this.host;
    const sample = this.sample;
    const dispatch = (phase: PointerPhase, event: TtTouchEventLike): void => {
      const changed = event.changedTouches;
      if (!changed) return;
      const width = this.viewWidth > 0 ? this.viewWidth : 1;
      const height = this.viewHeight > 0 ? this.viewHeight : 1;
      const timeMs = typeof event.timeStamp === 'number' ? event.timeStamp : Date.now();
      for (let i = 0; i < changed.length; i++) {
        const touch = changed[i];
        if (!touch) continue;
        sample.pointerId = touch.identifier;
        sample.phase = phase;
        sample.x = touch.clientX / width;
        sample.y = touch.clientY / height;
        sample.timeMs = timeMs;
        listener(sample);
      }
    };
    const onStart = (event: TtTouchEventLike): void => dispatch('down', event);
    const onMove = (event: TtTouchEventLike): void => dispatch('move', event);
    const onEnd = (event: TtTouchEventLike): void => dispatch('up', event);
    const onCancel = (event: TtTouchEventLike): void => dispatch('cancel', event);
    if (typeof host.onTouchStart === 'function') host.onTouchStart(onStart);
    if (typeof host.onTouchMove === 'function') host.onTouchMove(onMove);
    if (typeof host.onTouchEnd === 'function') host.onTouchEnd(onEnd);
    if (typeof host.onTouchCancel === 'function') host.onTouchCancel(onCancel);
    return () => {
      if (typeof host.offTouchStart === 'function') host.offTouchStart(onStart);
      if (typeof host.offTouchMove === 'function') host.offTouchMove(onMove);
      if (typeof host.offTouchEnd === 'function') host.offTouchEnd(onEnd);
      if (typeof host.offTouchCancel === 'function') host.offTouchCancel(onCancel);
    };
  }

  loadSubpackage(name: string, onProgress?: SubpackageProgressListener): Promise<void> {
    const host = this.host;
    if (typeof host.loadSubpackage !== 'function') return Promise.reject(new Error('tt.loadSubpackage is unavailable in this runtime'));
    return new Promise<void>((resolve, reject) => {
      try {
        const task = host.loadSubpackage!({
          name,
          success: () => resolve(),
          fail: (error: unknown) => reject(new Error(`tt.loadSubpackage("${name}") failed: ${formatError(error)}`)),
        });
        if (onProgress && task && typeof task === 'object' && typeof task.onProgressUpdate === 'function') {
          task.onProgressUpdate((result) => onProgress(result.progress));
        }
      } catch (error) {
        reject(new Error(`tt.loadSubpackage("${name}") threw: ${formatError(error)}`));
      }
    });
  }

  share(payload: SharePayload): Promise<boolean> {
    const host = this.host;
    if (typeof host.shareAppMessage !== 'function') return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const options: Record<string, unknown> = {
        title: payload.title,
        success: () => resolve(true),
        fail: () => resolve(false),
      };
      if (payload.query !== undefined) options.query = payload.query;
      if (payload.imageUrl !== undefined) options.imageUrl = payload.imageUrl;
      if (payload.videoPath !== undefined) {
        options.channel = 'video';
        options.extra = { videoPath: payload.videoPath, videoTopics: payload.videoTopics ?? ['捏捏工坊'] };
      }
      try { host.shareAppMessage!(options); } catch { resolve(false); }
    });
  }

  getRecorder(): GameRecorderBridge | null {
    if (typeof this.host.getGameRecorderManager !== 'function') return null;
    if (this.recorder) return this.recorder;
    let manager: TtRecorderLike;
    try { manager = this.host.getGameRecorderManager(); } catch { return null; }
    this.recorder = {
      available: true,
      start: (options) => { manager.start?.({ duration: Math.max(3, Math.min(300, Math.round(options.durationSec))) }); },
      stop: () => { manager.stop?.(); },
      onStop: (listener) => {
        const callback = (result?: { readonly videoPath?: string; readonly tempFilePath?: string }): void => {
          listener(result?.videoPath ?? result?.tempFilePath ?? '');
        };
        manager.onStop?.(callback);
        return () => { try { manager.offStop?.(callback as (result?: Record<string, unknown>) => void); } catch { /* ignore */ } };
      },
    };
    return this.recorder;
  }

  readStorage(key: string): string | null {
    if (typeof this.host.getStorageSync !== 'function') return null;
    try {
      const value = this.host.getStorageSync(key);
      return typeof value === 'string' ? value : null;
    } catch { return null; }
  }

  writeStorage(key: string, value: string): void {
    if (typeof this.host.setStorageSync !== 'function') return;
    try { this.host.setStorageSync(key, value); } catch { /* ignore */ }
  }

  readSubpackageFile(entry: string): Promise<string> {
    const fs = typeof this.host.getFileSystemManager === 'function' ? this.host.getFileSystemManager() : undefined;
    if (!fs || typeof fs.readFile !== 'function') return Promise.reject(new Error('tt file system is unavailable'));
    return new Promise<string>((resolve, reject) => {
      try {
        fs.readFile!({
          filePath: entry,
          encoding: 'utf8',
          success: (result) => resolve(typeof result.data === 'string' ? result.data : String(result.data)),
          fail: (error) => reject(new Error(`tt readFile("${entry}") failed: ${formatError(error)}`)),
        });
      } catch (error) { reject(new Error(`tt readFile("${entry}") threw: ${formatError(error)}`)); }
    });
  }

  showRewardedAd(_placement: AdPlacement): Promise<RewardedAdResult> {
    const host = this.host;
    const adUnitId = this.ads.rewardedAdUnitId;
    if (typeof host.createRewardedVideoAd !== 'function' || !adUnitId) {
      return Promise.resolve({ completed: false, simulated: false, reason: 'not_supported' });
    }
    let ad = this.rewardedAds.get(adUnitId);
    if (!ad) {
      try { ad = host.createRewardedVideoAd({ adUnitId }); this.rewardedAds.set(adUnitId, ad); }
      catch { return Promise.resolve({ completed: false, simulated: false, reason: 'error' }); }
    }
    const instance = ad;
    return new Promise<RewardedAdResult>((resolve) => {
      let settled = false;
      const onClose = (result?: { readonly isEnded?: boolean }): void => {
        if (settled) return;
        settled = true;
        cleanup();
        const ended = result === undefined || result.isEnded === true;
        resolve(ended ? { completed: true, simulated: false, reason: 'watched' } : { completed: false, simulated: false, reason: 'skipped' });
      };
      const onError = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ completed: false, simulated: false, reason: 'error' });
      };
      const cleanup = (): void => {
        try { instance.offClose?.(onClose); } catch { /* ignore */ }
        try { instance.offError?.(onError); } catch { /* ignore */ }
      };
      try {
        instance.onClose?.(onClose);
        instance.onError?.(onError);
        Promise.resolve(instance.show?.()).catch(() => {
          if (typeof instance.load !== 'function') throw new Error('no ad load fallback');
          return Promise.resolve(instance.load!()).then(() => { instance.show?.(); });
        }).catch(onError);
      } catch { onError(); }
    });
  }

  showInterstitialAd(): Promise<InterstitialAdResult> {
    const host = this.host;
    const adUnitId = this.ads.interstitialAdUnitId;
    if (typeof host.createInterstitialAd !== 'function' || !adUnitId) {
      return Promise.resolve({ shown: false, simulated: false, reason: 'not_supported' });
    }
    if (!this.interstitialAd) {
      try { this.interstitialAd = host.createInterstitialAd({ adUnitId }); }
      catch { return Promise.resolve({ shown: false, simulated: false, reason: 'error' }); }
    }
    const ad = this.interstitialAd;
    return Promise.resolve(ad.show?.()).then(
      () => ({ shown: true, simulated: false, reason: 'shown' as const }),
      () => {
        if (typeof ad.load !== 'function') return { shown: false, simulated: false, reason: 'no_fill' as const };
        return Promise.resolve(ad.load()).then(
          () => Promise.resolve(ad.show?.()).then(
            () => ({ shown: true, simulated: false, reason: 'shown' as const }),
            () => ({ shown: false, simulated: false, reason: 'no_fill' as const }),
          ),
          () => ({ shown: false, simulated: false, reason: 'no_fill' as const }),
        );
      },
    );
  }

  private getPixelRatio(): number {
    const info = this.readWindowInfo();
    return info?.pixelRatio && info.pixelRatio > 0 ? info.pixelRatio : 1;
  }

  private readWindowInfo(): TtWindowInfoLike | undefined {
    try {
      if (typeof this.host.getWindowInfo === 'function') return this.host.getWindowInfo();
      if (typeof this.host.getSystemInfoSync === 'function') return this.host.getSystemInfoSync();
    } catch { /* ignore */ }
    return undefined;
  }

  private readViewport(): ViewportMetrics {
    const info = this.readWindowInfo();
    const width = info?.windowWidth && info.windowWidth > 0 ? info.windowWidth : 375;
    const height = info?.windowHeight && info.windowHeight > 0 ? info.windowHeight : 667;
    const pixelRatio = info?.pixelRatio && info.pixelRatio > 0 ? info.pixelRatio : 1;
    const safeTop = info?.safeArea ? info.safeArea.top : (info?.statusBarHeight ?? 0);
    const safeBottom = info?.safeArea ? Math.max(0, height - info.safeArea.bottom) : 0;
    this.viewWidth = width;
    this.viewHeight = height;
    let menuButtonRect: ViewportMetrics['menuButtonRect'];
    if (typeof this.host.getMenuButtonBoundingClientRect === 'function') {
      try {
        menuButtonRect = normalizeMenuButtonRect(this.host.getMenuButtonBoundingClientRect(), width, height);
      } catch {
        menuButtonRect = undefined;
      }
    }
    return {
      width,
      height,
      pixelRatio,
      safeAreaTop: Math.max(0, safeTop),
      safeAreaBottom: safeBottom,
      ...(menuButtonRect ? { menuButtonRect } : {}),
    };
  }
}

export { DouyinBridge as TtBridge };
