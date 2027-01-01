import * as THREE from 'three';
import { createModifiers, sourceGeometry } from './modifiers';
import { fieldGeometry } from './field';
import { latticeGeometry } from './modifier-math';
import { deformationDescriptor } from './sdf-deformation';
import type { SDFDeformation } from './sdf-job';
import { isSDF, MAX_SDF_SHAPES, meshSDF, meshSDFAsync, normalizeSDF, sdfFieldAt, sdfGroups, sdfSeed, type SDFMeshing, type SDFWasm } from './sdf';
import { cutSolidReaches, type ScreenCut } from './screen-cut';
import type { SDFRunner } from './sdf-job';
import { stitchTriangleSeams } from './mesh-seams';
import { cageFormless, cagesLeftOut, cagesTakingPart, eyeClosed, formsComingSaid, formsComingWhen, isObjectHidden } from './object-visibility';
import type { CageLeftOut } from './cage-volumes';
import { isCage, isGridShape } from './grid-shape';
import { sdfAssemblies, sdfAssemblyReaches, sdfScopeGroups, sdfScopeReaches } from './sdf-scope';
import { parentOf } from './hierarchy';
import { inUpdatePass } from './update-pass';
import { plainSurface, primitiveBounds } from './sdf-primitives';
import { volumeSourcePositions } from './volume-source';
import { DEFAULT_VOLUME_MEMORY_MB, normalizeVolumeSettings, volumeMemoryLimit } from './volume-types';

// A cut is an explicit bake: evaluate both complementary fields, then preserve
// the current mesh modifiers in two independent world-space triangle buffers.
// All source objects, transforms, parameters and materials remain untouched here.
export function sliceSDF(wasm: SDFWasm, targets: THREE.Mesh[], cutter: THREE.Mesh,
  context: THREE.Mesh[], meshing: SDFMeshing): [THREE.BufferGeometry, THREE.BufferGeometry] {
  validate(targets, cutter);
  const memoryLimitMB = sliceMemoryLimit([...targets, cutter]);
  const pieces: THREE.BufferGeometry[] = [];
  try {
    for (const inside of [false, true]) {
      const piece = bakePart(meshSDF(wasm, targets, meshing, { cutter, inside }, 1, false, context), targets, context, memoryLimitMB);
      if (!piece) throw new Error('The cutter must cross the target surface to create two pieces.');
      pieces.push(piece);
    }
    return pieces as [THREE.BufferGeometry, THREE.BufferGeometry];
  } catch (error) { pieces.forEach(geometry => geometry.dispose()); throw error; }
}

export async function sliceSDFAsync(targets: THREE.Mesh[], cutter: THREE.Mesh, context: THREE.Mesh[],
  meshing: SDFMeshing, runner: SDFRunner, key = `slice-${THREE.MathUtils.generateUUID()}`): Promise<[THREE.BufferGeometry, THREE.BufferGeometry]> {
  validate(targets, cutter);
  const memoryLimitMB = sliceMemoryLimit([...targets, cutter]);
  const pieces: THREE.BufferGeometry[] = [];
  try {
    for (const inside of [false, true]) {
      const surfaces = await meshSDFAsync(targets, meshing, { cutter, inside }, runner, false, key, 'export', context);
      const piece = bakePart(surfaces, targets, context, memoryLimitMB);
      if (!piece) throw new Error('The cutter must cross the target surface to create two pieces.');
      pieces.push(piece);
    }
    return pieces as [THREE.BufferGeometry, THREE.BufferGeometry];
  } catch (error) { pieces.forEach(geometry => geometry.dispose()); throw error; }
}

/** What a Slice cuts in two: the selected SDFs but the last (the cutter),
 * or with only the cutter selected every other SDF in the scene. Hidden
 * ones take no part (as Export STL leaves them out): a hidden shape is not
 * baked into the pieces, nor a hidden cutter's cut, and both stay in the
 * scene as they were. */
export function sliceTargets<T extends THREE.Mesh>(selected: readonly T[], objects: T[]): T[] {
  const cutter = selected[selected.length - 1];
  return (selected.length > 1 ? selected.slice(0, -1) : objects.filter(mesh => isSDF(mesh) && mesh !== cutter))
    .filter(mesh => !isObjectHidden(mesh, objects));
}

/** Why a Slice of `selected` (the cutter last) is refused before anything
 * is prepared, or null: a hidden cutter cuts nothing, as everywhere else,
 * so it is named, whatever else is selected; and where every target
 * selected beside the cutter is hidden, they are named, rather than the
 * general words (validate, below) that say nothing of why. A shown target
 * beside a hidden one is sliced as before, the hidden one taking no part. */
export function sliceRefusal(selected: readonly THREE.Mesh[], objects: THREE.Mesh[], waits = false): string | null {
  const cutter = selected[selected.length - 1];
  if (!cutter) return null;
  const chosen = selected.slice(0, -1);
  // A Cage on show with no form is not hidden (object-visibility.ts cageFormless). The Slice command waits for the
  // forms still to come of the Cages it takes in (sliceCages), and asks this before it waits (`waits`: such a Cage counts
  // as shown then) and again once they have come. One whose form is still being made after that, the cutter or a shape
  // the Slice would take, or one whose cut would reach such a shape (cutsComing), is one the cage helper could not make
  // just now: what it would make of it nobody can tell until its grid has come (the pieces are baked now: they were
  // baked without its cut), so it is said plainly, to be sliced again later (in a moment, where nothing waited). One
  // whose form could not be made takes no part, and is said so.
  const unseen = (mesh: THREE.Mesh) => isObjectHidden(mesh, objects) && !(waits && cageFormless(mesh, objects) === 'coming');
  if (!waits) {
    const coming = new Set([cutter, ...chosen.length ? chosen : objects.filter(mesh => isSDF(mesh) && mesh !== cutter)].filter(mesh => cageFormless(mesh, objects) === 'coming'));
    for (const cage of cutsComing(sliceTargets(selected, objects), cutter, objects)) coming.add(cage);
    if (coming.size) return `${formsComingSaid([...coming])} · Slice again ${formsComingWhen([...coming])}`;
  }
  if (cageFormless(cutter, objects) === 'failed') return `${cutter.name}'s form could not be made, and a cutter with no form cuts nothing · Select another cutter last`;
  if (unseen(cutter)) return `${hiddenWhere(cutter, objects)} is hidden, and a hidden cutter cuts nothing · Show it, or select a shown cutter last`;
  if (!chosen.length) {
    // The cutter alone slices every other shape: all of them hidden, that is why nothing would be cut.
    const others = objects.filter(mesh => isSDF(mesh) && mesh !== cutter);
    if (!others.length || !others.every(unseen)) return null;
    const unmade = others.filter(mesh => cageFormless(mesh, objects)).length;
    return !unmade ? 'every other shape is hidden, and hidden shapes take no part · Show one to slice it'
      : unmade === others.length ? 'every other shape is a Cage whose form could not be made, and a shape with no form takes no part'
        : 'every other shape is hidden, or a Cage whose form could not be made, and those take no part · Show one to slice it';
  }
  if (chosen.some(mesh => !unseen(mesh))) return null;
  // (Those hidden are named, to be shown; with none, those whose forms could not be made.)
  const unmade = chosen.filter(mesh => cageFormless(mesh, objects)), hidden = chosen.filter(mesh => !unmade.includes(mesh));
  if (!hidden.length) return `${unmadeSaid(unmade)}, and a shape with no form takes no part`;
  const names = hidden.map(mesh => hiddenWhere(mesh, objects));
  const listed = listNames(names);
  return names.length === 1 ? `${listed} is hidden, and hidden shapes take no part · Show it to slice it`
    : `${listed} are hidden, and hidden shapes take no part · Show them to slice them`;
}

/** The Cages on show whose forms are still being made (cageFormless) that would cut a shape of `targets` (sliceTargets),
 * the Slice's cutter left aside: set to Subtract or Intersect, or held in a null that is, where its cut reaches that
 * shape (sdf-scope.ts), as Bake SDF judges a cut it takes (main-bake.ts cutsTaken). */
function cutsComing(targets: readonly THREE.Mesh[], cutter: THREE.Mesh, objects: THREE.Mesh[]): THREE.Mesh[] {
  // (Whether a shape is a Cage still being made is asked first: asked last, every shape was looked for among the
  // targets, about n × n / 2 comparisons in a scene of n shapes with no Cage at all.)
  const waiting = objects.filter(mesh => mesh !== cutter && cageFormless(mesh, objects) === 'coming' && !targets.includes(mesh));
  if (!waiting.length || !targets.length) return [];
  const models = objects.filter(isSDF), held = sdfAssemblies(models, objects), paths = sdfScopeGroups(models, objects);
  return waiting.filter(cage => {
    const assembly = held.get(cage)?.[0];
    if (!assembly && normalizeSDF(cage.userData.sdf).operation === 'union') return false;
    return targets.some(shape => assembly ? sdfAssemblyReaches(assembly.scope, paths.get(shape)) : sdfScopeReaches(paths.get(cage), paths.get(shape)));
  });
}

/** The Cages a Slice of `selected` (the cutter last) takes in once their forms have come, as an export's
 * (object-visibility.ts cagesTakingPart): the cutter, the shapes it slices (sliceTargets, a Cage still being made
 * counted as shown, as export-selection.ts exportCages counts it), and those that cut one of them. The Slice command
 * waits for them, as Export STL waits for its Cages (main-create.ts cutSDF), and holds their grids while it meshes its
 * two pieces (cage-volumes.ts holdCageGrids). Not a hidden one: its grid is never asked for. */
export function sliceCages<T extends THREE.Mesh>(selected: readonly T[], objects: T[]): T[] {
  const cutter = selected[selected.length - 1];
  if (!cutter) return [];
  const shapes = (selected.length > 1 ? selected.slice(0, -1) : objects.filter(mesh => isSDF(mesh) && mesh !== cutter)).filter(mesh => !eyeClosed(mesh, objects));
  return [...new Set([...cagesTakingPart(shapes, objects, isSDF), ...isCage(cutter) && !eyeClosed(cutter, objects) ? [cutter] : []])] as T[];
}

/** The hidden targets a Slice of `selected` (the cutter last) leaves out
 * beside shown ones, named for the line that says it is done, or null.
 * Only those selected: with the cutter alone selected the whole scene is
 * sliced, and the hidden shapes in it are not listed. Then, of the Cages it
 * waited for (`left`: object-visibility.ts cagesComing's answer), those
 * sliced as drawn, their newest forms not made just now (the lead's pick 6:
 * "Cage 1 is sliced as drawn: its newest form could not be made just now
 * (why)"), or at the level they went back to. */
export function sliceLeftOut(selected: readonly THREE.Mesh[], objects: THREE.Mesh[], left: readonly CageLeftOut[] = []): string | null {
  const hidden = selected.slice(0, -1).filter(mesh => isObjectHidden(mesh, objects)), unmade = hidden.filter(mesh => cageFormless(mesh, objects));
  const names = hidden.filter(mesh => !unmade.includes(mesh)).map(mesh => hiddenWhere(mesh, objects));
  const said = [names.length ? `${listNames(names)} ${names.length === 1 ? 'is hidden and was' : 'are hidden and were'} left out` : '',
    unmade.length ? `${listNames(unmade.map(mesh => mesh.name))} ${unmade.length === 1 ? 'was left out: its form' : 'were left out: their forms'} could not be made` : '',
    cagesLeftOut(left.filter(cage => cage.drawn || cage.back), 'sliced')];
  return said.filter(Boolean).join(' · ') || null;
}

// Cages whose forms could not be made, by name: "Cage 1's form could not be made".
function unmadeSaid(cages: THREE.Mesh[]): string {
  return cages.length === 1 ? `${cages[0].name}'s form could not be made` : `the forms of ${listNames(cages.map(cage => cage.name))} could not be made`;
}

// "A", "A and B", "A, B and C".
function listNames(names: string[]): string {
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// A hidden object's name, with the closed group that hides it where its own eye is open.
function hiddenWhere(mesh: THREE.Mesh, objects: THREE.Mesh[]): string {
  const seen = new Set<THREE.Mesh>();
  for (let current: THREE.Mesh | null = mesh; current && !seen.has(current); current = parentOf(current, objects)) {
    if (current.userData.hidden === true) return current === mesh ? mesh.name : `${mesh.name} (in hidden ${current.name})`;
    seen.add(current);
  }
  return mesh.name;
}

/** Whether a cut drawn on the screen (screen-cut.ts) parts `models`, the
 * additive SDFs its cutter would cut (main.ts: the cut solids with all they
 * hold, or the whole group they share; `hierarchy`: every scene object):
 * some of them lie on each side of it, either side of a line, or inside and
 * outside a circle's or a polygon's solid. Each side is judged by the shapes
 * near it alone, so that shapes far off neither prove nor hide anything
 * there: a shape wholly on a side (by its box, a bent one's grown as far as
 * its Fields and Lattices can carry it) holds it; a side that no shape comes
 * near, as far as a blend can swell one, holds none; else the field
 * (sdfFieldAt) of the shapes near it, with all they blend with, is asked
 * there, and a side it proves empty holds none, as when a line passes them
 * by across no more than a corner of their box. Where a bent shape is among
 * them there is no such field on the page, and each of them that comes near
 * is asked by its own surface instead (surfaceReaches). True where it cannot
 * tell (a converted mesh or a Cage near that side, a side within a sliver of
 * them, a form the mesher cannot take).
 * A converted mesh comes near a side by the box of what is drawn of it
 * (roundedBounds). All in one update pass (update-pass.ts): nothing is
 * edited meanwhile, so what each Field and Lattice bends, and each shape's
 * pose and box, are worked out once rather than again for every shape
 * asked about (with a Field of its own on each of many shapes, that grew
 * as their square). */
export function cutParts(wasm: SDFWasm, models: THREE.Mesh[], hierarchy: THREE.Mesh[], cut: ScreenCut): boolean {
  return inUpdatePass(() => partsOf(wasm, models, hierarchy, cut));
}
function partsOf(wasm: SDFWasm, models: THREE.Mesh[], hierarchy: THREE.Mesh[], cut: ScreenCut): boolean {
  if (!wasm.sdf_evaluate_points) return true;
  let side: ((points: Float32Array) => Float32Array) | null, groups: ReturnType<typeof sdfGroups>;
  // Whether a box reaches, or lies wholly within, where `sign` times `side` is
  // negative: the side kept of a line (1) or its red side (-1); inside a
  // circle's or a polygon's solid (1) or outside it (-1).
  let meets: (box: THREE.Box3, sign: 1 | -1) => boolean, within: (box: THREE.Box3, sign: 1 | -1) => boolean;
  try {
    if (cut.shape === 'line') {
      // (How far a point is to the red side of the line: negative on the side kept.)
      const { normal, constant } = cut.plane;
      side = points => {
        const values = new Float32Array(points.length / 3);
        for (let i = 0; i < values.length; i++) values[i] = normal.x * points[i * 3] + normal.y * points[i * 3 + 1] + normal.z * points[i * 3 + 2] + constant;
        return values;
      };
      // (Over a box, sign times that from least to most: at two of its corners.)
      const span = (box: THREE.Box3, sign: 1 | -1) => {
        let least = constant, most = constant;
        for (const axis of ['x', 'y', 'z'] as const) {
          const a = normal[axis] * box.min[axis], b = normal[axis] * box.max[axis];
          least += Math.min(a, b); most += Math.max(a, b);
        }
        return sign > 0 ? [least, most] : [-most, -least];
      };
      meets = (box, sign) => span(box, sign)[0] <= 0;
      within = (box, sign) => span(box, sign)[1] < 0;
    } else {
      const solid = new THREE.Mesh(sdfSeed());
      solid.userData = { kind: cut.kind, sdf: { ...cut.sdf, operation: 'union', blend: 0 } };
      solid.position.copy(cut.position); solid.quaternion.copy(cut.orientation); solid.scale.setScalar(cut.scale); solid.updateMatrixWorld();
      side = sdfFieldAt(wasm, [solid], [solid]);
      // (A box the solid does not reach lies wholly outside it, by the box about its outline; of the rest, which reach outside it is not told.)
      meets = (box, sign) => sign < 0 || cutSolidReaches(cut, box);
      within = (box, sign) => sign < 0 && !cutSolidReaches(cut, box);
    }
    // The shapes as the mesher joins them (connected, in sdf.ts), a bent one by its box grown as far as its bends can move it.
    groups = sdfGroups(models, hierarchy, hierarchy, true, true);
  } catch { return true; }
  // (A form the mesher cannot take, more shapes meeting than it takes, say: as before, and the mesher says why.)
  if (!side || !groups.length || groups.some(group => group.length > MAX_SDF_SHAPES)) return true;
  // Where each shape can hold any of the form: its box grown by the most a blend can swell it (sdf.ts expandedBounds),
  // a converted mesh's with all that is drawn of it (roundedBounds).
  const blend = Math.max(0, ...models.map(mesh => normalizeSDF(mesh.userData.sdf).blend));
  const reach = new Map(groups.flat().map(entry => [entry, entry.localBounds.clone().union(roundedBounds(entry.mesh)).expandByScalar(blend / entry.scale)
    .applyMatrix4(entry.frame).expandByScalar(entry.reach ?? 0)]));
  // (Each bent shape's surface, asked for both sides.)
  const surfaces = new Map<THREE.Mesh, BentSurface>();
  const holds = (sign: 1 | -1) => {
    // A shape wholly on that side holds it.
    if (groups.some(group => group.some(entry => within(entry.bounds, sign)))) return true;
    // Else the shapes that come near it, with all they blend with: none, it holds none.
    const near = groups.filter(group => group.some(entry => meets(reach.get(entry)!, sign)));
    if (!near.length) return false;
    const form = sdfFieldAt(wasm, near.flat().map(entry => entry.mesh), hierarchy);
    if (!form) {
      const beside = near.flatMap(group => group.filter(entry => meets(reach.get(entry)!, sign)).map(entry => ({ entry, group, bends: deformationDescriptor(entry.mesh, hierarchy) ?? [] })));
      // (A converted mesh's or a Cage's surface is not the page's to bend. And a Lattice bends a whole form's surface, what
      // its blends have added with it.)
      if (!beside.length || beside.some(({ entry, group, bends }) => isGridShape(entry.mesh) || group.length > 1 && bends.some(bend => bend.kind === 'lattice'))) return true;
      return beside.some(({ entry: { mesh }, group, bends }) => {
        const surface = surfaces.get(mesh) ?? bentSurface(mesh, bends, side!); surfaces.set(mesh, surface);
        return surfaceReaches(surface, sign, group.length > 1 ? blend : 0);
      });
    }
    const bounds = new THREE.Box3();
    for (const entry of near.flat()) if (meets(reach.get(entry)!, sign)) bounds.union(reach.get(entry)!);
    return fieldReaches(points => {
      const values = form(points), sides = side!(points);
      for (let i = 0; i < values.length; i++) values[i] = Math.max(values[i], sign * sides[i]);
      return values;
    }, bounds);
  };
  // (A form its field cannot be had of: as before, and the mesher says why.)
  try { return holds(1) && holds(-1); } catch { return true; }
}

/** What is asked of a surface in one go: places of it, at rest in its shape's own units, and three of them to each triangle
 * (`corners`); then where the shape's bends take each of those places, and after them each triangle's middle (`now`, in the
 * world), how far the cut's side is from each (`side`), and which triangles are large beside what bends them (`large`). */
type Asked = { places: number[]; corners: number[]; now: Float32Array; side: Float32Array; large: Uint8Array };
type BentSurface = { whole: Asked; ask: (places: number[], corners: number[]) => Asked };

/** The surface of a plain shape, to ask where its clay lies (surfaceReaches), bent as the mesher bends it (volume.ts
 * deformPrimitive). */
function bentSurface(mesh: THREE.Mesh, bends: readonly SDFDeformation[], side: (points: Float32Array) => Float32Array): BentSurface {
  const { kind } = mesh.userData, sdf = normalizeSDF(mesh.userData.sdf), places = plainSurface(kind, sdf, primitiveBounds(kind, sdf).getSize(new THREE.Vector3()).length() / 16);
  const frames = bends.map(bend => new THREE.Matrix4().fromArray(bend.matrix).invert().multiply(mesh.matrixWorld)), place = new THREE.Vector3();
  const ask = (places: number[], corners: number[]): Asked => {
    const points = new Float32Array(places.length + corners.length), large = new Uint8Array(corners.length / 3); points.set(places);
    for (let i = 0; i < corners.length; i++) for (let axis = 0; axis < 3; axis++) points[places.length + i - i % 3 + axis] += places[corners[i] * 3 + axis] / 3;
    let geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(points, 3)).setAttribute('normal', new THREE.BufferAttribute(new Float32Array(points.length), 3));
    bends.forEach((bend, i) => {
      largeBeside(geometry.getAttribute('position').array as Float32Array, corners, frames[i], bend, large);
      const next = bend.kind === 'field' ? fieldGeometry(geometry, frames[i], bend.data) : latticeGeometry(geometry, frames[i], bend.offsets, bend.divisions);
      if (next !== geometry) { geometry.dispose(); geometry = next; }
    });
    const moved = geometry.getAttribute('position'), now = new Float32Array(points.length);
    for (let i = 0; i < moved.count; i++) place.fromBufferAttribute(moved, i).applyMatrix4(mesh.matrixWorld).toArray(now, i * 3);
    geometry.dispose(); return { places, corners, now, side: side(now), large };
  };
  return { whole: ask(places, Array.from({ length: places.length / 3 }, (_, i) => i)), ask };
}

/** Marks (in `large`) the triangles that a bend takes hold of, and that are not small beside it: an eighth of a Field's reach, on
 * all its way, or of a Lattice's cage. What the bend makes of the clay between such a one's corners is not to be told from them
 * and its middle: a small pull in the midst of it leaves all four where they were. */
function largeBeside(points: Float32Array, corners: number[], frame: THREE.Matrix4, bend: SDFDeformation, large: Uint8Array) {
  const spots = [0, 1, 2].map(() => new THREE.Vector3()), box = new THREE.Box3(); let isLarge: () => boolean;
  if (bend.kind === 'field') {
    const { radius, strength, translation, flow } = bend.data, way = new THREE.Box3().setFromPoints([new THREE.Vector3(), new THREE.Vector3().fromArray(translation).multiplyScalar(flow ? strength : 0)]).expandByScalar(radius);
    isLarge = () => Math.max(...spots.map((spot, k) => spot.distanceTo(spots[(k + 1) % 3]))) > radius / 8 && box.intersectsBox(way);
  } else {
    // (What lies beside its cage goes as the nearest place of the cage does: along that axis, as one.)
    isLarge = () => Math.max(...box.max.clampScalar(-.5, .5).sub(box.min.clampScalar(-.5, .5)).toArray()) > 1 / 8;
  }
  for (let i = 0; i < large.length; i++) {
    if (large[i]) continue;
    spots.forEach((spot, k) => spot.fromArray(points, corners[i * 3 + k] * 3).applyMatrix4(frame)); box.setFromPoints(spots);
    if (isLarge()) large[i] = 1;
  }
}

/** Whether a bent shape's surface comes within `room` of where `sign` times the cut's side is negative: asked triangle by
 * triangle, each parted in four, at rest, while it cannot be told (most of a long horn comes out of a few of them). (Its
 * surface is enough: a cutter is as long as the scene, so none lies wholly within the clay.) True where one parted so often
 * still cannot be told, or too many cannot. */
function surfaceReaches({ whole, ask }: BentSurface, sign: 1 | -1, room: number, splits = 8, most = 60000): boolean {
  const [a, b, c, middle, mean] = Array.from({ length: 5 }, () => new THREE.Vector3());
  // (Flat triangles stand for a round surface: a hundredth of the shape's size is more than they can lie off it.)
  const within = room + new THREE.Box3().setFromArray(whole.now as unknown as number[]).getSize(mean).length() / 100;
  for (let asked = whole, split = 0; ; split++) {
    const { places, corners, now, side, large } = asked, next: number[] = [], parts: number[] = [];
    if (corners.length > most * 3 || side.some(far => !(sign * far > within))) return true;
    for (let i = 0; i < corners.length; i += 3) {
      [a, b, c].forEach((corner, k) => corner.fromArray(now, corners[i + k] * 3)); middle.fromArray(now, places.length + i);
      // No place of it is farther from its middle than its corners are, and than three times what the bends have raised that by.
      const raised = mean.copy(a).add(b).add(c).divideScalar(3).distanceTo(middle), off = Math.max(a.distanceTo(middle), b.distanceTo(middle), c.distanceTo(middle));
      if (!large[i / 3] && sign * side[(places.length + i) / 3] > within + (off + 3 * raised) * Math.SQRT2) continue;
      if (split === splits) return true;
      // Its corners and the middles of its sides.
      for (const part of [0, 3, 5, 3, 1, 4, 5, 4, 2, 3, 4, 5]) parts.push(next.length / 3 + part);
      for (const [p, q] of [[0, 0], [1, 1], [2, 2], [0, 1], [1, 2], [2, 0]]) for (let axis = 0; axis < 3; axis++) next.push((places[corners[i + p] * 3 + axis] + places[corners[i + q] * 3 + axis]) / 2);
    }
    if (!parts.length) return false;
    asked = ask(next, parts);
  }
}

// The boxes of converted meshes' rounded triangles, each worked out once (volume-source.ts keeps the triangles, which never change).
const roundedBoxes = new WeakMap<Float32Array, THREE.Box3>();
/** Where a converted mesh with Smooth on (VolumeSettings.smooth) is drawn,
 * in its own units, past its source mesh's box (the box the mesher and the
 * cut tools take for it): the box of its triangles as Smooth rounds them
 * (smooth-source.ts), which are what is converted. A very coarse mesh
 * shaded smooth bulges past its source's box by a few per cent of its
 * largest side (a ball of 36 triangles: 0.07 of 2; one of 10: 0.14), a
 * dense one not at all. Empty for any other shape, and for a converted mesh
 * without Smooth.
 * Its distance grid's surface needs no room beyond the box of the triangles
 * it is converted from: near the box, a node's value (rust/src/volume.rs:
 * its exact signed distance to them, in a band at least two voxels wide) is
 * never less than its signed distance to the plane of any side of the box;
 * blending nodes' values (the display, the mesher) keeps that bound, so
 * nothing past the box is inside. (The display's half floats and blending
 * weights move it by a few thousandths of a voxel at most.) */
export function roundedBounds(mesh: THREE.Mesh): THREE.Box3 {
  if (mesh.userData.kind !== 'sdf-volume' || normalizeVolumeSettings(mesh.userData.volume).smooth !== true) return new THREE.Box3();
  const positions = volumeSourcePositions(mesh, true);
  let box = roundedBoxes.get(positions);
  if (!box) roundedBoxes.set(positions, box = new THREE.Box3().setFromArray(positions));
  return box.clone();
}

// Whether `field` (at world points, xyz each, changing no faster than the
// square root of two per unit length, as a form's field with rounded cuts
// may: rust/src/sdf.rs round_max) is negative anywhere in `box`: false once
// every part of the box lies within a ball about its middle that the field
// there proves wholly positive; true at a negative value, or where parts
// halved `depth` times (or too many) cannot be told.
function fieldReaches(field: (points: Float32Array) => Float32Array, box: THREE.Box3, depth = 6, most = 32768): boolean {
  const half = new THREE.Vector3(), middle = new THREE.Vector3();
  let parts = [box];
  for (let level = 0; parts.length; level++) {
    if (parts.length > most) return true;
    const points = new Float32Array(parts.length * 3);
    parts.forEach((part, i) => part.getCenter(middle).toArray(points, i * 3));
    const values = field(points), next: THREE.Box3[] = [];
    for (const [i, part] of parts.entries()) {
      if (!(values[i] >= 0)) return true;
      part.getSize(half).multiplyScalar(.5); part.getCenter(middle);
      // (With room for the points' and the values' single precision.)
      if (values[i] > half.length() * Math.SQRT2 * 1.001 + (middle.length() + 1) * 1e-5) continue;
      if (level === depth) return true;
      for (let corner = 0; corner < 8; corner++) {
        const min = new THREE.Vector3(corner & 1 ? middle.x : part.min.x, corner & 2 ? middle.y : part.min.y, corner & 4 ? middle.z : part.min.z);
        next.push(new THREE.Box3(min, min.clone().add(half)));
      }
    }
    parts = next;
  }
  return false;
}

function validate(targets: THREE.Mesh[], cutter: THREE.Mesh) {
  if (!isSDF(cutter) || !targets.some(mesh => isSDF(mesh) && (mesh.userData.sdf?.operation ?? 'union') === 'union')) {
    throw new Error('Select additive SDF targets, then select the cutting SDF last.');
  }
}

// The RAM a bake may use: a converted mesh's allowance, or for primitives the
// default one (a shell's two surfaces at a thin wall's detail run to some
// hundreds of thousands of triangles).
function sliceMemoryLimit(objects: THREE.Mesh[]) {
  const settings = objects.filter(object => object.userData.kind === 'sdf-volume').map(object => object.userData.volume);
  return settings.length ? volumeMemoryLimit(settings) / 1048576 : DEFAULT_VOLUME_MEMORY_MB;
}

/** One piece of `targets`, from their surfaces as meshSDFAsync made them
 * (which it disposes), with the modifiers in `context` applied: a single
 * mesh in world space, as Split into Two and Make Panels bake it. Null when
 * it has no triangles. */
export function bakeSDFPiece(surfaces: Map<THREE.Mesh, THREE.BufferGeometry>, targets: THREE.Mesh[], context: THREE.Mesh[]): THREE.BufferGeometry | null {
  return bakePart(surfaces, targets, context, sliceMemoryLimit(targets));
}

function bakePart(surfaces: Map<THREE.Mesh, THREE.BufferGeometry>, targets: THREE.Mesh[], context: THREE.Mesh[], memoryLimitMB: number): THREE.BufferGeometry | null {
      const proxies = context.map(object => {
        const proxy = object.clone(false); proxy.uuid = object.uuid;
        proxy.geometry = sourceGeometry(object);
        proxy.material = Array.isArray(object.material) ? object.material.map(material => material.clone()) : object.material.clone();
        return proxy;
      });
      const evaluator = createModifiers(proxies, undefined, proxy => {
        const original = context.find(mesh => mesh.uuid === proxy.uuid)!;
        return surfaces.get(original);
      });
      try {
        evaluator.update();
        const models = proxies.filter(proxy => targets.some(target => target.uuid === proxy.uuid) && isSDF(proxy));
        const count = models.reduce((sum, mesh) => sum + (mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count), 0);
        if (!count) return null;
        // At least the packed positions/normals and standalone position input
        // coexist. Refuse that lower bound before allocating their buffers.
        if (!Number.isSafeInteger(count) || count * 36 > memoryLimitMB * 1048576)
          throw new Error('Slice exceeds its RAM allowance. Increase the allowance or reduce export detail.');
        const data = new Float32Array(count * 6);
        const point = new THREE.Vector3(), normal = new THREE.Vector3();
        let offset = 0;
        for (const mesh of models) {
          mesh.updateWorldMatrix(true, false);
          const positions = mesh.geometry.getAttribute('position'), normals = mesh.geometry.getAttribute('normal');
          const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
          const mirror = mesh.matrixWorld.determinant() < 0;
          const count = mesh.geometry.index?.count ?? positions.count;
          for (let triangle = 0; triangle < count; triangle += 3) for (let vertex = 0; vertex < 3; vertex++) {
            const element = triangle + (mirror && vertex < 2 ? 1 - vertex : vertex);
            const index = mesh.geometry.index?.getX(element) ?? element;
            point.fromBufferAttribute(positions, index).applyMatrix4(mesh.matrixWorld).toArray(data, offset);
            normal.fromBufferAttribute(normals, index).applyNormalMatrix(normalMatrix).toArray(data, offset + 3);
            offset += 6;
          }
        }
        // Per-owner Float32 coordinates can differ by an ULP after the world
        // transform. Close those matched seams before storing an ordinary mesh;
        // retain every corner's smooth normal and the original triangle order.
        const positions = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) positions.set(data.subarray(i * 6, i * 6 + 3), i * 3);
        const stitched = stitchTriangleSeams(positions, undefined, memoryLimitMB);
        if (stitched.warning) throw new Error(`Unable to close SDF slice: ${stitched.warning}`);
        if (stitched.weldedVertices) for (let i = 0; i < count; i++) data.set(stitched.positions.subarray(i * 3, i * 3 + 3), i * 6);
        const buffer = new THREE.InterleavedBuffer(data, 6);
        const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0))
          .setAttribute('normal', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
        geometry.userData.sdfSmoothNormals = true;
        geometry.computeBoundingBox(); geometry.computeBoundingSphere(); return geometry;
      } finally {
        for (const proxy of proxies) for (const material of Array.isArray(proxy.material) ? proxy.material : [proxy.material]) material.dispose();
        proxies.length = 0; evaluator.update(); surfaces.forEach(geometry => geometry.dispose());
      }
}
