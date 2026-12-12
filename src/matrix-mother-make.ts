// Matrix's mother mould, step 5 (docs/matrix-mother.md): the halves kept. With the Mother tick on, Make blocks makes
// the mother mould's two halves too, each section of each (step 4's cuts) a solid of its own, beside the pieces with
// their backs. Worked out on Matrix's worker, in the same job as the pieces, from the very halves the job has just
// built over the backs those pieces were made from; never on the page's thread.
//
// The halves come from the worker closed already (each a height field over the backs' plan with a side all round,
// matrix-mother.ts), so they are not sampled and meshed again, as the blocks are: each section's own triangles are
// welded and put to Mesh Master's print check as they are, and kept exactly where they pass. Where they do not (on
// some plans the zips round a key or a dimple, or the chamfer's bevel, leave a sliver triangle under 1 degree), the
// section goes through Mesh Master's cleaning, to 2 degrees and with no simplifying, and is checked again. A section
// that still fails is kept, named as not print ready, and said; one Mesh Master cannot take at all adds nothing, and
// is said.
import { prepareDecimation } from './mesh-master';
import { printCheck, type PrintProblem } from './print-check';
import { MOTHER_NOT, type MatrixMother } from './matrix-mother';

/** The least angle a triangle of a half is left with where Mesh Master's cleaning is needed (its print check counts a
 * triangle under 1 degree as a sliver): 2 degrees, so the cleaning touches only those slivers, not the ribs (at its
 * usual 10 degrees it took up to 3% of a section's volume on a ball 360 mm across; at 2, 0.3% at the most). */
export const MOTHER_CLEAN_DEGREES = 2;

/** One section of one half kept: `half` 0 the upper, 1 the lower; `section` of `sections` (one where the half is not
 * split); welded and indexed, in the scene's units at the model's size, where the mother mould stands closed round the
 * backs; the print check's verdict (Mesh Master's: watertight, manifold, no self-intersections, no slivers) and its
 * volume; `cleaned`: whether Mesh Master's cleaning was needed (otherwise the worker's own triangles, exactly); its
 * sides at each turn about the lift and how tall it stands as it prints (`MotherPrint`'s, for the fit); `failed`: why
 * nothing was made of it ('' where something was). */
export type MadeSection = {
  half: 0 | 1; section: number; sections: number;
  positions: Float32Array; index: Uint32Array; triangles: number;
  passes: boolean; problems: Partial<Record<PrintProblem, number>>; volume: number; cleaned: boolean;
  turns: Float32Array; tall: number; failed: string;
};

/** The mother mould kept: its sections, the upper half's first; whether it holds pieces in doubt (`MatrixMother.doubt`,
 * striped pale on screen); the millimetre in the scene's units; the mould's size over the model's it was split at; the
 * scene's axis it lifts along; and milliseconds. Or why there is none. */
export type MadeMother = { sections: MadeSection[]; doubt: boolean; unit: number; scale: number; lift: number; timings: Record<string, number> } | { none: string };

/** Triangles (three corners each, xyz) welded where their corners are the very same (0 and −0 alike), as the print
 * check and Mesh Master weld them: positions and an index. */
export function weldCorners(corners: Float32Array): { positions: Float32Array; index: Uint32Array } {
  const count = Math.floor(corners.length / 3), index = new Uint32Array(count), seen = new Map<string, number>(), out: number[] = [];
  const float = new Float32Array(1), bits = new Uint32Array(float.buffer);
  const word = (value: number) => { float[0] = value === 0 ? 0 : value; return bits[0]; };
  for (let c = 0; c < count; c++) {
    const x = corners[c * 3], y = corners[c * 3 + 1], z = corners[c * 3 + 2], key = `${word(x)},${word(y)},${word(z)}`;
    let at = seen.get(key);
    if (at === undefined) { at = out.length / 3; seen.set(key, at); out.push(x, y, z); }
    index[c] = at;
  }
  return { positions: Float32Array.from(out), index };
}

/** The mother mould's halves as solids to keep (see the file's head), or why there are none. `breathe` is called
 * between sections: the worker hears its messages, and the job stops if no longer wanted. `check`: the print check
 * (Mesh Master's; another only in tests). */
export async function motherSolids(mother: MatrixMother | undefined, breathe?: () => Promise<void>, check: typeof printCheck = printCheck): Promise<MadeMother> {
  if (!mother) return { none: 'it was not worked out' };
  if (!mother.made) return { none: mother.why === MOTHER_NOT.two ? 'two pieces have none (their blocks clamp on their own)' : 'there are no backs for it' };
  const started = performance.now(), sections: MadeSection[] = [], timings: Record<string, number> = { check: 0, clean: 0 };
  for (const [n, half] of mother.halves.entries()) {
    // (Step 3's solid skin, which the page never asks for, is one section.)
    const parts = half.print?.sections ?? [{ turns: half.turns ?? Float32Array.of(half.across[0], half.across[1]), tall: half.tall, triangles: half.triangles }];
    let at = 0;
    for (const [k, part] of parts.entries()) {
      await breathe?.();
      const corners = half.positions.slice(at * 9, (at + part.triangles) * 9);
      at += part.triangles;
      const made: MadeSection = { half: n === 0 ? 0 : 1, section: k, sections: parts.length, positions: new Float32Array(0), index: new Uint32Array(0), triangles: 0,
        passes: false, problems: {}, volume: 0, cleaned: false, turns: Float32Array.from(part.turns), tall: part.tall, failed: '' };
      sections.push(made);
      if (!part.triangles) { made.failed = 'it has no triangles'; continue; }
      let clock = performance.now();
      // (The print check itself can refuse the triangles (too many to check, or not whole): that section is not made,
      // and says why; the others are. A trap is the worker's, as below.)
      const checked = (positions: Float32Array, index: Uint32Array | null) => {
        try { return check(positions, index, 1, 0); } catch (error) {
          if (error instanceof WebAssembly.RuntimeError) throw error;
          made.failed = `the print check could not take it (${error instanceof Error ? error.message : String(error)})`;
          return null;
        }
      };
      let report = checked(corners, null);
      timings.check += performance.now() - clock;
      if (!report) continue;
      let kept = report.passes ? weldCorners(corners) : null;
      if (!kept) {
        clock = performance.now();
        try {
          const cleaning = prepareDecimation(corners, null, MOTHER_CLEAN_DEGREES);
          try { kept = cleaning.mesh(cleaning.base); } finally { cleaning.release(); }
        } catch (error) {
          // (A trap is the worker's to recover from, as Make blocks' own; anything else is Mesh Master refusing it.)
          if (error instanceof WebAssembly.RuntimeError) throw error;
          made.failed = `Mesh Master could not take it (${error instanceof Error ? error.message : String(error)})`;
          timings.clean += performance.now() - clock;
          continue;
        }
        report = checked(kept.positions, kept.index);
        made.cleaned = true;
        timings.clean += performance.now() - clock;
        if (!report) continue;
      }
      const problems: Partial<Record<PrintProblem, number>> = {};
      for (const [kind, count] of Object.entries(report.counts)) if (count) problems[kind as PrintProblem] = count;
      Object.assign(made, { positions: kept.positions, index: kept.index, triangles: kept.index.length / 3, passes: report.passes, problems, volume: report.volume });
    }
  }
  timings.all = performance.now() - started;
  return { sections, doubt: mother.doubt, unit: mother.unit > 0 ? mother.unit : 1, scale: mother.scale ?? 1, lift: mother.lift, timings };
}
