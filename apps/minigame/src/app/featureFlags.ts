/**
 * Runtime feature switches for M4. Everything here is opt-in and defaults to
 * off so production behaviour matches the approved M3 baseline unless a build
 * or preview explicitly enables a knob.
 */
export interface GameFeatureFlags {
  /** Stage 2 adaptive render scale (0.85/0.7 steps). Default: off. */
  readonly adaptiveRenderScale: boolean;
}

export const DEFAULT_GAME_FEATURE_FLAGS: Readonly<GameFeatureFlags> = Object.freeze({
  adaptiveRenderScale: false,
});

/** Resolve preview-only switches from a URL query string; absent means default. */
export function resolveGameFeatureFlags(search: string | null | undefined): GameFeatureFlags {
  const params = new URLSearchParams(search ?? '');
  if (params.get('adaptiveDpr') === '1') {
    return Object.freeze({ ...DEFAULT_GAME_FEATURE_FLAGS, adaptiveRenderScale: true });
  }
  return DEFAULT_GAME_FEATURE_FLAGS;
}
