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
// A job's descriptors carry group paths (`groups`): for a cutter its group's
// id, for an additive SDF the ids of every group it sits in (cutters' groups,
// assemblies and shells), outermost first. An SDF inside assemblies also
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

/**
 * Group paths for `models` (the SDFs evaluated together); `hierarchy` holds
 * every scene object, for parents that are not SDFs (a locator, say). Only
 * meshes with a path are in the result. Group ids are uuids.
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
  if (!roots.size) return result;
  for (const mesh of models) {
    if (isSDFOperator(mesh)) continue;
    const path = [mesh, ...ancestors(mesh)].filter(node => roots.has(node.uuid)).map(node => node.uuid).reverse();
    if (path.length) result.set(mesh, path);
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
 */
export function sdfScopeEncode(entries: { groups?: readonly string[]; operator: boolean; assemblies?: readonly SDFAssembly[]; shells?: readonly SDFShell[] }[]) {
  const depth = new Map<string, number>(), named = new Map<string, SDFAssembly>(), shelled = new Map<string, SDFShell>();
  for (const entry of entries) {
    if (!entry.operator) entry.groups?.forEach((id, i) => { if (!depth.has(id)) depth.set(id, i); });
    for (const assembly of entry.assemblies ?? []) named.set(assembly.id, assembly);
    for (const shell of entry.shells ?? []) shelled.set(shell.id, shell);
  }
  const live = [...named.values()].filter(assembly => depth.has(assembly.id) && (assembly.scope === null || depth.has(assembly.scope)))
    .sort((a, b) => collator.compare(a.id, b.id));
  const shells = [...shelled.values()].filter(shell => depth.has(shell.id)).sort((a, b) => collator.compare(a.id, b.id));
  const groups = [...new Set([...entries.flatMap(entry => entry.operator && entry.groups?.length ? [entry.groups[0]] : []),
    ...live.flatMap(assembly => assembly.scope === null ? [assembly.id] : [assembly.id, assembly.scope]),
    ...shells.map(shell => shell.id)])];
  const used = groups.filter(id => depth.has(id))
    .sort((a, b) => depth.get(a)! - depth.get(b)! || collator.compare(a, b));
  const nobody = used.length < groups.length ? 2 ** used.length : 0;
  if (used.length + (nobody ? 1 : 0) > MAX_SDF_SCOPES) {
    throw new Error(`At most ${MAX_SDF_SCOPES} groups with their own cutters can meet in one connected SDF shape (this one has ${used.length}). Ungroup some cutters or move the groups apart.`);
  }
  const bits = new Map(used.map((id, i) => [id, 2 ** i]));
  const masks = entries.map(entry => entry.operator
    ? entry.groups?.length ? bits.get(entry.groups[0]) ?? nobody : 0
    : (entry.groups ?? []).reduce((mask, id) => mask | (bits.get(id) ?? 0), 0));
  const rows = live.map(assembly => [bits.get(assembly.id)!, assembly.scope === null ? 0 : bits.get(assembly.scope)!,
    assembly.operation === 'intersect' ? 2 : assembly.hardCut ? 3 : 1, assembly.blend]);
  for (const shell of shells) rows.push([bits.get(shell.id)!, 0, 4, shell.wall]);
  return { masks, assemblies: rows };
}

/** sdfScopeEncode's masks alone. */
export function sdfScopeMasks(entries: { groups?: readonly string[]; operator: boolean }[]): number[] {
  return sdfScopeEncode(entries).masks;
}
