import * as THREE from 'three';
import type { IPlatformBridge } from '@squish-craft/platform-adapters';
import type { SkuVisual } from '@squish-craft/sku-schema';
import {
  layoutSealGlyphs,
  sealCenterYFor,
  SEAL_FRAME_SIZE,
  titleFontSizeFor,
  TITLE_LARGE_MAX_CHARS,
} from './PrintSeal';

interface PrintCanvas {
  width: number;
  height: number;
  getContext(contextId: '2d'): CanvasRenderingContext2D | null;
}

export interface FilmPrintArtwork {
  readonly texture: THREE.CanvasTexture;
  dispose(): void;
}

/** Matches the outer 2.116 × 2.256 pouch so type never stretches. */
const ART_WIDTH = 1024;
const ART_HEIGHT = 1092;
/** Power-of-two supersampled raster: 2× logical density, mip-friendly for WebGL. */
const ART_PIXEL_SIZE = 2048;
const ART_SUPERSAMPLE = ART_PIXEL_SIZE / ART_WIDTH;
const ART_ASPECT_Y = ART_PIXEL_SIZE / ART_HEIGHT;
const DISPLAY_FONT = '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
const LATIN_FONT = '"Avenir Next", "Helvetica Neue", Arial, sans-serif';

function trackedWidth(ctx: CanvasRenderingContext2D, text: string, tracking: number): number {
  let width = 0;
  for (const glyph of text) {
    width += ctx.measureText(glyph).width + tracking;
  }
  return Math.max(0, width - tracking);
}

function drawTracked(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  y: number,
  tracking: number,
): void {
  const width = trackedWidth(ctx, text, tracking);
  let x = centerX - width * 0.5;
  ctx.textAlign = 'left';
  for (const glyph of text) {
    ctx.fillText(glyph, x, y);
    x += ctx.measureText(glyph).width + tracking;
  }
}

function rgbaFromHex(hex: string, alpha: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function roundedPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Sparse flexographic print on the clear front web: one large centred title,
 * a small tracked Latin line, and one vermilion seal just to its right.
 * Coordinates are resolved from the manifest; the artwork is generated once.
 */
export function createFilmPrintArtwork(
  bridge: IPlatformBridge,
  visual: SkuVisual,
): FilmPrintArtwork {
  const surface = bridge.createCanvas({ fullscreen: false });
  const canvas = surface.native as PrintCanvas;
  canvas.width = ART_PIXEL_SIZE;
  canvas.height = ART_PIXEL_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context is required to rasterise the pouch print');

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ART_PIXEL_SIZE, ART_PIXEL_SIZE);
  // Draw in logical artwork coordinates (1024 × 1092) at 2× horizontal density;
  // the vertical axis fills the square texture exactly like the old 1024 × 1092
  // raster filled its rectangle, so type keeps its on-pouch proportions.
  ctx.setTransform(ART_SUPERSAMPLE, 0, 0, ART_ASPECT_Y, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.textRendering = 'geometricPrecision';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.miterLimit = 2;

  // Main title: three or four heavy display glyphs, 约 36–38% of bag width.
  const title = visual.printTitle;
  const titleChars = Array.from(title).length;
  const titleSize = titleFontSizeFor(title);
  const titleTracking = titleChars <= TITLE_LARGE_MAX_CHARS ? 7 : 4;
  ctx.font = `900 ${titleSize}px ${DISPLAY_FONT}`;
  ctx.fillStyle = rgbaFromHex(visual.inkColor, 0.84);
  drawTracked(ctx, title, ART_WIDTH * 0.5, 636, titleTracking);

  // Small Latin subline, optically centred as a pair with the seal on its right.
  const subtitle = visual.printSubtitle.toUpperCase();
  const subtitleSize = subtitle.length > 12 ? 27 : 30;
  const subtitleTracking = 8.5;
  ctx.font = `800 ${subtitleSize}px ${LATIN_FONT}`;
  const subtitleWidth = trackedWidth(ctx, subtitle, subtitleTracking);
  const sealSize = SEAL_FRAME_SIZE;
  const gap = 42;
  const subtitleCentre = ART_WIDTH * 0.5 - (sealSize + gap) * 0.34;
  ctx.fillStyle = rgbaFromHex(visual.inkColor, 0.82);
  drawTracked(ctx, subtitle, subtitleCentre, 726, subtitleTracking);

  // A single small vermilion seal, slightly hand-stamped. Text layout is
  // shared with Node tests: 1–3 glyphs stack, 4+ form a 2-column stamp grid.
  const sealX = subtitleCentre + subtitleWidth * 0.5 + gap + sealSize * 0.5;
  const sealY = sealCenterYFor(title, sealSize);
  const sealLayout = layoutSealGlyphs(visual.sealText, sealSize);
  ctx.save();
  ctx.translate(sealX, sealY);
  ctx.rotate(-0.052);
  ctx.fillStyle = rgbaFromHex(visual.stampColor, 0.07);
  roundedPath(ctx, -sealSize * 0.5, -sealSize * 0.5, sealSize, sealSize, 13);
  ctx.fill();
  ctx.strokeStyle = rgbaFromHex(visual.stampColor, 0.89);
  ctx.lineWidth = 5.2;
  roundedPath(ctx, -sealSize * 0.5, -sealSize * 0.5, sealSize, sealSize, 13);
  ctx.stroke();
  ctx.lineWidth = 1.7;
  roundedPath(ctx, -sealSize * 0.5 + 7, -sealSize * 0.5 + 7, sealSize - 14, sealSize - 14, 8);
  ctx.stroke();
  ctx.fillStyle = rgbaFromHex(visual.stampColor, 0.91);
  ctx.font = `900 ${sealLayout.fontSize}px ${DISPLAY_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < sealLayout.glyphs.length; i++) {
    const glyph = sealLayout.glyphs[i]!;
    ctx.fillText(glyph.char, glyph.x, glyph.y);
  }
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas as unknown as HTMLCanvasElement);
  texture.colorSpace = THREE.SRGBColorSpace;
  // Trilinear minification (canvas + mipmaps are power-of-two) keeps the thin
  // Chinese strokes and the small tracked Latin line smooth while the pouch is
  // drawn smaller than its 2× artwork; linear magnification keeps upscales soft.
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.premultiplyAlpha = false;
  texture.needsUpdate = true;
  return {
    texture,
    dispose(): void {
      texture.dispose();
      canvas.width = 1;
      canvas.height = 1;
    },
  };
}
