import type { CageRecord } from './cage-record';
import { cageOuterEdges, cageOuterFaces, cagePartKey, type CagePart } from './cage-parts';

// The Cage's structural tools (docs/cage-in-esper.md, stage 2): Crease, on its edges, and Extrude, Inset and Loop
// cut, which add cells. A crease is a change of the record alone, made on the page. The others are the lab's own
// functions (cage/cage.js extrudeRegion, insetRegion, split), which need its scripts and its engine: the page asks
// the cage helper for them (cage-worker.ts, an `edit`), and takes the record that comes back. This file is what both
// sides share, and pure: what each tool is asked of, what it asks, and what is chosen after.
//
// Slide (the Inspector's slider, no key) moves the loop through the chosen edges along the cage, towards the next loop
// on either side. The rails it moves along are the lab's (the helper is asked once, as the slider is first moved:
// cage-merge.ts cageSlidePlan), and each pose is made here, as a drag's is. Let go at either end, the loop is merged
// into the loop it reached (the helper again: cageMerged), which takes it out of the cage and keeps the form.

export type CageTool = 'crease' | 'extrude' | 'inset' | 'loop';
/** Each tool: its name, what it works on, and its key (the lab's own: Shift+E creases edges and extrudes faces). */
export const CAGE_TOOLS: Record<CageTool, { name: string; part: 'edge' | 'face'; key: string }> = {
  crease: { name: 'Crease', part: 'edge', key: 'Shift+E' },
  loop: { name: 'Loop cut', part: 'edge', key: 'L' },
  extrude: { name: 'Extrude', part: 'face', key: 'Shift+E' },
  inset: { name: 'Inset', part: 'face', key: 'I' },
};
/** The tools of the part picked, in the Inspector's order. */
export const cageToolsOf = (part: CagePart): CageTool[] => (Object.keys(CAGE_TOOLS) as CageTool[]).filter(tool => CAGE_TOOLS[tool].part === part);
/** The tool a key asks for while `part` is picked (`combo`: hotkeys.ts comboOf), or none. */
export const cageToolFor = (part: CagePart, combo: string | null): CageTool | undefined =>
  cageToolsOf(part).find(tool => CAGE_TOOLS[tool].key === combo);

/** How wide an Inset's border is, as a share of the face: the lab's own. */
export const CAGE_INSET = 0.25;
/** The most cells and points a cage holds (the lab's limits, and the record's: rust/src/project/cage.rs). */
export const CAGE_MOST = { cells: 64, verts: 512 };

/** What the page asks of the cage helper: faces and an edge by their point numbers. */
export type CageEdit =
  | { kind: 'extrude'; faces: number[][] }
  /** An Extrude about to be pulled by hand: the new cells with no depth yet (answered with `opened`). */
  | { kind: 'open'; faces: number[][] }
  | { kind: 'inset'; faces: number[][]; amount: number }
  /** `twin`: with Symmetry on, the edge's twin, across which a ring is cut too, unless the first went through it. */
  | { kind: 'loop'; edge: [number, number]; at: number; twin?: [number, number] }
  /** The rails the loop through these edges slides along (answered by a CageSlide, the cage unchanged). `twins`, here
   * and below: with Symmetry on, every point's twin (cage-symmetry.ts), and the loop's twin goes with it. */
  | { kind: 'slide'; edges: number[][]; twins?: number[] }
  /** That loop merged into the next loop on `side` (1: where the slider's right end takes it; -1: its left). */
  | { kind: 'merge'; edges: number[][]; side: 1 | -1; twins?: number[] };
/** What comes back: the cage after it, as the lab writes one, and its new faces or edges, to be chosen. */
export type CageEdited = { model: CageRecord; part: 'edge' | 'face'; chosen: number[][];
  /** An Extrude whose new cell met the cage and was joined to it, as the lab joins them: `chosen` is then the walls of
   * the join, of points the cage had, and not new end faces (none, where two flush faces were stitched). */
  joined?: true;
  /** A loop merged into the next: `chosen` is the loop it was merged into. */
  merged?: true;
  /** An `open`: each point of the new end faces, the point it left (where it still stands), and the lab's own first step
   * out from there, in the record's units. */
  opened?: CageOpened[] };
export type CageOpened = { source: number; cap: number; step: [number, number, number] };
/** A point that slides: the point it nears below zero, itself, and the point it nears above. */
export type CageRail = [number, number, number];
/** What a `slide` is answered with: every point that moves, with its rail, and the edges that slide (the whole loop
 * through those chosen, where it can slide as one). */
export type CageSlide = { rails: CageRail[]; edges: number[][];
  /** With Symmetry on: the loop's twin is among the rails, and slides with it in the mirror. */
  both?: true;
  /** The ends (1: the slider's right; -1: its left) at which the loop cannot be merged into the next, as it stops part way
   * round the cage; not told where it can at both. */
  stops?: (1 | -1)[] };
/** How far along its rails a slide's pose goes at most, in percent: past it, letting go merges the loop into the
 * next (a pose at the very end would squeeze the cells between flat). */
export const CAGE_SLIDE_MOST = 95;
/** The points that come towards each other as the rails' points slide that way (by the sign of `percent`), nothing between
 * them: a loop and its twin on either side of the middle, with Symmetry on. */
function facing(rails: readonly CageRail[], percent: number): Set<number> {
  const next = new Map(rails.map(rail => [rail[1], rail[percent < 0 ? 0 : 2]]));
  return new Set(rails.map(([, id]) => id).filter(id => next.get(next.get(id)!) === id));
}
/** Whether a loop and its twin slid that way meet each other, and no other loop. */
export const cageSlideMeets = (rails: readonly CageRail[], percent: number): boolean => rails.length > 0 && facing(rails, percent).size === rails.length;
/** The record with the rails' points slid `percent` of the way to the next (below zero: to the one before), as the
 * lab's Slide places them and as a drag writes a record; the record itself at 0, or where no number is given. Two that
 * face each other share the way between them: each goes to the middle, and they do not pass through one another. */
export function cageSlid(record: CageRecord, rails: readonly CageRail[], percent: number): CageRecord {
  if (!Number.isFinite(percent) || !percent || !rails.length) return record;
  const far = Math.min(CAGE_SLIDE_MOST, Math.abs(percent)) / 100, meet = facing(rails, percent), verts = record.verts.slice() as CageRecord['verts'];
  for (const [minus, id, plus] of rails) {
    const from = record.verts[id], to = record.verts[percent < 0 ? minus : plus], share = meet.has(id) ? far / 2 : far;
    verts[id] = [0, 1, 2].map(axis => from[axis] + share * (to[axis] - from[axis])) as CageRecord['verts'][number];
  }
  const next: CageRecord = { ...record, verts, freeform: true };
  delete next.frozen;
  return next;
}
/** What is said of a loop that Symmetry would send both ways at once, and of one that comes on its own twin with a part of
 * itself alone. */
export const CAGE_SLIDE_ACROSS = 'With Symmetry on this loop cannot slide: it lies across the middle, and its two sides would go opposite ways · Switch Symmetry off to slide it';
export const CAGE_MERGE_TWINS = 'Only a part of the loop meets its twin there, so the two cannot be made one · Switch Symmetry off to merge one into the other';
/** A Slide's refusal as the footer says it: the engine's two that speak of things Esper has no word or control for,
 * said in Esper's; the rest as any tool's (cageRefusalWords). */
export function cageSlideWords(said: string): string {
  if (said === 'Unpin a selected control to slide it.') return 'These points are pinned, and stay where they are';
  if (said.startsWith('The side rails change at a corner or pole.')) return 'This loop cannot slide: at one of its corners the cage\'s edges part ways · Choose a loop that runs round a limb';
  return cageRefusalWords(said);
}
/** Whether letting go at `percent` merges the loop into the next. */
export const cageSlideMerges = (percent: number): boolean => Math.abs(percent) >= CAGE_SLIDE_MOST;

/** Why `tool` cannot be used on `count` chosen of `part`, in the footer's words; nothing where it can. */
export function cageToolRefusal(tool: CageTool, part: CagePart, count: number): string | undefined {
  const { name, part: wanted } = CAGE_TOOLS[tool];
  if (part !== wanted) return `${name} works on a Cage's ${wanted}s · Press ${wanted === 'edge' ? 2 : 3} and choose ${tool === 'loop' ? 'one' : 'one or more'}`;
  if (tool === 'loop' && count !== 1) return 'Loop cut cuts across one edge · Choose one edge';
  if (!count) return `${name}: choose one or more ${wanted}s first`;
  return undefined;
}

/** The lab's words where a cell is bent past what its edits follow (cage/cage.js: its `errors`, and the two its
 * Extrude and Loop cut say themselves). A drag may fold a cell, and an edit that is refused is tried again with folds let be
 * (cage-build.ts editedCage): one of these is said where that did not help either. */
const FOLDED = ['This cell would fold over.', 'This move would invert a cage corner.', 'This cell would flatten.', 'This cell would collapse.',
  'This move would fold the interior of a cage cell.', 'The new layer would fold. Try a smaller or flatter face region.'];
/** A refusal as the footer says it: the lab's own words, but for a folded cell, which is said plainly. */
export function cageRefusalWords(said: string): string {
  return FOLDED.includes(said) ? 'The cage is folded or squeezed flat here, and the tool cannot follow it · Pull its points apart a little, or choose elsewhere' : said;
}

/** The crease the chosen edges have: 0 for none, and nothing where they differ (or none is chosen). */
export function cageCreaseOf(record: CageRecord, items: readonly number[]): number | undefined {
  const edges = cageOuterEdges(record), weights = items.map(item => edges[item]).filter(Boolean).map(edge => record.creases[cagePartKey(edge)] ?? 0);
  return weights.length && weights.every(weight => weight === weights[0]) ? weights[0] : undefined;
}
/** The record with the chosen edges creased by `weight`, from 0 (none, which is not written) to 1, as the lab's
 * Crease makes it: a new record with new creases, a frozen guide dropped so that the change shows. The record itself
 * where nothing changes. */
export function cageCreased(record: CageRecord, items: readonly number[], weight: number): CageRecord {
  if (!Number.isFinite(weight)) return record;
  const value = Math.min(1, Math.max(0, weight)), edges = cageOuterEdges(record), creases = { ...record.creases };
  let changed = false;
  for (const item of items) {
    const edge = edges[item];
    if (!edge) continue;
    const key = cagePartKey(edge);
    if ((creases[key] ?? 0) === value) continue;
    if (value) creases[key] = value; else delete creases[key];
    changed = true;
  }
  if (!changed) return record;
  const next: CageRecord = { ...record, creases };
  delete next.frozen;
  return next;
}

/** What `tool` asks of the helper for the chosen `items` of `part` (`amount`: how wide an Inset's border is; the second
 * of a Loop cut's: its edge's twin). (Crease asks nothing of it: cageCreased.) */
export function cageEditOf(record: CageRecord, tool: Exclude<CageTool, 'crease'>, items: readonly number[], amount = CAGE_INSET): Exclude<CageEdit, { kind: 'slide' | 'merge' }> {
  if (tool === 'loop') { const [edge, twin] = items.map(item => [...cageOuterEdges(record)[item]] as [number, number]); return { kind: 'loop', edge, at: 0.5, ...(twin ? { twin } : {}) }; }
  const faces = items.map(item => [...cageOuterFaces(record)[item]]);
  return tool === 'inset' ? { kind: 'inset', faces, amount } : { kind: 'extrude', faces };
}

/** The numbers, in `record`, of the edges or faces an edit gave back (cage-parts.ts numbers them): those that are of
 * its outside. */
export function cageChosenAfter(record: CageRecord, edited: Pick<CageEdited, 'part' | 'chosen'>): number[] {
  const all = edited.part === 'face' ? cageOuterFaces(record) : cageOuterEdges(record);
  const numbered = new Map(all.map((ids, index) => [cagePartKey(ids), index]));
  return [...new Set(edited.chosen.map(ids => numbered.get(cagePartKey(ids))).filter((index): index is number => index !== undefined))];
}
