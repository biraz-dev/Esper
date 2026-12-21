// What the cage helper does (cage-worker.ts), kept apart from it so that the
// Node tests run it as the helper does. It starts the cage engine
// (cage-module.ts) and Esper's own geometry module, and builds a Cage's grid
// from its record: the engine's settled build (or its preview while a point is
// dragged), the true pass, and the grid in a converted mesh's form, in
// millimetres (rust/src/volume/samples.rs), with the surface the lab exports as
// its triangles, which give its distances beyond the grid's band.

import { loadCageModule, type CageModel, type CageScripts } from './cage-module';
import { CAGE_MM_PER_UNIT } from './grid-shape';
import { createVolumeKernel } from './volume-kernel';
import { instantiateVolumeKernel } from './volume-wasi';

/** A Cage's grid as the helper sends it to the page (its two arrays transferred, not copied). */
export interface CageBuilt {
  /** Its grid in a converted mesh's form, in millimetres, its values kept as they are. */
  grid: Uint8Array;
  /** Its surface as the lab exports it, in millimetres: nine numbers a triangle. */
  triangles: Float32Array;
  /** Its grid's spacing and band, in millimetres. */
  voxel: number;
  band: number;
  /** Its grid's nodes along x, y and z, as the engine made them: its samples are their product (Stats). */
  dims: [number, number, number];
  /**
   * How many bytes the cage helper's two memories held once it was made: the cage engine's and Esper's geometry
   * module's. Each grows to fit the largest grid made and never shrinks, so this is what the helper holds (Stats).
   */
  memory: { engine: number; geometry: number };
  /** Its surface's box, in millimetres: least x, y and z, then greatest. */
  bounds: [number, number, number, number, number, number];
  /**
   * Each control point's place on its surface, as the lab's surface cage gives it (cage/surface-cage.js), in
   * millimetres, three numbers a point in the record's order; and the way out of the form there, a unit
   * vector. Both are NaN for a point with no place on the surface (one buried where branches run together).
   */
  points: Float32Array;
  normals: Float32Array;
  /** Whether the engine that built it is the SIMD build; whether this is a drag's preview. */
  simd: boolean;
  preview: boolean;
  /**
   * How long its parts took, in milliseconds: the engine's build, the true pass, the grid, the surface, and the
   * control points' places.
   */
  ms: { build: number; pass: number; grid: number; surface: number; points: number };
}

/** A built grid's arrays, which the helper moves to the page rather than copying them. */
export function cageTransfers(built: CageBuilt): ArrayBuffer[] {
  return [built.grid, built.triangles, built.points, built.normals].map(array => array.buffer as ArrayBuffer);
}

/** What the cage helper answers a request for a grid (cage-worker.ts): the grid, or why there is none. */
export type CageReply = { id: number } & ({ type: 'built'; built: CageBuilt } | { type: 'error'; error: string; helper?: boolean });

/**
 * The helper's answer to a request for `request.model`'s grid, from its engine (`engine`: still starting, or
 * failed). A cage the engine refuses is refused with its reason. An engine that never started (its build not
 * fetched, say) is no fault of the cage's: the answer says so (`helper`), and the page puts this helper away and
 * starts another (cage-requests.ts).
 */
export async function cageAnswer(engine: Promise<CageBuilder> | undefined, request: { id: number; model: CageModel; pixel?: number }): Promise<CageReply> {
  const said = (error: unknown) => error instanceof Error ? error.message : String(error);
  let builder: CageBuilder;
  try {
    if (!engine) throw new Error('The cage helper was not started.');
    builder = await engine;
  } catch (error) {
    return { id: request.id, type: 'error', error: said(error), helper: true };
  }
  try {
    return { id: request.id, type: 'built', built: builder.build(request.model, request.pixel) };
  } catch (error) {
    return { id: request.id, type: 'error', error: said(error) };
  }
}

export interface CageBuilder {
  readonly simd: boolean;
  /**
   * Build `model`'s grid: settled, or while a point is dragged (`pixel`, the size of a pixel at the form
   * in the lab's units: cage-module.ts, preview). Throws as the lab does on a cage it refuses.
   */
  build(model: CageModel, pixel?: number): CageBuilt;
}

/**
 * The control points' places, in millimetres, and the way out at each: the field's slope there, measured across
 * half a grid step either way (`step`, in the lab's units).
 */
function places(surface: ([number, number, number] | null)[], field: (x: number, y: number, z: number) => number, step: number) {
  const points = new Float32Array(3 * surface.length).fill(NaN), normals = new Float32Array(3 * surface.length).fill(NaN);
  const d = step / 2;
  surface.forEach((point, id) => {
    if (!point) return;
    const [x, y, z] = point;
    const slope = [field(x + d, y, z) - field(x - d, y, z), field(x, y + d, z) - field(x, y - d, z), field(x, y, z + d) - field(x, y, z - d)];
    const length = Math.hypot(...slope);
    for (let axis = 0; axis < 3; axis++) {
      points[3 * id + axis] = point[axis] * CAGE_MM_PER_UNIT;
      normals[3 * id + axis] = length > 0 ? slope[axis] / length : 0;
    }
  });
  return { points, normals };
}

/**
 * Start the helper's work: the cage engine from its builds (the SIMD one where this WebAssembly takes it),
 * with a fresh set of the lab's scripts, and Esper's geometry module from its bytes.
 */
export async function createCageBuilder(builds: { simd?: BufferSource; plain?: BufferSource }, geometry: Uint8Array | ArrayBuffer,
  scripts: CageScripts): Promise<CageBuilder> {
  const cage = await loadCageModule(builds, scripts);
  // (`kernel`: the module itself, whose memory Stats is told of with each grid.)
  const kernel = await instantiateVolumeKernel(geometry), nano = createVolumeKernel(kernel);
  return {
    simd: cage.simd,
    build(model, pixel = 0) {
      const start = performance.now();
      const preview = pixel > 0 ? cage.preview(model, pixel) === 'preview' : (cage.settle(model), false);
      const built = performance.now();
      const sampled = cage.trueGrid();
      const passed = performance.now();
      const origin = [0, 1, 2].map(axis => sampled.frame[axis] + sampled.origin[axis]) as [number, number, number];
      const grid = nano.gridFromSamples(sampled.values, sampled.dims, origin, sampled.spacing, CAGE_MM_PER_UNIT);
      const gridded = performance.now();
      const triangles = cage.surface();
      const bounds: CageBuilt['bounds'] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let i = 0; i < triangles.length; i++) {
        // (Its box from the corners as kept, in single precision.)
        triangles[i] *= CAGE_MM_PER_UNIT;
        const value = triangles[i], axis = i % 3;
        if (value < bounds[axis]) bounds[axis] = value;
        if (value > bounds[axis + 3]) bounds[axis + 3] = value;
      }
      const surfaced = performance.now();
      // (After the grid and its surface, which they leave as they were.)
      const { points, normals } = places(cage.surfacePoints(), cage.field, sampled.spacing);
      const band = new DataView(grid.buffer, grid.byteOffset, grid.byteLength).getFloat32(24, true);
      return { grid, triangles, points, normals, voxel: sampled.spacing * CAGE_MM_PER_UNIT, band, dims: sampled.dims, bounds, simd: cage.simd, preview,
        memory: { engine: cage.memoryBytes, geometry: kernel.memory.buffer.byteLength },
        ms: { build: built - start, pass: passed - built, grid: gridded - passed, surface: surfaced - gridded, points: performance.now() - surfaced } };
    },
  };
}
