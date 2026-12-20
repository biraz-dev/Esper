import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// Add > Cage (docs/cage-in-esper.md, stage 1): the Create sheet offers the cage lab's four starting forms, in the
// order the lab lists them and by its names, and each is added as a new shape is (main-create.ts addCage, run here
// as it is, with main.ts's newCage), or, while Draw on surface is out, is the shape it draws.

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { CAGE_FORMS, cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { isCage, CAGE_MM_PER_UNIT } = await load('grid-shape');
const { cageBottom, cageBounds, setCageGridMaker, clearCageGrids, cagesSettled, cageTroubled, cageHelperTrouble } = await load('cage-volumes');
const { primitiveBounds, NEW_PRIMITIVE_SIZES, scaledPrimitiveSizes } = await load('sdf-primitives');
const { surfacePosition } = await load('surface-draw');
const { NEW_SDF, normalizeSDF } = await load('sdf');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const source = name => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
const between = (file, from, to) => {
  const text = source(file), start = text.indexOf(from), end = text.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} holds "${from.trim()}", then "${to.trim()}"`);
  return ts.transpileModule(text.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
};

test('the Create sheet offers the four starting forms as the lab lists them, after the solids, held while the page is busy', () => {
  const html = source('index.html.in');
  const tiles = [...html.matchAll(/<button type="button" data-add-cage="([a-z]+)"[^>]*>.*?<span>([^<]+)<\/span><\/button>/g)].map(([, name, label]) => `${name}: ${label}`);
  // (CAGE_FORMS is the lab's own list, in its order: scripts/cage-helper.test.mjs reads it from cage/template.html.)
  assert.deepEqual(tiles, CAGE_FORMS.map(form => `${form.name}: ${form.label}`));
  assert.deepEqual(tiles, ['curl: Curled tentacle', 'box: Rounded box', 'handle: Open handle', 'horns: Twin horns']);
  const solids = html.indexOf('<h3>Solids</h3>'), cage = html.indexOf('<h3>Cage</h3>'), objects = html.indexOf('<h3>Objects</h3>');
  assert.ok(solids >= 0 && solids < cage && cage < objects && html.indexOf('data-add-cage=') > cage && html.lastIndexOf('data-add-cage=') < objects);
  // As the other tiles, disabled until the page has started, and while it is busy (main.ts palette).
  assert.equal([...html.matchAll(/data-add-cage="[a-z]+"[^>]* disabled>/g)].length, 4);
  assert.ok(source('main.ts').includes("'[data-add], [data-add-sdf], [data-add-cage], "));
});

// main-create.ts's own Add > Cage and its tiles, with main.ts's newCage, run with stand-ins for what main.ts hands them.
const addCageJS = () => [between('main.ts', '  function newCage(', '  // A shape\'s world box for a new shell\'s wall'),
  between('main-create.ts', '  function addCage(', '  async function cutSDF() {'),
  between('main-create.ts', '  // (While Draw on surface is out, the Cage chosen is the one it draws.)', '  document.querySelector<HTMLButtonElement>(\'#add-lattice\')')].join('\n');
function page({ spawn = 1, drawing = false, busy = false } = {}) {
  const steps = [], registered = [], chosen = [], tiles = CAGE_FORMS.map(form => ({ dataset: { addCage: form.name }, disabled: true }));
  const workplane = { position: new THREE.Vector3(5, 6, 7), orientation: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2),
    cancel: () => steps.push('workplane put away') };
  const scope = { THREE, CAGE_FORMS, cageForm, newCageMesh, cageTroubled, modelMaterial: wire => { steps.push(`material, wire ${wire}`); return new THREE.MeshMatcapMaterial(); },
    activeShading: 'gold', isInteracting: () => busy, finishDrawing: () => steps.push('drawing finished'), workplane, beginEdit: () => steps.push('edit begun'),
    getSpawnScale: () => spawn, registerObject: (mesh, frame, name) => { mesh.name = name; registered.push(mesh); steps.push(`registered, framed ${frame}`); },
    modifiers: { update: () => steps.push('updated') }, commitEdit: () => steps.push('edit committed'), report: text => steps.push(text), outOfView: () => false,
    getSurfaceDraw: () => ({ active: drawing }), chooseDrawShape: shape => chosen.push(shape),
    document: { querySelectorAll: selector => selector === '[data-add-cage]' ? tiles : [] } };
  new Function(...Object.keys(scope), addCageJS())(...Object.values(scope));
  return { steps, registered, chosen, tiles };
}

test('a Cage tile adds that form where the workplane is, as a new shape is added, named after its form', () => {
  for (const [i, form] of CAGE_FORMS.entries()) {
    const { steps, registered, tiles } = page();
    assert.ok(tiles.every(tile => !tile.disabled), 'the tiles are on');
    tiles[i].onclick();
    assert.equal(registered.length, 1);
    const [mesh] = registered;
    assert.ok(isCage(mesh) && mesh.name === form.label && mesh.userData.shading === 'gold', `${form.name}: ${mesh.name}`);
    assert.equal(JSON.stringify(mesh.userData.cage), JSON.stringify(cageForm(form.name)), `${form.name}: the lab's own form`);
    assert.ok(mesh.position.equals(new THREE.Vector3(5, 6, 7)) && mesh.quaternion.angleTo(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2)) < 1e-9
      && mesh.scale.equals(new THREE.Vector3(1, 1, 1)), `${form.name}: at the workplane, Scale 1`);
    assert.deepEqual(steps.slice(0, 7), ['drawing finished', 'workplane put away', 'edit begun', 'material, wire false', 'registered, framed false', 'updated', 'edit committed']);
    assert.match(steps[7], new RegExp(`^Cage · ${form.label} · `));
  }
  // The size Scale gives new objects goes into its scale (it has no sizes of its own); a busy page adds nothing.
  const scaled = page({ spawn: 2.5 }); scaled.tiles[1].onclick();
  assert.ok(scaled.registered[0].scale.equals(new THREE.Vector3(2.5, 2.5, 2.5)));
  const busy = page({ busy: true }); busy.tiles[0].onclick();
  assert.deepEqual([busy.registered.length, busy.steps.length], [0, 0]);
  // While Draw on surface is out, a tile picks the Cage it draws, and adds nothing.
  const drawing = page({ drawing: true }); drawing.tiles[3].onclick();
  assert.deepEqual([drawing.chosen, drawing.registered.length], [['cage:horns'], 0]);
});

// Added again while the cage helper keeps failing (its engine not fetched, say: cage-requests.ts), a Cage of a form the
// helper could not make just now promised to show "in a moment", and stayed with no form for as long as the trouble
// lasted, a minute at most between tries. It says so now, in the words the page says it in when the helper fails
// (main.ts). A Cage not asked for yet keeps its words. (Wrong cure this catches: the words changed for every Cage added
// while any Cage has no form.)
test('a Cage added while the cage helper keeps failing says so plainly, and does not promise to show in a moment', async () => {
  clearCageGrids(); setCageGridMaker({ build: () => { throw cageHelperTrouble('The cage helper stopped.'); } });
  try {
    const first = page(); first.tiles[1].onclick();
    assert.match(first.steps.at(-1), /^Cage · Rounded box · It shows once its form is made, in a moment · /);
    await cagesSettled(first.registered);
    const again = page(); again.tiles[1].onclick();
    assert.equal(again.steps.at(-1), 'Cage · Rounded box · The cage helper could not make its form just now, so it takes no part until it tries again · '
      + 'Blend, Add/Subtract/Intersect and Junction blend in the Inspector');
    const other = page(); other.tiles[0].onclick();
    assert.match(other.steps.at(-1), /^Cage · Curled tentacle · It shows once its form is made, in a moment · /, 'another form, not asked for yet');
  } finally { clearCageGrids(); setCageGridMaker(undefined); }
});

test('drawn on a surface with its base on it, a Cage stands on its own lowest point: its points\' until its grid comes, then its surface\'s', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  for (const form of CAGE_FORMS) {
    const mesh = newCageMesh(cageForm(form.name), new THREE.MeshMatcapMaterial(), 'white'), points = Math.min(...mesh.userData.cage.verts.map(point => point[1]));
    assert.equal(cageBottom(mesh), points * CAGE_MM_PER_UNIT, `${form.name}, waiting`);
    await cagesSettled([mesh]);
    const lowest = cageBounds(mesh).min.y;
    assert.ok(!cageBounds(mesh).isEmpty() && cageBottom(mesh) === lowest, `${form.name}, come`);
    // (Its surface lies about its points' cells: the points' lowest is near it, and not above it.)
    const height = cageBounds(mesh).max.y - lowest;
    assert.ok(lowest >= points * CAGE_MM_PER_UNIT - 1e-6 && lowest - points * CAGE_MM_PER_UNIT < height / 2, `${form.name}: surface ${lowest}, points ${points * CAGE_MM_PER_UNIT}, height ${height}`);
  }
  clearCageGrids(); setCageGridMaker(undefined);
});

// Draw on surface's own placing (main-tools.ts), run with stand-ins for what main.ts hands it.
const drawJS = () => between('main-tools.ts', '  let drawShape: ', '  drawButton.disabled = false;');
function drawTool(rest) {
  const said = [], registered = [], material = new THREE.MeshMatcapMaterial();
  let controller;
  const tiles = { '[data-add-sdf]': [], '[data-add-cage]': CAGE_FORMS.map(form => ({ dataset: { addCage: form.name }, setAttribute(name, value) { this[name] = value; } })) };
  const scope = { THREE, CAGE_FORMS, cageBottom, primitiveBounds, NEW_PRIMITIVE_SIZES, scaledPrimitiveSizes, surfacePosition,
    document: { querySelector: () => ({}), querySelectorAll: selector => tiles[selector] ?? [] },
    createSurfaceRestChoice: () => ({ rest, setShown() {} }), report: text => said.push(text),
    setSurfaceDraw: value => { controller = value; }, createSurfaceDraw: options => options, getSurfaceDraw: () => ({ active: true }),
    renderer: { domElement: null }, view: { camera: null, setNavigationEnabled() {} }, selection: { surfaceAt() {}, select() {} },
    isInteracting: () => false, placementActive: () => false, tools: { setSuspended() {} }, gizmoSuspended: () => false,
    syncPalette() {}, syncPaletteSoon() {}, invalidate() {}, getSelected: () => [], display: { model: () => undefined },
    beginEdit() {}, commitEdit() {}, modifiers: { update() {} }, getSpawnScale: () => 1, objects: [], removeObjects() {},
    newSDF: shape => Object.assign(new THREE.Mesh(new THREE.BufferGeometry(), material),
      { userData: { kind: `sdf-${shape}`, shading: 'white', parentId: null, sdf: normalizeSDF({ ...NEW_SDF, ...NEW_PRIMITIVE_SIZES[shape] }) } }),
    newCage: form => newCageMesh(cageForm(form), material, 'white'),
    registerObject: (mesh, frame, name) => { mesh.name = name ?? `${mesh.userData.kind} ${registered.length + 1}`; registered.push(mesh); } };
  const { chooseDrawShape } = new Function(...Object.keys(scope), `${drawJS()}\nreturn { chooseDrawShape };`)(...Object.values(scope));
  return { chooseDrawShape, place: (...args) => controller.place(...args), said, registered, tiles };
}

test('drawn on a surface, a Cage picked in Create is put down and sized by the drag, keeps its scale, and with Base stands on its own lowest point', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  const unit = NEW_PRIMITIVE_SIZES.sphere.radius, near = (a, b) => Math.abs(a - b) < 1e-9;
  const frame = { position: new THREE.Vector3(3, -4, 9), orientation: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), .7) };
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(frame.orientation), lift = mesh => mesh.position.clone().sub(frame.position).dot(up);
  const scaled = (mesh, factor) => near(mesh.scale.x, factor) && mesh.scale.x === mesh.scale.y && mesh.scale.y === mesh.scale.z;
  const tool = drawTool('base');
  tool.chooseDrawShape('cage:handle');
  assert.match(tool.said.at(-1), /^Draw on surface · Cage: Open handle · Base on the surface · /);
  assert.deepEqual(tool.tiles['[data-add-cage]'].map(tile => tile['aria-pressed']), ['false', 'false', 'true', 'false']);
  const placing = tool.place(frame, unit * 2, null), [mesh] = tool.registered;
  assert.ok(isCage(mesh) && mesh.name === 'Open handle' && JSON.stringify(mesh.userData.cage) === JSON.stringify(cageForm('handle')), `${mesh.userData.kind}: ${mesh.name}`);
  // While its grid is coming, its points' lowest on the surface; once it has come, its surface's, from the drag's next step.
  const points = Math.min(...mesh.userData.cage.verts.map(point => point[1])) * CAGE_MM_PER_UNIT;
  assert.ok(scaled(mesh, 2) && mesh.quaternion.equals(frame.orientation) && near(lift(mesh), -points * 2), `waiting: scale ${mesh.scale.x}, lift ${lift(mesh)}, points ${points}`);
  await cagesSettled([mesh]);
  const lowest = cageBounds(mesh).min.y, sdf = JSON.stringify(mesh.userData.sdf);
  placing.resize(unit * 2.5);
  assert.ok(scaled(mesh, 2.5) && near(lift(mesh), -lowest * 2.5), `come: lift ${lift(mesh)}, lowest ${lowest}`);
  // (It has no sizes to take its scale at the end, as a ball's radius takes a ball's: it keeps it.)
  placing.commit(unit * 3);
  assert.ok(scaled(mesh, 3) && JSON.stringify(mesh.userData.sdf) === sdf && near(lift(mesh), -lowest * 3), `drawn: scale ${mesh.scale.x}, lift ${lift(mesh)}`);
  assert.match(tool.said.at(-1), /^Open handle · Drawn on the surface · /);
  // With Centre, its middle on the surface; and a ball drawn as before, its size gone into its radius.
  const centred = drawTool('centre');
  centred.chooseDrawShape('cage:curl'); centred.place(frame, unit * 2, null).commit(unit * 2);
  const [curl] = centred.registered;
  assert.ok(curl.position.equals(frame.position) && scaled(curl, 2) && curl.name === 'Curled tentacle', `${curl.name}: scale ${curl.scale.x}`);
  centred.chooseDrawShape('sphere'); centred.place(frame, unit * 2, null).commit(unit * 2);
  const ball = centred.registered[1];
  assert.ok(ball.userData.kind === 'sdf-sphere' && ball.scale.x === 1 && near(ball.userData.sdf.radius, unit * 2), `ball: scale ${ball.scale.x}, radius ${ball.userData.sdf.radius}`);
  assert.match(centred.said.at(-2), /^Draw on surface · SDF Sphere · Press on a surface/);
  clearCageGrids(); setCageGridMaker(undefined);
});

test('Search offers Add Cage for each of the four forms, as their tiles do, and calls nothing else a cage', async () => {
  // Seen failing: Search had no Add Cage, and the Lattice (a deformer) and Show/Hide Guides answered to "cage". Also
  // on wrong versions, each run: the Lattice or Guides still answering to "cage", entries Search does not find by
  // "cage", and an entry for the first form only.
  const { buttonCommands } = await load('commands');
  const commands = buttonCommands(), cages = commands.filter(command => command.selector?.startsWith('[data-add-cage='));
  assert.deepEqual(cages.map(command => `${command.label} ${command.selector}`),
    CAGE_FORMS.map(form => `Add Cage: ${form.label} [data-add-cage="${form.name}"]`));
  assert.ok(cages.every(command => /\bcage\b/.test(command.keywords)), 'found by "cage"');
  assert.deepEqual(commands.filter(command => !cages.includes(command) && /\bcage/i.test(`${command.label} ${command.keywords}`)).map(command => command.id), []);
  assert.deepEqual([...source('main-commands.ts').matchAll(/keywords: '([^']*\bcage[^']*)'/g)].map(([, words]) => words), []);
});

// Search lists first a command whose name holds the words typed, and otherwise keeps the catalog's order (command-match.ts:
// a command's other words all count the same), and Enter runs the first. The four Add Cage entries stood beside Add
// Lattice with broad words (shape, subdivision, control points, create), and so came first for ordinary short words
// that found other commands: "vis" and Enter added a Curled tentacle Cage (through "subdivision") instead of hiding the
// selection, and "shape", "points", "div" and "create" lost a command from their first five. Now a Cage comes before
// another command only for words of its own name (box, round, twin, tentacle…), and is still found by every word it
// had. Tried: every word of every command's name and words in the catalog (main-commands.ts's scene commands, then the
// buttons), and its first three letters. Seen failing on the Cages beside Add Lattice, and on the wrong cures: only
// "subdivision" dropped; the Cages first among the buttons; their broad words dropped instead (the other cure offered,
// which leaves "shape" and "subdivision" finding no Cage).
test('Search: a Cage comes before another command only for words of its own name, and every word it had still finds it', async () => {
  const { buttonCommands } = await load('commands');
  const { matchCommands } = await load('command-match');
  const scene = [...source('main-commands.ts').matchAll(/\{ id: '([^']+)', label: '([^']*)'(?:, keywords: '([^']*)')?/g)]
    .map(([, id, label, keywords = '']) => ({ id, label, keywords }));
  const catalog = [...scene, ...buttonCommands()], isCageEntry = command => command.id.startsWith('add-cage-');
  const plain = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  const words = new Set(catalog.flatMap(command => plain(`${command.label} ${command.keywords ?? ''}`).split(' ').filter(Boolean))
    .flatMap(word => [word, word.slice(0, 3)]));
  assert.ok(scene.length >= 20 && words.size >= 500, `${scene.length} scene commands, ${words.size} words`);
  const ahead = [];
  for (const word of words) {
    const found = matchCommands(catalog, word), lastOther = found.findLastIndex(command => !isCageEntry(command));
    for (const command of found.slice(0, Math.max(0, lastOther))) {
      if (isCageEntry(command) && !plain(command.label).includes(word)) ahead.push(`"${word}": ${command.label}`);
    }
  }
  assert.equal(ahead.length, 0, `a Cage ahead of another command through its other words: ${ahead.slice(0, 8).join('; ')}`);
  const lost = ['cage', 'create', 'shape', 'sculpt', 'subdivision', 'control points', 'lab']
    .filter(words => matchCommands(catalog, words).filter(isCageEntry).length !== CAGE_FORMS.length);
  assert.equal(lost.join(', '), '', 'words that no longer find every Cage');
});
