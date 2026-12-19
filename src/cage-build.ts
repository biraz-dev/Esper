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
  /** Its surface's box, in millimetres: least x, y and z, then greatest. */
  bounds: [number, number, number, number, number, number];
  /** Whether the engine that built it is the SIMD build; whether this is a drag's preview. */
  simd: boolean;
  preview: boolean;
  /** How long its parts took, in milliseconds: the engine's build, the true pass, the grid, the surface. */
  ms: { build: number; pass: number; grid: number; surface: number };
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
 * Start the helper's work: the cage engine from its builds (the SIMD one where this WebAssembly takes it),
 * with a fresh set of the lab's scripts, and Esper's geometry module from its bytes.
 */
export async function createCageBuilder(builds: { simd?: BufferSource; plain?: BufferSource }, geometry: Uint8Array | ArrayBuffer,
  scripts: CageScripts): Promise<CageBuilder> {
  const cage = await loadCageModule(builds, scripts);
  const nano = createVolumeKernel(await instantiateVolumeKernel(geometry));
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
      const band = new DataView(grid.buffer, grid.byteOffset, grid.byteLength).getFloat32(24, true);
      return { grid, triangles, voxel: sampled.spacing * CAGE_MM_PER_UNIT, band, bounds, simd: cage.simd, preview,
        ms: { build: built - start, pass: passed - built, grid: gridded - passed, surface: performance.now() - gridded } };
    },
  };
}
