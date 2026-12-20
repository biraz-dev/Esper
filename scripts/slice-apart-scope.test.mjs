import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page, sphere, group, wasm, isSDF, withDescendants } from './slice-kit.mjs';
import { rng, seeded } from './slice-search-kit.mjs';

// Sliced pieces stay apart (docs/slice-pieces-apart.md, "How the engine reads it"): how a Slice's mark on its pieces
// reaches the engine. Two pieces or more of one Slice that stand in the same group are a set: a group round them in
// their shapes' paths (src/sdf-scope.ts sdfScopeGroups), which an evaluation that holds two of its pieces turns into
// a row Rust reads as "these join with no blend" (sdfScopeEncode, rust/src/scope.rs), on a bit of its own only where
// no group's bit can name it (scripts/slice-apart-budget.test.mjs). Wherever there is no
// such set, the paths, masks and rows are exactly those of the same shapes with no mark.
const { sdfScopeGroups, sdfScopeEncode } = await load('sdf-scope');
const { meshSDF, sdfFieldAt, sdfFormParts, sdfSeed, sdfPreviewShapes } = await load('sdf');
const { previewProgram } = await load('sdf-raymarch');
const { createProgressiveSDF } = await load('progressive-sdf');

const named = (objects, name) => objects.find(object => object.name === name);
/** A ball (Blend 0.25) sliced down the middle by a line: the scene, the piece cut, its other side and their cutters. */
function sliced() {
  const ball = sphere(0, 'Ball'), objects = [ball], tools = page(objects);
  tools.selection.select([ball]);
  tools.cut(tools.pixel(0, 2), tools.pixel(0, -2));
  const other = named(objects, 'Ball · other side');
  return { objects, tools, ball, other, cutter: objects.find(object => object.userData.parentId === ball.uuid), twin: objects.find(object => object.userData.parentId === other.uuid) };
}
const paths = objects => { const models = objects.filter(isSDF); return models.map(mesh => sdfScopeGroups(models, objects).get(mesh)); };
const unmarked = objects => objects.map(object => { const copy = object.clone(false); copy.uuid = object.uuid; delete copy.userData.sliceId; return copy; });
const madeUp = id => /^(sliced|piece) /.test(id);
const entries = (objects, models = objects.filter(isSDF)) => { const found = sdfScopeGroups(objects.filter(isSDF), objects);
  return models.map(mesh => ({ groups: found.get(mesh), operator: ['subtract', 'intersect'].includes(mesh.userData.sdf.operation) })); };
/** The volume of the mesher's mesh of `objects`' shapes. */
function volume(objects) {
  const models = sdfFormParts(objects);
  let total = 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (const [mesh, geometry] of meshSDF(wasm, models, { resolution: 1 }, undefined, 1, false, objects)) {
    // (A shape's triangles come in its own frame.)
    mesh.updateMatrixWorld();
    const position = geometry.getAttribute('position'), index = geometry.index, corners = index ? index.count : position.count;
    const at = (corner, into) => into.fromBufferAttribute(position, index ? index.getX(corner) : corner).applyMatrix4(mesh.matrixWorld);
    for (let i = 0; i < corners; i += 3) total += at(i, a).dot(at(i + 1, b).cross(at(i + 2, c))) / 6;
    geometry.dispose();
  }
  return total;
}

test('two pieces of one Slice in place are a set: a made-up group round both in their shapes\' paths, each piece a group inside it', () => {
  const { objects, ball, other, cutter, twin } = sliced();
  const found = sdfScopeGroups(objects.filter(isSDF), objects);
  const [first, second] = [found.get(ball), found.get(other)];
  assert.equal(first.length, 2); assert.equal(second.length, 2);
  assert.match(first[0], /^sliced /, 'the set, outermost');
  assert.equal(first[0], second[0], 'one set for both');
  assert.deepEqual([first[1], second[1]], [ball.uuid, other.uuid], 'each piece by its own id: it has a cutter beneath it');
  assert.ok(!objects.some(object => object.uuid === first[0]), 'the set is no object\'s id');
  // The cutters' paths are as ever: each its own piece.
  assert.deepEqual([found.get(cutter), found.get(twin)], [[ball.uuid], [other.uuid]]);
});

test('a piece alone is no set: with its other side hidden, deleted, or not marked, every path is exactly as with no mark at all', () => {
  const { objects, ball, other, twin } = sliced();
  const plain = paths(unmarked(objects));
  assert.notDeepEqual(paths(objects), plain, 'together they are a set');
  // Its other side not among the shapes worked out (hidden shapes take no part).
  const shown = objects.filter(object => object !== other && object !== twin), models = shown.filter(isSDF);
  assert.deepEqual(models.map(mesh => sdfScopeGroups(models, objects).get(mesh)), models.map(mesh => sdfScopeGroups(models, unmarked(objects)).get(mesh)));
  assert.ok(models.every(mesh => !(sdfScopeGroups(models, objects).get(mesh) ?? []).some(madeUp)));
  // Deleted.
  assert.deepEqual(paths(shown), paths(unmarked(shown)));
  // Its other side with another mark (a copy pasted alone is such), or with none.
  other.userData.sliceId = 'another';
  assert.deepEqual(paths(objects), plain);
  delete other.userData.sliceId;
  assert.deepEqual(paths(objects), plain);
});

test('pieces in different groups that count are never one set; an ordinary group round one piece changes nothing', () => {
  // The other side dragged into a Shell group: part of that group now, which blends with the first piece like any shape.
  const shelled = sliced(), shell = group('Shell', [shelled.other]);
  shell.userData.sdf = { blend: 0, operation: 'shell', wall: .1 };
  shelled.objects.push(shell);
  assert.ok(!paths(shelled.objects).flat().some(id => id && madeUp(id)));
  assert.deepEqual(paths(shelled.objects), paths(unmarked(shelled.objects)));
  // Into a group with a cutter of its own: the same.
  const cut = sliced(), holder = group('Holder', [cut.other]), bite = sphere(.5, 'Bite', .2);
  bite.userData.sdf = { ...bite.userData.sdf, operation: 'subtract' }; bite.userData.parentId = holder.uuid;
  cut.objects.push(holder, bite);
  assert.deepEqual(paths(cut.objects), paths(unmarked(cut.objects)));
  // Grouped (G) alone, in a group that neither cuts nor hollows: still a set with its other side.
  const grouped = sliced();
  grouped.objects.push(group('Plain', [grouped.other]));
  const found = paths(grouped.objects).filter(Boolean);
  assert.equal(found.filter(path => madeUp(path[0])).length, 2);
  // Both in one Shell group: a set inside the Shell, which hollows the join as one thing.
  const both = sliced(), round = group('Shell', [both.ball, both.other]);
  round.userData.sdf = { blend: 0, operation: 'shell', wall: .1 };
  both.objects.push(round);
  const inside = sdfScopeGroups(both.objects.filter(isSDF), both.objects);
  assert.equal(inside.get(both.ball)[0], round.uuid);
  assert.match(inside.get(both.ball)[1], /^sliced /);
  assert.equal(inside.get(both.ball)[1], inside.get(both.other)[1]);
  assert.deepEqual([inside.get(both.ball)[2], inside.get(both.other)[2]], [both.ball.uuid, both.other.uuid]);
});

test('a mark on a cutter, or on a group that cuts, means nothing', () => {
  const { objects, ball, other } = sliced();
  const plain = paths(unmarked(objects));
  other.userData.sdf = { ...other.userData.sdf, operation: 'subtract' };
  const cutting = unmarked(objects);
  assert.deepEqual(paths(objects), paths(cutting));
  assert.ok(!paths(objects).flat().some(id => id && madeUp(id)));
  assert.notDeepEqual(plain, paths(cutting));
});

test('a set with two pieces in one evaluation is a row Rust reads as "no blend between these" (bits, place, 5, 0): its pieces\' bits together, every mask as unmarked', () => {
  const { objects, ball, other, cutter, twin } = sliced();
  const models = [ball, other, cutter, twin], encoded = sdfScopeEncode(entries(objects, models));
  // Two groups: the two pieces, each with its cutter, in the order of their ids. The set takes no bit of its own: its
  // row names it by both pieces' bits together (rust/src/scope.rs: the same members, so the same tree as a bit of its
  // own made; scripts/slice-apart-budget.test.mjs).
  const [first, second] = ball.uuid < other.uuid ? [ball, other] : [other, ball];
  const bit = piece => piece === first ? 1 : 2;
  assert.deepEqual(encoded.masks, [bit(ball), bit(other), bit(ball), bit(other)]);
  // (Its second number: where the piece that was there, the ball, stands among the shapes given. See below.)
  assert.deepEqual(encoded.assemblies, [[1 | 2, 1, 5, 0]]);
  assert.ok(second);
  // The same shapes not marked: the same two groups, the same masks, and no row.
  const plain = unmarked(objects), same = sdfScopeEncode(entries(plain, models.map(mesh => plain.find(object => object.uuid === mesh.uuid))));
  assert.deepEqual(same.masks, [bit(ball), bit(other), bit(ball), bit(other)]);
  assert.deepEqual(same.assemblies, []);
});

test('an evaluation that holds only one piece of a set gives exactly the masks and rows of the same shapes unmarked', () => {
  // (Pulled apart, each piece is a form of its own and is worked out alone, while the scene still holds the set.)
  const { objects, ball, other, cutter, twin } = sliced();
  const third = sphere(3, 'Third'), bite = sphere(3.5, 'Bite', .3);
  bite.userData.sdf = { ...bite.userData.sdf, operation: 'subtract' }; bite.userData.parentId = third.uuid;
  objects.push(third, bite);
  const plain = unmarked(objects), twinOf = mesh => plain.find(object => object.uuid === mesh.uuid);
  for (const models of [[ball, cutter], [other, twin], [other, twin, third, bite], [ball, cutter, third, bite], [third, bite]]) {
    const marked = entries(objects, models);
    if (models.includes(ball) || models.includes(other)) assert.ok(marked.some(entry => entry.groups?.some(madeUp)), 'the paths name the set');
    assert.deepEqual(sdfScopeEncode(marked), sdfScopeEncode(entries(plain, models.map(twinOf))));
  }
});

test('a piece that holds several shapes and is a group only by its mark is kept together by a row of its own (bit, 0, 6, 0)', () => {
  // Two balls in a group, sliced across both: the group and its other side are the pieces. With their cutters'
  // eyes shut (hidden cutters take no part) nothing but the mark makes either a group.
  const left = sphere(-.6, 'Left'), right = sphere(.6, 'Right'), pair = group('Pair', [left, right]), objects = [pair, left, right], tools = page(objects);
  tools.cut(tools.pixel(-4, 0), tools.pixel(4, 0));
  assert.equal(typeof pair.userData.sliceId, 'string', tools.reports.at(-1));
  const shapes = objects.filter(object => isSDF(object) && object.userData.sdf.operation === 'union');
  assert.equal(shapes.length, 4);
  const found = sdfScopeGroups(shapes, objects);
  for (const mesh of shapes) {
    const path = found.get(mesh);
    assert.equal(path.length, 2);
    assert.match(path[0], /^sliced /); assert.match(path[1], /^piece /);
  }
  const encoded = sdfScopeEncode(shapes.map(mesh => ({ groups: found.get(mesh), operator: false })));
  // (The set stands where the pair that was there stands: at its first shape, the first one given.)
  assert.deepEqual(encoded.assemblies.map(row => row.slice(1)), [[1, 5, 0], [0, 6, 0], [0, 6, 0]]);
  // Each piece a group (bits 1 and 2); the set no bit of its own, its row both pieces' bits together.
  assert.deepEqual(encoded.assemblies.map(row => row[0]), [1 | 2, 1, 2]);
  // Each shape: its own piece's bit.
  const other = named(objects, 'Pair · other side');
  const pieceBit = mesh => encoded.masks[shapes.indexOf(mesh)];
  assert.ok(encoded.masks.every(mask => mask === 1 || mask === 2));
  assert.equal(pieceBit(left), pieceBit(right));
  const copies = shapes.filter(mesh => mesh.userData.parentId === other.uuid);
  assert.equal(copies.length, 2);
  assert.equal(pieceBit(copies[0]), pieceBit(copies[1]));
  assert.notEqual(pieceBit(left), pieceBit(copies[0]));
  // One shape of each piece only: no piece needs a group; the set alone, standing at the pair's shape.
  const two = [left, copies[0]];
  assert.deepEqual(sdfScopeEncode(two.map(mesh => ({ groups: found.get(mesh), operator: false }))), { masks: [1, 1], assemblies: [[1, 1, 5, 0]] });
  assert.deepEqual(sdfScopeEncode(two.reverse().map(mesh => ({ groups: found.get(mesh), operator: false }))), { masks: [1, 1], assemblies: [[1, 2, 5, 0]] });
});

test('two pieces in place are the form before the Slice: no welt at the cut, in the field and in the mesh', () => {
  const { objects, ball, other } = sliced();
  const before = [sphere(0, 'Ball')];
  const whole = volume(before), marked = volume(objects), welted = volume(unmarked(objects));
  assert.ok(Math.abs(whole - 4 / 3 * Math.PI) < .01, `the ball itself: ${whole}`);
  assert.ok(welted > whole + .05, `not marked, the two halves blend into a welt round the cut: ${welted} against ${whole}`);
  assert.ok(Math.abs(marked - whole) < .002, `marked, they hold what the ball holds: ${marked} against ${whole}`);
  // The field on the cut's rim, just outside the ball: the ball's own distance, where the welt read inside.
  const points = Float32Array.from([0, 1.03, 0, 0, 0, 1.03, 0, -.72, .74]);
  const at = scene => sdfFieldAt(wasm, sdfFormParts(scene), scene)(points);
  const lone = at(before), joined = at(objects), blended = at(unmarked(objects));
  assert.deepEqual([...joined], [...lone], 'outside the form the joined value is the form\'s, bit for bit');
  assert.ok([...blended].every(value => value < 0), 'unmarked, the welt covers those points');
  assert.ok([...lone].every(value => value > 0));
  // Pulled apart, each piece shows its cut face and the two hold the ball between them, marked or not.
  other.position.x += 3; other.updateMatrixWorld();
  for (const object of objects) if (object.userData.parentId === other.uuid) { object.position.x += 3; object.updateMatrixWorld(); }
  const apart = volume(objects);
  assert.ok(Math.abs(apart - whole) < .01, `${apart}`);
  assert.equal(volume(unmarked(objects)), apart, 'apart, the mark changes nothing');
});

test('the mesher is told of the set: marking two shapes that touch makes it work the form out again, with the set in their paths', async () => {
  const tick = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
  const model = () => { const mesh = new THREE.Mesh(sdfSeed()); mesh.userData = { kind: 'sdf-sphere', sdf: { blend: .25, operation: 'union' } }; return mesh; };
  const buffers = job => job.objects.map(object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]), vertices: new Float32Array([0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]) }));
  const requests = [], runner = { run(job, key) { return new Promise((resolve, reject) => requests.push({ job, key, resolve, reject })); }, cancel() {} };
  const a = model(), b = model(), objects = [a, b], scene = new THREE.Scene();
  b.position.x = .5; scene.add(a, b);
  const sdf = createProgressiveSDF({}, objects, () => {}, runner, () => {});
  let asked = 0;
  const update = async () => { sdf.update(false); await tick(); const jobs = requests.splice(0); asked += jobs.length; for (const request of jobs) request.resolve(buffers(request.job)); await tick(); return jobs.at(-1)?.job; };
  const first = await update();
  assert.ok(first.objects.every(object => !object.groups), 'no group at first');
  a.userData.sliceId = b.userData.sliceId = 'one';
  const marked = await update();
  assert.ok(marked, 'marked: the mesher is asked again');
  assert.equal(marked.objects.length, 2);
  assert.match(marked.objects[0].groups[0], /^sliced one /);
  assert.equal(marked.objects[0].groups[0], marked.objects[1].groups[0]);
  delete b.userData.sliceId;
  const taken = await update();
  assert.ok(taken && taken.objects.every(object => !object.groups), 'a mark taken: asked again, with no group');
  assert.equal(asked, 3);
});

test('a form that holds a set has a program in which each piece closes with no blend; a piece alone and unmarked pieces are drawn as ever', () => {
  const programs = objects => sdfPreviewShapes(objects, new Set(objects)).map(source => source && previewProgram(wasm, source));
  const steps = program => Array.from({ length: program.length / 4 }, (_, k) => program[k * 4]);
  const { objects, other, twin } = sliced();
  const both = programs(objects);
  assert.equal(both.length, 1); assert.ok(both[0]?.length, 'both pieces in place: one form, with a program');
  assert.equal(steps(both[0]).filter(op => op === 6).length, 2, 'each of the two pieces closes into the pieces with no blend');
  const plain = programs(unmarked(objects));
  assert.equal(plain.length, 1); assert.ok(plain[0]?.length, 'unmarked: a program as before');
  assert.ok(!steps(plain[0]).includes(6), 'and no such step in it');
  // Pulled apart: two forms, each with the program it has without any mark.
  const apart = sliced();
  for (const object of apart.objects) if (object === apart.other || object.userData.parentId === apart.other.uuid) { object.position.x += 3; object.updateMatrixWorld(); }
  const two = programs(apart.objects);
  assert.equal(two.length, 2);
  assert.deepEqual(two.map(program => program && [...program]), programs(unmarked(apart.objects)).map(program => program && [...program]));
  assert.ok(two.every(program => program?.length));
  // One hidden: the other alone, with its program.
  for (const object of [other, twin]) { object.userData.hidden = true; object.visible = false; }
  const alone = programs(objects.filter(object => object.visible));
  assert.equal(alone.length, 1); assert.ok(alone[0]?.length);
});

test('a set stands in the fold where the piece that was there stands: its row says where that piece\'s first shape is among the shapes given', () => {
  const { objects, ball, other, cutter, twin } = sliced();
  const row = models => sdfScopeEncode(entries(objects, models)).assemblies.find(([, , operation]) => operation === 5);
  assert.equal(ball.userData.sliceFirst, true);
  // Wherever the ball is given, counted from 1; the other side's place does not matter.
  assert.equal(row([ball, other, cutter, twin])[1], 1);
  assert.equal(row([other, twin, ball, cutter])[1], 3);
  assert.equal(row([other, twin, cutter, ball])[1], 4);
  // The set's name ends with the ball's id, so a job's paths carry it to a worker.
  assert.ok(sdfScopeGroups(objects.filter(isSDF), objects).get(other)[0].endsWith(` from ${ball.uuid}`));
  // No piece says it was there (a scene from before this was kept, or that piece is elsewhere): no place, and
  // the set stands at its first shape like any group.
  delete ball.userData.sliceFirst;
  // (Its first number: the two pieces' bits together, each piece a group with its cutter.)
  assert.deepEqual(row([other, twin, ball, cutter]), [1 | 2, 0, 5, 0]);
  assert.ok(!sdfScopeGroups(objects.filter(isSDF), objects).get(other)[0].includes(' from '));
  // Should two pieces of one set ever both say so, the first by id is taken.
  ball.userData.sliceFirst = other.userData.sliceFirst = true;
  assert.equal(row([other, twin, ball, cutter])[1], ball.uuid < other.uuid ? 3 : 1);
});

test('a piece that was there and is a group only by its mark is found by its made-up name', () => {
  // Two shapes in a plain group, sliced together; then both pieces' cutters are hidden: each piece is a group by its mark alone.
  const a = sphere(-.6, 'A'), b = sphere(.6, 'B'), holder = group('Holder', [a, b]), objects = [holder, a, b], tools = page(objects);
  tools.selection.select([holder]);
  tools.cut(tools.pixel(-4, 0), tools.pixel(4, 0));
  const other = objects.find(object => object.userData.sourceId === holder.uuid);
  assert.ok(other && holder.userData.sliceFirst === true && !('sliceFirst' in other.userData), tools.reports.at(-1));
  const shown = objects.filter(object => isSDF(object) && object.userData.sdf.operation === 'union');
  const found = sdfScopeGroups(shown, objects), given = [...shown].sort((x, y) => (x.userData.parentId === other.uuid ? 0 : 1) - (y.userData.parentId === other.uuid ? 0 : 1));
  const encoded = sdfScopeEncode(given.map(mesh => ({ groups: found.get(mesh), operator: false })));
  assert.ok(found.get(a).some(id => id === `piece ${holder.uuid}`), found.get(a).join(' | '));
  // The other side's two shapes are given first; the set stands at the third, the holder's first.
  assert.deepEqual(encoded.assemblies.filter(([, , operation]) => operation === 5).map(([, place]) => place), [3]);
});

test('sliced in place among shapes of other Blends, a form is exactly the form it was, wherever the other side\'s fresh ids happen to sort', () => {
  // Three balls of three Blends meeting in one place: the order they fold in shows in the surface. The middle one is
  // sliced. Its other side's ids are fresh; before the set stood where the first piece stands, the pair folded at
  // whichever id came first and the fillets moved, about one time in two.
  const collator = new Intl.Collator();
  let earlier = 0, later = 0, outside = 0, inside = 0;
  for (let number = 1; number <= 16; number++) {
    const random = rng(number);
    const { objects, ball, other } = seeded(random, () => {
      const left = sphere(-.8, 'Left'), ball = sphere(0, 'Ball'), right = sphere(.8, 'Right'), objects = [left, ball, right];
      left.userData.sdf.blend = .05; ball.userData.sdf.blend = .2; right.userData.sdf.blend = .4;
      left.position.y = .5; right.position.y = -.4; for (const mesh of objects) mesh.updateMatrixWorld();
      const tools = page(objects);
      tools.selection.select([ball]);
      tools.cut(tools.pixel(.1, 2), tools.pixel(-.1, -2));
      return { objects, ball, other: named(objects, 'Ball · other side') };
    });
    assert.ok(other);
    if (collator.compare(other.uuid, ball.uuid) < 0) earlier++; else later++;
    const points = Float32Array.from({ length: 3 * 1500 }, () => (random() - .5) * 4.4);
    const together = sdfFieldAt(wasm, sdfFormParts(objects), objects)(points);
    // The form: the ball with its slice cutter far off, its other side out of the scene.
    const cutter = objects.find(object => object.userData.parentId === ball.uuid), gone = new Set(withDescendants([other], objects));
    cutter.position.x += 4096; cutter.updateMatrixWorld();
    const kept = objects.filter(object => !gone.has(object)), form = sdfFieldAt(wasm, sdfFormParts(kept), kept)(points);
    cutter.position.x -= 4096; cutter.updateMatrixWorld();
    const a = new Uint32Array(together.buffer), b = new Uint32Array(form.buffer);
    for (let i = 0; i < form.length; i++) {
      if (form[i] < 0) { inside++; assert.ok(together[i] < 0, `scene ${number}, sample ${i}: inside the form, ${together[i]} sliced`); }
      else { outside++; assert.equal(a[i], b[i], `scene ${number}, sample ${i}: ${form[i]} before the Slice, ${together[i]} sliced`); }
    }
  }
  assert.ok(earlier >= 3 && later >= 3, `the other side sorted before the ball ${earlier} times and after it ${later}`);
  assert.ok(outside > 10000 && inside > 2000, `${outside} samples outside, ${inside} inside`);
});
