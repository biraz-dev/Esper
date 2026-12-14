import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { wasm } from './slice-kit.mjs';
import { makeScene, whole, sdfFieldAt, sdfFormParts } from './slice-search-kit.mjs';
import { load } from './load-typescript.mjs';

// The meshes (docs/slice-pieces-apart.md, "How it will be proved", 4, and its pick 11: no line along the cut in what is
// exported). Sliced and left in place, a form must leave Esper as the form it was: every corner of its mesh on the
// form's own surface, and the same volume. (The mesh behind the view is not given this care: the display draws the
// form from its distances, and the care costs time at every corner.)
//
// What went wrong before the mesher was given this care: the two pieces read nothing all over the face they share, inside
// the form, and the mesher's search for a corner along a lattice edge came to rest on that sheet, or ran out of turns
// beside it. Corners along the cut line stood inside the form, up to a cell deep: a row of dents.
//
// Scenes of the random search, sliced once by a Line, a Circle or a Poly and left in place, every shape plain. Left out,
// and counted: scenes with a Shell group, which hollows each piece on its own, a wall across its cut (the note's pick 5),
// and scenes with a cutter that has a Blend or a soft cutting group, which rounds each piece on its own where it meets
// the cut (the note's pick 6): in both the pieces in place are not the form it was, by design.
//
// What is held, for every scene:
// - No corner stands on the face the pieces share: inside the form by more than a ten-thousandth (the shapes are
//   about one across) and by more than twice what the form's own mesh strays inside, at a place where the pieces
//   together read less than half as deep as the form does. That is a dent along the cut, and nothing else is: where
//   the mesher strays from a surface in its ordinary way, at a crease say, the pieces read what the form reads.
// - No corner strays ten times as far from the form's surface as the form's own mesh does (or 0.0002 where that is
//   nearer), and the volume is the form's to a hundredth. These two are wide on purpose: the two meshes are not made
//   at the same step (two shapes are given room for a blend between them that one shape alone is not, so at this low
//   Resolution a single shape sliced is meshed a little coarser than before), and a coarser mesh cuts corners a little
//   more. They are there to catch a piece gone missing; the first rule catches the dents.
const { meshSDF } = await load('sdf');
/** A cutter that is not hard: a Subtract without Hard cut, an Intersect without Hard edge (a Slice's own cutters are hard). */
const soft = object => object.userData.sdf?.operation === 'subtract' ? object.userData.sdf.hardCut !== true : object.userData.sdf?.operation === 'intersect' && object.userData.sdf.hardEdge !== true;

/** The mesh of `objects` as they are shown, made to leave Esper as Export STL's is (the last argument: only such a build
 * takes the care along the cut, scripts/slice-apart-outgoing.test.mjs): its corners in the scene's own frame (three
 * numbers each) and its volume. */
function meshed(objects) {
  const made = meshSDF(wasm, sdfFormParts(objects), { resolution: 1 }, undefined, 1, false, objects, false, true), points = [];
  const corner = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  let volume = 0;
  for (const [mesh, geometry] of made) {
    mesh.updateWorldMatrix(true, false);
    const position = geometry.getAttribute('position');
    for (let i = 0; position && i + 2 < position.count; i += 3) {
      for (let k = 0; k < 3; k++) { corner[k].fromBufferAttribute(position, i + k).applyMatrix4(mesh.matrixWorld); points.push(corner[k].x, corner[k].y, corner[k].z); }
      volume += corner[0].dot(corner[1].clone().cross(corner[2])) / 6;
    }
    geometry.dispose();
  }
  return { points: Float32Array.from(points), volume };
}

test('sliced in place, a form is meshed as the form it was: no dent along the cut, and the same volume', t => {
  const KINDS = { line: 'Line', circle: 'Circle', polygon: 'Poly' }, counted = {}, said = [];
  const add = (kind, key, n = 1) => { counted[kind] ??= {}; counted[kind][key] = (counted[kind][key] ?? 0) + n; };
  const most = (kind, key, value) => { counted[kind] ??= {}; counted[kind][key] = Math.max(counted[kind][key] ?? 0, value); };
  // Scenes 1 to 200, and six more that a run over scenes 201 to 1400 found: in each the pass that makes creases crisp
  // had put one to three corners onto the shared face, up to 0.006 inside the form (a place there reads nothing, as a
  // place on the surface does).
  const seeds = [...Array.from({ length: 200 }, (_, i) => i + 1), 351, 453, 527, 831, 937, 1012];
  for (const seed of seeds) {
    const scene = makeScene(seed, { after: 'in place', converted: false, bent: false });
    if (scene.slices.length !== 1 || !scene.plain || scene.after !== 'in place') continue;
    const { objects } = scene, kind = KINDS[scene.slices[0].kind];
    if (objects.some(object => object.userData.sdf?.operation === 'shell')) { add(kind, 'left out: a Shell group (pick 5)'); continue; }
    if (objects.some(soft)) { add(kind, 'left out: a cutter with a Blend, or a soft cutting group (pick 6)'); continue; }
    // The form before the Slice (the first piece with its slice cutter far off, its other side out), and the pieces in place.
    const before = whole(scene, kept => meshed(kept)), now = meshed(objects);
    if (!before.points.length || !now.points.length) { add(kind, 'left out: nothing to mesh'); continue; }
    // How far a mesh's corners stand from the form's own surface: the form's distance at each (0 is on it). And, for
    // the pieces' mesh, the corners on the face the pieces share (see the top of the file).
    const off = (mesh, together, strays = 0) => {
      const values = whole(scene, kept => sdfFieldAt(wasm, sdfFormParts(kept), kept)(mesh.points));
      let inside = 0, outside = 0, shared = 0, deepest = 0;
      for (let i = 0; i < values.length; i++) {
        const value = values[i];
        if (-value > inside) inside = -value; if (value > outside) outside = value;
        if (together && value < -Math.max(1e-4, 2 * strays) && together[i] > value / 2) { shared++; if (-value > deepest) deepest = -value; }
      }
      return { inside, outside, shared, deepest };
    };
    const own = off(before), pieces = off(now, sdfFieldAt(wasm, sdfFormParts(objects), objects)(now.points), own.inside);
    add(kind, 'corners on the face the pieces share', pieces.shared); if (pieces.shared) add(kind, 'scenes with a corner on the face the pieces share');
    most(kind, 'the deepest corner on the face the pieces share', pieces.deepest);
    add(kind, 'scenes'); add(kind, 'corners', now.points.length / 3);
    most(kind, 'the form\'s own mesh: farthest corner inside', own.inside); most(kind, 'the form\'s own mesh: farthest corner outside', own.outside);
    most(kind, 'the pieces in place: farthest corner inside', pieces.inside); most(kind, 'the pieces in place: farthest corner outside', pieces.outside);
    const volume = Math.abs(now.volume - before.volume) / Math.abs(before.volume);
    most(kind, 'volume: widest difference (share of the form)', volume);
    const limit = Math.max(10 * Math.max(own.inside, own.outside), 2e-4);
    if (pieces.shared || pieces.inside > limit || pieces.outside > limit || volume > 1e-2)
      said.push(`scene ${seed} (${scene.made.join('; ')}): ${pieces.shared} corners on the face the pieces share, the deepest ${pieces.deepest} inside the form; a corner ${pieces.inside} inside the form and one ${pieces.outside} outside it (the form's own mesh: ${own.inside}, ${own.outside}); volume ${now.volume} against ${before.volume}`);
  }
  t.diagnostic(JSON.stringify(counted, null, 1));
  assert.deepEqual(said.slice(0, 8), [], `${said.length} scenes`);
  const scenes = Object.values(counted).reduce((sum, entry) => sum + (entry.scenes ?? 0), 0);
  assert.ok(scenes >= 60 && Object.keys(KINDS).every(kind => (counted[KINDS[kind]]?.scenes ?? 0) >= 12), `${scenes} scenes`);
});
