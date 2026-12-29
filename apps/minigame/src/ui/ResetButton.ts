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
  // Quiet smoked-glass pill: present, but never competing with the egg.
  ctx.save();
  ctx.shadowColor = 'rgba(23, 10, 4, 0.30)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 6;
  const fill = ctx.createLinearGradient(0, 14, 0, ART_HEIGHT - 14);
  fill.addColorStop(0, 'rgba(73, 48, 32, 0.72)');
  fill.addColorStop(0.54, 'rgba(47, 30, 20, 0.66)');
  fill.addColorStop(1, 'rgba(30, 18, 12, 0.72)');
  pillPath(ctx, 28, 22, ART_WIDTH - 56, ART_HEIGHT - 44, 58);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();

  pillPath(ctx, 29, 23, ART_WIDTH - 58, ART_HEIGHT - 46, 57);
  const rim = ctx.createLinearGradient(0, 22, 0, ART_HEIGHT - 22);
  rim.addColorStop(0, 'rgba(255, 244, 217, 0.64)');
  rim.addColorStop(0.52, 'rgba(255, 226, 173, 0.27)');
  rim.addColorStop(1, 'rgba(255, 218, 167, 0.14)');
  ctx.strokeStyle = rim;
  ctx.lineWidth = 2.6;
  ctx.stroke();

  // Re-soften glyph: a small circular arrow that echoes the one-tap reset.
  const cx = 113;
  const cy = 80;
  const radius = 22;
  ctx.strokeStyle = 'rgba(255, 239, 205, 0.94)';
  ctx.fillStyle = 'rgba(255, 239, 205, 0.94)';
  ctx.lineWidth = 6;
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
  ctx.moveTo(ex + tx * 13, ey + ty * 13);
  ctx.lineTo(ex - tx * 4 + nx * 11, ey - ty * 4 + ny * 11);
  ctx.lineTo(ex - tx * 4 - nx * 11, ey - ty * 4 - ny * 11);
  ctx.closePath();
  ctx.fill();

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255, 246, 224, 0.97)';
  ctx.font = `800 52px ${DISPLAY_FONT}`;
  ctx.fillText('重捏', 158, 68);
  ctx.fillStyle = 'rgba(255, 227, 180, 0.66)';
  ctx.font = `700 15px ${LATIN_FONT}`;
  ctx.fillText('R E S O F T E N', 161, 110);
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
    const buttonWidth = Math.min(132, Math.max(110, width * 0.28));
    const buttonHeight = buttonWidth * (ART_HEIGHT / ART_WIDTH);
    const marginBottom = Math.max(width <= 640 ? 18 : 26, safeBottom + 12);
    const cx = width * 0.5;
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
