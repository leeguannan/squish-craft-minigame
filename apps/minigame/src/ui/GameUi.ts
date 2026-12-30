import * as THREE from 'three';
import type { IPlatformBridge, MenuButtonRect } from '@squish-craft/platform-adapters';
import { HEADER_HEIGHT, HEADER_TOP_MARGIN, headerTopFor } from './safeLayout';

/* ------------------------------------------------------------------ types */

export interface CatalogCard {
  readonly id: string;
  readonly index: number;
  readonly name: string;
  readonly category: string;
  readonly placement: 'main' | 'subpackage';
  readonly tier: string;
  readonly unlocked: boolean;
  readonly loaded: boolean;
  readonly current: boolean;
}

export interface UiSnapshot {
  readonly collected: number;
  readonly total: number;
  readonly index: number;
  readonly indexTotal: number;
  readonly name: string;
  readonly hapticOn: boolean;
  readonly muted: boolean;
  readonly audioStyle: 'silky' | 'legacy';
}

export interface UiDialog {
  readonly kind: 'confirm' | 'diy';
  readonly title: string;
  readonly body: string;
  readonly confirmLabel: string;
  readonly note: string;
  readonly skuId: string;
}

export const DIY_WRAP_LABELS = ['透明脆袋', '牛皮纸袋', '冰感锡纸'] as const;
export const DIY_FILL_LABELS = ['轻装', '标准', '满袋'] as const;
/** Packaging film tints for the three DIY wraps. */
export const DIY_WRAP_TINTS = ['#fff4e2', '#c9975c', '#cfe4ee'] as const;
export const DIY_FILL_GLOSS = [1.12, 1.0, 0.82] as const;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface UiCanvas {
  width: number;
  height: number;
  getContext(contextId: '2d'): CanvasRenderingContext2D | null;
}

type UiHit =
  | 'block'
  | 'header_catalog'
  | 'header_haptics'
  | 'catalog_close'
  | 'catalog_mute'
  | 'catalog_diy'
  | 'catalog_audio'
  | 'dialog_confirm'
  | 'dialog_cancel'
  | 'diy_apply'
  | 'diy_close'
  | `card:${string}`
  | `diy_wrap:${number}`
  | `diy_fill:${number}`;

const DISPLAY_FONT = '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
const LATIN_FONT = '"Avenir Next", "Helvetica Neue", Arial, sans-serif';

const CATEGORY_LABELS: Record<string, string> = {
  crispy: '脆壳爆浆',
  creamy: '绵密拉丝',
  fruity: '果香流心',
  mixin: '混搭嚼感',
};

const UI_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const UI_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tUi;
  varying vec2 vUv;
  void main() {
    vec4 ink = texture2D(tUi, vUv);
    if (ink.a < 0.003) discard;
    gl_FragColor = ink;
    #include <colorspace_fragment>
  }
`;

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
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

function fillRound(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
  stroke?: string,
  lineWidth = 1.5,
): void {
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

function inside(rect: Rect | null, px: number, py: number): boolean {
  return rect !== null && px >= rect.x && px <= rect.x + rect.w && py >= rect.y && py <= rect.y + rect.h;
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1);
  return `${out}…`;
}

/**
 * Cross-platform HUD + catalog drawer + DIY bagger + coachmark overlays.
 * Everything is rasterised on a 2D canvas that becomes one orthographic quad;
 * the canvas is only redrawn when a value actually changes (never per frame),
 * and hit-testing uses CSS-pixel rectangles so Web and mini-game hosts agree.
 */
export class GameUi {
  private readonly surface: UiCanvas;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly geometry = new THREE.PlaneGeometry(2, 2);
  private readonly material: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly texture: THREE.CanvasTexture;

  private width = 1;
  private height = 1;
  private safeTop = 0;
  private safeBottom = 0;
  private menuButtonRect: MenuButtonRect | null = null;
  private pixelScale = 2;
  private released = false;
  private dirty = true;

  private snapshot: UiSnapshot = {
    collected: 0,
    total: 12,
    index: 1,
    indexTotal: 24,
    name: '',
    hapticOn: true,
    muted: false,
    audioStyle: 'silky',
  };
  private catalogOpen = false;
  private cards: readonly CatalogCard[] = [];
  private dialog: UiDialog | null = null;
  private selectedWrap = 0;
  private selectedFill = 1;
  private guideAlpha = 0;
  private guideText = '';
  private guideDrawnAlpha = 0;
  private toastText = '';
  private toastUntilMs = 0;
  private toastActive = false;

  private rectCatalog: Rect | null = null;
  private rectHaptics: Rect | null = null;
  private rectClose: Rect | null = null;
  private rectMute: Rect | null = null;
  private rectDiy: Rect | null = null;
  private rectAudio: Rect | null = null;
  private rectConfirm: Rect | null = null;
  private rectCancel: Rect | null = null;
  private rectDiyApply: Rect | null = null;
  private rectDiyClose: Rect | null = null;
  private readonly rectCards: Array<{ id: string; rect: Rect }> = [];
  private readonly rectWraps: Array<Rect | null> = [null, null, null];
  private readonly rectFills: Array<Rect | null> = [null, null, null];

  constructor(bridge: IPlatformBridge) {
    const surface = bridge.createCanvas({ fullscreen: false });
    this.surface = surface.native as UiCanvas;
    const ctx = this.surface.getContext('2d');
    if (!ctx) throw new Error('2D canvas context is required for the game UI');
    this.ctx = ctx;
    this.texture = new THREE.CanvasTexture(this.surface as unknown as HTMLCanvasElement);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;
    this.texture.premultiplyAlpha = false;
    this.material = new THREE.ShaderMaterial({
      uniforms: { tUi: { value: this.texture } },
      vertexShader: UI_VERTEX,
      fragmentShader: UI_FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  /* -------------------------------------------------------------- layout */

  resize(
    cssWidth: number,
    cssHeight: number,
    safeTop: number,
    safeBottom: number,
    menuButtonRect: MenuButtonRect | null = null,
  ): void {
    if (this.released) return;
    this.width = Math.max(1, cssWidth);
    this.height = Math.max(1, cssHeight);
    this.safeTop = Math.max(0, Number.isFinite(safeTop) ? safeTop : 0);
    this.safeBottom = Math.max(0, Number.isFinite(safeBottom) ? safeBottom : 0);
    const rect = menuButtonRect;
    this.menuButtonRect =
      rect && [rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite)
        ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
        : null;
    const scale = Math.min(2, Math.max(1, Math.min(2048 / this.width, 2048 / this.height)));
    this.pixelScale = scale;
    const w = Math.max(1, Math.round(this.width * scale));
    const h = Math.max(1, Math.round(this.height * scale));
    if (this.surface.width !== w || this.surface.height !== h) {
      this.surface.width = w;
      this.surface.height = h;
      this.texture.dispose();
    }
    this.dirty = true;
  }

  /* --------------------------------------------------------- state input */

  setSnapshot(next: UiSnapshot): void {
    const s = this.snapshot;
    if (
      s.collected === next.collected &&
      s.total === next.total &&
      s.index === next.index &&
      s.indexTotal === next.indexTotal &&
      s.name === next.name &&
      s.hapticOn === next.hapticOn &&
      s.muted === next.muted &&
      s.audioStyle === next.audioStyle
    ) {
      return;
    }
    this.snapshot = { ...next };
    this.dirty = true;
  }

  setCatalog(open: boolean, cards: readonly CatalogCard[]): void {
    this.catalogOpen = open;
    this.cards = cards;
    if (!open) {
      this.dialog = null;
      this.collapseRects();
    }
    this.dirty = true;
  }

  setDialog(dialog: UiDialog | null): void {
    this.dialog = dialog;
    this.dirty = true;
  }

  get isCatalogOpen(): boolean {
    return this.catalogOpen;
  }

  get openDialog(): UiDialog | null {
    return this.dialog;
  }

  get diyWrap(): number {
    return this.selectedWrap;
  }

  get diyFill(): number {
    return this.selectedFill;
  }

  setDiySelection(wrap: number, fill: number): void {
    const w = Math.max(0, Math.min(DIY_WRAP_LABELS.length - 1, Math.floor(wrap)));
    const f = Math.max(0, Math.min(DIY_FILL_LABELS.length - 1, Math.floor(fill)));
    if (w === this.selectedWrap && f === this.selectedFill) return;
    this.selectedWrap = w;
    this.selectedFill = f;
    this.dirty = true;
  }

  setGuide(alpha: number, text: string): void {
    const a = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 0));
    if (text === this.guideText && Math.abs(a - this.guideDrawnAlpha) < 0.04) return;
    this.guideText = text;
    this.guideDrawnAlpha = a;
    this.guideAlpha = a;
    this.dirty = true;
  }

  showToast(text: string, nowMs: number, durationMs = 2400): void {
    this.toastText = text;
    this.toastUntilMs = nowMs + durationMs;
    this.toastActive = true;
    this.dirty = true;
  }

  /** Cheap per-frame timer for fading toast/guide; redraws only at state edges. */
  tick(nowMs: number): void {
    if (this.released) return;
    if (this.toastActive && nowMs >= this.toastUntilMs) {
      this.toastActive = false;
      this.toastText = '';
      this.dirty = true;
    }
  }

  /* ------------------------------------------------------------ geometry */

  private collapseRects(): void {
    this.rectCatalog = null;
    this.rectHaptics = null;
    this.rectClose = null;
    this.rectMute = null;
    this.rectDiy = null;
    this.rectConfirm = null;
    this.rectCancel = null;
    this.rectDiyApply = null;
    this.rectDiyClose = null;
    this.rectCards.length = 0;
    for (let i = 0; i < 3; i++) {
      this.rectWraps[i] = null;
      this.rectFills[i] = null;
    }
  }

  private headerMetrics(): { leftW: number; rightW: number; top: number; h: number } {
    const top = headerTopFor(this.safeTop, this.width, this.height, this.menuButtonRect);
    const compact = this.width < 360;
    return { leftW: compact ? 96 : 110, rightW: compact ? 82 : 92, top, h: HEADER_HEIGHT };
  }

  hitTest(nx: number, ny: number): UiHit | null {
    if (!(nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1)) return null;
    const px = nx * this.width;
    const py = ny * this.height;

    if (this.dialog && this.catalogOpen) {
      if (this.dialog.kind === 'confirm') {
        if (inside(this.rectConfirm, px, py)) return 'dialog_confirm';
        if (inside(this.rectCancel, px, py)) return 'dialog_cancel';
        return 'block';
      }
      if (inside(this.rectDiyApply, px, py)) return 'diy_apply';
      if (inside(this.rectDiyClose, px, py)) return 'diy_close';
      for (let i = 0; i < 3; i++) {
        if (inside(this.rectWraps[i] ?? null, px, py)) return `diy_wrap:${i}`;
        if (inside(this.rectFills[i] ?? null, px, py)) return `diy_fill:${i}`;
      }
      return 'block';
    }
    if (this.catalogOpen) {
      if (inside(this.rectClose, px, py)) return 'catalog_close';
      if (inside(this.rectMute, px, py)) return 'catalog_mute';
      if (inside(this.rectDiy, px, py)) return 'catalog_diy';
      if (inside(this.rectAudio, px, py)) return 'catalog_audio';
      for (let i = 0; i < this.rectCards.length; i++) {
        const entry = this.rectCards[i]!;
        if (inside(entry.rect, px, py)) return `card:${entry.id}`;
      }
      return 'block';
    }
    if (inside(this.rectCatalog, px, py)) return 'header_catalog';
    if (inside(this.rectHaptics, px, py)) return 'header_haptics';
    return null;
  }

  /* -------------------------------------------------------------- drawing */

  private redraw(): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const scale = this.pixelScale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this.collapseRects();
    this.drawHeader(ctx, w);

    if (this.guideAlpha > 0.01 && this.guideText.length > 0 && !this.catalogOpen) {
      this.drawGuide(ctx, w, h);
    }
    if (this.catalogOpen) this.drawCatalog(ctx, w, h);
    if (this.toastActive && this.toastText.length > 0) this.drawToast(ctx, w, h);
    this.texture.needsUpdate = true;
  }

  private drawHeader(ctx: CanvasRenderingContext2D, w: number): void {
    const s = this.snapshot;
    const m = this.headerMetrics();
    const compact = w < 360;

    // Left: catalog button
    fillRound(ctx, 12, m.top, m.leftW, m.h, 18, 'rgba(52, 32, 18, 0.72)', 'rgba(255, 236, 202, 0.42)', 1.2);
    ctx.fillStyle = '#fff4dd';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `700 ${compact ? 13 : 14.5}px ${DISPLAY_FONT}`;
    ctx.fillText(`图鉴 ${s.collected}/${s.total}`, 22, m.top + m.h / 2 + 0.5);
    this.rectCatalog = { x: 12, y: m.top, w: m.leftW, h: m.h };

    // Right: haptics toggle
    const hx = w - 12 - m.rightW;
    fillRound(ctx, hx, m.top, m.rightW, m.h, 18, s.hapticOn ? 'rgba(52, 32, 18, 0.72)' : 'rgba(52, 32, 18, 0.48)', s.hapticOn ? 'rgba(255, 236, 202, 0.42)' : 'rgba(255, 236, 202, 0.22)', 1.2);
    ctx.fillStyle = s.hapticOn ? '#fff4dd' : 'rgba(255, 244, 221, 0.62)';
    ctx.textAlign = 'center';
    ctx.font = `700 ${compact ? 12 : 13.5}px ${DISPLAY_FONT}`;
    const label = s.hapticOn ? '震动 · 开' : '震动 · 关';
    ctx.fillText(label, hx + m.rightW / 2, m.top + m.h / 2 + 0.5);
    this.rectHaptics = { x: hx, y: m.top, w: m.rightW, h: m.h };

    // Center: index and SKU name
    const centerX = w / 2;
    const maxNameW = Math.max(60, w - 24 - m.leftW * 2 - 12);
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255, 245, 224, 0.78)';
    ctx.font = `700 ${compact ? 10.5 : 11.5}px ${LATIN_FONT}`;
    const indexText = `${String(s.index).padStart(2, '0')} / ${s.indexTotal}`;
    ctx.fillText(indexText, centerX, m.top + 5);
    ctx.fillStyle = '#fff8e9';
    ctx.font = `800 ${compact ? 16 : 18}px ${DISPLAY_FONT}`;
    const name = truncateText(ctx, s.name, maxNameW);
    ctx.shadowColor = 'rgba(31, 16, 6, 0.42)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1;
    ctx.fillText(name, centerX, m.top + 23);
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  }

  private drawGuide(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const alpha = this.guideAlpha;
    const bottom = h - Math.max(16, this.safeBottom) - 104;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = `600 13px ${DISPLAY_FONT}`;
    const text = truncateText(ctx, this.guideText, w - 80);
    const tw = ctx.measureText(text).width + 34;
    const x = (w - tw) / 2;
    const y = bottom - 34;
    fillRound(ctx, x, y, tw, 34, 17, 'rgba(46, 27, 14, 0.80)', 'rgba(255, 236, 202, 0.34)', 1);
    ctx.fillStyle = '#fff3d9';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, y + 17.5);
    ctx.restore();
  }

  private drawToast(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    ctx.save();
    ctx.font = `600 13.5px ${DISPLAY_FONT}`;
    const text = truncateText(ctx, this.toastText, w - 64);
    const tw = ctx.measureText(text).width + 40;
    const x = (w - tw) / 2;
    const y = h * 0.56;
    ctx.shadowColor = 'rgba(20, 10, 4, 0.34)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 4;
    fillRound(ctx, x, y, tw, 40, 20, 'rgba(40, 24, 12, 0.92)', 'rgba(255, 232, 190, 0.36)', 1);
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = '#fff5e0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, y + 20.5);
    ctx.restore();
  }

  private drawCatalog(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const s = this.snapshot;
    const px = 10;
    const pw = w - 20;
    const pTop = Math.max(this.safeTop + 50, this.headerMetrics().top + HEADER_HEIGHT + HEADER_TOP_MARGIN);
    const pBottom = h - Math.max(14, this.safeBottom + 12);
    const ph = Math.max(240, pBottom - pTop);

    // Dim scrim under the sheet.
    ctx.fillStyle = 'rgba(22, 12, 6, 0.46)';
    ctx.fillRect(0, 0, w, h);

    ctx.shadowColor = 'rgba(20, 10, 4, 0.35)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 10;
    fillRound(ctx, px, pTop, pw, ph, 24, 'rgba(255, 248, 235, 0.98)', 'rgba(122, 82, 48, 0.28)', 1.5);
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    // Header text.
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#4a2b16';
    ctx.font = `800 22px ${DISPLAY_FONT}`;
    ctx.fillText('捏捏图鉴', px + 18, pTop + 26);
    ctx.fillStyle = '#8a6a4d';
    ctx.font = `600 11.5px ${DISPLAY_FONT}`;
    ctx.fillText(`已收集 ${s.collected} / ${s.total} · 点卡片开捏`, px + 18, pTop + 46);

    // Header buttons: mute, DIY, close.
    const closeSize = 34;
    const closeX = px + pw - 12 - closeSize;
    const closeY = pTop + 12;
    fillRound(ctx, closeX, closeY, closeSize, closeSize, 17, 'rgba(86, 55, 32, 0.10)', 'rgba(86, 55, 32, 0.22)', 1);
    ctx.strokeStyle = '#5a3a22';
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(closeX + 11, closeY + 11);
    ctx.lineTo(closeX + 23, closeY + 23);
    ctx.moveTo(closeX + 23, closeY + 11);
    ctx.lineTo(closeX + 11, closeY + 23);
    ctx.stroke();
    this.rectClose = { x: closeX, y: closeY, w: closeSize, h: closeSize };

    const diyW = 66;
    const diyX = closeX - 8 - diyW;
    fillRound(ctx, diyX, closeY, diyW, closeSize, 17, 'rgba(196, 116, 44, 0.16)', 'rgba(133, 77, 28, 0.36)', 1);
    ctx.fillStyle = '#7a4518';
    ctx.textAlign = 'center';
    ctx.font = `700 12px ${DISPLAY_FONT}`;
    ctx.fillText('DIY', diyX + diyW / 2, closeY + closeSize / 2 + 0.5);
    this.rectDiy = { x: diyX, y: closeY, w: diyW, h: closeSize };

    const muteW = 74;
    const muteX = diyX - 6 - muteW;
    fillRound(ctx, muteX, closeY, muteW, closeSize, 17, s.muted ? 'rgba(86, 55, 32, 0.08)' : 'rgba(86, 55, 32, 0.16)', 'rgba(86, 55, 32, 0.26)', 1);
    ctx.fillStyle = s.muted ? '#94785e' : '#5a3a22';
    ctx.font = `700 12px ${DISPLAY_FONT}`;
    ctx.fillText(s.muted ? '音效 · 关' : '音效 · 开', muteX + muteW / 2, closeY + closeSize / 2 + 0.5);
    this.rectMute = { x: muteX, y: closeY, w: muteW, h: closeSize };

    // A/B sound style chip: default silky balance vs the legacy mix.
    const audioW = 112;
    const audioH = 24;
    const audioX = px + 18;
    const audioY = pTop + 58;
    const legacy = s.audioStyle === 'legacy';
    fillRound(ctx, audioX, audioY, audioW, audioH, 12, legacy ? 'rgba(86, 55, 32, 0.10)' : 'rgba(196, 116, 44, 0.14)', 'rgba(133, 77, 28, 0.30)', 1);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = legacy ? '#76583e' : '#7a4518';
    ctx.font = `700 11.5px ${DISPLAY_FONT}`;
    ctx.fillText(legacy ? '声音 · 标准' : '声音 · 轻柔', audioX + audioW / 2, audioY + audioH / 2 + 0.5);
    this.rectAudio = { x: audioX, y: audioY, w: audioW, h: audioH };

    // Grid of 12 cards.
    const pad = 12;
    const gap = 8;
    const gridTop = pTop + 90;
    const gridBottom = pTop + ph - 12;
    const cols = 2;
    const rows = Math.max(1, Math.ceil(this.cards.length / cols));
    const cardW = (pw - pad * 2 - gap) / cols;
    const cardH = Math.max(44, (gridBottom - gridTop - gap * (rows - 1)) / rows);
    const compact = cardH < 60;
    for (let i = 0; i < this.cards.length; i++) {
      const card = this.cards[i]!;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = px + pad + col * (cardW + gap);
      const y = gridTop + row * (cardH + gap);
      const locked = !card.unlocked;
      const bg = card.current
        ? 'rgba(255, 226, 180, 0.96)'
        : card.unlocked
          ? 'rgba(255, 255, 251, 0.92)'
          : 'rgba(250, 240, 226, 0.72)';
      const stroke = card.current ? '#c07a32' : 'rgba(112, 76, 44, 0.20)';
      fillRound(ctx, x, y, cardW, cardH, 14, bg, stroke, card.current ? 2 : 1);

      // Index chip.
      const dot = card.unlocked ? (card.current ? '#c47b2e' : '#8a9a5b') : '#b9a58f';
      ctx.beginPath();
      ctx.arc(x + 17, y + (compact ? 17 : 20), 5, 0, Math.PI * 2);
      ctx.fillStyle = dot;
      ctx.fill();
      ctx.fillStyle = '#8c6a4a';
      ctx.textAlign = 'left';
      ctx.font = `700 ${compact ? 10 : 11}px ${LATIN_FONT}`;
      ctx.fillText(String(card.index).padStart(2, '0'), x + 28, y + (compact ? 17 : 20) + 0.5);

      // Name.
      ctx.fillStyle = card.unlocked ? '#442814' : '#7b624d';
      ctx.font = `800 ${compact ? 13.5 : 15.5}px ${DISPLAY_FONT}`;
      ctx.fillText(truncateText(ctx, card.name, cardW - 22), x + 11, y + (compact ? 34 : 40));

      // Sub-line: category + action hint.
      const cat = CATEGORY_LABELS[card.category] ?? card.category;
      let hint: string;
      if (card.unlocked) hint = card.current ? '正在捏' : card.loaded ? '点击开捏' : '加载并开捏';
      else if (card.tier === 'rewarded_ad') hint = '看视频解锁';
      else if (card.tier === 'share_or_ad') hint = '分享或视频解锁';
      else hint = card.loaded ? '加载并开捏' : '加载并开捏';
      ctx.font = `600 ${compact ? 10 : 11}px ${DISPLAY_FONT}`;
      ctx.fillStyle = locked && card.tier !== 'free' ? '#b0642a' : '#94765b';
      ctx.fillText(truncateText(ctx, `${cat} · ${hint}`, cardW - 22), x + 11, y + cardH - (compact ? 10 : 13));
      this.rectCards.push({ id: card.id, rect: { x, y, w: cardW, h: cardH } });
    }

    // Centered dialog (unlock confirmation or DIY bagger).
    if (this.dialog) {
      if (this.dialog.kind === 'confirm') this.drawConfirm(ctx, w, h, this.dialog);
      else this.drawDiy(ctx, w, h, this.dialog);
    }
  }

  private drawConfirm(ctx: CanvasRenderingContext2D, w: number, h: number, dialog: UiDialog): void {
    ctx.fillStyle = 'rgba(24, 13, 6, 0.45)';
    ctx.fillRect(0, 0, w, h);
    const bw = Math.min(w - 52, 350);
    const hasNote = dialog.note.length > 0;
    const bh = hasNote ? 198 : 164;
    const x = (w - bw) / 2;
    const y = Math.max(this.safeTop + 40, (h - bh) / 2);
    fillRound(ctx, x, y, bw, bh, 22, 'rgba(255, 249, 238, 0.99)', 'rgba(122, 82, 48, 0.30)', 1.5);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#40240f';
    ctx.font = `800 18px ${DISPLAY_FONT}`;
    ctx.fillText(truncateText(ctx, dialog.title, bw - 32), w / 2, y + 34);
    ctx.fillStyle = '#775a41';
    ctx.font = `600 13px ${DISPLAY_FONT}`;
    const bodyLines = dialog.body.split('\n');
    for (let i = 0; i < bodyLines.length && i < 2; i++) {
      ctx.fillText(truncateText(ctx, bodyLines[i]!, bw - 40), w / 2, y + 62 + i * 20);
    }
    if (hasNote) {
      ctx.fillStyle = '#b0642a';
      ctx.font = `700 11.5px ${DISPLAY_FONT}`;
      ctx.fillText(truncateText(ctx, dialog.note, bw - 40), w / 2, y + 108);
    }
    const btnW = (bw - 44) / 2;
    const btnY = y + bh - 54;
    fillRound(ctx, x + 16, btnY, btnW, 40, 20, 'rgba(86, 55, 32, 0.10)', 'rgba(86, 55, 32, 0.20)', 1);
    ctx.fillStyle = '#5a3a22';
    ctx.font = `700 13.5px ${DISPLAY_FONT}`;
    ctx.fillText('暂不', x + 16 + btnW / 2, btnY + 20.5);
    this.rectCancel = { x: x + 16, y: btnY, w: btnW, h: 40 };
    fillRound(ctx, x + 28 + btnW, btnY, btnW, 40, 20, '#b96a28');
    ctx.fillStyle = '#fff5e3';
    ctx.fillText(truncateText(ctx, dialog.confirmLabel, btnW - 16), x + 28 + btnW + btnW / 2, btnY + 20.5);
    this.rectConfirm = { x: x + 28 + btnW, y: btnY, w: btnW, h: 40 };
  }

  private drawDiy(ctx: CanvasRenderingContext2D, w: number, h: number, dialog: UiDialog): void {
    ctx.fillStyle = 'rgba(24, 13, 6, 0.45)';
    ctx.fillRect(0, 0, w, h);
    const bw = Math.min(w - 40, 380);
    const bh = 336;
    const x = (w - bw) / 2;
    const y = Math.max(this.safeTop + 30, (h - bh) / 2);
    fillRound(ctx, x, y, bw, bh, 24, 'rgba(255, 249, 238, 0.99)', 'rgba(122, 82, 48, 0.30)', 1.5);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#40240f';
    ctx.font = `800 20px ${DISPLAY_FONT}`;
    ctx.fillText(dialog.title, x + 20, y + 32);
    ctx.fillStyle = '#8a6a4d';
    ctx.font = `600 12px ${DISPLAY_FONT}`;
    ctx.fillText(dialog.body, x + 20, y + 56);

    const closeSize = 30;
    const cx = x + bw - 14 - closeSize;
    const cy = y + 14;
    fillRound(ctx, cx, cy, closeSize, closeSize, 15, 'rgba(86, 55, 32, 0.10)', 'rgba(86, 55, 32, 0.22)', 1);
    ctx.strokeStyle = '#5a3a22';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + 10, cy + 10);
    ctx.lineTo(cx + 20, cy + 20);
    ctx.moveTo(cx + 20, cy + 10);
    ctx.lineTo(cx + 10, cy + 20);
    ctx.stroke();
    this.rectDiyClose = { x: cx, y: cy, w: closeSize, h: closeSize };

    const chipGap = 8;
    const chipW = (bw - 40 - chipGap * 2) / 3;
    const drawChips = (label: string, labels: readonly string[], selected: number, baseY: number, rects: Array<Rect | null>, prefix: string): void => {
      ctx.textAlign = 'left';
      ctx.fillStyle = '#775a41';
      ctx.font = `700 12px ${DISPLAY_FONT}`;
      ctx.fillText(label, x + 20, baseY - 14);
      for (let i = 0; i < labels.length; i++) {
        const cx2 = x + 20 + i * (chipW + chipGap);
        const on = selected === i;
        fillRound(ctx, cx2, baseY, chipW, 42, 14, on ? '#f2c07a' : 'rgba(255, 255, 251, 0.9)', on ? '#b96a28' : 'rgba(112, 76, 44, 0.24)', on ? 2 : 1);
        ctx.textAlign = 'center';
        ctx.fillStyle = on ? '#4a2b16' : '#775a41';
        ctx.font = `700 12.5px ${DISPLAY_FONT}`;
        ctx.fillText(labels[i]!, cx2 + chipW / 2, baseY + 21.5);
        rects[i] = { x: cx2, y: baseY, w: chipW, h: 42 };
      }
      void prefix;
    };
    drawChips('袋材包膜', DIY_WRAP_LABELS, this.selectedWrap, y + 102, this.rectWraps, 'wrap');
    drawChips('装填份量', DIY_FILL_LABELS, this.selectedFill, y + 178, this.rectFills, 'fill');

    ctx.textAlign = 'left';
    ctx.fillStyle = '#94765b';
    ctx.font = `600 11px ${DISPLAY_FONT}`;
    ctx.fillText('换包膜会改变袋面反光与色温，装填越满越紧绷。', x + 20, y + 248);

    const btnX = x + 20;
    const btnW = bw - 40;
    const btnY = y + bh - 58;
    fillRound(ctx, btnX, btnY, btnW, 42, 21, '#b96a28');
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fff5e3';
    ctx.font = `800 15px ${DISPLAY_FONT}`;
    ctx.fillText('装袋开捏', x + bw / 2, btnY + 21.5);
    this.rectDiyApply = { x: btnX, y: btnY, w: btnW, h: 42 };
  }

  /* ---------------------------------------------------------- three hooks */

  render(renderer: THREE.WebGLRenderer): void {
    if (this.released) return;
    if (this.dirty) {
      this.dirty = false;
      this.redraw();
    }
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    if (this.released) return;
    this.released = true;
    this.scene.clear();
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
    this.surface.width = 1;
    this.surface.height = 1;
  }
}
