import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// A Cage saved and opened (docs/cage-in-esper.md, "How it is saved"): in an
// Esper project, its record kept as the cage lab wrote it; and the lab's own
// files (cage/project-file.js), which end in .esper as Esper's projects do and
// are told apart by their format field: Open makes a new scene holding the
// cage, Import adds it to the scene. Both are checked whole in Rust
// (rust/src/project.rs, project/cage.rs) before anything is made.
const { encodeProject, decodeProject, decodeEsperFile } = await load('project');
const { captureSceneObjects, restoreSceneObject } = await load('scene-state');
const { newCageMesh, CAGE_FILE_LIMIT } = await load('cage-record');
const { cageName, cageFileRefusal, importedCage, openedCage } = await load('cage-file');
const { createProjectSession } = await load('project-session');
const { meshFormat, meshFileRefusal, meshFileName } = await load('mesh-import');
const { outOfMemory, importOutOfMemory } = await load('worker-stop');
const { isCage } = await load('grid-shape');
const { NEW_SDF, sdfSeed } = await load('sdf');

const lab = new URL('../cage/', import.meta.url);
const labText = path => readFileSync(new URL(path, lab), 'utf8');
// Every cage file the lab keeps: its examples, the review's studies and its test fixtures (one there, "{}", is no
// cage file at all).
const LAB_FILES = ['examples', 'review', 'test-fixtures'].flatMap(folder => readdirSync(new URL(`${folder}/`, lab))
  .filter(name => name.endsWith('.esper')).sort().map(name => `${folder}/${name}`));
const CAGE_FILES = LAB_FILES.filter(path => path !== 'test-fixtures/invalid-project.esper');
const material = () => new THREE.MeshMatcapMaterial();
const defaults = { activeShading: 'white', defaultWireframe: false, spawnScale: 1 };
// Where two texts first differ, -1 where they do not: a failure says where, not both texts.
const differs = (a, b) => {
  if (a === b) return -1;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
};
/** The model a lab file holds, as the lab writes it (CageProject.write: JSON.stringify), and the name it gave it. */
const saved = path => {
  const file = JSON.parse(labText(path)), name = file.workspace?.name;
  return { model: JSON.stringify(file.model), name: typeof name === 'string' && name ? name : null };
};
const refusal = run => { try { run(); return null; } catch (error) { return error.message; } };

test('each of the cage lab\'s files is read whole: its model as the lab wrote it, and the name the lab gave it', () => {
  assert.equal(CAGE_FILES.length, 19);
  for (const path of CAGE_FILES) {
    const text = labText(path), read = decodeEsperFile(text), { model, name } = saved(path);
    assert.ok('cageFile' in read, path);
    assert.equal(differs(JSON.stringify(read.cageFile.cage), model), -1, path);
    assert.equal(read.cageFile.name, name, path);
    // As the browser gives a file, its bytes: the same.
    assert.equal(JSON.stringify(decodeEsperFile(new TextEncoder().encode(text))), JSON.stringify(read), path);
    // What takes only an Esper project refuses it, as any file that is no project.
    assert.equal(refusal(() => decodeProject(text)), 'Invalid Esper project: file format.', path);
  }
  // The lab's own file that is none: refused, as by the lab.
  assert.equal(refusal(() => decodeEsperFile(labText('test-fixtures/invalid-project.esper'))), 'Invalid Esper project: file format.');
});

test('the format field tells a cage file from a project; each says when its version is not one Esper reads', () => {
  const text = labText('examples/crossing.esper'), file = JSON.parse(text);
  const as = change => { const copy = structuredClone(file); change(copy); return refusal(() => decodeEsperFile(JSON.stringify(copy))); };
  assert.equal(as(copy => { copy.version = 2; }), 'This cage file version is not supported.');
  assert.equal(as(copy => { copy.format = 'esper.cages'; }), 'Invalid Esper project: file format.');
  assert.equal(as(copy => { delete copy.format; }), 'Invalid Esper project: file format.');
  // A lab model under a project's name is no project, and a project under the lab's name no cage.
  assert.match(as(copy => { copy.format = 'esper-project'; }), /^Invalid Esper project: /);
  const project = JSON.parse(encodeProject({ objects: [], selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null, defaults }));
  assert.equal(refusal(() => decodeEsperFile(JSON.stringify({ ...project, format: 'esper.cage' }))), 'Invalid cage file: record.');
  assert.equal(refusal(() => decodeEsperFile(JSON.stringify({ ...project, version: 2 }))), 'This Esper project version is not supported.');
  // Larger than the lab writes: refused, as the lab refuses it. (A field the lab does not read pads it out.)
  const padded = length => text.replace('{', `{"padding":"${' '.repeat(length - text.length - '"padding":"",'.length)}",`);
  assert.equal(padded(CAGE_FILE_LIMIT).length, CAGE_FILE_LIMIT);
  assert.equal(refusal(() => decodeEsperFile(padded(CAGE_FILE_LIMIT + 1))), 'This cage file exceeds the cage lab\'s 24 MB limit.');
  assert.ok('cageFile' in decodeEsperFile(padded(CAGE_FILE_LIMIT)), 'at the limit, read');
});

// The lab itself (cage.js, subdivision.js, project-file.js), run as its own tests run it (cage/test-project.mjs).
const { Cage, CageProject } = vm.runInNewContext(`${labText('cage.js')}${labText('subdivision.js')}${labText('project-file.js')};({ Cage, CageProject })`);
const workspace = { name: 'Inset study', preset: 'box', show: true, onSurface: true, material: 1, camera: { yaw: .4, pitch: -.23, span: 4, target: [.02, .05, -.5] } };
const labWrites = (model, face = null) => CageProject.write(model, workspace, 'face', face ? [face] : [], face);
/** The lab's cages, as its tests make them: its box and curl, a box inset (with its charts and frozen skin), extruded and
 * split, and a box whose tip crosses over, free-form, with creases, pins and a welded junction. */
function labFiles() {
  const files = { box: labWrites(Cage.box()), curl: labWrites(Cage.curl()) };
  const model = Cage.box();
  let face = Cage.inset(model, Cage.topology(model).surface.find(entry => entry.fi === 5));
  files.inset = labWrites(model, face);
  delete model.frozen;
  for (const i of face.ids) model.verts[i][2] += .76;
  model.creases[Cage.key(face.ids.slice(0, 2))] = .8;
  face = Cage.extrude(model, face);
  files.extruded = labWrites(model, face);
  Cage.split(model, { ids: face.ids.slice(0, 2) });
  files.split = labWrites(model);
  const crossed = Cage.box(), tip = Cage.topology(crossed).edges.find(edge => Cage.key(edge.ids) === '3/7');
  for (const id of tip.ids) crossed.verts[id][0] = -1.35;
  Object.assign(crossed, { freeform: true, creases: { '2/6': .75, '3/7': .75 }, pins: [0, 4], junctions: { welds: [[[0, 4]]] } });
  files.crossed = CageProject.write(crossed, { ...workspace, dragLimits: true, symmetry: { axis: 2, offset: 0 } }, 'edge', [tip], tip);
  return files;
}

test('what the lab reads, Esper reads as the lab wrote it; what the lab refuses, Esper refuses, but for the lab\'s view and its shape checks', () => {
  const files = labFiles();
  for (const [name, text] of Object.entries(files)) {
    assert.doesNotThrow(() => CageProject.read(text), name);
    const read = decodeEsperFile(text);
    assert.equal(differs(JSON.stringify(read.cageFile.cage), JSON.stringify(JSON.parse(text).model)), -1, name);
  }
  assert.ok(JSON.parse(files.inset).model.frozen && JSON.parse(files.inset).model.detail.panels.length, 'the inset holds its charts and frozen skin');
  // Each change, made to a file the lab wrote. `refused`: by both, or by one alone, for the reason given.
  const view = 'the lab alone: its view and selection, which Esper does not use';
  const shape = 'the lab alone: the shape of the cage, which the cage engine judges';
  const unknown = 'Esper alone: what it does not know';
  const cases = [
    ['a version of the future', 'inset', file => { file.version = 42; }, 'both'],
    ['a view turned to the screen', 'inset', file => { file.workspace.orientation = 'screen'; }, view],
    ['drag limits in words', 'inset', file => { file.workspace.dragLimits = 'off'; }, view],
    ['no view', 'inset', file => { delete file.workspace; }, view],
    ['a face selected twice', 'inset', file => { file.selected = [file.selected[0], file.selected[0]]; }, view],
    ['an active face beyond the selection', 'inset', file => { file.active = 1; }, view],
    ['free-form as a number', 'inset', file => { file.model.freeform = 1; }, 'both'],
    ['the frozen skin\'s free-form in words', 'inset', file => { file.model.frozen.freeform = 'true'; }, 'both'],
    ['a corner beyond the points', 'inset', file => { file.model.cells[0][2] = 99999; }, 'both'],
    ['a point in words', 'inset', file => { file.model.verts[0][0] = '2'; }, 'both'],
    ['no cells', 'inset', file => { file.model.cells = []; }, 'both'],
    ['an inset frame of lists', 'inset', file => { file.model.detail.panels[0].frame.center = [[], [], []]; }, 'both'],
    ['a frozen face lost', 'inset', file => { file.model.frozen.quads.pop(); }, 'both'],
    ['a contact of a cell with itself', 'inset', file => { file.model.frozen.contacts = [[0, 0]]; }, 'both'],
    ['a crease above 1', 'inset', file => { file.model.creases['0/1'] = 1.2; }, 'both'],
    ['a crease named backwards', 'box', file => { file.model.creases = { '1/0': .5 }; }, 'both'],
    ['a crease along no edge of points', 'box', file => { file.model.creases = { '0/8': .5 }; }, 'both'],
    ['a junction blend above the lab\'s', 'box', file => { file.model.blend = .66; }, 'both'],
    ['no junction blend', 'box', file => { delete file.model.blend; }, 'both'],
    ['no creases', 'box', file => { delete file.model.creases; }, 'both'],
    ['seven points', 'box', file => { file.model.verts.pop(); }, 'both'],
    ['a point of two numbers', 'box', file => { file.model.verts[0] = [0, 0]; }, 'both'],
    ['a point beyond a float', 'box', file => { file.model.verts[0][0] = 1e39; }, 'both'],
    ['a pin twice', 'box', file => { file.model.pins = [0, 0]; }, 'both'],
    ['charts that are a number', 'box', file => { file.model.detail = 5; }, 'both'],
    ['a field of the future', 'box', file => { file.model.colour = 'red'; }, unknown],
    ['free-form, set', 'box', file => { file.model.freeform = true; }, 'neither'],
    ['crossed, not free-form', 'crossed', file => { delete file.model.freeform; }, shape],
    ['crossed, free-form off', 'crossed', file => { file.model.freeform = false; }, shape],
    ['crossed, a corner twice', 'crossed', file => { file.model.cells[0][0] = 1; }, 'both'],
    ['crossed, a point far out', 'crossed', file => { file.model.verts[2][1] = 1e36; }, shape],
    ['crossed, a pin beyond the points', 'crossed', file => { file.model.pins = [8]; }, 'both'],
    ['crossed, a weld across a face', 'crossed', file => { file.model.junctions.welds = [[[0, 7]]]; }, 'both'],
    ['crossed, a junction width between cells it has not', 'crossed', file => { file.model.junctions.widths = [{ cells: [0, 1], uvw: [[0, 0, 0], [0, 0, 1]], width: .1 }]; }, 'both'],
  ];
  const outcome = { both: [true, true], neither: [false, false], [view]: [true, false], [shape]: [true, false], [unknown]: [false, true] };
  const unexpected = [];
  for (const [name, base, change, expected] of cases) {
    const file = JSON.parse(files[base]);
    change(file);
    const text = JSON.stringify(file), labRefuses = refusal(() => CageProject.read(text)) !== null, esper = refusal(() => decodeEsperFile(text));
    if (labRefuses !== outcome[expected][0] || (esper !== null) !== outcome[expected][1]) unexpected.push(`${name}: the lab ${labRefuses ? 'refuses' : 'reads'}, Esper ${esper ?? 'reads'}`);
    // Esper's refusal says it is the cage file, and what in it.
    else if (esper !== null && !/^(Invalid cage file: [a-z -]+\.|This cage file version is not supported\.)$/.test(esper)) unexpected.push(`${name}: ${esper}`);
  }
  assert.deepEqual(unexpected, []);
  // What Esper does not know, it names.
  const unknownField = JSON.parse(files.box); unknownField.model.colour = 'red';
  assert.equal(refusal(() => decodeEsperFile(JSON.stringify(unknownField))), 'Invalid cage file: fields.');
});

/** A scene of `meshes`, as the page keeps one. */
const sceneOf = meshes => {
  const objects = captureSceneObjects(meshes);
  return { objects, selected: [objects[0].id], points: null, curvePoints: null, polygonPoints: null, editingPivot: null, defaults };
};

test('a project holding Cages is written, read and written again the same, each record as the lab wrote it', () => {
  // Each of the lab's files read as Open and Import read it, its Cage made as they make it.
  const cages = CAGE_FILES.map(path => {
    const mesh = newCageMesh(decodeEsperFile(labText(path)).cageFile.cage, material(), 'white');
    mesh.name = path;
    return mesh;
  });
  // Placed, turned, in a group, hidden, cutting and hollow; beside a ball, as any shape is.
  const group = new THREE.Mesh(new THREE.BoxGeometry(), material()), ball = new THREE.Mesh(sdfSeed(), material());
  group.userData = { kind: 'null', shading: 'white' };
  ball.userData = { kind: 'sdf-sphere', shading: 'white', sdf: { ...NEW_SDF, radius: 15 } };
  cages[0].position.set(25, -50, 75); cages[0].quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), .5); cages[0].scale.set(2, 2, 2);
  cages[1].userData.parentId = group.uuid; cages[2].userData.hidden = true;
  cages[3].userData.sdf = { ...NEW_SDF, operation: 'subtract', blend: 0 };
  cages[4].userData.sdf = { ...NEW_SDF, wall: 3 };
  const meshes = [group, ball, ...cages];
  // (Saved as the page saves, its hidden shapes taking no part.)
  const first = encodeProject(sceneOf(meshes), { hiddenRule: 1 });
  const opened = decodeProject(first), restored = opened.scene.objects.map(row => restoreSceneObject(row, material()));
  const again = encodeProject({ ...opened.scene, objects: captureSceneObjects(restored) }, opened.extras);
  assert.equal(differs(again, first), -1);
  // Each record, as its file holds it; the Cages as they were placed.
  const rows = opened.scene.objects.filter(row => row.kind === 'sdf-cage');
  assert.equal(rows.length, CAGE_FILES.length);
  for (const [i, path] of CAGE_FILES.entries()) {
    assert.equal(differs(JSON.stringify(rows[i].cage), saved(path).model), -1, path);
    assert.ok(first.includes(`"cage":${saved(path).model}`), `${path}, in the project's text`);
  }
  assert.deepEqual([rows[1].parentId, rows[2].hidden, rows[3].sdf.operation, rows[4].sdf.wall], [group.uuid, true, 'subtract', 3]);
  assert.deepEqual(restored[2].position.toArray(), [25, -50, 75]);
  assert.equal(restored.filter(isCage).length, CAGE_FILES.length);
  assert.equal('cage' in opened.scene.objects[1], false, 'the ball has none');
});

test('a project\'s Cage is checked as the lab checks it, and every Cage has its record', () => {
  const project = JSON.parse(encodeProject(sceneOf([newCageMesh(JSON.parse(saved('examples/crossing.esper').model), material(), 'white')])));
  const as = change => { const copy = structuredClone(project); change(copy.scene.objects[0]); return refusal(() => decodeProject(JSON.stringify(copy))); };
  assert.equal(as(() => {}), null);
  assert.equal(as(row => { delete row.cage; }), 'Invalid Esper project: missing sdf-cage parameters.');
  assert.equal(as(row => { row.cage = null; }), 'Invalid Esper project: missing sdf-cage parameters.');
  assert.equal(as(row => { row.cage.creases['0/1'] = 2; }), 'Invalid Esper project: cage creases.');
  assert.equal(as(row => { row.cage.cells[0][0] = 600; }), 'Invalid Esper project: cage cells.');
  assert.equal(as(row => { row.cage.blend = -1; }), 'Invalid Esper project: cage junction blend.');
  // A record on another object is left behind, as a setting its kind does not have is.
  const ball = new THREE.Mesh(sdfSeed(), material());
  ball.userData = { kind: 'sdf-sphere', shading: 'white', sdf: { ...NEW_SDF, radius: 15 } };
  const withBall = JSON.parse(encodeProject(sceneOf([ball])));
  withBall.scene.objects[0].cage = JSON.parse(saved('examples/crossing.esper').model);
  assert.equal('cage' in decodeProject(JSON.stringify(withBall)).scene.objects[0], false);
  // So is it saved: encodeProject checks what it writes.
  const cage = newCageMesh(JSON.parse(saved('examples/crossing.esper').model), material(), 'white');
  cage.userData.cage.verts[0][1] = Infinity;
  assert.match(refusal(() => encodeProject(sceneOf([cage]))), /cage points/);
});

// Open project (project-session.ts), on a stand-in for its page, as project-session.test.mjs makes it.
async function opening(run) {
  const kept = { document: globalThis.document, window: globalThis.window, indexedDB: globalThis.indexedDB, clearTimeout: globalThis.clearTimeout, Option: globalThis.Option };
  const elements = new Map(['#save-project', '#open-project', '#project-file', '#restore-project-recovery', '#project-versions'].map(id => [id, {
    disabled: false, hidden: false, value: '', attributes: {}, setAttribute(name, value) { this.attributes[name] = value; },
    options: [], replaceChildren(...options) { this.options = options; },
    get selectedOptions() { return this.options.filter(option => option.value === this.value); },
  }]));
  globalThis.Option = class { constructor(text, value) { this.textContent = text; this.value = value; } };
  globalThis.document = { querySelector: id => elements.get(id), visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  globalThis.window = { setTimeout: () => 0 };
  globalThis.clearTimeout = () => {};
  globalThis.indexedDB = undefined;
  const restored = [], messages = [], opened = [];
  const session = createProjectSession({
    capture: () => ({ scene: { objects: [], selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null, defaults }, extras: {} }),
    restore: async document => { restored.push(document); },
    openCage: (file, fileName) => { opened.push(fileName); return openedCage(file, fileName, material(), { ...defaults, activeShading: 'gold' }); },
    isBusy: () => false, setBusy() {}, report: message => messages.push(message), invalidate() {}, refresh() {},
  });
  const input = elements.get('#project-file');
  const choose = async (name, text) => {
    const bytes = new TextEncoder().encode(text);
    input.files = [{ name, size: bytes.byteLength, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }];
    await input.onchange();
  };
  // (As project-session.test.mjs waits: the session's first look for a recovery has settled.)
  await new Promise(resolve => setImmediate(resolve));
  try { await run({ choose, restored, messages, opened }); }
  finally {
    session.dispose();
    for (const [key, value] of Object.entries(kept)) if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
  }
}

test('Open makes a new scene holding the lab\'s cage, named as the lab named it, at the origin and selected', async () => {
  await opening(async ({ choose, restored, messages, opened }) => {
    await choose('crossing.esper', labText('examples/crossing.esper'));
    assert.equal(messages.at(-1), 'Opened crossing.esper');
    assert.deepEqual(opened, ['crossing.esper']);
    const [{ scene, extras }] = restored, [row] = scene.objects;
    assert.deepEqual([scene.objects.length, row.kind, row.name, row.shading, scene.selected.join()], [1, 'sdf-cage', 'Crossing', 'gold', row.id]);
    assert.deepEqual([row.position.join(), row.rotation.join(), row.scale.join(), row.parentId, row.hidden], ['0,0,0', '0,0,0,1', '1,1,1', null, false]);
    assert.deepEqual(row.sdf, NEW_SDF);
    assert.equal(differs(JSON.stringify(row.cage), saved('examples/crossing.esper').model), -1);
    // The scene's look is kept, and nothing of the lab's view: no workplane, no Detail, no pictures.
    assert.deepEqual([scene.defaults.activeShading, JSON.stringify(extras)], ['gold', '{"hiddenRule":1}']);
    assert.equal(isCage(restoreSceneObject(row, material())), true);
    // One the lab gave no name takes its file's.
    await choose('three-open.esper', labText('test-fixtures/three-open.esper'));
    assert.deepEqual([messages.at(-1), restored[1].scene.objects[0].name], ['Opened three-open.esper', 'three-open']);
    // A damaged one is refused whole, and the scene is left as it was.
    const damaged = JSON.parse(labText('examples/crossing.esper'));
    damaged.model.cells[0][3] = damaged.model.cells[0][2];
    await choose('damaged.esper', JSON.stringify(damaged));
    assert.equal(messages.at(-1), 'Unable to open project: Invalid cage file: cells.');
    damaged.model.cells = JSON.parse(labText('examples/crossing.esper')).model.cells; damaged.version = 2;
    await choose('later.esper', JSON.stringify(damaged));
    assert.equal(messages.at(-1), 'Unable to open project: This cage file version is not supported.');
    assert.equal(restored.length, 2);
    // An Esper project opens as before, with no Cage made.
    await choose('scene.esper', encodeProject({ objects: [], selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null, defaults }));
    assert.deepEqual([messages.at(-1), restored.length, opened.length], ['Opened scene.esper', 3, 2]);
  });
});

test('a Cage\'s name: the lab\'s, else its file\'s without its ending, never empty', () => {
  const cage = JSON.parse(saved('examples/pinch.esper').model);
  assert.deepEqual([cageName({ name: 'Pinch', cage }, 'other.esper'), cageName({ name: null, cage }, 'Saddle.ESPER'), cageName({ name: null, cage }, '.esper'),
    cageName({ name: null, cage }, 'x'.repeat(600)).length], ['Pinch', 'Saddle', 'Cage', 512]);
});

// Import (main-files.ts's own, run on its own with stand-ins for what main.ts hands it).
const filesSource = readFileSync(new URL('../src/main-files.ts', import.meta.url), 'utf8');
const importJS = (() => {
  const from = '  fileInput.onchange = async () => {', to = '  document.querySelector<HTMLButtonElement>(\'#repair-mesh\')!.onclick';
  const start = filesSource.indexOf(from), end = filesSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start, 'main-files.ts holds Import');
  return ts.transpileModule(filesSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
})();
async function importing(name, data, { size = data.byteLength } = {}) {
  const registered = [], steps = [], status = { textContent: '' };
  const file = { name, size, slice(start, end) { steps.push('head'); return { arrayBuffer: async () => data.buffer.slice(data.byteOffset + start, data.byteOffset + Math.min(end, data.byteLength)) }; },
    arrayBuffer: async () => { steps.push('read'); return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength); } };
  const fileInput = { files: [file], value: name };
  const workplane = { position: new THREE.Vector3(5, 6, 7), orientation: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2), cancel() {} };
  const scope = { THREE, fileInput, isInteracting: () => false, workplane, finishDrawing() {}, work: { ioVersion: 0, meshOperation: null },
    setSceneBusy: busy => steps.push(busy ? 'busy' : 'idle'), status, meshFormat, meshFileRefusal, meshFileName, cageFileRefusal, importedCage, newCageMesh,
    geometryFromMeshData: () => new THREE.BufferGeometry(), meshWorker: { import: async () => { steps.push('mesh'); return { data: null }; } },
    modelMaterial: (...given) => { steps.push(`material ${given.join()}`); return material(); }, getActiveShading: () => 'gold',
    beginEdit: () => steps.push('begin'), registerObject: (mesh, frame, called) => { registered.push({ mesh, frame, called }); }, commitEdit: () => steps.push('commit'),
    frameDisplayed: () => steps.push('framed'), warmConversion: () => steps.push('warm'),
    // (How Import tells that memory ran out, and what it says then: src/worker-stop.ts.)
    outOfMemory, importOutOfMemory };
  new Function(...Object.keys(scope), importJS)(...Object.values(scope));
  await fileInput.onchange();
  return { registered, steps, status: status.textContent, value: fileInput.value };
}

test('Import adds the lab\'s cage to the scene where the workplane is, named as the lab named it', async () => {
  const text = labText('examples/crossing.esper'), bytes = new TextEncoder().encode(text);
  const { registered, steps, status, value } = await importing('crossing.esper', bytes);
  assert.equal(status, 'Imported crossing.esper');
  assert.deepEqual(steps, ['busy', 'head', 'read', 'material false', 'begin', 'commit', 'framed', 'idle'], 'no mesh helper, made ready for none');
  assert.equal(value, '');
  const [{ mesh, frame, called }] = registered;
  assert.deepEqual([registered.length, isCage(mesh), called, frame, mesh.userData.shading], [1, true, 'Crossing', false, 'gold']);
  assert.deepEqual([mesh.position.toArray().join(), mesh.quaternion.angleTo(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2)) < 1e-12],
    ['5,6,7', true]);
  assert.equal(differs(JSON.stringify(mesh.userData.cage), saved('examples/crossing.esper').model), -1);
  // Its data path on its own: the file's cage and the name it takes.
  const read = importedCage(bytes, 'crossing.esper');
  assert.deepEqual([read.name, read.file.name], ['Crossing', 'Crossing']);
  assert.equal(differs(JSON.stringify(read.file.cage), saved('examples/crossing.esper').model), -1);
});

test('Import refuses an Esper project, a damaged cage file and one too large, adding nothing; a mesh still comes in as before', async () => {
  const project = new TextEncoder().encode(encodeProject({ objects: [], selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null, defaults }));
  const asProject = await importing('scene.esper', project);
  assert.deepEqual([asProject.status, asProject.registered.length], ['Unable to import: This is an Esper project: open it with Open project.', 0]);
  const damaged = JSON.parse(labText('examples/crossing.esper'));
  damaged.model.creases = { '9/3': .5 };
  const asDamaged = await importing('damaged.esper', new TextEncoder().encode(JSON.stringify(damaged)));
  assert.deepEqual([asDamaged.status, asDamaged.registered.length], ['Unable to import: Invalid cage file: creases.', 0]);
  // Too large is told from the size and the file's first bytes, before the file is read.
  const large = await importing('large.esper', new Uint8Array(8), { size: CAGE_FILE_LIMIT + 1 });
  assert.deepEqual([large.status, large.registered.length, large.steps.join()], ['Unable to import: This cage file exceeds the cage lab\'s 24 MB limit.', 0, 'busy,head,idle']);
  assert.deepEqual([cageFileRefusal(CAGE_FILE_LIMIT), cageFileRefusal(CAGE_FILE_LIMIT + 1)], [null, 'This cage file exceeds the cage lab\'s 24 MB limit.']);
  // An Esper project larger than a cage file can be is told as a project, not as a cage file too large (seen
  // failing: it was; and on a refusal that tells the size first, and on one only reworded), from its first
  // bytes, before it is read.
  const largeProject = await importing('scene.esper', project, { size: CAGE_FILE_LIMIT + 1 });
  assert.deepEqual([largeProject.status, largeProject.registered.length, largeProject.steps.join()],
    ['Unable to import: This is an Esper project: open it with Open project.', 0, 'busy,head,idle']);
  assert.equal(cageFileRefusal(CAGE_FILE_LIMIT + 1, project.slice(0, 84)), 'This is an Esper project: open it with Open project.');
  assert.equal(cageFileRefusal(CAGE_FILE_LIMIT + 1, new TextEncoder().encode(labText('examples/crossing.esper')).slice(0, 84)), 'This cage file exceeds the cage lab\'s 24 MB limit.');
  // An STL: its head read first, then the mesh helper, a mesh named for its file, and To SDF's helper made ready.
  const mesh = await importing('Vase.stl', new Uint8Array(84));
  assert.deepEqual([mesh.status, mesh.steps.join(), mesh.registered[0].called, mesh.registered[0].mesh.userData.kind],
    ['Imported Vase.stl', 'busy,head,read,mesh,material ,begin,commit,framed,warm,idle', 'Vase', 'stl']);
});
