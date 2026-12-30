/**
 * Pure player-state and monetisation-policy rules for SquishCraft.
 * No host objects, timers, DOM, storage or platform namespaces live here;
 * the game shell passes plain values in and writes the returned records out
 * through IPlatformBridge.
 */

export const PROGRESS_VERSION = 1 as const;

export const NEW_USER_GRACE_MS = 10 * 60 * 1000;
export const INTERSTITIAL_MIN_INTERVAL_MS = 180 * 1000;
export const INTERSTITIAL_DAILY_LIMIT = 5;
export const INTERSTITIAL_MIN_KNEAD_MS = 20 * 1000;
export const INTERSTITIAL_MIN_SKUS = 3;
export const INTERSTITIAL_POST_RELEASE_MS = 15 * 1000;

export type AudioStylePreference = 'silky' | 'legacy';

export interface PlayerProgress {
  readonly version: typeof PROGRESS_VERSION;
  readonly unlockedSkuIds: readonly string[];
  readonly muted: boolean;
  readonly hapticsEnabled: boolean;
  /** M4.1 A/B sound style: silky is the tuneful default; legacy reproduces M2. */
  readonly audioStyle: AudioStylePreference;
  readonly firstSeenAtMs: number;
  readonly totalKneadMs: number;
  readonly playedSkuIds: readonly string[];
  readonly lastInterstitialAtMs: number;
  readonly interstitialDay: string;
  readonly interstitialCountToday: number;
  readonly selectedSkuId: string;
}

export interface ProgressParseOptions {
  readonly nowMs: number;
  readonly validSkuIds: readonly string[];
  readonly freeSkuIds: readonly string[];
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nonNegative(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringList(value: unknown, allowed: readonly string[]): string[] {
  if (!Array.isArray(value)) return [];
  const allowedSet = new Set(allowed);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !allowedSet.has(item) || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

export function createDefaultProgress(nowMs: number, freeSkuIds: readonly string[], selectedSkuId = ''): PlayerProgress {
  const free = stringList(freeSkuIds, freeSkuIds);
  const selected = free.includes(selectedSkuId) ? selectedSkuId : (free[0] ?? '');
  return {
    version: PROGRESS_VERSION,
    unlockedSkuIds: free,
    muted: false,
    hapticsEnabled: true,
    audioStyle: 'silky',
    firstSeenAtMs: Math.max(0, finiteNumber(nowMs, 0)),
    totalKneadMs: 0,
    playedSkuIds: [],
    lastInterstitialAtMs: 0,
    interstitialDay: '',
    interstitialCountToday: 0,
    selectedSkuId: selected,
  };
}

/** Parse persisted JSON defensively; corrupt data falls back to defaults. */
export function parseProgress(raw: string | null, options: ProgressParseOptions): PlayerProgress {
  const fallback = createDefaultProgress(options.nowMs, options.freeSkuIds);
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 8192) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fallback;
  }
  const data = record(parsed);
  if (!data || data.version !== PROGRESS_VERSION) return fallback;

  const free = stringList(options.freeSkuIds, options.validSkuIds);
  const stored = stringList(data.unlockedSkuIds, options.validSkuIds);
  const unlockedSkuIds = free.slice();
  for (const id of stored) if (!unlockedSkuIds.includes(id)) unlockedSkuIds.push(id);
  const playedSkuIds = stringList(data.playedSkuIds, options.validSkuIds);
  const selected = typeof data.selectedSkuId === 'string' && unlockedSkuIds.includes(data.selectedSkuId)
    ? data.selectedSkuId
    : (unlockedSkuIds[0] ?? '');
  const firstSeen = nonNegative(data.firstSeenAtMs, options.nowMs);
  const lastInterstitialAtMs = nonNegative(data.lastInterstitialAtMs, 0);
  return {
    version: PROGRESS_VERSION,
    unlockedSkuIds,
    muted: data.muted === true,
    hapticsEnabled: data.hapticsEnabled !== false,
    audioStyle: data.audioStyle === 'legacy' ? 'legacy' : 'silky',
    // A future firstSeen value (clock rollback) is clamped so the grace window cannot grow forever.
    firstSeenAtMs: Math.min(firstSeen, options.nowMs),
    totalKneadMs: nonNegative(data.totalKneadMs, 0),
    playedSkuIds,
    lastInterstitialAtMs: Math.min(lastInterstitialAtMs, options.nowMs),
    interstitialDay: typeof data.interstitialDay === 'string' ? data.interstitialDay.slice(0, 10) : '',
    interstitialCountToday: Math.floor(nonNegative(data.interstitialCountToday, 0)),
    selectedSkuId: selected,
  };
}

export function serializeProgress(progress: PlayerProgress): string {
  return JSON.stringify(progress);
}

export function isSkuUnlocked(progress: PlayerProgress, skuId: string, freeSkuIds: readonly string[]): boolean {
  return freeSkuIds.includes(skuId) || progress.unlockedSkuIds.includes(skuId);
}

export function unlockSku(progress: PlayerProgress, skuId: string): PlayerProgress {
  if (progress.unlockedSkuIds.includes(skuId)) return progress;
  return { ...progress, unlockedSkuIds: [...progress.unlockedSkuIds, skuId] };
}

export function selectSku(progress: PlayerProgress, skuId: string, unlocked: boolean): PlayerProgress {
  if (!unlocked || progress.selectedSkuId === skuId) return progress;
  return { ...progress, selectedSkuId: skuId };
}

export function setPreferences(
  progress: PlayerProgress,
  patch: { muted?: boolean; hapticsEnabled?: boolean; audioStyle?: AudioStylePreference },
): PlayerProgress {
  const muted = patch.muted === undefined ? progress.muted : patch.muted;
  const hapticsEnabled = patch.hapticsEnabled === undefined ? progress.hapticsEnabled : patch.hapticsEnabled;
  const audioStyle = patch.audioStyle === undefined ? progress.audioStyle : patch.audioStyle;
  if (muted === progress.muted && hapticsEnabled === progress.hapticsEnabled && audioStyle === progress.audioStyle) {
    return progress;
  }
  return { ...progress, muted, hapticsEnabled, audioStyle };
}

/** Accumulate effective kneading and remember which SKUs have been genuinely played. */
export function recordKnead(progress: PlayerProgress, skuId: string, deltaMs: number): PlayerProgress {
  if (!(deltaMs > 0) || skuId.length === 0) return progress;
  const playedSkuIds = progress.playedSkuIds.includes(skuId)
    ? progress.playedSkuIds
    : [...progress.playedSkuIds, skuId];
  return { ...progress, totalKneadMs: progress.totalKneadMs + deltaMs, playedSkuIds };
}

export function dayKeyFor(epochMs: number): string {
  return new Date(Math.max(0, epochMs)).toISOString().slice(0, 10);
}

export function recordInterstitialShown(progress: PlayerProgress, nowMs: number): PlayerProgress {
  const day = dayKeyFor(nowMs);
  const count = progress.interstitialDay === day ? progress.interstitialCountToday + 1 : 1;
  return {
    ...progress,
    lastInterstitialAtMs: Math.max(0, nowMs),
    interstitialDay: day,
    interstitialCountToday: count,
  };
}

export type AdBlockReason =
  | 'kneading'
  | 'new_user_grace'
  | 'cooldown'
  | 'daily_limit'
  | 'not_enough_play'
  | 'post_release_guard'
  | 'no_fill'
  | 'busy';

export type AdDecision =
  | { readonly allowed: true; readonly reason: 'allowed' }
  | { readonly allowed: false; readonly reason: AdBlockReason };

const ALLOWED: AdDecision = Object.freeze({ allowed: true, reason: 'allowed' });
const BLOCKED = new Map<AdBlockReason, AdDecision>();

function block(reason: AdBlockReason): AdDecision {
  let decision = BLOCKED.get(reason);
  if (!decision) {
    decision = Object.freeze({ allowed: false, reason });
    BLOCKED.set(reason, decision);
  }
  return decision;
}

export interface InterstitialContext {
  readonly progress: PlayerProgress;
  readonly nowMs: number;
  readonly kneading: boolean;
  /** Timestamp of the last touch release, or 0 when the player has never touched the bag. */
  readonly lastReleaseAtMs: number;
}

/**
 * Hard-gated interstitial rule. There is never an interstitial mid-knead, in
 * the first ten minutes of a new player's life, within 180 s of the previous
 * one, beyond five per day, or before 20 s across three distinct SKUs.
 */
export function evaluateInterstitial(context: InterstitialContext): AdDecision {
  if (context.kneading) return block('kneading');
  const p = context.progress;
  const now = context.nowMs;
  if (!(now - p.firstSeenAtMs >= NEW_USER_GRACE_MS)) return block('new_user_grace');
  if (p.totalKneadMs < INTERSTITIAL_MIN_KNEAD_MS || p.playedSkuIds.length < INTERSTITIAL_MIN_SKUS) {
    return block('not_enough_play');
  }
  if (context.lastReleaseAtMs > 0 && now - context.lastReleaseAtMs < INTERSTITIAL_POST_RELEASE_MS) {
    return block('post_release_guard');
  }
  if (p.lastInterstitialAtMs > 0 && now - p.lastInterstitialAtMs < INTERSTITIAL_MIN_INTERVAL_MS) {
    return block('cooldown');
  }
  const today = dayKeyFor(now);
  if (p.interstitialDay === today && p.interstitialCountToday >= INTERSTITIAL_DAILY_LIMIT) {
    return block('daily_limit');
  }
  return ALLOWED;
}

export interface RewardedContext {
  readonly kneading: boolean;
  readonly busy: boolean;
  /** Whether the host reports a filled rewarded placement. Web simulation is filled locally. */
  readonly available: boolean;
}

/** User-initiated rewarded video: never during a knead and never two at once. */
export function evaluateRewarded(context: RewardedContext): AdDecision {
  if (context.busy) return block('busy');
  if (context.kneading) return block('kneading');
  if (!context.available) return block('no_fill');
  return ALLOWED;
}
