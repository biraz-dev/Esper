import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { ball, converted, field, grid, group, linked, main, mirror, openScene } from './frame-loop-kit.mjs';

// The display draws a form of up to eight different Cages and converted meshes, five where a Field bends it (grid-slots.ts).
// One more, or a pull, and the form goes over to its mesh, which is made only from then on: a few seconds for such a form.
// Until 31 December it was gone from the screen for as long, from under the hand that pulled it (found by a review before
// eight were let in; until then a fourth Cage did it). Now it stands as it was drawn last until its mesh has come
// (src/held-groups.ts). And what is a mesh already stays over an Undo (display-snapshots.ts renew), as it always has while a pull
// of another form makes nothing. Here main.ts's own frame runs over whole scenes, with the display, the mesher and the meshes on
// show as the page has them (frame-loop-kit.mjs), and each frame is asked what stands on the screen, and how often.
const { PREVIEW_VOLUMES_BENT, PREVIEW_VOLUMES_MORE } = await load('grid-slots'), { softTint } = await load('soft-tint'), { ATLAS_SIDE } = await load('far-atlas');
const row = (count, parent, from = 0) => Array.from({ length: count }, (_, i) => converted([from + i * .3, 0, 0], { parent }));
/** How many surfaces the display of meshes has in the scene. */
const surfaces = ({ scene, display }) => scene.children.filter(child => child.isMesh && !child.userData.gpuPreview && display.model(child) !== child).length;
/** What stands on the screen: each form the card draws, by how many shapes it has ('held 6'), and how many shapes are meshes.
 * (An import that shows until its shape is meshed, unblended, is none: a Cage has none.) */
const seen = ({ groups, meshes }) => [...groups.map(({ shapes, held }) => `${held ? 'held' : 'drawn'} ${shapes.length}`), ...meshes.length ? [`meshes ${meshes.length}`] : []].join(', ');
// (Wrong versions seen to fail here: nothing held, as before, or for one frame alone; the hold ended only by a mesh of the very
// latest pose, which a hand that goes on moving never sees, or by none; a form left to its mesh counted among what a drag needs no
// mesh of, so that none came while the hand was on it; a frame asked for again and again while it waits, or none as the wait is over; the
// marks of a selection left as they were.)
test('a form that a pull takes off the display stands as it was, under the hand, until its mesh has come', async () => {
  const pot = group(), grids = row(PREVIEW_VOLUMES_BENT + 1, pot), objects = [pot, ...grids], page = openScene(objects);
  assert.equal(seen(await page.frame()), 'drawn 6'); const [was] = page.last.groups, marks = drawn => drawn.solids.map((_, i) => drawn.extras[i * 4 + 3]);
  await page.frame(); assert.deepEqual([page.requests.length, page.asked], [0, 0]);
  // The first move of the hand puts a Field over the form, and the hand rests.
  page.state.selected = [pot]; await page.frame(); page.state.moving = true; const pull = field(pot); objects.push(pull);
  assert.equal(seen(await page.frame()), 'held 6'); assert.deepEqual(page.state.meshedWhy, ['more than 5 converted meshes or Cages combine in it, and a Field or a lattice bends it'], 'Stats says why at once');
  const [held] = page.last.groups; for (const name of ['inverses', 'sizes', 'head', 'program', 'shortcuts']) assert.deepEqual(held[name], was[name], name); assert.deepEqual(held.volumes, was.volumes);
  assert.equal(page.asked, 1, 'a frame, from which on it is meshed'); assert.equal(seen(await page.frame()), 'held 6'); pull.position.x = .05; assert.equal(seen(await page.frame()), 'held 6');
  assert.deepEqual(page.requests.map(({ job }) => job.objects.length), [6], 'as the hand goes on'); assert.equal(page.asked, 0, 'and the page rests while that is made');
  // It is what is seen: a click finds it, and it shows that it is chosen, also when that changes meanwhile.
  assert.deepEqual([page.preview.shapes, page.state.viewport.dataset.gpuPreview, marks(held)], [[grids], undefined, [0, 0, 0, 0, 0, 0]]);
  page.state.selected = [grids[4], grids[1]]; await page.frame(); assert.deepEqual(marks(page.last.groups[0]), [0, 2, 0, 0, 1, 0]); page.state.selected = [pot];
  // The hand goes on, a pose a frame. The mesh that comes is of the first of them, and is shown; the newest follows it.
  for (let pose = 1; pose <= 5; pose++) { pull.position.x = pose * .1; assert.equal(seen(await page.frame()), 'held 6', `pose ${pose}`); }
  await page.answer(); assert.equal(seen(await page.frame()), 'meshes 6'); assert.equal(page.asked, 1, 'one frame more, for the boxes of buried shapes'); assert.equal(seen(await page.frame()), 'meshes 6'); assert.equal(page.asked, 0);
  page.state.moving = false; for (let turn = 0; turn < 4; turn++) { await page.answer(); assert.equal(seen(await page.frame()), 'meshes 6'); }
  assert.deepEqual([page.requests.length, page.state.heldGroups.count], [0, 0]);
  // Taken back, the pull leaves the form to the display again, at once.
  objects.pop(); assert.equal(seen(await page.frame()), 'drawn 6'); page.dispose();
  // (As the hand goes on, also with something else on the screen that the display draws.)
  const other = group(), beside = openScene([other, ...row(6, other), ball([0, 40, 0])]), soft = field(other); await beside.frame(); beside.state.selected = [other]; beside.state.moving = true; beside.objects.push(soft);
  for (let pose = 1; pose <= 3; pose++) { soft.position.x = pose * .1; assert.equal(seen(await beside.frame()), 'held 6, drawn 1'); } assert.deepEqual(beside.requests.map(({ job }) => job.objects.length), [6]); beside.dispose();
});

test('a pull that is let go at once leaves its form as it was until the mesh comes', async () => {
  const pot = group(), objects = [pot, ...row(6, pot)], page = openScene(objects); await page.frame();
  page.state.moving = true; objects.push(field(pot)); await page.frame(); page.state.moving = false;
  for (let turn = 0; turn < 3; turn++) assert.equal(seen(await page.frame()), 'held 6');
  await page.answer(); assert.equal(seen(await page.frame()), 'meshes 6'); page.dispose();
});

// (Wrong versions seen to fail here: a form shown twice, by its picture and in the form it has come into; the held ones drawn
// after all others, so that each form moved to another box and had its textures packed and sent anew; one of the two forgotten.)
test('two forms that come together past the limit, and a form that one more comes into, stand as they were; each keeps its box', async () => {
  const [near, far] = [group(), group()], objects = [near, far, ...row(5, near), ...row(5, far, 9), converted([-20, 0, 0])], page = openScene(objects), boxes = () => new Map(page.last.groups.map(({ solids }, i) => [solids[0].uuid, page.preview.boxes[i].uuid]));
  assert.equal(seen(await page.frame()), 'drawn 5, drawn 5, drawn 1'); const at = boxes(), bytes = page.preview.atlasBytes; assert.ok(bytes > 0); assert.equal(page.atlases.length, 2);
  page.state.moving = true; for (const mesh of objects) if (mesh.userData.parentId === far.uuid) mesh.position.x -= 7.6;
  assert.equal(seen(await page.frame()), 'held 5, held 5, drawn 1'); assert.deepEqual(boxes(), at); assert.deepEqual([page.preview.atlasBytes, page.atlases.length], [bytes, 2], 'nothing is sent anew');
  await page.frame(); await page.answer(); assert.equal(seen(await page.frame()), 'drawn 1, meshes 10'); page.dispose();
  // A ninth: its own picture stands where it was, if it had one.
  const pot = group(), others = [pot, ...row(PREVIEW_VOLUMES_MORE, pot)], full = openScene(others); assert.equal(seen(await full.frame()), 'drawn 8');
  const ninth = converted([1, .3, 0], { parent: pot }); others.push(ninth); assert.equal(seen(await full.frame()), 'held 8'); await full.frame(); await full.answer(); assert.equal(seen(await full.frame()), 'meshes 9');
  full.dispose();
  // One that goes from a full form straight into another: the first is drawn without it, and its picture is let go of. (It is the
  // one shape that is seen nowhere until the mesh comes.)
  const pots = [group(), group()], sets = pots.map((parent, i) => row(PREVIEW_VOLUMES_MORE, parent, i * 12)), both = openScene([...pots, ...sets.flat()]); assert.equal(seen(await both.frame()), 'drawn 8, drawn 8');
  sets[0][0].userData.parentId = pots[1].uuid; sets[0][0].position.x = 13; assert.equal(seen(await both.frame()), 'drawn 7, held 8'); await both.frame(); await both.answer(); assert.equal(seen(await both.frame()), 'drawn 7, meshes 9'); both.dispose();
});

// (Wrong versions seen to fail here: a form known by its objects, which Undo makes anew; one held of which a shape is no longer in
// the scene, or is hidden, also where that is a cutter, whose cut would stay; one let go of once a single shape of it waits for no
// mesh; what was drawn before a frame without the display, or before Mesh Master opened, still held after.)
test('a held form outlives an Undo, whose objects are new; it goes with a shape that is deleted or hidden, with its project, and where the display draws nothing', async () => {
  const pulled = async () => { const pot = group(), objects = [pot, ...row(6, pot), ball([0, 40, 0])], page = openScene(objects); await page.frame(); objects.push(field(pot)); assert.equal(seen(await page.frame()), 'held 6, drawn 1'); return page; };
  let page = await pulled(); page.restore(); assert.equal(seen(await page.frame()), 'held 6, drawn 1'); assert.ok(page.last.solids.every(mesh => page.objects.includes(mesh)), 'the shapes a click finds are the new ones');
  await page.frame(); await page.answer(); assert.equal(seen(await page.frame()), 'drawn 1, meshes 6'); page.dispose();
  page = await pulled(); page.objects.splice(2, 1); assert.equal(seen(await page.frame()), 'drawn 5, drawn 1', 'one fewer, and the display draws it again'); page.dispose();
  // (With three more come into it, what is left without one is still past the display.)
  for (const go of [objects => objects.splice(2, 1), objects => { objects[2].userData.hidden = true; }]) { page = await pulled(); page.objects.push(...row(3, page.objects[0])); assert.equal(seen(await page.frame()), 'drawn 1, held 6'); go(page.objects); assert.equal(seen(await page.frame()), 'drawn 1'); page.dispose(); }
  for (const go of [(objects, cutter) => objects.splice(objects.indexOf(cutter), 1), (objects, cutter) => { cutter.userData.hidden = true; }]) {
    const pot = group(), cutter = ball([0, .4, 0], { parent: pot, operation: 'subtract' }), objects = [pot, ...row(6, pot), cutter]; page = openScene(objects); assert.equal(seen(await page.frame()), 'drawn 7'); objects.push(field(pot)); assert.equal(seen(await page.frame()), 'held 7'); go(objects, cutter); assert.equal(seen(await page.frame()), ''); page.dispose();
  }
  // (It stays while the textures of one of its shapes are made anew, which is left to neither the display nor its mesh meanwhile.)
  page = await pulled(); page.objects.push(...row(1, page.objects[0], 1.8)); page.grids.set(page.objects[2].uuid, undefined); for (let turn = 0; turn < 2; turn++) assert.equal(seen(await page.frame()), 'drawn 1, held 6'); page.dispose();
  // (And those textures come as the mesh of the rest does, which was made without it: it waits for its own, and they with it.)
  { const pot = group(), objects = [pot, ...row(7, pot)]; page = openScene(objects); assert.equal(seen(await page.frame()), 'drawn 7'); objects.push(field(pot)); page.grids.set(objects[1].uuid, undefined); for (let turn = 0; turn < 3; turn++) assert.equal(seen(await page.frame()), 'held 7');
    await page.answer(); page.grids.set(objects[1].uuid, grid()); for (let turn = 0; turn < 2; turn++) assert.equal(seen(await page.frame()), 'held 7'); await page.answer(); assert.equal(seen(await page.frame()), 'meshes 7'); page.dispose(); }
  page = await pulled(); page.objects[0].userData.hidden = true; assert.equal(seen(await page.frame()), 'drawn 1'); page.dispose();
  page = await pulled(); page.restore(true); assert.equal(seen(await page.frame()), 'drawn 1'); page.dispose();
  page = await pulled(); page.state.pureSDF = false; await page.frame(); page.state.pureSDF = true; assert.equal(seen(await page.frame()), 'drawn 1'); page.dispose();
  // (Also where the card draws only what moves meanwhile, as it can while meshes are drawn.)
  page = await pulled(); Object.assign(page.state, { pureSDF: false, moving: true, selected: [page.objects[7]], gpuPreview: { checked: true } }); assert.equal((await page.frame()).groups.length, 1); Object.assign(page.state, { pureSDF: true, moving: false }); assert.equal(seen(await page.frame()), 'drawn 1'); page.dispose();
  assert.match(main, /if \(meshMaster\.showing \|\| hollower\.showing\) \{\s+if \(raymarch\.shown\) raymarch\.hide\(\);\s+heldGroups\.clear\(\);/);
});

// While a form is held its shapes have no surface yet, and after an Undo the surface on show is of the shape before it. Until a
// fourth reading of 31 December a new Shell over a held form got the wall of one with no size, and Box, Lasso and Paint took a shape
// of it by its middle alone; and after an Undo of anything a blue box stood round every shape of a form that is a mesh. (And ever
// since the card draws shapes without meshes, round one it draws that is meshed besides, for a linked copy, until that mesh came.)
// The balls say it: a converted mesh has its import to go by until it is meshed; a ball, or a Cage, has nothing.
const WHOLE = '1,1,1', PIECE = '0.1,0.1,0';
/** How large these shapes are taken to be by F, by a new Shell and by the Box (WHOLE, their own extent, or PIECE, what was made of
 * each), and how many shapes of all have a blue box round them. */
const told = (page, meshes) => { const sizes = page.sizes().filter(({ mesh }) => meshes.some(({ uuid }) => uuid === mesh.uuid)), size = box => box.isEmpty() ? 'none' : box.getSize(new THREE.Vector3()).toArray().map(value => +value.toFixed(3)).join();
  return [...['framed', 'shelled', 'picked'].map(which => [...new Set(sizes.map(each => size(each[which])))].join(' or ')), page.last.boxed.length]; };
// (Wrong versions seen to fail here: each of the four asking for what the card draws now alone, as the page did, or leaving out one
// of what makes it right; the wall by the surface on show, or never by it; a box round nothing at all; none where nothing is seen
// yet; and what the mesher only lets stand in for a shape taken for its surface.)
test('a shape that is seen has its size, and no blue box round it: drawn, held, as its mesh, and over an Undo; a buried one has its box', async () => {
  const pot = group(), form = [...row(6, pot), ball([.2, .3, 0], { parent: pot })], alone = ball([0, 40, 0]), objects = [pot, ...form, alone], page = openScene(objects);
  assert.equal(seen(await page.frame()), 'drawn 7, drawn 1'); assert.deepEqual(told(page, form), [WHOLE, WHOLE, WHOLE, 0]);
  objects.push(field(pot)); for (let turn = 0; turn < 3; turn++) { assert.equal(seen(await page.frame()), 'held 7, drawn 1'); assert.deepEqual(told(page, form), [WHOLE, WHOLE, WHOLE, 0], `held, frame ${turn}`); }
  await page.answer(); assert.equal(seen(await page.frame()), 'drawn 1, meshes 7'); assert.deepEqual(told(page, form), [PIECE, PIECE, PIECE, 0], 'by its mesh');
  // (Undone, the lone ball's move: the form shows by the surfaces it had. How large it is now, only its own numbers tell. In the
  // first frame the page has not yet asked what of the new objects the card draws, and takes it that all are drawn.)
  const kept = page.keep(); alone.position.x = 1; await page.frame(); page.restore(false, kept); for (let turn = 0; turn < 3; turn++) { assert.equal(seen(await page.frame()), 'drawn 1, meshes 7'); assert.deepEqual(told(page, form), turn ? [PIECE, WHOLE, PIECE, 0] : [WHOLE, WHOLE, WHOLE, 0], `undone, frame ${turn}`); }
  await page.answer(id => id === form[2].uuid); assert.equal(seen(await page.frame()), 'drawn 1, meshes 6'); assert.equal(page.last.boxed[0].uuid, form[2].uuid); assert.deepEqual(told(page, [form[2]]).slice(2), [WHOLE, 1], 'buried: by its box'); page.dispose();
  // A form that the card never drew: until its mesh comes, a box is all there is of a ball in it.
  const many = group(), lost = ball([.2, .3, 0], { parent: many }), never = openScene([many, ...row(PREVIEW_VOLUMES_MORE + 1, many), lost]); await never.frame(); for (let turn = 0; turn < 2; turn++) { assert.equal(seen(await never.frame()), ''); assert.deepEqual(never.last.boxed, [lost]); }
  await never.answer(); assert.equal(seen(await never.frame()), 'meshes 10'); assert.deepEqual(told(never, [lost]), [PIECE, PIECE, PIECE, 0]); never.dispose();
  // The same where meshes are drawn: a new ball; it made smaller; and that undone.
  const lone = ball([0, 0, 0]), meshes = openScene([lone]); meshes.state.pureSDF = false; const settle = async () => { for (let turn = 0; turn < 3; turn++) { await meshes.frame(); await meshes.answer(); } await meshes.frame(); };
  assert.equal(seen(await meshes.frame()), ''); assert.deepEqual(told(meshes, [lone]).slice(1), [WHOLE, WHOLE, 1]); await settle(); assert.deepEqual(told(meshes, [lone]), [PIECE, PIECE, PIECE, 0]);
  const large = meshes.keep(); lone.userData.sdf.radius = .2; await meshes.frame(); assert.deepEqual(told(meshes, [lone]), [PIECE, '0.4,0.4,0.4', PIECE, 0], 'smaller, its mesh on the way'); await settle(); assert.deepEqual(told(meshes, [lone]), [PIECE, PIECE, PIECE, 0]);
  meshes.restore(false, large); assert.equal(seen(await meshes.frame()), 'meshes 1'); assert.deepEqual(told(meshes, [lone]), [PIECE, WHOLE, PIECE, 0]); meshes.dispose();
  // And what the card draws and the mesher makes besides, since a linked copy shows it: two that are new in such a form, of which
  // one lies within the others; and a form that a copy is made of, which the mesher had left to the card till then.
  const shown = group(), fresh = ball([.4, .5, 0], { parent: shown }), within = ball([.3, 0, 0], { parent: shown }), other = group(), left = ball([.2, 60, 0], { parent: other }), copied = openScene([shown, ...row(3, shown), other, left, linked(shown, [0, -20, 0])]), { objects: scene } = copied;
  await copied.frame(); await copied.answer(); scene.push(fresh, within); for (let turn = 0; turn < 3; turn++) { assert.equal((await copied.frame()).solids.length, 6); assert.deepEqual(told(copied, [fresh, within]), [WHOLE, WHOLE, WHOLE, 0], `new, frame ${turn}`); }
  await copied.answer(id => id === within.uuid); assert.equal((await copied.frame()).solids.length, 6); assert.deepEqual([told(copied, [fresh]), copied.last.boxed], [[PIECE, PIECE, PIECE, 1], [within]], 'found to be buried, it has its box');
  scene.push(linked(other, [0, -40, 0])); for (let turn = 0; turn < 3; turn++) { assert.equal((await copied.frame()).solids.length, 6); assert.deepEqual([told(copied, [left]), copied.last.boxed], [[WHOLE, WHOLE, WHOLE, 1], [within]], `copied, frame ${turn}`); }
  await copied.answer(); await copied.frame(); assert.deepEqual(told(copied, [left]), [PIECE, PIECE, PIECE, 0]); copied.dispose();
});

// With nothing drawn but pictures of a moment ago, what the hand is on is meshed as it moves, as it is where nothing is drawn at all.
// (Wrong version seen to fail here: those pictures counted among what a drag is shown by, so that no mesh was asked for until the
// hand let go.)
test('a held form does not keep the mesh waiting of something else in the hand, which the card does not draw', async () => {
  for (const [way, make] of Object.entries({ 'its textures being made': page => { const mesh = converted([0, 40, 0]); page.grids.set(mesh.uuid, undefined); return mesh; }, 'isolated out': () => { const mesh = ball([0, 40, 0]); mesh.userData.isolatedOut = true; return mesh; }, 'hidden': () => { const mesh = ball([0, 40, 0]); mesh.userData.hidden = true; return mesh; } })) {
    const pot = group(), objects = [pot, ...row(PREVIEW_VOLUMES_MORE, pot)], page = openScene(objects), it = make(page); objects.push(it); for (let turn = 0; turn < 4; turn++) { await page.frame(); await page.answer(); } assert.equal(seen(await page.frame()), 'drawn 8', way);
    objects.push(converted([1, .3, 0], { parent: pot })); page.state.selected = [it]; page.state.moving = true;
    for (let pose = 1; pose <= 3; pose++) { it.position.x = pose * .1; assert.equal(seen(await page.frame()), 'held 8', way); } assert.equal(page.requests.length > 0, true, `${way}: asked for with the hand down`);
    await page.answer(); it.position.x = .4; assert.equal(seen(await page.frame()), 'meshes 9', way); page.dispose();
  }
});

// (Wrong versions seen to fail here: a form held though the mesher has its mesh, of the scene as it is; the old one of a scene that
// has changed since taken for it.)
test('a form whose mesh is already there goes over to it at once; one whose mesh is of an older scene waits', async () => {
  const pot = group(), grids = row(6, pot), objects = [pot, ...grids], page = openScene(objects), needed = new Set(grids);
  page.sdf.setDrawn(() => new Set(objects.filter(mesh => mesh.userData.kind.startsWith('sdf-') && !page.state.undrawn.has(mesh) && !needed.has(mesh))));
  const refuse = () => { for (const mesh of grids) page.grids.set(mesh.uuid, null); };
  await page.frame(); await page.answer(); assert.equal(seen(await page.frame()), 'drawn 6', 'meshed for a linked copy, say, and drawn by the card'); refuse(); assert.equal(seen(await page.frame()), 'meshes 6');
  // (Moved, it is drawn live, and the copy's mesh waits for the hand to let go.)
  for (const mesh of grids) page.grids.set(mesh.uuid, grid()); assert.equal(seen(await page.frame()), 'drawn 6'); await page.answer();
  page.state.selected = [pot]; await page.frame(); page.state.moving = true; await page.frame(); grids[0].position.y += .2; assert.equal(seen(await page.frame()), 'drawn 6'); assert.equal(page.requests.length, 0); refuse();
  // (Meshed all along for the copy, they are nothing new to the mesher, which begins as the hand goes on, or lets go.)
  assert.equal(seen(await page.frame()), 'held 6'); grids[0].position.y += .1; assert.equal(seen(await page.frame()), 'held 6'); await page.answer(); assert.equal(seen(await page.frame()), 'meshes 6'); page.dispose();
});

// (Wrong versions seen to fail here: the gradient drawn over the form as it was, where the spot has gone on; a program built for a
// form that is on its way to its mesh.)
test('a held form shows no gradient, so that the ring shows how far a pull reaches; and no program is built for it', async () => {
  const pot = group(), grids = row(6, pot), objects = [pot, ...grids], page = openScene(objects), before = softTint.tint;
  softTint.tint = { object: pot, holds: grids, stretches: new Float32Array([0, 0, 0, 0, 0, 0, 1]), reach: 1, curve: 0, look: 1 };
  try {
    page.state.soft = true; await page.frame(); assert.notEqual(softTint.shown, 'unavailable'); page.state.moving = true; objects.push(field(pot)); await page.frame(); assert.equal(softTint.shown, 'unavailable');
    const from = page.card.log.length; page.state.moving = false; page.pass(); assert.ok(!page.card.log.slice(from).some(({ name }) => name.startsWith('own')), 'its own program');
  } finally { softTint.tint = before; page.dispose(); }
});

// (Wrong versions seen to fail here: the meshes let go of at an Undo, as they were until 31 December, or as the next pull begins
// before they are made again; the surfaces that linked copies are made of let go of; what an Undo's first evaluation gives out
// for shapes it left to the card, nothing or their imports, put in the place of their meshes; a surface kept for an object that is
// gone, or that has none now; one project's meshes, or its held forms, left standing in another.)
test('a form that is a mesh already stays while another is pulled, and over an Undo; not into another project', async () => {
  const meshed = async () => {
    const pot = group(), other = group(), alone = ball([0, 40, 0], { parent: other }), objects = [pot, other, ...row(PREVIEW_VOLUMES_MORE + 2, pot), ball([1, .4, 0], { parent: pot }), alone], page = openScene(objects);
    await page.frame(); await page.frame(); await page.answer(); assert.equal(seen(await page.frame()), 'drawn 1, meshes 11'); return { page, objects, other, alone };
  };
  let { page, objects, other, alone } = await meshed();
  page.state.selected = [alone]; page.state.moving = true; await page.frame(); assert.equal(page.state.previewHolds, true); const pull = field(other, [0, 40, 0]); objects.push(pull);
  for (let pose = 0; pose < 5; pose++) { pull.position.x = pose * .1; assert.equal(seen(await page.frame()), 'drawn 1, meshes 11', `pose ${pose}`); assert.equal(page.requests.length, 0, 'and nothing is meshed for it'); }
  page.state.moving = false; assert.equal(seen(await page.frame()), 'drawn 1, meshes 11'); assert.equal(page.requests.length, 1); await page.answer(); assert.equal(seen(await page.frame()), 'drawn 1, meshes 11');
  // (Taken back in the middle, as Escape does, and a shape gone in the middle, whose piece goes with it.)
  page.state.moving = true; await page.frame(); objects.pop(); assert.equal(seen(await page.frame()), 'drawn 1, meshes 11'); objects.splice(3, 1); assert.equal(page.state.previewHolds, true); assert.equal(seen(await page.frame()), 'drawn 1, meshes 10'); assert.ok(page.sdf.displayGroups.every(({ members }) => members.every(mesh => objects.includes(mesh)))); page.dispose();
  // An Undo: of something else, so that the form is a mesh again; and of what had made it one.
  ({ page, objects } = await meshed()); page.restore();
  for (let turn = 0; turn < 3; turn++) assert.equal(seen(await page.frame()), 'drawn 1, meshes 11', `frame ${turn} after it`);
  assert.equal(page.requests.length, 1); await page.answer(id => id === objects[2].uuid); assert.equal(seen(await page.frame()), 'drawn 1, meshes 10', 'and what comes back with no surface, cut away whole, goes'); assert.equal(page.display.snapshotCount, 12);
  objects.splice(2, 2); page.restore(); assert.equal(seen(await page.frame()), 'drawn 1, drawn 9'); await page.frame(); assert.equal(page.requests.length, 0); assert.equal(surfaces(page), page.display.snapshotCount, 'what an Undo takes out of the scene leaves no surface behind'); page.dispose();
  // (Also of one that was hidden and shown again meanwhile, whose surface is then the one it was meshed with last.)
  ({ page, objects } = await meshed()); for (const hidden of [true, false]) { objects[2].userData.hidden = hidden; assert.equal(seen(await page.frame()), `drawn 1, meshes ${hidden ? 10 : 11}`); } page.restore(); for (let turn = 0; turn < 3; turn++) assert.equal(seen(await page.frame()), 'drawn 1, meshes 11'); page.dispose();
  // (And linked copies, one of a shape and one of the whole group, with others in it that the card draws.)
  for (const count of [2, PREVIEW_VOLUMES_MORE + 2]) {
    const pot = group(), forms = [...row(count, pot), ball([1, .4, 0], { parent: pot })], whole = [pot, ...forms, linked(forms[0], [0, -20, 0]), linked(pot, [0, -30, 0])], both = openScene(whole); for (let turn = 0; turn < 3; turn++) { await both.frame(); await both.answer(); }
    const pieces = async () => [...(await both.frame()).copies.values()]; assert.deepEqual(await pieces(), [1, count + 1]); both.restore(); for (let turn = 0; turn < 3; turn++) assert.deepEqual(await pieces(), [1, count + 1], `${count}, frame ${turn} after it`); await both.answer(); assert.deepEqual(await pieces(), [1, count + 1]); both.dispose();
  }
  // They are the new objects' surfaces: a click finds those, and the form is moved whole at once, before it is meshed again.
  ({ page, objects } = await meshed()); page.restore(); await page.frame(); const pot = objects.slice(2, -1), stand = () => pot.every(mesh => page.display.surface(mesh).matrixWorld.equals(mesh.matrixWorld));
  assert.ok(pot.every(mesh => page.display.model(page.display.surface(mesh)) === mesh)); for (const mesh of pot) mesh.position.y += 3; assert.equal(seen(await page.frame()), 'drawn 1, meshes 11'); assert.ok(stand()); page.dispose();
  // Also where another form is pulled before that, for which nothing is meshed: the Field that comes has the mesher let go of all.
  ({ page, objects, other, alone } = await meshed()); page.restore(); await page.frame(); [other, alone] = [objects[1], objects.at(-1)]; page.state.selected = [alone]; page.state.moving = true; await page.frame(); objects.push(field(other, [0, 40, 0]));
  for (let pose = 0; pose < 3; pose++) { objects.at(-1).position.x = pose * .1; assert.equal(seen(await page.frame()), 'drawn 1, meshes 11', `pose ${pose}`); } assert.deepEqual([page.requests.length, page.sdf.displayGroups.length], [0, 0]);
  page.state.moving = false; assert.equal(seen(await page.frame()), 'drawn 1, meshes 11'); await page.answer(); assert.equal(seen(await page.frame()), 'drawn 1, meshes 11'); page.dispose();
  // And in the middle of a drag.
  ({ page, objects, alone } = await meshed()); page.state.selected = [alone]; page.state.moving = true; await page.frame(); page.restore(); for (let turn = 0; turn < 3; turn++) assert.equal(seen(await page.frame()), 'drawn 1, meshes 11'); page.dispose();
  // But once the mesher has taken a scene in there are none but what it tells of, also where that is nothing: a lone cutter.
  const cutter = ball([0, 0, 0]), lone = openScene([cutter]); lone.state.pureSDF = false; lone.sdf.setDrawn(() => new Set()); await lone.frame(); await lone.answer(); assert.equal(seen(await lone.frame()), 'meshes 1');
  cutter.userData.sdf.operation = 'subtract'; await lone.frame(); assert.deepEqual([lone.sdf.displayGroups.length, lone.sdf.begun, lone.display.snapshotCount], [0, true, 0]); lone.dispose();
  // Another project's scene, whose shapes can bear the same ids (the same file opened again, changed since).
  ({ page } = await meshed()); page.restore(true); assert.equal(seen(await page.frame()), 'drawn 1'); page.dispose();
  // main.ts does the kit's steps, in the kit's order, each frame and at an Undo, and says when the project is another.
  assert.match(main, /const changed = sdf\.update\(meshingBusy\(\), previewHolds && meshingBusy\(\)\); meshModifiers\.update\(\);\s+display\.update\(sdf\.displayGroups, sdf\.begun\);/);
  assert.match(main, /function restoreScene\(state: SceneState, another = false\) \{\s+selection\.select\(null\);\s+sdf\.invalidate\(\); if \(another\) \{ display\.dispose\(\); heldGroups\.clear\(\); \}\n[^]*?      objects\.push\(mesh\);\s+scene\.add\(mesh\);\s+\}\s+if \(!another\) \{ meshModifiers\.renew\(\); display\.renew\(\); \}/);
  assert.match(main, /const another = state\.project !== project; if \(another\) enterProject\(state\.project\);\s+restoreScene\(state, another\);/); assert.match(main, /project = \+\+projects; restoreScene\(document\.scene, true\);/);
  assert.equal([...main.matchAll(/\brestoreScene\(/g)].length, 3, 'and nothing else puts a scene back');
});

// The larger programs are more than some cards take. What such a card refuses is found out before it is drawn with (drawn with, it
// would cost the page the display), and only what needs it goes over to meshes: the forms of its kind, bent or not, or those
// whose grids are read from the one texture. (Wrong versions seen to fail here: drawn with unasked; both kinds given up for one;
// what was given up left out of what the frame's groups are kept by, of the group's making or of the reason told in Stats; the card
// not asked how long a texture may be; what one frame sent asked about again in every later one; a frame that was not drawn whole
// taken for the last one, or what was seen before it forgotten, drawn or held; what it left out held as if it had been drawn.)
test('a card that refuses a larger program, or their texture, keeps the display: what needed that goes over to its mesh, and Stats says why', async () => {
  const forms = () => { const [plain, many, bent] = [group(), group(), group()]; return [plain, many, bent, ...row(2, plain), ...row(PREVIEW_VOLUMES_MORE, many, 20), ...row(4, bent, 40), field(bent, [40, 0, 0]), ball([0, 40, 0])]; };
  const settled = async page => { for (let turn = 0; turn < 6; turn++) { page.pass(500); await page.answer(); await page.frame(); } assert.deepEqual([page.asked, page.requests.length, page.last.held.length, page.fell], [0, 0, 0, []]); return [seen(page.last), [...page.state.meshedWhy].sort(), { ...page.preview.larger }]; };
  const all = { unbent: true, bent: true, atlas: true }, usual = 'more than 3 converted meshes or Cages combine in it', bends = `${usual}, and a Field or a lattice bends it`;
  // (Three are the most then, bent or not: the bend is a reason only where more would be drawn without it.)
  for (const between of [true, false]) {
    for (const [links, limits, ends] of [
      [() => true, {}, ['drawn 2, drawn 8, drawn 4, drawn 1', [], all]],
      [name => !/large/.test(name), {}, ['drawn 2, drawn 1, meshes 12', [usual, usual], { ...all, unbent: false, bent: false }]],
      // (Built in the frame, a form's own program draws it from the first, and the general one is not asked for.)
      [name => !/^general large/.test(name), {}, between ? ['drawn 2, drawn 4, drawn 1, meshes 8', [usual], { ...all, unbent: false }] : ['drawn 2, drawn 8, drawn 4, drawn 1', [], all]],
      [name => !/bent large/.test(name), {}, ['drawn 2, drawn 8, drawn 1, meshes 4', [bends], { ...all, bent: false }]],
      // (Its own programs alone: the general ones draw on.)
      [name => !/^own.* large/.test(name), {}, ['drawn 2, drawn 8, drawn 4, drawn 1', [], all]],
      [() => true, { MAX_3D_TEXTURE_SIZE: ATLAS_SIDE / 2 }, ['drawn 2, drawn 1, meshes 12', [usual, usual], { ...all, atlas: false }]],
    ]) {
      const page = openScene(forms(), { between, links, limits }), name = `${between ? 'built between frames' : 'built in the frame'}, ${links} ${JSON.stringify(limits)}`;
      assert.deepEqual(await settled(page), ends, name); assert.equal(page.atlases.length, ends[2].atlas ? (ends[2].unbent ? 1 : 0) + (ends[2].bent ? 1 : 0) : 0, `${name}: each larger form's texture is sent, once`); page.dispose();
    }
    // Found out only as a form needs it: it is gone for that one frame, and stands as it was from the next until its mesh is there.
    const objects = forms().filter(({ userData }) => userData.kind !== 'field'), at = objects.findIndex(mesh => mesh.position.x > 39 && mesh.userData.kind === 'sdf-volume'), [fourth] = objects.splice(at, 1);
    objects.splice(0, objects.length, ...objects.filter(mesh => mesh.position.x > 39 || mesh.userData.kind !== 'sdf-volume')); const late = openScene(objects, { between, links: name => !/^general large/.test(name) && !/^own.* large/.test(name) });
    assert.equal(seen(await late.frame()), 'drawn 3, drawn 1'); objects.push(fourth); assert.equal(seen(await late.frame()), 'drawn 1'); assert.ok(late.asked > 0);
    for (let frame = 0; frame < 3; frame++) assert.equal(seen(await late.frame()), 'held 3, drawn 1'); await late.answer(); assert.equal(seen(await late.frame()), 'drawn 1, meshes 4'); assert.deepEqual(late.fell, []); late.dispose();
    // Also where it is all there is, and that frame draws nothing. And another form, moved in that frame, that goes over to its
    // mesh in the next, stands as that frame drew it, not as the one before did.
    const refuses = { between, links: name => !/^general large/.test(name) && !/^own.* large/.test(name) }, potted = (count = 3, at = 0) => { const pot = group(); return [pot, ...row(count, pot, at)]; }, first = potted(), one = openScene(first, refuses);
    assert.equal(seen(await one.frame()), 'drawn 3'); one.objects.push(converted([.9, 0, 0], { parent: first[0] })); assert.equal(seen(await one.frame()), ''); assert.equal(seen(await one.frame()), 'held 3'); assert.equal(seen(await one.frame()), 'held 3'); one.dispose();
    const pots = [potted(), potted(3, 20)], two = openScene(pots.flat(), refuses); assert.equal(seen(await two.frame()), 'drawn 3, drawn 3'); pots[1][1].position.y = .3; two.objects.push(converted([.9, 0, 0], { parent: pots[0][0] })); assert.equal(seen(await two.frame()), 'drawn 3');
    const [there] = two.last.groups; two.objects.push(converted([20.9, 0, 0], { parent: pots[1][0] })); assert.equal(seen(await two.frame()), 'held 3, held 3'); assert.deepEqual(two.last.held.find(({ solids }) => solids.includes(pots[1][1])).inverses, there.inverses); two.dispose();
    // And one that is held already, comes back within what may be drawn, and is found there to need what the card refuses.
    const back = openScene(potted(), refuses); assert.equal(seen(await back.frame()), 'drawn 3'); back.objects.push(...row(PREVIEW_VOLUMES_MORE - 2, back.objects[0], .9)); assert.equal(seen(await back.frame()), 'held 3');
    back.objects.splice(5); assert.equal(seen(await back.frame()), ''); assert.equal(seen(await back.frame()), 'held 3'); back.dispose();
    // What was never drawn is not held: the card is not asked for it again.
    const fresh = openScene(potted(4), refuses); assert.equal(seen(await fresh.frame()), ''); assert.equal(fresh.last.given, 1); for (let turn = 0; turn < 2; turn++) { assert.equal(seen(await fresh.frame()), ''); assert.equal(fresh.last.given, 0); } await fresh.answer(); assert.equal(seen(await fresh.frame()), 'meshes 4'); fresh.dispose();
    // Many shapes and no grid among them: the frame's groups are then kept from one to the next (preview-memo.ts).
    const page = openScene(Array.from({ length: 20 }, (_, i) => ball([i * .5, 0, 0])), { between, links: name => !/large/.test(name) });
    assert.deepEqual((await settled(page)).slice(0, 2), ['meshes 20', ['20 shapes combine in it, and this graphics card draws up to 16 together']]); page.dispose();
  }
});

// (Wrong versions seen to fail here: nobody asked; the forms' own textures condemned with the one the card had no memory for; the
// form held as it was drawn from that one.)
test('a card with no memory for the texture of a larger form gives up that texture alone; what was sent with it is sent again', async () => {
  let full = false; const pots = [group(), group()], objects = [...pots, ...row(2, pots[0]), ...row(4, pots[1], 20)], OUT_OF_MEMORY = 0x0505;
  const page = openScene(objects, { error: () => { const said = full; full = false; return said ? OUT_OF_MEMORY : 0; } }), { sent, answers } = page.state.volumeTextures;
  sent.push(page.grids.get(objects[2].uuid)?.near ?? grid().near); full = true; assert.equal(seen(await page.frame()), 'drawn 2, drawn 4');
  assert.deepEqual([page.state.volumeTextures.answers, { ...page.preview.larger }], [['again'], { unbent: true, bent: true, atlas: false }]); assert.equal(answers, page.state.volumeTextures.answers); assert.equal(sent.length, 0);
  assert.equal(seen(await page.frame()), 'drawn 2', 'read from that texture it was no picture, and is not held'); await page.frame(); await page.answer(); assert.equal(seen(await page.frame()), 'drawn 2, meshes 4'); assert.equal(answers.length, 1); page.dispose();
  // (main.ts asks once a frame, after all of it is drawn.)
  assert.equal([...main.matchAll(/\baskTextures\(\);/g)].length, 1); assert.ok(main.indexOf('    askTextures();') > main.indexOf('      display.render(() => {'));
});

/** A seeded source of chance. */
function dice(seed) {
  let state = Math.imul(seed, 2654435761) >>> 0;
  const random = () => { state = state + 0x6D2B79F5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  return { random, pick: list => list[Math.floor(random() * list.length)] };
}
/** One walk: two forms and a ball far off, changed at random forty times, a frame or a few drawn after each change, and each
 * frame held against the one before. `spoiled`: the larger programs that do not link on its card. It says what went wrong. */
async function walk(seed, spoiled, count) {
  const { random, pick } = dice(seed), pots = [group(), group()], objects = [...pots, ...row(2 + Math.floor(random() * 5), pots[0]), ...row(1 + Math.floor(random() * 5), pots[1], 12), ball([0, 30, 0])];
  const page = openScene(objects, { between: random() < .5, links: name => !(spoiled && name.includes('large') && spoiled.test(name)) }), wrong = [], steps = [], { state } = page;
  const kinds = kind => objects.filter(({ userData }) => userData.kind.startsWith(kind)), solids = () => kinds('sdf-'), under = parent => solids().filter(({ userData }) => userData.parentId === parent.uuid), x = parent => under(parent)[0]?.position.x ?? 0;
  const mirrored = ({ kind, parentId }) => kind === 'symmetry' || objects.some(({ uuid, userData }) => uuid === parentId && mirrored(userData));
  // (The shapes whose textures are being made; what each shape was drawn as in the last frames in which the card drew it.)
  const coming = new Set(), live = new Map(), kept = []; let before = new Map(), { larger } = page.preview, found = false;
  const changes = {
    add() { const parent = pick(kinds('null')), at = [x(parent) + random() * 1.5, random() * .5, 0], mesh = random() < .7 ? converted(at, { parent }) : ball(at, { parent }); if (random() < .5) { page.grids.set(mesh.uuid, undefined); coming.add(mesh.uuid); } objects.push(mesh); },
    come() { for (const id of coming) page.grids.set(id, grid()); coming.clear(); },
    reshape() { const mesh = pick(kinds('sdf-volume').filter(({ uuid }) => !coming.has(uuid))); if (mesh) page.grids.set(mesh.uuid, grid()); },
    remake() { const mesh = pick(kinds('sdf-volume').filter(({ uuid }) => !coming.has(uuid))); if (mesh) { page.grids.set(mesh.uuid, undefined); coming.add(mesh.uuid); } },
    nudge() { const mesh = pick(solids()); state.selected = [mesh]; mesh.position.x += (random() - .5) * 2; },
    carry() { const parent = pick(kinds('null')), by = pick([-12, 12, -6, 6]); state.selected = [parent]; for (const mesh of objects) if (mesh.userData.parentId === parent.uuid) mesh.position.x += by; },
    pull() { const parent = pick(kinds('null')); state.selected = [parent]; objects.push(field(parent, [x(parent), 0, 0])); },
    unpull() { const last = kinds('field').at(-1); if (last) objects.splice(objects.indexOf(last), 1); },
    delete() { if (solids().length > 3) { objects.splice(objects.indexOf(pick(solids())), 1); state.selected = []; } },
    hide() { const mesh = pick(solids()); mesh.userData.hidden = !mesh.userData.hidden; },
    link() { if (kinds('instance').length < 2) objects.push(linked(pick([...solids(), ...kinds('null')]), [0, -20 - 9 * kinds('instance').length, 0])); },
    mirror() { const parent = pick(kinds('null')), over = objects.find(({ uuid }) => uuid === parent.userData.parentId); if (over) objects.splice(objects.indexOf(over), 1); else objects.push(mirror()); parent.userData.parentId = over ? null : objects.at(-1).uuid; },
    // (To a scene that is as this one, or that something has changed since, or that is some way back.)
    keep() { kept.push(page.keep()); if (kept.length > 3) kept.shift(); },
    undo() { const other = random() < .5 && pick(['add', 'delete', 'hide', 'nudge', 'carry', 'pull', 'unpull', 'link', 'mirror', 'reshape']); if (other) { steps.push(`(${other})`); changes[other](); } page.restore(); }, back() { if (kept.length) page.restore(false, pick(kept)); }, select() { state.selected = random() < .3 ? [] : [pick(objects)]; }, hand() { state.moving = !state.moving; }, answer: () => page.answer(), pass: () => page.pass(2000), nothing() {},
  };
  const same = (a, b) => a.program === b.program && ['inverses', 'sizes', 'head'].every(name => a[name].every((value, i) => value === b[name][i])) && a.volumes.every((volume, i) => volume === b.volumes[i]);
  for (let step = 0; step < 40 && !wrong.length; step++) {
    const change = pick([...Object.keys(changes), 'answer', 'answer', 'pull', 'carry', 'carry', 'nudge', 'nothing']), say = (what, mesh) => wrong.push(`walk ${seed}, step ${step}: ${what}${mesh ? `, ${mesh.uuid}` : ''} (${steps.slice(-6).join(' ')}; ${state.meshedWhy.join('; ')})`);
    steps.push(change); await changes[change]();
    for (let frame = pick([1, 1, 2, 3]); frame > 0; frame--) {
      const { groups, given, meshes, held } = await page.frame(), now = new Map(), gaveUp = page.preview.larger !== larger; ({ larger } = page.preview); count.frames++; count.held += held.length; count.gaveUp += gaveUp;
      for (const each of groups) for (const mesh of each.solids) {
        const [last, older] = live.get(mesh.uuid) ?? [];
        if (!each.held) live.set(mesh.uuid, [each, last]); else if (last && same(last, each)) continue; else if (found && older && same(older, each)) live.set(mesh.uuid, [older]); else say('not held as it was drawn last', mesh);
      }
      for (const mesh of solids()) {
        const by = groups.filter(group => group.solids.includes(mesh)), times = by.length + meshes.includes(mesh), was = before.get(mesh.uuid);
        if (times > 1) say('shown twice', mesh);
        if (times) { now.set(mesh.uuid, by[0] ?? 'mesh'); count.meshes += !by.length; }
        if (!was || !mesh.visible) continue;
        count.judged++; if (times) continue;
        // (What is accepted: a form held no longer once one of its shapes is gone, or is drawn in another form; a shape left
        // out until its textures have come, as ever; the one frame in which a card is found to refuse a larger program.)
        const there = ({ uuid }) => solids().some(other => other.uuid === uuid && other.visible), among = group => !group.held && group.solids.some(({ uuid }) => was.solids?.some(other => other.uuid === uuid));
        const why = was.shapes && !was.shapes.every(there) ? 'gone' : coming.has(mesh.uuid) ? 'coming' : was.solids && groups.some(among) ? 'parted' : gaveUp ? 'refused' : null;
        if (why) count[why]++; else say(`off the screen, ${was === 'mesh' ? 'a mesh' : 'drawn'} before`, mesh);
        if (why === 'refused') now.set(mesh.uuid, was);
      }
      // (A linked copy shows its shape, or all that its group holds: no less than before but for what has gone from it. A ball
      // counts twice under a Symmetry, whose other half the helper's answers for a converted mesh hold already. It shows what is
      // hidden there as well, once that is meshed: so many of its pieces may not be of the shapes on show, and are not counted.)
      for (const [id, pieces] of page.last.copies) {
        const source = objects.find(({ uuid }) => uuid === objects.find(copy => copy.uuid === id).userData.instanceSourceId), shapes = !source ? [] : source.userData.kind === 'null' ? under(source) : [source], was = before.get(id);
        const makes = ({ userData }) => userData.kind === 'sdf-sphere' && mirrored(userData) ? 2 : 1, of = new Map(shapes.filter(({ visible }) => visible).map(mesh => [mesh.uuid, makes(mesh)])), sum = counts => counts.reduce((all, each) => all + each, 0);
        const kept = was && sum([...was.of].map(([shape, each]) => Math.min(each, of.get(shape) ?? 0))), hidden = sum(shapes.filter(({ visible }) => !visible).map(makes));
        if (was && pieces < was.pieces - (sum([...was.of.values()]) - kept)) say(`a linked copy shows ${pieces} for ${was.pieces}`, { uuid: id }); now.set(id, { of, pieces: Math.min(Math.max(0, pieces - hidden), sum([...of.values()])) }); count.copies += pieces > hidden;
      }
      // (What is seen has its size, for F, a new Shell and the Box, and no blue box round it, as one that is buried has: that
      // goes a frame after it is seen again.)
      for (const sizes of page.sizes()) { const { mesh } = sizes; if (!now.has(mesh.uuid)) continue; count.sizes++; const none = ['framed', 'shelled', 'picked'].filter(which => sizes[which].isEmpty()); if (none.length) say(`seen, and of no size (${none})`, mesh); if (before.has(mesh.uuid) && page.last.boxed.includes(mesh)) say('seen, and a blue box round it', mesh); }
      if (given > groups.length && !gaveUp) say('the card is asked for what it is known to refuse');
      if (page.sdf.displayGroups.some(({ members }) => members.some(mesh => !objects.includes(mesh)))) say('a surface of a shape that is not in the scene');
      if (surfaces(page) !== page.display.snapshotCount) say('a surface that is nobody\'s'); for (const mesh of meshes) if (page.display.model(page.display.surface(mesh)) !== mesh) say('a click on it finds another', mesh);
      before = now; found = gaveUp;
    }
  }
  // Left alone it comes to rest, with all of it on the screen, and the display is still there.
  changes.come(); state.moving = false; for (let turn = 0; turn < 8; turn++) { await page.answer(); await page.frame(); }
  const { groups, meshes, held } = await page.frame(), shown = [...groups.flatMap(({ solids }) => solids), ...meshes], due = solids().filter(({ visible }) => visible);
  if (!wrong.length && (held.length || page.asked || page.requests.length || page.fell.length || shown.length !== due.length || due.some(mesh => !shown.includes(mesh)))) wrong.push(`walk ${seed}, at rest: ${JSON.stringify([held.length, page.asked, page.requests.length, page.fell, shown.length, due.length])}`);
  page.dispose(); return wrong;
}
// (HELD_WALKS sets how many of each: a thousand of each took two and a quarter minutes, on 31 December, and nothing was lost in
// 916,000 looks. HELD_COUNTS=1 tells what was looked at.)
test('whatever is done to a scene, nothing seen that is still there leaves the screen, and nothing is shown twice', async () => {
  const walks = Number(process.env.HELD_WALKS ?? 60), wrong = [], LOOKS = { copies: 0, judged: 0, sizes: 0, frames: 0, held: 0, meshes: 0, gaveUp: 0, gone: 0, coming: 0, parted: 0, refused: 0 }, sound = { ...LOOKS }, poor = { ...LOOKS };
  for (let seed = 1; seed <= walks && wrong.length < 5; seed++) wrong.push(...await walk(seed, null, sound), ...await walk(seed, [/large/, /bent large/, /^general large/, /large PICK_PASS/, /own.* large/][seed % 5], poor));
  assert.deepEqual(wrong, []); if (process.env.HELD_COUNTS) console.log(JSON.stringify([sound, poor]));
  // (And they looked: at so many, held and meshed among them, and hardly any excused.)
  for (const count of [sound, poor]) { assert.ok(count.judged > 300 * walks && count.held > walks && count.meshes > 10 * walks, JSON.stringify(count)); assert.ok(count.gone + count.coming + count.parted + count.refused < count.judged / 100, JSON.stringify(count)); }
  assert.ok(sound.gaveUp === 0 && poor.gaveUp > walks / 4, `${sound.gaveUp}, ${poor.gaveUp}`);
});
