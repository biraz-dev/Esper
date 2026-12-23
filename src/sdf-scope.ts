import type * as THREE from 'three';
import { passMemo } from './update-pass';

// Grouped cutters. A subtract or intersect SDF normally cuts every additive
// SDF it meets. One with an Outliner parent cuts only inside that parent's
// branch: the parent itself and everything below it. The parent is the
// cutter's group. Cutters parented under a cutter share that cutter's
// group, so a set of cutters can still be moved together.
//
// Assemblies. A null set to Subtract or Intersect makes everything beneath
// it one cutting shape: its SDFs combine as they would anywhere (blends,
// cutters inside it), and the result cuts like a grouped cutter, inside the
// null's parent's branch, or everything it meets when the null has none. The
// null has no volume of its own; one with no SDFs beneath it does nothing.
//
// Shells. A null set to Shell hollows everything beneath it: its SDFs
// combine as they would anywhere, then the result keeps only the solid
// within the shell's wall inside its surface (rust/src/scope.rs), before the
// shell's own cutters cut it, so a cutter under the shell opens the wall (as
// does one outside that reaches it). A smooth cut rounds the rim, to at most
// half the wall (rust/src/sdf.rs round_max).
// It stays a solid of the groups around it.
//
// An additive SDF with a wall of its own (`sdf.wall`: the Hollower's Bake
// SDF gives its object one) is a shell of itself alone, the innermost of
// its shells: a cutter parented to it, or one outside that reaches it,
// opens its wall.
//
// Sliced pieces. A Slice marks its two pieces as belonging together
// (`sliceId` on each piece's top object, main-tools.ts), and pieces that
// share a mark never blend with each other: they join plainly, the lesser of
// them (rust/src/scope.rs), while each still blends with every other shape.
// Two pieces or more of one Slice that stand in the same group are a set: a
// group around them, under a made-up id (`sliced …`, no object's), just
// outside each piece's own id in its shapes' paths. A piece is named there
// by its own id where it is a group already (it has a cutter beneath it, is
// a Shell, has a wall of its own), otherwise by a made-up one (`piece …`).
// A piece alone (its other side hidden, deleted, or in another group that
// counts) is no set and adds nothing: its shapes' paths are exactly what
// they were, and so is everything made from them. A mark on a cutter or on a
// group that cuts means nothing.
// Where a set stands. Shapes fold in the order of their ids, and the other
// side of a Slice has fresh ones: were the set to stand at its first shape by
// id, as every other group does, a sliced form would stand elsewhere in the
// fold than it did before, half the time, and its fillets against shapes of
// other blends would shift. So a set stands where the piece that was there
// before the Slice stands (`sliceFirst`, main-tools.ts): its id ends the
// set's (` from …`), and the set's row says where its first shape is among
// the entries. With no such piece in an evaluation (it is hidden, deleted or
// elsewhere) the set stands at its first shape, like any group.
//
// A job's descriptors carry group paths (`groups`): for a cutter its group's
// id, for an additive SDF the ids of every group it sits in (cutters' groups,
// assemblies, shells and sliced pieces' sets), outermost first. An SDF inside assemblies also
// carries them (`assemblies`, outermost first), and one inside shells those
// (`shells`). Each evaluation turns these into the bit masks and rows Rust
// reads (rust/src/scope.rs) with sdfScopeEncode.

/** The most groups one connected shape can tell apart: masks stay exact in a float32 record. */
export const MAX_SDF_SCOPES = 24;

const collator = new Intl.Collator();

export function isSDFOperator(mesh: THREE.Object3D): boolean {
  const kind = mesh.userData.kind, operation = mesh.userData.sdf?.operation;
  return typeof kind === 'string' && kind.startsWith('sdf-') && (operation === 'subtract' || operation === 'intersect');
}

/** A null set to Subtract or Intersect: an assembly. */
export function isCuttingNull(object: THREE.Object3D): boolean {
  const operation = object.userData.sdf?.operation;
  return object.userData.kind === 'null' && (operation === 'subtract' || operation === 'intersect');
}

/** An assembly: its null's id, the group it cuts (an id, or null for everything) and how. */
export type SDFAssembly = { id: string; scope: string | null; operation: 'subtract' | 'intersect'; blend: number; hardCut?: boolean };

/** A shell: its null's id and its wall, in scene units. */
export type SDFShell = { id: string; wall: number };

/** The widest wall a shell takes, in scene units (rust/src/scope.rs reads it as a blend). */
export const MAX_SHELL_WALL = 1000;
/** The least a shell's wall or a panel's key and spacing can be (as a project keeps them). */
export const MIN_SCOPE_LENGTH = 0.00001;

/** A null set to Shell. */
export function isShellNull(object: THREE.Object3D): boolean {
  return object.userData.kind === 'null' && object.userData.sdf?.operation === 'shell';
}

/** A shell null's `sdf`. */
export type SDFShellSettings = { blend: 0; operation: 'shell'; wall: number };

/** A null's shell settings (its `sdf`, with no blend of its own), or null when it is no shell. */
export function normalizeShellSDF(value: unknown, fallback = 0.1): SDFShellSettings | null {
  const sdf = (value && typeof value === 'object' ? value : {}) as { operation?: unknown; wall?: unknown };
  if (sdf.operation !== 'shell') return null;
  const wall = typeof sdf.wall === 'number' && Number.isFinite(sdf.wall) && sdf.wall > 0 ? sdf.wall : fallback;
  // (Kept within what a project keeps, rust/src/project.rs: a wall below that, as a form modelled very small
  // is given, would make every save of the scene fail.)
  return { blend: 0, operation: 'shell', wall: Math.min(MAX_SHELL_WALL, Math.max(MIN_SCOPE_LENGTH, wall)) };
}

/** A null set to Panel: a cutting plane for Make Panels (panels.ts), its
 * local XZ plane, facing +Y. It takes no part in the field: SDFs beneath it,
 * if any, are an ordinary group's. */
export function isPanelNull(object: THREE.Object3D): boolean {
  return object.userData.kind === 'null' && object.userData.sdf?.operation === 'panel';
}

/** How the pieces either side of a Panel cut meet: registration keys (half
 * balls standing out of the piece below the plane, into sockets in the piece
 * above), or a plain butt joint (flat faces). */
export const PANEL_JOINTS = ['keys', 'butt'] as const;

/** A Panel cut null's `sdf`: its joint, the keys' diameter, the space
 * between them along the cut, and the sockets' clearance around them (every
 * length in scene units). */
export type SDFPanelSettings = { blend: 0; operation: 'panel'; joint: typeof PANEL_JOINTS[number]; key: number; spacing: number; clearance: number };

/** The longest panel length a cut takes, in scene units. */
export const MAX_PANEL_LENGTH = 1000;

/** A null's panel settings (its `sdf`), or null when it is no Panel cut;
 * `fallback` fills what is missing or invalid. */
export function normalizePanelSDF(value: unknown, fallback: { key: number; spacing: number; clearance: number } = { key: 0.06, spacing: 0.5, clearance: 0.004 }): SDFPanelSettings | null {
  const sdf = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  if (sdf.operation !== 'panel') return null;
  // (A key's size and spacing no smaller than a project keeps: see normalizeShellSDF.)
  const length = (v: unknown, fallbackValue: number, positive: boolean) => {
    const value = typeof v === 'number' && Number.isFinite(v) && (positive ? v > 0 : v >= 0) ? Math.min(MAX_PANEL_LENGTH, v) : fallbackValue;
    return positive ? Math.max(MIN_SCOPE_LENGTH, value) : value;
  };
  return { blend: 0, operation: 'panel', joint: PANEL_JOINTS.includes(sdf.joint as typeof PANEL_JOINTS[number]) ? sdf.joint as typeof PANEL_JOINTS[number] : 'keys',
    key: length(sdf.key, fallback.key, true), spacing: length(sdf.spacing, fallback.spacing, true), clearance: length(sdf.clearance, fallback.clearance, false) };
}

/** A null's cutting settings (its `sdf`), or null when it is an ordinary group. */
export function normalizeAssemblySDF(value: unknown): { blend: number; operation: 'subtract' | 'intersect'; hardCut?: true } | null {
  const sdf = (value && typeof value === 'object' ? value : {}) as { blend?: unknown; operation?: unknown; hardCut?: unknown };
  if (sdf.operation !== 'subtract' && sdf.operation !== 'intersect') return null;
  const blend = typeof sdf.blend === 'number' && Number.isFinite(sdf.blend) ? Math.min(1000, Math.max(0, sdf.blend)) : 0;
  return { blend, operation: sdf.operation, ...(sdf.hardCut === true && sdf.operation === 'subtract' ? { hardCut: true as const } : {}) };
}

function lookup(models: THREE.Object3D[], hierarchy: THREE.Object3D[]) {
  // The scene's ids once per update pass (update-pass.ts); models outside it join a copy.
  const scene = passMemo('scope-ids', hierarchy, () => {
    const ids = new Map<string, THREE.Object3D>();
    for (const object of hierarchy) ids.set(object.uuid, object);
    return ids;
  });
  let byId = scene;
  for (const object of models) if (!byId.has(object.uuid)) { if (byId === scene) byId = new Map(scene); byId.set(object.uuid, object); }
  const parent = (object: THREE.Object3D) => {
    const id = object.userData.parentId;
    return typeof id === 'string' ? byId.get(id) ?? null : null;
  };
  // A cutter's group: its nearest ancestor that is not a cutter itself.
  const groupOf = (object: THREE.Object3D) => {
    const seen = new Set<THREE.Object3D>([object]);
    let current = parent(object);
    while (current && !seen.has(current) && isSDFOperator(current)) { seen.add(current); current = parent(current); }
    return current && !seen.has(current) ? current : null;
  };
  const ancestors = (object: THREE.Object3D) => {
    const result: THREE.Object3D[] = [], seen = new Set<THREE.Object3D>([object]);
    for (let current = parent(object); current && !seen.has(current); current = parent(current)) { seen.add(current); result.push(current); }
    return result;
  };
  return { parent, groupOf, ancestors };
}

/**
 * For each SDF among `models` inside one or more assemblies, those
 * assemblies, outermost first.
 */
export function sdfAssemblies(models: THREE.Mesh[], hierarchy: THREE.Object3D[]): Map<THREE.Mesh, SDFAssembly[]> {
  const { groupOf, ancestors } = lookup(models, hierarchy);
  const known = new Map<string, SDFAssembly>(), result = new Map<THREE.Mesh, SDFAssembly[]>();
  for (const mesh of models) {
    const above = ancestors(mesh).filter(isCuttingNull).reverse();
    if (above.length) result.set(mesh, above.map(node => {
      let assembly = known.get(node.uuid);
      if (!assembly) {
        assembly = { id: node.uuid, scope: groupOf(node)?.uuid ?? null, ...normalizeAssemblySDF(node.userData.sdf)! };
        known.set(node.uuid, assembly);
      }
      return assembly;
    }));
  }
  return result;
}

/** Of the SDFs set to Add among `models`, those that add to the form: the
 * ones in no assembly. A shape inside a null set to Subtract or Intersect is
 * set to Add too, but it only shapes that bite. */
export function sdfAddingSolids(models: THREE.Mesh[], hierarchy: THREE.Object3D[]): THREE.Mesh[] {
  const held = sdfAssemblies(models, hierarchy);
  return held.size ? models.filter(mesh => !held.has(mesh)) : models;
}

/** An additive SDF's own wall (it is hollowed by itself), or 0 when it is solid. */
export function ownWall(object: THREE.Object3D): number {
  const kind = object.userData.kind, sdf = object.userData.sdf, wall = sdf?.wall;
  return typeof kind === 'string' && kind.startsWith('sdf-') && (sdf?.operation ?? 'union') === 'union'
    && typeof wall === 'number' && Number.isFinite(wall) && wall > 0 ? Math.min(MAX_SHELL_WALL, Math.max(MIN_SCOPE_LENGTH, wall)) : 0;
}

/** For each SDF among `models` inside one or more shells, those shells, outermost first; one with a wall
 * of its own is its own shell, the innermost. */
export function sdfShells(models: THREE.Mesh[], hierarchy: THREE.Object3D[]): Map<THREE.Mesh, SDFShell[]> {
  const { ancestors } = lookup(models, hierarchy);
  const known = new Map<string, SDFShell>(), result = new Map<THREE.Mesh, SDFShell[]>();
  for (const mesh of models) {
    const shells = ancestors(mesh).filter(isShellNull).reverse().map(node => {
      let shell = known.get(node.uuid);
      if (!shell) { shell = { id: node.uuid, wall: normalizeShellSDF(node.userData.sdf)!.wall }; known.set(node.uuid, shell); }
      return shell;
    });
    const own = ownWall(mesh);
    if (own) shells.push({ id: mesh.uuid, wall: own });
    if (shells.length) result.set(mesh, shells);
  }
  return result;
}

/** What an assembly's null cuts inside: its group (its nearest parent that is no cutter), or null for everything. */
export function sdfAssemblyScope(object: THREE.Object3D, hierarchy: THREE.Object3D[]): THREE.Object3D | null {
  return lookup([], hierarchy).groupOf(object);
}

/** How a path names a set of sliced pieces, and a piece that is a group only by its mark (neither is any object's id);
 * and, in a set's name, what comes before the id of the piece that was there before the Slice. */
const SLICED_SET = 'sliced ', SLICED_PIECE = 'piece ', SLICED_FROM = ' from ';

/** Whether `object` is a piece of a Slice: it carries a Slice's mark and does not cut. */
function isSlicedPiece(object: THREE.Object3D): boolean {
  return typeof object.userData.sliceId === 'string' && !isSDFOperator(object) && !isCuttingNull(object);
}

/** The sets of sliced pieces among `models`: for each piece of one (a marked
 * object that holds a shape here), its set's id. A set is the pieces of one
 * Slice that stand in the same group: the nearest object above each that is
 * a group in `roots` or a piece itself, or the scene. Pieces in different
 * such groups are never one set, and a piece alone is in none. A set's id
 * ends with the id of its piece that was there before the Slice, where it
 * has one here (the first by id, should it ever have two). Null where there
 * is no set (nearly every scene). */
function slicedSets(models: THREE.Mesh[], hierarchy: THREE.Object3D[], ancestors: (object: THREE.Object3D) => THREE.Object3D[], roots: Set<string>) {
  const marked = (object: THREE.Object3D) => typeof object.userData.sliceId === 'string';
  if (!passMemo('scope-marks', hierarchy, () => hierarchy.some(marked)) && !models.some(marked)) return null;
  const setOf = new Map<THREE.Object3D, string>(), count = new Map<string, number>();
  for (const mesh of models) {
    if (isSDFOperator(mesh)) continue;
    const chain = [mesh, ...ancestors(mesh)];
    chain.forEach((node, i) => {
      if (!isSlicedPiece(node) || setOf.has(node)) return;
      const within = chain.slice(i + 1).find(above => roots.has(above.uuid) || isSlicedPiece(above));
      const id = `${SLICED_SET}${node.userData.sliceId} in ${within?.uuid ?? 'the scene'}`;
      setOf.set(node, id); count.set(id, (count.get(id) ?? 0) + 1);
    });
  }
  for (const [node, id] of setOf) if (count.get(id)! < 2) setOf.delete(node);
  if (!setOf.size) return null;
  const first = new Map<string, string>();
  for (const [node, id] of setOf) if (node.userData.sliceFirst === true && !(collator.compare(first.get(id) ?? node.uuid, node.uuid) < 0)) first.set(id, node.uuid);
  if (first.size) for (const [node, id] of setOf) if (first.has(id)) setOf.set(node, id + SLICED_FROM + first.get(id)!);
  return setOf;
}

/**
 * Group paths for `models` (the SDFs evaluated together); `hierarchy` holds
 * every scene object, for parents that are not SDFs (a locator, say). Only
 * meshes with a path are in the result. Group ids are uuids, but for the
 * sets of sliced pieces and the pieces that are groups only by their mark.
 */
export function sdfScopeGroups(models: THREE.Mesh[], hierarchy: THREE.Object3D[]): Map<THREE.Mesh, string[]> {
  const { groupOf, ancestors } = lookup(models, hierarchy);
  const result = new Map<THREE.Mesh, string[]>(), roots = new Set<string>();
  for (const mesh of models) {
    if (!isSDFOperator(mesh)) continue;
    const root = groupOf(mesh);
    if (root) { roots.add(root.uuid); result.set(mesh, [root.uuid]); }
  }
  // Assemblies are groups too, and so are the groups they cut, and shells.
  for (const above of sdfAssemblies(models, hierarchy).values()) for (const assembly of above) {
    roots.add(assembly.id);
    if (assembly.scope) roots.add(assembly.scope);
  }
  for (const above of sdfShells(models, hierarchy).values()) for (const shell of above) roots.add(shell.id);
  // Sliced pieces that are a set here: each a group, and its set a group just outside it.
  const sets = slicedSets(models, hierarchy, ancestors, roots);
  if (!roots.size && !sets) return result;
  for (const mesh of models) {
    if (isSDFOperator(mesh)) continue;
    const path: string[] = [];
    for (const node of [mesh, ...ancestors(mesh)]) {
      const set = sets?.get(node);
      if (roots.has(node.uuid)) path.push(node.uuid); else if (set) path.push(SLICED_PIECE + node.uuid);
      if (set) path.push(set);
    }
    if (path.length) result.set(mesh, path.reverse());
  }
  return result;
}

/** The pieces of a Slice a shape stands in, by its path (sdfScopeGroups): each piece's name in paths, and the path from
 * it inward, to the shape. */
export function sdfPiecePaths(path: readonly string[] | undefined): { piece: string; inner: string[] }[] {
  const pieces: { piece: string; inner: string[] }[] = [];
  path?.forEach((id, at) => { if (id.startsWith(SLICED_SET) && at + 1 < path.length) pieces.push({ piece: path[at + 1], inner: path.slice(at + 1) }); });
  return pieces;
}

/** Whether two shapes (by their paths) stand in different pieces of one set of sliced pieces. */
export function sdfPiecesApart(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (!a || !b) return false;
  for (let i = 0; i + 1 < a.length && i + 1 < b.length && a[i] === b[i]; i++) if (a[i].startsWith(SLICED_SET) && a[i + 1] !== b[i + 1]) return true;
  return false;
}

/** The sets of sliced pieces of a whole scene (see the top of the file), each as its pieces: the marked objects
 * themselves, each a shape or a group. For a command about to make a group that counts (one that holds a cutter, say):
 * such a group takes a set whole or leaves it whole, or a piece in it blends with its other side. Counted two ways, and
 * the sets of both are given: with every shape taking part, as once all are shown, and with those alone whose eye is
 * open, as the form is now (a hidden cutter makes no group of what holds it, and a hidden piece is in no set). None
 * where no Slice has two pieces together (nearly every scene). */
export function sdfSlicedSets<T extends THREE.Object3D>(hierarchy: T[]): T[][] {
  if (!hierarchy.some(object => typeof object.userData.sliceId === 'string')) return [];
  const byId = new Map(hierarchy.map(object => [object.uuid, object])), { ancestors } = lookup([], hierarchy);
  const shapes = hierarchy.filter(object => typeof object.userData.kind === 'string' && object.userData.kind.startsWith('sdf-')) as unknown as THREE.Mesh[];
  const open = (object: THREE.Object3D) => ![object, ...ancestors(object)].some(node => node.userData.hidden === true);
  const result: T[][] = [];
  for (const models of [shapes, shapes.filter(open)]) {
    const sets = new Map<string, Set<T>>();
    for (const path of sdfScopeGroups(models, hierarchy).values()) path.forEach((id, at) => {
      // (A set's id is followed by its piece's: the piece's own where it is a group already, else a made-up one.)
      const name = id.startsWith(SLICED_SET) ? path[at + 1] : undefined;
      const piece = name === undefined ? undefined : byId.get(name.startsWith(SLICED_PIECE) ? name.slice(SLICED_PIECE.length) : name);
      if (piece) sets.set(id, (sets.get(id) ?? new Set<T>()).add(piece));
    });
    result.push(...[...sets.values()].map(set => [...set]));
  }
  return result;
}

/** Whether a grouped cutter (path `operator`) reaches an additive SDF (path `additive`). */
export function sdfScopeReaches(operator: readonly string[] | undefined, additive: readonly string[] | undefined): boolean {
  return !operator?.length || !!additive?.includes(operator[0]);
}

/** Whether an assembly scoped to `scope` (null: everything) reaches an additive SDF. */
export function sdfAssemblyReaches(scope: string | null, additive: readonly string[] | undefined): boolean {
  return scope === null || !!additive?.includes(scope);
}

/**
 * Masks for one evaluation, in entry order, and the assemblies as Rust reads
 * them (bit, scope bit, operation: 1 subtract, 2 intersect, 3 hard subtract,
 * blend), from the assemblies the entries name, then the shells they name
 * (bit, 0, 4, wall). Each group with a member here gets a bit, outermost
 * groups first (their position in the members' paths), so Rust can tell
 * nested groups with the same members apart. A cutter whose group has no
 * member here gets a bit no shape has: it cuts nothing. An assembly without
 * members, or scoped to a group without any, is left out: it cuts nothing
 * here; so is a shell without members. Ungrouped cutters and shapes get 0.
 *
 * Sliced pieces (see the top of the file). A set with two pieces or more
 * among the entries gets a row (bit, place, 5, 0): its members join
 * with no blend, and it stands in the fold where the entry numbered `place`
 * (from 1) stands, the first shape of its piece that was there before the
 * Slice; 0 where that piece has no shape here, and the set stands at its own
 * first shape. A piece of such a set that holds two shapes or more here,
 * and is not a group already by a cutter, an assembly or a shell named here,
 * gets a bit and a row (bit, 0, 6, 0), which only keeps its shapes together:
 * they blend with each other first. A set with fewer than two pieces here gets
 * nothing, and its made-up ids are passed over as if they were not in the
 * paths: the masks and rows are exactly those of the same shapes unmarked.
 *
 * The bit in a set's row costs nothing where that can be done exactly, so a
 * sliced form tells apart no more groups than the same shapes unmarked, the
 * pieces each a group with a cutter of its own. Where the set holds every
 * shape of the group just round it (no other shape, no other set), and that
 * group has no row of its own (no shell or assembly), the set's row takes that
 * group's bit: the group's one member was the set, and folding the set's
 * members in the group itself, then cutting, gives the same values step for
 * step (rust/src/scope.rs), with one level fewer for the display. Otherwise,
 * where each of its pieces has a bit, its row names it by those bits together
 * (rust/src/scope.rs: the same members, the same tree). Only a set with a
 * piece that is a shape alone here gets a bit of its own. A form refused for
 * its groups that a Slice made too full is told what helps it
 * (SLICED_TOO_MANY); any other is told what any form is.
 */
export function sdfScopeEncode(entries: { groups?: readonly string[]; operator: boolean; assemblies?: readonly SDFAssembly[]; shells?: readonly SDFShell[] }[]) {
  const sliced = slicedHere(entries);
  const paths = sliced ? sliced.paths : entries.map(entry => entry.groups);
  const depth = new Map<string, number>(), named = new Map<string, SDFAssembly>(), shelled = new Map<string, SDFShell>();
  entries.forEach((entry, at) => {
    if (!entry.operator) paths[at]?.forEach((id, i) => { if (!depth.has(id)) depth.set(id, i); });
    for (const assembly of entry.assemblies ?? []) named.set(assembly.id, assembly);
    for (const shell of entry.shells ?? []) shelled.set(shell.id, shell);
  });
  const live = [...named.values()].filter(assembly => depth.has(assembly.id) && (assembly.scope === null || depth.has(assembly.scope)))
    .sort((a, b) => collator.compare(a.id, b.id));
  const shells = [...shelled.values()].filter(shell => depth.has(shell.id)).sort((a, b) => collator.compare(a.id, b.id));
  const groups = [...new Set([...entries.flatMap(entry => entry.operator && entry.groups?.length ? [entry.groups[0]] : []),
    ...live.flatMap(assembly => assembly.scope === null ? [assembly.id] : [assembly.id, assembly.scope]),
    ...shells.map(shell => shell.id)])];
  // (A piece that is a group already needs no row of its own.)
  const pieces = sliced ? sliced.pieces.filter(id => !groups.includes(id)) : [];
  // What a set costs: where it holds every shape of the group just round it, and that group has no row of its own,
  // nothing: that group carries it (its bit is the set's). Otherwise, where each of its pieces is a group, no bit:
  // its row names it by its pieces' bits together. Only a set with a piece that is a shape alone takes a bit.
  const carriers = new Map<string, string>(), joint = new Set<string>();
  if (sliced) {
    const rowed = new Set([...live.flatMap(assembly => [assembly.id, assembly.scope]), ...shells.map(shell => shell.id)]);
    const holding = (id: string) => paths.flatMap((path, at) => !entries[at].operator && path?.includes(id) ? [at] : []);
    for (const set of sliced.sets) {
      // (The group just round it: the nearest id outside it in its shapes' paths that has a bit.)
      const members = holding(set), path = paths[members[0]]!;
      const outer = path.slice(0, path.indexOf(set)).reverse().find(id => groups.includes(id) || pieces.includes(id) || sliced.sets.includes(id));
      if (outer === undefined || rowed.has(outer) || sliced.sets.includes(outer) || [...carriers.values()].includes(outer)) continue;
      const around = holding(outer);
      if (around.length === members.length && around.every((at, i) => at === members[i])) carriers.set(set, outer);
    }
    for (const set of sliced.sets) {
      if (!carriers.has(set) && [...sliced.members.get(set)!].every(piece => groups.includes(piece) || pieces.includes(piece))) joint.add(set);
    }
    groups.push(...sliced.sets.filter(id => !carriers.has(id) && !joint.has(id)), ...pieces);
  }
  const refuse = (count: number, sliceMade: boolean) => new Error(`At most ${MAX_SDF_SCOPES} groups with their own cutters can meet in one connected SDF shape (this one has ${count}). `
    + (sliceMade ? SLICED_TOO_MANY : 'Ungroup some cutters or move the groups apart.'));
  // Whether a Slice is what made too many: the form would fit with any one piece of a set gone (moved away, a form of
  // its own; or the Slice undone): its groups, and the set's own bit where two pieces were all it had. Otherwise
  // what helps any form helps this one, as where it was too full before its Slice. (Of the groups refusal only: the
  // rows Rust reads are another count.) The bit of the cutters whose group holds no shape here (`nobody`) stays.
  const doubled = () => !!sliced && sliced.sets.some(set => {
    const shapes = paths.filter((_, at) => !entries[at].operator), pieces = [...sliced.members.get(set)!];
    const within = (piece: string) => used.filter(id => shapes.every(path => !path?.includes(id) || (path.includes(piece) && path.indexOf(piece) <= path.indexOf(id)))).length;
    return count - (pieces.length === 2 && used.includes(set) ? 1 : 0) - Math.min(...pieces.map(within)) <= MAX_SDF_SCOPES;
  });
  const used = groups.filter(id => depth.has(id))
    .sort((a, b) => depth.get(a)! - depth.get(b)! || collator.compare(a, b));
  // (Those cutters' bit is one more, and counted as such: an empty group's cutter, say, adds one.)
  const nobody = used.length < groups.length ? 2 ** used.length : 0, count = used.length + (nobody ? 1 : 0);
  if (count > MAX_SDF_SCOPES) throw refuse(count, doubled());
  const bits = new Map(used.map((id, i) => [id, 2 ** i]));
  const masks = entries.map((entry, at) => entry.operator
    ? entry.groups?.length ? bits.get(entry.groups[0]) ?? nobody : 0
    : (paths[at] ?? []).reduce((mask, id) => mask | (bits.get(id) ?? 0), 0));
  const rows = live.map(assembly => [bits.get(assembly.id)!, assembly.scope === null ? 0 : bits.get(assembly.scope)!,
    assembly.operation === 'intersect' ? 2 : assembly.hardCut ? 3 : 1, assembly.blend]);
  for (const shell of shells) rows.push([bits.get(shell.id)!, 0, 4, shell.wall]);
  if (sliced) {
    for (const id of sliced.sets) {
      const bit = joint.has(id) ? [...sliced.members.get(id)!].reduce((mask, piece) => mask | bits.get(piece)!, 0) : bits.get(carriers.get(id) ?? id)!;
      rows.push([bit, sliced.places.get(id) ?? 0, 5, 0]);
    }
    // (A piece that carries a set keeps its shapes together as the set's group.)
    for (const id of pieces) if (![...carriers.values()].includes(id)) rows.push([bits.get(id)!, 0, 6, 0]);
    // Rust reads as many rows as groups at most; sets with no bit of their own could make more.
    if (rows.length > MAX_SDF_SCOPES) throw refuse(rows.length, false);
  }
  return { masks, assemblies: rows };
}

/**
 * What helps a form that a Slice made too full (sdfScopeEncode's refusal;
 * "them" are the groups with their own cutters its first sentence counts): a
 * Slice gives each piece a cutter of its own and copies into the other piece
 * every such group of what it cuts (with nothing selected, all it reaches).
 * Undone, the form is as it was; a piece is a form of its own, with its own
 * 24, only where no box of its shapes (each the whole shape's, as before the
 * Slice), grown by the Blend, meets another's (src/sdf.ts connected()): moved
 * farther than the whole form is wide, and its Blend more. Short, as the
 * footer shows one line (the whole of it on hover).
 */
const SLICED_TOO_MANY = 'Slicing made them too many: undo, or move one piece away by more than the form\'s width and Blend.';

/** The sliced pieces of one evaluation: the sets with two pieces or more
 * among its shapes, the pieces of those that hold two shapes or more (each
 * list in the order of its ids), where each set stands (the number, from 1,
 * of the first entry of its piece that was there before the Slice; none
 * where that piece is not here), and every shape's path without the made-up
 * ids that mean nothing here (a set with fewer than two pieces, a piece that
 * is a group only by its mark and needs no group). Null where no path names
 * a set. */
function slicedHere(entries: { groups?: readonly string[]; operator: boolean }[]) {
  if (!entries.some(entry => !entry.operator && entry.groups?.some(id => id.startsWith(SLICED_SET)))) return null;
  // Each set's pieces (the id just inside it in a path), and how many shapes each piece holds.
  const members = new Map<string, Set<string>>(), held = new Map<string, number>(), places = new Map<string, number>();
  entries.forEach((entry, at) => {
    if (!entry.operator) entry.groups?.forEach((id, i) => {
      if (!id.startsWith(SLICED_SET)) return;
      const piece = entry.groups![i + 1];
      if (piece === undefined) return;
      if (!members.has(id)) members.set(id, new Set());
      members.get(id)!.add(piece); held.set(piece, (held.get(piece) ?? 0) + 1);
      // (The piece that was there: named by its own id where it is a group already, by a made-up one otherwise.)
      const from = id.includes(SLICED_FROM) ? id.slice(id.indexOf(SLICED_FROM) + SLICED_FROM.length) : null;
      if (from !== null && (piece === from || piece === SLICED_PIECE + from) && !places.has(id)) places.set(id, at + 1);
    });
  });
  const sets = [...members].filter(([, pieces]) => pieces.size > 1).map(([id]) => id).sort(collator.compare);
  const pieces = [...new Set(sets.flatMap(id => [...members.get(id)!]))].filter(id => held.get(id)! > 1).sort(collator.compare);
  const kept = new Set([...sets, ...pieces]);
  const paths = entries.map(entry => entry.operator ? entry.groups
    : entry.groups?.filter(id => !(id.startsWith(SLICED_SET) || id.startsWith(SLICED_PIECE)) || kept.has(id)));
  return { sets, pieces, places, paths, members };
}

/** sdfScopeEncode's masks alone. */
export function sdfScopeMasks(entries: { groups?: readonly string[]; operator: boolean }[]): number[] {
  return sdfScopeEncode(entries).masks;
}
