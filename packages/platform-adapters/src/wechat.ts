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
  RewardedAdResult,
  PlatformTarget,
  PointerInputListener,
  PointerPhase,
  ResizeListener,
  SharePayload,
  SubpackageProgressListener,
  ViewportMetrics,
  VisibilityListener,
} from './bridge';
import { normalizeMenuButtonRect } from './bridge';

/** Structural subset of the WeChat Mini Game `wx` namespace used in M0. */
export interface WxTouchLike {
  readonly identifier: number;
  readonly clientX: number;
  readonly clientY: number;
}

export interface WxTouchEventLike {
  readonly changedTouches?: readonly WxTouchLike[];
  readonly touches?: readonly WxTouchLike[];
  readonly timeStamp?: number;
}

export interface WxCanvasLike {
  width: number;
  height: number;
  getContext(contextId: string, options?: unknown): unknown;
  toDataURL?(type?: string): string;
}

export interface WxSafeAreaLike {
  readonly top: number;
  readonly bottom: number;
}

export interface WxWindowInfoLike {
  readonly windowWidth: number;
  readonly windowHeight: number;
  readonly pixelRatio: number;
  readonly statusBarHeight?: number;
  readonly safeArea?: WxSafeAreaLike;
}

export interface WxSubpackageProgress {
  readonly progress: number;
}

export interface WxLoadSubpackageTaskLike {
  onProgressUpdate?(callback: (result: WxSubpackageProgress) => void): void;
}

export interface WxVibrateOptions {
  readonly type: HapticStrength;
}

export interface WxLoadSubpackageOptions {
  readonly name: string;
  readonly success?: () => void;
  readonly fail?: (error: unknown) => void;
  readonly complete?: () => void;
}

export interface WxShareOptions {
  readonly title: string;
  readonly query?: string;
  readonly imageUrl?: string;
  readonly success?: () => void;
  readonly fail?: (error?: unknown) => void;
  readonly complete?: () => void;
}

/** Test/embedding host seam. Real builds receive the global `wx` object. */
export interface WxReadFileResult {
  readonly data: unknown;
}

export interface WxFileSystemManagerLike {
  readFile?(options: {
    readonly filePath: string;
    readonly encoding: string;
    readonly success: (result: WxReadFileResult) => void;
    readonly fail: (error: unknown) => void;
  }): void;
}

export interface WxAdLike {
  show?(): Promise<void> | void;
  load?(): Promise<void> | void;
  onClose?(callback: (result?: { readonly isEnded?: boolean }) => void): void;
  offClose?(callback: (result?: { readonly isEnded?: boolean }) => void): void;
  onError?(callback: (error: unknown) => void): void;
  offError?(callback: (error: unknown) => void): void;
}

export interface WxRuntimeLike {
  getStorageSync?(key: string): unknown;
  setStorageSync?(key: string, value: string): void;
  getFileSystemManager?(): WxFileSystemManagerLike;
  createCanvas?(): WxCanvasLike;
  getWindowInfo?(): WxWindowInfoLike;
  getSystemInfoSync?(): WxWindowInfoLike;
  getMenuButtonBoundingClientRect?(): {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  createWebAudioContext?(): unknown;
  createInnerAudioContext?(): unknown;
  vibrateShort?(options: WxVibrateOptions): void;
  onShow?(callback: () => void): void;
  offShow?(callback: () => void): void;
  onHide?(callback: () => void): void;
  offHide?(callback: () => void): void;
  onAudioInterruptionBegin?(callback: () => void): void;
  offAudioInterruptionBegin?(callback: () => void): void;
  onAudioInterruptionEnd?(callback: () => void): void;
  offAudioInterruptionEnd?(callback: () => void): void;
  onWindowResize?(callback: (result: WxWindowInfoLike) => void): void;
  offWindowResize?(callback: (result: WxWindowInfoLike) => void): void;
  onTouchStart?(callback: (event: WxTouchEventLike) => void): void;
  onTouchMove?(callback: (event: WxTouchEventLike) => void): void;
  onTouchEnd?(callback: (event: WxTouchEventLike) => void): void;
  onTouchCancel?(callback: (event: WxTouchEventLike) => void): void;
  offTouchStart?(callback: (event: WxTouchEventLike) => void): void;
  offTouchMove?(callback: (event: WxTouchEventLike) => void): void;
  offTouchEnd?(callback: (event: WxTouchEventLike) => void): void;
  offTouchCancel?(callback: (event: WxTouchEventLike) => void): void;
  loadSubpackage?(options: WxLoadSubpackageOptions): WxLoadSubpackageTaskLike | void;
  shareAppMessage?(options: WxShareOptions): void;
  createRewardedVideoAd?(options: { readonly adUnitId: string }): WxAdLike;
  createInterstitialAd?(options: { readonly adUnitId: string }): WxAdLike;
  getGameRecorderManager?(): unknown;
}

interface MutablePointerSample {
  pointerId: number;
  phase: PointerPhase;
  x: number;
  y: number;
  timeMs: number;
}

interface WxGlobalScope {
  requestAnimationFrame?: (callback: FrameCallback) => number;
  cancelAnimationFrame?: (handle: number) => void;
  setTimeout?: (callback: () => void, delayMs: number) => number;
  clearTimeout?: (handle: number) => void;
  performance?: { now(): number };
  wx?: WxRuntimeLike;
}

function nowMs(scope: WxGlobalScope | undefined): number {
  const perf = scope?.performance ?? (typeof performance !== 'undefined' ? performance : undefined);
  return perf && typeof perf.now === 'function' ? perf.now() : Date.now();
}

function formatHostError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'errMsg' in error) {
    return String((error as { errMsg: unknown }).errMsg);
  }
  return String(error);
}

/**
 * WeChat Mini Game adapter. This is the only game-runtime module that knows
 * about `wx.*`; it receives the namespace by injection (default: global wx)
 * and exposes only IPlatformBridge to the shared app.
 */
export class WeChatBridge implements IPlatformBridge {
  readonly target: PlatformTarget = 'wx';
  readonly capabilities: PlatformCapabilities;

  private readonly host: WxRuntimeLike;
  private readonly scope: WxGlobalScope;
  private primaryCanvas: WxCanvasLike | null = null;
  private readonly ads: PlatformAdsConfig;
  private readonly rewardedAds = new Map<string, WxAdLike>();
  private interstitialAd: WxAdLike | null = null;
  private viewWidth = 375;
  private viewHeight = 667;
  private readonly sample: MutablePointerSample = { pointerId: -1, phase: 'down', x: 0, y: 0, timeMs: 0 };

  constructor(options: BridgeCreateOptions = {}) {
    const scope = ((options.global as WxGlobalScope | undefined) ?? (globalThis as unknown as WxGlobalScope));
    this.scope = scope;
    const host = (options.host as WxRuntimeLike | undefined) ?? scope.wx;
    if (!host || typeof host !== 'object') {
      throw new Error('WeChatBridge requires the wx runtime (global wx or options.host)');
    }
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
    const host = this.host;
    if (typeof host.createCanvas !== 'function') {
      throw new Error('wx.createCanvas is unavailable in this runtime');
    }
    const wantsPrimary = options.fullscreen !== false;
    let canvas: WxCanvasLike;
    if (wantsPrimary && this.primaryCanvas) {
      canvas = this.primaryCanvas;
    } else {
      canvas = host.createCanvas();
      if (typeof canvas !== 'object' || canvas === null || typeof canvas.getContext !== 'function') {
        throw new Error('wx.createCanvas did not return a canvas with getContext()');
      }
      if (wantsPrimary) {
        this.primaryCanvas = canvas;
        canvas.width = Math.max(1, Math.round(this.viewWidth * this.getPixelRatio()));
        canvas.height = Math.max(1, Math.round(this.viewHeight * this.getPixelRatio()));
      }
    }
    return {
      native: canvas,
      get width() {
        return canvas.width;
      },
      get height() {
        return canvas.height;
      },
    };
  }

  getViewport(): ViewportMetrics {
    return this.readViewport();
  }

  createAudioContext(): unknown | null {
    if (typeof this.host.createWebAudioContext !== 'function') return null;
    try {
      return this.host.createWebAudioContext();
    } catch {
      return null;
    }
  }

  vibrate(strength: HapticStrength): boolean {
    return this.vibrateShort(strength);
  }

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
    if (typeof scope.setTimeout === 'function') return scope.setTimeout(() => callback(nowMs(scope)), 16);
    return Number(globalThis.setTimeout(() => callback(Date.now()), 16));
  }

  cancelAnimationFrame(handle: number): void {
    const scope = this.scope;
    if (typeof scope.cancelAnimationFrame === 'function') {
      scope.cancelAnimationFrame.call(scope, handle);
      return;
    }
    if (typeof scope.clearTimeout === 'function') {
      scope.clearTimeout(handle);
      return;
    }
    clearTimeout(handle);
  }

  onResize(listener: ResizeListener): () => void {
    const host = this.host;
    if (typeof host.onWindowResize !== 'function') return () => undefined;
    const onResize = (): void => listener(this.readViewport());
    host.onWindowResize(onResize);
    return () => {
      if (typeof host.offWindowResize === 'function') host.offWindowResize(onResize);
    };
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
    const dispatch = (phase: PointerPhase, event: WxTouchEventLike): void => {
      const changed = event.changedTouches;
      if (!changed) return;
      const width = this.viewWidth > 0 ? this.viewWidth : 1;
      const height = this.viewHeight > 0 ? this.viewHeight : 1;
      const timeMs = typeof event.timeStamp === 'number' ? event.timeStamp : nowMs(this.scope);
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
    const onStart = (event: WxTouchEventLike): void => dispatch('down', event);
    const onMove = (event: WxTouchEventLike): void => dispatch('move', event);
    const onEnd = (event: WxTouchEventLike): void => dispatch('up', event);
    const onCancel = (event: WxTouchEventLike): void => dispatch('cancel', event);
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
    if (typeof host.loadSubpackage !== 'function') {
      return Promise.reject(new Error('wx.loadSubpackage is unavailable in this runtime'));
    }
    return new Promise<void>((resolve, reject) => {
      try {
        const task = host.loadSubpackage!({
          name,
          success: () => resolve(),
          fail: (error: unknown) => reject(new Error(`wx.loadSubpackage("${name}") failed: ${formatHostError(error)}`)),
        });
        if (onProgress && task && typeof task !== 'function' && typeof task.onProgressUpdate === 'function') {
          task.onProgressUpdate((result) => onProgress(result.progress));
        }
      } catch (error) {
        reject(new Error(`wx.loadSubpackage("${name}") threw: ${formatHostError(error)}`));
      }
    });
  }

  share(payload: SharePayload): Promise<boolean> {
    const host = this.host;
    if (typeof host.shareAppMessage !== 'function') return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const options: {
        title: string;
        query?: string;
        imageUrl?: string;
        success: () => void;
        fail: () => void;
      } = {
        title: payload.title,
        success: () => resolve(true),
        fail: () => resolve(false),
      };
      if (payload.query !== undefined) options.query = payload.query;
      if (payload.imageUrl !== undefined) options.imageUrl = payload.imageUrl;
      try {
        host.shareAppMessage!(options);
      } catch {
        resolve(false);
      }
    });
  }

  getRecorder(): GameRecorderBridge | null {
    return null;
  }

  readStorage(key: string): string | null {
    if (typeof this.host.getStorageSync !== 'function') return null;
    try {
      const value = this.host.getStorageSync(key);
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  }

  writeStorage(key: string, value: string): void {
    if (typeof this.host.setStorageSync !== 'function') return;
    try {
      this.host.setStorageSync(key, value);
    } catch {
      // Storage denial must never break play.
    }
  }

  readSubpackageFile(entry: string): Promise<string> {
    const manager = typeof this.host.getFileSystemManager === 'function' ? this.host.getFileSystemManager() : undefined;
    if (!manager || typeof manager.readFile !== 'function') {
      return Promise.reject(new Error('wx.getFileSystemManager().readFile is unavailable in this runtime'));
    }
    return new Promise<string>((resolve, reject) => {
      try {
        manager.readFile!({
          filePath: entry,
          encoding: 'utf8',
          success: (result) => resolve(typeof result.data === 'string' ? result.data : String(result.data)),
          fail: (error) => reject(new Error(`wx readFile("${entry}") failed: ${formatHostError(error)}`)),
        });
      } catch (error) {
        reject(new Error(`wx readFile("${entry}") threw: ${formatHostError(error)}`));
      }
    });
  }

  showRewardedAd(placement: AdPlacement): Promise<RewardedAdResult> {
    void placement;
    const host = this.host;
    const adUnitId = this.ads.rewardedAdUnitId;
    if (typeof host.createRewardedVideoAd !== 'function' || !adUnitId) {
      return Promise.resolve({ completed: false, simulated: false, reason: 'not_supported' });
    }
    let ad = this.rewardedAds.get(adUnitId);
    if (!ad) {
      try {
        ad = host.createRewardedVideoAd({ adUnitId });
        this.rewardedAds.set(adUnitId, ad);
      } catch {
        return Promise.resolve({ completed: false, simulated: false, reason: 'error' });
      }
    }
    const instance = ad;
    return new Promise<RewardedAdResult>((resolve) => {
      let settled = false;
      const onClose = (result?: { readonly isEnded?: boolean }): void => {
        if (settled) return;
        settled = true;
        cleanup();
        const ended = result === undefined || result.isEnded === true;
        resolve(ended
          ? { completed: true, simulated: false, reason: 'watched' }
          : { completed: false, simulated: false, reason: 'skipped' });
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
        const shown = instance.show?.();
        Promise.resolve(shown).catch(() => {
          if (typeof instance.load !== 'function') throw new Error('no ad load fallback');
          return Promise.resolve(instance.load!()).then(() => { instance.show?.(); });
        }).catch(onError);
      } catch {
        onError();
      }
    });
  }

  showInterstitialAd(): Promise<InterstitialAdResult> {
    const host = this.host;
    const adUnitId = this.ads.interstitialAdUnitId;
    if (typeof host.createInterstitialAd !== 'function' || !adUnitId) {
      return Promise.resolve({ shown: false, simulated: false, reason: 'not_supported' });
    }
    if (!this.interstitialAd) {
      try {
        this.interstitialAd = host.createInterstitialAd({ adUnitId });
      } catch {
        return Promise.resolve({ shown: false, simulated: false, reason: 'error' });
      }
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

  private readWindowInfo(): WxWindowInfoLike | undefined {
    try {
      if (typeof this.host.getWindowInfo === 'function') return this.host.getWindowInfo();
      if (typeof this.host.getSystemInfoSync === 'function') return this.host.getSystemInfoSync();
    } catch {
      return undefined;
    }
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

/** Short alias matching the wx namespace. */
export { WeChatBridge as WxBridge };
