import * as THREE from 'three';
import { validateContour, type ContourPoint } from './sdf-primitives';

// The outline of an assembly, flattened onto a plane: every surface of the
// chosen objects is projected straight down the plane's normal and filled into
// a fine grid. A signed distance field on that grid gives smooth outlines,
// islands and holes included, and offsets them exactly: a cookie cutter is the
// band between the outline and the outline moved outward by the wall, so it
// hugs the form (its inner face is the outline itself).

export type ContourMode = 'extrusion' | 'cutter';
export type ContourOptions = {
  mode: ContourMode;
  /** Extrusion height, along the plane's normal. */
  height: number;
  /** Cookie cutter wall thickness (its band lies outside the outline, snug against it). */
  wall: number;
  /** Grow (positive) or shrink (negative) the outline first, e.g. for clearance. */
  offset: number;
  /** Grid cells across the larger side of the outline. */
  detail: number;
};
export const DEFAULT_CONTOUR: Readonly<ContourOptions> = { mode: 'extrusion', height: 25, wall: 2.5, offset: 0, detail: 400 };

/** Why Contour cannot be made with these sizes, naming the box to put right
 * (the dialog says it), or null when it can. The wall is only a cookie
 * cutter's (a solid extrusion hides its box). */
export function contourRefusal(options: Pick<ContourOptions, 'mode' | 'height' | 'wall' | 'offset'>): string | null {
  if (!(Number.isFinite(options.height) && options.height > 0)) return 'Height needs a number above 0';
  if (options.mode === 'cutter' && !(Number.isFinite(options.wall) && options.wall > 0)) return 'Wall needs a number above 0';
  if (!Number.isFinite(options.offset)) return 'Offset needs a number';
  return null;
}

type Point = [number, number];

/** Exact squared Euclidean distance transform (Felzenszwalb–Huttenlocher) in
 * one dimension: `f` holds 0 at features and a large number elsewhere. */
function transform1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array) {
  let k = 0;
  v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
    k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

/** Distance (in cells) from each cell to the nearest cell where `mask` is set;
 * `squared` leaves the distances squared (whole numbers, exact). */
export function distanceTo(mask: Uint8Array, nx: number, ny: number, squared = false): Float64Array {
  const big = 1e20, grid = new Float64Array(nx * ny);
  for (let i = 0; i < grid.length; i++) grid[i] = mask[i] ? 0 : big;
  const n = Math.max(nx, ny);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) f[y] = grid[y * nx + x];
    transform1d(f, ny, d, v, z);
    for (let y = 0; y < ny; y++) grid[y * nx + x] = d[y];
  }
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) f[x] = grid[y * nx + x];
    transform1d(f, nx, d, v, z);
    for (let x = 0; x < nx; x++) grid[y * nx + x] = squared ? d[x] : Math.sqrt(d[x]);
  }
  return grid;
}

/** Closed loops where `field` crosses zero (marching squares, cell centres). */
function isolines(field: Float64Array, nx: number, ny: number): Point[][] {
  const at = (x: number, y: number) => field[y * nx + x];
  // Edge points, keyed by the grid edge they lie on, so loops link exactly.
  const edgeKey = (x: number, y: number, horizontal: boolean) => (y * nx + x) * 2 + (horizontal ? 0 : 1);
  const crossing = (x: number, y: number, horizontal: boolean): Point => {
    const a = at(x, y), b = horizontal ? at(x + 1, y) : at(x, y + 1);
    const t = a / (a - b);
    return horizontal ? [x + t, y] : [x, y + t];
  };
  const next = new Map<number, number>();
  const points = new Map<number, Point>();
  const link = (from: [number, number, boolean], to: [number, number, boolean]) => {
    const a = edgeKey(...from), b = edgeKey(...to);
    if (!points.has(a)) points.set(a, crossing(...from));
    if (!points.has(b)) points.set(b, crossing(...to));
    next.set(a, b);
  };
  for (let y = 0; y + 1 < ny; y++) for (let x = 0; x + 1 < nx; x++) {
    // Corners: inside (< 0) bits, counter-clockwise from the bottom left.
    const v0 = at(x, y), v1 = at(x + 1, y), v2 = at(x + 1, y + 1), v3 = at(x, y + 1);
    const code = (v0 < 0 ? 1 : 0) | (v1 < 0 ? 2 : 0) | (v2 < 0 ? 4 : 0) | (v3 < 0 ? 8 : 0);
    if (code === 0 || code === 15) continue;
    const bottom: [number, number, boolean] = [x, y, true], right: [number, number, boolean] = [x + 1, y, false];
    const top: [number, number, boolean] = [x, y + 1, true], left: [number, number, boolean] = [x, y, false];
    // Segments run with the inside on their left.
    switch (code) {
      case 1: link(left, bottom); break;
      case 2: link(bottom, right); break;
      case 3: link(left, right); break;
      case 4: link(right, top); break;
      case 6: link(bottom, top); break;
      case 7: link(left, top); break;
      case 8: link(top, left); break;
      case 9: link(top, bottom); break;
      case 11: link(top, right); break;
      case 12: link(right, left); break;
      case 13: link(right, bottom); break;
      case 14: link(bottom, left); break;
      case 5: case 10: {
        // A saddle: the centre decides whether the two insides join.
        const joined = (v0 + v1 + v2 + v3) / 4 < 0;
        if (code === 5) {
          if (joined) { link(left, top); link(right, bottom); } else { link(left, bottom); link(right, top); }
        } else if (joined) { link(bottom, left); link(top, right); } else { link(bottom, right); link(top, left); }
        break;
      }
    }
  }
  const loops: Point[][] = [];
  const visited = new Set<number>();
  for (const start of next.keys()) {
    if (visited.has(start)) continue;
    const loop: Point[] = [];
    let key: number | undefined = start;
    while (key !== undefined && !visited.has(key)) {
      visited.add(key); loop.push(points.get(key)!); key = next.get(key);
    }
    if (key === start && loop.length >= 3) loops.push(loop);
  }
  return loops;
}

/** Douglas–Peucker on a closed loop, keeping points farther than `tolerance`. */
function simplify(loop: Point[], tolerance: number): Point[] {
  if (loop.length <= 4) return loop;
  // Split at the two most distant points, then simplify each open half.
  let far = 0, best = -1;
  for (let i = 1; i < loop.length; i++) {
    const d = (loop[i][0] - loop[0][0]) ** 2 + (loop[i][1] - loop[0][1]) ** 2;
    if (d > best) { best = d; far = i; }
  }
  const keep = new Uint8Array(loop.length); keep[0] = 1; keep[far] = 1;
  const stack: [number, number][] = [[0, far], [far, loop.length]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const p = loop[a], q = loop[b % loop.length];
    const dx = q[0] - p[0], dy = q[1] - p[1], length = Math.hypot(dx, dy) || 1;
    let index = -1, distance = tolerance;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((loop[i][0] - p[0]) * dy - (loop[i][1] - p[1]) * dx) / length;
      if (d > distance) { distance = d; index = i; }
    }
    if (index >= 0) { keep[index] = 1; stack.push([a, index], [index, b]); }
  }
  return loop.filter((_, i) => keep[i]);
}

const area = (loop: Point[]) => loop.reduce((sum, p, i) => {
  const q = loop[(i + 1) % loop.length];
  return sum + p[0] * q[1] - q[0] * p[1];
}, 0) / 2;
function inside(point: Point, loop: Point[]) {
  let result = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, yi] = loop[i], [xj, yj] = loop[j];
    if ((yi > point[1]) !== (yj > point[1]) && point[0] < (xj - xi) * (point[1] - yi) / (yj - yi) + xi) result = !result;
  }
  return result;
}

export type ContourResult = { shapes: { outer: Point[]; holes: Point[][] }[]; cell: number };

/**
 * Outline loops of triangles already projected into the plane (x, y pairs,
 * three points a triangle), as outer loops each with the holes inside them.
 */
export function contourLoops(triangles: Float64Array, options: ContourOptions): ContourResult | null {
  if (triangles.length < 6) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < triangles.length; i += 2) {
    minX = Math.min(minX, triangles[i]); maxX = Math.max(maxX, triangles[i]);
    minY = Math.min(minY, triangles[i + 1]); maxY = Math.max(maxY, triangles[i + 1]);
  }
  const extent = Math.max(maxX - minX, maxY - minY);
  if (!(extent > 0) || !Number.isFinite(extent)) return null;
  const cell = extent / Math.max(32, Math.min(1000, options.detail));
  const grow = Math.max(0, options.offset) + (options.mode === 'cutter' ? Math.max(0, options.wall) : 0);
  const pad = Math.ceil(grow / cell) + 3;
  const nx = Math.ceil((maxX - minX) / cell) + 1 + pad * 2, ny = Math.ceil((maxY - minY) / cell) + 1 + pad * 2;
  if (nx * ny > 16e6) return null;
  const ox = minX - pad * cell, oy = minY - pad * cell;
  // Fill every cell whose centre a triangle covers. (Faces seen edge-on add
  // nothing; a solid's top or bottom faces cover its footprint.)
  const filled = new Uint8Array(nx * ny);
  for (let t = 0; t < triangles.length; t += 6) {
    const ax = (triangles[t] - ox) / cell, ay = (triangles[t + 1] - oy) / cell;
    const bx = (triangles[t + 2] - ox) / cell, by = (triangles[t + 3] - oy) / cell;
    const cx = (triangles[t + 4] - ox) / cell, cy = (triangles[t + 5] - oy) / cell;
    const doubled = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(doubled) < 1e-12) continue;
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx))), x1 = Math.min(nx - 1, Math.floor(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy))), y1 = Math.min(ny - 1, Math.floor(Math.max(ay, by, cy)));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const w0 = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / doubled;
      const w1 = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / doubled;
      if (w0 >= -1e-9 && w1 >= -1e-9 && 1 - w0 - w1 >= -1e-9) filled[y * nx + x] = 1;
    }
  }
  // Signed distance to the outline, in scene units: negative inside.
  const empty = new Uint8Array(nx * ny);
  for (let i = 0; i < empty.length; i++) empty[i] = filled[i] ? 0 : 1;
  const toFilled = distanceTo(filled, nx, ny), toEmpty = distanceTo(empty, nx, ny);
  const field = new Float64Array(nx * ny);
  for (let i = 0; i < field.length; i++) {
    const signed = filled[i] ? -(toEmpty[i] - .5) : toFilled[i] - .5;
    const outline = signed * cell - options.offset;
    // A cutter keeps the band between the outline and the outline moved out by
    // the wall: its inner face sits on the outline, snug against the form.
    field[i] = options.mode === 'cutter' ? Math.max(outline - Math.max(cell, options.wall), -outline) : outline;
  }
  // A light blur: the grid's staircase would otherwise show as ripples on the
  // walls. Straight edges stay put; corners round by about a cell.
  const blurred = new Float64Array(field.length);
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    let sum = 0, weight = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const X = x + dx, Y = y + dy;
      if (X < 0 || Y < 0 || X >= nx || Y >= ny) continue;
      const w = (dx ? 1 : 2) * (dy ? 1 : 2);
      sum += field[Y * nx + X] * w; weight += w;
    }
    blurred[y * nx + x] = sum / weight;
  }
  field.set(blurred);
  // Keep the outside of the grid outside, so every loop closes.
  for (let x = 0; x < nx; x++) { field[x] = Math.max(field[x], cell); field[(ny - 1) * nx + x] = Math.max(field[(ny - 1) * nx + x], cell); }
  for (let y = 0; y < ny; y++) { field[y * nx] = Math.max(field[y * nx], cell); field[y * nx + nx - 1] = Math.max(field[y * nx + nx - 1], cell); }
  const loops = isolines(field, nx, ny)
    .map(loop => simplify(loop, .5).map(([x, y]) => [ox + x * cell, oy + y * cell] as Point))
    .filter(loop => loop.length >= 3 && Math.abs(area(loop)) > cell * cell);
  // Nesting: a loop inside an odd number of others is a hole of the smallest.
  const sorted = [...loops].sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));
  const shapes: ContourResult['shapes'] = [];
  const owners = new Map<Point[], { outer: Point[]; holes: Point[][] } | null>();
  for (const loop of sorted) {
    const containers = sorted.filter(other => other !== loop && Math.abs(area(other)) > Math.abs(area(loop)) && inside(loop[0], other));
    if (containers.length % 2 === 0) {
      const shape = { outer: loop, holes: [] as Point[][] };
      shapes.push(shape); owners.set(loop, shape);
    } else {
      const parent = containers[containers.length - 1];
      owners.get(parent)?.holes.push(loop);
    }
  }
  return { shapes, cell };
}

/**
 * The contour of `meshes`, flattened onto the plane at `planeWorld` (its local
 * XZ, looking down its +Y), extruded `height` up its +Y. The geometry is in the
 * plane's frame; returns null when nothing projects to an area.
 */
export function contourGeometry(meshes: THREE.Mesh[], planeWorld: THREE.Matrix4, options: ContourOptions): THREE.BufferGeometry | null {
  const toPlane = planeWorld.clone().invert();
  const projected: number[] = [];
  const point = new THREE.Vector3();
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position');
    if (!position?.count) continue;
    mesh.updateWorldMatrix(true, false);
    const matrix = toPlane.clone().multiply(mesh.matrixWorld), index = mesh.geometry.index;
    const corners = index ? index.count : position.count;
    for (let i = 0; i + 2 < corners; i += 3) for (let c = 0; c < 3; c++) {
      point.fromBufferAttribute(position, index ? index.getX(i + c) : i + c).applyMatrix4(matrix);
      // Shape coordinates: plane X, and minus plane Z (the extrusion turns them back).
      projected.push(point.x, -point.z);
    }
  }
  const result = contourLoops(Float64Array.from(projected), options);
  if (!result?.shapes.length) return null;
  const shapes = result.shapes.map(({ outer, holes }) => {
    const shape = new THREE.Shape(outer.map(([x, y]) => new THREE.Vector2(x, y)));
    shape.holes = holes.map(hole => new THREE.Path(hole.map(([x, y]) => new THREE.Vector2(x, y))));
    return shape;
  });
  const extruded = new THREE.ExtrudeGeometry(shapes, { depth: Math.max(1e-6, options.height), bevelEnabled: false, curveSegments: 1, steps: 1 });
  // Extruded along +Z; turn it so it rises along the plane's +Y.
  extruded.rotateX(-Math.PI / 2);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', extruded.getAttribute('position'));
  geometry.setAttribute('normal', extruded.getAttribute('normal'));
  if (extruded.index) geometry.setIndex(extruded.index);
  extruded.dispose();
  geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  return geometry;
}

/**
 * The outer outlines of `meshes` on the plane at `planeWorld`, each as an SDF
 * polygon: its contour about the outline's own centre (the middle of its
 * bounds), and that centre in the plane's local XZ. Outlines are grown by
 * `margin` and simplified to at most `maxPoints` points; holes are filled.
 * (A polygon keeps its points within 1000 units of its origin, so the origin
 * goes to the outline's centre: the points are then as small as the outline,
 * wherever the design lies on the plane.) Every polygon given is one an SDF
 * polygon accepts (validateContour); `dropped` counts the outlines that no
 * such polygon could follow: too intricate, or over 2000 units across.
 */
export function contourPolygons(meshes: THREE.Mesh[], planeWorld: THREE.Matrix4, margin: number, detail = 200, maxPoints = 64): { polygons: OutlinePolygon[]; dropped: number } {
  const toPlane = planeWorld.clone().invert(), point = new THREE.Vector3(), projected: number[] = [];
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position');
    if (!position?.count) continue;
    mesh.updateWorldMatrix(true, false);
    const matrix = toPlane.clone().multiply(mesh.matrixWorld), index = mesh.geometry.index;
    const corners = index ? index.count : position.count;
    for (let i = 0; i + 2 < corners; i += 3) for (let c = 0; c < 3; c++) {
      point.fromBufferAttribute(position, index ? index.getX(i + c) : i + c).applyMatrix4(matrix);
      projected.push(point.x, point.z);
    }
  }
  const result = contourLoops(Float64Array.from(projected), { ...DEFAULT_CONTOUR, mode: 'extrusion', offset: margin, detail });
  const polygons: OutlinePolygon[] = [];
  let dropped = 0;
  for (const { outer } of result?.shapes ?? []) {
    // Coarser until it fits the polygon's point limit and is a contour a
    // polygon accepts: simplified that far, an intricate outline (a spiral,
    // lace) can cross or touch itself, which no polygon may.
    let loop = outer, tolerance = result!.cell * .5, polygon = outlinePolygon(loop, maxPoints);
    while (!polygon && loop.length >= 3 && tolerance < 1e6) { tolerance *= 1.4; loop = simplifyWorld(outer, tolerance); polygon = outlinePolygon(loop, maxPoints); }
    if (polygon) polygons.push(polygon); else dropped++;
  }
  return { polygons, dropped };
}

type OutlinePolygon = { centre: Point; contour: ContourPoint[] };
/** A loop as a polygon about its own centre, or null when it has too many points or is not a contour a polygon accepts. */
function outlinePolygon(loop: Point[], maxPoints: number): OutlinePolygon | null {
  if (loop.length > maxPoints) return null;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of loop) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  const centre: Point = [(minX + maxX) / 2, (minZ + maxZ) / 2];
  const contour = loop.map(([x, z]): ContourPoint => ({ position: [x - centre[0], z - centre[1]], in: [0, 0], out: [0, 0] }));
  try { validateContour(contour); } catch { return null; }
  return { centre, contour };
}

function simplifyWorld(loop: Point[], tolerance: number): Point[] {
  // The same closed-loop Douglas–Peucker, with a tolerance in plane units.
  const scale = 1 / tolerance;
  return simplify(loop.map(([x, y]) => [x * scale, y * scale] as Point), 1).map(([x, y]) => [x / scale, y / scale] as Point);
}
