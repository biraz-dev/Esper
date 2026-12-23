import { prepareDecimation, stepFor, type Decimation } from './mesh-master';
import { renewGeometryCore } from './geometry-core';
import { printCheck, type PrintReport } from './print-check';
import { stopsWork } from './worker-stop';

// How Mesh Master takes triangles and judges them on opening, in one place: its worker prepares them
// (mesh-master-worker.ts) and its panel checks the most it offers (mesh-master-panel.ts, open). Export STL asks the same
// of each solid it writes beside another (solids-apart.ts solidsInOrder), so that what it calls print ready is what
// Mesh Master would show.

export const INSIDE_OUT = 'The mesh is inside out: a surface faces inwards, or one solid sits inside another with both facing out. Repair Mesh turns a single inside-out mesh the right way out; a solid inside another wants moving out of it, or joining to it.';

/** `positions` (nine numbers a triangle, as export writes them) taken as Mesh Master's worker takes them: checked as
 * they came (`input`), then cleaned and decimated, or refused with the reason. Out of memory, or the module stopped (a
 * trap), it throws: a stop, not a refusal of the mesh (worker-stop.ts). `decimate` false: cleaned only, the same mesh up
 * to the step cleaning ends at (rust/src/meshmaster.rs `cleaned`), for a verdict without the decimation. */
export function prepareAsMeshMaster(positions: Float32Array, minAngle = 10, decimate = true): { input: PrintReport; decimation: Decimation } | { input: PrintReport; refused: string } {
  // What it was given, checked as it came (export's triangles).
  const input = printCheck(positions, null);
  // Inside out with nothing crossing: decimating keeps every shell as
  // it faces, so no count could pass. (Where shells cross, which is
  // inside which is unsure until cleaning has undone what it can.)
  if (input.counts.inverted && !input.counts.intersecting) return { input, refused: INSIDE_OUT };
  let decimation: Decimation;
  try { decimation = prepareDecimation(positions, null, minAngle, decimate); } catch (error) {
    if (stopsWork(error)) throw error;
    return { input, refused: error instanceof Error ? error.message : String(error) };
  }
  // Inside out where something crossed (folded specks): the cleaned mesh
  // tells, once cleaning has undone what it could. Inside out with
  // nothing crossing then, no count could pass either.
  if (input.counts.inverted) {
    const { positions: cleanedPositions, index } = decimation.mesh(decimation.base);
    const cleaned = printCheck(cleanedPositions, index, 1, decimation.tolerance);
    if (cleaned.counts.inverted && !cleaned.counts.intersecting) {
      decimation.release();
      return { input, refused: INSIDE_OUT };
    }
  }
  return { input, decimation };
}

/** Whether Mesh Master would call `positions` print ready on opening: taken as its worker takes them, then the print
 * check of the most triangles it offers (the cleaned mesh), as its panel checks first. A mesh it refuses is not. Only
 * cleaned: the decimation Mesh Master goes on to make changes nothing before the step it starts at, and costs most of
 * the time (on a solid of 730,000 triangles, most of 15 seconds). */
export function meshMasterPasses(positions: Float32Array): boolean {
  // (Not the check of the triangles as they came, which prepareAsMeshMaster makes first: it tells only whether they are
  // inside out, and so refused, and the check of the cleaned mesh tells that too, as cleaning keeps every shell facing as
  // it faced. A sixth of the time.)
  // A trap (the module out of memory, say) counts as failing, as Mesh Master shows no count of such a mesh print ready
  // (its panel says it stopped), but it leaves the module as the stop found it: what comes after (the rest of the
  // export, and later ones) goes on with a fresh copy of it, as Mesh Master's own worker does (worker-stop.ts).
  let decimation: Decimation;
  try { decimation = prepareDecimation(positions, null, 10, false); } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) renewGeometryCore();
    return false;
  }
  let passes: boolean;
  try {
    const step = stepFor(decimation.counts, decimation.base, decimation.counts[decimation.base]);
    const { positions: cleaned, index } = decimation.mesh(step);
    passes = printCheck(cleaned, index, 1, decimation.tolerance).passes;
  } catch (error) {
    // (After a trap the stopped module is let go, and what it held with it.)
    if (!(error instanceof WebAssembly.RuntimeError)) { decimation.release(); throw error; }
    renewGeometryCore(); return false;
  }
  decimation.release();
  return passes;
}
