import type { CageRecord } from './cage-record';
import { cageOuterEdges, cageOuterFaces, cagePartKey, type CagePart } from './cage-parts';

// The Cage's structural tools (docs/cage-in-esper.md, stage 2): Crease, on its edges, and Extrude, Inset and Loop
// cut, which add cells. A crease is a change of the record alone, made on the page. The others are the lab's own
// functions (cage/cage.js extrudeRegion, insetRegion, split), which need its scripts and its engine: the page asks
// the cage helper for them (cage-worker.ts, an `edit`), and takes the record that comes back. This file is what both
// sides share, and pure: what each tool is asked of, what it asks, and what is chosen after.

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
  | { kind: 'inset'; faces: number[][]; amount: number }
  | { kind: 'loop'; edge: [number, number]; at: number };
/** What comes back: the cage after it, as the lab writes one, and its new faces or edges, to be chosen. */
export type CageEdited = { model: CageRecord; part: 'edge' | 'face'; chosen: number[][];
  /** An Extrude whose new cell met the cage and was joined to it, as the lab joins them: `chosen` is then the walls of
   * the join, of points the cage had, and not new end faces (none, where two flush faces were stitched). */
  joined?: true };

/** Why `tool` cannot be used on `count` chosen of `part`, in the footer's words; nothing where it can. */
export function cageToolRefusal(tool: CageTool, part: CagePart, count: number): string | undefined {
  const { name, part: wanted } = CAGE_TOOLS[tool];
  if (part !== wanted) return `${name} works on a Cage's ${wanted}s · Press ${wanted === 'edge' ? 2 : 3} and choose ${tool === 'loop' ? 'one' : 'one or more'}`;
  if (tool === 'loop' && count !== 1) return 'Loop cut cuts across one edge · Choose one edge';
  if (!count) return `${name}: choose one or more ${wanted}s first`;
  return undefined;
}

/** The lab's words where a cell is bent past what its edits follow (cage/cage.js: its `errors`, and the two its
 * Extrude and Loop cut say themselves). An edit must leave every cell it touches sound, where a drag may fold them. */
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

/** What `tool` asks of the helper for the chosen `items` of `part`. (Crease asks nothing of it: cageCreased.) */
export function cageEditOf(record: CageRecord, tool: Exclude<CageTool, 'crease'>, items: readonly number[]): CageEdit {
  if (tool === 'loop') return { kind: 'loop', edge: [...cageOuterEdges(record)[items[0]]] as [number, number], at: 0.5 };
  const faces = items.map(item => [...cageOuterFaces(record)[item]]);
  return tool === 'inset' ? { kind: 'inset', faces, amount: CAGE_INSET } : { kind: 'extrude', faces };
}

/** The numbers, in `record`, of the edges or faces an edit gave back (cage-parts.ts numbers them): those that are of
 * its outside. */
export function cageChosenAfter(record: CageRecord, edited: Pick<CageEdited, 'part' | 'chosen'>): number[] {
  const all = edited.part === 'face' ? cageOuterFaces(record) : cageOuterEdges(record);
  const numbered = new Map(all.map((ids, index) => [cagePartKey(ids), index]));
  return [...new Set(edited.chosen.map(ids => numbered.get(cagePartKey(ids))).filter((index): index is number => index !== undefined))];
}
