import * as THREE from 'three';
import type { IPlatformBridge } from '@squish-craft/platform-adapters';
import type { SquishPhysics } from '@squish-craft/physics-core';
import type { SkuManifest } from '@squish-craft/sku-schema';
import { createFilmPrintArtwork, type FilmPrintArtwork } from './FilmPrint';
import { ResetButton } from '../ui/ResetButton';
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

/** Shared camera and thickness calibration; all colour and feel stay in manifests. */
export const BAG_VIEW = Object.freeze({
  fovDeg: 32,
  cameraZ: 4.4,
  widthFill: 0.84,
  heightFill: 0.64,
  bodyDepth: 0.30,
  crustLift: 0.014,
  particleLift: 0.032,
  filmLift: 0.023,
});

/** Canonical pouch dimensions in physics units. */
export const BAG_PHYSICAL = Object.freeze({ width: 1.9, height: 1.52 });

export interface LocalPoint {
  x: number;
  y: number;
}

interface ParticleUniforms {
  [uniform: string]: THREE.IUniform<unknown>;
  uTime: THREE.IUniform<number>;
  uGloss: THREE.IUniform<number>;
}

const FILM_MARGIN_X = 0.10;
const FILM_MARGIN_Y = 0.11;
const CRUST_SHRINK_ATTACHED = 0.964;
const CRUST_SHRINK_DETACHED = 0.958;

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
    -1, -1, 0,
    1, -1, 0,
    -1, 1, 0,
    1, 1, 0,
  ]), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([
    0, 0,
    1, 0,
    0, 1,
    1, 1,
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

/**
 * Four-layer renderer:
 *   solid pass -> procedural wood + contact shadow + gel + shell + 110 instanced particles
 *   composite  -> screen copy, optically refractive OPP film, deformable print
 *
 * The frame path only writes into preallocated typed arrays and matrix scratch.
 */
export class BagRenderer {
  readonly particleCapacity: number;
  private readonly manifest: SkuManifest;
  private readonly physics: SquishPhysics;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly solidScene = new THREE.Scene();
  private readonly overlayScene = new THREE.Scene();
  private readonly copyScene = new THREE.Scene();
  private readonly target: THREE.WebGLRenderTarget;

  private readonly copyGeometry: THREE.BufferGeometry;
  private readonly copyMaterial: THREE.ShaderMaterial;

  private readonly shadowGeometry: THREE.PlaneGeometry;
  private readonly shadowMaterial: THREE.ShaderMaterial;
  private readonly bodyGeometry: THREE.BufferGeometry;
  private readonly bodyMaterial: THREE.ShaderMaterial;
  private readonly bodyPositions: Float32Array;
  private readonly bodyNormals: Float32Array;
  private readonly bodyMix: Float32Array;
  private readonly bodyOpen: Float32Array;
  private readonly bodyPositionAttribute: THREE.BufferAttribute;
  private readonly bodyNormalAttribute: THREE.BufferAttribute;
  private readonly bodyMixAttribute: THREE.BufferAttribute;
  private readonly bodyOpenAttribute: THREE.BufferAttribute;

  private readonly crustGeometry: THREE.BufferGeometry | null = null;
  private readonly crustMaterial: THREE.ShaderMaterial | null = null;
  private readonly crustPositions: Float32Array;
  private readonly crustNormals: Float32Array;
  private readonly crustStress: Float32Array;
  private readonly crustShade: Float32Array;
  private readonly crustPositionAttribute: THREE.BufferAttribute | null = null;
  private readonly crustNormalAttribute: THREE.BufferAttribute | null = null;
  private readonly crustStressAttribute: THREE.BufferAttribute | null = null;
  private readonly crustShadeAttribute: THREE.BufferAttribute | null = null;

  private readonly particleMesh: THREE.InstancedMesh | null = null;
  private readonly particleGeometry: THREE.CircleGeometry | null = null;
  private readonly particleMaterial: THREE.ShaderMaterial | null = null;
  private readonly particleMatrix = new THREE.Matrix4();
  private readonly particlePosition = new THREE.Vector3();
  private readonly particleQuaternion = new THREE.Quaternion();
  private readonly particleScale = new THREE.Vector3();

  private readonly filmMaterial: THREE.ShaderMaterial;
  private readonly printMaterial: THREE.ShaderMaterial;
  private readonly filmGeometry: THREE.BufferGeometry;
  private readonly filmPositions: Float32Array;
  private readonly filmStrain: Float32Array;
  private readonly filmSlope: Float32Array;
  private readonly filmPositionAttribute: THREE.BufferAttribute;
  private readonly filmStrainAttribute: THREE.BufferAttribute;
  private readonly filmSlopeAttribute: THREE.BufferAttribute;
  private readonly filmColumns: number;
  private readonly filmRows: number;
  private readonly filmHalfW: number;
  private readonly filmHalfH: number;
  private readonly filmStepX: number;
  private readonly filmStepY: number;
  private readonly artwork: FilmPrintArtwork;
  private readonly resetButton: ResetButton;
  private readonly shardShadeSeed: Float32Array;

  private worldHalfHeight = 1;
  private worldHalfWidth = 1;
  private bagScale = 1;
  private filmEnergy = 0;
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
    this.particleCapacity = Math.max(physics.particleCount, Math.floor(particleCapacity));
    const visual = manifest.visual;

    this.camera = new THREE.PerspectiveCamera(BAG_VIEW.fovDeg, 1, 0.1, 24);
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

    // Full-screen linear copy from the offscreen beauty pass.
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

    // Contact shadow on the wooden tabletop.
    const shadowW = physics.width + 0.78;
    const shadowH = physics.height + 0.82;
    this.shadowGeometry = new THREE.PlaneGeometry(shadowW, shadowH);
    this.shadowMaterial = shaderMaterial(
      {
        uSize: { value: new THREE.Vector2(shadowW, shadowH) },
        uHalf: { value: new THREE.Vector2(physics.halfW, physics.halfH) },
        uRadius: { value: physics.cornerRadius },
      },
      SHADOW_VERTEX,
      SHADOW_FRAGMENT,
    );
    const shadowMesh = new THREE.Mesh(this.shadowGeometry, this.shadowMaterial);
    shadowMesh.position.z = -0.14;
    shadowMesh.renderOrder = 0;
    shadowMesh.frustumCulled = false;
    this.solidScene.add(shadowMesh);

    // Layer 1/2: gel surface with height-derived normals and colour-mixing field.
    this.bodyPositions = new Float32Array(physics.nodeCount * 3);
    this.bodyNormals = new Float32Array(physics.nodeCount * 3);
    this.bodyMix = new Float32Array(physics.nodeCount);
    this.bodyOpen = new Float32Array(physics.nodeCount);
    this.bodyGeometry = new THREE.BufferGeometry();
    this.bodyPositionAttribute = new THREE.BufferAttribute(this.bodyPositions, 3).setUsage(THREE.DynamicDrawUsage);
    this.bodyNormalAttribute = new THREE.BufferAttribute(this.bodyNormals, 3).setUsage(THREE.DynamicDrawUsage);
    this.bodyMixAttribute = new THREE.BufferAttribute(this.bodyMix, 1).setUsage(THREE.DynamicDrawUsage);
    this.bodyOpenAttribute = new THREE.BufferAttribute(this.bodyOpen, 1).setUsage(THREE.DynamicDrawUsage);
    this.bodyGeometry.setAttribute('position', this.bodyPositionAttribute);
    this.bodyGeometry.setAttribute('normal', this.bodyNormalAttribute);
    this.bodyGeometry.setAttribute('uv', new THREE.BufferAttribute(fillGridUvs(physics.nx, physics.ny), 2));
    this.bodyGeometry.setAttribute('aMix', this.bodyMixAttribute);
    this.bodyGeometry.setAttribute('aOpen', this.bodyOpenAttribute);
    this.bodyGeometry.setIndex(new THREE.BufferAttribute(makeGridIndices(physics.nx, physics.ny), 1));
    this.bodyMaterial = shaderMaterial(
      {
        uBody: { value: new THREE.Color(visual.bodyColor) },
        uCore: { value: new THREE.Color(visual.coreColor) },
        uBagSize: { value: new THREE.Vector2(physics.width, physics.height) },
        uCorner: { value: physics.cornerRadius },
        uGloss: { value: visual.gloss },
        uTime: { value: 0 },
      },
      BODY_VERTEX,
      BODY_FRAGMENT,
    );
    const bodyMesh = new THREE.Mesh(this.bodyGeometry, this.bodyMaterial);
    bodyMesh.renderOrder = 1;
    bodyMesh.frustumCulled = false;
    this.solidScene.add(bodyMesh);

    // Layer 3: each Voronoi shard is real indexed geometry, morphed in place.
    const vertexCount = physics.crust.vertexCount;
    this.crustPositions = new Float32Array(vertexCount * 3);
    this.crustNormals = new Float32Array(vertexCount * 3);
    this.crustStress = new Float32Array(vertexCount);
    this.crustShade = new Float32Array(vertexCount);
    this.shardShadeSeed = new Float32Array(Math.max(1, physics.shardCount));
    for (let s = 0; s < physics.shardCount; s++) {
      const raw = Math.sin((s + 1) * 12.9898 + 4.1414) * 43758.5453;
      const seed = raw - Math.floor(raw);
      this.shardShadeSeed[s] = seed;
    }
    if (physics.hasCrust && vertexCount > 0 && physics.crust.triangles.length > 0) {
      for (let v = 0; v < vertexCount; v++) {
        const s = physics.crust.vertexShard[v] ?? 0;
        this.crustShade[v] = this.shardShadeSeed[s] ?? 0.5;
      }
      this.crustGeometry = new THREE.BufferGeometry();
      this.crustPositionAttribute = new THREE.BufferAttribute(this.crustPositions, 3).setUsage(THREE.DynamicDrawUsage);
      this.crustNormalAttribute = new THREE.BufferAttribute(this.crustNormals, 3).setUsage(THREE.DynamicDrawUsage);
      this.crustStressAttribute = new THREE.BufferAttribute(this.crustStress, 1).setUsage(THREE.DynamicDrawUsage);
      this.crustShadeAttribute = new THREE.BufferAttribute(this.crustShade, 1);
      this.crustGeometry.setAttribute('position', this.crustPositionAttribute);
      this.crustGeometry.setAttribute('normal', this.crustNormalAttribute);
      this.crustGeometry.setAttribute('aStress', this.crustStressAttribute);
      this.crustGeometry.setAttribute('aShade', this.crustShadeAttribute);
      this.crustGeometry.setIndex(new THREE.BufferAttribute(physics.crust.triangles, 1));
      this.crustMaterial = shaderMaterial(
        {
          uCrust: { value: new THREE.Color(visual.crustColor) },
          uCrustShade: { value: new THREE.Color(visual.crustShadeColor) },
          uGloss: { value: visual.gloss },
        },
        CRUST_VERTEX,
        CRUST_FRAGMENT,
      );
      const crustMesh = new THREE.Mesh(this.crustGeometry, this.crustMaterial);
      crustMesh.renderOrder = 2;
      crustMesh.frustumCulled = false;
      this.solidScene.add(crustMesh);
    }

    // Layer 4: ALL sprinkles share one instanced geometry and one draw call.
    if (physics.particleCount > 0) {
      this.particleGeometry = new THREE.CircleGeometry(1, 12);
      const particleUniforms: ParticleUniforms = {
        uTime: { value: 0 },
        uGloss: { value: visual.gloss },
      };
      this.particleMaterial = new THREE.ShaderMaterial({
        uniforms: particleUniforms,
        vertexShader: PARTICLE_VERTEX,
        fragmentShader: PARTICLE_FRAGMENT,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: THREE.NormalBlending,
      });
      this.particleMesh = new THREE.InstancedMesh(this.particleGeometry, this.particleMaterial, this.particleCapacity);
      this.particleMesh.count = physics.particleCount;
      this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      const color = new THREE.Color();
      for (let i = 0; i < this.particleCapacity; i++) {
        color.set(visual.crumbColors[i % 3]!);
        this.particleMesh.setColorAt(i, color);
      }
      if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
      this.particleMesh.renderOrder = 3;
      this.particleMesh.frustumCulled = false;
      this.solidScene.add(this.particleMesh);
    }

    // Front OPP film: dynamic mesh with sampled refraction and printed ink layer.
    this.filmHalfW = physics.halfW + FILM_MARGIN_X;
    this.filmHalfH = physics.halfH + FILM_MARGIN_Y;
    this.filmColumns = physics.nx >= 44 ? 33 : 25;
    this.filmRows = physics.ny >= 40 ? 29 : 21;
    this.filmStepX = (this.filmHalfW * 2) / (this.filmColumns - 1);
    this.filmStepY = (this.filmHalfH * 2) / (this.filmRows - 1);
    const filmVertexCount = this.filmColumns * this.filmRows;
    this.filmPositions = new Float32Array(filmVertexCount * 3);
    this.filmStrain = new Float32Array(filmVertexCount);
    this.filmSlope = new Float32Array(filmVertexCount * 2);
    this.filmGeometry = new THREE.BufferGeometry();
    this.filmPositionAttribute = new THREE.BufferAttribute(this.filmPositions, 3).setUsage(THREE.DynamicDrawUsage);
    this.filmStrainAttribute = new THREE.BufferAttribute(this.filmStrain, 1).setUsage(THREE.DynamicDrawUsage);
    this.filmSlopeAttribute = new THREE.BufferAttribute(this.filmSlope, 2).setUsage(THREE.DynamicDrawUsage);
    this.filmGeometry.setAttribute('position', this.filmPositionAttribute);
    this.filmGeometry.setAttribute('uv', new THREE.BufferAttribute(fillGridUvs(this.filmColumns, this.filmRows), 2));
    this.filmGeometry.setAttribute('aStrain', this.filmStrainAttribute);
    this.filmGeometry.setAttribute('aSlope', this.filmSlopeAttribute);
    this.filmGeometry.setIndex(new THREE.BufferAttribute(makeGridIndices(this.filmColumns, this.filmRows), 1));

    const filmRadius = Math.min(physics.cornerRadius + 0.10, this.filmHalfW, this.filmHalfH);
    const serration = manifest.bagStyle.sealPattern === 'serrated_clear' ? 1 : 0;
    this.filmMaterial = shaderMaterial(
      {
        tScene: { value: this.target.texture },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uFilmHalf: { value: new THREE.Vector2(this.filmHalfW, this.filmHalfH) },
        uFilmRadius: { value: filmRadius },
        uTint: { value: new THREE.Color(visual.plasticTint) },
        uGloss: { value: visual.gloss },
        uWrinkle: { value: manifest.bagStyle.wrinkleIntensity },
        uSerration: { value: serration },
        uEnergy: { value: 0 },
      },
      FILM_VERTEX,
      FILM_FRAGMENT,
    );
    const filmMesh = new THREE.Mesh(this.filmGeometry, this.filmMaterial);
    filmMesh.renderOrder = 0;
    filmMesh.frustumCulled = false;
    this.overlayScene.add(filmMesh);

    this.artwork = createFilmPrintArtwork(bridge, renderer, visual);
    this.printMaterial = shaderMaterial(
      { tPrint: { value: this.artwork.texture } },
      FILM_VERTEX,
      PRINT_FRAGMENT,
    );
    const printMesh = new THREE.Mesh(this.filmGeometry, this.printMaterial);
    printMesh.renderOrder = 1;
    printMesh.frustumCulled = false;
    this.overlayScene.add(printMesh);

    this.resetButton = new ResetButton(bridge);
    const bufferWidth = renderer.domElement.width;
    const bufferHeight = renderer.domElement.height;
    this.resize(bufferWidth > 0 ? bufferWidth : 1, bufferHeight > 0 ? bufferHeight : 1);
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

  /** Convert a screen-space delta (x right, y down) to pouch-local units. */
  screenVectorToLocal(dx: number, dy: number, out: LocalPoint): void {
    out.x = dx * 2 * this.worldHalfWidth;
    out.y = -dy * 2 * this.worldHalfHeight;
  }

  /** Drawing-buffer resize; called only from viewport/quality transitions, never per frame. */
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
    this.bagScale = Math.min(
      (baseHalfWidth * 2 * BAG_VIEW.widthFill) / this.physics.width,
      (baseHalfHeight * 2 * BAG_VIEW.heightFill) / this.physics.height,
    );
    // Pull the camera back by the fit ratio: world coordinates stay in pouch-local
    // units, so perspective depth and touch mapping share one calibration.
    this.camera.position.z = BAG_VIEW.cameraZ / this.bagScale;
    this.camera.updateMatrixWorld();
    this.worldHalfHeight = baseHalfHeight / this.bagScale;
    this.worldHalfWidth = baseHalfWidth / this.bagScale;
    this.filmMaterial.uniforms.uResolution!.value.set(w, h);
    this.resetButton.resize(cssWidth, cssHeight, safeAreaBottom);
  }

  hitTestResetButton(nx: number, ny: number): boolean {
    return this.resetButton.hitTest(nx, ny);
  }

  setResetPressed(pressed: boolean): void {
    this.resetButton.setPressed(pressed);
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
    this.particleGeometry?.dispose();
    this.particleMaterial?.dispose();
    this.particleMesh?.dispose();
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
    const i00 = iy0 * p.nx + ix0;
    const i10 = iy0 * p.nx + ix1;
    const i01 = iy1 * p.nx + ix0;
    const i11 = iy1 * p.nx + ix1;
    const a = (field[i00] ?? 0) * (1 - fx) + (field[i10] ?? 0) * fx;
    const b = (field[i01] ?? 0) * (1 - fx) + (field[i11] ?? 0) * fx;
    return a * (1 - fy) + b * fy;
  }

  private updateDynamicLayers(): void {
    const physics = this.physics;
    const time = physics.timeSec;
    this.bodyMaterial.uniforms.uTime!.value = time;
    if (this.particleMaterial) this.particleMaterial.uniforms.uTime!.value = time;

    const nx = physics.nx;
    const ny = physics.ny;
    const spacingX = physics.spacingX;
    const spacingY = physics.spacingY;
    const halfW = physics.halfW;
    const halfH = physics.halfH;
    const depth = BAG_VIEW.bodyDepth;
    const height = physics.heightField;
    const positions = this.bodyPositions;
    const normals = this.bodyNormals;
    let posK = 0;
    let nodeI = 0;
    for (let iy = 0; iy < ny; iy++) {
      const baseY = -halfH + iy * spacingY + (physics.offsetY[nodeI] ?? 0);
      const iyPrev = iy > 0 ? iy - 1 : iy;
      const iyNext = iy + 1 < ny ? iy + 1 : iy;
      for (let ix = 0; ix < nx; ix++) {
        const i = iy * nx + ix;
        positions[posK] = -halfW + ix * spacingX + (physics.offsetX[i] ?? 0);
        positions[posK + 1] = baseY + ((physics.offsetY[i] ?? 0) - (physics.offsetY[nodeI] ?? 0));
        positions[posK + 2] = ((height[i] ?? 1) - 1) * depth;
        const ixPrev = ix > 0 ? ix - 1 : ix;
        const ixNext = ix + 1 < nx ? ix + 1 : ix;
        const dHx = ((height[iy * nx + ixNext] ?? 1) - (height[iy * nx + ixPrev] ?? 1)) /
          Math.max(1, ixNext - ixPrev) / spacingX;
        const dHy = ((height[iyNext * nx + ix] ?? 1) - (height[iyPrev * nx + ix] ?? 1)) /
          Math.max(1, iyNext - iyPrev) / spacingY;
        const normalX = -dHx * depth;
        const normalY = -dHy * depth;
        const invLen = 1 / Math.sqrt(normalX * normalX + normalY * normalY + 1);
        normals[posK] = normalX * invLen;
        normals[posK + 1] = normalY * invLen;
        normals[posK + 2] = invLen;
        this.bodyMix[i] = physics.mix[i] ?? 0;
        const opened = (1 - (height[i] ?? 1)) * 2.15 + (physics.pressure[i] ?? 0) * 0.35;
        this.bodyOpen[i] = opened < 0 ? 0 : opened > 1 ? 1 : opened;
        posK += 3;
        nodeI++;
      }
    }
    this.bodyPositionAttribute.needsUpdate = true;
    this.bodyNormalAttribute.needsUpdate = true;
    this.bodyMixAttribute.needsUpdate = true;
    this.bodyOpenAttribute.needsUpdate = true;

    if (this.crustGeometry && this.crustPositionAttribute && this.crustNormalAttribute && this.crustStressAttribute) {
      const topo = physics.crust;
      const cPos = this.crustPositions;
      const cNorm = this.crustNormals;
      const epsX = spacingX * 0.75;
      const epsY = spacingY * 0.75;
      for (let v = 0; v < topo.vertexCount; v++) {
        const s = topo.vertexShard[v] ?? 0;
        const lx = topo.vertexLocalX[v] ?? 0;
        const ly = topo.vertexLocalY[v] ?? 0;
        const attached = physics.shardAttached[s] === 1;
        let wx: number;
        let wy: number;
        if (attached) {
          const homeX = topo.homeX[s] ?? 0;
          const homeY = topo.homeY[s] ?? 0;
          wx = homeX + lx * CRUST_SHRINK_ATTACHED + this.sampleField(physics.offsetX, homeX, homeY);
          wy = homeY + ly * CRUST_SHRINK_ATTACHED + this.sampleField(physics.offsetY, homeX, homeY);
        } else {
          const angle = physics.shardAngle[s] ?? 0;
          const scale = (physics.shardScale[s] ?? 1) * CRUST_SHRINK_DETACHED;
          const cs = Math.cos(angle) * scale;
          const sn = Math.sin(angle) * scale;
          wx = (physics.shardX[s] ?? 0) + lx * cs - ly * sn;
          wy = (physics.shardY[s] ?? 0) + lx * sn + ly * cs;
        }
        const h = this.sampleField(height, wx, wy);
        const k = v * 3;
        cPos[k] = wx;
        cPos[k + 1] = wy;
        cPos[k + 2] = (h - 1) * depth + BAG_VIEW.crustLift + (attached ? 0 : 0.005);
        const dHx = (this.sampleField(height, wx + epsX, wy) - this.sampleField(height, wx - epsX, wy)) * depth / (2 * epsX);
        const dHy = (this.sampleField(height, wx, wy + epsY) - this.sampleField(height, wx, wy - epsY)) * depth / (2 * epsY);
        const invLen = 1 / Math.sqrt(dHx * dHx + dHy * dHy + 1);
        cNorm[k] = -dHx * invLen;
        cNorm[k + 1] = -dHy * invLen;
        cNorm[k + 2] = invLen;
        this.crustStress[v] = physics.shardStress[s] ?? 0;
      }
      this.crustPositionAttribute.needsUpdate = true;
      this.crustNormalAttribute.needsUpdate = true;
      this.crustStressAttribute.needsUpdate = true;
    }

    if (this.particleMesh) {
      const radius = physics.particleRadius;
      const aspect = this.manifest.visual.particleAspect;
      const count = physics.particleCount;
      for (let i = 0; i < count; i++) {
        const x = physics.particleX[i] ?? 0;
        const y = physics.particleY[i] ?? 0;
        const h = this.sampleField(height, x, y);
        const angle = physics.particleAngle[i] ?? 0;
        const hashRaw = Math.sin((i + 1) * 78.233 + 1.618) * 43758.5453;
        const hash = hashRaw - Math.floor(hashRaw);
        const flake = i % 2 === 0;
        const sx = flake ? radius * aspect * (0.76 + 0.24 * hash) : radius * (0.86 + 0.24 * hash);
        const sy = flake ? radius * (0.70 + 0.20 * hash) : radius * (0.86 + 0.24 * (1 - hash));
        this.particlePosition.set(x, y, (h - 1) * depth + BAG_VIEW.particleLift);
        const halfAngle = angle * 0.5;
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
    const depth = BAG_VIEW.bodyDepth;
    const epsX = p.spacingX * 0.8;
    const epsY = p.spacingY * 0.8;
    const halfW = p.halfW;
    const halfH = p.halfH;
    let k = 0;
    let a = 0;
    let s = 0;
    let energySum = 0;
    for (let iy = 0; iy < this.filmRows; iy++) {
      const fy = -this.filmHalfH + iy * this.filmStepY;
      const sy = fy < -halfH ? -halfH : fy > halfH ? halfH : fy;
      for (let ix = 0; ix < this.filmColumns; ix++) {
        const fx = -this.filmHalfW + ix * this.filmStepX;
        const sx = fx < -halfW ? -halfW : fx > halfW ? halfW : fx;
        const h = this.sampleField(p.heightField, sx, sy);
        const ox = this.sampleField(p.offsetX, sx, sy);
        const oy = this.sampleField(p.offsetY, sx, sy);
        this.filmPositions[k++] = fx + ox;
        this.filmPositions[k++] = fy + oy;
        this.filmPositions[k++] = (h - 1) * depth + BAG_VIEW.filmLift;
        const hVel = Math.abs(this.sampleField(p.heightVelocity, sx, sy));
        const pressure = this.sampleField(p.pressure, sx, sy);
        const flow = Math.hypot(this.sampleField(p.flowX, sx, sy), this.sampleField(p.flowY, sx, sy));
        const strain = pressure * 0.46 + hVel * 0.048 + flow * 0.095;
        this.filmStrain[a] = strain;
        energySum += strain;
        const dHx = (this.sampleField(p.heightField, sx + epsX, sy) - this.sampleField(p.heightField, sx - epsX, sy)) * depth / (2 * epsX);
        const dHy = (this.sampleField(p.heightField, sx, sy + epsY) - this.sampleField(p.heightField, sx, sy - epsY)) * depth / (2 * epsY);
        this.filmSlope[s++] = dHx;
        this.filmSlope[s++] = dHy;
        a++;
      }
    }
    const count = this.filmColumns * this.filmRows;
    this.filmEnergy = energySum / Math.max(1, count);
    this.filmPositionAttribute.needsUpdate = true;
    this.filmStrainAttribute.needsUpdate = true;
    this.filmSlopeAttribute.needsUpdate = true;
    this.filmMaterial.uniforms.uEnergy!.value = this.filmEnergy;
  }
}
