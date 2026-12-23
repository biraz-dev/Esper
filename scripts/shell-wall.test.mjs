import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The wall a new Shell starts with (src/export-selection.ts defaultShellWall;
// main-arrange.ts: Shell, and main-tools.ts: a null set to Shell in the
// Inspector): what the one rule gives (src/hollower.ts defaultWall, tested in
// starting-wall.test.mjs) for the smallest side of the shapes that add to the
// form it holds. A shape in a null set to Subtract or Intersect below it is
// set to Add too, but it only bites.
const { defaultShellWall, shellForm } = await load('export-selection');
const { sdfSeed, isSDF, normalizeSDF, sdfAddingParts, SDF_OPERATIONS } = await load('sdf');
const { primitiveBounds } = await load('sdf-primitives');
const { normalizeShellSDF, sdfAddingSolids, isCuttingNull } = await load('sdf-scope');
const { isLocator } = await load('locator');
const { isModifier } = await load('modifier-objects');
const { withDescendants, parentOf, reparent } = await load('hierarchy');
const { isObjectHidden, formlessSaid } = await load('object-visibility');
const { bendsOf, keepingBends, changedBendsLine } = await load('sdf-deformation');
const { defaultWall } = await load('hollower');

function model(kind, x = 0, parameters = {}) {
  const object = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation: 'union', ...parameters } };
  object.position.x = x; object.updateMatrixWorld();
  return object;
}
function group(parameters) {
  const object = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
  object.userData = { kind: 'null', ...(parameters ? { sdf: parameters } : {}) };
  return object;
}
const bounds = mesh => { mesh.updateWorldMatrix(true, false); return primitiveBounds(mesh.userData.kind, mesh.userData.sdf).applyMatrix4(mesh.matrixWorld); };

test('a new Shell\'s wall is sized by the shapes that add to the form, not by a cutting group\'s bite', () => {
  const shell = group({ operation: 'shell' }), vase = model('sphere'); vase.userData.parentId = shell.uuid;
  const alone = defaultShellWall(shell, [shell, vase], bounds);
  assert.equal(alone, .1);
  // Beside the vase in the Shell, a null set to Subtract holding a ball five times as wide (set to Add, as a
  // cutting group's shapes are), which takes a bite out of the vase's side: it made the wall five times as thick.
  const bite = group({ blend: 0, operation: 'subtract' }); bite.userData.parentId = shell.uuid;
  const ball = model('sphere', 5.5); ball.scale.setScalar(5); ball.updateMatrixWorld(); ball.userData.parentId = bite.uuid;
  const objects = [shell, vase, bite, ball];
  assert.equal(defaultShellWall(shell, objects, bounds), alone, 'a Subtract group\'s ball takes no part in the wall');
  bite.userData.sdf.operation = 'intersect';
  assert.equal(defaultShellWall(shell, objects, bounds), alone, 'nor an Intersect group\'s');
  // A cutting group deeper down, inside an ordinary group in the Shell: the same.
  const folder = group(); folder.userData.parentId = shell.uuid; bite.userData.parentId = folder.uuid;
  objects.push(folder);
  assert.equal(defaultShellWall(shell, objects, bounds), alone);
  // The vase hidden, the bite shown: the wall is still the vase's (all that adds, as when none of it is shown).
  vase.userData.hidden = true;
  assert.equal(defaultShellWall(shell, objects, bounds), alone);
  delete vase.userData.hidden;
  // An ordinary group again, the ball adds to the form: it sizes the wall with the vase, as before.
  bite.userData.sdf = { blend: 0, operation: 'union' };
  const both = defaultShellWall(shell, objects, bounds);
  assert.equal(both, .5);
  // Nothing in the Shell adds (its only shape is in a cutting group): sized by all it holds, as before.
  bite.userData.sdf = { blend: 0, operation: 'subtract' };
  const lone = [shell, folder, bite, ball];
  assert.equal(defaultShellWall(shell, lone, bounds), .5);
  // And with nothing at all, 2.5 mm (0.1 before Esper was millimetres: a twentieth of a new ball, as then).
  assert.equal(defaultShellWall(shell, [shell], bounds), 2.5);
  [shell, vase, bite, ball, folder].forEach(object => { object.geometry.dispose(); object.material.dispose(); });
});

// Only a cutting group below the new Shell bites. One the Shell sits in (a null set to Shell inside a null set to
// Subtract or Intersect), or the Shell itself (a cutting group set straight to Shell: the Inspector works the wall
// out while it is still set to Subtract), took every shape it holds for a bite, so the wall fell back to all of them,
// the bite below included: five times as thick.
/** The vase (a wall of 0.1 alone) in `holder`, and beside it a ball five times as wide in a null set to Subtract. */
function bitten(holder) {
  const vase = model('sphere'); vase.userData.parentId = holder.uuid;
  const bite = group({ blend: 0, operation: 'subtract' }); bite.userData.parentId = holder.uuid;
  const ball = model('sphere', 5.5); ball.scale.setScalar(5); ball.updateMatrixWorld(); ball.userData.parentId = bite.uuid;
  return [vase, bite, ball];
}
const dispose = objects => objects.forEach(object => { object.geometry.dispose(); object.material.dispose(); });
test('a Shell inside a cutting group, or a cutting group set straight to Shell, is sized by the shapes that add inside it, not by a bite below it', () => {
  // A null set to Shell inside a null set to Subtract, or Intersect, or inside an ordinary group inside one.
  const outer = group({ blend: 0, operation: 'subtract' }), shell = group({ operation: 'shell' }); shell.userData.parentId = outer.uuid;
  const objects = [outer, shell, ...bitten(shell)];
  assert.equal(defaultShellWall(shell, objects, bounds), .1, 'inside a Subtract group, the bite below it takes no part in the wall');
  outer.userData.sdf.operation = 'intersect';
  assert.equal(defaultShellWall(shell, objects, bounds), .1, 'nor inside an Intersect group');
  const folder = group(); folder.userData.parentId = outer.uuid; shell.userData.parentId = folder.uuid; objects.push(folder);
  assert.equal(defaultShellWall(shell, objects, bounds), .1, 'nor inside an ordinary group inside one');
  dispose(objects);
  // A cutting group set straight to Shell: its wall is worked out while it is still set to Subtract (or Intersect).
  for (const operation of ['subtract', 'intersect']) {
    const cutter = group({ blend: 0, operation }), held = [cutter, ...bitten(cutter)];
    assert.equal(defaultShellWall(cutter, held, bounds), .1, operation);
    dispose(held);
  }
});

// The Inspector, run from main-tools.ts as it is: a null set to Shell in its Options (operation 3), its wall worked out from
// what it holds, by defaultShellWall, before the new settings are written.
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const toolsSource = readFileSync(new URL('../src/main-tools.ts', import.meta.url), 'utf8');
function inspector(objects) {
  const from = '  setObjectOptions(createOptions({', to = '  setPivotEditor(createPivotEditor(';
  const start = toolsSource.indexOf(from), end = toolsSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `main-tools.ts still holds "${from.trim()}", then "${to.trim()}"`);
  // (With main.ts's setter for the panel and the getters, as main.ts hands them to main-tools.ts.)
  const handed = `const setObjectOptions = value => { objectOptions = value; }, beginEdit = () => history?.begin(), getSelected = () => selected,
    getLatticeHandles = () => latticeHandles, getPickingInstance = () => pickingInstance, setPickingInstance = value => { pickingInstance = value; },
    getProjectSession = () => projectSession;\n`;
  const js = handed + ts.transpileModule(toolsSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let options = null;
  const scope = { objects, selected: [], objectOptions: null, createOptions: given => { options = given; return {}; },
    isSDF, isLocator, normalizeShellSDF, defaultShellWall, shellShapeBounds: bounds, SDF_OPERATIONS, THREE,
    colorLocator() {}, outliner: { sync() {} }, updateModifierDisplay() {}, modifiers: { update() {} }, syncPalette() {}, commitEdit() {}, cutSDF() {}, makePanelsReady: () => false };
  new Function(...Object.keys(scope), js)(...Object.values(scope));
  return options;
}
test('in the Inspector, a null set to Shell inside a cutting group, or a cutting group set straight to Shell, starts with the wall of the shapes that add inside it', () => {
  const outer = group({ blend: 0, operation: 'subtract' }), inner = group(); inner.userData.parentId = outer.uuid;
  const cutter = group({ blend: 0, operation: 'subtract' }), objects = [outer, inner, ...bitten(inner), cutter, ...bitten(cutter)];
  const options = inspector(objects);
  options.onChange(inner, { operation: 3 });
  assert.deepEqual(inner.userData.sdf, { blend: 0, operation: 'shell', wall: .1 }, 'the null inside the Subtract group');
  options.onChange(cutter, { operation: 3 });
  assert.deepEqual(cutter.userData.sdf, { blend: 0, operation: 'shell', wall: .1 }, 'the Subtract group itself');
  // A wall already given is kept, as before.
  options.onChange(cutter, { wall: .3 });
  assert.equal(cutter.userData.sdf.wall, .3);
  dispose(objects);
});

// The rule is for a new Shell only. A wall that is set is the Shell's own: the Inspector hands the rule's wall over
// only to stand in for one that is not there.
test('in the Inspector, a wall already set is never worked out again: Shell pressed again, or more put into the group, leaves it; set back to Add and to Shell once more, it is a new Shell', () => {
  const shell = group(), objects = [shell, ...bitten(shell)];
  const options = inspector(objects);
  options.onChange(shell, { operation: 3 });
  assert.equal(shell.userData.sdf.wall, .1, 'a new Shell: the vase\'s wall');
  options.onChange(shell, { wall: .37 });
  assert.equal(shell.userData.sdf.wall, .37, 'typed');
  options.onChange(shell, { operation: 3 });
  assert.equal(shell.userData.sdf.wall, .37, 'Shell pressed again');
  // A lid forty times as wide as the vase put into the group: the wall stays the one that was set.
  const lid = model('sphere', 9); lid.scale.setScalar(40); lid.updateMatrixWorld(); lid.userData.parentId = shell.uuid; objects.push(lid);
  assert.equal(defaultShellWall(shell, objects, bounds), 4, 'what a new Shell of all this would start with');
  options.onChange(shell, { operation: 3 });
  assert.deepEqual(shell.userData.sdf, { blend: 0, operation: 'shell', wall: .37 }, 'with more in the group');
  options.onChange(shell, { wall: .37 });
  assert.equal(shell.userData.sdf.wall, .37, 'the same wall typed again');
  // Set back to Add it is a group like any other, with no wall to keep; set to Shell once more it is a new Shell, sized by what it holds now.
  options.onChange(shell, { operation: 0 });
  assert.deepEqual(shell.userData.sdf, { blend: 0, operation: 'union' });
  options.onChange(shell, { operation: 3 });
  assert.deepEqual(shell.userData.sdf, { blend: 0, operation: 'shell', wall: 4 });
  dispose(objects);
});

// Wherever no cutting group is below the new Shell (and for any Shell the Shell command makes: its group is never
// inside a cutting group, which would leave it nothing that adds), the wall is exactly the one it was before, worked
// out here as it was then: by every shape that adds to the form it holds, or with none adding, all of them.
function wallBefore(group, objects, bounds) {
  const held = withDescendants([group], objects).filter(mesh => mesh !== group && isSDF(mesh) && normalizeSDF(mesh.userData.sdf).operation === 'union');
  const adding = sdfAddingParts(held, objects), shapes = adding.length ? adding : held;
  const boxOf = meshes => meshes.reduce((box, mesh) => box.union(bounds(mesh)), new THREE.Box3());
  const shown = boxOf(shapes.filter(mesh => !isObjectHidden(mesh, objects))), box = shown.isEmpty() ? boxOf(shapes) : shown;
  // (With nothing to size it by, 0.1 then; 2.5 mm since Esper is millimetres: a twentieth of a new ball either way.)
  return box.isEmpty() ? 2.5 : defaultWall(box.getSize(new THREE.Vector3()).toArray()) || 2.5;
}
test('with no cutting group below the new Shell, and for every Shell the Shell command makes, the wall is exactly as before', () => {
  // What the new Shell holds: the vase, the ball five times as wide, each shown or hidden, the ball in the Shell, in an
  // ordinary group, or biting (in a null set to Subtract).
  const contents = {
    'the vase': ['vase'], 'the vase and the ball': ['vase', 'ball'], 'the vase and the ball hidden': ['vase', 'ball hidden'],
    'the vase hidden and the ball': ['vase hidden', 'ball'], 'the vase and the ball in a group': ['vase', 'group', 'ball in it'],
    'the vase and the ball biting': ['vase', 'bite', 'ball in it'], 'the vase hidden and the ball biting': ['vase hidden', 'bite', 'ball in it'],
    'only the ball biting': ['bite', 'ball in it'], 'nothing': [],
  };
  let compared = 0, changed = 0;
  // Where the new Shell stands (at the top, in an ordinary group, in a cutting group), and what it is (a new group, as
  // the Shell command makes it; a null set to Shell; a cutting group being set to Shell).
  for (const where of [null, {}, { blend: 0, operation: 'subtract' }, { blend: 0, operation: 'intersect' }])
    for (const self of [undefined, { operation: 'shell' }, { blend: 0, operation: 'subtract' }, { blend: .2, operation: 'intersect' }])
      for (const [holds, parts] of Object.entries(contents)) {
        const above = where && group(where.operation ? { ...where } : undefined), shell = group(self && { ...self });
        if (above) shell.userData.parentId = above.uuid;
        const inner = group(parts.includes('bite') ? { blend: 0, operation: 'subtract' } : undefined); inner.userData.parentId = shell.uuid;
        const vase = model('sphere'); vase.userData.parentId = shell.uuid; vase.userData.hidden = parts.includes('vase hidden');
        const ball = model('sphere', 5.5); ball.scale.setScalar(5); ball.updateMatrixWorld(); ball.userData.hidden = parts.includes('ball hidden');
        ball.userData.parentId = parts.includes('ball in it') ? inner.uuid : shell.uuid;
        const has = word => parts.some(part => part.startsWith(word));
        const objects = [above, shell, has('vase') && vase, (has('group') || has('bite')) && inner, has('ball') && ball].filter(Boolean);
        const label = JSON.stringify({ where, self, holds }), now = defaultShellWall(shell, objects, bounds), then = wallBefore(shell, objects, bounds);
        // (A cutting group below a Shell that is one, or that sits in one, beside the vase: the vase's wall, as at the top.)
        if (has('bite') && has('vase') && (where?.operation || self?.operation === 'subtract' || self?.operation === 'intersect')) {
          changed++; assert.equal(then, .5, `${label}: it was the bite's`); assert.equal(now, .1, `${label}: the vase's`);
        } else { compared++; assert.equal(now, then, label); }
        dispose([above, shell, vase, inner, ball].filter(Boolean));
      }
  assert.deepEqual([compared, changed], [120, 24]);
});

// The Shell command, run from main-arrange.ts as it is (shellSelection, with main.ts's groupUnder): its new group never sits in a
// cutting group (a selection inside one holds nothing that adds to the form, and is refused), so its wall is the one
// it always was.
function shellCommand(objects, selected) {
  const passage = (from, to, file = 'main.ts') => {
    const source = file === 'main.ts' ? mainSource : readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    const start = source.indexOf(from), end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `${file} still holds "${from.trim()}", then "${to.trim()}"`);
    return ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  };
  const js = passage('  function groupUnder(', '  // Make Panels and Make blocks (main-make.ts).')
    + passage('  function shellSelection():', '  function shellCommand() {', 'main-arrange.ts');
  const scope = { THREE, objects, getSelected: () => selected, isInteracting: () => false, beginEdit() {}, shellForm, isModifier, isLocator, isSDF, normalizeSDF, withDescendants, parentOf, reparent,
    sdfAddingSolids, isObjectHidden, formlessSaid, normalizeShellSDF, defaultShellWall, shellShapeBounds: bounds, bendsOf, keepingBends, changedBendsLine, keysFor: () => [], geometries: { null: new THREE.BufferGeometry() },
    shadingMaterial: () => new THREE.MeshMatcapMaterial(), activeShading: 'white', spawnScale: 1, NULL_SIZE: 25,
    worldBounds: mesh => isSDF(mesh) ? bounds(mesh) : new THREE.Box3().setFromCenterAndSize(mesh.position, new THREE.Vector3()),
    registerObject: (mesh, frame, name) => { mesh.name = name; objects.push(mesh); },
    modifiers: { update() {} }, selection: { select() {} }, updateObjectCount() {}, commitEdit() {} };
  return new Function(...Object.keys(scope), `${js}; return shellSelection();`)(...Object.values(scope));
}
test('the Shell command\'s wall is exactly as before: its group is never inside a cutting group', () => {
  // The vase (a wall of 0.1 alone), a lid three times as wide beside it, a ball five times as wide in a null set to
  // Subtract, an ordinary group and a group set to Subtract.
  const scene = () => {
    const vase = model('sphere'), lid = model('sphere', 3), ball = model('sphere', 5.5), bite = group({ blend: 0, operation: 'subtract' });
    lid.scale.setScalar(3); lid.updateMatrixWorld(); ball.scale.setScalar(5); ball.updateMatrixWorld(); ball.userData.parentId = bite.uuid;
    return { vase, lid, bite, ball, folder: group(), outer: group({ blend: 0, operation: 'subtract' }) };
  };
  const cases = {
    // At the top of the Scene list: the vase with the bite beside it, or with the lid; the vase and the bite in a group.
    'nothing selected, the vase and a bite': s => [[s.vase, s.bite, s.ball], []],
    'the vase and a bite selected': s => [[s.vase, s.bite, s.ball], [s.vase, s.bite]],
    'the vase and the lid': s => [[s.vase, s.lid], []],
    'a group holding the vase and a bite': s => { s.vase.userData.parentId = s.bite.userData.parentId = s.folder.uuid; return [[s.folder, s.vase, s.bite, s.ball], [s.folder]]; },
    // In a Subtract group: the vase and a bite (refused), and the vase with the lid and a bite at the top (the new
    // group goes to the top, the vase taken out of the Subtract group into it).
    'the vase and a bite in a Subtract group': s => { s.vase.userData.parentId = s.bite.userData.parentId = s.outer.uuid; return [[s.outer, s.vase, s.bite, s.ball], [s.vase, s.bite]]; },
    'the vase in a Subtract group, with the lid and a bite': s => { s.vase.userData.parentId = s.outer.uuid; return [[s.outer, s.vase, s.lid, s.bite, s.ball], [s.vase, s.lid, s.bite]]; },
  };
  const walls = {};
  for (const [name, arrange] of Object.entries(cases)) {
    const [objects, selected] = arrange(scene()), done = shellCommand(objects, selected);
    if (done.group) {
      const cutting = []; for (let up = parentOf(done.group, objects); up; up = parentOf(up, objects)) if (isCuttingNull(up)) cutting.push(up);
      assert.deepEqual(cutting, [], `${name}: the new group is in no cutting group`);
      assert.equal(done.group.userData.sdf.wall, wallBefore(done.group, objects, bounds), name);
    }
    walls[name] = done.group?.userData.sdf.wall ?? done.refused;
    dispose(objects);
  }
  assert.deepEqual(walls, { 'nothing selected, the vase and a bite': .1, 'the vase and a bite selected': .1, 'the vase and the lid': .3,
    'a group holding the vase and a bite': .1, 'the vase and a bite in a Subtract group': 'No SDF shapes to hollow: an SDF shell hollows SDF shapes (To SDF makes one of a mesh).',
    'the vase in a Subtract group, with the lid and a bite': .3 });
});
