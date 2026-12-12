import * as THREE from 'three';
import { distanceTo } from './contour';

// Emboss: a relief of the selected design. Looking down the workplane's normal,
// the design's highest surface at every point of a fine grid becomes a height;
// those heights are squeezed into a shallow relief standing on a base plate.
// The plate is a rectangle around the design, or follows its outline (a cookie
// cutter of the same outline fits around it). Mirroring makes a stamp read the
// right way round; inverting presses the design into the plate instead.

export type ReliefPlate = 'rectangle' | 'outline';
export type ReliefOptions = {
  /** 'squash': a live SDF block of the outline with the design squashed into
   * it; 'heightmap': a mesh relief from the design's highest surface. */
  method: 'squash' | 'heightmap';
  /** Height of the relief above the plate (the design's full height range). */
  depth: number;
  /** Thickness of the plate under the relief. */
  base: number;
  /** Plate border around the design. */
  margin: number;
  plate: ReliefPlate;
  /** Mirror left to right, for a stamp. */
  mirror: boolean;
  /** Press the design into the plate (deboss) instead of raising it. */
  invert: boolean;
  /** Grid cells across the larger side. */
  detail: number;
};
export const DEFAULT_RELIEF: Readonly<ReliefOptions> = { method: 'squash', depth: .2, base: .2, margin: .1, plate: 'rectangle', mirror: false, invert: false, detail: 300 };

/** Why Emboss cannot be made with these sizes, naming the box to put right
 * (the dialog says it), or null when it can. */
export function reliefRefusal(options: Pick<ReliefOptions, 'depth' | 'base' | 'margin'>): string | null {
  if (!(Number.isFinite(options.depth) && options.depth >= 0)) return 'Relief depth needs a number, 0 or more';
  if (!(Number.isFinite(options.base) && options.base > 0)) return 'Plate thickness needs a number above 0';
  if (!(Number.isFinite(options.margin) && options.margin >= 0)) return 'Margin needs a number, 0 or more';
  return null;
}

export type Heightfield = { heights: Float64Array; covered: Uint8Array; nx: number; ny: number; cell: number; ox: number; oy: number };

/**
 * The highest surface over each cell centre, from triangles given as plane
 * coordinates (x, y, height: three numbers per corner, three corners each).
 */
export function heightfield(triangles: Float64Array, detail: number, margin: number): Heightfield | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < triangles.length; i += 3) {
    minX = Math.min(minX, triangles[i]); maxX = Math.max(maxX, triangles[i]);
    minY = Math.min(minY, triangles[i + 1]); maxY = Math.max(maxY, triangles[i + 1]);
  }
  const extent = Math.max(maxX - minX, maxY - minY);
  if (!(extent > 0) || !Number.isFinite(extent) || triangles.length < 9) return null;
  const cell = extent / Math.max(16, Math.min(800, detail));
  const pad = Math.ceil(Math.max(0, margin) / cell) + 1;
  const nx = Math.ceil((maxX - minX) / cell) + 1 + pad * 2, ny = Math.ceil((maxY - minY) / cell) + 1 + pad * 2;
  if (nx * ny > 4e6) return null;
  const ox = minX - pad * cell, oy = minY - pad * cell;
  const heights = new Float64Array(nx * ny).fill(-Infinity), covered = new Uint8Array(nx * ny);
  for (let t = 0; t + 8 < triangles.length; t += 9) {
    const ax = (triangles[t] - ox) / cell, ay = (triangles[t + 1] - oy) / cell, ah = triangles[t + 2];
    const bx = (triangles[t + 3] - ox) / cell, by = (triangles[t + 4] - oy) / cell, bh = triangles[t + 5];
    const cx = (triangles[t + 6] - ox) / cell, cy = (triangles[t + 7] - oy) / cell, ch = triangles[t + 8];
    const doubled = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(doubled) < 1e-12) continue;
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx))), x1 = Math.min(nx - 1, Math.floor(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy))), y1 = Math.min(ny - 1, Math.floor(Math.max(ay, by, cy)));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const w0 = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / doubled;
      const w1 = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / doubled;
      const w2 = 1 - w0 - w1;
      if (w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9) continue;
      const h = w0 * ah + w1 * bh + w2 * ch, i = y * nx + x;
      if (h > heights[i]) heights[i] = h;
      covered[i] = 1;
    }
  }
  return { heights, covered, nx, ny, cell, ox, oy };
}

/** Cells of the plate: all of them, or the design's outline grown by the margin. */
function plateMask(field: Heightfield, options: ReliefOptions): Uint8Array {
  const { nx, ny, covered, cell } = field;
  if (options.plate === 'rectangle') return new Uint8Array(nx * ny).fill(1);
  const reach = Math.max(0, options.margin) / cell;
  const mask = new Uint8Array(nx * ny);
  // Grow the outline by the margin: every cell within the margin of a covered
  // one, by its exact squared distance (in cells) to the nearest. One pass over
  // the grid, where stamping a disc of cells around each covered cell (the
  // same cells) took seconds to a minute on the page at a wide margin.
  const nearest = distanceTo(covered, nx, ny, true);
  for (let i = 0; i < mask.length; i++) if (nearest[i] <= reach * reach + 1e-9) mask[i] = 1;
  return mask;
}

/**
 * A closed relief solid in the plane's frame (the plate's bottom at y = 0,
 * rising along +y), or null when nothing projects onto the plane.
 */
export function reliefSolid(field: Heightfield, options: ReliefOptions): THREE.BufferGeometry | null {
  const { heights, covered, nx, ny, cell, ox, oy } = field;
  let low = Infinity, high = -Infinity;
  for (let i = 0; i < heights.length; i++) if (covered[i]) { low = Math.min(low, heights[i]); high = Math.max(high, heights[i]); }
  if (!Number.isFinite(low)) return null;
  const range = high - low, depth = Math.max(0, options.depth), base = Math.max(1e-6, options.base);
  // Relief height of each cell above the plate.
  const relief = new Float64Array(nx * ny);
  for (let i = 0; i < relief.length; i++) {
    const raised = covered[i] ? (range > 1e-12 ? (heights[i] - low) / range : 1) * depth : 0;
    relief[i] = options.invert ? -raised : raised;
  }
  // An inverted relief sinks into a plate that is thicker by the depth.
  const floor = options.invert ? base + depth : base;
  const mask = plateMask(field, options);
  // Corner heights: the average of the plate cells around each corner, so the
  // top is one continuous surface.
  const cx = nx + 1, cy = ny + 1;
  const top = new Float64Array(cx * cy), counts = new Uint8Array(cx * cy);
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    if (!mask[y * nx + x]) continue;
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const k = (y + dy) * cx + x + dx;
      top[k] += floor + relief[y * nx + x]; counts[k]++;
    }
  }
  const topId = new Int32Array(cx * cy).fill(-1), bottomId = new Int32Array(cx * cy).fill(-1);
  const positions: number[] = [];
  // Mirroring flips the plane's x; winding is reversed below to stay outward.
  const sx = options.mirror ? -1 : 1;
  const corner = (x: number, y: number) => [sx * (ox + (x - .5) * cell), oy + (y - .5) * cell];
  const vertex = (x: number, y: number, upper: boolean) => {
    const k = y * cx + x, ids = upper ? topId : bottomId;
    if (ids[k] < 0) {
      const [px, py] = corner(x, y);
      // Plane x, height, and plane z (shape coordinates: y is minus plane z).
      positions.push(px, upper ? top[k] / counts[k] : 0, -py);
      ids[k] = positions.length / 3 - 1;
    }
    return ids[k];
  };
  const index: number[] = [];
  const quad = (a: number, b: number, c: number, d: number) => {
    if (options.mirror) index.push(a, c, b, a, d, c); else index.push(a, b, c, a, c, d);
  };
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < nx && y < ny && mask[y * nx + x] === 1;
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    if (!inside(x, y)) continue;
    // Corners counter-clockwise seen from above (plane +y): (x,y) (x+1,y) (x+1,y+1) (x,y+1)
    // map to plane z = -y, so "above" sees them clockwise; order accordingly.
    const t00 = vertex(x, y, true), t10 = vertex(x + 1, y, true), t11 = vertex(x + 1, y + 1, true), t01 = vertex(x, y + 1, true);
    const b00 = vertex(x, y, false), b10 = vertex(x + 1, y, false), b11 = vertex(x + 1, y + 1, false), b01 = vertex(x, y + 1, false);
    quad(t00, t10, t11, t01);
    quad(b00, b01, b11, b10);
    // Walls where the plate ends.
    if (!inside(x, y - 1)) quad(b00, b10, t10, t00);
    if (!inside(x + 1, y)) quad(b10, b11, t11, t10);
    if (!inside(x, y + 1)) quad(b11, b01, t01, t11);
    if (!inside(x - 1, y)) quad(b01, b00, t00, t01);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(positions.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(index, 1) : new THREE.Uint16BufferAttribute(index, 1));
  // Hard edges between the top, the walls and the bottom: split by face.
  const flat = geometry.toNonIndexed();
  geometry.dispose();
  flat.computeVertexNormals();
  flat.computeBoundingBox(); flat.computeBoundingSphere();
  return flat;
}

/** The relief of `meshes` on the plane at `planeWorld`, in the plane's frame. */
export function reliefGeometry(meshes: THREE.Mesh[], planeWorld: THREE.Matrix4, options: ReliefOptions): THREE.BufferGeometry | null {
  const toPlane = planeWorld.clone().invert(), point = new THREE.Vector3(), corners: number[] = [];
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position');
    if (!position?.count) continue;
    mesh.updateWorldMatrix(true, false);
    const matrix = toPlane.clone().multiply(mesh.matrixWorld), index = mesh.geometry.index;
    const count = index ? index.count : position.count;
    for (let i = 0; i + 2 < count; i += 3) for (let c = 0; c < 3; c++) {
      point.fromBufferAttribute(position, index ? index.getX(i + c) : i + c).applyMatrix4(matrix);
      corners.push(point.x, -point.z, point.y);
    }
  }
  const field = heightfield(Float64Array.from(corners), options.detail, options.margin);
  return field ? reliefSolid(field, options) : null;
}
