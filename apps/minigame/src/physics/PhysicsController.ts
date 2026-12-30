import { SquishPhysics, type PinchGesturePhase, type SingleGesturePhase } from '@squish-craft/physics-core';
import { resolveSkuShape, type SkuManifest } from '@squish-craft/sku-schema';
import { activeParticleCount, QUALITY_PROFILES, type QualityProfile, type QualityTier } from '../app/quality';

/** Reference high-tier grid; the medium profile drives the solver with 36×36. */
export const PHYSICS_GRID_COLUMNS = 48;
export const PHYSICS_GRID_ROWS = 48;
export const POUCH_WIDTH = 1.9;
export const POUCH_HEIGHT = 1.95;
/** Upright duck-egg oval: about 60% of the clear inner pouch area, with air all round. */
export const EGG_HALF_WIDTH = 0.82;
export const EGG_HALF_HEIGHT = 0.94;
/** 4.5 logical pixels at the reference 360-wide bag maps to 0.0225 local units. */
const LOCAL_UNITS_PER_PARTICLE_PIXEL = 1 / 200;

/** Normalisation references for the acoustic-rate readout (measured on the 48×48 grid). */
const STRAIN_RATE_REF = 0.9;
const REBOUND_RATE_REF = 0.55;
const SHEAR_ENERGY_REF = 3.2;
const CORE_MIX_REF = 0.5;
const HAND_SPEED_REF = 1.2;
const PINCH_SPEED_REF = 0.9;
const PINCH_SPAN_LIMIT = 0.65;

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * Owns the pure physics solver and feeds it the latest standard gesture state.
 * No rendering, platform or timing code lives here, so the exact same controller
 * can be driven in Node benchmarks or by another target's bridge.
 */
export class PhysicsController {
  readonly physics: SquishPhysics;
  readonly manifest: SkuManifest;
  readonly quality: QualityProfile;

  private singleActive = false;
  private singleX = 0;
  private singleY = 0;
  private singleVX = 0;
  private singleVY = 0;
  private singlePressure = 0;
  private singlePressureTarget = 0;

  private pinchActive = false;
  private pinchX = 0;
  private pinchY = 0;
  private pinchDistance = 0;
  private pinchVelocity = 0;
  private pinchAxisX = 1;
  private pinchAxisY = 0;
  private pinchBaseDistance = 0;

  // ---- Acoustic-rate readout (normalised, refreshed after each physics step) ----
  /** RMS bag-height velocity, 0 at rest. */
  bagStrainRate = 0;
  /** RMS core flow magnitude (viscous shear energy), 0 at rest. */
  coreShearEnergy = 0;
  /** Post-release elastic rebound speed (zero while a finger is still down). */
  reboundVelocity = 0;
  /** Mean core colour mix normalized to [0, 1]. */
  coreMix = 0;
  /** Combined finger / core shear squeeze rate. */
  squeezeRate = 0;
  /** Pinch distance velocity normalized to [0, 1]. */
  pinchSpeed = 0;
  /** Pinch span relative to the gesture's starting separation. */
  pinchAmount = 0;
  /** Crush / pressure level from single-finger press or pinch stretch. */
  crush = 0;

  constructor(manifest: SkuManifest, tier: QualityTier = 'high') {
    this.manifest = manifest;
    this.quality = QUALITY_PROFILES[tier];
    const feel = manifest.physics;
    const shape = resolveSkuShape(manifest.shape, feel.hasCrust);
    const maxHalfW = 0.88;
    const maxHalfH = 0.94;
    const cutoff = maxHalfW / maxHalfH;
    const halfW = shape.aspect >= cutoff ? maxHalfW : maxHalfH * shape.aspect;
    const halfH = shape.aspect >= cutoff ? maxHalfW / shape.aspect : maxHalfH;
    const bodyHalfWidth = Math.max(0.42, Math.min(maxHalfW, halfW));
    const bodyHalfHeight = Math.max(0.42, Math.min(maxHalfH, halfH));
    this.physics = new SquishPhysics({
      width: POUCH_WIDTH,
      height: POUCH_HEIGHT,
      columns: this.quality.columns,
      rows: this.quality.rows,
      bodyShape: shape.kind,
      bodyExponent: shape.exponent,
      bodyTaper: shape.taper,
      eggHalfWidth: bodyHalfWidth,
      eggHalfHeight: bodyHalfHeight,
      contactRadius: Math.max(0.3, Math.min(0.5, Math.min(bodyHalfWidth, bodyHalfHeight) * 0.56)),
      hasCrust: feel.hasCrust && feel.crustShardCount > 0,
      crustShardCount: feel.crustShardCount,
      crustFractureThreshold: feel.crustFractureThreshold,
      viscosity: feel.viscosity,
      elasticity: feel.elasticity,
      reboundHalfLifeSec: feel.reboundHalfLifeSec,
      stretchCohesion: feel.stretchCohesion,
      colorMixRate: feel.colorMixRate,
      particleCount: activeParticleCount(manifest.particles.count, this.quality),
      particleRadius: manifest.particles.radiusPx * LOCAL_UNITS_PER_PARTICLE_PIXEL,
      particleDrag: manifest.particles.drag,
    });
  }

  reset(): void {
    this.physics.reset();
    this.clearInputs();
    this.zeroAcoustics();
  }

  /**
   * One-way warm-tier migration. Bilinearly resamples the continuous gel fields,
   * keeps detached shards and the live touch state, and keeps the leading particles.
   * Only runs on a quality downgrade, never in the per-frame path.
   */
  adoptFrom(source: PhysicsController): void {
    const from = source.physics;
    const to = this.physics;
    const fields: ReadonlyArray<readonly [Float32Array, Float32Array]> = [
      [to.heightField, from.heightField],
      [to.heightVelocity, from.heightVelocity],
      [to.pressure, from.pressure],
      [to.flowX, from.flowX],
      [to.flowY, from.flowY],
      [to.offsetX, from.offsetX],
      [to.offsetY, from.offsetY],
      [to.mix, from.mix],
    ];
    const snx = from.nx;
    const sny = from.ny;
    const dnx = to.nx;
    const dny = to.ny;
    for (const [destination, sampled] of fields) {
      for (let iy = 0; iy < dny; iy++) {
        const fy = (iy * (sny - 1)) / (dny - 1);
        const y0 = Math.min(sny - 2, Math.floor(fy));
        const ty = fy - y0;
        for (let ix = 0; ix < dnx; ix++) {
          const fx = (ix * (snx - 1)) / (dnx - 1);
          const x0 = Math.min(snx - 2, Math.floor(fx));
          const tx = fx - x0;
          const a = y0 * snx + x0;
          const top = sampled[a]! * (1 - tx) + sampled[a + 1]! * tx;
          const bottom = sampled[a + snx]! * (1 - tx) + sampled[a + snx + 1]! * tx;
          destination[iy * dnx + ix] = top * (1 - ty) + bottom * ty;
        }
      }
    }
    to.timeSec = from.timeSec;
    to.stepIndex = from.stepIndex;
    to.detachedCount = from.detachedCount;
    to.volumeError = 0;
    if (to.shardCount === from.shardCount) {
      to.shardAttached.set(from.shardAttached);
      to.shardX.set(from.shardX);
      to.shardY.set(from.shardY);
      to.shardVX.set(from.shardVX);
      to.shardVY.set(from.shardVY);
      to.shardAngle.set(from.shardAngle);
      to.shardAngularVelocity.set(from.shardAngularVelocity);
      to.shardScale.set(from.shardScale);
      to.shardStress.set(from.shardStress);
    }
    const sharedParticles = Math.min(to.particleCount, from.particleCount);
    for (let i = 0; i < sharedParticles; i++) {
      to.particleX[i] = from.particleX[i]!;
      to.particleY[i] = from.particleY[i]!;
      to.particleVX[i] = from.particleVX[i]!;
      to.particleVY[i] = from.particleVY[i]!;
      to.particleAngle[i] = from.particleAngle[i]!;
      to.particleAngularVelocity[i] = from.particleAngularVelocity[i]!;
    }
    this.singleActive = source.singleActive;
    this.singleX = source.singleX;
    this.singleY = source.singleY;
    this.singleVX = source.singleVX;
    this.singleVY = source.singleVY;
    this.singlePressure = source.singlePressure;
    this.singlePressureTarget = source.singlePressureTarget;
    this.pinchActive = source.pinchActive;
    this.pinchX = source.pinchX;
    this.pinchY = source.pinchY;
    this.pinchDistance = source.pinchDistance;
    this.pinchVelocity = source.pinchVelocity;
    this.pinchAxisX = source.pinchAxisX;
    this.pinchAxisY = source.pinchAxisY;
  }

  /** Forget in-flight touches without altering the current gel shape. */
  clearInputs(): void {
    this.singleActive = false;
    this.pinchActive = false;
    this.singlePressure = 0;
    this.singlePressureTarget = 0;
    this.singleVX = 0;
    this.singleVY = 0;
    this.pinchVelocity = 0;
    this.pinchBaseDistance = 0;
    this.physics.clearSinglePointer();
    this.physics.clearPinch();
    this.squeezeRate = 0;
    this.pinchSpeed = 0;
    this.pinchAmount = 0;
    this.crush = 0;
  }

  /** Coordinates are pouch-local; velocity is local units per second. */
  applySingle(phase: SingleGesturePhase, x: number, y: number, vx: number, vy: number): void {
    if (phase === 'end' || phase === 'cancel') {
      this.singleActive = false;
      this.singlePressureTarget = 0;
      this.singleVX = 0;
      this.singleVY = 0;
      return;
    }
    this.singleActive = true;
    this.singleX = x;
    this.singleY = y;
    this.singleVX = vx;
    this.singleVY = vy;
    if (phase === 'start') {
      this.singlePressureTarget = 0.94;
      if (this.singlePressure < 0.2) this.singlePressure = 0.2;
    } else {
      this.singlePressureTarget = 1;
    }
  }

  /** Pinch values are already converted from viewport space into pouch-local units. */
  applyPinch(
    phase: PinchGesturePhase,
    centerX: number,
    centerY: number,
    distance: number,
    velocity: number,
    rotationDelta: number,
    axisX: number,
    axisY: number,
  ): void {
    if (phase === 'end' || phase === 'cancel') {
      this.pinchActive = false;
      this.pinchVelocity = 0;
      this.physics.clearPinch();
      return;
    }
    if (phase === 'start') this.pinchBaseDistance = Math.abs(distance);
    this.pinchActive = true;
    this.pinchX = centerX;
    this.pinchY = centerY;
    this.pinchDistance = distance;
    this.pinchVelocity = velocity;
    this.pinchAxisX = axisX;
    this.pinchAxisY = axisY;
    this.physics.setPinch(centerX, centerY, distance, velocity, rotationDelta, axisX, axisY);
  }

  private zeroAcoustics(): void {
    this.bagStrainRate = 0;
    this.coreShearEnergy = 0;
    this.reboundVelocity = 0;
    this.coreMix = 0;
    this.squeezeRate = 0;
    this.pinchSpeed = 0;
    this.pinchAmount = 0;
    this.crush = 0;
  }

  /**
   * Refresh the normalised acoustic-rate readout from the solved physical
   * fields. Scalar-only and allocation-free; called once after physics.step().
   */
  readAcoustics(): void {
    const physics = this.physics;
    const count = physics.nodeCount;
    if (count <= 0) {
      this.zeroAcoustics();
      return;
    }
    const heightVelocity = physics.heightVelocity;
    const flowX = physics.flowX;
    const flowY = physics.flowY;
    const mix = physics.mix;
    let hv2 = 0;
    let flow2 = 0;
    let mixSum = 0;
    for (let i = 0; i < count; i++) {
      const hv = heightVelocity[i]!;
      hv2 += hv * hv;
      const fx = flowX[i]!;
      const fy = flowY[i]!;
      flow2 += fx * fx + fy * fy;
      mixSum += mix[i]!;
    }
    const invCount = 1 / count;
    const rmsHv = Math.sqrt(hv2 * invCount);
    const rmsFlow = Math.sqrt(flow2 * invCount);
    const pointerDown = this.singleActive || this.pinchActive;
    this.bagStrainRate = clamp01(rmsHv / STRAIN_RATE_REF);
    this.reboundVelocity = pointerDown ? 0 : clamp01(rmsHv / REBOUND_RATE_REF);
    this.coreShearEnergy = clamp01(rmsFlow / SHEAR_ENERGY_REF);
    this.coreMix = clamp01((mixSum * invCount) / CORE_MIX_REF);

    const handSpeed = this.singleActive ? Math.hypot(this.singleVX, this.singleVY) : 0;
    const pinchRelSpeed = this.pinchActive ? Math.abs(this.pinchVelocity) : 0;
    this.squeezeRate = clamp01(
      Math.max(handSpeed / HAND_SPEED_REF, pinchRelSpeed / PINCH_SPEED_REF, this.coreShearEnergy * 0.6),
    );
    this.pinchSpeed = clamp01(pinchRelSpeed / PINCH_SPEED_REF);
    if (this.pinchActive) {
      const base = Math.max(this.pinchBaseDistance, 0.1);
      const span = Math.abs(this.pinchDistance - base) / base / PINCH_SPAN_LIMIT;
      this.pinchAmount = clamp01(span);
    } else {
      this.pinchAmount = 0;
    }
    const press = this.singleActive ? clamp01(this.singlePressure) : 0;
    this.crush = clamp01(Math.max(press, this.pinchAmount * 0.4));
  }

  /**
   * Call once immediately before physics.step(dt). Only scalar state is updated;
   * no objects or arrays are created here or inside the solver step.
   */
  beforeStep(dt: number): void {
    const physics = this.physics;
    if (this.pinchActive) {
      physics.clearSinglePointer();
      physics.setPinch(
        this.pinchX,
        this.pinchY,
        this.pinchDistance,
        this.pinchVelocity,
        0,
        this.pinchAxisX,
        this.pinchAxisY,
      );
      this.pinchVelocity *= Math.exp(-dt * 8);
      return;
    }
    physics.clearPinch();
    if (this.singleActive) {
      const ease = 1 - Math.exp(-dt * 20);
      this.singlePressure += (this.singlePressureTarget - this.singlePressure) * ease;
      physics.setSinglePointer(this.singleX, this.singleY, this.singlePressure, this.singleVX, this.singleVY);
      const decay = Math.exp(-dt * 10);
      this.singleVX *= decay;
      this.singleVY *= decay;
      return;
    }
    physics.clearSinglePointer();
    this.singlePressure = 0;
  }
}
