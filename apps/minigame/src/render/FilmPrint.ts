import * as THREE from 'three';
import type { IPlatformBridge } from '@squish-craft/platform-adapters';
import type { SkuVisual } from '@squish-craft/sku-schema';

interface PrintCanvas {
  width: number;
  height: number;
  getContext(contextId: '2d'): CanvasRenderingContext2D | null;
}

export interface FilmPrintArtwork {
  readonly texture: THREE.CanvasTexture;
  dispose(): void;
}

const PRINT_WIDTH = 1024;
const PRINT_HEIGHT = 848;
const BRAND_FONT = '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
const LATIN_FONT = '"Avenir Next", "Helvetica Neue", "Futura", Arial, sans-serif';

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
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

function star(ctx: CanvasRenderingContext2D, x: number, y: number, outer: number, inner: number, points: number): void {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const angle = -Math.PI * 0.5 + (i * Math.PI) / points;
    const radius = i % 2 === 0 ? outer : inner;
    const px = x + Math.cos(angle) * radius;
    const py = y + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function trackedWidth(ctx: CanvasRenderingContext2D, text: string, tracking: number): number {
  let width = 0;
  for (let i = 0; i < text.length; i++) width += ctx.measureText(text.charAt(i)).width;
  return width + Math.max(0, text.length - 1) * tracking;
}

function drawTracked(
  ctx: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  y: number,
  tracking: number,
): void {
  const total = trackedWidth(ctx, text, tracking);
  let x = centerX - total * 0.5;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    ctx.fillText(char, x, y);
    x += ctx.measureText(char).width + tracking;
  }
}

/**
 * Ink artwork is rasterised once from manifest copy onto a host-provided
 * auxiliary 2D canvas. The shared renderer never touches a DOM global, so the
 * same artwork path runs in the browser preview and the WeChat canvas shell.
 */
export function createFilmPrintArtwork(
  bridge: IPlatformBridge,
  renderer: THREE.WebGLRenderer,
  visual: SkuVisual,
): FilmPrintArtwork {
  const surface = bridge.createCanvas({ fullscreen: false });
  const canvas = surface.native as PrintCanvas;
  canvas.width = PRINT_WIDTH;
  canvas.height = PRINT_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context is required to rasterise the film print');
  ctx.clearRect(0, 0, PRINT_WIDTH, PRINT_HEIGHT);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const ink = visual.inkColor;
  const stamp = visual.stampColor;

  // Small maker's mark in the upper-left shoulder.
  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.96;
  ctx.font = `700 26px ${BRAND_FONT}`;
  ctx.fillText('捏捏工坊', 150, 184);
  ctx.globalAlpha = 0.92;
  ctx.font = `700 15px ${LATIN_FONT}`;
  const makerMark = 'SQUISHCRAFT  /  HAND-SQUISHED';
  const makerTracking = 1.7;
  const makerCenter = 290;
  const makerHalf = trackedWidth(ctx, makerMark, makerTracking) * 0.5;
  drawTracked(ctx, makerMark, makerCenter, 216, makerTracking);
  ctx.strokeStyle = ink;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(makerCenter + makerHalf + 22, 189);
  ctx.lineTo(makerCenter + makerHalf + 116, 189);
  ctx.stroke();
  star(ctx, makerCenter + makerHalf + 132, 189, 8, 2.4, 4);
  ctx.fillStyle = stamp;
  ctx.fill();

  // Display title. Size and tracking adapt to any future manifest copy length.
  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.98;
  ctx.font = `900 166px ${BRAND_FONT}`;
  const naturalTitle = trackedWidth(ctx, visual.printTitle, 12);
  let titleSize = 166;
  if (naturalTitle > 600) titleSize = Math.max(82, Math.floor((166 * 600) / naturalTitle));
  ctx.font = `900 ${titleSize}px ${BRAND_FONT}`;
  const titleTracking = titleSize <= 120 ? 5 : 11;
  drawTracked(ctx, visual.printTitle, 456, 342, titleTracking);

  // Subtitle line with a restrained classic snack-bag rule.
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.95;
  ctx.lineWidth = 3;
  const ruleY = 462;
  ctx.beginPath();
  ctx.moveTo(143, ruleY);
  ctx.lineTo(272, ruleY);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(646, ruleY);
  ctx.lineTo(775, ruleY);
  ctx.stroke();
  star(ctx, 129, ruleY, 9, 2.8, 4);
  ctx.fill();
  star(ctx, 789, ruleY, 9, 2.8, 4);
  ctx.fill();
  ctx.font = `700 37px ${LATIN_FONT}`;
  drawTracked(ctx, visual.printSubtitle, 459, ruleY + 1, 7.5);

  // Small secondary copy anchors the lower half without competing with the toy.
  ctx.globalAlpha = 0.92;
  ctx.font = `700 19px ${LATIN_FONT}`;
  drawTracked(ctx, 'SOFT INSIDE  ·  SQUEEZE SLOWLY', 401, 553, 3.8);
  ctx.globalAlpha = 0.86;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(165, 592);
  ctx.lineTo(618, 592);
  ctx.stroke();
  ctx.font = `600 17px ${LATIN_FONT}`;
  drawTracked(ctx, 'ASMR CONFECTIONERY    /    EST. 2026', 384, 620, 2.6);

  // Batch marks: fine bars at the lower-left corner.
  ctx.globalAlpha = 0.88;
  ctx.fillStyle = ink;
  const bars = [3, 1, 5, 2, 2, 4, 1, 2, 6, 2, 1, 3, 2, 4, 1];
  let barX = 158;
  for (let i = 0; i < bars.length; i++) {
    const width = bars[i] ?? 2;
    ctx.fillRect(barX, 666, width, 36);
    barX += width + 4;
  }
  ctx.font = `700 16px ${LATIN_FONT}`;
  ctx.fillText('MADE FOR THE MOMENT', 158, 722);

  // Vermilion seal, stamped at a slight angle.
  ctx.save();
  ctx.translate(853, 342);
  ctx.rotate(-0.108);
  const sealSize = 146;
  ctx.globalAlpha = 0.12;
  ctx.fillStyle = stamp;
  roundedRect(ctx, -sealSize * 0.5, -sealSize * 0.5, sealSize, sealSize, 20);
  ctx.fill();
  ctx.globalAlpha = 0.98;
  ctx.strokeStyle = stamp;
  ctx.lineWidth = 7;
  roundedRect(ctx, -sealSize * 0.5, -sealSize * 0.5, sealSize, sealSize, 20);
  ctx.stroke();
  ctx.lineWidth = 2.2;
  roundedRect(ctx, -sealSize * 0.5 + 11, -sealSize * 0.5 + 11, sealSize - 22, sealSize - 22, 12);
  ctx.stroke();
  ctx.fillStyle = stamp;
  const seal = visual.sealText;
  if (seal.length <= 2) {
    ctx.font = `900 ${seal.length === 1 ? 82 : 61}px ${BRAND_FONT}`;
    ctx.textAlign = 'center';
    for (let i = 0; i < seal.length; i++) {
      const offset = seal.length === 1 ? 1 : (i === 0 ? -31 : 31);
      ctx.fillText(seal.charAt(i), 0, offset);
    }
  } else {
    const sealFont = seal.length === 3 ? 36 : 32;
    ctx.font = `900 ${sealFont}px ${BRAND_FONT}`;
    drawTracked(ctx, seal, 0, 2, 1);
  }
  ctx.restore();

  // A pair of tiny stars near the seal ties the red accent into the artwork.
  ctx.fillStyle = stamp;
  ctx.globalAlpha = 0.94;
  star(ctx, 907, 225, 11, 3.1, 4);
  ctx.fill();
  star(ctx, 929, 251, 5, 1.6, 4);
  ctx.fill();
  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.90;
  star(ctx, 171, 333, 13, 3.8, 4);
  ctx.fill();
  ctx.globalAlpha = 1;

  const texture = new THREE.CanvasTexture(canvas as unknown as HTMLCanvasElement);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  texture.premultiplyAlpha = false;
  texture.needsUpdate = true;

  let released = false;
  return {
    texture,
    dispose(): void {
      if (released) return;
      released = true;
      texture.dispose();
      canvas.width = 1;
      canvas.height = 1;
    },
  };
}
