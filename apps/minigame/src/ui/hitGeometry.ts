/**
 * CSS-pixel hit geometry shared by canvas UI layers. Touch coordinates from
 * IPlatformBridge are normalised to the CSS viewport box, so every hit test
 * multiplies by CSS width/height — never by the WebGL drawing-buffer size or
 * the effective render DPR. That keeps the same physical touch target when
 * adaptive render scale lowers the buffer resolution.
 */
export interface CssRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export const RESET_ART_WIDTH = 384;
export const RESET_ART_HEIGHT = 160;

export function resetButtonCssRect(cssWidth: number, cssHeight: number, safeBottom = 0): CssRect {
  const width = Math.max(1, cssWidth);
  const height = Math.max(1, cssHeight);
  const buttonWidth = Math.min(132, Math.max(110, width * 0.28));
  const buttonHeight = buttonWidth * (RESET_ART_HEIGHT / RESET_ART_WIDTH);
  const marginBottom = Math.max(width <= 640 ? 18 : 26, Math.max(0, safeBottom) + 12);
  const cx = width * 0.5;
  const cy = height - marginBottom - buttonHeight * 0.5;
  return {
    x: cx - buttonWidth * 0.5,
    y: cy - buttonHeight * 0.5,
    w: buttonWidth,
    h: buttonHeight,
  };
}

export function hitTestCssRect(
  rect: CssRect | null | undefined,
  nx: number,
  ny: number,
  cssWidth: number,
  cssHeight: number,
): boolean {
  if (!rect) return false;
  if (!(nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1)) return false;
  if (!(cssWidth > 1 && cssHeight > 1)) return false;
  const px = nx * cssWidth;
  const py = ny * cssHeight;
  return px >= rect.x && px <= rect.x + rect.w && py >= rect.y && py <= rect.y + rect.h;
}
