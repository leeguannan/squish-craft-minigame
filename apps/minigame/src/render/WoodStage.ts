import {
  Mesh,
  NoToneMapping,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Vector2,
  WebGLRenderer,
} from 'three';
import type { CanvasSurface } from '@squish-craft/platform-adapters';

const WOOD_VERTEX_SHADER = /* glsl */ `
  void main() {
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * Procedural pale-oak tabletop. No image textures are fetched or uploaded, so
 * the stage adds one draw call and zero network/storage weight to the package.
 */
const WOOD_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;
  uniform vec2 uResolution;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float valueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm(vec2 p) {
    float sum = 0.0;
    float amplitude = 0.5;
    mat2 rotate = mat2(0.84, 0.54, -0.54, 0.84);
    for (int i = 0; i < 5; i++) {
      sum += amplitude * valueNoise(p);
      p = rotate * p * 2.03 + vec2(17.1, 9.2);
      amplitude *= 0.5;
    }
    return sum;
  }

  void main() {
    vec2 uv = gl_FragCoord.xy / uResolution;
    float aspect = uResolution.x / max(uResolution.y, 1.0);
    vec2 p = vec2(uv.x * aspect, uv.y);

    // Domain-warped annual rings stretched along the plank direction.
    float warp = fbm(vec2(p.x * 1.65, p.y * 3.8) + vec2(2.7, 8.3));
    float detail = fbm(vec2(p.x * 4.2 + warp * 0.7, p.y * 9.0 + warp * 1.6));
    float rings = p.y * 7.4 + warp * 2.35 + detail * 0.48;
    float wave = sin(rings * 6.2831853 * 1.55 + sin(p.x * 3.2 + warp * 2.0));
    float latewood = smoothstep(-0.75, 0.72, wave);
    latewood = latewood * latewood * (3.0 - 2.0 * latewood);

    // Fine, elongated fibres and sparse warm highlights.
    float fibres = fbm(vec2(p.x * 3.4 + warp * 1.2, p.y * 62.0 + detail * 3.2));
    float pores = smoothstep(0.62, 0.86, fbm(vec2(p.x * 9.0 + warp, p.y * 115.0)));
    float streak = smoothstep(0.48, 0.9, detail);

    // Bright, warm pale-oak palette: honeyed highlights over a creamy body
    // with gentle latewood contrast so the dark glass pouch still reads clearly.
    vec3 warmOak = vec3(0.772, 0.612, 0.425);
    vec3 paleOak = vec3(0.878, 0.748, 0.573);
    vec3 honeyEdge = vec3(0.925, 0.812, 0.627);
    vec3 colour = mix(warmOak, paleOak, 0.28 + 0.52 * latewood);
    colour = mix(colour, honeyEdge, streak * 0.22);
    colour *= 0.90 + fibres * 0.17;
    colour -= pores * vec3(0.070, 0.056, 0.040);

    // Broad softbox reflection on the satin-varnished surface.
    vec2 pool = (uv - vec2(0.34, 0.61)) * vec2(0.95, 1.18);
    float softbox = exp(-dot(pool, pool) * 2.4);
    vec2 sheen = (uv - vec2(0.72, 0.35)) * vec2(1.6, 2.2);
    float bounce = exp(-dot(sheen, sheen) * 3.0);
    colour *= 0.86 + 0.26 * softbox;
    colour += vec3(0.085, 0.066, 0.042) * bounce * (0.30 + latewood * 0.35);

    // Gentle table-edge vignette focuses the eye on the empty play area.
    float vignette = smoothstep(0.94, 0.28, length((uv - 0.5) * vec2(1.08, 1.0)));
    colour *= mix(0.76, 1.0, vignette);
    colour += (hash21(gl_FragCoord.xy) - 0.5) / 255.0;
    gl_FragColor = vec4(colour, 1.0);
  }
`;

export class WoodStage {
  readonly scene = new Scene();
  readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 2);
  readonly geometry = new PlaneGeometry(2, 2, 1, 1);
  readonly material: ShaderMaterial;
  readonly mesh: Mesh<PlaneGeometry, ShaderMaterial>;
  readonly resolution = new Vector2(1, 1);

  constructor() {
    this.camera.position.z = 1;
    this.material = new ShaderMaterial({
      name: 'WoodStageMaterial',
      vertexShader: WOOD_VERTEX_SHADER,
      fragmentShader: WOOD_FRAGMENT_SHADER,
      uniforms: { uResolution: { value: this.resolution } },
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.name = 'WoodStage';
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.scene.add(this.mesh);
  }

  resize(drawingBufferWidth: number, drawingBufferHeight: number): void {
    this.resolution.set(Math.max(1, drawingBufferWidth), Math.max(1, drawingBufferHeight));
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}

export interface RendererConfiguration {
  readonly canvas: CanvasSurface;
  readonly width: number;
  readonly height: number;
  readonly pixelRatio: number;
}

export interface StageDiagnostics {
  readonly renderer: string;
  readonly webglVersion: string;
  readonly maxTextureSize: number;
}

/** Single WebGL2 renderer + stage owned by one Game instance. */
export class StageRenderer {
  readonly renderer: WebGLRenderer;
  readonly stage = new WoodStage();

  constructor(configuration: RendererConfiguration) {
    this.renderer = new WebGLRenderer({
      canvas: configuration.canvas.native as HTMLCanvasElement,
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
    });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = NoToneMapping;
    // Game composites the wooden background and the bag into one shared target,
    // then renders the OPP film and print as an overlay in the same frame.
    this.renderer.autoClear = false;
    this.renderer.info.autoReset = false;
    this.renderer.setClearColor(0xd4b88f, 1);
    this.applySize(configuration.width, configuration.height, configuration.pixelRatio);
  }

  applySize(cssWidth: number, cssHeight: number, pixelRatio: number): void {
    const width = Math.max(1, cssWidth);
    const height = Math.max(1, cssHeight);
    // Allow the opt-in adaptive render-scale loop below 1× device pixel ratio
    // (floor 0.5), while keeping the M1/M2 upper cap at 1.5× unchanged.
    const ratio = Math.min(1.5, Math.max(0.5, Number.isFinite(pixelRatio) ? pixelRatio : 1));
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    this.stage.resize(this.renderer.domElement.width, this.renderer.domElement.height);
  }

  /** Wood-only frame for standalone diagnostics; the live loop calls BagRenderer.render. */
  render(): void {
    this.renderer.clear(true, false, false);
    this.renderer.render(this.stage.scene, this.stage.camera);
  }

  diagnostics(): StageDiagnostics {
    const gl = this.renderer.getContext();
    return {
      renderer: this.renderer.capabilities.isWebGL2 ? 'WebGL2' : 'unknown',
      webglVersion: String(gl.getParameter(gl.VERSION)),
      maxTextureSize: this.renderer.capabilities.maxTextureSize,
    };
  }

  dispose(): void {
    this.stage.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
