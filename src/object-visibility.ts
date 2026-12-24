import type { Mesh } from 'three';
import { cageAwaited, cageFailure, cageMayWait, cagesSettled, cagesTaken, cageTroubled, cageWaiting, type CageLeftOut } from './cage-volumes';
import { isCage } from './grid-shape';
import { parentOf, withDescendants } from './hierarchy';
import { instanceModels, instanceShows, isInstance, resolveInstanceSources } from './instances';
import { scatterSurface } from './scatter';
import { isSDFOperator, sdfAssemblies, sdfAssemblyReaches, sdfScopeGroups, sdfScopeReaches } from './sdf-scope';

// Parent IDs define the modeling hierarchy; Three.js meshes themselves remain
// direct scene children. Visibility therefore follows that hierarchy explicitly.
// (A Cage waiting for its grid is not shown either: isObjectHidden.)
export function isObjectVisible(object: Mesh, objects: Mesh[]): boolean {
  if (object.userData.isolatedOut === true) return false;
  const visited = new Set<Mesh>();
  for (let current: Mesh | null = object; current; current = parentOf(current, objects)) {
    if (visited.has(current) || current.userData.hidden === true) return false;
    visited.add(current);
  }
  return !cageWaiting(object);
}

// Whether the object's own eye, or an ancestor's, is closed. Hidden, an
// object takes no part in the scene: an SDF neither adds to a form nor cuts
// one (sdf.ts). Isolation is only a way of looking: a cutter isolated out
// of view still cuts what is shown. A Cage whose grid has not come takes no
// part yet either (cage-volumes.ts), and while no eye is closed over it,
// its grid is asked for.
export function isObjectHidden(object: Mesh, objects: Mesh[]): boolean {
  return eyeClosed(object, objects) || cageWaiting(object);
}
/** Whether the object's own eye, or an ancestor's, is closed: hidden, whatever becomes of a Cage's grid (a Cage still
 * being made is not, though it takes no part yet; an export counts it as shown, to wait for it: export-selection.ts
 * exportCages). It asks for nothing (Stats' Cages line reads it, and the Inspector's Detail, cage-detail.ts). */
export function eyeClosed(object: Mesh, objects: Mesh[]): boolean {
  const visited = new Set<Mesh>();
  for (let current: Mesh | null = object; current && !visited.has(current); current = parentOf(current, objects)) {
    if (current.userData.hidden === true) return true;
    visited.add(current);
  }
  return false;
}

/** What an export waits for before it looks at the scene: the grids of `cages`, the Cages that take part in what it
 * writes once theirs have come (cagesTakingPart; by default every Cage among `objects` with no eye closed over it), those
 * not asked for asked for (cage-volumes.ts cagesSettled). Nothing, and no wait, where there is no such Cage. Each whose
 * form could not be made is returned, by its name, with why. */
export function cagesComing(objects: Mesh[], cages: readonly Mesh[] = objects.filter(object => isCage(object) && !eyeClosed(object, objects))): Promise<CageLeftOut[]> | undefined {
  return cages.length ? cagesSettled(cages) : undefined;
}

/** The Cages that take part in what an export or bake writes, `written` (the shapes it writes, as export-selection.ts
 * exportCages works them out, a Cage still being made counted as shown): those among them, whatever their eye says (a
 * hidden one an instance copies is written for it), and those with no eye closed over them that cut one of them: set to
 * Subtract or Intersect, or held in a group that is, where their cut reaches it by the scope rules the mesher keeps
 * (sdf-scope.ts: a grouped cutter cuts only its own branch; as the Slice judges a Cage that would cut what it takes,
 * sdf-slice.ts cutsComing, and Bake SDF a cut it takes, main-bake.ts cutsTaken). The export waits for these, and names
 * those whose forms could not be made; not a Cage that has no part in what it writes (stage 1 waited for every Cage on
 * show, and named any left with no form: a line of 330 characters for a Cage 250 mm away, the final review of 20
 * December). `isSDF`: sdf.ts's, handed in (sdf.ts asks this file what is hidden). */
export function cagesTakingPart(written: readonly Mesh[], objects: Mesh[], isSDF: (mesh: Mesh) => boolean): Mesh[] {
  const among = new Set(written.filter(isCage));
  const cutters = objects.filter(object => isCage(object) && !among.has(object) && !eyeClosed(object, objects));
  if (!cutters.length || !written.length) return [...among];
  const models = objects.filter(isSDF), held = sdfAssemblies(models, objects), paths = sdfScopeGroups(models, objects);
  return [...among, ...cutters.filter(cage => {
    const assembly = held.get(cage)?.[0];
    if (!assembly && !isSDFOperator(cage)) return false;
    return written.some(shape => assembly ? sdfAssemblyReaches(assembly.scope, paths.get(shape)) : sdfScopeReaches(paths.get(cage), paths.get(shape)));
  })];
}

/** A Cage on show with no form to show (cage-volumes.ts): 'coming' while its form is still being made (or is to be
 * asked for again after the helper's trouble: cageTroubled, said so by formsComingSaid), 'failed' where it could not be
 * made; '' for any other object, and for a
 * Cage with an eye closed over it, which is hidden as any shape is. Such a Cage takes no part, but it is not hidden: it
 * is never said to be, nor is anyone told to show it. (Its eye is looked at first: a hidden Cage's grid is not asked for.) */
export function cageFormless(object: Mesh, objects: Mesh[]): '' | 'coming' | 'failed' {
  return isCage(object) && !eyeClosed(object, objects) ? wantingForm(object) : '';
}
/** cageFormless, whatever the Cage's eye says: of one that a linked copy on show shows. */
function wantingForm(object: Mesh): '' | 'coming' | 'failed' {
  return !cageWaiting(object) ? '' : cageFailure(object) === undefined ? 'coming' : 'failed';
}
/** The Cages with no form to show among `shapes`, each with which (cageFormless), and those among what the linked copies
 * on show among them show (instances.ts instanceModels), whatever the eyes of those say: a copy shows them all the same.
 * No copy is followed where every Cage of the scene has its form, and those that show the same but once. */
export function cagesFormless(shapes: readonly Mesh[], objects: Mesh[]): Map<Mesh, 'coming' | 'failed'> {
  const found = new Map<Mesh, 'coming' | 'failed'>(), followed = new Set<string>();
  const note = (cage: Mesh, why: '' | 'coming' | 'failed') => { if (why) found.set(cage, why); };
  for (const shape of shapes) note(shape, cageFormless(shape, objects));
  const copies = objects.some(cageMayWait) ? shapes.filter(shape => isInstance(shape) && !eyeClosed(shape, objects)) : [], links = copies.length ? resolveInstanceSources(objects) : undefined;
  for (const copy of copies) {
    const shows = instanceShows(copy, links!);
    if (followed.has(shows)) continue;
    followed.add(shows); for (const model of instanceModels(copy, objects, links)) note(model, wantingForm(model));
  }
  return found;
}

/** A Cage with no grid made for it yet, nor refused, whatever its eye says (cage-volumes.ts): it has no box, so what a cut
 * would reach of it nobody can tell, nor whether a fillet with it may grow. Hidden by its eye, it takes no part now, but
 * shown again it does. (Looked at, its grid is asked for, if nobody has asked.) */
export function cageUnmade(object: Mesh): boolean {
  return cageWaiting(object) && cageFailure(object) === undefined;
}

/** A Cage whose grid the cage engine refused (cage-volumes.ts cageFailure), whatever its eye says: it has no form to
 * give, shown or not, until its record changes. */
export function cageRefused(object: Mesh): boolean {
  return isCage(object) && cageFailure(object) !== undefined;
}

/** Cages whose forms are still being made (cageFormless), said by name: "Cage 1's form is still being made". Those the
 * cage helper could not make when last asked (cage-volumes.ts cageTroubled) are said so: "the cage helper could not make
 * Cage 1's form just now". */
export function formsComingSaid(cages: readonly Mesh[]): string {
  const troubled = cages.filter(cageTroubled), coming = cages.filter(cage => !troubled.includes(cage));
  return [coming.length ? `${formsOf(coming)} ${coming.length === 1 ? 'is' : 'are'} still being made` : '',
    troubled.length ? `the cage helper could not make ${formsOf(troubled)} just now` : ''].filter(Boolean).join(', and ');
}
/** Names, two at most, then how many more (as Bake SDF lists what it bakes): "Cage 1", "Cage 1 and Cage 2", "Cage 1
 * and 2 more". A line that named every Cage ran past what the footer shows (about 190 characters). */
const namesOf = (names: readonly string[]) => names.length <= 2 ? names.join(' and ') : `${names[0]} and ${names.length - 1} more`;
/** The forms of `some` Cages, by name: "Cage 1's form", "the forms of Cage 1 and Cage 2", "the forms of Cage 1 and 2
 * more". */
const formsOf = (some: readonly Mesh[]) => some.length === 1 ? `${some[0].name}'s form` : `the forms of ${namesOf(some.map(cage => cage.name))}`;

/** What an export says while it waits for the Cages' forms (cagesComing's Cages, or `cages`): those whose own grids are
 * still to come (cage-volumes.ts cageAwaited), by name, "Cage 1's form", "the forms of Cage 1 and Cage 2"; '' where
 * none is, and the wait ends at once. */
export function formsAwaited(objects: Mesh[], cages: readonly Mesh[] = objects.filter(object => isCage(object) && !eyeClosed(object, objects))): string {
  const awaited = cages.filter(cageAwaited);
  return awaited.length ? formsOf(awaited) : '';
}
/** What Shell and Matrix say where none of `shapes`, those that would make a form, is on show and some are Cages with no
 * form (cageFormless: on show, no eye closed over them): those still being made, by name (formsComingSaid), and when to
 * try `again`, if given ("Cage 1's form is still being made (Shell again in a moment)"); or else those whose forms could
 * not be made ("Cage 1's form could not be made, and a shape with no form takes no part"). Never that such a Cage is
 * hidden: both said so, and to show it, as isObjectHidden counts it until its grid has come. Then, where one at least of
 * `among` (by default `shapes`) is hidden by its eye, `hidden`, what the caller says of those ("...; the other SDF
 * shapes are hidden (show them, or select them)"): with the Cage's words alone, a hidden Ball went unsaid, and the Shell
 * made once the Cage came held the Cage alone, unexplained (the review of item E, 20 December). '' where there is no
 * such Cage. Of a linked copy among `shapes` what it shows is looked at, though that be hidden (cagesFormless): Drop to
 * Floor said of the copy of a hidden Cage that "the selection shows no surface", and Contour that "a shape wholly inside
 * another has none" (the last look at pull request #14, 24 December). */
export function formlessSaid(shapes: readonly Mesh[], objects: Mesh[], again = '', hidden = '', among: readonly Mesh[] = shapes): string {
  const formless = [...cagesFormless(shapes, objects)], without = (which: string) => formless.filter(([, why]) => why === which).map(([cage]) => cage);
  const coming = without('coming'), failed = coming.length ? [] : without('failed');
  const said = coming.length ? `${formsComingSaid(coming)}${again ? ` (${again} ${formsComingWhen(coming)})` : ''}`
    : failed.length ? `${formsOf(failed)} could not be made, and a shape with no form takes no part` : '';
  return said && hidden && among.some(shape => eyeClosed(shape, objects)) ? `${said}; ${hidden}` : said;
}
/** When to try again after formsComingSaid: "in a moment" while each form is only being made; "later" once the cage
 * helper could not make one, which is asked for again after a wait (a second at first, up to a minute) and may not come
 * then either. */
export function formsComingWhen(cages: readonly Mesh[]): string {
  return cages.some(cageTroubled) ? 'later' : 'in a moment';
}

/** cagesComing's wait, which Escape stops (main-arrange.ts, by main-bake.ts cancelBake): `job` stands for it while it
 * lasts. Stopped, it fails as a stopped export or bake fails (an AbortError), and what waited does nothing more. Each
 * command says the stop in its own line ("Slice cancelled · Original objects preserved", "Bake SDF cancelled · nothing
 * changed", "Drop to Floor cancelled · nothing changed"), and a panel closes, so the reason given here is shown
 * nowhere. It is worded to be true of one Cage as of several all the same: it read "the Cages' forms" of one Cage too,
 * and the surface commands showed it. */
export async function cagesAwaited(coming: Promise<CageLeftOut[]>, job: { stop?: () => void }): Promise<CageLeftOut[]> {
  try {
    return await Promise.race([coming, new Promise<never>((_resolve, reject) => {
      job.stop = () => reject(Object.assign(new Error('Stopped while waiting for a Cage\'s form'), { name: 'AbortError' }));
    })]);
  } finally { job.stop = undefined; }
}

/** Before a command reads the surfaces of `targets` (main.ts withCurrentGeometry: Drop to Floor, Align, Center pivot,
 * Contour, Emboss, a modifier fitted): the Cages among them with no eye closed over them whose newest grids are still to
 * come (cage-volumes.ts cageAwaited: points just moved, a Detail just chosen) are waited for first, as an export waits
 * for its own, `waiting` told what for ("Cage 1's form"). The surfaces were meshed from the grid each still showed, and
 * Drop to Floor put a Cage whose lowest points had just moved 10 mm down 9.2 mm below the workplane once its grid came
 * (the final review of 22 December, in Node; 0.2 mm off in the test browser, where a drag's previews follow the hand).
 * So are the Cages that a linked copy among the targets shows (an instance, no eye closed over it: instances.ts
 * instanceModels, its source, a picked group's shapes, through copies of copies), whatever their own eyes say: a copy on
 * show shows a hidden original. The copy of such a Cage was put down as low, with nothing said (the fifth round's check,
 * 22 December). And the Cages that the targets' surfaces hang on (the review of the joined branch, 24 December): the one
 * a Scatter among them covers, or a piece's Scatter, on whose surface the copies lie (120 pieces over a Cage just widened
 * were outlined 32 mm across for 38), and those that cut a target, as an export waits for them (cagesTakingPart: a ball
 * cut by a Cage just moved went down 0.5 to 0.8 mm off). What a linked copy among the targets shows is looked at for
 * those too: a copy of a Scatter's piece, or of a group that holds the Scatter, was read by the form the Cage beneath
 * showed before (the review of those mends, the same day). No other Cage is waited for: not one that is no target,
 * though it blends with one or touches it (0.04 to 0.4 mm), nor one hidden, nor the one a hidden copy shows; their grids
 * are not asked for here.
 * `signal` stops the wait (Escape): null then, and the command says that it was cancelled. Those the cage helper could
 * not make just now are taken as drawn, and those whose level could not be made at the level they went back to: what to
 * say of them after what the command says ("Cage 1 is taken as drawn: its newest form could not be made just now (why)"),
 * '' where none is, is asked for as the command runs, and is true of that moment (cage-volumes.ts cagesTaken). */
export async function cagesBeforeCommand(targets: readonly Mesh[], objects: Mesh[], signal: AbortSignal, waiting: (awaited: string) => void): Promise<(() => string) | null> {
  // (No Cage of the scene has a form still to come: nothing to wait for, whatever the copies show. Looked at before any
  // copy is followed: with 3,000 copies in a scene without a Cage that took 2.3 s, as long again as the display's own walk.)
  if (!objects.some(mesh => isCage(mesh) && cageAwaited(mesh))) return () => '';
  let links: ReturnType<typeof resolveInstanceSources> | undefined;
  const shownBy = (mesh: Mesh) => isInstance(mesh) ? instanceModels(mesh, objects, links ??= resolveInstanceSources(objects)) : [mesh];
  const read = new Set([...new Set(targets)].filter(mesh => !eyeClosed(mesh, objects)).flatMap(shownBy));
  // (What a Scatter covers, whatever its eye says: it is seldom a target itself. Each Scatter once, whichever of its
  // pieces are read.)
  const scatters = new Set([...read].map(mesh => mesh.userData.kind === 'scatter' ? mesh : parentOf(mesh, objects)));
  for (const scatter of scatters) {
    const surface = scatter?.userData.kind === 'scatter' ? scatterSurface(scatter, objects) : null;
    if (surface) for (const mesh of shownBy(surface)) read.add(mesh);
  }
  const isShape = (mesh: Mesh) => String(mesh.userData.kind).startsWith('sdf-');
  const taking = cagesTakingPart([...read].filter(isShape), objects, isShape), taken = cagesTaken(taking), cages = taking.filter(cageAwaited);
  if (cages.length) {
    waiting(formsOf(cages));
    const job: { stop?: () => void } = {}, stop = () => job.stop?.(), coming = cagesAwaited(cagesSettled(cages), job);
    signal.addEventListener('abort', stop);
    if (signal.aborted) stop();
    try { await coming; } catch (error) {
      if ((error as Error)?.name !== 'AbortError') throw error;
      return null;
    } finally { signal.removeEventListener('abort', stop); }
  }
  return () => cagesLeftOut(taken(), 'taken');
}

/** What an export says of the Cages it left out (`left`, cagesComing's): each by its name, two at most, then how many
 * more, and why, each reason once: "Cage 1 was left out: its form could not be made (why)", "Cage 1 and Cage 1 · other
 * side were left out: their forms could not be made (why)". Then, where something was written (`done`: "written",
 * "baked", "meshed"), those taken as drawn, their newest forms not made just now (CageLeftOut `drawn`): "Cage 1 is
 * written as drawn: its newest form could not be made just now (why)"; and those whose level went back meanwhile (`back`):
 * "Cage 1 is written at Balanced: Extra fine could not be made (why)". Without `done` (nothing was written: a refusal, a
 * failure), those are not said. Nothing where none was. (Two reasons that are not sentences are parted by a semicolon:
 * "... perhaps for want of memory its grid would hold ..." was one sentence made of two.) */
export function cagesLeftOut(left: readonly CageLeftOut[], done = ''): string {
  const out = left.filter(({ drawn, back }) => !drawn && !back), drawn = done ? left.filter(({ drawn }) => drawn) : [];
  const back = done ? left.filter(({ back }) => back) : [], levels = new Set(back.map(cage => cage.back!.now)), chosen = new Set(back.map(cage => cage.back!.chosen));
  const why = (some: readonly CageLeftOut[]) => [...new Set(some.map(({ reason }) => reason).filter(Boolean))].reduce((said, reason) =>
    !said ? reason : said.endsWith('.') && /^[A-Z]/.test(reason) ? `${said} ${reason}` : `${said.replace(/\.$/, '')}; ${reason}`, '');
  const names = (some: readonly CageLeftOut[]) => namesOf(some.map(({ name }) => name));
  return [
    !out.length ? '' : out.length === 1 ? `${out[0].name} was left out: its form could not be made (${why(out)})`
      : `${names(out)} were left out: their forms could not be made (${why(out)})`,
    !drawn.length ? '' : drawn.length === 1 ? `${drawn[0].name} is ${done} as drawn: its newest form could not be made just now (${why(drawn)})`
      : `${names(drawn)} are ${done} as drawn: their newest forms could not be made just now (${why(drawn)})`,
    !back.length ? '' : `${names(back)} ${back.length === 1 ? 'is' : 'are'} ${done} at ${levels.size === 1 ? [...levels][0] : 'the levels they had'}: ${
      [...chosen].join(' or ')} could not be made${why(back) ? ` (${why(back)})` : ''}`,
  ].filter(Boolean).join(' · ');
}

function setHidden(object: Mesh, hidden: boolean): boolean {
  if ((object.userData.hidden === true) === hidden) return false;
  object.userData.hidden = hidden; return true;
}

// A hide or show asked for is the object's own state again: Exit Isolate
// keeps it, though isolation had shown the object (shownByIsolation, below).
export function setObjectsHidden(objects: Mesh[], hidden: boolean): number {
  let changed = 0;
  for (const object of new Set(objects)) {
    delete object.userData.shownByIsolation;
    if (setHidden(object, hidden)) changed++;
  }
  return changed;
}

// Revealing a row also reveals its ancestors, without changing descendants'
// own hide flags. A deliberately hidden child stays hidden when its parent shows.
export function showObjects(targets: Mesh[], objects: Mesh[]): number {
  const live = new Set(objects), selected = targets.filter(object => live.has(object));
  const reveal = new Set<Mesh>(), changed = new Set<Mesh>();
  for (const object of selected) {
    for (let current: Mesh | null = object; current && !reveal.has(current); current = parentOf(current, objects)) reveal.add(current);
  }
  for (const object of reveal) if (setObjectsHidden([object], false)) changed.add(object);
  for (const object of withDescendants(selected, objects)) if (object.userData.isolatedOut === true) {
    object.userData.isolatedOut = false; changed.add(object);
  }
  return changed.size;
}

// The group of a bake's originals, hidden (main-bake.ts stowForm), that `object` is or is in, at any depth (the
// outermost such), or null.
function putByIn(object: Mesh, objects: Mesh[]): Mesh | null {
  let found: Mesh | null = null;
  for (let at: Mesh | null = object; at; at = parentOf(at, objects)) if (at.userData.bakeOriginals === true && at.userData.hidden === true) found = at;
  return found;
}
/** Why Isolate does nothing for `selected` (null: it isolates): all of it is a bake's hidden originals, or in them,
 * which stay hidden however they are isolated (isolateSelection), so that all else went out of view and the view was
 * left empty, unsaid (the third review of 19 December). */
export function isolateRefusal(selected: Mesh[], objects: Mesh[]): string | null {
  const live = new Set(objects), targets = selected.filter(object => live.has(object)), groups = targets.map(object => putByIn(object, objects));
  if (!targets.length || groups.some(group => !group)) return null;
  const names = targets.map(object => object.name), all = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  const one = new Set(groups).size === 1 ? groups[0]! : null, inside = !targets.some(object => groups.includes(object));
  const said = targets.length === 1 && !inside ? `${all} is a bake's hidden originals`
    : one && inside ? `${all} ${targets.length > 1 ? 'are' : 'is'} in ${one.name}, a bake's hidden originals` : `${all} are a bake's hidden originals, or in them`;
  return `Not isolated: ${said} · Show ${targets.length > 1 ? 'them' : 'it'} first`;
}

export function isolateSelection(selected: Mesh[], objects: Mesh[]): number {
  const live = new Set(objects), targets = selected.filter(object => live.has(object));
  if (!targets.length || isolateRefusal(targets, objects)) return 0;
  const included = new Set(withDescendants(targets, objects)), reveal = new Set(included);
  for (const object of included) {
    for (let parent = parentOf(object, objects); parent && !reveal.has(parent); parent = parentOf(parent, objects)) reveal.add(parent);
  }
  const changed = new Set<Mesh>();
  // A bake's originals, hidden (main-bake.ts stowForm), stay so with all they hold, even where they are isolated:
  // shown, they would stand over their baked copy, in the form as well as in view. (Shown again by the owner, they
  // are any group's shapes.)
  const putBy = new Set(withDescendants(objects.filter(object => object.userData.bakeOriginals === true && object.userData.hidden === true), objects));
  // Hidden objects it must show are marked, so Exit Isolate hides them again.
  for (const object of reveal) if (!putBy.has(object) && setHidden(object, false)) { object.userData.shownByIsolation = true; changed.add(object); }
  for (const object of objects) if ((object.userData.isolatedOut === true) !== !included.has(object)) {
    // This mask affects the object's own display only. An ancestor can stay
    // masked while a selected descendant is visible beneath it.
    object.userData.isolatedOut = !included.has(object); changed.add(object);
  }
  return changed.size;
}

export function showAll(objects: Mesh[]): number {
  let changed = 0;
  for (const object of objects) {
    const hidden = setObjectsHidden([object], false);
    if (hidden || object.userData.isolatedOut === true) changed++;
    if (object.userData.isolatedOut === true) object.userData.isolatedOut = false;
  }
  return changed;
}

// Exit Isolate: the scene as it was before isolating. What was hidden stays
// hidden, and what isolation had to show is hidden again; Show All, above,
// reveals everything.
export function exitIsolation(objects: Mesh[]): number {
  let changed = 0;
  for (const object of objects) {
    let touched = false;
    if (object.userData.isolatedOut === true) { object.userData.isolatedOut = false; touched = true; }
    if (object.userData.shownByIsolation === true) { delete object.userData.shownByIsolation; touched = setHidden(object, true) || touched; }
    if (touched) changed++;
  }
  return changed;
}

// Compute a deep hierarchy in linear time without recursive stack growth.
export function applyObjectVisibility(objects: Mesh[]): boolean {
  const byId = new Map(objects.map(object => [object.uuid, object])), visible = new Map<Mesh, boolean>();
  let changed = false;
  for (const object of objects) {
    const path: Mesh[] = [], visiting = new Set<Mesh>();
    let current: Mesh | undefined = object, value = true;
    while (current) {
      if (visible.has(current)) { value = visible.get(current)!; break; }
      if (visiting.has(current) || current.userData.hidden === true) { value = false; break; }
      visiting.add(current); path.push(current); current = byId.get(current.userData.parentId);
    }
    for (const entry of path) visible.set(entry, value);
    // A directly hidden or cyclic starting object may not enter the path.
    if (!visible.has(object)) visible.set(object, value);
  }
  for (const object of objects) {
    const value = visible.get(object)! && object.userData.isolatedOut !== true;
    if (object.visible !== value) { object.visible = value; changed = true; }
  }
  return changed;
}
