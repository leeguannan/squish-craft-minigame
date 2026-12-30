import { clamp, clamp01, TAU } from '../math';
import { createMulberry32 } from '../rng';
import { projectIntoRoundedBox, sdRoundedBox, sdRoundedBoxGradient, type Vec2Sink } from '../geom/sdf';
import { buildCrustTopology, type CrustTopology } from './crustTopology';

export interface SquishPhysicsOptions {
  /** Local-space bag footprint before in-plane displacement. */
  readonly width: number;
  readonly height: number;
  readonly columns: number;
  readonly rows: number;
  readonly hasCrust: boolean;
  readonly crustShardCount: number;
  readonly crustFractureThreshold: number;
  readonly viscosity: number;
  readonly elasticity: number;
  readonly reboundHalfLifeSec: number;
  readonly stretchCohesion: number;
  readonly colorMixRate: number;
  readonly particleCount: number;
  readonly particleRadius: number;
  readonly particleDrag: number;
  readonly seed?: number;
  readonly cornerRadius?: number;
  readonly contactRadius?: number;
  /** Sculpted body silhouettes; 'gel' keeps the legacy pouch-filling body. */
  readonly bodyShape?: 'gel' | 'egg' | 'pill' | 'brick' | 'mochi' | 'cup';
  readonly eggHalfWidth?: number;
  readonly eggHalfHeight?: number;
  /** Superellipse exponent of the footprint (2 = ellipse, >2 = boxier). */
  readonly bodyExponent?: number;
  /** Flank taper for cup silhouettes; 0 keeps flanks parallel. */
  readonly bodyTaper?: number;
}

export interface ShardDetachedEvent {
  readonly type: 'shard_detached';
  readonly shardId: number;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly stress: number;
  readonly step: number;
  readonly timeSec: number;
}

interface MutableShardEvent {
  type: 'shard_detached';
  shardId: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  stress: number;
  step: number;
  timeSec: number;
}

export type ShardDetachedListener = (event: ShardDetachedEvent) => void;

/** Fixed-size, preallocated event ring. No objects are created while stepping. */
export const SHARD_EVENT_CAPACITY = 128;
const DENT_STRESS_REFERENCE = 0.68;
const MIN_HEIGHT = 0.035;
const MAX_HEIGHT = 1.9;
const MAX_FLOW_SPEED = 3.2;

/**
 * Four-layer, host-free squish model.
 *
 * 1. Membrane height field with damped wave propagation and exact volume projection.
 * 2. In-plane semi-Lagrangian flow with viscosity, elastic springback and a colour-mix field.
 * 3. Adhered/detached crust shards driven by pressure, curvature and strain, advected by flow
 *    and kept inside the rounded-box SDF.
 * 4. Particles advected by the same flow, exchanging momentum with detached shards, then
 *    projected inside an inset SDF and reflected from the wall.
 *
 * All methods are synchronous and non-reentrant. Renderers read the typed arrays directly.
 */
export class SquishPhysics {
  readonly width: number;
  readonly height: number;
  readonly halfW: number;
  readonly halfH: number;
  readonly cornerRadius: number;
  readonly contactRadius: number;
  readonly nx: number;
  readonly ny: number;
  readonly nodeCount: number;
  readonly spacingX: number;
  readonly spacingY: number;

  readonly hasCrust: boolean;
  readonly crustFractureThreshold: number;
  readonly viscosity: number;
  readonly elasticity: number;
  readonly reboundHalfLifeSec: number;
  readonly stretchCohesion: number;
  readonly colorMixRate: number;
  readonly particleCount: number;
  readonly particleRadius: number;
  readonly particleDrag: number;
  readonly maxOffset: number;
  readonly bodyShape: 'gel' | 'egg' | 'pill' | 'brick' | 'mochi' | 'cup';
  readonly bodyExponent: number;
  readonly bodyTaper: number;
  readonly eggHalfW: number;
  readonly eggHalfH: number;

  /** Layer 1: signed offset from rest thickness (rest = 1), vertical speed and pressure. */
  readonly heightField: Float32Array;
  readonly heightVelocity: Float32Array;
  readonly laplacian: Float32Array;
  readonly pressure: Float32Array;
  /** Layer 2: material velocity, displacement, flow divergence and vorticity. */
  readonly flowX: Float32Array;
  readonly flowY: Float32Array;
  readonly offsetX: Float32Array;
  readonly offsetY: Float32Array;
  readonly divergence: Float32Array;
  readonly vorticity: Float32Array;
  /** Colour-mix scalar in [0, 1]; its colour mapping belongs to the renderer / manifest. */
  readonly mix: Float32Array;

  /** Layer 3 topology and state. State arrays have length max(1, shardCount). */
  readonly crust: CrustTopology;
  readonly shardCount: number;
  readonly shardAttached: Uint8Array;
  readonly shardX: Float32Array;
  readonly shardY: Float32Array;
  readonly shardVX: Float32Array;
  readonly shardVY: Float32Array;
  readonly shardAngle: Float32Array;
  readonly shardAngularVelocity: Float32Array;
  readonly shardScale: Float32Array;
  readonly shardStress: Float32Array;
  /** Accumulated viscoelastic shell load, normalised to the fracture threshold. */
  readonly shardDamage: Float32Array;

  /** Layer 4 particle state. */
  readonly particleX: Float32Array;
  readonly particleY: Float32Array;
  readonly particleVX: Float32Array;
  readonly particleVY: Float32Array;
  readonly particleAngle: Float32Array;
  readonly particleAngularVelocity: Float32Array;

  readonly events: readonly ShardDetachedEvent[];

  timeSec = 0;
  stepIndex = 0;
  detachedCount = 0;
  volumeError = 0;

  private readonly boundary: Uint8Array;
  private readonly interiorCount: number;
  private readonly flowAX: Float32Array;
  private readonly flowAY: Float32Array;
  private readonly flowBX: Float32Array;
  private readonly flowBY: Float32Array;
  private readonly mixA: Float32Array;
  private readonly mixB: Float32Array;

  private readonly shardBiasX: Float32Array;
  private readonly shardBiasY: Float32Array;
  private readonly shardSpinBias: Float32Array;

  private readonly particleHomeX: Float32Array;
  private readonly particleHomeY: Float32Array;
  private readonly particlePhase: Float32Array;

  private readonly eventObjects: MutableShardEvent[];
  private eventHead = 0;
  private queuedEventCount = 0;

  private singleActive = false;
  private singleX = 0;
  private singleY = 0;
  private singlePressure = 0;
  private singleVX = 0;
  private singleVY = 0;

  private pinchActive = false;
  private pinchX = 0;
  private pinchY = 0;
  private pinchDistance = 0;
  private pinchVelocity = 0;
  private pinchReference = 0;
  private pinchStartX = 0;
  private pinchStartY = 0;
  private pinchAxisX = 1;
  private pinchAxisY = 0;
  private pinchRotationDelta = 0;

  private readonly scratchPoint: Vec2Sink = { x: 0, y: 0 };
  private readonly scratchNormal: Vec2Sink = { x: 0, y: 0 };

  constructor(options: SquishPhysicsOptions) {
    this.width = Math.max(0.2, options.width);
    this.height = Math.max(0.2, options.height);
    this.halfW = this.width * 0.5;
    this.halfH = this.height * 0.5;
    this.bodyShape = options.bodyShape ?? 'gel';
    this.eggHalfW = Math.max(0.05, options.eggHalfWidth ?? this.halfW * 0.84);
    this.eggHalfH = Math.max(0.05, options.eggHalfHeight ?? this.halfH * 0.7);
    this.bodyExponent = clamp(options.bodyExponent ?? 2, 1.8, 5);
    this.bodyTaper = this.bodyShape === 'cup' ? clamp(options.bodyTaper ?? 0.12, 0, 0.3) : clamp(options.bodyTaper ?? 0, 0, 0.3);
    this.cornerRadius = clamp(
      options.cornerRadius ?? Math.min(this.halfW, this.halfH) * 0.74,
      0.01,
      Math.min(this.halfW, this.halfH),
    );
    this.contactRadius = Math.max(0.04, options.contactRadius ?? Math.min(this.width, this.height) * 0.175);
    const offsetScale = this.bodyShape === 'gel' ? 0.048 : this.bodyShape === 'egg' ? 0.095 : this.bodyShape === 'pill' ? 0.095 : this.bodyShape === 'brick' ? 0.078 : this.bodyShape === 'mochi' ? 0.11 : 0.10;
    this.maxOffset = Math.min(this.width, this.height) * offsetScale;
    this.nx = Math.max(9, Math.round(options.columns));
    this.ny = Math.max(9, Math.round(options.rows));
    this.nodeCount = this.nx * this.ny;
    this.spacingX = this.width / (this.nx - 1);
    this.spacingY = this.height / (this.ny - 1);

    this.hasCrust = options.hasCrust;
    this.crustFractureThreshold = clamp(options.crustFractureThreshold, 0.01, 2);
    this.viscosity = clamp(options.viscosity, 0, 1);
    this.elasticity = clamp(options.elasticity, 0, 1);
    this.reboundHalfLifeSec = Math.max(0.05, options.reboundHalfLifeSec);
    this.stretchCohesion = clamp(options.stretchCohesion, 0, 1);
    this.colorMixRate = clamp(options.colorMixRate, 0, 1);
    this.particleCount = Math.max(0, Math.floor(options.particleCount));
    this.particleRadius = Math.max(0.001, options.particleRadius);
    this.particleDrag = clamp(options.particleDrag, 0, 1);

    const N = this.nodeCount;
    this.heightField = new Float32Array(N).fill(1);
    this.heightVelocity = new Float32Array(N);
    this.laplacian = new Float32Array(N);
    this.pressure = new Float32Array(N);
    this.flowX = new Float32Array(N);
    this.flowY = new Float32Array(N);
    this.offsetX = new Float32Array(N);
    this.offsetY = new Float32Array(N);
    this.divergence = new Float32Array(N);
    this.vorticity = new Float32Array(N);
    this.mix = new Float32Array(N);
    this.flowAX = new Float32Array(N);
    this.flowAY = new Float32Array(N);
    this.flowBX = new Float32Array(N);
    this.flowBY = new Float32Array(N);
    this.mixA = new Float32Array(N);
    this.mixB = new Float32Array(N);

    this.boundary = new Uint8Array(N);
    let interior = 0;
    for (let iy = 0; iy < this.ny; iy++) {
      for (let ix = 0; ix < this.nx; ix++) {
        const i = iy * this.nx + ix;
        if (ix === 0 || iy === 0 || ix === this.nx - 1 || iy === this.ny - 1) {
          this.boundary[i] = 1;
        } else {
          this.boundary[i] = 0;
          interior++;
        }
      }
    }
    this.interiorCount = Math.max(1, interior);

    const rng = createMulberry32(options.seed ?? 0x51a7c0de);
    const shardCount = options.hasCrust ? Math.max(0, Math.floor(options.crustShardCount)) : 0;
    this.shardCount = shardCount;
    this.crust = buildCrustTopology(
      this.width,
      this.height,
      this.cornerRadius,
      shardCount,
      rng,
      this.bodyShape !== 'gel' ? { halfW: this.eggHalfW, halfH: this.eggHalfH, exponent: this.bodyExponent } : undefined,
    );
    const SC = Math.max(1, shardCount);
    this.shardAttached = new Uint8Array(SC);
    this.shardX = new Float32Array(SC);
    this.shardY = new Float32Array(SC);
    this.shardVX = new Float32Array(SC);
    this.shardVY = new Float32Array(SC);
    this.shardAngle = new Float32Array(SC);
    this.shardAngularVelocity = new Float32Array(SC);
    this.shardScale = new Float32Array(SC).fill(1);
    this.shardStress = new Float32Array(SC);
    this.shardDamage = new Float32Array(SC);
    this.shardBiasX = new Float32Array(SC);
    this.shardBiasY = new Float32Array(SC);
    this.shardSpinBias = new Float32Array(SC);
    for (let i = 0; i < shardCount; i++) {
      const hx = this.crust.homeX[i] ?? 0;
      const hy = this.crust.homeY[i] ?? 0;
      const len = Math.hypot(hx, hy) || 1;
      const radial = rng.range(0.025, 0.11);
      this.shardBiasX[i] = (hx / len) * radial + rng.range(-0.055, 0.055);
      this.shardBiasY[i] = (hy / len) * radial + rng.range(-0.055, 0.055);
      this.shardSpinBias[i] = rng.range(-0.75, 0.75);
    }

    const PC = this.particleCount;
    this.particleX = new Float32Array(PC);
    this.particleY = new Float32Array(PC);
    this.particleVX = new Float32Array(PC);
    this.particleVY = new Float32Array(PC);
    this.particleAngle = new Float32Array(PC);
    this.particleAngularVelocity = new Float32Array(PC);
    this.particleHomeX = new Float32Array(PC);
    this.particleHomeY = new Float32Array(PC);
    this.particlePhase = new Float32Array(PC);
    const inset = this.particleRadius + this.spacingX * 0.15;
    const pw = Math.max(0.02, this.halfW - inset - 0.004);
    const ph = Math.max(0.02, this.halfH - inset - 0.004);
    const pr = Math.max(0.005, this.cornerRadius - inset);
    for (let i = 0; i < PC; i++) {
      let x = 0;
      let y = 0;
      if (this.bodyShape === 'egg') {
        // Granular garnish rests in the free pouch space below the egg. The
        // low, wide heap follows the rounded floor so its resting homes are
        // already strictly inside the particle-centre SDF used by advection.
        const span = Math.max(0.05, pw - inset - 0.025);
        x = rng.range(-span, span);
        const floorHalfW = this.halfW - this.particleRadius;
        const floorHalfH = this.halfH - this.particleRadius;
        const floorRadius = Math.max(0.005, Math.min(floorHalfW, floorHalfH, this.cornerRadius - this.particleRadius));
        const cornerX = Math.abs(x) - (floorHalfW - floorRadius);
        const curve = cornerX > 0 ? Math.sqrt(Math.max(0, floorRadius * floorRadius - cornerX * cornerX)) : floorRadius;
        const floorY = -floorHalfH + floorRadius - curve + 0.010;
        const heap = 0.022 + 0.19 * Math.pow(Math.max(0, 1 - Math.abs(x) / (span + 0.001)), 1.4);
        y = floorY + Math.abs(rng.range(-1, 1)) * heap;
        this.particleHomeX[i] = x;
        this.particleHomeY[i] = y;
        this.particlePhase[i] = rng.range(0, TAU);
        continue;
      }
      if (this.bodyShape === 'cup') {
        // Tapioca pearls live inside the lower flank of the soft cup.
        for (let tries = 0; tries < 256; tries++) {
          x = rng.range(-this.eggHalfW * 0.72, this.eggHalfW * 0.72);
          y = rng.range(-this.eggHalfH * 0.84, this.eggHalfH * 0.22);
          if (this.bodyNorm(x, y) < 0.8) break;
        }
        this.particleHomeX[i] = x;
        this.particleHomeY[i] = y;
        this.particlePhase[i] = rng.range(0, TAU);
        continue;
      }
      for (let tries = 0; tries < 256; tries++) {
        x = rng.range(-pw, pw);
        y = rng.range(-ph, ph);
        if (sdRoundedBox(x, y, pw, ph, pr) < -0.002) break;
      }
      this.particleHomeX[i] = x;
      this.particleHomeY[i] = y;
      this.particlePhase[i] = rng.range(0, TAU);
    }

    this.eventObjects = [];
    for (let i = 0; i < SHARD_EVENT_CAPACITY; i++) {
      this.eventObjects.push({
        type: 'shard_detached',
        shardId: 0,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        stress: 0,
        step: 0,
        timeSec: 0,
      });
    }
    this.events = this.eventObjects;
    this.reset();
  }

  /** Restore one whole, pristine bag and clear all pending events / touch state. */
  reset(): void {
    this.heightField.fill(1);
    this.heightVelocity.fill(0);
    this.laplacian.fill(0);
    this.pressure.fill(0);
    this.flowX.fill(0);
    this.flowY.fill(0);
    this.offsetX.fill(0);
    this.offsetY.fill(0);
    this.divergence.fill(0);
    this.vorticity.fill(0);
    this.mix.fill(0);
    this.flowAX.fill(0);
    this.flowAY.fill(0);
    this.flowBX.fill(0);
    this.flowBY.fill(0);
    this.mixA.fill(0);
    this.mixB.fill(0);
    for (let i = 0; i < this.shardCount; i++) {
      this.shardAttached[i] = 1;
      this.shardX[i] = this.crust.homeX[i] ?? 0;
      this.shardY[i] = this.crust.homeY[i] ?? 0;
      this.shardVX[i] = 0;
      this.shardVY[i] = 0;
      this.shardAngle[i] = 0;
      this.shardAngularVelocity[i] = 0;
      this.shardScale[i] = 1;
      this.shardStress[i] = 0;
      this.shardDamage[i] = 0;
    }
    for (let i = 0; i < this.particleCount; i++) {
      this.particleX[i] = this.particleHomeX[i] ?? 0;
      this.particleY[i] = this.particleHomeY[i] ?? 0;
      this.particleVX[i] = 0;
      this.particleVY[i] = 0;
      this.particleAngle[i] = this.particlePhase[i] ?? 0;
      this.particleAngularVelocity[i] = 0;
    }
    this.timeSec = 0;
    this.stepIndex = 0;
    this.detachedCount = 0;
    this.volumeError = 0;
    this.eventHead = 0;
    this.queuedEventCount = 0;
    this.singleActive = false;
    this.pinchActive = false;
    this.pinchRotationDelta = 0;
  }

  setSinglePointer(x: number, y: number, pressure: number, vx = 0, vy = 0): void {
    this.singleActive = pressure > 0;
    this.singleX = clamp(x, -this.halfW, this.halfW);
    this.singleY = clamp(y, -this.halfH, this.halfH);
    this.singlePressure = clamp01(pressure);
    this.singleVX = clamp(vx, -4, 4);
    this.singleVY = clamp(vy, -4, 4);
  }

  clearSinglePointer(): void {
    this.singleActive = false;
    this.singlePressure = 0;
  }

  /**
   * Two-finger touch. `distance`, `velocity` and axis are in local units / seconds;
   * `rotationDelta` is the angular change of this gesture event in radians.
   */
  setPinch(
    centerX: number,
    centerY: number,
    distance: number,
    velocity = 0,
    rotationDelta = 0,
    axisX = 1,
    axisY = 0,
  ): void {
    const d = Math.max(0, distance);
    if (!this.pinchActive || this.pinchReference < 0.03) {
      if (!this.pinchActive) {
        this.pinchActive = true;
        this.pinchStartX = centerX;
        this.pinchStartY = centerY;
        this.pinchRotationDelta = 0;
      }
      if (d >= 0.03) this.pinchReference = d;
      else if (!this.pinchActive) this.pinchReference = 0.12;
    }
    this.pinchX = centerX;
    this.pinchY = centerY;
    this.pinchDistance = d;
    this.pinchVelocity = clamp(velocity, -40, 40);
    const alen = Math.hypot(axisX, axisY);
    if (alen > 1e-6) {
      this.pinchAxisX = axisX / alen;
      this.pinchAxisY = axisY / alen;
    }
    this.pinchRotationDelta += clamp(rotationDelta, -0.8, 0.8);
  }

  clearPinch(): void {
    this.pinchActive = false;
    this.pinchRotationDelta = 0;
  }

  /** Number of detached-shard events waiting to be drained. */
  get eventCount(): number {
    return this.queuedEventCount;
  }

  /** Invoke synchronously for each event since the last drain, then empty the queue. */
  drainEvents(listener: ShardDetachedListener): number {
    const n = this.queuedEventCount;
    const first = this.eventHead - n;
    for (let i = 0; i < n; i++) {
      const e = this.eventObjects[(first + i) & (SHARD_EVENT_CAPACITY - 1)];
      if (e !== undefined) listener(e);
    }
    this.queuedEventCount = 0;
    return n;
  }

  step(rawDt: number): void {
    if (!(rawDt > 0) || !Number.isFinite(rawDt)) return;
    const dt = rawDt > 1 / 30 ? 1 / 30 : rawDt;
    this.timeSec += dt;
    this.stepIndex++;
    this.applyTouch(dt);
    this.relaxMembrane(dt);
    this.relaxFlow(dt);
    this.updateMix(dt);
    this.updatePressure();
    this.updateCrust(dt);
    this.updateParticles(dt);
    this.pinchRotationDelta = 0;
  }

  private nodeX(ix: number): number {
    return -this.halfW + ix * this.spacingX;
  }

  private nodeY(iy: number): number {
    return -this.halfH + iy * this.spacingY;
  }

  private sampleArray(field: Float32Array, x: number, y: number): number {
    const gx = clamp((x + this.halfW) / this.spacingX, 0, this.nx - 1);
    const gy = clamp((y + this.halfH) / this.spacingY, 0, this.ny - 1);
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const ix1 = ix + 1 < this.nx ? ix + 1 : ix;
    const iy1 = iy + 1 < this.ny ? iy + 1 : iy;
    const tx = gx - ix;
    const ty = gy - iy;
    const a = field[iy * this.nx + ix] ?? 0;
    const b = field[iy * this.nx + ix1] ?? 0;
    const c = field[iy1 * this.nx + ix] ?? 0;
    const d = field[iy1 * this.nx + ix1] ?? 0;
    return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
  }

  /** Superellipse-normalised radius of a point on the sculpted body (1 = rim). */
  private bodyNorm(x: number, y: number): number {
    const ax = this.eggHalfW;
    const ay = this.eggHalfH;
    const yN = y / ay;
    const flank = ax * Math.max(0.2, 1 + this.bodyTaper * yN);
    const xN = x / flank;
    const e = this.bodyExponent;
    return Math.pow(Math.pow(Math.abs(xN), e) + Math.pow(Math.abs(yN), e), 1 / e);
  }

  private bodyGate(x: number, y: number, limit: number, sharpness: number): number {
    if (this.bodyShape === 'gel') return 1;
    return clamp01((limit - this.bodyNorm(x, y)) * sharpness);
  }

  private bodyPinchAxes(): { alongK: number; acrossK: number } {
    switch (this.bodyShape) {
      case 'egg': return { alongK: 1.0, acrossK: 0.64 };
      case 'pill': return { alongK: 1.04, acrossK: 0.46 };
      case 'brick': return { alongK: 0.82, acrossK: 0.34 };
      case 'mochi': return { alongK: 0.98, acrossK: 0.62 };
      case 'cup': return { alongK: 0.88, acrossK: 0.55 };
      default: return { alongK: 0.64, acrossK: 0.28 };
    }
  }

  private applyTouch(dt: number): void {
    const nx = this.nx;
    const ny = this.ny;
    const egg = this.bodyShape === 'egg';
    const sculpted = this.bodyShape !== 'gel';
    if (this.singleActive) {
      const px = this.singleX;
      const py = this.singleY;
      const pressure = this.singlePressure;
      const sigma = this.contactRadius * 0.58;
      const inv2s2 = 1 / (2 * sigma * sigma);
      const amp = (egg ? 0.84 : 0.68) * pressure;
      const gain = 1 - Math.exp(-dt * 13);
      const ringRadius = this.contactRadius * 1.62;
      const ringSigma = this.contactRadius * 0.66;
      const inv2rs2 = 1 / (2 * ringSigma * ringSigma);
      const contactFlowBlend = Math.min(1, dt * 18);
      let removed = 0;
      let ringWeight = 0;
      for (let iy = 1; iy < ny - 1; iy++) {
        const y = this.nodeY(iy);
        const dy = y - py;
        for (let ix = 1; ix < nx - 1; ix++) {
          const x = this.nodeX(ix);
          const dx = x - px;
          const r2 = dx * dx + dy * dy;
          const g = Math.exp(-r2 * inv2s2);
          const gate = this.bodyGate(x, y, 1.1, 9);
          const ge = g * gate;
          const ringDist = Math.sqrt(r2) - ringRadius;
          const ring = Math.exp(-ringDist * ringDist * inv2rs2);
          const i = iy * nx + ix;
          if (ge > 1e-5) {
            const before = this.heightField[i]!;
            const targetH = 1 - amp * ge;
            const delta = (before - targetH) * gain;
            if (delta > 0 && targetH > MIN_HEIGHT) {
              this.heightField[i] = before - delta;
              removed += delta;
            }
            this.mix[i] = clamp01(this.mix[i]! + ge * pressure * this.colorMixRate * dt * 0.9);
            const r = Math.sqrt(r2) || 1;
            const directional = sculpted ? (egg ? 2.1 : 1.84) : 1.36;
            const spread = sculpted ? ge * pressure * (0.88 + (1 - this.viscosity) * 0.9 + this.stretchCohesion * 0.28) : 0;
            const targetVX = this.singleVX * ge * directional + (dx / r) * (ring * 0.47 + spread);
            const targetVY = this.singleVY * ge * directional + (dy / r) * (ring * 0.47 + spread);
            const blend = Math.min(1, ge * contactFlowBlend + ring * contactFlowBlend * 0.35);
            this.flowX[i] = this.flowX[i]! + (targetVX - this.flowX[i]!) * blend;
            this.flowY[i] = this.flowY[i]! + (targetVY - this.flowY[i]!) * blend;
          }
          if (ring > 1e-4) ringWeight += ring;
        }
      }
      if (removed > 0 && ringWeight > 1e-8) {
        for (let iy = 1; iy < ny - 1; iy++) {
          const dy = this.nodeY(iy) - py;
          for (let ix = 1; ix < nx - 1; ix++) {
            const dx = this.nodeX(ix) - px;
            const ringDist = Math.sqrt(dx * dx + dy * dy) - ringRadius;
            const ring = Math.exp(-ringDist * ringDist * inv2rs2);
            if (ring < 1e-4) continue;
            const i = iy * nx + ix;
            const add = removed * (ring / ringWeight);
            const h = this.heightField[i]! + add;
            this.heightField[i] = h > MAX_HEIGHT ? MAX_HEIGHT : h;
          }
        }
      }
    }

    if (this.pinchActive) {
      const ax = this.pinchAxisX;
      const ay = this.pinchAxisY;
      const px = -ay;
      const py = ax;
      const cx = this.pinchX;
      const cy = this.pinchY;
      const span = clamp((this.pinchDistance - this.pinchReference) / Math.max(this.pinchReference, 0.03), -0.48, 0.65);
      const spanRate = clamp(this.pinchVelocity / Math.max(this.pinchReference, 0.05), -9, 9);
      const centerShiftX = clamp(cx - this.pinchStartX, -this.maxOffset, this.maxOffset);
      const centerShiftY = clamp(cy - this.pinchStartY, -this.maxOffset, this.maxOffset);
      const sigmaC = this.contactRadius * 0.95;
      const inv2c = 1 / (2 * sigmaC * sigmaC);
      const sigmaWide = Math.min(this.width, this.height) * 0.45;
      const inv2w = 1 / (2 * sigmaWide * sigmaWide);
      const heightFollow = this.bodyShape === 'gel'
        ? Math.min(1, dt * (7 + this.elasticity * 9))
        : Math.min(1, dt * (0.8 + this.elasticity * this.elasticity * 15.5 + this.elasticity * 3.0));
      const pinchAxes = this.bodyPinchAxes();
      const alongK = pinchAxes.alongK + this.stretchCohesion * 0.12;
      const acrossK = pinchAxes.acrossK;
      const omega = this.pinchRotationDelta / dt;
      const flowKick = Math.min(1, dt * 12);
      for (let iy = 1; iy < ny - 1; iy++) {
        const y = this.nodeY(iy);
        const ry = y - cy;
        for (let ix = 1; ix < nx - 1; ix++) {
          const x = this.nodeX(ix);
          const rx = x - cx;
          const r2 = rx * rx + ry * ry;
          const gc = Math.exp(-r2 * inv2c);
          const gate = this.bodyGate(rx, ry, 1.14, 11);
          const gw = Math.exp(-r2 * inv2w) * gate;
          const i = iy * nx + ix;
          if (gc > 1e-5) {
            const targetH = 1 - span * 0.62 * gc * gate;
            this.heightField[i] = this.heightField[i]! + (targetH - this.heightField[i]!) * heightFollow * gc * gate;
            this.mix[i] = clamp01(this.mix[i]! + gc * gate * Math.abs(span) * this.colorMixRate * dt * 0.55);
          }
          if (gw > 1e-4) {
            const along = rx * ax + ry * ay;
            const across = rx * px + ry * py;
            const targetOX = centerShiftX * gw + ax * along * span * alongK * gw - px * across * span * acrossK * gw;
            const targetOY = centerShiftY * gw + ay * along * span * alongK * gw - py * across * span * acrossK * gw;
            if (sculpted) {
              // Every sculpted body is a free surface: finger stretch directly
              // draws its volume along the pinch axis, while the perpendicular
              // flank narrows or bulges according to its own stretch profile.
              const displacementBlend = Math.min(1, dt * (6 + this.stretchCohesion * 15 + this.elasticity * 3) * gw);
              this.offsetX[i] = this.offsetX[i]! + (targetOX - this.offsetX[i]!) * displacementBlend;
              this.offsetY[i] = this.offsetY[i]! + (targetOY - this.offsetY[i]!) * displacementBlend;
            }
            const offsetSpring = this.bodyShape === 'gel'
              ? 5 + this.stretchCohesion * 7
              : 4 + this.stretchCohesion * 11 + this.elasticity * 3;
            let targetVX = (targetOX - this.offsetX[i]!) * offsetSpring;
            let targetVY = (targetOY - this.offsetY[i]!) * offsetSpring;
            targetVX += ax * along * spanRate * 0.34 * gw - px * across * spanRate * 0.16 * gw;
            targetVY += ay * along * spanRate * 0.34 * gw - py * across * spanRate * 0.16 * gw;
            if (omega !== 0) {
              targetVX += -ry * omega * 0.7 * gw;
              targetVY += rx * omega * 0.7 * gw;
            }
            this.flowX[i] = this.flowX[i]! + (targetVX - this.flowX[i]!) * gw * flowKick;
            this.flowY[i] = this.flowY[i]! + (targetVY - this.flowY[i]!) * gw * flowKick;
          }
        }
      }
    }
  }

  private relaxMembrane(dt: number): void {
    const nx = this.nx;
    const ny = this.ny;
    const h = this.heightField;
    const w = this.heightVelocity;
    const lap = this.laplacian;
    const invDx2 = 1 / (this.spacingX * this.spacingX);
    const invDy2 = 1 / (this.spacingY * this.spacingY);
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const i = iy * nx + ix;
        if (this.boundary[i] === 1) {
          lap[i] = 0;
          continue;
        }
        const left = h[i - 1]!;
        const right = h[i + 1]!;
        const down = h[i - nx]!;
        const up = h[i + nx]!;
        const center = h[i]!;
        lap[i] = (left + right - 2 * center) * invDx2 + (up + down - 2 * center) * invDy2;
      }
    }
    const waveK = this.bodyShape === 'gel'
      ? 0.018 + this.elasticity * 0.115
      : 0.012 + Math.pow(this.elasticity, 1.35) * 0.24 + this.elasticity * 0.02;
    const decay = Math.pow(0.5, dt / this.reboundHalfLifeSec);
    for (let iy = 1; iy < ny - 1; iy++) {
      for (let ix = 1; ix < nx - 1; ix++) {
        const i = iy * nx + ix;
        let v = (w[i]! + dt * waveK * lap[i]!) * decay;
        let next = h[i]! + dt * v;
        if (next < MIN_HEIGHT) {
          next = MIN_HEIGHT;
          if (v < 0) v *= -0.12;
        } else if (next > MAX_HEIGHT) {
          next = MAX_HEIGHT;
          if (v > 0) v *= -0.12;
        }
        h[i] = next;
        w[i] = v;
      }
    }
    for (let ix = 0; ix < nx; ix++) {
      h[ix] = 1;
      w[ix] = 0;
      h[(ny - 1) * nx + ix] = 1;
      w[(ny - 1) * nx + ix] = 0;
    }
    for (let iy = 1; iy < ny - 1; iy++) {
      h[iy * nx] = 1;
      w[iy * nx] = 0;
      h[iy * nx + nx - 1] = 1;
      w[iy * nx + nx - 1] = 0;
    }
    this.enforceVolume();
  }

  private enforceVolume(): void {
    const nx = this.nx;
    const h = this.heightField;
    for (let pass = 0; pass < 4; pass++) {
      let sum = 0;
      for (let iy = 1; iy < this.ny - 1; iy++) {
        for (let ix = 1; ix < nx - 1; ix++) sum += h[iy * nx + ix]!;
      }
      const error = sum / this.interiorCount - 1;
      this.volumeError = error;
      if (Math.abs(error) < 1e-9) return;
      let capacity = 0;
      if (error > 0) {
        for (let iy = 1; iy < this.ny - 1; iy++) {
          for (let ix = 1; ix < nx - 1; ix++) capacity += Math.max(0, h[iy * nx + ix]! - MIN_HEIGHT);
        }
      } else {
        for (let iy = 1; iy < this.ny - 1; iy++) {
          for (let ix = 1; ix < nx - 1; ix++) capacity += Math.max(0, MAX_HEIGHT - h[iy * nx + ix]!);
        }
      }
      if (capacity < 1e-10) return;
      const perCapacity = (error * this.interiorCount) / capacity;
      if (error > 0) {
        for (let iy = 1; iy < this.ny - 1; iy++) {
          for (let ix = 1; ix < nx - 1; ix++) {
            const i = iy * nx + ix;
            const cap = h[i]! - MIN_HEIGHT;
            if (cap > 0) h[i] = h[i]! - perCapacity * cap;
          }
        }
      } else {
        for (let iy = 1; iy < this.ny - 1; iy++) {
          for (let ix = 1; ix < nx - 1; ix++) {
            const i = iy * nx + ix;
            const cap = MAX_HEIGHT - h[i]!;
            if (cap > 0) h[i] = h[i]! - perCapacity * cap;
          }
        }
      }
    }
  }

  private relaxFlow(dt: number): void {
    const nx = this.nx;
    const ny = this.ny;
    const N = this.nodeCount;
    const fx = this.flowX;
    const fy = this.flowY;
    const ax = this.flowAX;
    const ay = this.flowAY;
    const bx = this.flowBX;
    const by = this.flowBY;
    // Semi-Lagrangian self-advection is stable even when a fast flick exceeds the grid CFL.
    for (let iy = 0; iy < ny; iy++) {
      const y = this.nodeY(iy);
      for (let ix = 0; ix < nx; ix++) {
        const i = iy * nx + ix;
        if (this.boundary[i] === 1) {
          ax[i] = 0;
          ay[i] = 0;
          continue;
        }
        const x = this.nodeX(ix);
        const ux = fx[i]!;
        const uy = fy[i]!;
        ax[i] = this.sampleArray(fx, x - ux * dt, y - uy * dt);
        ay[i] = this.sampleArray(fy, x - ux * dt, y - uy * dt);
      }
    }
    const diffuse = this.bodyShape === 'gel'
      ? Math.min(0.3, this.viscosity * dt * 17)
      : Math.min(0.34, (this.viscosity * (18 + this.elasticity * 16) + 0.004) * dt);
    const decay = Math.pow(0.5, dt / this.reboundHalfLifeSec);
    const spring = this.bodyShape === 'gel'
      ? (3.0 + this.elasticity * 8.0) * dt
      : (1.0 + this.elasticity * this.elasticity * 14.0 + this.elasticity * 4.0) * dt;
    const ox = this.offsetX;
    const oy = this.offsetY;
    const maxOffset = this.maxOffset;
    for (let iy = 1; iy < ny - 1; iy++) {
      for (let ix = 1; ix < nx - 1; ix++) {
        const i = iy * nx + ix;
        const avgX = (ax[i - 1]! + ax[i + 1]! + ax[i - nx]! + ax[i + nx]!) * 0.25;
        const avgY = (ay[i - 1]! + ay[i + 1]! + ay[i - nx]! + ay[i + nx]!) * 0.25;
        let vx = ax[i]! + (avgX - ax[i]!) * diffuse;
        let vy = ay[i]! + (avgY - ay[i]!) * diffuse;
        let nextOx = ox[i]! + vx * dt;
        let nextOy = oy[i]! + vy * dt;
        // Cohesion bounds the in-plane displacement as a disc, not a square.
        const radius = Math.hypot(nextOx, nextOy);
        if (radius > maxOffset) {
          const bound = maxOffset / radius;
          nextOx *= bound;
          nextOy *= bound;
        }
        ox[i] = nextOx;
        oy[i] = nextOy;
        vx = (vx - nextOx * (spring / dt + (1 - decay) / dt)) * decay;
        vy = (vy - nextOy * (spring / dt + (1 - decay) / dt)) * decay;
        const speed = Math.hypot(vx, vy);
        if (speed > MAX_FLOW_SPEED) {
          const scale = MAX_FLOW_SPEED / speed;
          vx *= scale;
          vy *= scale;
        }
        bx[i] = vx;
        by[i] = vy;
      }
    }
    for (let i = 0; i < N; i++) {
      if (this.boundary[i] === 1) {
        fx[i] = 0;
        fy[i] = 0;
      } else {
        fx[i] = bx[i]!;
        fy[i] = by[i]!;
      }
    }
    const inv2Dx = 1 / (2 * this.spacingX);
    const inv2Dy = 1 / (2 * this.spacingY);
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const i = iy * nx + ix;
        if (this.boundary[i] === 1) {
          this.divergence[i] = 0;
          this.vorticity[i] = 0;
          continue;
        }
        const il = ix > 0 ? i - 1 : i;
        const ir = ix < nx - 1 ? i + 1 : i;
        const id = iy > 0 ? i - nx : i;
        const iu = iy < ny - 1 ? i + nx : i;
        this.divergence[i] = (ox[ir]! - ox[il]!) * inv2Dx + (oy[iu]! - oy[id]!) * inv2Dy;
        this.vorticity[i] = (fy[ir]! - fy[il]!) * inv2Dx - (fx[iu]! - fx[id]!) * inv2Dy;
      }
    }
  }

  private updateMix(dt: number): void {
    const nx = this.nx;
    const ny = this.ny;
    const fx = this.flowX;
    const fy = this.flowY;
    const mix = this.mix;
    const a = this.mixA;
    const b = this.mixB;
    for (let iy = 0; iy < ny; iy++) {
      const y = this.nodeY(iy);
      for (let ix = 0; ix < nx; ix++) {
        const i = iy * nx + ix;
        if (this.boundary[i] === 1) {
          a[i] = mix[i]!;
          continue;
        }
        a[i] = clamp01(this.sampleArray(mix, this.nodeX(ix) - fx[i]! * dt, y - fy[i]! * dt));
      }
    }
    const diffuse = Math.min(0.28, this.viscosity * dt * 13 + 0.004);
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const i = iy * nx + ix;
        if (this.boundary[i] === 1) {
          b[i] = 0;
          continue;
        }
        const il = ix > 0 ? i - 1 : i;
        const ir = ix < nx - 1 ? i + 1 : i;
        const id = iy > 0 ? i - nx : i;
        const iu = iy < ny - 1 ? i + nx : i;
        const avg = (a[il]! + a[ir]! + a[id]! + a[iu]!) * 0.25;
        b[i] = clamp01(a[i]! + (avg - a[i]!) * diffuse);
      }
    }
    mix.set(b);
  }

  private updatePressure(): void {
    const N = this.nodeCount;
    const h = this.heightField;
    const p = this.pressure;
    for (let i = 0; i < N; i++) {
      if (this.boundary[i] === 1) {
        p[i] = 0;
      } else {
        const dent = 1 - h[i]!;
        p[i] = dent > 0 ? Math.min(1.6, dent / DENT_STRESS_REFERENCE) : 0;
      }
    }
  }

  private writeDetachedEvent(i: number, x: number, y: number, vx: number, vy: number, stress: number): void {
    const slot = this.eventHead & (SHARD_EVENT_CAPACITY - 1);
    const e = this.eventObjects[slot];
    if (e !== undefined) {
      e.shardId = i;
      e.x = x;
      e.y = y;
      e.vx = vx;
      e.vy = vy;
      e.stress = stress;
      e.step = this.stepIndex;
      e.timeSec = this.timeSec;
    }
    this.eventHead++;
    if (this.queuedEventCount < SHARD_EVENT_CAPACITY) this.queuedEventCount++;
  }

  private updateCrust(dt: number): void {
    const nx = this.nx;
    const ny = this.ny;
    for (let i = 0; i < this.shardCount; i++) {
      const hx = this.crust.homeX[i] ?? 0;
      const hy = this.crust.homeY[i] ?? 0;
      const ox = this.sampleArray(this.offsetX, hx, hy);
      const oy = this.sampleArray(this.offsetY, hx, hy);
      if (this.shardAttached[i] === 1) {
        const cx = hx + ox;
        const cy = hy + oy;
        this.shardX[i] = cx;
        this.shardY[i] = cy;
        const p = this.sampleArray(this.pressure, cx, cy);
        // The wave solver stores physical curvature (1 / length²); normalise it to a
        // grid-independent curvature signal before comparing with the material threshold.
        const lap = this.sampleArray(this.laplacian, cx, cy) * this.spacingX * this.spacingY;
        const divergence = this.sampleArray(this.divergence, cx, cy);
        const vorticity = this.sampleArray(this.vorticity, cx, cy);
        let stress = clamp01(
          p * 0.65 + Math.max(0, -lap) * 0.06 + Math.abs(divergence) * 0.18 + Math.abs(vorticity) * 0.018,
        );
        if (this.bodyShape !== 'gel') {
          // Sculpted bodies are closed shells: squeezing a flank lifts the
          // local surface and strains the crust even without an inward dent.
          const thicknessChange = Math.abs(this.sampleArray(this.heightField, cx, cy) - 1);
          const shellK = this.bodyShape === 'egg' ? 1.0 : 0.48;
          stress = clamp01(stress + thicknessChange * 1.02 * shellK + Math.abs(divergence) * (0.43 * shellK + 0.07) + Math.abs(vorticity) * 0.03);
          const prior = this.shardDamage[i] ?? 0;
          const fatigue = Math.max(0, stress - this.crustFractureThreshold * 0.58) * dt * 4.0 * shellK;
          this.shardDamage[i] = Math.min(1.5, prior * Math.exp(-dt * 0.22) + fatigue);
          stress = Math.min(1, Math.max(stress, this.shardDamage[i]!));
        }
        this.shardStress[i] = stress;
        if (stress >= this.crustFractureThreshold) {
          this.shardAttached[i] = 0;
          this.detachedCount++;
          const flowX = this.sampleArray(this.flowX, cx, cy);
          const flowY = this.sampleArray(this.flowY, cx, cy);
          const kick = 0.55 + stress * 0.5;
          const vx = flowX * 1.2 + (this.shardBiasX[i] ?? 0) * kick;
          const vy = flowY * 1.2 + (this.shardBiasY[i] ?? 0) * kick;
          this.shardVX[i] = vx;
          this.shardVY[i] = vy;
          this.shardAngularVelocity[i] = vorticity * 0.7 + (this.shardSpinBias[i] ?? 0) * (0.5 + stress);
          this.shardScale[i] = 1;
          this.writeDetachedEvent(i, cx, cy, vx, vy, stress);
          if (this.bodyShape !== 'gel') {
            // Load sheds into the neighbouring bonded cells. This is a fixed
            // radius over flat home centroids, not a per-frame neighbour search.
            const reach = 0.27;
            for (let j = 0; j < this.shardCount; j++) {
              if (j === i || this.shardAttached[j] !== 1) continue;
              const ddx = (this.crust.homeX[j] ?? 0) - (this.crust.homeX[i] ?? 0);
              const ddy = (this.crust.homeY[j] ?? 0) - (this.crust.homeY[i] ?? 0);
              const dist = Math.sqrt(ddx * ddx + ddy * ddy);
              if (dist < reach) {
                this.shardDamage[j] = Math.min(1.5, (this.shardDamage[j] ?? 0) + (1 - dist / reach) * (0.045 + stress * 0.06));
              }
            }
          }
          // A torn shell injects a small vortex / impulse into the filling below it.
          if (nx > 2 && ny > 2) {
            const ix = clamp(Math.round((cx + this.halfW) / this.spacingX), 1, nx - 2);
            const iy = clamp(Math.round((cy + this.halfH) / this.spacingY), 1, ny - 2);
            const idx = iy * nx + ix;
            this.flowX[idx] = clamp(this.flowX[idx]! + (this.shardBiasY[i] ?? 0) * 0.16, -MAX_FLOW_SPEED, MAX_FLOW_SPEED);
            this.flowY[idx] = clamp(this.flowY[idx]! - (this.shardBiasX[i] ?? 0) * 0.16, -MAX_FLOW_SPEED, MAX_FLOW_SPEED);
          }
        }
      }
    }

    const advectFollow = Math.min(1, dt * (3.2 + this.stretchCohesion * 6.5));
    for (let i = 0; i < this.shardCount; i++) {
      if (this.shardAttached[i] === 1) continue;
      let x = this.shardX[i]!;
      let y = this.shardY[i]!;
      let vx = this.shardVX[i]!;
      let vy = this.shardVY[i]!;
      let angle = this.shardAngle[i]!;
      let omega = this.shardAngularVelocity[i]!;
      let scale = this.shardScale[i]!;
      const fx = this.sampleArray(this.flowX, x, y);
      const fy = this.sampleArray(this.flowY, x, y);
      const curl = this.sampleArray(this.vorticity, x, y);
      vx += (fx * 1.16 - vx) * advectFollow;
      vy += (fy * 1.16 - vy) * advectFollow;
      omega += (curl * 0.52 - omega) * Math.min(1, dt * 2.4);
      omega *= Math.pow(0.5, dt / 1.35);
      x += vx * dt;
      y += vy * dt;
      angle += omega * dt;
      scale += (0.9 - scale) * Math.min(1, dt * 2.2);
      const radius = Math.max(0.008, (this.crust.maxRadius[i] ?? 0) * scale + 0.006);
      const hw = Math.max(0.012, this.halfW - radius);
      const hh = Math.max(0.012, this.halfH - radius);
      const cr = Math.max(0.004, Math.min(hw, hh, this.cornerRadius - radius * 0.55));
      this.scratchPoint.x = x;
      this.scratchPoint.y = y;
      const hit = projectIntoRoundedBox(this.scratchPoint, hw, hh, cr, 0.003);
      if (hit) {
        sdRoundedBoxGradient(this.scratchPoint.x, this.scratchPoint.y, hw, hh, cr, this.scratchNormal, 0.002);
        const nl = Math.hypot(this.scratchNormal.x, this.scratchNormal.y) || 1;
        const nxn = this.scratchNormal.x / nl;
        const nyn = this.scratchNormal.y / nl;
        const vn = vx * nxn + vy * nyn;
        if (vn > 0) {
          vx -= 1.32 * vn * nxn;
          vy -= 1.32 * vn * nyn;
          omega += (vx * nyn - vy * nxn) * 0.06;
        }
      }
      this.shardX[i] = this.scratchPoint.x;
      this.shardY[i] = this.scratchPoint.y;
      this.shardVX[i] = vx;
      this.shardVY[i] = vy;
      this.shardAngle[i] = angle;
      this.shardAngularVelocity[i] = omega;
      this.shardScale[i] = scale;
    }
  }

  private updateParticles(dt: number): void {
    const nx = this.nx;
    const ny = this.ny;
    const fx = this.flowX;
    const fy = this.flowY;
    const r = this.particleRadius;
    const hw = Math.max(0.012, this.halfW - r);
    const hh = Math.max(0.012, this.halfH - r);
    const cr = Math.max(0.004, Math.min(hw, hh, this.cornerRadius - r));
    const follow = Math.min(1, dt * (2.0 + this.particleDrag * 15));
    const shardMassRatio = 0.0018;
    for (let i = 0; i < this.particleCount; i++) {
      let x = this.particleX[i]!;
      let y = this.particleY[i]!;
      let vx = this.particleVX[i]!;
      let vy = this.particleVY[i]!;
      let angle = this.particleAngle[i]!;
      let omega = this.particleAngularVelocity[i]!;
      const flowAtX = this.sampleArray(fx, x, y);
      const flowAtY = this.sampleArray(fy, x, y);
      const curl = this.sampleArray(this.vorticity, x, y);
      const localMix = this.sampleArray(this.mix, x, y);
      vx += (flowAtX - vx) * follow;
      vy += (flowAtY - vy) * follow;
      // Buoyant shimmer is driven by local flow only: an untouched bag is a
      // true fixed point, so a reset restores every grain exactly.
      const phase = this.timeSec * 1.17 + i * 2.399963;
      const stir = (Math.abs(flowAtX) + Math.abs(flowAtY) + Math.abs(curl) * 0.35) * 0.075;
      vx += Math.sin(phase * 1.31) * stir * dt * 3;
      vy += Math.cos(phase * 0.87) * stir * dt * 3;
      omega += (curl * 0.64 - omega) * Math.min(1, dt * 2.8);
      omega *= Math.pow(0.5, dt / 1.1);
      x += vx * dt;
      y += vy * dt;

      // Detached shards behave as softly colliding, mass-bearing discs in the same flow.
      for (let s = 0; s < this.shardCount; s++) {
        if (this.shardAttached[s] === 1) continue;
        const sx = this.shardX[s]!;
        const sy = this.shardY[s]!;
        const area = this.crust.area[s] ?? 0.01;
        const sr = Math.max(0.012, Math.sqrt(area / Math.PI) * this.shardScale[s]! * 0.86);
        let dx = x - sx;
        let dy = y - sy;
        const dist2 = dx * dx + dy * dy;
        const reach = sr + r;
        if (dist2 < reach * reach && dist2 > 1e-12) {
          const dist = Math.sqrt(dist2);
          const nxr = dx / dist;
          const nyr = dy / dist;
          const push = reach - dist;
          x += nxr * push;
          y += nyr * push;
          const relVX = vx - this.shardVX[s]!;
          const relVY = vy - this.shardVY[s]!;
          const vn = relVX * nxr + relVY * nyr;
          if (vn < 0) {
            const impulse = -1.28 * vn;
            vx += nxr * impulse * 0.35;
            vy += nyr * impulse * 0.35;
            this.shardVX[s] = clamp(this.shardVX[s]! - nxr * impulse * shardMassRatio, -3, 3);
            this.shardVY[s] = clamp(this.shardVY[s]! - nyr * impulse * shardMassRatio, -3, 3);
            omega += (relVX * nyr - relVY * nxr) * 0.18;
          }
        }
      }

      this.scratchPoint.x = x;
      this.scratchPoint.y = y;
      const hit = projectIntoRoundedBox(this.scratchPoint, hw, hh, cr, 0.0025);
      if (hit) {
        sdRoundedBoxGradient(this.scratchPoint.x, this.scratchPoint.y, hw, hh, cr, this.scratchNormal, 0.002);
        const nl = Math.hypot(this.scratchNormal.x, this.scratchNormal.y);
        if (nl > 1e-8) {
          const nxn = this.scratchNormal.x / nl;
          const nyn = this.scratchNormal.y / nl;
          const vn = vx * nxn + vy * nyn;
          if (vn > 0) {
            vx -= 1.24 * vn * nxn;
            vy -= 1.24 * vn * nyn;
            const tx = -nyn;
            const ty = nxn;
            const tv = vx * tx + vy * ty;
            vx -= tx * tv * 0.045;
            vy -= ty * tv * 0.045;
          }
        }
      }
      x = this.scratchPoint.x;
      y = this.scratchPoint.y;
      if (this.bodyShape === 'cup') {
        // The pearls bounce off the inner cup wall instead of wandering into the bag corners.
        const rn = this.bodyNorm(x, y);
        const cupLimit = 0.84;
        if (rn > cupLimit) {
          const k = cupLimit / rn;
          const nxr = x;
          const nyr = y;
          const nl = Math.hypot(nxr, nyr) || 1;
          const nxn = nxr / nl;
          const nyn = nyr / nl;
          x *= k;
          y *= k;
          const vn = vx * nxn + vy * nyn;
          if (vn > 0) {
            vx -= 1.16 * vn * nxn;
            vy -= 1.16 * vn * nyn;
          }
        }
      }
      angle += omega * dt;
      this.particleX[i] = x;
      this.particleY[i] = y;
      this.particleVX[i] = vx;
      this.particleVY[i] = vy;
      this.particleAngle[i] = angle;
      this.particleAngularVelocity[i] = omega;

      // Back-reaction into the carrier fluid is intentionally small (particles are tracers with mass).
      if (nx > 2 && ny > 2) {
        const ix = clamp(Math.round((x + this.halfW) / this.spacingX), 1, nx - 2);
        const iy = clamp(Math.round((y + this.halfH) / this.spacingY), 1, ny - 2);
        const idx = iy * nx + ix;
        const feedback = 0.00055 * (0.45 + this.particleDrag) * (0.35 + localMix);
        fx[idx] = fx[idx]! + (vx - fx[idx]!) * feedback;
        fy[idx] = fy[idx]! + (vy - fy[idx]!) * feedback;
      }
    }
  }

  /** Write world-space XY for every crust vertex into a caller-owned Float32Array. */
  writeShardVertexPositions(out: Float32Array): void {
    const topo = this.crust;
    if (out.length < topo.vertexCount * 2) return;
    for (let v = 0; v < topo.vertexCount; v++) {
      const s = topo.vertexShard[v] ?? 0;
      const lx = topo.vertexLocalX[v] ?? 0;
      const ly = topo.vertexLocalY[v] ?? 0;
      if (this.shardAttached[s] === 1) {
        const hx = topo.vertexHomeX[v] ?? 0;
        const hy = topo.vertexHomeY[v] ?? 0;
        out[v * 2] = hx + this.sampleArray(this.offsetX, hx, hy);
        out[v * 2 + 1] = hy + this.sampleArray(this.offsetY, hx, hy);
      } else {
        const scale = this.shardScale[s] ?? 1;
        const angle = this.shardAngle[s] ?? 0;
        const c = Math.cos(angle) * scale;
        const sn = Math.sin(angle) * scale;
        out[v * 2] = this.shardX[s]! + lx * c - ly * sn;
        out[v * 2 + 1] = this.shardY[s]! + lx * sn + ly * c;
      }
    }
  }

  /** Largest signed wall penetration among detached shard vertices and particles; <= 0 means contained. */
  getMaxWallPenetration(): number {
    let worst = -Infinity;
    const topo = this.crust;
    for (let v = 0; v < topo.vertexCount; v++) {
      const s = topo.vertexShard[v] ?? 0;
      if (this.shardAttached[s] === 1) continue;
      const scale = this.shardScale[s] ?? 1;
      const angle = this.shardAngle[s] ?? 0;
      const c = Math.cos(angle) * scale;
      const sn = Math.sin(angle) * scale;
      const lx = topo.vertexLocalX[v] ?? 0;
      const ly = topo.vertexLocalY[v] ?? 0;
      const x = this.shardX[s]! + lx * c - ly * sn;
      const y = this.shardY[s]! + lx * sn + ly * c;
      const d = sdRoundedBox(x, y, this.halfW, this.halfH, this.cornerRadius);
      if (d > worst) worst = d;
    }
    const r = this.particleRadius;
    for (let i = 0; i < this.particleCount; i++) {
      const d =
        sdRoundedBox(
          this.particleX[i]!,
          this.particleY[i]!,
          this.halfW - r,
          this.halfH - r,
          Math.max(0.001, this.cornerRadius - r),
        ) - r;
      if (d > worst) worst = d;
    }
    return worst === -Infinity ? -1 : worst;
  }

  /** Largest distance from rest thickness; useful to prove real, non-animated deformation. */
  getMaxHeightDeviation(): number {
    let worst = 0;
    for (let i = 0; i < this.nodeCount; i++) {
      const d = Math.abs(this.heightField[i]! - 1);
      if (d > worst) worst = d;
    }
    return worst;
  }

  getMaxOffset(): number {
    let worst = 0;
    for (let i = 0; i < this.nodeCount; i++) {
      const d = Math.hypot(this.offsetX[i]!, this.offsetY[i]!);
      if (d > worst) worst = d;
    }
    return worst;
  }
}
