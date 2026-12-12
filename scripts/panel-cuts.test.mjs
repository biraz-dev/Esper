import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Panels (src/panel-cuts.ts): Panel cuts split a form into pieces that print
// apart, each cut with flat faces and, set to Keys, registration keys along
// the middle of the wall: half balls standing out of the piece below the
// plane into sockets a little larger in the piece above.
const { panelPieces, panelKeys, pieceCutters, keyDepth, heightAbove, keysBetween, planeCrosses, panelDefaults, boxCells } = await load('panel-cuts');
const { normalizePanelSDF, sdfAddingSolids } = await load('sdf-scope');
const { meshSDF, sdfFieldAt, sdfSeed, sdfSolidBounds, normalizeSDF } = await load('sdf');
const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;

const settings = (joint = 'keys', key = .12, spacing = .6, clearance = .01) => normalizePanelSDF({ operation: 'panel', joint, key, spacing, clearance });
const plane = (normal, origin = [0, 0, 0], panel = settings()) => ({ id: THREE.MathUtils.generateUUID(), origin: new THREE.Vector3(...origin), normal: new THREE.Vector3(...normal).normalize(), settings: panel });
// A unit ball's field, and its shell with a 0.2 wall (the solid within 0.2 of its surface, inside).
const ballField = points => Float32Array.from({ length: points.length / 3 }, (_, i) => Math.hypot(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]) - 1);
const shellField = points => ballField(points).map(v => Math.max(v, -v - .2));
const box = new THREE.Box3(new THREE.Vector3(-1.1, -1.1, -1.1), new THREE.Vector3(1.1, 1.1, 1.1));

test('the pieces are the cells of the planes that hold some of the form', async () => {
  assert.deepEqual(await panelPieces([plane([0, 1, 0])], ballField, box, .05), [[false], [true]]);
  // Two cuts across each other: four quarters.
  assert.equal((await panelPieces([plane([0, 1, 0]), plane([1, 0, 0])], ballField, box, .05)).length, 4);
  // A cut that misses the form leaves it whole.
  assert.deepEqual(await panelPieces([plane([0, 1, 0], [0, 1.5, 0])], ballField, box, .05), [[false]]);
  // A shell's hollow holds nothing: a cut through its cavity alone, a little
  // above the middle, still parts it in two.
  assert.equal((await panelPieces([plane([0, 1, 0], [0, .3, 0])], shellField, box, .05)).length, 2);
  // A field that answers later (the worker's, for converted meshes) gives the same.
  const later = points => new Promise(resolve => setTimeout(() => resolve(ballField(points)), 0));
  assert.deepEqual(await panelPieces([plane([0, 1, 0])], later, box, .05), [[false], [true]]);
});

test('a keyed cut that misses the form is told apart from one with no room for its keys', async () => {
  // One cut through the shell's middle, one keyed cut above it all: two pieces, and the second cut crosses neither.
  const through = plane([0, 1, 0], [0, .1, 0]), above = plane([0, 1, 0], [0, 1.5, 0]);
  const pieces = await panelPieces([through, above], shellField, box, .05);
  assert.equal(pieces.length, 2);
  assert.equal(planeCrosses(pieces, 0), true);
  assert.equal(planeCrosses(pieces, 1), false);
  // It has no keys, as a cut through too thin a wall has none: only planeCrosses tells the two apart.
  assert.equal((await panelKeys([through, above], shellField, box)).filter(key => key.plane === 1).length, 0);
});

test('keys run along the middle of the wall, a spacing apart, deep enough for their sockets', async () => {
  const cut = plane([0, 1, 0], [0, .1, 0]), keys = await panelKeys([cut], shellField, box);
  // The ring where the plane meets the wall's middle: radius sqrt(0.9^2 - 0.1^2).
  const ring = Math.sqrt(.81 - .01), around = 2 * Math.PI * ring;
  assert(keys.length >= Math.floor(around / (2 * .6)) && keys.length <= Math.ceil(around / .6), `${keys.length} keys`);
  for (const key of keys) {
    assert(Math.abs(heightAbove(cut, key.center)) < 1e-6, 'on the plane');
    assert(Math.abs(Math.hypot(key.center.x, key.center.z) - ring) < .05, `in the wall's middle: ${key.center.toArray()}`);
    assert(shellField(Float32Array.from(key.center.toArray()))[0] <= -keyDepth(cut.settings), 'deep enough');
  }
  for (const [i, a] of keys.entries()) for (const b of keys.slice(i + 1)) assert(a.center.distanceTo(b.center) >= .6 - 1e-9, 'a spacing apart');
  // Keys too large for the wall: none.
  assert.equal((await panelKeys([plane([0, 1, 0], [0, .1, 0], settings('keys', .3))], shellField, box)).length, 0);
  // A butt joint has none.
  assert.equal((await panelKeys([plane([0, 1, 0], [0, .1, 0], settings('butt'))], shellField, box)).length, 0);
});

test('keys keep clear of the other cuts, and join the two pieces either side of theirs', async () => {
  const across = plane([0, 1, 0], [0, .1, 0]), down = plane([1, 0, 0], [0, 0, 0], settings('butt'));
  const keys = await panelKeys([across, down], shellField, box);
  assert(keys.length >= 4, `${keys.length} keys`);
  for (const key of keys) assert(Math.abs(heightAbove(down, key.center)) >= 2 * keyDepth(across.settings), 'clear of the other cut');
  // Each quarter takes the keys on its side of the other cut.
  const left = keysBetween(keys, [false, false], 0), right = keysBetween(keys, [false, true], 0);
  assert.equal(left.length + right.length, keys.length);
  assert(left.every(key => key.center.x < 0) && right.every(key => key.center.x > 0));
});

test('a piece below a keyed cut keeps its keys in a hard-cutting group; the piece above takes the sockets', async () => {
  const cut = plane([0, 1, 0], [0, .1, 0]), keys = await panelKeys([cut], shellField, box);
  const below = pieceCutters([cut], keys, [false], 10), above = pieceCutters([cut], keys, [true], 10);
  assert.equal(below.nulls.length, 1);
  assert.deepEqual(below.nulls[0].userData.sdf, { blend: 0, operation: 'subtract', hardCut: true });
  const [block, ...balls] = below.shapes;
  assert.equal(block.userData.parentId, below.nulls[0].uuid);
  assert.equal(block.userData.sdf.operation, 'union');
  assert.equal(balls.length, keys.length);
  assert(balls.every(ball => ball.userData.parentId === below.nulls[0].uuid && ball.userData.sdf.hardCut && Math.abs(ball.scale.x - .06) < 1e-12));
  // The block lies above the plane: its centre half its reach up.
  assert(Math.abs(block.position.y - (.1 + 5)) < 1e-9);
  assert.equal(above.nulls.length, 0);
  assert.equal(above.shapes.length, 1 + keys.length);
  assert(above.shapes.slice(1).every(ball => ball.userData.parentId === null && Math.abs(ball.scale.x - (.06 + .01)) < 1e-12));
  // Butt joints: the blocks alone.
  const butt = plane([0, 1, 0], [0, .1, 0], settings('butt'));
  assert.equal(pieceCutters([butt], [], [false], 10).shapes.length, 1);
});

// The scene's parts: a unit ball in a null set to Shell with a 0.2 wall.
function shellScene() {
  const shell = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  shell.userData = { kind: 'null', sdf: { blend: 0, operation: 'shell', wall: .2 }, parentId: null };
  const ball = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  ball.userData = { kind: 'sdf-sphere', sdf: { blend: 0, operation: 'union' }, parentId: shell.uuid };
  ball.updateMatrixWorld(true);
  return { shell, ball };
}
function worldPoints(mesh, geometry) {
  mesh.updateWorldMatrix(true, false);
  const p = geometry.getAttribute('position'), out = [];
  for (let i = 0; i < p.count; i++) out.push(new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld));
  return out;
}

test('a shell cut by a keyed plane meshes as two pieces: keys standing out of the lower, sockets in the upper', async () => {
  const { shell, ball } = shellScene();
  const field = sdfFieldAt(wasm, [ball], [shell, ball]);
  assert(field, 'the field is evaluated in Rust');
  // The field from Rust is the shell's.
  const probe = Float32Array.from([0, .9, 0, 0, 0, 0, 0, 1.2, 0, .5, .5, .5]);
  const values = field(probe), expected = shellField(probe);
  for (let i = 0; i < values.length; i++) assert(Math.abs(values[i] - expected[i]) < 1e-5, `${values[i]} vs ${expected[i]}`);
  const cut = plane([0, 1, 0], [0, .1, 0]);
  const pieces = await panelPieces([cut], field, box, .1), keys = await panelKeys([cut], field, box);
  assert.equal(pieces.length, 2);
  assert(keys.length >= 4, `${keys.length} keys`);
  const r = cut.settings.key / 2, c = cut.settings.clearance;
  const near = (point, radius) => keys.some(key => key.center.distanceTo(point) <= radius);
  for (const sides of pieces) {
    const { shapes, nulls } = pieceCutters([cut], keys, sides, 10);
    const output = meshSDF(wasm, [ball, ...shapes], { resolution: 3 }, undefined, 1, false, [shell, ball, ...nulls, ...shapes]);
    try {
      const points = worldPoints(ball, output.get(ball));
      assert(points.length > 1000, `${points.length} vertices`);
      if (!sides[0]) {
        // Below: flat at the plane but for the keys, half balls up to r above it.
        const top = points.reduce((most, p) => Math.max(most, p.y), -Infinity);
        assert(Math.abs(top - (.1 + r)) < .015, `the keys reach ${top}`);
        for (const p of points) if (p.y > .1 + .01) assert(near(p, r + .02), `above the plane only at a key: ${p.toArray()}`);
      } else {
        // Above: nothing below the plane; the sockets go r + c up into it.
        const bottom = points.reduce((least, p) => Math.min(least, p.y), Infinity);
        assert(bottom > .1 - .01, `nothing below the plane: ${bottom}`);
        const sockets = points.filter(p => p.y > .1 + r * .8 && p.y < .1 + r + c + .015 && near(p, r + c + .02));
        assert(sockets.length > 20, `${sockets.length} vertices on the sockets' tops`);
      }
    } finally { output.forEach(geometry => geometry.dispose()); }
  }
});

// A scene object placed and sized alike on every axis, with the id its shapes are ordered by.
function placed(id, kind, sdf, parentId = null, position = [0, 0, 0], scale = 1) {
  const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  mesh.uuid = id; mesh.userData = { kind, ...(sdf ? { sdf } : {}), parentId };
  mesh.position.fromArray(position); mesh.scale.setScalar(scale); mesh.updateMatrixWorld(true);
  return mesh;
}

test('the field Panels read joins only the shapes that meet: a wide blend far away leaves a hard crease hard', () => {
  // Two balls joined without a blend, and 20 units away a ball that blends widely, whose id sorts first.
  const far = placed('a-far', 'sdf-sphere', { blend: .3, operation: 'union' }, null, [20, 0, 0], .5);
  const left = placed('b-left', 'sdf-sphere', { blend: 0, operation: 'union' }, null, [-.3, 0, 0], .5);
  const right = placed('c-right', 'sdf-sphere', { blend: 0, operation: 'union' }, null, [.3, 0, 0], .5);
  const field = sdfFieldAt(wasm, [far, left, right], [far, left, right]);
  let seed = 7; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const points = new Float32Array(4000 * 3).map(() => (random() - .5) * 2.2), values = field(points);
  let worst = 0;
  for (let i = 0; i < values.length; i++) {
    const [x, y, z] = points.subarray(i * 3, i * 3 + 3);
    worst = Math.max(worst, Math.abs(values[i] - Math.min(Math.hypot(x + .3, y, z) - .5, Math.hypot(x - .3, y, z) - .5)));
  }
  assert(worst < 1e-5, `the two balls' plain union, off by ${worst}`);
  // The far ball is in the field too: where it is nearer, it decides.
  const there = field(Float32Array.from([20, 0, 0, 19, 0, 0]));
  assert(Math.abs(there[0] + .5) < 1e-5 && Math.abs(there[1] - .5) < 1e-5, `${there}`);
});

test('the field Panels read folds a cutting group\'s shapes as the mesher does, wherever their ids sort', () => {
  // A cube and a ball at the root; a group holding a ball that blends widely and a Subtract
  // group with one shape. That shape only cuts: the mesher folds it after the solids.
  for (const id of ['b-cutter', 'z-cutter']) {
    const group = placed('G', 'null'), cutting = placed('A', 'null', { blend: 0, operation: 'subtract' }, 'G');
    const shapes = [
      placed('a-cube', 'sdf-cube', { blend: 0, operation: 'union', width: .8, height: .6, depth: .7 }, null, [-.55, 0, 0]),
      placed(id, 'sdf-sphere', { blend: 0, operation: 'union' }, 'A', [.9, .9, 0], .3),
      placed('c-ball', 'sdf-sphere', { blend: 0, operation: 'union' }, null, [0, .45, 0], .4),
      placed('d-ball', 'sdf-sphere', { blend: .3, operation: 'union' }, 'G', [.6, 0, 0], .45),
    ], objects = [group, cutting, ...shapes];
    const output = meshSDF(wasm, shapes, { resolution: 2 }, undefined, 1, false, objects);
    try {
      const vertices = shapes.flatMap(mesh => worldPoints(mesh, output.get(mesh)));
      assert(vertices.length > 1000, `${vertices.length} vertices`);
      // The mesher puts its vertices where the field is nothing: there, the field Panels read is too.
      const values = sdfFieldAt(wasm, shapes, objects)(Float32Array.from(vertices.flatMap(point => point.toArray())));
      const worst = values.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
      assert(worst < 1e-3, `with the cutting shape named ${id}, the field at the mesh's vertices reaches ${worst}`);
    } finally { output.forEach(geometry => geometry.dispose()); }
  }
});

test('Panel cut settings fall back where missing or invalid, and are nulls only', () => {
  assert.equal(normalizePanelSDF({ operation: 'shell', wall: .1 }), null);
  assert.deepEqual(normalizePanelSDF({ operation: 'panel', joint: 'glue', key: -1, spacing: 'far', clearance: -2 }, { key: .3, spacing: 2, clearance: .02 }),
    { blend: 0, operation: 'panel', joint: 'keys', key: .3, spacing: 2, clearance: .02 });
  assert.equal(normalizePanelSDF({ operation: 'panel', joint: 'butt', clearance: 0 }).clearance, 0);
  assert.equal(normalizePanelSDF({ operation: 'panel', key: 5000 }).key, 1000);
});

test('a cut whose plus lies far along its plane from the form still cuts it: the blocks stand over the form', async () => {
  // A unit ball cut level through its middle by a cut moved 8 units sideways along its own plane: the plane
  // still crosses the ball (the pieces are found from it), so the blocks must reach the ball too.
  const ball = placed('ball', 'sdf-sphere', { blend: 0, operation: 'union' });
  const field = sdfFieldAt(wasm, [ball], [ball]);
  const cut = plane([0, 1, 0], [8, 0, 0], settings('butt'));
  const pieces = await panelPieces([cut], field, box, .05);
  assert.deepEqual(pieces, [[false], [true]]);
  const reach = 4 * box.getSize(new THREE.Vector3()).length() + 1, centre = box.getCenter(new THREE.Vector3());
  for (const sides of pieces) {
    const { shapes, nulls } = pieceCutters([cut], [], sides, reach, centre);
    const output = meshSDF(wasm, [ball, ...shapes], { resolution: 2 }, undefined, 1, false, [ball, ...nulls, ...shapes]);
    try {
      const points = worldPoints(ball, output.get(ball));
      assert(points.length > 100, `${points.length} vertices`);
      const low = points.reduce((least, p) => Math.min(least, p.y), Infinity), high = points.reduce((most, p) => Math.max(most, p.y), -Infinity);
      if (sides[0]) assert(low > -.01, `the piece above reaches down to ${low}`);
      else assert(high < .01, `the piece below reaches up to ${high}`);
    } finally { output.forEach(geometry => geometry.dispose()); }
  }
});

test('a Panel cut is sized and placed by the shapes that add to the form, not by a cutting group\'s bite', () => {
  // A unit ball, and beside it a null set to Subtract holding a ball (set to Add, as shapes in a cutting group are).
  const form = placed('form', 'sdf-sphere', { blend: 0, operation: 'union' });
  const bite = placed('bite-null', 'null', { blend: 0, operation: 'subtract' });
  const inBite = placed('bite-ball', 'sdf-sphere', { blend: 0, operation: 'union' }, 'bite-null', [1.2, 0, 0], .5);
  const models = [form, inBite], hierarchy = [form, bite, inBite];
  // Set to Add both, so a filter on the operation alone counts the bite as form, widening its bounds.
  const added = models.filter(mesh => normalizeSDF(mesh.userData.sdf).operation === 'union');
  assert.equal(added.length, 2);
  assert(sdfSolidBounds(added).max.x > 1.5);
  const adding = sdfAddingSolids(added, hierarchy);
  assert.deepEqual(adding, [form]);
  const bounds = sdfSolidBounds(adding);
  assert(Math.abs(bounds.max.x - 1) < 1e-6 && Math.abs(bounds.min.x + 1) < 1e-6, `${bounds.min.x} to ${bounds.max.x}`);
  // With no cutting group, the same shapes come back, in the same array.
  assert.equal(sdfAddingSolids([form], [form]).length, 1);
});

// The default cube's side (sdf-primitives.ts).
const CUBE = 2 / Math.sqrt(3);

test('keys at the sizes a new cut takes find the middle of a flat wall that runs between the lines they are looked for on', async () => {
  // A box 100 across in a Shell with a 6 wall, cut level through its middle, with the keys a new Panel cut takes
  // there: 4 across, 0.2 clearance. They fit only within 0.36 of the wall's middle, and the places tried are 1 apart,
  // in lines square to the walls.
  const shell = placed('shell', 'null', { blend: 0, operation: 'shell', wall: 6 });
  const box = placed('box', 'sdf-cube', { blend: 0, operation: 'union' }, 'shell', [0, 0, 0], 100 / CUBE);
  const objects = [shell, box], defaults = panelDefaults([box], objects);
  assert.deepEqual(defaults, { key: 4, spacing: 30, clearance: .2 });
  const cut = plane([0, 1, 0], [0, 0, 0], normalizePanelSDF({ operation: 'panel', joint: 'keys' }, defaults));
  const field = sdfFieldAt(wasm, [box], objects), need = keyDepth(cut.settings);
  // There is room: the wall's middle is deep enough for a key and its socket.
  assert(field(Float32Array.from([47, 0, 0]))[0] <= -need);
  // The box as Make Panels pads it (main.ts: the step, half the wall or a 64th of the form).
  const bounds = sdfSolidBounds([box]).expandByScalar(Math.min(6 / 2, 100 / 64));
  const keys = await panelKeys([cut], field, bounds);
  for (const [axis, other, side] of [['x', 'z', 1], ['x', 'z', -1], ['z', 'x', 1], ['z', 'x', -1]]) {
    const on = keys.filter(key => Math.sign(key.center[axis]) === side && Math.abs(key.center[axis]) > Math.abs(key.center[other]));
    assert(on.length >= 1, `${keys.length} keys, ${on.length} on the wall at ${side * 47} along ${axis}`);
  }
  for (const key of keys) {
    assert(Math.abs(heightAbove(cut, key.center)) < 1e-6, 'on the plane');
    assert(field(Float32Array.from(key.center.toArray()))[0] <= -need, `deep enough for its socket: ${key.center.toArray()}`);
  }
  for (const [i, a] of keys.entries()) for (const b of keys.slice(i + 1)) assert(a.center.distanceTo(b.center) >= 30 - 1e-9, 'a spacing apart');
  // Where the places tried already find the wall's middle (a box 120 across), the keys are those found there, as before.
  const larger = placed('box', 'sdf-cube', { blend: 0, operation: 'union' }, 'shell', [0, 0, 0], 120 / CUBE);
  const largerKeys = await panelKeys([cut], sdfFieldAt(wasm, [larger], [shell, larger]), sdfSolidBounds([larger]).expandByScalar(120 / 64));
  assert.equal(largerKeys.length, 14);
});

test('a cut near the top of a form cuts off the thin cap there as a piece of its own', async () => {
  // A ball 200 across cut through its middle and 2.5 below its top. The cap, 44 across, is thinner than the spacing
  // the pieces are looked for at (200 / 64, as Make Panels looks).
  const ball = placed('ball', 'sdf-sphere', { blend: 0, operation: 'union' }, null, [0, 0, 0], 100);
  const field = sdfFieldAt(wasm, [ball], [ball]), step = 200 / 64, bounds = sdfSolidBounds([ball]), padded = bounds.clone().expandByScalar(step);
  const butt = settings('butt', 6, 50, .4);
  const planes = [plane([0, 1, 0], [0, 0, 0], butt), plane([0, 1, 0], [0, 97.5, 0], butt)];
  assert(field(Float32Array.from([0, 99, 0]))[0] < 0, 'the ball reaches through the second cut');
  const pieces = await panelPieces(planes, field, padded, step);
  assert.deepEqual(pieces, [[false, false], [true, false], [true, true]]);
  assert.equal(planeCrosses(pieces, 1), true);
  // Meshed, the cap is a piece and the piece below stops at the cut: nothing of the ball is lost.
  const reach = 4 * bounds.getSize(new THREE.Vector3()).length() + 1, centre = bounds.getCenter(new THREE.Vector3());
  const extent = [];
  for (const sides of pieces) {
    const { shapes, nulls } = pieceCutters(planes, [], sides, reach, centre);
    const output = meshSDF(wasm, [ball, ...shapes], { resolution: 1 }, undefined, 1, false, [ball, ...nulls, ...shapes]);
    try {
      const ys = worldPoints(ball, output.get(ball)).map(p => p.y);
      assert(ys.length > 100, `${ys.length} vertices`);
      extent.push([Math.min(...ys), Math.max(...ys)]);
    } finally { output.forEach(geometry => geometry.dispose()); }
  }
  assert(Math.abs(extent[1][1] - 97.5) < .01, `the piece below the cap reaches ${extent[1][1]}`);
  assert(Math.abs(extent[2][0] - 97.5) < .01 && extent[2][1] > 99.9, `the cap runs from ${extent[2][0]} to ${extent[2][1]}`);
  // A cut anywhere from 0.1 to 4 below the top: its cap is found.
  for (let tenths = 1; tenths <= 40; tenths++) {
    const near = [planes[0], plane([0, 1, 0], [0, 100 - tenths / 10, 0], butt)];
    assert.equal(planeCrosses(await panelPieces(near, field, padded, step), 1), true, `a cut ${tenths / 10} below the top`);
  }
  // A cut just clear of the top still misses it.
  assert.equal(planeCrosses(await panelPieces([planes[0], plane([0, 1, 0], [0, 100.05, 0], butt)], field, padded, step), 1), false);
});

test('a form pulled out past its box is looked for on past it only where it reaches the box\'s edge, finding what the grown box holds', async () => {
  // A unit ball with a lobe pulled up out of its top to 2.15 (0.25 round, from 0.6 to 1.9 up), searched as Make Panels
  // searches a bent form: in the ball's own box padded by a step, and as far again as the bend can reach.
  const counted = shape => {
    const field = points => { field.asked += points.length / 3; return Float32Array.from({ length: points.length / 3 }, (_, i) => shape(points[i * 3], points[i * 3 + 1], points[i * 3 + 2])); };
    field.asked = 0;
    return field;
  };
  const pulled = counted((x, y, z) => Math.min(Math.hypot(x, y, z) - 1, Math.hypot(x, y - THREE.MathUtils.clamp(y, .6, 1.9), z) - .25));
  const ball = counted((x, y, z) => Math.hypot(x, y, z) - 1);
  const step = .05, padded = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)).expandByScalar(step), reach = 1.3;
  const grown = padded.clone().expandByScalar(reach), key = sides => sides.map(above => above ? '1' : '0').join('');
  // What the box and the whole grown box find between them, in panelPieces' order.
  const both = async planes => [...new Map([...await panelPieces(planes, pulled, padded, step), ...await panelPieces(planes, pulled, grown, step)]
    .map(sides => [key(sides), sides])).entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([, sides]) => sides);
  const search = async (field, planes, far = reach) => { field.asked = 0; const pieces = await panelPieces(planes, field, padded, step, far); return { pieces, asked: field.asked }; };
  const inBox = (await search(pulled, [plane([0, 1, 0])], 0)).asked;
  for (const planes of [
    // Through the lobe past the box; and across it, and down through it.
    [plane([0, 1, 0]), plane([0, 1, 0], [0, 1.5, 0])],
    [plane([0, 1, 0], [0, 1.5, 0]), plane([1, 0, 0], [.1, 0, 0])],
    // A cap of the lobe's tip thinner than the lattice; tilted through the lobe, and one below the ball.
    [plane([0, 1, 0], [0, 2.14, 0])],
    [plane([1, 1, 0], [0, 1.6, 0]), plane([0, 1, 0], [0, -1.04, 0])],
  ]) {
    const { pieces, asked } = await search(pulled, planes), expected = await both(planes);
    assert.deepEqual(pieces, expected, `${planes.length} cuts`);
    assert(asked > inBox && asked < inBox + grown.getSize(new THREE.Vector3()).toArray().reduce((n, side) => n * (Math.ceil(side / step) + 1), 1), `${asked} points`);
  }
  assert.equal(planeCrosses((await search(pulled, [plane([0, 1, 0]), plane([0, 1, 0], [0, 1.5, 0])])).pieces, 1), true, 'the lobe is cut');
  // Cut only where both pieces lie in the box: nothing is looked for past it.
  assert.deepEqual(await search(pulled, [plane([0, 1, 0])]), { pieces: [[false], [true]], asked: inBox });
  // A form that stays within its box (the ball alone) is looked for there alone, whatever the bend's reach.
  const cuts = [plane([0, 1, 0]), plane([0, 1, 0], [0, .5, 0])];
  assert.deepEqual(await search(ball, cuts), await search(ball, cuts, 0));
  assert.equal((await search(ball, cuts)).asked, inBox);
});

/** A unit ball with a lobe 0.25 round pulled up out of its top to 2.15 (from 0.6 to 1.9 up), as the test above has it. */
const lobed = (x, y, z) => Math.min(Math.hypot(x, y, z) - 1, Math.hypot(x, y - THREE.MathUtils.clamp(y, .6, 1.9), z) - .25);
const unitBox = () => new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));

test('the cells the planes make of a box are worked out from the planes alone', async () => {
  const cells = async (...planes) => [...await boxCells(planes, unitBox())].sort();
  assert.deepEqual(await cells(), ['']);
  assert.deepEqual(await cells(plane([0, 1, 0])), ['0', '1']);
  // A cut clear of the box leaves it whole, on its one side.
  assert.deepEqual(await cells(plane([0, 1, 0], [0, 1.5, 0])), ['0']);
  assert.deepEqual(await cells(plane([0, 1, 0], [0, -1.5, 0])), ['1']);
  // Two level cuts make three bands: nothing lies below the lower and above the higher at once.
  assert.deepEqual(await cells(plane([0, 1, 0], [0, -.3, 0]), plane([0, 1, 0], [0, .3, 0])), ['00', '10', '11']);
  // Two across each other make four quarters; three, eight.
  assert.deepEqual(await cells(plane([0, 1, 0]), plane([1, 0, 0])), ['00', '01', '10', '11']);
  assert.equal((await cells(plane([0, 1, 0]), plane([1, 0, 0]), plane([0, 0, 1]))).length, 8);
  // Two that would cross only outside the box make three there.
  assert.deepEqual(await cells(plane([1, 0, 0], [.5, 0, 0]), plane([1, .05, 0], [.6, 0, 0])), ['00', '10', '11']);
  // Two on one plane make two, facing either way.
  assert.deepEqual(await cells(plane([0, 1, 0], [0, .1, 0]), plane([0, 1, 0], [0, .1, 0])), ['00', '11']);
  assert.deepEqual(await cells(plane([0, 1, 0], [0, .1, 0]), plane([0, -1, 0], [0, .1, 0])), ['01', '10']);
  // A slab between two cuts is a cell however thin, down to a millionth of the box.
  assert.deepEqual(await cells(plane([0, 1, 0]), plane([0, 1, 0], [0, 1e-4, 0])), ['00', '10', '11']);
  assert.deepEqual(await cells(plane([0, 1, 0]), plane([0, 1, 0], [0, 1e-9, 0])), ['00', '11']);
  // Every cell a fine lattice over the box finds from the planes alone is among them, for cuts at random.
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  for (let trial = 0; trial < 40; trial++) {
    const planes = Array.from({ length: 1 + Math.floor(random() * 4) }, () =>
      plane([random() - .5, random() - .5, random() - .5], [random() * 1.6 - .8, random() * 1.6 - .8, random() * 1.6 - .8]));
    const worked = new Set(await cells(...planes)), seen = new Set(), point = new THREE.Vector3();
    for (let i = 0; i <= 40; i++) for (let j = 0; j <= 40; j++) for (let k = 0; k <= 40; k++) {
      seen.add(planes.map(p => heightAbove(p, point.set(i / 20 - 1, j / 20 - 1, k / 20 - 1)) > 0 ? '1' : '0').join(''));
    }
    for (const cell of seen) assert(worked.has(cell), `trial ${trial}: ${cell} is in the box but not among ${[...worked]}`);
    assert(worked.size <= seen.size + 1, `trial ${trial}: ${[...worked]} against ${[...seen]}`);
  }
});

test('past its box, a bent form is looked for only while a cell its cuts make there is not found: bands across it in the box cost the box alone', async () => {
  // The lobed ball searched as Make Panels searches a bent form (a 64th of it apart, as far again as a bend of 1.386
  // reaches): cut into bands, or quarters, that all hold some of it within its own box.
  const counted = points => { counted.asked += points.length / 3; return Float32Array.from({ length: points.length / 3 }, (_, i) => lobed(points[i * 3], points[i * 3 + 1], points[i * 3 + 2])); };
  const step = 2 / 64, padded = unitBox().expandByScalar(step), reach = 1.386;
  const search = async (planes, far) => { counted.asked = 0; const pieces = await panelPieces(planes, counted, padded, step, far); return { pieces, asked: counted.asked }; };
  const level = y => plane([0, 1, 0], [0, y, 0], settings('butt'));
  for (const planes of [[level(0), level(.5)], [-.75, -.45, -.15, .15, .45, .75].map(level), [level(0), plane([1, 0, 0], [.1, 0, 0], settings('butt'))]]) {
    const inBox = await search(planes, 0), bent = await search(planes, reach);
    assert.equal(inBox.pieces.length, planes.length === 6 ? 7 : planes[1].normal.x ? 4 : 3);
    assert.deepEqual(bent, inBox, `${planes.length} cuts`);
  }
});

test('past its box, the page has a break every few milliseconds while a large lattice is looked through: one at least every 16 rows and every 4096 answers', async () => {
  // A cut past the lobe's tip, within the bend's reach: the cell above it holds nothing, so the whole box grown by the
  // reach is looked through, 125 points a side (a 64th of the ball's box, made a quarter coarser to keep within the two
  // million points one search takes): 15,625 rows, those within a spacing of the cut or above it asked for whole.
  // Counted, not timed: the clock moves on 50 ms at each look the search takes at it (as long as a task the browser
  // calls long, and more than the search's slice of 10 ms), so a break is due at every look; the field answers at
  // once; and each break is counted at the scheduler's yield, which the page takes where the browser has it. The
  // search looks every 16 rows it looks through and every 4096 answers it reads (ROWS and STRIDE in panel-cuts.ts),
  // so it has a break here at least as often: on any page, each stretch of its own work ends at the first look after
  // a slice. Each break is waited for: the clock is not looked at again until the break is over. (The page's
  // stretches themselves are not timed here, so that a busy machine cannot fail this test.)
  const step = 2 / 64, padded = unitBox().expandByScalar(step), along = new Set(), layers = new Set();
  let answers = 0, last = 0, clock = 0, breaks = 0, before = 0, pending = false, early = 0, pieces;
  const field = points => {
    answers += points.length / 3; last = points.length / 3; before = breaks;
    // (The points asked for past the box, all above it: where they lie along a row, and their layers.)
    for (let n = 0; n < points.length; n += 3) if (points[n + 1] > padded.max.y) { along.add(points[n]); layers.add(points[n + 2]); }
    return Float32Array.from({ length: points.length / 3 }, (_, i) => lobed(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]));
  };
  // (The clock and the scheduler as they were, put back afterwards.)
  const kept = [[performance, 'now'], [globalThis, 'scheduler']].map(([target, name]) => [target, name, Object.getOwnPropertyDescriptor(target, name)]);
  performance.now = () => { if (pending) early++; return clock += 50; };
  globalThis.scheduler = { yield: () => { breaks++; pending = true; return Promise.resolve().then(() => { pending = false; }); } };
  try { pieces = await panelPieces([plane([0, 1, 0], [0, 2.3, 0], settings('butt'))], field, padded, step, 1.386); } finally {
    for (const [target, name, was] of kept) if (was) Object.defineProperty(target, name, was); else delete target[name];
  }
  assert.deepEqual(pieces, [[false]]);
  assert.deepEqual([along.size, layers.size], [125, 125], 'points to a row, and layers, looked through past the box');
  const rows = 125 * 125;
  assert(breaks >= rows / 16 + answers / 4096, `${breaks} breaks for ${rows} rows looked through and ${answers} answers read`);
  // The answers past the box (its last request) are read with their own breaks, and no break is left unwaited for.
  assert(breaks - before >= Math.floor(last / 4096), `${breaks - before} breaks while the last ${last} answers were read`);
  assert.equal(early, 0, 'looks at the clock while a break was still to be waited for');
});

test('a hidden page has no breaks in a search: it draws nothing, and its held-back timers would only slow the search', async () => {
  // The search of the test above, its field answered at once; the breaks counted by the timers they set (at once).
  const field = points => Float32Array.from({ length: points.length / 3 }, (_, i) => lobed(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]));
  const step = 2 / 64, padded = unitBox().expandByScalar(step), cuts = [plane([0, 1, 0], [0, 2.3, 0], settings('butt'))];
  const timer = globalThis.setTimeout;
  const breaks = async hidden => {
    let count = 0;
    globalThis.document = { hidden };
    globalThis.setTimeout = (callback, delay, ...rest) => { if (!delay) count++; return timer(callback, delay, ...rest); };
    try { assert.deepEqual(await panelPieces(cuts, field, padded, step, 1.386), [[false]]); } finally { globalThis.setTimeout = timer; delete globalThis.document; }
    return count;
  };
  assert.equal(await breaks(true), 0);
  assert(await breaks(false) > 0, 'shown, the page has its breaks');
});
