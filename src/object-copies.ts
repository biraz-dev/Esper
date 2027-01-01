import type { Mesh } from 'three';
import { parentOf } from './hierarchy';
import { bendTargets } from './sdf-deformation';

// Copies of clipboard-style entries (each holding `userData.sourceId`, the
// uuid of the object it copies) point their parents, lattice and field
// targets, picked instance source and Scatter surface at the copies made with
// them, and are dealt marks of their own where their originals are a Slice's pieces. A copy whose parent was not copied goes to the scene root, unless
// `keepParentsIn` is given and still holds that parent: a duplicate made in
// place (Shift+drag) stays beside its original, so a cutter copied inside a
// group still cuts only there, and a copy under a Symmetry is still mirrored.
// With `entries` (the entry each copy was made from, in the copies' order), it
// returns the copies in the order they are to stand in the scene's list, where
// that is not the order given (`standing`, below); otherwise null.
export function relinkCopies<T extends Mesh>(copies: T[], keepParentsIn?: readonly Mesh[], entries?: readonly Mesh[]): T[] | null {
  const copyOf = (id: unknown) => typeof id === 'string' ? copies.find(mesh => mesh.userData.sourceId === id) : undefined;
  const ids = keepParentsIn ? new Set(keepParentsIn.filter(mesh => !(copies as Mesh[]).includes(mesh)).map(mesh => mesh.uuid)) : null;
  for (const copy of copies) {
    const original = copy.userData.parentId;
    copy.userData.parentId = copyOf(original)?.uuid ?? (ids && typeof original === 'string' && ids.has(original) ? original : null);
    const data = copy.userData.lattice as { targets?: string[] | null } | undefined;
    if (data?.targets) data.targets = data.targets.map(id => copyOf(id)?.uuid ?? id);
    if (copy.userData.fieldTargets) copy.userData.fieldTargets = copy.userData.fieldTargets.map((id: string) => copyOf(id)?.uuid ?? id);
    // (What was drawn on a bent form goes on unbent by the copies of what had bent the form by then, sdf-deformation.ts
    // bentBy. One duplicated beside itself, in the form it was drawn on, is still there with the first ones too.)
    if (copy.userData.unbentBy) copy.userData.unbentBy = copy.userData.unbentBy.flatMap((id: string) => copyOf(id) ? copyOf(original) ? [copyOf(id)!.uuid] : [copyOf(id)!.uuid, id] : [id]);
    // (A Field that moves shapes whole goes on with the copies of those it moved, which stand where it has put them.)
    const field = copy.userData.field as { whole?: { id: string; share: number }[] } | undefined;
    if (field?.whole) field.whole = field.whole.flatMap(member => { const made = copyOf(member.id); return made ? [{ ...member, id: made.uuid }] : []; });
    // An instance pasted with its picked source follows the new copy.
    if (typeof copy.userData.instanceSourceId === 'string')
      copy.userData.instanceSourceId = copyOf(copy.userData.instanceSourceId)?.uuid ?? copy.userData.instanceSourceId;
    if (typeof copy.userData.scatter?.targetId === 'string')
      copy.userData.scatter = { ...copy.userData.scatter, targetId: copyOf(copy.userData.scatter.targetId)?.uuid ?? copy.userData.scatter.targetId };
  }
  // The pieces of a Slice are marked as belonging together (`sliceId`, main-tools.ts), and never blend with each
  // other. Copies of them are pieces of their own: those copied together stay apart from each other, and blend with
  // their originals like any other shape. So each mark among the copies is dealt afresh, one for each: the id of the
  // first copy that carries it. (A piece copied alone carries a mark nothing else has: an ordinary shape.)
  const fresh = new Map<string, string>();
  for (const copy of copies) {
    const mark: unknown = copy.userData.sliceId;
    if (typeof mark !== 'string') continue;
    if (!fresh.has(mark)) fresh.set(mark, copy.uuid);
    copy.userData.sliceId = fresh.get(mark);
  }
  return entries ? standing(copies, entries, keepParentsIn) : null;
}

// A copy is bent as its original is. Lattices and Fields bend an object in the
// order they stand in the scene's list (sdf-deformation.ts scopedModifiers;
// modifiers.ts for a mesh), and the copies of one placing come in the order
// their entries were listed: level by level down the selection's branches
// (main.ts clipboardEntries), not as their originals stand. Of two that bend
// one thing from different levels (a Field in a group, another in a group
// inside it), the copies could stand the other way round: the copy was bent
// in the other order, and its surface was not its original's.
//
// So where two such copies stand otherwise than their originals did (each
// entry tells where its original stood in the scene's list as it was copied:
// `userData.sourcePlace`), the copies' order among themselves is given anew,
// changed as little as puts it right. Every two copied lattices or Fields
// that bend one thing stand as their originals stood, and the copies under
// one parent stay in the order given, which is the order of the Scene list's
// rows: no row moves. A copy waits for those that must stand before it; the
// rest keep their order. Two that are rows of one parent are left to their
// rows: chosen in the other order than they stand, they are rows in the order
// chosen, as ever, and bend in the order the list shows.
// Null where nothing stands otherwise, and where no order puts it right
// without moving a row.
// (`keepParentsIn`: the scene, for a duplicate in place, whose copies can bend
// what was not copied; otherwise the copies alone, which hold all that two
// pasted under different parents can bend together.)
function standing<T extends Mesh>(copies: T[], entries: readonly Mesh[], keepParentsIn?: readonly Mesh[]): T[] | null {
  // Where the original of each copied lattice and Field stood.
  const stood = new Map<Mesh, number>();
  copies.forEach((copy, index) => {
    const place: unknown = entries[index]?.userData.sourcePlace, kind = copy.userData.kind;
    if (typeof place === 'number' && (kind === 'field' || kind === 'lattice' && copy.userData.lattice?.targets !== undefined)) stood.set(copy, place);
  });
  if (stood.size < 2) return null;
  const scene: Mesh[] = keepParentsIn ? [...new Set<Mesh>([...keepParentsIn, ...copies])] : copies;
  // Who is set to bend each object (and so all beneath it).
  const bending = new Map<Mesh, Mesh[]>();
  for (const bender of stood.keys()) for (const target of bendTargets(bender, scene)) bending.set(target, [...(bending.get(target) ?? []), bender]);
  // `after[i]`: the copies that must stand after copy i; `waits[i]`: how many it must stand after.
  const at = new Map<Mesh, number>(copies.map((copy, index) => [copy, index]));
  const after: number[][] = copies.map(() => []), waits = copies.map(() => 0), told = new Set<number>();
  const before = (first: number, second: number) => {
    if (told.has(first * copies.length + second)) return;
    told.add(first * copies.length + second); after[first].push(second); waits[second]++;
  };
  // Every two that bend one thing (each of those set to bend it, with all set to bend it or anything above it), in
  // their originals' order; but for two under one parent, which are that parent's rows.
  let wrong = false;
  for (const [target, set] of bending) {
    const all = new Set<Mesh>(), seen = new Set<Mesh>();
    for (let above: Mesh | null = target; above && !seen.has(above); above = parentOf(above, scene)) { seen.add(above); for (const bender of bending.get(above) ?? []) all.add(bender); }
    for (const one of set) for (const other of all) {
      if (one === other || (one.userData.parentId ?? null) === (other.userData.parentId ?? null)) continue;
      const [first, second] = (stood.get(one)! < stood.get(other)! ? [one, other] : [other, one]).map(bender => at.get(bender)!);
      before(first, second);
      if (first > second) wrong = true;
    }
  }
  if (!wrong) return null;
  // The rows of one parent, in the order given.
  const last = new Map<unknown, number>();
  copies.forEach((copy, index) => {
    const parent = copy.userData.parentId ?? null, earlier = last.get(parent);
    if (earlier !== undefined) before(earlier, index);
    last.set(parent, index);
  });
  // Each in turn, as given, once nothing it must stand after is left; one passed over stands as soon as it can
  // (`freed`: those, the earliest first).
  const order: T[] = [], freed: number[] = [];
  let reached = 0;
  const stand = (index: number) => {
    order.push(copies[index]);
    for (const later of after[index]) if (--waits[later] === 0 && later < reached) {
      const next = freed.findIndex(other => other > later);
      freed.splice(next < 0 ? freed.length : next, 0, later);
    }
  };
  while (freed.length || reached < copies.length) {
    if (freed.length) stand(freed.shift()!);
    else if (waits[reached++] === 0) stand(reached - 1);
  }
  return order.length === copies.length ? order : null;
}

// Isolate's marks (object-visibility.ts: isolatedOut, and shownByIsolation,
// which Exit Isolate hides again) belong to the isolation they were made in.
// Copies taken while one was in progress and placed once it has ended (no
// other object in `scene` carries a mark) are left without them: a copy of
// an object isolated out of view was pasted out of view, the view saying it
// was isolated, and one of an object the isolation had shown was hidden by
// the next Exit Isolate. A copy keeps its own Hide. While an isolation is in
// progress, its marks go with the copies, as they always have.
export function leaveIsolationBehind(copies: Mesh[], scene: readonly Mesh[]) {
  const marked = (mesh: Mesh) => mesh.userData.isolatedOut === true || mesh.userData.shownByIsolation === true;
  const made = new Set(copies);
  if (scene.some(mesh => !made.has(mesh) && marked(mesh))) return;
  for (const copy of copies) {
    if (copy.userData.isolatedOut === true) copy.userData.isolatedOut = false;
    if (copy.userData.shownByIsolation === true) delete copy.userData.shownByIsolation;
  }
}
