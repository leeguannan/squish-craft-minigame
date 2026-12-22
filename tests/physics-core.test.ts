import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GestureDispatcher,
  TAU,
  clamp,
  clamp01,
  createMulberry32,
  halfLifeDecay,
  lerp,
  normalizeAngleDelta,
  projectIntoRoundedBox,
  sdRoundedBox,
  sdRoundedBoxGradient,
  smoothstep,
  type PinchGestureEvent,
  type PointerSample,
  type SingleGestureEvent,
  type Vec2Sink,
} from '../packages/physics-core/src/index';

test('math helpers clamp, interpolate and decay on their documented domains', () => {
  assert.equal(clamp(-2, 0, 1), 0);
  assert.equal(clamp(0.4, 0, 1), 0.4);
  assert.equal(clamp(5, 0, 1), 1);
  assert.equal(clamp01(-0.1), 0);
  assert.equal(clamp01(0.3), 0.3);
  assert.equal(clamp01(4), 1);
  assert.equal(lerp(10, 20, 0.25), 12.5);
  assert.equal(smoothstep(0, 1, 0), 0);
  assert.equal(smoothstep(0, 1, 0.5), 0.5);
  assert.equal(smoothstep(0, 1, 1), 1);
  assert.equal(smoothstep(1, 1, 2), 1);
  assert.equal(smoothstep(1, 1, 0), 0);
  assert.ok(Math.abs(halfLifeDecay(1, 1.5, 1.5) - 0.5) < 1e-12);
  assert.equal(halfLifeDecay(3, 0, 1), 3);
  assert.equal(halfLifeDecay(3, 1, -1), 3);
  assert.equal(TAU, Math.PI * 2);
});

test('angle deltas wrap to the shortest signed rotation', () => {
  assert.ok(Math.abs(normalizeAngleDelta(TAU) - 0) < 1e-12);
  assert.ok(Math.abs(normalizeAngleDelta(-TAU) - 0) < 1e-12);
  assert.ok(Math.abs(normalizeAngleDelta((TAU * 3) / 4) + Math.PI / 2) < 1e-12);
  assert.ok(Math.abs(normalizeAngleDelta((-TAU * 3) / 4) - Math.PI / 2) < 1e-12);
});

test('Mulberry32 is deterministic, bounded and supports inclusive integer ranges', () => {
  const a = createMulberry32(0x5eed);
  const b = createMulberry32(0x5eed);
  const rangeRng = createMulberry32(0x1234);
  const intRng = createMulberry32(0x5678);
  const seen = new Set<number>();
  for (let i = 0; i < 200; i++) {
    const value = a.next();
    assert.equal(value, b.next());
    assert.ok(value >= 0 && value < 1);
    const ranged = rangeRng.range(-2, 3);
    assert.ok(ranged >= -2 && ranged < 3);
    const integer = intRng.int(1, 5);
    assert.ok(Number.isInteger(integer) && integer >= 1 && integer <= 5);
    seen.add(integer);
  }
  assert.deepEqual([...seen].sort(), [1, 2, 3, 4, 5]);
  assert.notEqual(createMulberry32(0x5eed).next(), createMulberry32(0x5eef).next());
  assert.equal(createMulberry32(7).int(4, 2), 4);
});

test('rounded-box SDF signs the interior, wall and exterior analytically', () => {
  const halfW = 1;
  const halfH = 0.8;
  const radius = 0.2;
  assert.ok(Math.abs(sdRoundedBox(0, 0, halfW, halfH, radius) + 0.8) < 1e-12);
  assert.ok(Math.abs(sdRoundedBox(1, 0.5, halfW, halfH, radius)) < 1e-12);
  assert.ok(Math.abs(sdRoundedBox(0.5, 0.8, halfW, halfH, radius)) < 1e-12);
  assert.ok(sdRoundedBox(1.2, 0.5, halfW, halfH, radius) > 0);
  assert.ok(sdRoundedBox(-0.9, 0.7, halfW, halfH, radius) < 0);
  const corner = sdRoundedBox(1.2, 1.0, halfW, halfH, radius);
  assert.ok(Math.abs(corner - (Math.hypot(0.4, 0.4) - 0.2)) < 1e-12);
  // Symmetry under x/y reflections.
  assert.equal(sdRoundedBox(-0.37, 0.42, halfW, halfH, radius), sdRoundedBox(0.37, 0.42, halfW, halfH, radius));
  assert.equal(sdRoundedBox(0.37, -0.42, halfW, halfH, radius), sdRoundedBox(0.37, 0.42, halfW, halfH, radius));
});

test('SDF gradient sink points outward and projection keeps points inside the wall', () => {
  const sink: Vec2Sink = { x: 0, y: 0 };
  sdRoundedBoxGradient(1.2, 0.5, 1, 0.8, 0.2, sink);
  assert.ok(sink.x > 0.95 && Math.abs(sink.y) < 1e-6);
  const corner: Vec2Sink = { x: 0, y: 0 };
  sdRoundedBoxGradient(1.2, 1.0, 1, 0.8, 0.2, corner);
  assert.ok(corner.x > 0 && corner.y > 0);

  const point: Vec2Sink = { x: 1.2, y: 0.5 };
  assert.equal(projectIntoRoundedBox(point, 1, 0.8, 0.2), true);
  assert.ok(sdRoundedBox(point.x, point.y, 1, 0.8, 0.2) <= 0);
  assert.ok(point.x < 1 && point.x > 0.9);
  assert.ok(Math.abs(point.y - 0.5) < 1e-6);
  assert.equal(projectIntoRoundedBox(point, 1, 0.8, 0.2), false);

  const distantCorner: Vec2Sink = { x: 3, y: 4 };
  assert.equal(projectIntoRoundedBox(distantCorner, 1, 0.8, 0.2), true);
  assert.ok(sdRoundedBox(distantCorner.x, distantCorner.y, 1, 0.8, 0.2) <= 0);
});

function sample(pointerId: number, phase: PointerSample['phase'], x: number, y: number, timeMs: number): PointerSample {
  return { pointerId, phase, x, y, timeMs };
}

function near(actual: number, expected: number, epsilon = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} is not within ${epsilon} of ${expected}`);
}

test('single-finger stream reports position, delta, start and velocity', () => {
  const dispatcher = new GestureDispatcher();
  const events: SingleGestureEvent[] = [];
  dispatcher.onSingle((event) => events.push({ ...event }));
  dispatcher.handle(sample(1, 'down', 0.2, 0.3, 1000));
  dispatcher.handle(sample(1, 'move', 0.3, 0.35, 1100));
  dispatcher.handle(sample(1, 'up', 0.4, 0.3, 1300));
  assert.equal(dispatcher.activePointerCount, 0);
  assert.equal(events.length, 3);
  assert.deepEqual(events.map((event) => event.phase), ['start', 'move', 'end']);
  const [start, move, end] = events;
  assert.ok(start && move && end);
  assert.equal(start.kind, 'single');
  assert.equal(start.pointerId, 1);
  assert.equal(start.activePointers, 1);
  assert.equal(start.x, 0.2);
  assert.equal(start.y, 0.3);
  assert.equal(start.dx, 0);
  assert.equal(start.vx, 0);
  assert.equal(start.durationMs, 0);
  assert.equal(move.activePointers, 1);
  near(move.dx, 0.1, 1e-12);
  near(move.dy, 0.05, 1e-12);
  near(move.vx, 1.0, 1e-9);
  near(move.vy, 0.5, 1e-9);
  assert.equal(move.durationMs, 100);
  assert.equal(end.activePointers, 0);
  assert.equal(end.x, 0.4);
  assert.equal(end.y, 0.3);
  near(end.dx, 0.2, 1e-12);
  near(end.dy, 0, 1e-12);
  near(end.vx, 0.5, 1e-9);
  near(end.vy, -0.25, 1e-9);
  assert.equal(end.durationMs, 300);
});

test('move without elapsed time keeps the previous velocity instead of dividing by zero', () => {
  const dispatcher = new GestureDispatcher();
  const events: SingleGestureEvent[] = [];
  dispatcher.onSingle((event) => events.push({ ...event }));
  dispatcher.handle(sample(4, 'down', 0.1, 0.1, 100));
  dispatcher.handle(sample(4, 'move', 0.2, 0.1, 200));
  dispatcher.handle(sample(4, 'move', 0.4, 0.1, 200));
  const last = events[2];
  assert.ok(last);
  near(last.vx, 1, 1e-9);
  assert.equal(last.vy, 0);
  assert.equal(last.x, 0.4);
  near(last.dx, 0.3, 1e-12);
  assert.equal(last.durationMs, 100);
});

test('second finger closes the single stream, drives pinch metrics and hands back to the survivor', () => {
  const dispatcher = new GestureDispatcher();
  const singles: SingleGestureEvent[] = [];
  const pinches: PinchGestureEvent[] = [];
  dispatcher.onSingle((event) => singles.push({ ...event }));
  dispatcher.onPinch((event) => pinches.push({ ...event }));

  dispatcher.handle(sample(10, 'down', 0.3, 0.5, 2000));
  dispatcher.handle(sample(11, 'down', 0.7, 0.5, 2050));
  assert.equal(dispatcher.isPinching, true);
  assert.equal(dispatcher.activePointerCount, 2);
  assert.equal(singles.length, 2);
  assert.deepEqual(singles.map((event) => event.phase), ['start', 'end']);
  assert.equal(singles[1]?.activePointers, 2);
  assert.equal(pinches.length, 1);
  const start = pinches[0];
  assert.ok(start);
  assert.equal(start.kind, 'pinch');
  assert.equal(start.phase, 'start');
  assert.equal(start.pointerId, 10);
  assert.equal(start.secondaryPointerId, 11);
  assert.equal(start.activePointers, 2);
  assert.equal(start.centerX, 0.5);
  assert.equal(start.centerY, 0.5);
  near(start.distance, 0.4, 1e-12);
  near(start.prevDistance, 0.4, 1e-12);
  assert.equal(start.scale, 1);
  assert.equal(start.spread, 0);
  assert.equal(start.rotation, 0);
  assert.equal(start.velocity, 0);
  assert.equal(start.dx, 0);
  assert.equal(start.dy, 0);
  assert.equal(start.durationMs, 0);

  dispatcher.handle(sample(11, 'move', 0.8, 0.5, 2100));
  const spread = pinches[1];
  assert.ok(spread);
  assert.equal(spread.phase, 'move');
  near(spread.distance, 0.5, 1e-12);
  near(spread.prevDistance, 0.4, 1e-12);
  near(spread.scale, 1.25, 1e-12);
  near(spread.spread, 0.1, 1e-12);
  near(spread.centerX, 0.55, 1e-12);
  near(spread.centerY, 0.5, 1e-12);
  near(spread.dx, 0.05, 1e-12);
  near(spread.dy, 0, 1e-12);
  near(spread.velocity, 2.0, 1e-9);
  near(spread.rotation, 0, 1e-12);
  assert.equal(spread.durationMs, 50);

  dispatcher.handle(sample(10, 'move', 0.2, 0.55, 2200));
  const rotated = pinches[2];
  assert.ok(rotated);
  const distance = Math.hypot(0.6, -0.05);
  near(rotated.distance, distance, 1e-12);
  near(rotated.prevDistance, 0.5, 1e-12);
  near(rotated.scale, distance / 0.5, 1e-12);
  near(rotated.spread, distance - 0.5, 1e-12);
  near(rotated.centerX, 0.5, 1e-12);
  near(rotated.centerY, 0.525, 1e-12);
  near(rotated.dx, -0.05, 1e-12);
  near(rotated.dy, 0.025, 1e-12);
  near(rotated.rotation, Math.atan2(-0.05, 0.6), 1e-12);
  near(rotated.velocity, (distance - 0.5) / 0.1, 1e-9);
  assert.equal(rotated.durationMs, 150);

  dispatcher.handle(sample(11, 'up', 0.8, 0.5, 2250));
  assert.equal(dispatcher.isPinching, false);
  assert.equal(dispatcher.activePointerCount, 1);
  assert.equal(pinches.length, 4);
  const pinchEnd = pinches[3];
  assert.ok(pinchEnd);
  assert.equal(pinchEnd.phase, 'end');
  assert.equal(pinchEnd.activePointers, 1);
  assert.equal(pinchEnd.velocity, 0, 'lift without moving the remaining finger changes no pinch distance');
  assert.equal(singles.length, 3);
  const restart = singles[2];
  assert.ok(restart);
  assert.equal(restart.phase, 'start');
  assert.equal(restart.pointerId, 10);
  assert.equal(restart.x, 0.2);
  assert.equal(restart.y, 0.55);
  assert.equal(restart.startX, 0.2);
  assert.equal(restart.startY, 0.55);
  assert.equal(restart.activePointers, 1);
  assert.equal(restart.dx, 0);
  assert.equal(restart.durationMs, 0);

  dispatcher.handle(sample(10, 'move', 0.25, 0.5, 2350));
  const drag = singles[3];
  assert.ok(drag);
  assert.equal(drag.phase, 'move');
  near(drag.dx, 0.05, 1e-12);
  near(drag.dy, -0.05, 1e-12);
  near(drag.vx, 0.5, 1e-9);
  near(drag.vy, -0.5, 1e-9);
  assert.equal(drag.durationMs, 100);
  dispatcher.handle(sample(10, 'up', 0.25, 0.5, 2400));
  assert.equal(singles[4]?.phase, 'end');
  assert.equal(singles[4]?.activePointers, 0);
  assert.equal(dispatcher.activePointerCount, 0);
});

test('survivor can be the primary finger and keeps tracking after a pinch', () => {
  const dispatcher = new GestureDispatcher();
  const singles: SingleGestureEvent[] = [];
  const pinches: PinchGestureEvent[] = [];
  dispatcher.onSingle((event) => singles.push({ ...event }));
  dispatcher.onPinch((event) => pinches.push({ ...event }));
  dispatcher.handle(sample(1, 'down', 0.2, 0.2, 0));
  dispatcher.handle(sample(2, 'down', 0.8, 0.2, 10));
  dispatcher.handle(sample(1, 'up', 0.2, 0.2, 20));
  assert.equal(dispatcher.isPinching, false);
  assert.equal(dispatcher.activePointerCount, 1);
  const restart = singles.at(-1);
  assert.ok(restart);
  assert.equal(restart.pointerId, 2);
  assert.equal(restart.x, 0.8);
  dispatcher.handle(sample(2, 'move', 0.6, 0.3, 40));
  const drag = singles.at(-1);
  assert.ok(drag);
  assert.equal(drag.pointerId, 2);
  near(drag.vx, -10, 1e-9);
  near(drag.vy, 5, 1e-9);
  assert.equal(pinches[0]?.pointerId, 1);
  assert.equal(pinches[1]?.phase, 'end');
});

test('third finger is ignored, unknown pointer events are dropped and cancel clears the whole gesture', () => {
  const dispatcher = new GestureDispatcher();
  const singles: SingleGestureEvent[] = [];
  const pinches: PinchGestureEvent[] = [];
  dispatcher.onSingle((event) => singles.push({ ...event }));
  dispatcher.onPinch((event) => pinches.push({ ...event }));
  dispatcher.handle(sample(1, 'move', 0.5, 0.5, 10));
  dispatcher.handle(sample(1, 'up', 0.5, 0.5, 20));
  assert.equal(singles.length, 0);
  assert.equal(pinches.length, 0);

  dispatcher.handle(sample(1, 'down', 0.2, 0.5, 100));
  dispatcher.handle(sample(2, 'down', 0.8, 0.5, 110));
  const beforeThird = singles.length + pinches.length;
  dispatcher.handle(sample(3, 'down', 0.5, 0.5, 120));
  dispatcher.handle(sample(3, 'move', 0.4, 0.4, 130));
  dispatcher.handle(sample(99, 'up', 0.4, 0.4, 140));
  assert.equal(singles.length + pinches.length, beforeThird);
  assert.equal(dispatcher.activePointerCount, 2);
  dispatcher.handle(sample(2, 'up', 0.8, 0.5, 150));
  assert.equal(dispatcher.activePointerCount, 1);
  assert.equal(singles.at(-1)?.pointerId, 1);

  dispatcher.handle(sample(1, 'cancel', 0.2, 0.5, 160));
  assert.equal(dispatcher.activePointerCount, 0);
  assert.equal(dispatcher.isPinching, false);
  const cancelled = singles.at(-1);
  assert.ok(cancelled);
  assert.equal(cancelled.phase, 'cancel');
  assert.equal(cancelled.activePointers, 0);
  assert.equal(cancelled.vx, 0);
});

test('cancelling a pinch emits pinch cancel then single cancel and releases every pointer', () => {
  const dispatcher = new GestureDispatcher();
  const singles: SingleGestureEvent[] = [];
  const pinches: PinchGestureEvent[] = [];
  const order: string[] = [];
  dispatcher.onSingle((event) => {
    singles.push({ ...event });
    order.push(`single:${event.phase}`);
  });
  dispatcher.onPinch((event) => {
    pinches.push({ ...event });
    order.push(`pinch:${event.phase}`);
  });
  dispatcher.handle(sample(1, 'down', 0.25, 0.5, 0));
  dispatcher.handle(sample(2, 'down', 0.75, 0.5, 10));
  dispatcher.handle(sample(2, 'cancel', 0.75, 0.5, 20));
  assert.deepEqual(order, ['single:start', 'single:end', 'pinch:start', 'pinch:cancel', 'single:cancel']);
  assert.equal(pinches.at(-1)?.velocity, 0);
  assert.equal(singles.at(-1)?.activePointers, 0);
  assert.equal(singles.at(-1)?.pointerId, 1);
  assert.equal(dispatcher.activePointerCount, 0);
  assert.equal(dispatcher.isPinching, false);
  dispatcher.cancel(30);
  assert.equal(order.length, 5);
});

test('reset is silent and the dispatcher reuses both event objects across frames', () => {
  const dispatcher = new GestureDispatcher();
  const received: Array<SingleGestureEvent | PinchGestureEvent> = [];
  const unsubscribe = dispatcher.onSingle((event) => received.push(event));
  dispatcher.handle(sample(1, 'down', 0.3, 0.4, 0));
  dispatcher.handle(sample(1, 'move', 0.35, 0.45, 16));
  assert.equal(received.length, 2);
  assert.equal(received[0], received[1]);
  const first = received[0];
  assert.ok(first);
  assert.equal(first.kind, 'single');
  assert.equal(first.kind === 'single' ? first.x : Number.NaN, 0.35, 'the retained reference is the reusable live event');
  const beforeReset = received.length;
  dispatcher.reset();
  assert.equal(received.length, beforeReset);
  assert.equal(dispatcher.activePointerCount, 0);
  assert.equal(dispatcher.isPinching, false);
  unsubscribe();
  dispatcher.handle(sample(1, 'down', 0.1, 0.1, 32));
  assert.equal(received.length, beforeReset);
  dispatcher.reset();

  const pinchEvents: PinchGestureEvent[] = [];
  dispatcher.onPinch((event) => pinchEvents.push(event));
  dispatcher.handle(sample(2, 'down', 0.2, 0.2, 40));
  dispatcher.handle(sample(3, 'down', 0.8, 0.2, 48));
  dispatcher.handle(sample(3, 'move', 0.9, 0.2, 64));
  assert.equal(pinchEvents.length, 2);
  assert.equal(pinchEvents[0], pinchEvents[1]);
});

test('degenerate coincident pinch never produces NaN or divides by zero', () => {
  const dispatcher = new GestureDispatcher();
  const pinchEvents: PinchGestureEvent[] = [];
  dispatcher.onPinch((event) => pinchEvents.push({ ...event }));
  dispatcher.handle(sample(1, 'down', 0.5, 0.5, 0));
  dispatcher.handle(sample(2, 'down', 0.5, 0.5, 0));
  dispatcher.handle(sample(1, 'move', 0.6, 0.5, 16));
  dispatcher.handle(sample(2, 'move', 0.7, 0.5, 16));
  assert.equal(pinchEvents.length, 3);
  for (const event of pinchEvents) {
    for (const value of [event.scale, event.velocity, event.spread, event.rotation, event.centerX, event.centerY]) {
      assert.ok(Number.isFinite(value), `expected finite pinch value, got ${value}`);
    }
  }
  assert.ok((pinchEvents[2]?.velocity ?? Number.NaN) >= 0);
});
