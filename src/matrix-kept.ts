// Matrix's blocks, step 5 (docs/matrix-blocks.md), page side: what Make blocks adds to the scene, from the solids
// the worker made (matrix-make.ts). Nothing here works out geometry beyond placing it: the solids come finished.
//
// - At the mould's size (pick 14): for a model sized as fired (Stats), every size is fired ÷ (1 − shrinkage); for
//   one sized as wet clay, none. Scaled about the set's own middle, so the pieces still fit together.
// - Beside the form, the pieces together as the mould closes (question 41): the set is moved along the scene's x,
//   clear of the form by a wall's thickness, so nothing overlaps the form and nothing is spread apart.
// - Under a new group named for the form, one object a piece, named after it; a piece in doubt says so in its name.
// - Pressed again (pick 44): a new set beside the sets already made from the form: where the first always went, past
//   each of them that stands in the way there, along x and clear of it by the same gap, in a group of its own numbered
//   among those of its name ("Bust · blocks 2"); the sets already made are left as they are. With none in the way (or
//   none made), the set goes exactly where the first always went.
// - Added in one step: one Undo takes the whole set away.
// - With the Mother tick (docs/matrix-mother.md, step 5): the mother mould's halves too, each section an object of its
//   own after the pieces ("Mother upper", "Mother lower 2 of 3"), in the same group, scaled and placed with them, so
//   they stand closed round the pieces' backs.
import * as THREE from 'three';
import type { MatrixMade, MadeSolid } from './matrix-make';
import { MADE_DOUBT } from './matrix-make';
import type { MadeSection } from './matrix-mother-make';
import { motherPoseFit, PRINTER_MM } from './matrix-mother';
import { doubtWords } from './matrix-wall';
import { PRINT_PROBLEM_TEXT, type PrintProblem } from './print-check';

/** The scale a model's sizes take in its mould (pick 14 of docs/matrix-blocks.md; section 10 of the design): for a
 * model sized as fired, fired ÷ (1 − shrinkage); for one sized as wet clay, none. */
export function mouldScale(basis: 'fired' | 'wet', shrinkage: number): number {
  return basis === 'fired' && shrinkage > 0 && shrinkage < 1 ? 1 / (1 - shrinkage) : 1;
}

/** Why a made solid is in doubt, in words (the wall's reasons, then the print check's and the parting's), or ''. */
export function madeDoubt(solid: Pick<MadeSolid, 'why' | 'problems'>): string {
  const words = [doubtWords(solid.why)];
  if (solid.why & MADE_DOUBT.print) {
    const problems = Object.entries(solid.problems ?? {}).filter(([, n]) => (n ?? 0) > 0).map(([kind]) => PRINT_PROBLEM_TEXT[kind as PrintProblem] ?? kind);
    words.push(`not print ready${problems.length ? `: ${problems.join(', ')}` : ''}`);
  }
  if (solid.why & MADE_DOUBT.parted) words.push('part of its surface is in the other block');
  return words.filter(Boolean).join(', ');
}

/** One piece as it is added: its name, its geometry (about its own middle) and where that middle stands. A section of
 * the mother mould's halves (docs/matrix-mother.md, step 5) has `half` (0 the upper, 1 the lower), `section` of
 * `sections`, and `piece` −1. */
export type KeptPiece = { piece: number; name: string; geometry: THREE.BufferGeometry; position: THREE.Vector3; doubt: string; half?: 0 | 1; section?: number; sections?: number };
/** The set as it is added: the group's name and place, and its pieces. */
/** `size`: the pieces' own, together (as before the mother mould); `whole`: with the mother mould's halves closed round
 * them, where any were added. */
export type KeptSet = { name: string; position: THREE.Vector3; pieces: KeptPiece[]; scale: number; size: THREE.Vector3; whole?: THREE.Vector3;
  /** The pieces for which nothing is added, and why (matrix-make.ts `MadeSolid.failed`); and the mother mould's
   * sections likewise, with their names (−1 their piece). */
  skipped: { piece: number; why: string; name?: string }[] };

const HALVES = ['upper', 'lower'];
/** A section of the mother mould's halves, by name: "Mother upper", or "Mother lower 2 of 3" where the half is in
 * sections (docs/matrix-mother.md, step 5). */
export function sectionName(section: Pick<MadeSection, 'half' | 'section' | 'sections'>): string {
  return `Mother ${HALVES[section.half]}${section.sections > 1 ? ` ${section.section + 1} of ${section.sections}` : ''}`;
}
/** Why a section of the mother mould is in doubt, in words: it holds pieces that are not all certain (striped pale on
 * screen), or it did not pass the print check; ''. */
export function sectionDoubt(section: Pick<MadeSection, 'passes' | 'problems'>, doubt: boolean): string {
  const words: string[] = [];
  if (doubt) words.push('the pieces it holds are not all certain');
  if (!section.passes) {
    const problems = Object.entries(section.problems ?? {}).filter(([, n]) => (n ?? 0) > 0).map(([kind]) => PRINT_PROBLEM_TEXT[kind as PrintProblem] ?? kind);
    words.push(`not print ready${problems.length ? `: ${problems.join(', ')}` : ''}`);
  }
  return words.join(', ');
}

/** The words a set's group is named by after the form's name, as `keptSet` names it. */
const SET_WORDS = /^(blocks|pieces with backs(?: and mother mould)?)(?: ([1-9]\d*))?$/;
/** Which of `form`'s sets a group's name says it is: its words ("blocks", "pieces with backs" or "pieces with backs and
 * mother mould") and its number among those of its name (1 for the first, unnumbered: "Bust · blocks"; 2 for "Bust ·
 * blocks 2"); null for any other name (another form's set, a piece, the form itself). */
export function keptNamed(name: string, form: string): { words: string; number: number } | null {
  const head = `${form} · `;
  const match = name.startsWith(head) ? SET_WORDS.exec(name.slice(head.length)) : null;
  return match ? { words: match[1], number: match[2] ? Number(match[2]) : 1 } : null;
}
/** A group already in the scene, as Make blocks finds it before adding a set: its name, and the box (in the scene) of
 * what it holds where it stands now; an empty box where it holds no pieces (all deleted, the group kept), which is in
 * no one's way but still numbers the new set. */
export type KeptBefore = { name: string; bounds: THREE.Box3 };

/** The set Make blocks adds (see the file's head). `form`: the form's name; `formBounds`: where the form stands (the
 * set goes beside it); `gap`: how far clear of it, in the scene's units; `scale`: `mouldScale`'s. `before`: the groups
 * already in the scene; those that are sets made from this form (`keptNamed`) put the new set past each of them that
 * stands in its way, clear of it by the same gap (pick 44), and number it among those of its name. The geometry is
 * the solids' own, flat (a normal a triangle); nothing is shared with the answer. With the mother mould's halves
 * (`made.mother`, the Mother tick: docs/matrix-mother.md, step 5), each section is added after the pieces, the set
 * scaled and placed as a whole, so the halves stand closed round the pieces' backs as on screen. */
export function keptSet(made: Extract<MatrixMade, { solids: MadeSolid[] }>, form: string, formBounds: THREE.Box3, gap: number, scale: number,
  before: KeptBefore[] = []): KeptSet {
  // (A piece with no solid adds nothing: no empty object, no raw mesh. It is said instead.)
  const solids = made.solids.filter(solid => !solid.failed && solid.triangles > 0);
  const skipped: KeptSet['skipped'] = made.solids.filter(solid => !solids.includes(solid)).map(solid => ({ piece: solid.piece, why: solid.failed || 'nothing of it was meshed' }));
  // (Likewise a section of the mother mould Mesh Master could not take.)
  const mother = made.mother && 'sections' in made.mother ? made.mother : null;
  const sections = mother ? mother.sections.filter(section => !section.failed && section.triangles > 0) : [];
  if (mother) for (const section of mother.sections) if (!sections.includes(section)) skipped.push({ piece: -1, name: sectionName(section), why: section.failed || 'it has no triangles' });
  // (The answer's own arrays, not copies: the geometry is built round them and moves them, so the set takes them over.
  // The page makes one set from an answer, and keeps nothing else of it.)
  const geometries = [...solids, ...sections].map(solid => {
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(solid.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(solid.index, 1));
    return geometry;
  });
  // Scaled to the mould's size about the set's middle (so the pieces still fit together), then moved beside the form.
  // (The pieces' own size is the set's `size`, as without the halves; the halves' and pieces' together is `whole`.)
  const all = new THREE.Box3(), own = new THREE.Box3();
  geometries.forEach((geometry, n) => { geometry.computeBoundingBox(); all.union(geometry.boundingBox!); if (n < solids.length) own.union(geometry.boundingBox!); });
  const middle = all.getCenter(new THREE.Vector3()), whole = all.getSize(new THREE.Vector3()).multiplyScalar(scale);
  const size = own.isEmpty() ? whole.clone() : own.getSize(new THREE.Vector3()).multiplyScalar(scale);
  // (Beside the form, where the first set always went. Pressed again, past each set already made from it that stands in
  // the way there, as it stands now: clear of it by the same gap along x, then checked again against every set, until
  // none is in the way. A set is in the way where it is nearer the new set than the gap every way: its box reaches into
  // the new set's widened by the gap, by more than a hair, a thousandth of the gap, so that a set exactly the gap clear,
  // as each stands from the one before it, only touches. A set standing elsewhere (moved aside, or made from another
  // piece of the same name: a Cup and a Saucer in one "Tea set" group) is not in the way.)
  const sets = before.flatMap(group => { const named = keptNamed(group.name, form); return named ? [{ ...named, bounds: group.bounds }] : []; });
  const formEnd = formBounds.isEmpty() ? middle.x : formBounds.max.x;
  const placed = new THREE.Vector3(formEnd + gap + whole.x / 2, middle.y, middle.z);
  const hair = gap / 1000, reach = whole.clone().multiplyScalar(.5).addScalar(gap - hair);
  const past = (box: THREE.Box3) => box.max.x + gap + whole.x / 2;
  // (Each move goes further along than the hair and past the set met, which is then behind it for good: so each set is
  // stepped past once at most. A group that holds no pieces, its box empty, is in no one's way.)
  const inWay = (box: THREE.Box3) => !box.isEmpty() && placed.x < past(box) - hair && box.min.x < placed.x + reach.x
    && box.max.y > placed.y - reach.y && box.min.y < placed.y + reach.y && box.max.z > placed.z - reach.z && box.min.z < placed.z + reach.z;
  for (let met = sets.find(set => inWay(set.bounds)); met; met = sets.find(set => inWay(set.bounds))) placed.x = past(met.bounds);
  const place = (geometry: THREE.BufferGeometry) => {
    geometry.translate(-middle.x, -middle.y, -middle.z);
    geometry.scale(scale, scale, scale);
    geometry.translate(placed.x, placed.y, placed.z);
    // (Each piece about its own middle, which is where its object stands: as Make Panels' pieces.)
    geometry.computeBoundingBox();
    const own = geometry.boundingBox!.getCenter(new THREE.Vector3());
    geometry.translate(-own.x, -own.y, -own.z);
    // (Flat, as the Hollower's baked mesh and an STL hold it: corners apart, a normal a triangle.)
    const flat = geometry.toNonIndexed();
    geometry.dispose();
    flat.computeVertexNormals(); flat.computeBoundingBox(); flat.computeBoundingSphere();
    return { geometry: flat, position: own };
  };
  const pieces: KeptPiece[] = solids.map((solid, n) => {
    const doubt = madeDoubt(solid);
    return { piece: solid.piece, name: `Piece ${solid.piece + 1}${doubt ? ` (in doubt: ${doubt})` : ''}`, ...place(geometries[n]), doubt };
  });
  sections.forEach((section, n) => {
    const doubt = sectionDoubt(section, !!mother?.doubt);
    pieces.push({ piece: -1, half: section.half, section: section.section, sections: section.sections, name: `${sectionName(section)}${doubt ? ` (in doubt: ${doubt})` : ''}`, ...place(geometries[solids.length + n]), doubt });
  });
  // (Named by what is added: "and mother mould" only where some section of it is. The first set of its name has the
  // name alone; a later one the number past the highest of its name: "Bust · blocks 2".)
  const words = made.kind === 'blocks' ? 'blocks' : sections.length ? 'pieces with backs and mother mould' : 'pieces with backs';
  const number = sets.reduce((most, set) => set.words === words ? Math.max(most, set.number) : most, 0) + 1;
  return { name: `${form} · ${words}${number > 1 ? ` ${number}` : ''}`, position: placed, pieces, scale, size,
    ...(sections.length ? { whole } : {}), skipped };
}

/** What adding a set needs of the page: one undo step round it (`begin`, `commit`), a group, and each piece as an
 * object under it (main.ts registers them as it registers any object). Returns the group and the pieces' objects. */
export type KeptHost<T> = {
  begin(): void;
  group(name: string, position: THREE.Vector3): T;
  piece(piece: KeptPiece, group: T, name: string): T;
  commit(): void;
};

/** Adds the set in one undo step: the group, then each piece under it, named "<group> · Piece 1" and so on (so a
 * second set never shares a name with the first). */
export function addKept<T extends { name: string }>(set: KeptSet, host: KeptHost<T>): { group: T; pieces: T[] } {
  host.begin();
  try {
    const group = host.group(set.name, set.position);
    const pieces = set.pieces.map(piece => host.piece(piece, group, `${group.name} · ${piece.name}`));
    return { group, pieces };
  } finally { host.commit(); }
}

/** The line Make blocks reports when done: what was made, its size, the time, and any doubt. */
export function keptSaid(set: KeptSet, made: Extract<MatrixMade, { solids: MadeSolid[] }>, units: string, seconds: number): string {
  const whole = (value: number) => (Math.round(value * 10) / 10).toLocaleString('en-GB');
  const mother = made.mother && 'sections' in made.mother ? made.mother : null;
  const triangles = made.solids.reduce((sum, solid) => sum + solid.triangles, 0) + (mother?.sections.reduce((sum, section) => sum + (section.failed ? 0 : section.triangles), 0) ?? 0);
  // (The pieces alone here; the mother mould's sections have a part of their own, after.)
  const kept = set.pieces.filter(piece => piece.half === undefined), skipped = set.skipped.filter(each => each.piece >= 0);
  const doubted = kept.filter(piece => piece.doubt);
  const print = made.solids.filter(solid => !solid.passes && !solid.failed).map(solid => solid.piece + 1);
  const listed = (numbers: number[]) => numbers.length === 1 ? `piece ${numbers[0]}` : `pieces ${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`;
  return `Make blocks · ${set.name}: ${kept.length} ${made.kind === 'blocks' ? (kept.length === 1 ? 'block' : 'blocks') : (kept.length === 1 ? 'piece' : 'pieces')}, ${whole(set.size.x)} × ${whole(set.size.y)} × ${whole(set.size.z)} ${units} together`
    + `${set.scale !== 1 ? ` (the mould's size: ×${set.scale.toFixed(4)} for the clay's shrinkage)` : ''}, ${triangles.toLocaleString('en-GB')} triangles, in ${seconds.toFixed(1)} s`
    + ` · ${print.length ? `${listed(print)} did not pass the print check` : `each ${skipped.length ? 'one added ' : ''}passes the print check`}`
    + `${doubted.length ? ` · ${listed(doubted.map(piece => piece.piece + 1))} in doubt (said in ${doubted.length === 1 ? 'its name' : 'their names'})` : ''}`
    + `${made.lugs ? ` · each block with its ${made.lugs} clamp lugs` : ''}`
    + `${made.coarser && made.coarser > 1.001 ? ` · made ${Math.round((made.coarser - 1) * 100)}% coarser than Detail asks, to stay within what the mesher takes in one go${made.lugs ? ' (the lugs widen each block\'s box)' : ''}` : ''}`
    + skipped.map(each => ` · nothing added for piece ${each.piece + 1}: ${each.why}`).join('')
    + motherKeptSaid(set, made, units)
    + ' · the seam faces are plain (no joggle or land yet) · the form is as it was; Undo takes them away';
}

/** The mother mould's part of Make blocks' line (docs/matrix-mother.md, step 5): how each half was kept, whether each
 * section passes the print check, any that does not fit the printer as it prints (cavity up, at the mould's size), and
 * any for which nothing was added; or why there is none. '' where it was not asked (the Mother tick off, or two
 * blocks). */
export function motherKeptSaid(set: KeptSet, made: Extract<MatrixMade, { solids: MadeSolid[] }>, units = 'mm'): string {
  const mother = made.mother;
  if (!mother) return '';
  if ('none' in mother) return ` · no mother mould: ${mother.none}`;
  const named = (list: string[]) => list.length < 2 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
  const halves = [0, 1].map(half => {
    const count = mother.sections.filter(section => section.half === half).length;
    return `the ${HALVES[half]} half ${count > 1 ? `in ${count} sections` : 'whole'}`;
  });
  const added = mother.sections.filter(section => !section.failed && section.triangles > 0);
  const failing = added.filter(section => !section.passes).map(sectionName), cleaned = added.filter(section => section.cleaned).length;
  const unfit = added.filter(section => !motherPoseFit(section.turns, section.tall, mother.unit, set.scale).fits).map(sectionName);
  const left = set.skipped.filter(each => each.piece < 0);
  // (Nothing of it added: said, with why, and nothing said of how it prints.)
  if (!added.length) return ` · nothing of the mother mould was added${left.length ? `: ${left.map(each => `${each.name}: ${each.why}`).join('; ')}` : ''}`;
  const together = set.whole ? ` (${[set.whole.x, set.whole.y, set.whole.z].map(value => (Math.round(value * 10) / 10).toLocaleString('en-GB')).join(' × ')} ${units} with the pieces in it)` : '';
  return ` · with the mother mould${together}: ${halves.join(', ')}, ${failing.length ? `${named(failing)} did not pass the print check` : `each ${left.length ? 'section added ' : 'section '}passes the print check`}`
    + `${cleaned ? ` (Mesh Master's cleaning took sliver triangles out of ${cleaned === 1 ? 'one of them' : `${cleaned} of them`})` : ''}`
    + `${mother.doubt ? ' (the pieces it holds are not all certain: said in its names)' : ''}`
    + `${unfit.length ? ` · ${named(unfit)} ${unfit.length === 1 ? 'does' : 'do'} not fit the printer's ${PRINTER_MM.join(' × ')} mm as ${unfit.length === 1 ? 'it prints' : 'they print'}` : ''}`
    + left.map(each => ` · nothing added for ${each.name}: ${each.why}`).join('')
    + ' · each half prints cavity up, on the flat foot on its outside';
}

/** Adds the set as `addKept` does, but only once nothing else is under way (`busy`: a drag, a stroke, a tool, an edit
 * whose undo step is open): never in the middle of one, where it would join its undo step. It waits (`wait`, a frame
 * or so at a time) for at most `patience` milliseconds; still busy then, or `stale` (the form changed meanwhile, so the
 * set is not the blocks on show; or, as words, whatever else changed meanwhile), it adds nothing and says why. */
export async function addKeptWhenFree<T extends { name: string }>(set: KeptSet, host: KeptHost<T> & { busy(): boolean; stale(): boolean | string; wait(): Promise<void> },
  patience = 120_000, now: () => number = () => performance.now()): Promise<{ group: T; pieces: T[] } | { refused: string }> {
  const started = now();
  while (host.busy()) {
    if (now() - started > patience) return { refused: 'something else was still under way, so nothing was added: press Make blocks again' };
    await host.wait();
  }
  const stale = host.stale();
  if (typeof stale === 'string' && stale) return { refused: `${stale} while the blocks waited to be added, so nothing was added: press Make blocks again` };
  if (stale) return { refused: 'the form changed while the blocks waited to be added, so nothing was added: press Make blocks again' };
  // (Nothing can come between this check and the add: the add is one step, here and now.)
  return addKept(set, host);
}
