// The random search for Cages (scripts/cage-search.mjs), apart from its run, so that scripts/cage-search.test.mjs can
// hold it: its scenes, how folded each scene's cage is, the Detail each is made at, and the fault it plants to show
// that it finds one.
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { dragged, extent } from './cage-grids.mjs';
import { censusPoses, rng } from './cage-poses.mjs';

const { sdfSeed, NEW_SDF, normalizeSDF } = await load('sdf');
const { CAGE_DETAIL_LEVELS, cageDetailRefusal } = await load('volume-quality');

export const THINGS = ['blended with a shape', 'cut hard', 'cut soft', 'shelled', 'shelled deeper than its band', 'bent by a Field', 'sliced'];
const material = new THREE.MeshMatcapMaterial();
const shape = (kind, sdf, at) => {
  const mesh = new THREE.Mesh(sdfSeed(), material);
  mesh.userData = { kind: `sdf-${kind}`, shading: 'white', parentId: null, sdf: normalizeSDF({ ...NEW_SDF, ...sdf }) };
  mesh.position.copy(at); mesh.updateMatrixWorld();
  return mesh;
};

/**
 * The search's scenes of `cages` (the eleven of scripts/cage-grids.mjs, with the lab's `scripts`): sceneOf(seed) is
 * scene `seed`: its cage's name, its saved record (`base`) and its record as posed, how it was posed, what is done to
 * it, and the scene made around a stand-in (the Cage, or its To SDF mesh). `reach` unset: stage 1's search, scene for
 * scene, draw for draw (one to three points on the cage's outside moved, each by at most 8% of the cage's size along
 * each axis). `reach` a share of the cage's size: stage 1c's (docs/cage-in-esper.md, item F), where even scenes move
 * one to four points by at most that share, and odd scenes take the census's wild pose of their own number
 * (scripts/cage-poses.mjs: scene 157 is census pose 157).
 */
export function searchScenes(scripts, cages, reach) {
  const pose = reach === undefined ? undefined : censusPoses(scripts, cages);
  return function sceneOf(seed) {
    const r = rng(seed), pick = list => list[Math.floor(r() * list.length)];
    let name, base, record, moves, how;
    if (pose && seed % 2 === 1) {
      [name, how, record] = pose(seed);
      base = cages.find(([cage]) => cage === name)[1];
    } else {
      [name, base] = cages[Math.floor(r() * cages.length)];
      record = structuredClone(base);
      const pinned = new Set(record.pins ?? []), outside = [...new Set(scripts.Cage.topology(record).surface.flatMap(face => face.ids))].filter(id => !pinned.has(id));
      moves = 1 + Math.floor(r() * (pose ? 4 : 3));
      const far = extent(record) * (reach ?? .08);
      for (let m = 0; m < moves; m++) record = dragged(record, pick(outside), [0, 1, 2].map(() => (r() * 2 - 1) * far));
      how = `${moves} moved`;
    }
    const thing = THINGS[(seed - 1) % THINGS.length];
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(r() * 6.3, r() * 6.3, r() * 6.3));
    // (Each at its own size, sliced ones too: the cut tools' view in slice-kit.mjs is 8 by 6 across, and a line across a
    // larger form is drawn through pixels beyond it, which serves, as a Line cut's box is made from the scene's bounds
    // (screen-cut.ts). Made a 25th of their size to fit the view, a few millimetres across, all six sliced scenes of the
    // first 42 failed the print check in their second solid, with the Cage and with its To SDF mesh alike; at their own
    // size all passed.)
    const scale = .8 + r() * .4;
    const numbers = Array.from({ length: 8 }, r);
    return { seed, name, base, record, moves, how, thing, made(stand, bounds, band) {
      stand.userData.sdf = normalizeSDF({ ...NEW_SDF });
      stand.quaternion.copy(turn); stand.scale.setScalar(scale); stand.updateMatrixWorld();
      const box = bounds.clone().applyMatrix4(stand.matrixWorld), size = box.getSize(new THREE.Vector3()), across = Math.max(size.x, size.y, size.z);
      const somewhere = new THREE.Vector3(numbers[0], numbers[1], numbers[2]).multiply(size).add(box.min);
      if (thing === 'blended with a shape') {
        const blend = across * (.03 + numbers[3] * .1);
        stand.userData.sdf = normalizeSDF({ ...NEW_SDF, blend });
        return [stand, shape(numbers[4] < .5 ? 'sphere' : 'cube', { radius: across * .2, width: across * .3, height: across * .3, depth: across * .3, blend }, somewhere)];
      }
      if (thing === 'cut hard' || thing === 'cut soft') {
        const at = box.getCenter(new THREE.Vector3()).lerp(somewhere, .6);
        return [stand, shape(numbers[4] < .5 ? 'sphere' : 'cube', { radius: across * .25, width: across * .4, height: across * .4, depth: across * .4, operation: 'subtract',
          ...(thing === 'cut hard' ? { hardCut: true, blend: 0 } : { blend: across * (.02 + numbers[3] * .06) }) }, at)];
      }
      if (thing.startsWith('shelled')) {
        const group = new THREE.Mesh(new THREE.BufferGeometry(), material);
        const wall = band * scale * (thing === 'shelled' ? .3 + numbers[3] * .5 : 1.3 + numbers[3]);
        group.userData = { kind: 'null', shading: 'white', parentId: null, sdf: { operation: 'shell', blend: 0, wall } };
        stand.userData.parentId = group.uuid;
        return [group, stand];
      }
      if (thing === 'bent by a Field') {
        // (As the scene test bends one, scripts/cage-scene.test.mjs: a Field with no surface of its own, as on the page.)
        const field = new THREE.Mesh(new THREE.BufferGeometry(), material);
        field.userData = { kind: 'field', parentId: stand.uuid, field: { translation: [0, 0, .1 + numbers[3] * .25], radius: 1.25 } };
        field.scale.setScalar(across * .3); field.position.copy(somewhere); field.updateMatrixWorld();
        return [stand, field];
      }
      return [stand];
    }, line(box) {
      // (A line across the form, near its middle, in the front view; a Line cut reaches across the whole scene.)
      const middle = box.getCenter(new THREE.Vector3()), angle = numbers[5] * Math.PI, along = new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0).multiplyScalar(2);
      const off = (numbers[6] - .5) * .5 * Math.min(box.max.x - box.min.x, box.max.y - box.min.y);
      const centre = middle.clone().add(new THREE.Vector3(-Math.sin(angle), Math.cos(angle), 0).multiplyScalar(off));
      return [centre.clone().sub(along), centre.clone().add(along)];
    } };
  };
}

/** How folded a scene's cage is, by the lab's own check of its cells (cage.js validateCells, crossing not allowed), as
 * stage 1's reviewers split the search's scenes: 'sound' (its record as posed passes), 'folded as saved' (its saved
 * record fails already: the Needle and the Pinched curl), or 'folded by the drag'. */
export function foldOf(scripts, base, record) {
  const whole = model => { try { scripts.Cage.validateCells(model, model.cells, false); return true; } catch { return false; } };
  return whole(record) ? 'sound' : whole(base) ? 'folded by the drag' : 'folded as saved';
}

/** The level scene `seed` is made at, among those the page allows a Cage whose settled grid would have `sizes` at the
 * levels (CAGE_DETAIL_LEVELS' order; cageDetailRefusal, as the Inspector refuses them): at random among them, drawn
 * apart from the scene's own draws; or `held` (an id) where it is allowed, the finest allowed where it is not. */
export function levelFor(seed, sizes, held) {
  const allowed = CAGE_DETAIL_LEVELS.filter(level => !cageDetailRefusal(sizes, level.id));
  if (!allowed.length) return { allowed };
  if (held !== undefined) return { allowed, level: allowed.find(level => level.id === held) ?? allowed.at(-1) };
  return { allowed, level: allowed[Math.floor(rng(seed * 101 + 7)() * allowed.length)] };
}

/** `built` (a Cage's grid as cage-build.ts makes it) with its grid made `by` times its size about its middle, in the
 * stored grid's own head (rust/src/volume.rs Grid::read: nodes along each axis at bytes 8 to 20, the first node at 32
 * to 56, the step at 56), and the step it is exported at with it; its surface left as it was. The search's planted
 * fault: every scene should find it. */
export function plantedSmall(built, by = .99) {
  const grid = built.grid.slice(), view = new DataView(grid.buffer, grid.byteOffset, grid.byteLength);
  const voxel = view.getFloat64(56, true);
  for (let axis = 0; axis < 3; axis++) {
    const nodes = view.getInt32(8 + 4 * axis, true), first = view.getFloat64(32 + 8 * axis, true), middle = first + (nodes - 1) * voxel / 2;
    view.setFloat64(32 + 8 * axis, middle - (middle - first) * by, true);
  }
  view.setFloat64(56, voxel * by, true);
  return { ...built, grid, voxel: built.voxel * by };
}
