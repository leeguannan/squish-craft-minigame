import { sdRoundedBox } from '../geom/sdf';
import type { DeterministicRng } from '../rng';

interface Point {
  x: number;
  y: number;
}

/** Optional elliptical silhouette used by a whole egg instead of a filled pouch. */
export interface CrustEllipse {
  readonly halfW: number;
  readonly halfH: number;
  /** Superellipse exponent; defaults to 2 (pure ellipse). */
  readonly exponent?: number;
}

/** Compact renderer-facing topology. All arrays are owned by the physics instance. */
export interface CrustTopology {
  readonly count: number;
  readonly homeX: Float32Array;
  readonly homeY: Float32Array;
  readonly vertexCount: number;
  readonly vertexShard: Uint16Array;
  /** Original vertex coordinates, used while the shard is still adhered. */
  readonly vertexHomeX: Float32Array;
  readonly vertexHomeY: Float32Array;
  /** Vertex coordinates relative to the shard centroid, rotated after detachment. */
  readonly vertexLocalX: Float32Array;
  readonly vertexLocalY: Float32Array;
  /** Triangle list referencing the combined per-shard vertex buffers. */
  readonly triangles: Uint16Array;
  readonly area: Float32Array;
  readonly maxRadius: Float32Array;
}

/** Convex, counter-clockwise rounded-box boundary inscribed in the analytic SDF. */
export function createRoundedBoxPolygon(halfW: number, halfH: number, radius: number, segmentsPerCorner = 6): Point[] {
  const r = Math.max(0, Math.min(radius, halfW, halfH));
  const n = Math.max(1, segmentsPerCorner);
  const points: Point[] = [];
  const corners = [
    { x: -halfW + r, y: -halfH + r, a0: Math.PI },
    { x: halfW - r, y: -halfH + r, a0: Math.PI * 1.5 },
    { x: halfW - r, y: halfH - r, a0: 0 },
    { x: -halfW + r, y: halfH - r, a0: Math.PI * 0.5 },
  ];
  for (let c = 0; c < corners.length; c++) {
    const corner = corners[c];
    if (corner === undefined) continue;
    for (let j = 0; j < n; j++) {
      const a = corner.a0 + (j / n) * (Math.PI * 0.5);
      points.push({ x: corner.x + Math.cos(a) * r, y: corner.y + Math.sin(a) * r });
    }
  }
  return points;
}

function clipHalfPlane(polygon: Point[], sx: number, sy: number, qx: number, qy: number): Point[] {
  const nx = qx - sx;
  const ny = qy - sy;
  const mx = (sx + qx) * 0.5;
  const my = (sy + qy) * 0.5;
  if (polygon.length < 3 || nx * nx + ny * ny < 1e-16) return polygon;
  const out: Point[] = [];
  let prev = polygon[polygon.length - 1];
  if (prev === undefined) return out;
  let prevD = nx * (prev.x - mx) + ny * (prev.y - my);
  for (let i = 0; i < polygon.length; i++) {
    const cur = polygon[i];
    if (cur === undefined) continue;
    const curD = nx * (cur.x - mx) + ny * (cur.y - my);
    const prevInside = prevD <= 1e-12;
    const curInside = curD <= 1e-12;
    if (curInside !== prevInside) {
      const denom = prevD - curD;
      const t = Math.abs(denom) > 1e-16 ? prevD / denom : 0.5;
      out.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t });
    }
    if (curInside) out.push({ x: cur.x, y: cur.y });
    prev = cur;
    prevD = curD;
  }
  return out;
}

function polygonAreaCentroid(polygon: Point[]): { area: number; x: number; y: number } {
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (a === undefined || b === undefined) continue;
    const cross = a.x * b.y - b.x * a.y;
    twiceArea += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  if (Math.abs(twiceArea) < 1e-14) return { area: 0, x: 0, y: 0 };
  return { area: twiceArea * 0.5, x: cx / (3 * twiceArea), y: cy / (3 * twiceArea) };
}

function buildCells(seeds: Point[], boundary: Point[]): Point[][] {
  const cells: Point[][] = [];
  for (let i = 0; i < seeds.length; i++) {
    const seed = seeds[i];
    if (seed === undefined) {
      cells.push([]);
      continue;
    }
    let poly = boundary.map((p) => ({ x: p.x, y: p.y }));
    for (let j = 0; j < seeds.length && poly.length >= 3; j++) {
      if (j === i) continue;
      const other = seeds[j];
      if (other === undefined) continue;
      poly = clipHalfPlane(poly, seed.x, seed.y, other.x, other.y);
    }
    cells.push(poly);
  }
  return cells;
}

/**
 * Deterministic centroidal Voronoi tessellation clipped to the rounded bag.
 * This runs once on construction; the hot simulation only reads flat arrays.
 */
export function buildCrustTopology(
  width: number,
  height: number,
  cornerRadius: number,
  shardCount: number,
  rng: DeterministicRng,
  ellipse?: CrustEllipse,
): CrustTopology {
  const count = Math.max(0, Math.floor(shardCount));
  if (count === 0) {
    const emptyF = new Float32Array(0);
    return {
      count: 0,
      homeX: emptyF,
      homeY: emptyF,
      vertexCount: 0,
      vertexShard: new Uint16Array(0),
      vertexHomeX: emptyF,
      vertexHomeY: emptyF,
      vertexLocalX: emptyF,
      vertexLocalY: emptyF,
      triangles: new Uint16Array(0),
      area: emptyF,
      maxRadius: emptyF,
    };
  }
  const halfW = ellipse ? ellipse.halfW : width * 0.5;
  const halfH = ellipse ? ellipse.halfH : height * 0.5;
  const exponent = ellipse?.exponent ?? 2;
  let boundary: Point[];
  if (ellipse) {
    boundary = [];
    const segments = 72;
    const power = 2 / exponent;
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      boundary.push({
        x: Math.sign(ca) * Math.pow(Math.abs(ca), power) * halfW,
        y: Math.sign(sa) * Math.pow(Math.abs(sa), power) * halfH,
      });
    }
  } else {
    boundary = createRoundedBoxPolygon(halfW, halfH, cornerRadius, 6);
  }
  const inside = (x: number, y: number, margin: number): boolean => {
    if (ellipse) {
      const q = Math.pow(
        Math.pow(Math.abs(x / halfW), exponent) + Math.pow(Math.abs(y / halfH), exponent),
        1 / exponent,
      );
      return q < 1 - margin;
    }
    return sdRoundedBox(x, y, halfW, halfH, cornerRadius) < -margin;
  };
  const margin = Math.min(halfW, halfH) * 0.035;
  const seeds: Point[] = [];
  while (seeds.length < count) {
    const x = rng.range(-halfW, halfW);
    const y = rng.range(-halfH, halfH);
    if (ellipse ? inside(x, y, 0.018) : inside(x, y, margin)) seeds.push({ x, y });
  }
  let cells: Point[][] = [];
  for (let relax = 0; relax < 3; relax++) {
    cells = buildCells(seeds, boundary);
    for (let i = 0; i < count; i++) {
      const cell = cells[i];
      if (cell === undefined || cell.length < 3) continue;
      const ac = polygonAreaCentroid(cell);
      if (ac.area < 1e-10) continue;
      const seed = seeds[i];
      if (seed === undefined) continue;
      let cx = ac.x;
      let cy = ac.y;
      // A centroid can be epsilon outside on a wrapped corner; keep it in the safe core.
      if (!(ellipse ? inside(cx, cy, 0.012) : inside(cx, cy, margin * 0.45))) {
        const norm = Math.hypot(seeds[i]?.x ?? 0, seeds[i]?.y ?? 0);
        if (norm > 1e-8) {
          const scale = Math.max(0.01, (norm - margin) / norm);
          cx *= scale;
          cy *= scale;
        }
      }
      seed.x = cx;
      seed.y = cy;
    }
  }
  cells = buildCells(seeds, boundary);

  const homeX = new Float32Array(count);
  const homeY = new Float32Array(count);
  const area = new Float32Array(count);
  const maxRadius = new Float32Array(count);
  const locals: number[][] = [];
  let vertexTotal = 0;
  for (let i = 0; i < count; i++) {
    const seed = seeds[i];
    const cell = cells[i];
    if (seed === undefined || cell === undefined) throw new Error('Crust tessellation produced a missing cell.');
    let poly = cell;
    if (polygonAreaCentroid(poly).area < 0) poly = poly.slice().reverse();
    homeX[i] = seed.x;
    homeY[i] = seed.y;
    const ac = polygonAreaCentroid(poly);
    area[i] = ac.area;
    const flat: number[] = [];
    let radius = 0;
    for (let v = 0; v < poly.length; v++) {
      const p = poly[v];
      if (p === undefined) continue;
      const lx = p.x - seed.x;
      const ly = p.y - seed.y;
      const dist = Math.hypot(lx, ly);
      if (dist > radius) radius = dist;
      flat.push(lx, ly);
    }
    locals.push(flat);
    maxRadius[i] = radius;
    vertexTotal += flat.length / 2;
  }

  const vertexShard = new Uint16Array(vertexTotal);
  const vertexHomeX = new Float32Array(vertexTotal);
  const vertexHomeY = new Float32Array(vertexTotal);
  const vertexLocalX = new Float32Array(vertexTotal);
  const vertexLocalY = new Float32Array(vertexTotal);
  const triangles = new Uint16Array(Math.max(0, vertexTotal - count * 2) * 3);
  let v = 0;
  let t = 0;
  for (let i = 0; i < count; i++) {
    const flat = locals[i];
    if (flat === undefined) continue;
    const n = flat.length / 2;
    const start = v;
    for (let j = 0; j < n; j++) {
      const lx = flat[j * 2] ?? 0;
      const ly = flat[j * 2 + 1] ?? 0;
      vertexShard[v] = i;
      vertexLocalX[v] = lx;
      vertexLocalY[v] = ly;
      vertexHomeX[v] = homeX[i]! + lx;
      vertexHomeY[v] = homeY[i]! + ly;
      v++;
    }
    for (let j = 1; j < n - 1; j++) {
      triangles[t++] = start;
      triangles[t++] = start + j;
      triangles[t++] = start + j + 1;
    }
  }
  return {
    count,
    homeX,
    homeY,
    vertexCount: vertexTotal,
    vertexShard,
    vertexHomeX,
    vertexHomeY,
    vertexLocalX,
    vertexLocalY,
    triangles: triangles.subarray(0, t),
    area,
    maxRadius,
  };
}
