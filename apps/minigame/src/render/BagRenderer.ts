import * as THREE from 'three';
import type { IPlatformBridge } from '@squish-craft/platform-adapters';
import type { SquishPhysics } from '@squish-craft/physics-core';
import { resolveSkuShape, type SkuManifest } from '@squish-craft/sku-schema';
import { ResetButton } from '../ui/ResetButton';
import { createFilmPrintArtwork, type FilmPrintArtwork } from './FilmPrint';
import {
  BODY_FRAGMENT,
  BODY_VERTEX,
  COPY_FRAGMENT,
  COPY_VERTEX,
  CRUST_FRAGMENT,
  CRUST_VERTEX,
  FILM_FRAGMENT,
  FILM_VERTEX,
  PARTICLE_FRAGMENT,
  PARTICLE_VERTEX,
  PRINT_FRAGMENT,
  SHADOW_FRAGMENT,
  SHADOW_VERTEX,
} from './BagShaders';

export const BAG_VIEW = Object.freeze({
  fovDeg: 32,
  cameraZ: 4.4,
  /** Physical pouch width as a fraction of the viewport width. */
  widthFill: 0.80,
  heightFill: 0.70,
  eggDepth: 0.36,
  dentDepth: 0.34,
  crustLift: 0.020,
  detachedLift: 0.056,
});
export const BAG_PHYSICAL = Object.freeze({ width: 1.9, height: 1.95 });

const FILM_MARGIN_X = 0.108;
const FILM_MARGIN_Y = 0.153;
const FILM_RADIUS = 0.185;
const FILM_SEAL_WIDTH = 0.098;
const FILM_BASE_LIFT = 0.060;
const BODY_RINGS = 16;
const BODY_SEGMENTS = 48;
/** Slightly widened in-plane contour response (pressed squash / pushed drift). */
const CONTOUR_DISPLACEMENT_GAIN = 1.06;
const FILM_DISPLACEMENT_GAIN = 1.0;

export interface LocalPoint {
  x: number;
  y: number;
}

function fillGridUvs(columns: number, rows: number): Float32Array {
  const uvs = new Float32Array(columns * rows * 2);
  let k = 0;
  for (let iy = 0; iy < rows; iy++) {
    for (let ix = 0; ix < columns; ix++) {
      uvs[k++] = ix / (columns - 1);
      uvs[k++] = iy / (rows - 1);
    }
  }
  return uvs;
}

function makeGridIndices(columns: number, rows: number): Uint16Array {
  const indices = new Uint16Array((columns - 1) * (rows - 1) * 6);
  let k = 0;
  for (let iy = 0; iy < rows - 1; iy++) {
    for (let ix = 0; ix < columns - 1; ix++) {
      const a = iy * columns + ix;
      const b = a + 1;
      const c = a + columns;
      const d = c + 1;
      indices[k++] = a;
      indices[k++] = b;
      indices[k++] = d;
      indices[k++] = a;
      indices[k++] = d;
      indices[k++] = c;
    }
  }
  return indices;
}

function makeFullscreenGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    -1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0,
  ]), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([
    0, 0, 1, 0, 0, 1, 1, 1,
  ]), 2));
  geometry.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 2, 1, 3]), 1));
  return geometry;
}

function shaderMaterial(
  uniforms: Record<string, THREE.IUniform<unknown>>,
  vertexShader: string,
  fragmentShader: string,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
  });
}

function sealPatternAmount(pattern: string): number {
  if (pattern === 'serrated_clear') return 1;
  if (pattern === 'heat_sealed') return 0.58;
  if (pattern === 'rippled_vacuum') return 0.34;
  return 0;
}

/**
 * M1.1 beauty pass:
 *   wood → soft contact shadow → domed liquid body → bonded/detached shell cells
 *   → one instanced pearl/flake mesh → linear copy → deformable OPP + sparse print
 *   → in-canvas reset pill.
 *
 * All simulation-facing arrays and scratch objects are allocated here once.
 */
export class BagRenderer {
  readonly particleCapacity: number;
  private readonly manifest: SkuManifest;
  private readonly physics: SquishPhysics;
  private readonly domeDepth: number;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly solidScene = new THREE.Scene();
  private readonly overlayScene = new THREE.Scene();
  private readonly copyScene = new THREE.Scene();
  private readonly target: THREE.WebGLRenderTarget;
  private readonly copyGeometry: THREE.BufferGeometry;
  private readonly copyMaterial: THREE.ShaderMaterial;

  private readonly shadowGeometry: THREE.PlaneGeometry;
  private readonly shadowMaterial: THREE.ShaderMaterial;

  // Layer 2: elliptical, concentric-ring filling surface, not a screen-space disc.
  private readonly bodyGeometry: THREE.BufferGeometry;
  private readonly bodyMaterial: THREE.ShaderMaterial;
  private readonly bodyPositions: Float32Array;
  private readonly bodyNormals: Float32Array;
  private readonly bodyMix: Float32Array;
  private readonly bodyPositionAttribute: THREE.BufferAttribute;
  private readonly bodyNormalAttribute: THREE.BufferAttribute;
  private readonly bodyMixAttribute: THREE.BufferAttribute;
  private readonly bodyRingCos: Float32Array;
  private readonly bodyRingSin: Float32Array;

  // Layer 1: every Voronoi cell is real indexed geometry, morphed in place.
  private readonly crustGeometry: THREE.BufferGeometry | null = null;
  private readonly crustMaterial: THREE.ShaderMaterial | null = null;
  private readonly crustPositions: Float32Array;
  private readonly crustNormals: Float32Array;
  private readonly crustStress: Float32Array;
  /** 1 once a Voronoi plate has detached; gates the per-cell tonal seed in the shader. */
  private readonly crustDetached: Float32Array;
  private readonly crustPositionAttribute: THREE.BufferAttribute | null = null;
  private readonly crustNormalAttribute: THREE.BufferAttribute | null = null;
  private readonly crustStressAttribute: THREE.BufferAttribute | null = null;
  private readonly crustDetachedAttribute: THREE.BufferAttribute | null = null;
  private readonly crustIndices: Uint16Array;
  private readonly crustIndexAttribute: THREE.BufferAttribute | null = null;
  private readonly shardTriangleStart: Int32Array;
  private readonly shardTriangleCount: Int32Array;
  private lastCrustDetached = -1;

  // Layer 3: all garnishes in exactly one instanced draw.
  private readonly particleMesh: THREE.InstancedMesh | null = null;
  private readonly particleGeometry: THREE.PlaneGeometry | null = null;
  private readonly particleMaterial: THREE.ShaderMaterial | null = null;
  private readonly particleMatrix = new THREE.Matrix4();
  private readonly particlePosition = new THREE.Vector3();
  private readonly particleQuaternion = new THREE.Quaternion();
  private readonly particleScale = new THREE.Vector3(1, 1, 1);

  // OPP front web and its sparse printed ink share this deformed grid.
  private readonly filmMaterial: THREE.ShaderMaterial;
  private readonly printMaterial: THREE.ShaderMaterial;
  private readonly filmGeometry: THREE.BufferGeometry;
  private readonly filmPositions: Float32Array;
  private readonly filmStrain: Float32Array;
  private readonly filmPositionAttribute: THREE.BufferAttribute;
  private readonly filmStrainAttribute: THREE.BufferAttribute;
  private readonly filmColumns: number;
  private readonly filmRows: number;
  private readonly filmHalfW: number;
  private readonly filmHalfH: number;
  private readonly filmStepX: number;
  private readonly filmStepY: number;
  private readonly artwork: FilmPrintArtwork;
  private readonly resetButton: ResetButton;

  private worldHalfHeight = 1;
  private worldHalfWidth = 1;
  private disposed = false;

  constructor(
    renderer: THREE.WebGLRenderer,
    bridge: IPlatformBridge,
    manifest: SkuManifest,
    physics: SquishPhysics,
    particleCapacity: number = physics.particleCount,
  ) {
    this.manifest = manifest;
    this.physics = physics;
    this.domeDepth = resolveSkuShape(manifest.shape, manifest.physics.hasCrust).dome;
    this.particleCapacity = Math.max(physics.particleCount, Math.floor(particleCapacity));
    const visual = manifest.visual;

    this.camera = new THREE.PerspectiveCamera(BAG_VIEW.fovDeg, 1, 0.1, 26);
    this.camera.position.set(0, 0, BAG_VIEW.cameraZ);
    this.camera.lookAt(0, 0, 0);

    this.target = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    this.target.texture.colorSpace = THREE.LinearSRGBColorSpace;

    this.copyGeometry = makeFullscreenGeometry();
    this.copyMaterial = new THREE.ShaderMaterial({
      uniforms: { tScene: { value: this.target.texture } },
      vertexShader: COPY_VERTEX,
      fragmentShader: COPY_FRAGMENT,
      depthTest: false,
      depthWrite: false,
    });
    const copyMesh = new THREE.Mesh(this.copyGeometry, this.copyMaterial);
    copyMesh.frustumCulled = false;
    this.copyScene.add(copyMesh);

    // Soft oval contact on the oak, never a drawn outline around the pouch.
    this.shadowGeometry = new THREE.PlaneGeometry(physics.width * 1.62, physics.height * 1.48);
    this.shadowMaterial = shaderMaterial({}, SHADOW_VERTEX, SHADOW_FRAGMENT);
    const shadowMesh = new THREE.Mesh(this.shadowGeometry, this.shadowMaterial);
    shadowMesh.position.set(0.025, -0.055, -0.16);
    shadowMesh.renderOrder = 0;
    shadowMesh.frustumCulled = false;
    this.solidScene.add(shadowMesh);

    // ---------------------------------------------------------------- body
    const vertexCount = (BODY_RINGS + 1) * BODY_SEGMENTS;
    this.bodyPositions = new Float32Array(vertexCount * 3);
    this.bodyNormals = new Float32Array(vertexCount * 3);
    this.bodyMix = new Float32Array(vertexCount);
    this.bodyRingCos = new Float32Array(vertexCount);
    this.bodyRingSin = new Float32Array(vertexCount);
    const bodyUvs = new Float32Array(vertexCount * 2);
    let bv = 0;
    for (let ring = 0; ring <= BODY_RINGS; ring++) {
      const r = ring / BODY_RINGS;
      for (let seg = 0; seg < BODY_SEGMENTS; seg++) {
        const angle = (seg / BODY_SEGMENTS) * Math.PI * 2;
        const cs = Math.cos(angle);
        const sn = Math.sin(angle);
        this.bodyRingCos[bv] = cs;
        this.bodyRingSin[bv] = sn;
        bodyUvs[bv * 2] = r * cs;
        bodyUvs[bv * 2 + 1] = r * sn;
        bv++;
      }
    }
    const bodyIndices = new Uint16Array(BODY_RINGS * BODY_SEGMENTS * 6);
    let bk = 0;
    for (let ring = 0; ring < BODY_RINGS; ring++) {
      for (let seg = 0; seg < BODY_SEGMENTS; seg++) {
        const next = (seg + 1) % BODY_SEGMENTS;
        const a = ring * BODY_SEGMENTS + seg;
        const b = ring * BODY_SEGMENTS + next;
        const c = (ring + 1) * BODY_SEGMENTS + seg;
        const d = (ring + 1) * BODY_SEGMENTS + next;
        bodyIndices[bk++] = a;
        bodyIndices[bk++] = c;
        bodyIndices[bk++] = b;
        bodyIndices[bk++] = b;
        bodyIndices[bk++] = c;
        bodyIndices[bk++] = d;
      }
    }
    this.bodyGeometry = new THREE.BufferGeometry();
    this.bodyPositionAttribute = new THREE.BufferAttribute(this.bodyPositions, 3).setUsage(THREE.DynamicDrawUsage);
    this.bodyNormalAttribute = new THREE.BufferAttribute(this.bodyNormals, 3).setUsage(THREE.DynamicDrawUsage);
    this.bodyMixAttribute = new THREE.BufferAttribute(this.bodyMix, 1).setUsage(THREE.DynamicDrawUsage);
    this.bodyGeometry.setAttribute('position', this.bodyPositionAttribute);
    this.bodyGeometry.setAttribute('normal', this.bodyNormalAttribute);
    this.bodyGeometry.setAttribute('uv', new THREE.BufferAttribute(bodyUvs, 2));
    this.bodyGeometry.setAttribute('aMix', this.bodyMixAttribute);
    this.bodyGeometry.setIndex(new THREE.BufferAttribute(bodyIndices, 1));
    this.bodyMaterial = shaderMaterial(
      {
        uAlbumen: { value: new THREE.Color(visual.bodyColor) },
        uYolk: { value: new THREE.Color(visual.coreColor) },
        uGloss: { value: visual.gloss },
        uTime: { value: 0 },
      },
      BODY_VERTEX,
      BODY_FRAGMENT,
    );
    this.bodyMaterial.side = THREE.FrontSide;
    const bodyMesh = new THREE.Mesh(this.bodyGeometry, this.bodyMaterial);
    bodyMesh.renderOrder = 1;
    bodyMesh.frustumCulled = false;
    this.solidScene.add(bodyMesh);

    // --------------------------------------------------------------- crust
    const topo = physics.crust;
    const crustVertexCount = topo.vertexCount;
    this.crustPositions = new Float32Array(crustVertexCount * 3);
    this.crustNormals = new Float32Array(crustVertexCount * 3);
    this.crustStress = new Float32Array(crustVertexCount);
    this.crustDetached = new Float32Array(crustVertexCount);
    this.crustIndices = new Uint16Array(topo.triangles.length);
    this.shardTriangleStart = new Int32Array(Math.max(1, physics.shardCount)).fill(-1);
    this.shardTriangleCount = new Int32Array(Math.max(1, physics.shardCount));
    for (let t = 0; t + 2 < topo.triangles.length; t += 3) {
      const s = topo.vertexShard[topo.triangles[t] ?? 0] ?? 0;
      if (s < this.shardTriangleStart.length) {
        if (this.shardTriangleStart[s] === -1) this.shardTriangleStart[s] = t;
        this.shardTriangleCount[s] = (this.shardTriangleCount[s] ?? 0) + 1;
      }
    }
    if (physics.hasCrust && crustVertexCount > 0 && topo.triangles.length > 0) {
      this.crustGeometry = new THREE.BufferGeometry();
      this.crustPositionAttribute = new THREE.BufferAttribute(this.crustPositions, 3).setUsage(THREE.DynamicDrawUsage);
      this.crustNormalAttribute = new THREE.BufferAttribute(this.crustNormals, 3).setUsage(THREE.DynamicDrawUsage);
      this.crustStressAttribute = new THREE.BufferAttribute(this.crustStress, 1).setUsage(THREE.DynamicDrawUsage);
      this.crustDetachedAttribute = new THREE.BufferAttribute(this.crustDetached, 1).setUsage(THREE.DynamicDrawUsage);
      this.crustIndexAttribute = new THREE.BufferAttribute(this.crustIndices, 1).setUsage(THREE.DynamicDrawUsage);
      // One static tonal seed per Voronoi shard; shared by all its vertices.
      const crustShades = new Float32Array(crustVertexCount);
      for (let v = 0; v < crustVertexCount; v++) {
        const shard = topo.vertexShard[v] ?? 0;
        const raw = Math.sin((shard + 1.37) * 27.913) * 43758.5453;
        crustShades[v] = raw - Math.floor(raw);
      }
      this.crustGeometry.setAttribute('position', this.crustPositionAttribute);
      this.crustGeometry.setAttribute('normal', this.crustNormalAttribute);
      this.crustGeometry.setAttribute('aStress', this.crustStressAttribute);
      this.crustGeometry.setAttribute('aDetached', this.crustDetachedAttribute);
      this.crustGeometry.setAttribute('aShade', new THREE.BufferAttribute(crustShades, 1));
      this.crustGeometry.setIndex(this.crustIndexAttribute);
      this.crustMaterial = shaderMaterial(
        {
          uCrust: { value: new THREE.Color(visual.crustColor) },
          uCrustShade: { value: new THREE.Color(visual.crustShadeColor) },
          uGloss: { value: visual.gloss },
        },
        CRUST_VERTEX,
        CRUST_FRAGMENT,
      );
      this.crustMaterial.side = THREE.DoubleSide;
      const crustMesh = new THREE.Mesh(this.crustGeometry, this.crustMaterial);
      crustMesh.renderOrder = 2;
      crustMesh.frustumCulled = false;
      this.solidScene.add(crustMesh);
      this.rebuildCrustOrder(physics.detachedCount);
    }

    // ------------------------------------------------------------ particles
    if (physics.particleCount > 0) {
      this.particleGeometry = new THREE.PlaneGeometry(1, 1);
      const kinds = new Float32Array(this.particleCapacity);
      for (let i = 0; i < this.particleCapacity; i++) {
        // A fixed, non-striped blend: more pearls than stars, both well mixed.
        const raw = Math.sin((i + 1) * 18.731 + 2.17) * 43758.5453;
        const hash = raw - Math.floor(raw);
        kinds[i] = hash > 0.66 ? 1 : 0;
      }
      this.particleGeometry.setAttribute('aKind', new THREE.InstancedBufferAttribute(kinds, 1));
      this.particleMaterial = shaderMaterial(
        { uTime: { value: 0 }, uGloss: { value: visual.gloss } },
        PARTICLE_VERTEX,
        PARTICLE_FRAGMENT,
      );
      this.particleMesh = new THREE.InstancedMesh(this.particleGeometry, this.particleMaterial, this.particleCapacity);
      this.particleMesh.count = physics.particleCount;
      this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      const colour = new THREE.Color();
      for (let i = 0; i < this.particleCapacity; i++) {
        // Gold flakes lean toward the warmer second/third pearls; beads mix all.
        const isStar = kinds[i]! > 0.5;
        colour.set(visual.crumbColors[isStar ? (i % 2 === 0 ? 2 : 1) : i % 3]!);
        this.particleMesh.setColorAt(i, colour);
      }
      if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
      this.particleMesh.renderOrder = 3;
      this.particleMesh.frustumCulled = false;
      this.solidScene.add(this.particleMesh);
    }

    // ------------------------------------------------------------- OPP web
    this.filmHalfW = physics.halfW + FILM_MARGIN_X;
    this.filmHalfH = physics.halfH + FILM_MARGIN_Y;
    this.filmColumns = physics.nx >= 44 ? 33 : 25;
    this.filmRows = physics.ny >= 40 ? 29 : 21;
    this.filmStepX = (this.filmHalfW * 2) / (this.filmColumns - 1);
    this.filmStepY = (this.filmHalfH * 2) / (this.filmRows - 1);
    const filmVertexCount = this.filmColumns * this.filmRows;
    this.filmPositions = new Float32Array(filmVertexCount * 3);
    this.filmStrain = new Float32Array(filmVertexCount);
    this.filmGeometry = new THREE.BufferGeometry();
    this.filmPositionAttribute = new THREE.BufferAttribute(this.filmPositions, 3).setUsage(THREE.DynamicDrawUsage);
    this.filmStrainAttribute = new THREE.BufferAttribute(this.filmStrain, 1).setUsage(THREE.DynamicDrawUsage);
    this.filmGeometry.setAttribute('position', this.filmPositionAttribute);
    this.filmGeometry.setAttribute('uv', new THREE.BufferAttribute(fillGridUvs(this.filmColumns, this.filmRows), 2));
    this.filmGeometry.setAttribute('aStrain', this.filmStrainAttribute);
    this.filmGeometry.setIndex(new THREE.BufferAttribute(makeGridIndices(this.filmColumns, this.filmRows), 1));

    this.filmMaterial = shaderMaterial(
      {
        tScene: { value: this.target.texture },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uFilmHalf: { value: new THREE.Vector2(this.filmHalfW, this.filmHalfH) },
        uFilmRadius: { value: FILM_RADIUS },
        uTint: { value: new THREE.Color(visual.plasticTint) },
        uGloss: { value: visual.gloss },
        uWrinkle: { value: manifest.bagStyle.wrinkleIntensity },
        uSerration: { value: sealPatternAmount(manifest.bagStyle.sealPattern) },
        uEnergy: { value: 0 },
        uSealWidth: { value: FILM_SEAL_WIDTH },
      },
      FILM_VERTEX,
      FILM_FRAGMENT,
    );
    this.artwork = createFilmPrintArtwork(bridge, visual);
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    this.artwork.texture.anisotropy = Math.min(8, Math.max(1, Number.isFinite(maxAniso) ? maxAniso : 1));
    this.printMaterial = shaderMaterial(
      {
        tPrint: { value: this.artwork.texture },
        tScene: { value: this.target.texture },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uPrintOpacity: { value: 0.93 },
      },
      FILM_VERTEX,
      PRINT_FRAGMENT,
    );
    const printMesh = new THREE.Mesh(this.filmGeometry, this.printMaterial);
    printMesh.renderOrder = 0;
    printMesh.frustumCulled = false;
    this.overlayScene.add(printMesh);
    const filmMesh = new THREE.Mesh(this.filmGeometry, this.filmMaterial);
    filmMesh.renderOrder = 1;
    filmMesh.frustumCulled = false;
    this.overlayScene.add(filmMesh);

    this.resetButton = new ResetButton(bridge);
    const bufferWidth = renderer.domElement.width;
    const bufferHeight = renderer.domElement.height;
    this.resize(bufferWidth > 0 ? bufferWidth : 1, bufferHeight > 0 ? bufferHeight : 1);
    this.updateDynamicLayers();
  }

  get gridColumns(): number {
    return this.physics.nx;
  }

  get gridRows(): number {
    return this.physics.ny;
  }

  /** Convert top-left-origin normalised touch coordinates into pouch-local physics units. */
  screenToLocal(nx: number, ny: number, out: LocalPoint): void {
    out.x = (nx * 2 - 1) * this.worldHalfWidth;
    out.y = (1 - ny * 2) * this.worldHalfHeight;
  }

  /** Convert a screen-space delta (x right, y down) to pouch-local units per event. */
  screenVectorToLocal(dx: number, dy: number, out: LocalPoint): void {
    out.x = dx * 2 * this.worldHalfWidth;
    out.y = -dy * 2 * this.worldHalfHeight;
  }

  resize(
    drawingBufferWidth: number,
    drawingBufferHeight: number,
    cssWidth: number = drawingBufferWidth,
    cssHeight: number = drawingBufferHeight,
    safeAreaBottom: number = 0,
  ): void {
    if (this.disposed) return;
    const w = Math.max(1, Math.floor(drawingBufferWidth));
    const h = Math.max(1, Math.floor(drawingBufferHeight));
    this.target.setSize(w, h);
    const aspect = w / h;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    const baseHalfHeight = Math.tan(THREE.MathUtils.degToRad(BAG_VIEW.fovDeg) * 0.5) * BAG_VIEW.cameraZ;
    const baseHalfWidth = baseHalfHeight * aspect;
    const bagScale = Math.min(
      (baseHalfWidth * 2 * BAG_VIEW.widthFill) / this.physics.width,
      (baseHalfHeight * 2 * BAG_VIEW.heightFill) / this.physics.height,
    );
    this.camera.position.z = BAG_VIEW.cameraZ / bagScale;
    this.camera.updateMatrixWorld();
    this.worldHalfHeight = baseHalfHeight / bagScale;
    this.worldHalfWidth = baseHalfWidth / bagScale;
    this.filmMaterial.uniforms.uResolution!.value.set(w, h);
    this.printMaterial.uniforms.uResolution!.value.set(w, h);
    this.resetButton.resize(cssWidth, cssHeight, safeAreaBottom);
  }

  hitTestResetButton(nx: number, ny: number): boolean {
    return this.resetButton.hitTest(nx, ny);
  }

  setResetPressed(pressed: boolean): void {
    this.resetButton.setPressed(pressed);
  }

  /**
   * DIY bagger: re-tints the outer film and scales its gloss. Purely visual
   * uniform writes (no allocation per frame, no rebuild).
   */
  setDiyLook(tintHex: string, glossScale: number): void {
    const filmTint = this.filmMaterial.uniforms.uTint?.value as THREE.Color | undefined;
    if (filmTint) filmTint.set(tintHex);
    const bodyGloss = this.bodyMaterial.uniforms.uGloss;
    if (bodyGloss) {
      bodyGloss.value = Math.max(0.02, Math.min(2.5, this.manifest.visual.gloss * (Number.isFinite(glossScale) ? glossScale : 1)));
    }
  }

  render(renderer: THREE.WebGLRenderer, backgroundScene: THREE.Scene, backgroundCamera: THREE.Camera): void {
    if (this.disposed) return;
    this.updateDynamicLayers();
    renderer.info.reset();
    renderer.setRenderTarget(this.target);
    renderer.clear(true, false, false);
    renderer.render(backgroundScene, backgroundCamera);
    renderer.render(this.solidScene, this.camera);
    renderer.setRenderTarget(null);
    renderer.clear(true, false, false);
    renderer.render(this.copyScene, this.camera);
    renderer.render(this.overlayScene, this.camera);
    this.resetButton.render(renderer);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.solidScene.clear();
    this.overlayScene.clear();
    this.copyScene.clear();
    this.copyGeometry.dispose();
    this.copyMaterial.dispose();
    this.shadowGeometry.dispose();
    this.shadowMaterial.dispose();
    this.bodyGeometry.dispose();
    this.bodyMaterial.dispose();
    this.crustGeometry?.dispose();
    this.crustMaterial?.dispose();
    this.particleMesh?.dispose();
    this.particleGeometry?.dispose();
    this.particleMaterial?.dispose();
    this.filmGeometry.dispose();
    this.filmMaterial.dispose();
    this.printMaterial.dispose();
    this.artwork.dispose();
    this.resetButton.dispose();
    this.target.dispose();
  }

  private sampleField(field: Float32Array, x: number, y: number): number {
    const p = this.physics;
    let gx = (x + p.halfW) / p.spacingX;
    let gy = (y + p.halfH) / p.spacingY;
    gx = gx < 0 ? 0 : gx > p.nx - 1 ? p.nx - 1 : gx;
    gy = gy < 0 ? 0 : gy > p.ny - 1 ? p.ny - 1 : gy;
    const ix0 = Math.floor(gx);
    const iy0 = Math.floor(gy);
    const ix1 = ix0 + 1 < p.nx ? ix0 + 1 : ix0;
    const iy1 = iy0 + 1 < p.ny ? iy0 + 1 : iy0;
    const fx = gx - ix0;
    const fy = gy - iy0;
    const a = field[iy0 * p.nx + ix0] ?? 0;
    const b = field[iy0 * p.nx + ix1] ?? 0;
    const c = field[iy1 * p.nx + ix0] ?? 0;
    const d = field[iy1 * p.nx + ix1] ?? 0;
    return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
  }

  /** Data-driven superellipse dome; same silhouette math the solver uses for gates. */
  private bodySurface(x: number, y: number): number {
    const p = this.physics;
    const ay = p.eggHalfH;
    const yN = y / ay;
    const flank = p.eggHalfW * Math.max(0.2, 1 + p.bodyTaper * yN);
    const xN = x / flank;
    const e = p.bodyExponent;
    const rn = Math.pow(Math.pow(Math.abs(xN), e) + Math.pow(Math.abs(yN), e), 1 / e);
    return this.domeDepth * Math.sqrt(Math.max(0.00035, 1 - Math.pow(Math.min(rn, 0.9999), e)));
  }

  /** Attached cells first, then detached cells, so loose shell floats over the seam. */
  private rebuildCrustOrder(detachedCount: number): void {
    const topo = this.physics.crust;
    const triangles = topo.triangles;
    let write = 0;
    for (let pass = 0; pass < 2; pass++) {
      for (let s = 0; s < this.physics.shardCount; s++) {
        const detached = this.physics.shardAttached[s] !== 1;
        if ((pass === 0 && detached) || (pass === 1 && !detached)) continue;
        const start = this.shardTriangleStart[s] ?? -1;
        const count = (this.shardTriangleCount[s] ?? 0) * 3;
        if (start < 0) continue;
        for (let k = 0; k < count; k++) this.crustIndices[write++] = triangles[start + k] ?? 0;
      }
    }
    if (this.crustIndexAttribute) this.crustIndexAttribute.needsUpdate = true;
    this.lastCrustDetached = detachedCount;
  }

  private updateDynamicLayers(): void {
    const physics = this.physics;
    const p = this.physics;
    const time = physics.timeSec;
    if (this.crustIndexAttribute && this.lastCrustDetached !== physics.detachedCount) {
      this.rebuildCrustOrder(physics.detachedCount);
    }
    this.bodyMaterial.uniforms.uTime!.value = time;
    if (this.particleMaterial) this.particleMaterial.uniforms.uTime!.value = time;

    const ax = p.eggHalfW;
    const ay = p.eggHalfH;
    const height = p.heightField;
    const dentDepth = BAG_VIEW.dentDepth;
    const eps = 0.018;
    const shapePower = 2 / p.bodyExponent;

    // ------------------------------------------------------- liquid body
    const bPos = this.bodyPositions;
    const bNorm = this.bodyNormals;
    const bMix = this.bodyMix;
    let vi = 0;
    for (let ring = 0; ring <= BODY_RINGS; ring++) {
      const r = ring / BODY_RINGS;
      for (let seg = 0; seg < BODY_SEGMENTS; seg++) {
        const ca = this.bodyRingCos[vi]!;
        const sa = this.bodyRingSin[vi]!;
        const baseX = (ca < 0 ? -1 : 1) * Math.pow(Math.abs(ca), shapePower) * ax * r;
        const baseY = (sa < 0 ? -1 : 1) * Math.pow(Math.abs(sa), shapePower) * ay * r;
        const hy = baseY;
        const hx = baseX * (1 + p.bodyTaper * (baseY / ay));
        const ox = this.sampleField(p.offsetX, hx, hy);
        const oy = this.sampleField(p.offsetY, hx, hy);
        const h = this.sampleField(height, hx, hy);
        const k = vi * 3;
        bPos[k] = hx + ox * CONTOUR_DISPLACEMENT_GAIN;
        bPos[k + 1] = hy + oy * CONTOUR_DISPLACEMENT_GAIN;
        bPos[k + 2] = this.bodySurface(hx, hy) + (h - 1) * dentDepth;

        const dhx = (this.sampleField(height, hx + eps, hy) - this.sampleField(height, hx - eps, hy)) / (2 * eps);
        const dhy = (this.sampleField(height, hx, hy + eps) - this.sampleField(height, hx, hy - eps)) / (2 * eps);
        const domeEps = 0.012;
        const domeDx = (this.bodySurface(hx + domeEps, hy) - this.bodySurface(hx - domeEps, hy)) / (2 * domeEps);
        const domeDy = (this.bodySurface(hx, hy + domeEps) - this.bodySurface(hx, hy - domeEps)) / (2 * domeEps);
        const dzdx = domeDx + dhx * dentDepth;
        const dzdy = domeDy + dhy * dentDepth;
        const invLen = 1 / Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1);
        bNorm[k] = -dzdx * invLen;
        bNorm[k + 1] = -dzdy * invLen;
        bNorm[k + 2] = invLen;
        bMix[vi] = this.sampleField(p.mix, hx, hy);
        vi++;
      }
    }
    this.bodyPositionAttribute.needsUpdate = true;
    this.bodyNormalAttribute.needsUpdate = true;
    this.bodyMixAttribute.needsUpdate = true;

    // ---------------------------------------------------------- eggshell
    if (this.crustGeometry && this.crustPositionAttribute && this.crustNormalAttribute && this.crustStressAttribute && this.crustDetachedAttribute) {
      const topo = p.crust;
      const cPos = this.crustPositions;
      const cNorm = this.crustNormals;
      const cStress = this.crustStress;
      const cDetached = this.crustDetached;
      const epsC = 0.013;
      for (let v = 0; v < topo.vertexCount; v++) {
        const s = topo.vertexShard[v] ?? 0;
        const lx = topo.vertexLocalX[v] ?? 0;
        const ly = topo.vertexLocalY[v] ?? 0;
        const k = v * 3;
        if (p.shardAttached[s] === 1) {
          const hx = topo.vertexHomeX[v] ?? 0;
          const hy = topo.vertexHomeY[v] ?? 0;
          const ox = this.sampleField(p.offsetX, hx, hy);
          const oy = this.sampleField(p.offsetY, hx, hy);
          const h = this.sampleField(height, hx, hy);
          cPos[k] = hx + ox * CONTOUR_DISPLACEMENT_GAIN;
          cPos[k + 1] = hy + oy * CONTOUR_DISPLACEMENT_GAIN;
          cPos[k + 2] = this.bodySurface(hx, hy) + (h - 1) * dentDepth + BAG_VIEW.crustLift;

          const dhx = (this.sampleField(height, hx + epsC, hy) - this.sampleField(height, hx - epsC, hy)) / (2 * epsC);
          const dhy = (this.sampleField(height, hx, hy + epsC) - this.sampleField(height, hx, hy - epsC)) / (2 * epsC);
          const domeEps = 0.012;
          const domeDx = (this.bodySurface(hx + domeEps, hy) - this.bodySurface(hx - domeEps, hy)) / (2 * domeEps);
          const domeDy = (this.bodySurface(hx, hy + domeEps) - this.bodySurface(hx, hy - domeEps)) / (2 * domeEps);
          const dzdx = domeDx + dhx * dentDepth;
          const dzdy = domeDy + dhy * dentDepth;
          const invLen = 1 / Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1);
          cNorm[k] = -dzdx * invLen;
          cNorm[k + 1] = -dzdy * invLen;
          cNorm[k + 2] = invLen;
          cStress[v] = p.shardStress[s] ?? 0;
        } else {
          const angle = p.shardAngle[s] ?? 0;
          const scale = p.shardScale[s] ?? 0.9;
          const cs = Math.cos(angle);
          const sn = Math.sin(angle);
          const rx = (lx * cs - ly * sn) * scale;
          const ry = (lx * sn + ly * cs) * scale;
          const homeX = (topo.homeX[s] ?? 0) + lx;
          const homeY = (topo.homeY[s] ?? 0) + ly;
          const centerDome = this.bodySurface(topo.homeX[s] ?? 0, topo.homeY[s] ?? 0);
          const localDome = (this.bodySurface(homeX, homeY) - centerDome) * scale;
          cPos[k] = (p.shardX[s] ?? 0) + rx;
          cPos[k + 1] = (p.shardY[s] ?? 0) + ry;
          cPos[k + 2] = centerDome + localDome + BAG_VIEW.detachedLift + (1 - scale) * 0.12;

          // Rotate the shell's rest-surface normal with the rigid cell.
          const domeEps = 0.012;
          const restX = -(this.bodySurface(homeX + domeEps, homeY) - this.bodySurface(homeX - domeEps, homeY)) / (2 * domeEps);
          const restY = -(this.bodySurface(homeX, homeY + domeEps) - this.bodySurface(homeX, homeY - domeEps)) / (2 * domeEps);
          const invRest = 1 / Math.sqrt(restX * restX + restY * restY + 1);
          const nx0 = restX * invRest;
          const ny0 = restY * invRest;
          const nz0 = invRest;
          const rnx = nx0 * cs - ny0 * sn;
          const rny = nx0 * sn + ny0 * cs;
          const invRot = 1 / Math.sqrt(rnx * rnx + rny * rny + nz0 * nz0);
          cNorm[k] = rnx * invRot;
          cNorm[k + 1] = rny * invRot;
          cNorm[k + 2] = nz0 * invRot;
          cStress[v] = 0;
        }
        cDetached[v] = p.shardAttached[s] === 1 ? 0 : 1;
      }
      this.crustPositionAttribute.needsUpdate = true;
      this.crustNormalAttribute.needsUpdate = true;
      this.crustStressAttribute.needsUpdate = true;
      this.crustDetachedAttribute.needsUpdate = true;
    }

    // ------------------------------------------ single instanced garnish
    if (this.particleMesh) {
      const radius = p.particleRadius;
      const aspect = this.manifest.visual.particleAspect;
      const count = p.particleCount;
      for (let i = 0; i < count; i++) {
        const raw = Math.sin((i + 1) * 18.731 + 2.17) * 43758.5453;
        const kind = raw - Math.floor(raw) > 0.66 ? 1 : 0;
        const rawSize = Math.sin((i + 1) * 47.113 + 0.73) * 31573.213;
        const size = rawSize - Math.floor(rawSize);
        const flake = kind === 1;
        const diameter = flake
          ? radius * aspect * (1.72 + 0.26 * size)
          : radius * 2 * (0.82 + 0.30 * size);
        const sx = flake ? diameter * (0.88 + 0.18 * size) : diameter;
        const sy = flake ? diameter * (1.06 - 0.14 * size) : diameter;
        const angle = p.particleAngle[i] ?? 0;
        const halfAngle = angle * 0.5;
        this.particlePosition.set(p.particleX[i] ?? 0, p.particleY[i] ?? 0, -0.020 + size * 0.012);
        this.particleQuaternion.set(0, 0, Math.sin(halfAngle), Math.cos(halfAngle));
        this.particleScale.set(sx, sy, 1);
        this.particleMatrix.compose(this.particlePosition, this.particleQuaternion, this.particleScale);
        this.particleMesh.setMatrixAt(i, this.particleMatrix);
      }
      this.particleMesh.instanceMatrix.needsUpdate = true;
    }

    this.updateFilm();
  }

  private updateFilm(): void {
    const p = this.physics;
    const halfW = p.halfW;
    const halfH = p.halfH;
    const positions = this.filmPositions;
    const strain = this.filmStrain;
    let k = 0;
    let v = 0;
    let energySum = 0;
    for (let iy = 0; iy < this.filmRows; iy++) {
      const fy = -this.filmHalfH + iy * this.filmStepY;
      const sy = fy < -halfH ? -halfH : fy > halfH ? halfH : fy;
      for (let ix = 0; ix < this.filmColumns; ix++) {
        const fx = -this.filmHalfW + ix * this.filmStepX;
        const sx = fx < -halfW ? -halfW : fx > halfW ? halfW : fx;
        const ox = this.sampleField(p.offsetX, sx, sy);
        const oy = this.sampleField(p.offsetY, sx, sy);
        const pressure = this.sampleField(p.pressure, sx, sy);
        const hDev = Math.abs(this.sampleField(p.heightField, sx, sy) - 1);
        const hVel = Math.abs(this.sampleField(p.heightVelocity, sx, sy));
        const flow = Math.hypot(this.sampleField(p.flowX, sx, sy), this.sampleField(p.flowY, sx, sy));
        const energy = Math.min(1.35, pressure * 0.58 + hDev * 0.54 + hVel * 0.045 + flow * 0.075);
        positions[k++] = fx + ox * FILM_DISPLACEMENT_GAIN;
        positions[k++] = fy + oy * FILM_DISPLACEMENT_GAIN;
        positions[k++] = FILM_BASE_LIFT + energy * 0.052;
        strain[v++] = energy;
        energySum += energy;
      }
    }
    this.filmPositionAttribute.needsUpdate = true;
    this.filmStrainAttribute.needsUpdate = true;
    this.filmMaterial.uniforms.uEnergy!.value = energySum / Math.max(1, v);
  }
}
