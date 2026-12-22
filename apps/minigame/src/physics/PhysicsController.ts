import { SquishPhysics, type PinchGesturePhase, type SingleGesturePhase } from '@squish-craft/physics-core';
import type { SkuManifest } from '@squish-craft/sku-schema';

/** M1 uses one deterministic simulation grid; lower-end GPUs shed pixel cost first. */
export const PHYSICS_GRID_COLUMNS = 48;
export const PHYSICS_GRID_ROWS = 48;
export const POUCH_WIDTH = 1.9;
export const POUCH_HEIGHT = 1.52;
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

  constructor(manifest: SkuManifest) {
    this.manifest = manifest;
    const feel = manifest.physics;
    this.physics = new SquishPhysics({
      width: POUCH_WIDTH,
      height: POUCH_HEIGHT,
      columns: PHYSICS_GRID_COLUMNS,
      rows: PHYSICS_GRID_ROWS,
      hasCrust: feel.hasCrust && feel.crustShardCount > 0,
      crustShardCount: feel.crustShardCount,
      crustFractureThreshold: feel.crustFractureThreshold,
      viscosity: feel.viscosity,
      elasticity: feel.elasticity,
      reboundHalfLifeSec: feel.reboundHalfLifeSec,
      stretchCohesion: feel.stretchCohesion,
      colorMixRate: feel.colorMixRate,
      particleCount: manifest.particles.count,
      particleRadius: manifest.particles.radiusPx * LOCAL_UNITS_PER_PARTICLE_PIXEL,
      particleDrag: manifest.particles.drag,
    });
  }

  reset(): void {
    this.physics.reset();
    this.clearInputs();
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
