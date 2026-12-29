import { SquishPhysics, type PinchGesturePhase, type SingleGesturePhase } from '@squish-craft/physics-core';
import type { SkuManifest } from '@squish-craft/sku-schema';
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

  constructor(manifest: SkuManifest, tier: QualityTier = 'high') {
    this.manifest = manifest;
    this.quality = QUALITY_PROFILES[tier];
    const feel = manifest.physics;
    this.physics = new SquishPhysics({
      width: POUCH_WIDTH,
      height: POUCH_HEIGHT,
      columns: this.quality.columns,
      rows: this.quality.rows,
      bodyShape: 'egg',
      eggHalfWidth: EGG_HALF_WIDTH,
      eggHalfHeight: EGG_HALF_HEIGHT,
      contactRadius: Math.min(POUCH_WIDTH, POUCH_HEIGHT) * 0.265,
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
    this.physics.clearSinglePointer();
    this.physics.clearPinch();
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
    this.pinchActive = true;
    this.pinchX = centerX;
    this.pinchY = centerY;
    this.pinchDistance = distance;
    this.pinchVelocity = velocity;
    this.pinchAxisX = axisX;
    this.pinchAxisY = axisY;
    this.physics.setPinch(centerX, centerY, distance, velocity, rotationDelta, axisX, axisY);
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
