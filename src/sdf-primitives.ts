import * as THREE from 'three';

export const SDF_SHAPES = ['sphere', 'cube', 'cone', 'cylinder', 'torus', 'polygon'] as const;
export type SDFShape = typeof SDF_SHAPES[number];
export type ContourPoint = { position: [number, number]; in: [number, number]; out: [number, number] };
export type SDFPrimitiveParameters = {
  radius?: number; width?: number; height?: number; depth?: number;
  bottomRadius?: number; topRadius?: number; majorRadius?: number; tubeRadius?: number;
  bevel?: number; sweep?: number; contour?: ContourPoint[];
};
export type PrimitiveField = { key: Exclude<keyof SDFPrimitiveParameters, 'contour'>; label: string; min: number; max: number; step: number };
const size = (key: PrimitiveField['key'], label: string, min = .001): PrimitiveField => ({ key, label, min, max: 1000, step: .1 });
const bevel = size('bevel', 'Bevel', 0);
const sweep: PrimitiveField = { key: 'sweep', label: 'Sweep °', min: 1, max: 360, step: 1 };
export const PRIMITIVE_FIELDS: Record<SDFShape, readonly PrimitiveField[]> = {
  sphere: [size('radius', 'Radius')],
  cube: [size('width', 'Width X'), size('height', 'Height Y'), size('depth', 'Depth Z'), bevel],
  cone: [size('bottomRadius', 'Bottom radius', 0), size('topRadius', 'Top radius', 0), size('height', 'Height'), bevel, sweep],
  cylinder: [size('bottomRadius', 'Bottom radius', 0), size('topRadius', 'Top radius', 0), size('height', 'Height'), bevel, sweep],
  torus: [size('majorRadius', 'Ring radius'), size('tubeRadius', 'Tube radius'), sweep],
  polygon: [size('height', 'Extrusion height'), bevel],
};
export const DEFAULT_CONTOUR: ContourPoint[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(position => ({ position: position as [number, number], in: [0, 0], out: [0, 0] }));
const numeric = Array.from(new Set(Object.values(PRIMITIVE_FIELDS).flat().map(field => field.key)));
const pair = (value: unknown): value is [number, number] => Array.isArray(value) && value.length === 2 && value.every(v => Number.isFinite(v) && Math.abs(v) <= 1000);

/** Esper is millimetres (docs/millimetres.md): the sizes a new shape is made
 * with, at Scale 1, so that every size box reads true: a ball 50 mm across, a
 * 30 mm box, a cone or cylinder 40 mm across and 50 mm tall, a ring of 18 and
 * 6 mm, an extrusion 25 mm high. (A size a file leaves out still reads as the
 * small default primitiveParameters gives.) */
export const NEW_PRIMITIVE_SIZES: Readonly<Record<SDFShape, Readonly<SDFPrimitiveParameters>>> = {
  sphere: { radius: 25 },
  cube: { width: 30, height: 30, depth: 30 },
  cone: { bottomRadius: 20, topRadius: 0, height: 50 },
  cylinder: { bottomRadius: 20, topRadius: 20, height: 50 },
  torus: { majorRadius: 18, tubeRadius: 6 },
  polygon: { height: 25 },
};
/** A shape's sizes `factor` times as large (its sweep, an angle, as it is). */
export function scaledPrimitiveSizes(value: SDFPrimitiveParameters, factor: number): SDFPrimitiveParameters {
  const result: SDFPrimitiveParameters = { ...value };
  for (const key of ['radius', 'width', 'height', 'depth', 'bottomRadius', 'topRadius', 'majorRadius', 'tubeRadius', 'bevel'] as const) {
    if (result[key] !== undefined) result[key] = result[key]! * factor;
  }
  if (result.contour) result.contour = result.contour.map(point => ({ position: [point.position[0] * factor, point.position[1] * factor],
    in: [point.in[0] * factor, point.in[1] * factor], out: [point.out[0] * factor, point.out[1] * factor] }));
  return result;
}

// Preserve omitted fields so old projects keep their original primitive defaults.
export function normalizePrimitiveParameters(value: SDFPrimitiveParameters = {}): SDFPrimitiveParameters {
  const result: SDFPrimitiveParameters = {};
  for (const key of numeric) if (Number.isFinite(value[key])) {
    result[key] = THREE.MathUtils.clamp(value[key]!, key === 'sweep' ? 1 : ['topRadius', 'bottomRadius', 'bevel'].includes(key) ? 0 : .001, key === 'sweep' ? 360 : 1000);
  }
  if (Array.isArray(value.contour) && value.contour.length >= 3 && value.contour.length <= 64 &&
    value.contour.every(point => point && pair(point.position) && pair(point.in) && pair(point.out))) {
    result.contour = value.contour.map(point => ({ position: [...point.position], in: [...point.in], out: [...point.out] }));
  }
  return result;
}
export type PrimitiveParameters = Required<SDFPrimitiveParameters>;
/** A primitive as it is evaluated (absorbedPrimitive): its parameters, and
 * for a ball scaled unevenly its three semi-axes, which nothing stores. */
export type PlacedParameters = SDFPrimitiveParameters & { axes?: [number, number, number] };
export function primitiveShape(kind: string): SDFShape | undefined { return SDF_SHAPES.find(shape => kind === shape || kind === `sdf-${shape}`); }
export function primitiveParameters(kind: string, value: SDFPrimitiveParameters = {}): PrimitiveParameters {
  const normalized = normalizePrimitiveParameters(value), shape = primitiveShape(kind);
  const result: PrimitiveParameters = { radius: 1, width: 2 / Math.sqrt(3), height: shape === 'cube' ? 2 / Math.sqrt(3) : shape === 'polygon' ? 1 : 2,
    depth: 2 / Math.sqrt(3), bottomRadius: .75, topRadius: shape === 'cone' ? 0 : .75,
    majorRadius: .7, tubeRadius: .25, bevel: 0, sweep: 360, contour: DEFAULT_CONTOUR, ...normalized };
  if (!result.bottomRadius && !result.topRadius) result.bottomRadius = .001;
  result.tubeRadius = Math.min(result.tubeRadius, result.majorRadius * .99);
  const radius = shape === 'cube' ? Math.min(result.width, result.depth) / 2
    : shape === 'polygon' ? Infinity : Math.max(result.bottomRadius, result.topRadius);
  result.bevel = Math.min(result.bevel, result.height * .49, radius * .49);
  return result;
}

export function sampledContour(points: ContourPoint[]): [number, number][] {
  const result: [number, number][] = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const curved = a.out.some(v => v !== 0) || b.in.some(v => v !== 0);
    const samples = curved ? 8 : 1;
    for (let j = 0; j < samples; j++) {
      const t = j / samples, u = 1 - t;
      result.push([0, 1].map(axis => u ** 3 * a.position[axis] + 3 * u * u * t * (a.position[axis] + a.out[axis]) +
        3 * u * t * t * (b.position[axis] + b.in[axis]) + t ** 3 * b.position[axis]) as [number, number]);
    }
  }
  return result;
}

export function validateContour(points: ContourPoint[]): void {
  if (!Array.isArray(points) || points.length < 3 || points.length > 64 ||
    points.some(p => !p || !pair(p.position) || !pair(p.in) || !pair(p.out))) throw new Error('Use 3–64 finite contour points within ±1000 local units.');
  const polygon = sampledContour(points), span = new THREE.Box2().setFromPoints(polygon.map(p => new THREE.Vector2(...p))).getSize(new THREE.Vector2());
  const tolerance = Math.max(span.x, span.y) * 1e-9;
  let area = 0;
  const cross = (a: number[], b: number[], c: number[]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= tolerance) throw new Error('Contour points are too close together. Move or remove overlapping points.');
    area += a[0] * b[1] - b[0] * a[1];
    for (let j = i + 2; j < polygon.length; j++) {
      if (i === 0 && j === polygon.length - 1) continue;
      const c = polygon[j], d = polygon[(j + 1) % polygon.length];
      const abC = cross(a, b, c), abD = cross(a, b, d), cdA = cross(c, d, a), cdB = cross(c, d, b);
      if ((abC > tolerance && abD < -tolerance || abC < -tolerance && abD > tolerance) &&
        (cdA > tolerance && cdB < -tolerance || cdA < -tolerance && cdB > tolerance)) throw new Error('The contour crosses itself. Move the crossing points apart.');
      // Nonadjacent touching edges and collinear overlaps are ambiguous too.
      const on = (p: number[], q: number[], r: number[], value: number) => Math.abs(value) <= tolerance &&
        r[0] >= Math.min(p[0], q[0]) - tolerance && r[0] <= Math.max(p[0], q[0]) + tolerance &&
        r[1] >= Math.min(p[1], q[1]) - tolerance && r[1] <= Math.max(p[1], q[1]) + tolerance;
      if (on(a, b, c, abC) || on(a, b, d, abD) || on(c, d, a, cdA) || on(c, d, b, cdB)) throw new Error('Contour edges touch or overlap. Separate them before extruding.');
    }
  }
  if (Math.abs(area) <= tolerance * Math.max(span.x, span.y)) throw new Error('The contour needs an enclosed area before it can be extruded.');
}

export function primitiveBounds(kind: string, value: PlacedParameters = {}): THREE.Box3 {
  const p = primitiveParameters(kind, value), shape = primitiveShape(kind);
  if (!shape) throw new Error(`Unsupported SDF primitive: ${kind}.`);
  if (shape === 'sphere' && value.axes) return new THREE.Box3(new THREE.Vector3(...value.axes).negate(), new THREE.Vector3(...value.axes));
  if (shape === 'polygon') {
    const points = sampledContour(p.contour), box = new THREE.Box3();
    for (const [x, z] of points) box.expandByPoint(new THREE.Vector3(x, 0, z));
    box.min.y = -p.height / 2; box.max.y = p.height / 2;
    return box;
  }
  const r = Math.max(p.bottomRadius, p.topRadius);
  const extent = shape === 'sphere' ? new THREE.Vector3().setScalar(p.radius)
    : shape === 'cube' ? new THREE.Vector3(p.width, p.height, p.depth).multiplyScalar(.5)
    : shape === 'torus' ? new THREE.Vector3(p.majorRadius + p.tubeRadius, p.tubeRadius, p.majorRadius + p.tubeRadius)
    : new THREE.Vector3(r, p.height / 2, r);
  return new THREE.Box3(extent.clone().negate(), extent);
}

/** A plain shape's surface in triangles, nine numbers each in its own units, to ask where its clay lies: none has a side longer
 * than `longest`, and every corner lies on it, however thin its walls are. (A mesh made on a grid of cells, as the mesher's are,
 * misses a wall or a plate thinner than they are, and the end of a cone's point.) They are not joined up, and a box's or a
 * prism's Bevel is left out: the sharp shape is told, which holds up to 0.41 of the Bevel more at an edge, 0.73 at a box's
 * corner and nearly all of it at a prism's sharpest point, so a Slice that passes as near as that is not told to miss
 * (sdf-slice.ts). */
export function plainSurface(kind: string, value: SDFPrimitiveParameters, longest: number): number[] {
  type Spot = [number, number, number];
  const p = primitiveParameters(kind, value), shape = primitiveShape(kind), turn = p.sweep * Math.PI / 180, triangles: number[] = [], { cos, sin } = Math;
  const add = (...corners: Spot[]) => {
    // (Halved across its longest side until that is short enough; where lines meet in one place, as at a ball's top, it is none.)
    for (const waiting = [corners]; waiting.length;) {
      const spots = waiting.pop()!, sides = spots.map((spot, i) => Math.hypot(...spot.map((place, axis) => spots[(i + 1) % 3][axis] - place))), i = sides.indexOf(Math.max(...sides));
      if (!(Math.min(...sides) > longest * 1e-9)) continue;
      if (!(sides[i] > longest)) { triangles.push(...spots.flat()); continue; }
      const [a, b, c] = [0, 1, 2].map(k => spots[(i + k) % 3]), middle = a.map((place, axis) => (place + b[axis]) / 2) as Spot; waiting.push([a, middle, c], [middle, b, c]);
    }
  };
  /** What lies between each line of places and the next. */
  const sheet = (lines: Spot[][]) => lines.slice(1).forEach((line, i) => line.slice(1).forEach((c, k) => { add(lines[i][k], lines[i][k + 1], c); add(lines[i][k], c, line[k]); }));
  /** Angles about the middle one, `whole` from the first to the last: so many that a round side is off by a thousandth of its radius at most. */
  const round = (whole: number, count = 64) => Array.from({ length: count + 1 }, (_, i) => (i / count - .5) * whole);
  const ball = (radius: number, x = 0, z = 0, facing = 0, whole = 2 * Math.PI) => sheet(round(Math.PI, 32).map(up => round(whole).map((about): Spot => [x + radius * cos(up) * cos(facing + about), radius * sin(up), z + radius * cos(up) * sin(facing + about)])));
  if (shape === 'sphere') ball(p.radius);
  else if (shape === 'torus') {
    sheet(round(turn).map(along => round(2 * Math.PI, 32).map((about): Spot => { const out = p.majorRadius + p.tubeRadius * cos(about); return [out * cos(along), p.tubeRadius * sin(about), out * sin(along)]; })));
    // (A Sweep's two ends are half balls.)
    if (p.sweep < 360) for (const end of [-1, 1]) { const at = end * turn / 2; ball(p.tubeRadius, p.majorRadius * cos(at), p.majorRadius * sin(at), at + end * Math.PI / 2, Math.PI); }
  } else if (shape === 'cube' || shape === 'polygon') {
    const outline = shape === 'polygon' ? sampledContour(p.contour) : [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([x, z]) => [x * p.width / 2, z * p.depth / 2]);
    const ends = [-.5, .5].map(end => outline.map(([x, z]): Spot => [x, end * p.height, z]));
    sheet(ends.map(end => [...end, end[0]]));
    for (const end of ends) for (const corners of THREE.ShapeUtils.triangulateShape(outline.map(([x, z]) => new THREE.Vector2(x, z)), [])) add(...corners.map(i => end[i]));
  } else if (shape) {
    // Its outline, from the axis below to the axis above, turned about it. (A Bevel makes the end of a cone's point a ball, and
    // the cone a little wider with it.)
    const { bevel } = p, half = p.height / 2 - bevel, low = Math.max(0, p.bottomRadius - bevel), high = Math.max(0, p.topRadius - bevel), lean = Math.atan2(low - high, 2 * half);
    const corner = (radius: number, y: number, from: number, to: number) => Array.from({ length: bevel ? 9 : 1 }, (_, i) => { const at = from + (to - from) * i / 8; return [radius + bevel * cos(at), y + bevel * sin(at)]; });
    const outline = [[0, -p.height / 2], ...corner(low, -half, -Math.PI / 2, lean), ...corner(high, half, lean, Math.PI / 2), [0, p.height / 2]];
    const sides = round(turn).map(about => outline.map(([out, y]): Spot => [out * cos(about), y, out * sin(about)])); sheet(sides);
    // (A Sweep's two flat sides, which meet in the axis.)
    if (p.sweep < 360) for (const side of [sides[0], sides.at(-1)!]) for (let i = 2; i < side.length; i++) add(side[0], side[i - 1], side[i]);
  }
  return triangles;
}

function coneDistance(x: number, y: number, z: number, bottom: number, top: number, half: number): number {
  const r = Math.hypot(x, z), a = r - Math.min(r, y < 0 ? bottom : top), b = Math.abs(y) - half;
  const kx = top - bottom, ky = 2 * half;
  const t = THREE.MathUtils.clamp(((top - r) * kx + (half - y) * ky) / (kx * kx + ky * ky), 0, 1);
  const c = r - top + kx * t, d = y - half + ky * t;
  return (c < 0 && b < 0 ? -1 : 1) * Math.sqrt(Math.min(a * a + b * b, c * c + d * d));
}
function polygonDistance(x: number, z: number, points: [number, number][]): number {
  let square = Infinity, inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[j], b = points[i], dx = b[0] - a[0], dz = b[1] - a[1], px = x - a[0], pz = z - a[1];
    const t = THREE.MathUtils.clamp((px * dx + pz * dz) / (dx * dx + dz * dz), 0, 1);
    square = Math.min(square, (px - t * dx) ** 2 + (pz - t * dz) ** 2);
    if ((a[1] > z) !== (b[1] > z) && x < a[0] + dx * pz / dz) inside = !inside;
  }
  return Math.sqrt(square) * (inside ? -1 : 1);
}

// The volume worker prepares this once, keeping curve sampling and validation
// outside its millions of point queries. Rust uses the same distances.
export function primitiveEvaluator(kind: string, value: PlacedParameters = {}): (x: number, y: number, z: number) => number {
  const p = primitiveParameters(kind, value), shape = primitiveShape(kind);
  if (!shape) throw new Error(`Unsupported SDF primitive: ${kind}.`);
  if (shape === 'sphere' && value.axes) return ellipsoidEvaluator(...value.axes);
  const contour = shape === 'polygon' ? (validateContour(p.contour), sampledContour(p.contour)) : [];
  const half = p.height / 2, bevel = p.bevel, sweep = p.sweep * Math.PI / 180;
  return (x, y, z) => {
    if (shape === 'sphere') return Math.hypot(x, y, z) - p.radius;
    if (shape === 'cube') {
      const qx = Math.abs(x) - p.width / 2 + bevel, qy = Math.abs(y) - half + bevel, qz = Math.abs(z) - p.depth / 2 + bevel;
      return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - bevel;
    }
    if (shape === 'torus') {
      const angle = Math.min(Math.abs(Math.atan2(z, x)), sweep / 2);
      return Math.hypot(x - p.majorRadius * Math.cos(angle), y, Math.abs(z) - p.majorRadius * Math.sin(angle)) - p.tubeRadius;
    }
    if (shape === 'polygon') {
      const q = polygonDistance(x, z, contour) + bevel, h = Math.abs(y) - half + bevel;
      return Math.hypot(Math.max(q, 0), Math.max(h, 0)) + Math.min(Math.max(q, h), 0) - bevel;
    }
    let distance = coneDistance(x, y, z, Math.max(0, p.bottomRadius - bevel), Math.max(0, p.topRadius - bevel), half - bevel) - bevel;
    if (p.sweep < 360) distance = Math.max(distance, -Math.sin(sweep / 2) * x + Math.cos(sweep / 2) * Math.abs(z));
    return distance;
  };
}
export function primitiveDistance(kind: string, x: number, y: number, z: number, value: PlacedParameters = {}): number {
  return primitiveEvaluator(kind, value)(x, y, z);
}

// Versioned Rust record: old sdf_build's 19-float contract remains available.
export const SDF_SHAPE_RECORD = 32;
/** A primitive's nine sizes as every evaluator takes them: radius, width,
 * height, depth, bottom and top radius, ring and tube radius, bevel. A ball
 * has no bevel: that place says whether it is an ellipsoid (1), its
 * semi-axes then in width, height and depth and the greatest of them its
 * radius (what bounds it). */
export function primitiveSizes(kind: string, value: PlacedParameters = {}): number[] {
  const p = primitiveParameters(kind, value), ball = primitiveShape(kind) === 'sphere', axes = ball ? value.axes : undefined;
  return [axes ? Math.max(...axes) : p.radius, ...(axes ?? [p.width, p.height, p.depth]), p.bottomRadius, p.topRadius, p.majorRadius, p.tubeRadius, ball ? (axes ? 1 : 0) : p.bevel];
}
// `scope`: grouped cutters' mask (rust/src/scope.rs), 0 for none.
export function primitiveRecord(kind: string, value: PlacedParameters, operation: number, blend: number, scale: number, inverse: number[], contourOffset: number, scope = 0): { row: number[]; contour: number[] } {
  const p = primitiveParameters(kind, value), shape = primitiveShape(kind);
  if (!shape) throw new Error(`Unsupported SDF primitive: ${kind}.`);
  const contour = shape === 'polygon' ? (validateContour(p.contour), sampledContour(p.contour).flat()) : [];
  return { row: [SDF_SHAPES.indexOf(shape) + 6 * operation, blend, scale, ...inverse, ...primitiveSizes(kind, value), p.sweep * Math.PI / 180, contourOffset, contour.length / 2, scope], contour };
}

// A shape scaled unevenly. Its distance in its own space times its least
// scale (sdf-distance.ts) is never above the true distance, but along its
// longer axes it falls short of it by that axis's scale over the least: a
// wall cut from it (a Shell's, or its own) was that many times too thick
// there, and a blend that much too wide. Where the scale lies along the
// shape's own axes and its family holds the scaled shape, it is evaluated
// instead in a frame that only moves and turns, with its sizes in world
// units: a true distance again.

/** The primitive `kind` under `matrix` as one in a rigid frame with the
 * scale in its sizes; null where it keeps its own space and least scale:
 * scaled alike (today's values, to the bit), sheared (a turned child of a
 * parent scaled unevenly), a shape whose family does not hold the scaled
 * one (a bevel's round becomes an ellipse; a cone or cylinder squashed
 * across; a torus), or sizes the records do not take. */
export function absorbedPrimitive(kind: string, value: SDFPrimitiveParameters | undefined, matrix: THREE.Matrix4): { matrix: THREE.Matrix4; parameters: PlacedParameters } | null {
  const shape = primitiveShape(kind), e = matrix.elements;
  if (!shape || shape === 'torus') return null;
  const columns = [0, 4, 8].map(i => new THREE.Vector3(e[i], e[i + 1], e[i + 2])), [sx, sy, sz] = columns.map(column => column.length());
  const least = Math.min(sx, sy, sz), most = Math.max(sx, sy, sz), alike = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(a, b);
  if (!(least > 0) || !Number.isFinite(most) || alike(least, most)) return null;
  if ([[0, 1], [0, 2], [1, 2]].some(([a, b]) => Math.abs(columns[a].dot(columns[b])) > 1e-6 * columns[a].length() * columns[b].length())) return null;
  const p = primitiveParameters(kind, value), sized = (...sizes: number[]) => sizes.every(size => size >= .001 && size <= 1000);
  let parameters: PlacedParameters;
  if (shape === 'sphere') {
    const axes: [number, number, number] = [p.radius * sx, p.radius * sy, p.radius * sz];
    if (!sized(...axes)) return null;
    parameters = { ...normalizePrimitiveParameters(value), axes };
  } else if (p.bevel > 0) return null;
  else if (shape === 'cube') {
    const size = { width: p.width * sx, height: p.height * sy, depth: p.depth * sz };
    if (!sized(size.width, size.height, size.depth)) return null;
    parameters = { ...normalizePrimitiveParameters(value), ...size, bevel: 0 };
  } else if (shape === 'polygon') {
    const contour = p.contour.map(point => ({ position: [point.position[0] * sx, point.position[1] * sz], in: [point.in[0] * sx, point.in[1] * sz], out: [point.out[0] * sx, point.out[1] * sz] } as ContourPoint));
    if (!sized(p.height * sy) || !contour.every(point => pair(point.position) && pair(point.in) && pair(point.out))) return null;
    parameters = { ...normalizePrimitiveParameters(value), contour, height: p.height * sy, bevel: 0 };
  } else {
    // A cone or cylinder stays one only stretched along its axis and scaled alike across it.
    if (!alike(sx, sz) || !sized(p.height * sy) || Math.max(p.bottomRadius, p.topRadius) * sx > 1000) return null;
    parameters = { ...normalizePrimitiveParameters(value), bottomRadius: p.bottomRadius * sx, topRadius: p.topRadius * sx, height: p.height * sy, bevel: 0 };
  }
  const rigid = new THREE.Matrix4().makeBasis(columns[0].divideScalar(sx), columns[1].divideScalar(sy), columns[2].divideScalar(sz)).setPosition(e[12], e[13], e[14]);
  return { matrix: rigid, parameters };
}

// The distance to an ellipsoid has no closed form. The nearest point of its
// surface to p is where p_i e_i² / (e_i² + t) lies on it, for the one t that
// puts it there; with u = t + m² (m the least semi-axis) that is the root of
// S(u) = sum (e_i p_i / (u + e_i² - m²))² = 1. Any u gives a value that is
// never above the squared distance, inside or outside (the dual of the
// nearest-point problem), and is the squared distance at the root; so the
// result is never above the true distance however few steps are taken, and
// three evaluations of S bring it within a thousandth of it for shapes up
// to a thousand times longer than wide (measured: 4 parts in 10,000 at
// worst near the surface). rust/src/ellipsoid.rs and the shader's
// ellipsoidDistance (sdf-raymarch.ts) are this, operation for operation.

// The positive root x of x² (A + k x) = P, A = D - k, nearly: the least of
// three bounds right of it, then one Halley step in k x.
function ellipsoidCubic(P: number, D: number, k0: number): number {
  const k = Math.max(k0, 1e-30), A = D - k, ik = 1 / k;
  const s2 = Math.sqrt(Math.sqrt(P * ik)), s3 = Math.sqrt(s2), s4 = Math.sqrt(s3);
  let x = Math.max(-A * ik, 0) + s2 * Math.max(s3, s4);
  if (A > 1e-12) x = Math.min(x, Math.sqrt(P / A));
  const f11 = 2 * D + k;
  if (f11 > 1e-12) x = Math.min(x, 1 + (P - D) / f11);
  x = Math.min(x, 1e15);
  const xi = k * x, e = A + xi, f = xi * xi * e - P * k * k, f1 = xi * (2 * e + xi), f2 = 2 * e + 4 * xi, f1f1 = f1 * f1;
  return (xi - 2 * f * f1 / Math.max(2 * f1f1 - f * f2, f1f1, 1e-37)) * ik;
}

/** The signed distance from a point to the ellipsoid with semi-axes a, b
 * and c about the origin: never above the true distance in size, and
 * within a thousandth of it. */
export function ellipsoidEvaluator(a: number, b: number, c: number): (x: number, y: number, z: number) => number {
  const m = Math.min(a, b, c), m2 = m * m, dx = (a - m) * (a + m), dy = (b - m) * (b + m), dz = (c - m) * (c + m);
  const dmax = Math.max(dx, dy, dz), ia = 1 / a, ib = 1 / b, ic = 1 / c, least = 1e-10 * m2;
  return (x, y, z) => {
    const px = Math.abs(x), py = Math.abs(y), pz = Math.abs(z);
    const zx = px * ia, zy = py * ib, zz = pz * ic, S0 = zx * zx + zy * zy + zz * zz;
    const vx = zx * ia, vy = zy * ib, vz = zz * ic, T0 = vx * vx + vy * vy + vz * vz;
    const k0 = Math.sqrt(S0), inside = S0 < 1, gx = a * px, gy = b * py, gz = c * pz;
    // The root lies between these: at or below m² inside, above it outside.
    let lo = Math.max(gx - dx, gy - dy, gz - dz, least), hi = m2;
    if (!inside) { lo = Math.max(lo, m2); hi = gx + gy + gz; }
    hi = Math.max(hi, lo);
    // From the surface's own multiplier, a step that stops short of the root.
    let u = Math.min(Math.max(m2 + Math.max(S0 / Math.max(T0, 1e-30), m2) * (k0 - 1), lo), hi);
    let rx = 0, ry = 0, rz = 0, S = 0, T = 0;
    for (let n = 0; ; n++) {
      rx = 1 / (u + dx); ry = 1 / (u + dy); rz = 1 / (u + dz);
      const wx = gx * rx, wy = gy * ry, wz = gz * rz, sx = wx * wx, sy = wy * wy, sz = wz * wz, tx = sx * rx, ty = sy * ry, tz = sz * rz;
      S = sx + sy + sz; T = tx + ty + tz;
      if (n === 2) break;
      // The terms nearest their poles are solved for as one pole (a cubic), the rest by their tangent.
      const step = Math.max(S / Math.max(T, 1e-30), u) * (Math.sqrt(S) - 1), near = 6 * Math.max(step, 0);
      const ox = Math.min(near * rx, 1), oy = Math.min(near * ry, 1), oz = Math.min(near * rz, 1), fx = 1 - ox, fy = 1 - oy, fz = 1 - oz;
      const P = ox * sx + oy * sy + oz * sz, Tn = ox * tx + oy * ty + oz * tz, Rf = fx * sx + fy * sy + fz * sz, Tf = fx * tx + fy * ty + fz * tz;
      const vk = Math.min(Math.max(P / Math.max(Tn, 1e-30), u), u + dmax);
      u = Math.min(Math.max(u + (ellipsoidCubic(P, 1 - Rf, 2 * Tf * vk) - 1) * vk, u + step, lo), hi);
    }
    // The dual value at u, with what its curve gains to the right; never below today's field.
    const over = Math.max(S - 1, 0), q = (u - m2) * (px * px * rx + py * py * ry + pz * pz * rz - 1) + over * over / (4 * Math.max(T, 1e-30));
    const d = Math.max(Math.sqrt(Math.max(q, 0)), Math.abs(k0 - 1) * m);
    return inside ? -d : d;
  };
}
