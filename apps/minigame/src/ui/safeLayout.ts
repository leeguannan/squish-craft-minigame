import { normalizeMenuButtonRect, type MenuButtonRect } from '@squish-craft/platform-adapters';

/** Vertical metrics shared by the canvas header and drawer layout. */
export const HEADER_TOP_MARGIN = 10;
export const HEADER_HEIGHT = 36;

/**
 * Effective top of the in-canvas header in CSS pixels.
 *
 * Web and hosts without a capsule use the safe-area inset plus a 10 px margin.
 * WeChat / Douyin place a system capsule at the top-right; the whole header row
 * moves below the capsule's bottom edge so 图鉴 / 品名 / 震动 never sit under
 * it. A capsule reported in the lower part of the screen is ignored as noise.
 */
export function headerTopFor(
  safeTop: number,
  viewportWidth: number,
  viewportHeight: number,
  menuButtonRect?: MenuButtonRect | null,
): number {
  const inset = Number.isFinite(safeTop) && safeTop > 0 ? safeTop : 0;
  const base = inset + HEADER_TOP_MARGIN;
  if (!(viewportHeight > 0)) return base;
  const capsule = normalizeMenuButtonRect(menuButtonRect, viewportWidth, viewportHeight);
  if (!capsule || capsule.top >= viewportHeight * 0.35) return base;
  const maxTop = Math.max(base, viewportHeight - HEADER_HEIGHT - 4);
  return Math.min(maxTop, Math.max(base, capsule.bottom + HEADER_TOP_MARGIN));
}
