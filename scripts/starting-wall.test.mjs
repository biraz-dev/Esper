import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The wall a new hollow form starts with: one rule (src/hollower.ts
// defaultWall), read by Shell and by a null set to Shell in the Inspector
// (src/export-selection.ts defaultShellWall) and by the Hollower's slider
// (thicknessRange). The owner's pick of 13 December: a twentieth of the
// smallest side, to the nearest half millimetre. Under 10 mm of smallest side
// it stays as it was, to one significant figure, so a tiny form still gets a
// wall in proportion; and with nothing to size it by, 2.5 mm, as before.
// (Before, a twentieth to one significant figure whatever the size: a new
// 50 mm ball began at 3 mm through Shell, its own 2.5 rounded up, and at 2 mm
// through the Hollower, whose mesh measures a hair under 50.)
const { defaultWall, thicknessRange, prepareHollow } = await load('hollower');
const { defaultShellWall } = await load('export-selection');
const { meshSDF, sdfSeed } = await load('sdf');
const { primitiveBounds } = await load('sdf-primitives');
const { stitchTriangleSeams } = await load('mesh-seams');
const { captureSceneObjects, restoreSceneObject } = await load('scene-state');
const { encodeProject, decodeProject } = await load('project');
const rust = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;

/** A form `side` mm along every side. */
const cube = side => [side, side, side];

test('a new hollow form starts with a wall a twentieth of its smallest side, to the nearest half millimetre', () => {
  // The owner's examples: 50 mm and 49.2 mm both give 2.5; 60 gives 3; 70 gives 3.5; 300 gives 15.
  for (const [side, wall] of [[50, 2.5], [49.2, 2.5], [60, 3], [70, 3.5], [300, 15]]) assert.equal(defaultWall(cube(side)), wall, `${side} mm`);
  // The smallest side sizes it, whichever it is.
  assert.equal(defaultWall([100, 80, 120]), 4);
  assert.equal(defaultWall([340, 320, 50]), 2.5);
  assert.equal(defaultWall([50, 300, 300]), 2.5);
  // To the nearest: a twentieth of 2.6 or 2.7 goes down to 2.5, of 2.8 or 2.9 up to 3.
  for (const [side, wall] of [[41, 2], [44, 2], [46, 2.5], [52, 2.5], [54, 2.5], [56, 3], [58, 3], [64, 3], [66, 3.5], [128, 6.5], [200, 10], [296, 15]])
    assert.equal(defaultWall(cube(side)), wall, `${side} mm`);
  // The shapes as Create makes them: a ball 50 across, a box 30, a cylinder and a cone 40 by 50, a ring 48 by 12, a drawn outline 25 high.
  for (const [what, extent, wall] of [['ball', cube(50), 2.5], ['box', cube(30), 1.5], ['cylinder', [40, 50, 40], 2], ['ring', [48, 12, 48], 0.5], ['outline', [60, 25, 40], 1.5]])
    assert.equal(defaultWall(extent), wall, what);
});

test('the boundary: from 10 mm of smallest side up, where a twentieth is half a millimetre, the wall comes in half millimetres', () => {
  assert.equal(defaultWall(cube(10)), 0.5);
  for (const [side, wall] of [[10.01, 0.5], [11, 0.5], [12, 0.5], [13.6, 0.5], [14.9, 0.5], [15, 1], [16, 1], [20, 1], [24.9, 1], [25, 1.5]])
    assert.equal(defaultWall(cube(side)), wall, `${side} mm`);
  // Across it the wall does not jump: a hair under 10 mm gives the same half millimetre.
  for (const side of [9.5, 9.9, 9.99, 9.9999]) assert.equal(defaultWall(cube(side)), 0.5, `${side} mm`);
});

test('under 10 mm of smallest side the wall is as it was: a twentieth to one significant figure, two where it begins with 1', () => {
  for (const [side, wall] of [[9, 0.5], [8.9, 0.4], [8, 0.4], [7.2, 0.4], [6, 0.3], [5, 0.3], [4, 0.2], [3, 0.15], [2.4, 0.12], [2, 0.1], [1.4, 0.07],
    [0.5, 0.03], [0.289, 0.014], [0.02, 0.001], [0.0003, 0.000015], [1e-6, 5e-8]])
    assert.equal(defaultWall(cube(side)), wall, `${side} mm`);
  // As the tests of before had them (plain units then): the small forms keep their walls to the digit.
  assert.equal(defaultWall([2.9, 2.18, 1.4]), 0.07);
  assert.equal(defaultWall([2, 2.4, 2]), 0.1);
  assert.equal(defaultWall([2.887, 0.289, 2.887]), 0.014);
});

test('under 10 mm too a half-way size goes up, and so does one measured a hair short of it', () => {
  // A twentieth half-way between two walls: 0.25, 0.35 and 0.45 mm to one figure, 0.125 mm to two.
  for (const [side, wall] of [[5, 0.3], [7, 0.4], [9, 0.5], [2.5, 0.13], [0.5, 0.03], [0.05, 0.003]]) assert.equal(defaultWall(cube(side)), wall, `${side} mm`);
  // The same balls as the Hollower measures their meshes (5, 7 and 9 mm across: 0.0007% short): the ball's own wall.
  assert.equal(defaultWall([4.99996, 4.99996, 4.99996]), 0.3);
  assert.equal(defaultWall([6.99995, 6.99995, 6.99995]), 0.4);
  assert.equal(defaultWall([8.99993, 8.99993, 8.99993]), 0.5);
  // A size plainly under half-way goes down.
  for (const [side, wall] of [[4.98, 0.2], [6.98, 0.3], [8.98, 0.4], [2.49, 0.12]]) assert.equal(defaultWall(cube(side)), wall, `${side} mm`);
});

test('whatever its size, a form gets a real thickness in proportion to it, and a larger form never a thinner wall', () => {
  let last = 0, count = 0;
  for (let side = 1e-9; side < 20000; side *= 1.01) {
    const wall = defaultWall([side * 3, side, side * 2]), twentieth = side / 20;
    assert.ok(Number.isFinite(wall) && wall > 0, `${side} mm: ${wall}`);
    if (twentieth >= 0.5) {
      assert.ok(Number.isInteger(wall * 2), `${side} mm: ${wall} is a whole number of half millimetres`);
      assert.ok(Math.abs(wall - twentieth) < 0.28, `${side} mm: ${wall} is the half millimetre nearest ${twentieth}`);
    } else assert.ok(Math.abs(wall - twentieth) <= twentieth * (0.2 + 2e-3), `${side} mm: ${wall} is within a fifth of ${twentieth}, and the hair a half-way size is allowed`);
    assert.ok(wall >= last, `${side} mm: ${wall} after ${last}`);
    last = wall; count++;
  }
  assert.ok(count > 3000);
});

test('with nothing to size it by the wall is 2.5 mm, as before: never 0, never negative, never NaN', () => {
  for (const [what, extent] of [['no size at all', [0, 0, 0]], ['a flat thing', [50, 0, 50]], ['a side below nothing', [-4, 20, 20]],
    ['a side that is no number', [NaN, 50, 50]], ['every side endless', [Infinity, Infinity, Infinity]], ['a side endlessly below nothing', [-Infinity, 50, 50]],
    ['no sides', []], ['a side left out', [50, undefined, 50]]]) {
    const wall = defaultWall(extent);
    assert.ok(Number.isFinite(wall) && wall > 0, `${what}: ${wall}`);
    assert.equal(wall, 2.5, what);
  }
  // An endless side beside real ones is not the smallest: the others size it.
  assert.equal(defaultWall([Infinity, 60, 80]), 3);
  // Through a new Shell: one holding nothing, and one whose only shape has no thickness.
  const shell = group({ operation: 'shell' }), flat = model('sphere', { radius: 25 }); flat.userData.parentId = shell.uuid; flat.scale.y = 0; flat.updateMatrixWorld();
  assert.equal(defaultShellWall(shell, [shell], exact), 2.5);
  assert.equal(defaultShellWall(shell, [shell, flat], exact), 2.5);
  // Through the Hollower: its slider starts at a real thickness it can reach, whatever it is told the size is.
  for (const max of [[0, 0, 0], [NaN, 50, 50], [Infinity, Infinity, Infinity], [-4, 20, 20]]) {
    const range = thicknessRange({ step: 0.4, deepest: 25, min: [0, 0, 0], max });
    assert.ok(Number.isFinite(range.initial) && range.initial >= range.min && range.initial <= range.max, `${max}: ${range.initial}`);
  }
  dispose([shell, flat]);
});

test('a half-way size goes up, and so does one measured a hair short of it; nothing more than a hair', () => {
  // A twentieth exactly between two half millimetres: up.
  for (const [side, wall] of [[15, 1], [25, 1.5], [35, 2], [45, 2.5], [55, 3], [65, 3.5], [75, 4], [105, 5.5]]) assert.equal(defaultWall(cube(side)), wall, `${side} mm`);
  // The same balls as the Hollower measures their meshes, whose corners lie just inside the form (15, 45, 55 and
  // 75 mm across: short by up to 0.003%): the wall of the ball itself, not half a millimetre under it.
  assert.equal(defaultWall([14.99998, 14.99957, 14.99957]), 1);
  assert.equal(defaultWall([44.99995, 44.9987, 44.9987]), 2.5);
  assert.equal(defaultWall([55.00041, 54.99868, 54.99836]), 3);
  assert.equal(defaultWall([75.00056, 74.9982, 74.99777]), 4);
  // A size plainly under half-way goes down, as the nearest half millimetre has it.
  for (const [side, wall] of [[14.9, 0.5], [44.9, 2], [54.9, 2.5], [74.8, 3.5], [104.7, 5]]) assert.equal(defaultWall(cube(side)), wall, `${side} mm`);
  // And the hair never moves a size that is nowhere near half-way, however large the form.
  for (const side of [1000, 2000, 5000, 10000, 20000, 1e6]) assert.equal(defaultWall(cube(side)), side / 20, `${side} mm`);
});

function model(kind, sizes = {}) {
  const object = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation: 'union', ...sizes }, parentId: null };
  object.updateMatrixWorld();
  return object;
}
function group(parameters) {
  const object = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: 'null', ...(parameters ? { sdf: parameters } : {}) };
  return object;
}
const dispose = objects => objects.forEach(object => { object.geometry.dispose(); object.material.dispose(); });
/** A shape's own box, as the page hands a new Shell one for a shape the GPU draws (main.ts shellShapeBounds). */
const exact = mesh => { mesh.updateWorldMatrix(true, false); return primitiveBounds(mesh.userData.kind, mesh.userData.sdf).applyMatrix4(mesh.matrixWorld); };
/** The shape meshed as Export STL writes it, at the Detail a new scene has: its corners, nine floats a triangle. */
function meshed(shape) {
  const parts = [];
  for (const [mesh, geometry] of meshSDF(rust, [shape], {})) {
    const p = (geometry.index ? geometry.toNonIndexed() : geometry).getAttribute('position');
    for (let i = 0; i < p.count; i++) parts.push(...new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).toArray());
    geometry.dispose();
  }
  return stitchTriangleSeams(Float32Array.from(parts)).positions;
}

// The fault the rule mends, on real forms: Shell sizes a shape by its own box (or, with meshes drawn, by the box of
// the mesh on screen), the Hollower by the mesh Export STL writes, which measures a hair differently.
test('Shell and the Hollower start the same form at the same wall: its own box, the mesh on screen and the mesh exported give one answer', { timeout: 300_000 }, () => {
  const forms = [
    ['a new ball, 50 mm', model('sphere', { radius: 25 }), 2.5],
    ['a ball of 60 mm', model('sphere', { radius: 30 }), 3],
    // Half-way sizes, where the meshes' hair under decides nothing either.
    ['a ball of 15 mm', model('sphere', { radius: 7.5 }), 1],
    ['a ball of 45 mm', model('sphere', { radius: 22.5 }), 2.5],
    ['a ball of 55 mm', model('sphere', { radius: 27.5 }), 3],
    ['a ball of 75 mm', model('sphere', { radius: 37.5 }), 4],
    // The boundary itself, and a box and a cylinder.
    ['a ball of 10 mm', model('sphere', { radius: 5 }), 0.5],
    ['a box of 45 mm', model('cube', { width: 45, height: 45, depth: 45 }), 2.5],
    ['a cylinder 45 mm across and 55 high', model('cylinder', { topRadius: 22.5, bottomRadius: 22.5, height: 55 }), 2.5],
    // Under 10 mm, half-way sizes again: a twentieth of 0.25, 0.35 and 0.45 mm.
    ['a ball of 5 mm', model('sphere', { radius: 2.5 }), 0.3],
    ['a ball of 9 mm', model('sphere', { radius: 4.5 }), 0.5],
    ['a cylinder 7 mm across and 8.4 high', model('cylinder', { topRadius: 3.5, bottomRadius: 3.5, height: 8.4 }), 0.4],
  ];
  for (const [what, shape, wall] of forms) {
    const shell = group({ operation: 'shell' }); shape.userData.parentId = shell.uuid;
    assert.equal(defaultShellWall(shell, [shell, shape], exact), wall, `${what}: Shell, by the shape's own box`);
    const triangles = meshed(shape), drawn = new THREE.Box3().setFromArray(triangles);
    assert.equal(defaultShellWall(shell, [shell, shape], () => drawn.clone()), wall, `${what}: Shell, by the mesh on screen (${drawn.getSize(new THREE.Vector3()).toArray()})`);
    const hollow = prepareHollow(triangles, 300_000), measured = hollow.info.max.map((v, k) => v - hollow.info.min[k]);
    try { assert.equal(thicknessRange(hollow.info).initial, wall, `${what}: the Hollower, which measures ${measured}`); } finally { hollow.release(); }
    dispose([shell, shape]);
  }
});

test('the Hollower\'s slider starts at the rule\'s wall, within what it can reach', () => {
  // A new ball as the Hollower measures it on its 3 million points: 2.5 mm (it was 2: a twentieth of 2.49998, rounded to one figure).
  assert.equal(thicknessRange({ step: 0.368, deepest: 24.9661, min: [-25.00075, -25.00049, -24.99982], max: [25.00074, 25.00049, 24.99982] }).initial, 2.5);
  assert.equal(thicknessRange({ step: 0.5, deepest: 40, min: [0, 0, 0], max: [100, 80, 120] }).initial, 4);
  assert.equal(thicknessRange({ step: 2.2, deepest: 148, min: [0, 0, 0], max: [300, 300, 350] }).initial, 15);
  // No thinner than a sample and a half of its own grid, no thicker than the form is deep: a plate 72 mm wide and 7.2 thick.
  const plate = thicknessRange({ step: 0.31, deepest: 3.6, min: [0, 0, 0], max: [72, 7.2, 72] });
  assert.equal(defaultWall([72, 7.2, 72]), 0.4);
  assert.equal(plate.initial, 0.31 * 1.5);
  assert.equal(thicknessRange({ step: 0.1, deepest: 1, min: [0, 0, 0], max: [50, 50, 50] }).initial, 0.95);
});

// A wall once given is its Shell's own. Undo, Redo and the clipboard keep scenes as captureSceneObjects takes them and
// restoreSceneObject puts them back; a project file as encodeProject writes them. Neither asks the rule.
test('a wall already set is never worked out again: a scene taken and put back, and a project saved and opened, keep the wall they were given', () => {
  // A Shell over a new ball, its wall set to one the rule would not give it, and a baked ball with a wall of its own.
  const shell = group({ operation: 'shell', blend: 0, wall: 7.3 }), ball = model('sphere', { radius: 25 }), baked = model('sphere', { radius: 25, wall: 1.7 });
  shell.name = 'Shell'; ball.name = 'Ball'; baked.name = 'Baked'; ball.userData.parentId = shell.uuid;
  // (A project file keeps each object's own geometry: the null's, as the page gives it one.)
  shell.geometry.dispose(); shell.geometry = new THREE.BoxGeometry();
  for (const object of [shell, ball, baked]) object.userData.shading = 'white';
  const objects = [shell, ball, baked];
  assert.notEqual(defaultShellWall(shell, objects, exact), 7.3, 'the rule would give this Shell another wall');
  const taken = captureSceneObjects(objects);
  assert.equal(taken[0].sdf.wall, 7.3); assert.equal(taken[2].sdf.wall, 1.7);
  const back = taken.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial()));
  assert.deepEqual(back[0].userData.sdf, { blend: 0, operation: 'shell', wall: 7.3 });
  assert.equal(back[2].userData.sdf.wall, 1.7);
  // Taken again from what was put back (an Undo, then a Redo): the same.
  assert.deepEqual(captureSceneObjects(back).map(row => row.sdf), taken.map(row => row.sdf));
  const scene = { objects: taken, selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } };
  const opened = decodeProject(encodeProject(scene)).scene.objects;
  assert.deepEqual(opened[0].sdf, { blend: 0, operation: 'shell', wall: 7.3 });
  assert.equal(opened[2].sdf.wall, 1.7);
  dispose([...objects, ...back]);
});

// Where the rule is asked: only where a new Shell or a new hollow is made. A new caller must be looked at (does it
// start a new wall, or would it write over one that is set?) before it is added here.
test('the rule is asked for in three places only: the Shell command, a null set to Shell in the Inspector, and the Hollower as it opens', () => {
  const folder = new URL('../src/', import.meta.url);
  const calls = name => readdirSync(folder).filter(file => file.endsWith('.ts')).sort().flatMap(file => {
    const text = readFileSync(new URL(file, folder), 'utf8');
    return Array.from(text.matchAll(new RegExp(`(function )?\\b${name}\\(`, 'g'))).filter(match => !match[1]).map(() => file);
  });
  assert.deepEqual(calls('defaultWall'), ['export-selection.ts', 'hollower.ts'], 'defaultShellWall, and the Hollower\'s thicknessRange');
  assert.deepEqual(calls('defaultShellWall'), ['main-arrange.ts', 'main-tools.ts'], 'the Shell command, and the Inspector');
  assert.deepEqual(calls('thicknessRange'), ['hollower-panel.ts'], 'the Hollower, once as it opens');
  // The Inspector hands the rule's wall over only as what stands in for a wall that is not there: one typed, or the
  // Shell's own, comes first (shell-wall.test.mjs runs it).
  const tools = readFileSync(new URL('main-tools.ts', folder), 'utf8');
  assert.match(tools, /normalizeShellSDF\(\{ operation, wall: patch\.wall \?\? current\?\.wall \}, defaultShellWall\(mesh, objects, shellShapeBounds\)\)/);
});
