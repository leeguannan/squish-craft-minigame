import * as THREE from 'three';
import type { IPlatformBridge } from '@squish-craft/platform-adapters';

interface ButtonCanvas {
  width: number;
  height: number;
  getContext(contextId: '2d'): CanvasRenderingContext2D | null;
}

const ART_WIDTH = 384;
const ART_HEIGHT = 160;
const DISPLAY_FONT = '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
const LATIN_FONT = '"Avenir Next", "Helvetica Neue", Arial, sans-serif';

const BUTTON_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BUTTON_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tButton;
  uniform float uPressed;
  varying vec2 vUv;
  void main() {
    vec4 ink = texture2D(tButton, vUv);
    if (ink.a < 0.004) discard;
    ink.rgb *= mix(1.0, 0.86, uPressed);
    gl_FragColor = ink;
    #include <colorspace_fragment>
  }
`;

function pillPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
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

function drawResetArtwork(bridge: IPlatformBridge): { canvas: ButtonCanvas; texture: THREE.CanvasTexture } {
  const surface = bridge.createCanvas({ fullscreen: false });
  const canvas = surface.native as ButtonCanvas;
  canvas.width = ART_WIDTH;
  canvas.height = ART_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context is required to rasterise the reset button');

  ctx.clearRect(0, 0, ART_WIDTH, ART_HEIGHT);
  // Soft pill with a warm inner gradient and a restrained shadow.
  ctx.save();
  ctx.shadowColor = 'rgba(23, 10, 4, 0.36)';
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 7;
  const fill = ctx.createLinearGradient(0, 14, 0, ART_HEIGHT - 14);
  fill.addColorStop(0, '#fff8e8');
  fill.addColorStop(0.56, '#ffe4af');
  fill.addColorStop(1, '#f2b96f');
  pillPath(ctx, 14, 12, ART_WIDTH - 28, ART_HEIGHT - 28, 68);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();

  pillPath(ctx, 15, 13, ART_WIDTH - 30, ART_HEIGHT - 30, 67);
  ctx.strokeStyle = 'rgba(255, 250, 234, 0.88)';
  ctx.lineWidth = 3;
  ctx.stroke();
  pillPath(ctx, 23, 21, ART_WIDTH - 46, ART_HEIGHT - 46, 59);
  ctx.strokeStyle = 'rgba(115, 60, 24, 0.20)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Re-soften glyph: a small circular arrow that echoes the one-tap reset.
  const cx = 78;
  const cy = 80;
  const radius = 25;
  ctx.strokeStyle = '#4a2411';
  ctx.fillStyle = '#4a2411';
  ctx.lineWidth = 8;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, cy, radius, -Math.PI * 0.58, Math.PI * 1.06);
  ctx.stroke();
  const endAngle = Math.PI * 1.06;
  const ex = cx + Math.cos(endAngle) * radius;
  const ey = cy + Math.sin(endAngle) * radius;
  const tx = -Math.sin(endAngle);
  const ty = Math.cos(endAngle);
  const nx = -ty;
  const ny = tx;
  ctx.beginPath();
  ctx.moveTo(ex + tx * 16, ey + ty * 16);
  ctx.lineTo(ex - tx * 5 + nx * 13, ey - ty * 5 + ny * 13);
  ctx.lineTo(ex - tx * 5 - nx * 13, ey - ty * 5 - ny * 13);
  ctx.closePath();
  ctx.fill();

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#3b2113';
  ctx.font = `900 59px ${DISPLAY_FONT}`;
  ctx.fillText('重捏', 131, 71);
  ctx.globalAlpha = 0.74;
  ctx.font = `800 18px ${LATIN_FONT}`;
  ctx.fillText('R E S E T   A L L', 135, 118);
  ctx.globalAlpha = 1;

  const texture = new THREE.CanvasTexture(canvas as unknown as HTMLCanvasElement);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.premultiplyAlpha = false;
  texture.needsUpdate = true;
  return { canvas, texture };
}

/**
 * The one-tap reset is shared by Web and WeChat: its pill is a textured quad in
 * an orthographic NDC overlay, while Game performs the hit test in viewport
 * coordinates before the gesture dispatcher sees a touch.
 */
export class ResetButton {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly geometry = new THREE.PlaneGeometry(2, 2);
  private readonly material: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly canvas: ButtonCanvas;
  private readonly texture: THREE.CanvasTexture;
  private centerNx = 0.84;
  private centerNy = 0.95;
  private halfNx = 0.13;
  private halfNy = 0.025;
  private released = false;

  constructor(bridge: IPlatformBridge) {
    const artwork = drawResetArtwork(bridge);
    this.canvas = artwork.canvas;
    this.texture = artwork.texture;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tButton: { value: this.texture },
        uPressed: { value: 0 },
      },
      vertexShader: BUTTON_VERTEX,
      fragmentShader: BUTTON_FRAGMENT,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  /** Layout uses CSS pixels, keeping the hit target and drawn pill identical at every DPR. */
  resize(cssWidth: number, cssHeight: number, safeBottom = 0): void {
    const width = Math.max(1, cssWidth);
    const height = Math.max(1, cssHeight);
    const buttonWidth = Math.min(124, Math.max(104, width * 0.26));
    const buttonHeight = buttonWidth * (ART_HEIGHT / ART_WIDTH);
    const marginRight = width <= 640 ? 14 : 22;
    const marginBottom = Math.max(width <= 640 ? 16 : 22, safeBottom + 8);
    const cx = width - marginRight - buttonWidth * 0.5;
    const cy = height - marginBottom - buttonHeight * 0.5;
    const ndcX = (cx / width) * 2 - 1;
    const ndcY = 1 - (cy / height) * 2;
    this.mesh.position.set(ndcX, ndcY, 0);
    this.mesh.scale.set(buttonWidth / width, buttonHeight / height, 1);
    this.mesh.updateMatrixWorld();
    this.centerNx = cx / width;
    this.centerNy = cy / height;
    this.halfNx = buttonWidth / (2 * width);
    this.halfNy = buttonHeight / (2 * height);
  }

  /** Coordinates are the bridge's top-left-origin normalised touch coordinates. */
  hitTest(nx: number, ny: number): boolean {
    return nx >= this.centerNx - this.halfNx && nx <= this.centerNx + this.halfNx &&
      ny >= this.centerNy - this.halfNy && ny <= this.centerNy + this.halfNy;
  }

  setPressed(pressed: boolean): void {
    this.material.uniforms.uPressed!.value = pressed ? 1 : 0;
  }

  render(renderer: THREE.WebGLRenderer): void {
    if (this.released) return;
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    if (this.released) return;
    this.released = true;
    this.scene.clear();
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
    this.canvas.width = 1;
    this.canvas.height = 1;
  }
}
