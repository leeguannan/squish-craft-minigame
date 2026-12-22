#!/usr/bin/env node
/** Hot-path probe: gesture dispatch plus the 10,000-step M1 steady-state benchmark. */
import { performance } from 'node:perf_hooks';
import { mkdirSync, writeFileSync } from 'node:fs';
import { getHeapSpaceStatistics } from 'node:v8';
import { GestureDispatcher, SquishPhysics } from '@squish-craft/physics-core';

if (typeof global.gc !== 'function') {
  throw new Error('Steady-state heap measurement requires --expose-gc (use npm run bench:m1)');
}

const dispatcher = new GestureDispatcher();
const first = { pointerId: 1, phase: 'down', x: 160, y: 470, timeMs: 0 };
const second = { pointerId: 2, phase: 'down', x: 270, y: 470, timeMs: 0 };
const count = 2_000_000;

for (let i = 0; i < 200_000; i++) {
  first.phase = 'move';
  first.x = 170 + Math.sin(i * 0.01) * 30;
  first.y = 480 + Math.cos(i * 0.01) * 20;
  first.timeMs = i * 8;
  dispatcher.handle(first);
}
dispatcher.reset();
first.phase = 'down';
second.phase = 'down';
first.x = 160; first.y = 470; first.timeMs = 0;
second.x = 270; second.y = 470; second.timeMs = 0;
dispatcher.handle(first);
dispatcher.handle(second);
let singleStarted = performance.now();
for (let i = 0; i < count; i++) {
  first.phase = 'move';
  first.x = 170 + Math.sin(i * 0.01) * 30;
  first.y = 480 + Math.cos(i * 0.01) * 20;
  first.timeMs = i * 8;
  dispatcher.handle(first);
}
const singleElapsedMs = performance.now() - singleStarted;
const singleNsPerEvent = (singleElapsedMs * 1e6) / count;

dispatcher.reset();
first.phase = 'down';
second.phase = 'down';
first.x = 160; first.y = 470; first.timeMs = 0;
second.x = 270; second.y = 470; second.timeMs = 0;
dispatcher.handle(first);
dispatcher.handle(second);
singleStarted = performance.now();
for (let i = 0; i < count; i++) {
  first.phase = 'move';
  first.x = 170 + Math.sin(i * 0.01) * 20;
  first.y = 480 + Math.cos(i * 0.01) * 12;
  first.timeMs = i * 8;
  dispatcher.handle(first);
  second.phase = 'move';
  second.x = 270 - Math.sin(i * 0.01) * 20;
  second.y = 480 - Math.cos(i * 0.01) * 12;
  second.timeMs = i * 8;
  dispatcher.handle(second);
}
const pinchElapsedMs = performance.now() - singleStarted;
const pinchNsPerPair = (pinchElapsedMs * 1e6) / count;

const physics = new SquishPhysics({
  width: 1.9, height: 1.52, columns: 48, rows: 48,
  hasCrust: true, crustShardCount: 64, crustFractureThreshold: 0.38,
  viscosity: 0.22, elasticity: 0.15, reboundHalfLifeSec: 3.2,
  stretchCohesion: 0.35, colorMixRate: 0.65,
  particleCount: 110, particleRadius: 0.0225, particleDrag: 0.84,
});
const stepIterations = 10_000;
const stepSamples = new Float64Array(stepIterations);
/** Small call target: fully optimised during dry runs and reused by the measured loop. */
function runOneStep(phase, sampleIndex, samples) {
  physics.setSinglePointer(
    -0.35 + Math.sin(phase * 0.035) * 0.45,
    0.05 + Math.cos(phase * 0.027) * 0.25,
    1,
    Math.cos(phase * 0.035) * 1.4,
    -Math.sin(phase * 0.027) * 0.9,
  );
  const started = performance.now();
  physics.step(1 / 60);
  samples[sampleIndex] = performance.now() - started;
}
function runSteps(iterations, phaseOffset, samples) {
  for (let i = 0; i < iterations; i++) runOneStep(phaseOffset + i, i, samples);
}
// Four dry runs settle V8 tiering, feedback vectors and the per-step timer path.
const warmupSteps = 40_000;
for (let round = 0; round < 4; round++) runSteps(stepIterations, round * stepIterations, stepSamples);
global.gc();
global.gc();
const spacesBefore = Object.fromEntries(getHeapSpaceStatistics().map((space) => [space.space_name, space.space_used_size]));
const heapBefore = process.memoryUsage();
runSteps(stepIterations, warmupSteps, stepSamples);
global.gc();
global.gc();
const heapAfter = process.memoryUsage();
const spacesAfter = Object.fromEntries(getHeapSpaceStatistics().map((space) => [space.space_name, space.space_used_size]));
// Sorting allocates its result array, so it happens only after retention is sampled.
const sortedStepSamples = Array.from(stepSamples).sort((a, b) => a - b);
let stepTotalMs = 0;
for (let i = 0; i < stepIterations; i++) stepTotalMs += stepSamples[i];
const avgMsPerStep = stepTotalMs / stepIterations;
const p95MsPerStep = sortedStepSamples[Math.ceil(stepIterations * 0.95) - 1];
const p99MsPerStep = sortedStepSamples[Math.ceil(stepIterations * 0.99) - 1];
const maxMsPerStep = sortedStepSamples[stepIterations - 1];
const heapUsedDeltaBytes = heapAfter.heapUsed - heapBefore.heapUsed;
const steadyStateLeakBytes = Math.max(0, heapUsedDeltaBytes);
const stepBudgetMs = 2.5;

const report = {
  runtime: `Node ${process.version} ${process.platform}/${process.arch}`,
  command: 'node --expose-gc --import tsx scripts/bench-m0.mjs',
  gestureDispatch: {
    singleMove: { iterations: count, elapsedMs: singleElapsedMs, nsPerEvent: singleNsPerEvent, eventsPerFrame16_67ms: 16_666_667 / singleNsPerEvent },
    pinchMove: { iterations: count, elapsedMs: pinchElapsedMs, nsPerPointerEvent: pinchNsPerPair / 2, nsPerPair: pinchNsPerPair },
  },
  physicsStep: {
    grid: '48×48 + 64 Voronoi shards + 110 particles',
    scenario: 'continuous single-finger drag with pressure 1.0, dt=1/60 s',
    warmupSteps, iterations: stepIterations,
    totalMs: stepTotalMs, avgMsPerStep, p95MsPerStep, p99MsPerStep, maxMsPerStep, minMsPerStep: sortedStepSamples[0],
    shareOf60FpsBudgetPercent: avgMsPerStep / (1000 / 60) * 100,
    volumeError: physics.volumeError, detachedShards: physics.detachedCount,
    finalStep: physics.stepIndex,
    forcedGcBeforeHeap: true,
    heapUsedBeforeBytes: heapBefore.heapUsed,
    heapUsedAfterBytes: heapAfter.heapUsed,
    heapUsedDeltaBytes,
    steadyStateLeakBytes,
    heapSpaceDeltaBytes: Object.fromEntries(Object.keys(spacesAfter).map((name) => [name, spacesAfter[name] - spacesBefore[name]])),
    arrayBuffersBeforeBytes: heapBefore.arrayBuffers,
    arrayBuffersAfterBytes: heapAfter.arrayBuffers,
    p95BudgetMs: stepBudgetMs,
    p95WithinBudget: p95MsPerStep <= stepBudgetMs,
  },
};
const reportPath = new URL('../dist/_reports/bench-m1.json', import.meta.url);
mkdirSync(new URL('../dist/_reports/', import.meta.url), { recursive: true });
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (!report.physicsStep.p95WithinBudget) process.exitCode = 1;
