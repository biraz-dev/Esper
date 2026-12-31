import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Pure SDF: the shapes the GPU draws are not meshed (progressive-sdf.ts
// setDrawn, sdf.ts skip); a command that reads them has them meshed first.
const { createProgressiveSDF } = await load('progressive-sdf');
const { createModifiers } = await load('modifiers');
const { createSDF, sdfSeed, sdfPreviewShapes } = await load('sdf');

const tick = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
function shape(x = 0, blend = 0) {
  const mesh = new THREE.Mesh(sdfSeed());
  mesh.userData = { kind: 'sdf-sphere', sdf: { radius: .5, blend, operation: 'union' } };
  mesh.position.x = x; mesh.updateMatrixWorld();
  return mesh;
}
function volume(x = 0) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).toNonIndexed());
  mesh.userData = { kind: 'sdf-volume', sdf: { operation: 'union', blend: 0 }, volume: { voxelSize: .05, bandVoxels: 4 } };
  mesh.position.x = x; mesh.updateMatrixWorld();
  return mesh;
}
function setup(objects) {
  // The meshing jobs (a settled job also warms its group's drag previews:
  // those are left aside, never answered).
  const requests = [];
  const runner = { run(job, key) { return new Promise((resolve, reject) => { if (key.includes(':live:')) requests.push({ job, key, resolve, reject }); }); },
    cancel(key) { for (const request of requests.filter(entry => entry.key === key)) request.reject(new DOMException('cancelled', 'AbortError')); } };
  const sdf = createProgressiveSDF({}, objects, () => {}, runner, () => {});
  const mods = createModifiers(objects, () => {}, sdf.geometry, sdf.sharedEvaluation);
  let drawn = new Set();
  sdf.setDrawn(() => drawn);
  const finish = request => request.resolve(request.job.objects.map(object => ({ id: object.id, limited: false, index: null,
    vertices: new Float32Array([0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]) })));
  const meshed = request => request.job.objects.map(object => object.id).sort();
  return { sdf, mods, requests, finish, meshed, draw(models) { drawn = new Set(models); }, dispose() { sdf.dispose(); mods.dispose(); } };
}
const ids = (...meshes) => meshes.map(mesh => mesh.uuid).sort();
const triangles = geometry => geometry?.getAttribute('position')?.count ?? 0;

test('a shape the GPU draws apart is not meshed, and does not hold up the others', async () => {
  const a = shape(), b = shape(10), s = setup([a, b]);
  s.draw([a]); s.sdf.update(false);
  assert.equal(s.requests.length, 1, 'one job'); assert.deepEqual(s.meshed(s.requests[0]), ids(b), 'for the shape not drawn');
  s.finish(s.requests[0]); await s.sdf.whenIdle(); s.sdf.update(false);
  assert.equal(triangles(s.sdf.geometry(b)), 3, 'published');
  assert.equal(triangles(s.sdf.geometry(a)), 0, 'no mesh made');
  assert.equal(s.sdf.triangles, 1, 'counting only the mesh made');
  // Moved, it still makes none.
  a.position.x = 1; s.sdf.update(false); await tick();
  assert.equal(s.requests.length, 1); s.dispose();
});

test('a shape the GPU draws with one it cannot is meshed with it', async () => {
  const a = shape(), b = shape(.6, .2), s = setup([a, b]);
  s.draw([a]); s.sdf.update(false);
  assert.equal(s.requests.length, 1); assert.deepEqual(s.meshed(s.requests[0]), ids(a, b), 'they meet: one group, meshed whole');
  s.finish(s.requests[0]); await s.sdf.whenIdle(); s.dispose();
});

function cutter(x, width, parentId) {
  const mesh = new THREE.Mesh(sdfSeed());
  mesh.userData = { kind: 'sdf-cube', sdf: { blend: 0, operation: 'subtract', width, height: .5, depth: 4 }, ...(parentId ? { parentId } : {}) };
  mesh.position.set(x, .5, 0); mesh.updateMatrixWorld();
  return mesh;
}

test('a cutter shared with a shape the GPU draws still cuts the shape that is meshed', async () => {
  // One cutter across two shapes apart: the GPU draws a and the cutter, b needs a mesh (an instance copies it, say).
  const a = shape(), b = shape(10), shared = cutter(5, 30), s = setup([a, b, shared]);
  s.draw([a, shared]); s.sdf.update(false);
  assert.equal(s.requests.length, 1, 'one job'); assert.deepEqual(s.meshed(s.requests[0]), ids(b, shared), 'b is meshed with the cutter that cuts it');
  s.finish(s.requests[0]); await s.sdf.whenIdle(); s.sdf.update(false);
  assert.equal(triangles(s.sdf.geometry(b)), 3, 'published'); assert.equal(triangles(s.sdf.geometry(a)), 0, 'no mesh made for the shape drawn');
  s.dispose();
});

test('a cutter that only cuts shapes the GPU draws stays out of the meshes made', async () => {
  // The cutter is grouped with a: it cannot reach b, nor the converted mesh (whose request holds every shape left to mesh).
  const group = new THREE.Mesh(sdfSeed()); group.userData = { kind: 'null' };
  const a = shape(), own = cutter(0, 2, group.uuid), b = shape(10), v = volume(20);
  a.userData.parentId = group.uuid;
  const s = setup([group, a, own, b, v]);
  s.draw([a, own]); s.sdf.update(false);
  assert.equal(s.requests.length, 1, 'one job'); assert.deepEqual(s.meshed(s.requests[0]), ids(b, v), 'without the cutter of the shape drawn');
  s.finish(s.requests[0]); await s.sdf.whenIdle(); s.dispose();
});

test('a converted mesh is grouped apart from shapes the GPU draws away from it (the mesher would send one group)', async () => {
  const v = volume(), a = shape(10), b = shape(20), s = setup([v, a, b]);
  s.sdf.update(false);
  assert.equal(s.requests.length, 1); assert.deepEqual(s.meshed(s.requests[0]), ids(v, a, b), 'without drawn shapes: one request for all');
  s.finish(s.requests[0]); await s.sdf.whenIdle();
  s.draw([a, b]); v.position.y = .1; s.sdf.update(false);
  assert.equal(s.requests.length, 2); assert.deepEqual(s.meshed(s.requests[1]), ids(v), 'drawn apart, they are left out');
  s.finish(s.requests[1]); await s.sdf.whenIdle(); s.dispose();
});

test('a newly drawn shape keeps its mesh; one no longer drawn is meshed at once, or finds the mesh it had', async () => {
  const a = shape(), b = shape(10), s = setup([a, b]);
  s.sdf.update(false);
  assert.equal(s.requests.length, 2);
  s.requests.forEach(s.finish); await s.sdf.whenIdle(); s.sdf.update(false);
  const mesh = s.sdf.geometry(a);
  assert.equal(triangles(mesh), 3);
  // Drawn now: nothing to evaluate, the mesh stays.
  s.draw([a, b]);
  assert.equal(s.sdf.update(false), false, 'no evaluation'); assert.equal(s.requests.length, 2);
  // Another change evaluates; the drawn shape keeps the mesh it had.
  b.position.x = 11; s.sdf.update(false); await s.sdf.whenIdle(); s.sdf.update(false);
  assert.equal(s.requests.length, 2, 'nothing meshed'); assert.equal(s.sdf.geometry(a), mesh);
  // No longer drawn and unchanged since it was meshed: its mesh is found, not made again.
  s.draw([b]); s.sdf.update(false); await s.sdf.whenIdle(); s.sdf.update(false);
  assert.equal(s.requests.length, 2); assert.equal(s.sdf.geometry(a), mesh);
  // No longer drawn, and changed: meshed at once.
  s.draw([a, b]); a.position.x = .5; s.sdf.update(false); await s.sdf.whenIdle();
  s.draw([b]); s.sdf.update(false);
  assert.equal(s.requests.length, 3); assert.deepEqual(s.meshed(s.requests[2]), ids(a));
  s.finish(s.requests[2]); await s.sdf.whenIdle(); s.dispose();
});

test('a command meshes the drawn shapes it reads first, and its guard stays good once it lets go of them', async () => {
  const a = shape(), b = shape(10), s = setup([a, b]);
  s.draw([a, b]); s.sdf.update(false); await s.sdf.whenIdle();
  assert.equal(s.requests.length, 0, 'nothing meshed while drawn');
  let seen = 0, guard;
  const command = s.sdf.withCurrent(() => { seen = triangles(s.sdf.geometry(a)); guard = s.sdf.currentGuard(); }, undefined, [a]);
  await tick();
  assert.equal(s.requests.length, 1); assert.deepEqual(s.meshed(s.requests[0]), ids(a), 'its target alone');
  s.finish(s.requests[0]); await command;
  assert.equal(seen, 3, 'the command found the mesh');
  assert(guard(), 'the scene has not changed for it'); assert.equal(s.requests.length, 1);
  a.position.x = .2; assert(!guard(), 'until it does'); s.dispose();
});

test('a command that reads a drawn shape while another is being meshed has its shape meshed all the same', async () => {
  // (Its input is of the same scene, key for key, as the one being meshed: it was let go of as nothing new, and the
  // command read the surface its shape was born with. Seen failing before the change of 24 December.)
  // `a` drawn by the GPU, `b` meshed for the display's own sake, as a shape that a linked copy shows is.
  {
    const a = shape(), b = shape(10), s = setup([a, b]);
    s.draw([a]); s.sdf.update(false);
    assert.deepEqual(s.requests.map(s.meshed), [ids(b)], 'the display meshes b');
    let seen = -1;
    const command = s.sdf.withCurrent(() => { seen = triangles(s.sdf.geometry(a)); }, undefined, [a]);
    await tick(); s.finish(s.requests[0]); await tick();
    assert.deepEqual(s.requests.slice(1).map(s.meshed), [ids(a)], 'then the command\'s shape');
    s.finish(s.requests[1]); await command;
    assert.equal(seen, 3, 'the command found the mesh'); s.dispose();
  }
  // Both drawn by the GPU; `c` being meshed for a command that was stopped with Escape, and a second command on `a`,
  // which leaves as many shapes to the GPU, but not the same ones. (A wrong cure, run and failing here: begun only
  // where it leaves fewer of them to the GPU than the one being made.)
  {
    const a = shape(), c = shape(10), s = setup([a, c]), escape = new AbortController();
    s.draw([a, c]); s.sdf.update(false); await s.sdf.whenIdle();
    const stopped = assert.rejects(s.sdf.withCurrent(() => {}, escape.signal, [c]));
    await tick(); assert.deepEqual(s.requests.map(s.meshed), [ids(c)], 'c for the first command');
    escape.abort(); await stopped;
    let seen = -1;
    const command = s.sdf.withCurrent(() => { seen = triangles(s.sdf.geometry(a)); }, undefined, [a]);
    await tick(); s.finish(s.requests[0]); await tick();
    assert.deepEqual(s.requests.slice(1).map(s.meshed), [ids(a)], 'then a for the second');
    s.finish(s.requests[1]); await command;
    assert.equal(seen, 3, 'the second command found the mesh'); s.dispose();
  }
});

test('a shape that the GPU stops drawing while another is being meshed is meshed after it, though no command asks', async () => {
  // (Stats opened, which reads the surface of every shape, while the display meshes one that a linked copy shows. Passed
  // before; a wrong cure of the fault above, run and failing here: what waited begun only where a command needs a shape
  // that the one just made left out. The shape then had no mesh for as long as nothing in the scene changed.)
  const a = shape(), b = shape(10), s = setup([a, b]);
  s.draw([a]); s.sdf.update(false);
  assert.deepEqual(s.requests.map(s.meshed), [ids(b)], 'b is being meshed');
  s.draw([]); s.sdf.update(false);
  s.finish(s.requests[0]); await tick();
  assert.deepEqual(s.requests.slice(1).map(s.meshed), [ids(a)], 'then a');
  s.finish(s.requests[1]); await s.sdf.whenIdle(); s.sdf.update(false);
  assert.equal(triangles(s.sdf.geometry(a)), 3); s.dispose();
});

test('a scene changed and changed back while it is meshed is meshed once', async () => {
  // (The other half of the rule above: what waited is let go of where it is the scene just meshed and needs nothing
  // more. Begun all the same, it made an evaluation and a redraw for nothing: that version was run, and fails here.)
  const a = shape(), s = setup([a]);
  s.sdf.update(false); assert.equal(s.requests.length, 1);
  a.position.x = 1; s.sdf.update(false); a.position.x = 0; s.sdf.update(false);
  assert.equal(s.sdf.pendingInputs, 2, 'the scene as it was waits');
  s.finish(s.requests[0]); await tick(); await s.sdf.whenIdle(); await tick();
  assert.deepEqual([s.requests.length, s.sdf.pendingInputs, s.sdf.publishedRevision], [1, 0, 1], 'the first evaluation\'s result stands, and no other was made');
  assert.equal(triangles(s.sdf.geometry(a)), 3); s.dispose();
});

test('the GPU display tells a converted mesh waiting for its textures from one it cannot draw', () => {
  const v = volume(), a = shape(.6), apart = volume(10);
  const undrawable = new Set(), waiting = new Set();
  const lookup = mesh => mesh === v ? undefined : null;
  const sources = sdfPreviewShapes([v, a, apart], new Set([v, a, apart]), undrawable, lookup, waiting);
  assert.deepEqual([...waiting], [v], 'it waits, by itself');
  assert.deepEqual([...undrawable], [apart], 'one with no textures to come cannot be drawn');
  // (In the order of the shapes' ids, as every group is gathered: which of the first two comes first changes from run to run.)
  assert.deepEqual(sources.filter(Boolean).map(source => source.shapes.map(entry => entry.mesh.uuid)), [[a.uuid]], 'what it touches is drawn without it');
  assert.equal(sources.length, 3, 'the one that cannot be drawn is not, and one group still waits'); assert.equal(sources[2], null);
  // Asked without it (the drag preview): the group waits whole, and neither of its shapes is said to be past drawing.
  const past = new Set();
  assert.deepEqual(sdfPreviewShapes([v, a, apart], new Set([v, a, apart]), past, lookup), [null, null]); assert.deepEqual([...past], [apart]);
});

test('a shape waiting for its textures is left out of its form until they come, as a hidden one is', () => {
  // (A Cage added to a scene took the form it came into off the screen, its blends and its other Cages with it, until its
  // textures were made. Wrong versions run here, each failing: the whole group waits, as it did; the shape left out, but
  // no word that a group waits, which Matrix's ray along a pull must know, or a word for each shape in place of each
  // group; its textures asked for again as the others are grouped, which would count a frame's asking twice; a group that
  // cannot be drawn counted as waiting for one of its shapes; only the first that waits left out; a shape left out of the
  // whole scene, not only of what is drawn, and its Field with it, so that the others were bent no more.)
  const texture = mesh => ({ near: null, far: null, nearOrigin: new THREE.Vector3(), nearSpacing: .05, nearCounts: new THREE.Vector3(2, 2, 2), farOrigin: new THREE.Vector3(),
    farSpacing: .2, farCounts: new THREE.Vector3(2, 2, 2), band: .2, threshold: .15, cap: 1, stride: 1, name: mesh.uuid });
  const told = (objects, coming, shapes = objects) => {
    const undrawable = new Set(), waiting = new Set(), why = [], asks = new Map();
    const sources = sdfPreviewShapes(objects, new Set(shapes), undrawable, mesh => {
      asks.set(mesh, (asks.get(mesh) ?? 0) + 1);
      return coming.includes(mesh) ? undefined : mesh.userData.none ? null : texture(mesh);
    }, waiting, why);
    assert.deepEqual([...asks.values()].filter(count => count !== 1), [], 'each is asked about once');
    return { groups: sources.filter(Boolean).map(source => ids(...source.shapes.map(entry => entry.mesh)).join(' ')).sort(), nulls: sources.filter(source => !source).length,
      waiting: ids(...waiting), undrawable: ids(...undrawable), why, bends: sources.map(source => source?.warps?.length ?? 0) };
  };
  const drawn = (...groups) => groups.map(group => ids(...group).join(' ')).sort();
  const same = (objects, coming, groups, nulls, waits = coming) => {
    const { groups: found, nulls: none, waiting, undrawable, why } = told(objects, coming);
    assert.deepEqual({ found, none, waiting, undrawable, why }, { found: drawn(...groups), none: nulls, waiting: ids(...waits), undrawable: [], why: [] });
  };
  // In the middle of a row: the two it joins are drawn apart until it comes, then all three as one.
  const left = shape(0), late = volume(.8), right = shape(1.6), row = [left, late, right];
  same(row, [late], [[left], [right]], 1); same(row, [], [row], 0);
  // A cutter: what it cuts is drawn whole until then, as with a hidden one.
  const cutter = volume(.5); cutter.userData.sdf = { operation: 'subtract', blend: 0 };
  same([left, cutter], [cutter], [[left]], 1); same([left, cutter], [], [[left, cutter]], 0);
  // Alone, nothing is drawn, and it is said to wait. Two that wait in one form: one group waits. Two in two: two.
  same([late], [late], [], 1);
  const other = volume(1.4), far = volume(20);
  same([left, late, other], [late, other], [[left]], 1); same([left, late, far], [late, far], [[left]], 2);
  // One of two is there: it is drawn, with what it touches.
  same([left, late, other], [other], [[left, late]], 1);
  // Beside one that can have no textures the whole form is left to its mesh, and nothing of it waits.
  const never = volume(1.4); never.userData.none = true;
  const stuck = told([left, late, never], [late]);
  assert.deepEqual([stuck.groups, stuck.nulls, stuck.waiting, stuck.undrawable, stuck.why.length], [[], 1, [], ids(left, late, never), 1]);
  // Under one Field with it, the others are bent as they were.
  const parent = new THREE.Mesh(new THREE.BufferGeometry()); parent.userData = { kind: 'null' };
  const field = new THREE.Mesh(new THREE.BufferGeometry()); field.userData = { kind: 'field', parentId: parent.uuid, fieldTargets: null,
    field: { radius: 3, strength: 1, translation: [0, .3, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } }; field.updateMatrixWorld();
  const bent = shape(0), coming = volume(.8); bent.userData.parentId = coming.userData.parentId = parent.uuid;
  const scene = [parent, field, bent, coming], before = told(scene, [coming], [bent, coming]), after = told(scene, [], [bent, coming]);
  assert.deepEqual([before.groups, before.bends], [drawn([bent]), [1, 0]], 'bent already'); assert.deepEqual([after.groups, after.bends], [drawn([bent, coming]), [1]]);
});

test('a converted cutter is asked for its textures by each form it may cut, as far as that form\'s blend reaches', () => {
  // (It is in the group of every form of its scope. Asked by the first alone, whose edges were hard, its far texture stopped
  // at its own band, and the soft cut through the other form was drawn as much as 3 mm too deep, for good. Wrong versions
  // run here, each failing: the first form's ask for them all; the last answer for them all, and the first given, once
  // something else of the scene waits and the forms are grouped again; each asked again then.)
  for (const hardFirst of [true, false]) for (const [late, refused] of [[false, false], [true, false], [false, true], [true, true]]) {
    const hard = shape(-1), soft = shape(1, .3), cutter = volume(), coming = volume(30), [first, second] = ids(hard, soft);
    cutter.geometry = new THREE.BoxGeometry(4, .2, .2).toNonIndexed(); cutter.userData.sdf = { operation: 'subtract', blend: 0 };
    // (Groups are gathered in the order of their shapes' ids.)
    [hard.uuid, soft.uuid] = hardFirst ? [first, second] : [second, first];
    const texture = { near: null, far: null, nearOrigin: new THREE.Vector3(), nearSpacing: .05, nearCounts: new THREE.Vector3(2, 2, 2), farOrigin: new THREE.Vector3(),
      farSpacing: .2, farCounts: new THREE.Vector3(2, 2, 2), band: .2, threshold: .15, cap: 1, stride: 1, name: 'cutter' };
    const objects = [hard, soft, cutter, ...(late ? [coming] : [])], asks = [], undrawable = new Set(), waiting = new Set();
    const sources = sdfPreviewShapes(objects, new Set(objects), undrawable, (mesh, reach, near) => {
      if (mesh === coming) return undefined;
      asks.push([reach, ...near].map(value => +value.toFixed(3)).join(' '));
      return refused && reach > 0 ? null : texture;
    }, waiting, []);
    const told = `${hardFirst ? 'the hard' : 'the soft'} form first${late ? ', a Cage on its way' : ''}${refused ? ', its farther textures not to be had' : ''}`;
    // (A shape on its way is a form of the scene as well, and the cutter is in its group.)
    assert.deepEqual(asks.sort(), [...(late ? ['0 0 0'] : []), '0 0 0', '0.3 0.075 0.075'], told);
    assert.deepEqual(sources.filter(Boolean).map(source => ids(...source.shapes.map(entry => entry.mesh)).join(' ')).sort(),
      [hard, ...(refused ? [] : [soft])].map(form => ids(form, cutter).join(' ')).sort(), told);
    assert.deepEqual([ids(...waiting), ids(...undrawable)], [late ? ids(coming) : [], refused ? ids(soft, cutter) : []], told);
  }
});

// A row of groups that touch, each a shape with a cutter of its own: one connected shape.
function beads(count) {
  const objects = [];
  for (let i = 0; i < count; i++) {
    const group = new THREE.Mesh(sdfSeed()); group.userData = { kind: 'null' };
    const bead = shape(i * .8, .25), hole = shape(i * .8);
    bead.userData.parentId = group.uuid;
    hole.userData = { kind: 'sdf-sphere', sdf: { radius: .3, blend: 0, operation: 'subtract' }, parentId: group.uuid };
    hole.position.y = .9; hole.updateMatrixWorld();
    objects.push(group, bead, hole);
  }
  return objects;
}

test('a shape of more groups with their own cutters than can meet falls back to its mesh, and the mesher says why', () => {
  const objects = beads(25), apart = shape(100), shapes = objects.filter(mesh => mesh.userData.kind !== 'null');
  const undrawable = new Set();
  let sources;
  assert.doesNotThrow(() => { sources = sdfPreviewShapes([...objects, apart], new Set([...shapes, apart]), undrawable); }, 'the frame that draws it goes on');
  assert.equal(sources.length, 2); assert.equal(sources.filter(source => source === null).length, 1, 'that shape is not drawn');
  assert.deepEqual(sources.find(Boolean).shapes.map(entry => entry.mesh), [apart], 'the others are');
  assert.deepEqual([...undrawable].map(mesh => mesh.uuid).sort(), ids(...shapes), 'its shapes are to be meshed');
  // Meshed (no longer skipped), the mesher's refusal is what the user reads.
  const reports = [], sdf = createSDF({}, objects, message => reports.push(message));
  sdf.skip(new Set()); sdf.update(false);
  assert.equal(reports.length, 1); assert.match(reports[0], /At most 24 groups with their own cutters/);
  sdf.dispose();
  // One group fewer is drawn as before.
  const fewer = beads(24);
  assert(sdfPreviewShapes(fewer, new Set(fewer))[0], 'at the limit it is gathered');
});

test('a shape whose outline crosses itself falls back to its mesh instead of stopping the frame', () => {
  const bow = shape(), beside = shape(.6, .2), apart = shape(100);
  bow.userData = { kind: 'sdf-polygon', sdf: { blend: 0, operation: 'union', height: .5,
    contour: [[-1, -1], [1, 1], [1, -1], [-1, 1]].map(position => ({ position, in: [0, 0], out: [0, 0] })) } };
  const undrawable = new Set();
  let sources;
  assert.doesNotThrow(() => { sources = sdfPreviewShapes([bow, beside, apart], new Set([bow, beside, apart]), undrawable); });
  assert.equal(sources.filter(source => source === null).length, 1); assert.deepEqual(sources.find(Boolean).shapes.map(entry => entry.mesh), [apart]);
  assert.deepEqual([...undrawable].map(mesh => mesh.uuid).sort(), ids(bow, beside), 'its group is to be meshed whole');
  const reports = [], sdf = createSDF({ sdf_build_shapes() {} }, [bow, beside, apart], message => reports.push(message));
  sdf.skip(new Set([apart])); sdf.update(false);
  assert.equal(reports.length, 1); assert.match(reports[0], /The contour crosses itself/);
  sdf.dispose();
});
