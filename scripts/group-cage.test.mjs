import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { scenePage, shape, holder, field, symmetry, formAt, spread, differing, holderOf, sceneList, bendTargets, deformers } from './group-kit.mjs';

// A Cage under the rule that keeps bends (group-bends.test.mjs, group-ungroup.test.mjs, group-wrap.test.mjs). A Field
// bends a Cage as it bends any shape (docs/cage-in-esper.md, question 2), so a Cage beside a Field is grouped, ungrouped and
// wrapped as a ball is: G takes the Field in with it, and a Cage the Field bends too; Ungroup and Delete aim the Field at
// what the group held, a Cage among it; a Cage set to Subtract is a cutter, and is never brought in. The rule reads what
// holds what and what bends what, never a form: a Cage whose form is still being made is grouped at once, as one that
// has its form, and once its form has come it is bent as it was.
// Each Cage's grid is made by the cage helper's own work (cage-build.ts), and every form is compared at its samples bit
// for bit, as the other tests of the rule compare theirs.
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageAwaited } = await load('cage-volumes');
const { isObjectHidden } = await load('object-visibility');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const material = new THREE.MeshMatcapMaterial();

/** A Cage of the lab's rounded box (about 30 mm across), in millimetres as every Cage is. */
function cage(name, { position = [0, 0, 0], parent = null, sdf = {} } = {}) {
  const mesh = newCageMesh(cageForm('box'), material, 'white');
  mesh.userData.parentId = parent?.uuid ?? null; Object.assign(mesh.userData.sdf, sdf);
  mesh.position.set(...position); mesh.name = name; mesh.updateMatrixWorld(); return mesh;
}
/** A ball beside the Cage, and a Field about them both that lifts what it bends. */
const ballBeside = (name = 'Ball', options = {}) => shape(name, { position: [45, 0, 0], ...options, sdf: { radius: 14, blend: 3, ...options.sdf } });
const lifting = (name, targets, options = {}) => field(name, targets, { at: [22, 0, 0], radius: 45, translation: [0, 8, 0], ...options });
const points = spread(3000, [-40, -40, -40], [70, 40, 40]);
// Just above the Cage's top, and just above the ball's: inside the form only where the Field lifts them.
const above = new Float32Array([0, 17, 0, 45, 16, 0]);
const lifted = objects => [...formAt(objects, above)].map(value => value < 0).join(' ');
const found = (objects, name) => objects.find(object => object.name === name);

test('G: a Cage grouped alone keeps the bend of the Field beside it, and a ball grouped alone brings in the Cage its Field bends too', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  for (const chosen of ['Cage 1', 'Ball']) {
    const c = cage('Cage 1'), ball = ballBeside(), loose = shape('Loose', { position: [0, 70, 0], sdf: { radius: 10 } });
    const bend = lifting('Field 1', [c, ball]), objects = [c, ball, loose, bend];
    assert.deepEqual(await cagesSettled(objects), [], 'the Cage has its form');
    const before = formAt(objects, points);
    // (There is a bend to keep: the Field lifts the Cage and the ball.)
    assert.equal(`${lifted(objects)}; ${lifted([c, ball, loose])}`, 'true true; false false', 'the Field lifts the Cage and the ball');
    const page = scenePage(objects);
    page.select([found(objects, chosen)]); page.group();
    const made = objects.at(-1), other = chosen === 'Ball' ? 'Cage 1' : 'Ball';
    assert.deepEqual([c, ball, bend, loose, made].map(object => holderOf(object, objects)), ['Group', 'Group', 'Group', 'the scene', 'the scene'], chosen);
    assert.deepEqual(bendTargets(bend, objects).map(object => object.name), ['Cage 1', 'Ball'], chosen);
    assert.equal(differing(before, formAt(objects, points)), 0, `${chosen}: samples where the form is not what it was`);
    assert.equal(page.reports.at(-1), `Group · Group holds the selection · Also in it, so that nothing loses its bend: Field 1, ${other} · Alt+G ungroups it`);
    // One Undo: the scene as it was, the Cage with its record and its bend.
    page.undo();
    assert.equal(sceneList(objects), 'Cage 1\nBall\nLoose\nField 1', chosen);
    assert.deepEqual(await cagesSettled(objects), []);
    assert.equal(differing(before, formAt(objects, points)), 0, `${chosen}: one Undo, the form as it was`);
  }
});

test('G on a Cage whose form is still being made groups it at once, the Field with it, and its form comes bent as it was', async () => {
  // The cage helper answers only when the test lets it: until then the Cage has no form, and takes no part.
  clearCageGrids();
  const waiting = [];
  let answering = false;
  setCageGridMaker({ build: model => answering ? builder.build(model) : new Promise(resolve => waiting.push(() => resolve(builder.build(model)))) });
  const c = cage('Cage 1'), ball = ballBeside(), bend = lifting('Field 1', [c, ball]), objects = [c, ball, bend];
  assert.ok(isObjectHidden(c, objects) && cageAwaited(c) && waiting.length === 1, 'looked at, its form is asked for, and has not come');
  const page = scenePage(objects);
  page.select([c]); page.group();
  assert.ok(cageAwaited(c), 'G waited for nothing');
  assert.deepEqual([c, ball, bend, objects.at(-1)].map(object => holderOf(object, objects)), ['Group', 'Group', 'Group', 'the scene']);
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Field 1, Ball · Alt+G ungroups it');
  // Its form comes: grouped, it is the form the same scene makes never grouped (one Undo), lifted by the Field.
  answering = true;
  for (const answer of waiting.splice(0)) answer();
  assert.deepEqual(await cagesSettled(objects), []);
  const grouped = formAt(objects, points), liftedGrouped = lifted(objects);
  page.undo();
  assert.equal(sceneList(objects), 'Cage 1\nBall\nField 1');
  assert.deepEqual(await cagesSettled(objects), []);
  assert.equal(differing(grouped, formAt(objects, points)), 0, 'samples where the grouped form is not the form never grouped');
  assert.equal(`${liftedGrouped}; ${lifted(objects)}`, 'true true; true true', 'and the Field lifts the Cage and the ball, grouped or not');
  clearCageGrids(); setCageGridMaker(builder);
});

test('G on a ball whose Field also names a Cage set to Subtract: the Field and the Cage stay, and the footer names the ball', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  // (A Cage that cuts is a cutter as a ball set to Subtract is: in the new group it would cut only there.)
  const bite = cage('Cage 1', { sdf: { operation: 'subtract', blend: 0 } }), ball = ballBeside('Ball', { position: [30, 0, 0] });
  const other = shape('Other', { position: [-24, 0, 0], sdf: { radius: 14, blend: 3 } }), bend = lifting('Field 1', [ball, bite]), objects = [bite, ball, other, bend];
  assert.deepEqual(await cagesSettled(objects), []);
  // About the other ball, which the Cage bites: a sample inside the ball and inside the Cage is outside the form.
  const aboutOther = spread(1500, [-42, -18, -18], [-6, 18, 18]), bitten = new Float32Array([-12, 0, 0]);
  const before = formAt(objects, aboutOther, { leftOut: [ball] });
  assert.equal(`${formAt([other], bitten)[0] < 0} ${formAt(objects, bitten)[0] > 0}`, 'true true', 'the Cage bites the other ball');
  const page = scenePage(objects);
  page.select([ball]); page.group();
  assert.deepEqual([ball, bite, bend, other].map(object => holderOf(object, objects)), ['Group', 'the scene', 'the scene', 'the scene']);
  assert.equal(differing(formAt(objects, aboutOther, { leftOut: [ball] }), before), 0, 'samples about the other ball where the form is not what it was');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Ball is no longer bent by Field 1 · Ctrl+Z puts it back · Alt+G ungroups it');
});

test('Ungroup: a Field that bent a group with a Cage in it, from inside or by name from beside it, bends what the group held, and the form is the same', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  for (const from of ['inside', 'beside']) {
    const set = holder('Set'), c = cage('Cage 1', { parent: set }), ball = ballBeside('Ball', { parent: set });
    const bend = from === 'inside' ? lifting('Field 1', null, { parent: set }) : lifting('Field 1', [set]), objects = [set, c, ball, bend];
    assert.deepEqual(await cagesSettled(objects), []);
    const before = formAt(objects, points);
    assert.equal(`${lifted(objects)}; ${lifted([set, c, ball])}`, 'true true; false false', `${from}: the Field lifts the Cage and the ball`);
    const page = scenePage(objects);
    page.select([set]); page.ungroup();
    assert.equal(sceneList(objects), 'Cage 1\nBall\nField 1', from);
    assert.deepEqual(bendTargets(bend, objects).map(object => object.name), ['Cage 1', 'Ball'], from);
    assert.equal(differing(formAt(objects, points), before), 0, `${from}: samples where the form is not what it was`);
    page.undo();
    assert.deepEqual(bendTargets(found(objects, 'Field 1'), objects).map(object => object.name), ['Set'], `${from}: one Undo, it bends its group again`);
    assert.deepEqual(await cagesSettled(objects), []);
    assert.equal(differing(formAt(objects, points), before), 0, `${from}: one Undo, the form as it was`);
  }
});

test('Delete of a Symmetry keeps the Cage it holds, and a Field that bent the Symmetry bends the Cage, by name', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  const mirror = symmetry('Symmetry 1'), c = cage('Cage 1', { position: [40, 0, 0], parent: mirror }), bend = lifting('Field 1', null, { parent: mirror });
  const objects = [mirror, c, bend], page = scenePage(objects);
  page.select([mirror]); page.remove();
  assert.equal(sceneList(objects), 'Cage 1\nField 1');
  assert.deepEqual(deformers(c, objects).map(object => object.name), ['Field 1']);
});

test('Shell over a Cage, and Bake SDF hiding one: a Field beside it that bends it alone goes in with it; one that bends a ball too stays, and the footer says so', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  const scene = both => {
    const c = cage('Cage 1'), ball = ballBeside(), bend = lifting('Field 1', both ? [c, ball] : [c]);
    return { c, ball, bend, objects: [c, ball, bend] };
  };
  for (const [wrap, group] of [['shell', 'Shell'], ['stow', 'Cage 1 · originals']]) {
    const alone = scene(false), page = scenePage(alone.objects);
    assert.deepEqual(await cagesSettled(alone.objects), []);
    page.select([alone.c]);
    if (wrap === 'shell') page.shell(); else page.stow([alone.c], 'Cage 1');
    assert.deepEqual([alone.c, alone.bend, alone.ball].map(object => holderOf(object, alone.objects)), [group, group, 'the scene'], wrap);
    assert.deepEqual(deformers(alone.c, alone.objects).map(object => object.name), ['Field 1'], wrap);
    assert.equal(wrap === 'shell' ? /no longer bent/.test(page.reports.at(-1)) : page.stowSaid() !== '', false, `${wrap}: no bend lost, none said`);
    const shared = scene(true), second = scenePage(shared.objects);
    assert.deepEqual(await cagesSettled(shared.objects), []);
    second.select([shared.c]);
    if (wrap === 'shell') second.shell(); else second.stow([shared.c], 'Cage 1');
    assert.deepEqual([shared.c, shared.bend, shared.ball].map(object => holderOf(object, shared.objects)), [group, 'the scene', 'the scene'], wrap);
    assert.deepEqual(deformers(shared.ball, shared.objects).map(object => object.name), ['Field 1'], `${wrap}: the ball, not asked for, keeps its bend`);
    const said = wrap === 'shell' ? second.reports.at(-1) : second.stowSaid();
    assert.ok(wrap === 'shell' ? said.startsWith('Shell · Cage 1 is no longer bent by Field 1 · Ctrl+Z puts it back · ') : said === 'Cage 1 is no longer bent by Field 1 · Ctrl+Z puts it back', `${wrap}: ${said}`);
  }
});
