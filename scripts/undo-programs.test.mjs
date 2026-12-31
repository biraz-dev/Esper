import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { installPage } from './page-stand-in.mjs';
import { standInCard } from './card-stand-in.mjs';

// Shader programs across an undo, a redo and the other moments that make the models' materials again. three.js
// compiles a program for the first material drawn that needs it, counts the materials holding it, and deletes it
// when the last of them is let go: so a scene whose materials were all let go and made again compiled its programs
// again in the next frame, a hitch on integrated graphics at each Ctrl+Z.
//
// The scene here is the page's own: main.ts's captureScene, restoreScene (which an opened project and Restore go
// through too), removeObjects, applyCeramic, the material buttons and the Slice command, cut from it and run as
// they are, with the real undo history, materials, glazes, guides, display snapshots and edges, drawn by three.js's
// own renderer on a stand-in for the graphics card (card-stand-in.mjs). So which programs are compiled, and how
// many holders each has, is three.js's own doing.
const page = installPage();
const { createProgramKeeper } = await load('program-keeper');
const { createHistory } = await load('history');
const { createMaterials } = await load('materials');
const { createCeramicLibrary } = await load('ceramic-materials');
const { CERAMIC_PRESETS, DEFAULT_CERAMIC, parseCeramic } = await load('ceramic');
const { createDisplaySnapshots } = await load('display-snapshots');
const { createGeometryResources } = await load('geometry-resources');
const { createWireOverlay, loadWire, setWireDisplay, wireDisplay, nextWireDisplay } = await load('wire-display');
const { captureSceneObjects, restoreSceneObject, sceneHistoryKey } = await load('scene-state');
const { setupSDFGuide, updateSDFGuide, colorSDFGuide, disposeSDFGuide, setSDFGuideRelease } = await load('sdf-guide');
const { setupLocator, createLocatorGeometry, isLocator } = await load('locator');
const { setupModifier, disposeModifierDisplay, isModifier } = await load('modifier-objects');
const { createModifiers } = await load('modifiers');
const { createWholeFields } = await load('whole-fields');
const { configureAffineBounds } = await load('affine-bounds');
const { applyObjectVisibility, isObjectHidden, cagesComing, cagesAwaited, formsAwaited } = await load('object-visibility');
const { holdCageGrids } = await load('cage-volumes');
const { parentOf, dropFromList } = await load('hierarchy');
const { isInstance, resolveInstanceSources } = await load('instances');
const { isSDF, sdfSeed, normalizeSDF } = await load('sdf');
const { sliceLeftOut, sliceRefusal, sliceTargets, sliceCages } = await load('sdf-slice');
const { sdfAssemblies } = await load('sdf-scope');
const { reaimAtRemoved } = await load('sdf-deformation');

const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
// (`file`: main.ts, or one of the pieces cut out of it, docs/main-ts-split.md.)
function between(from, to, file = 'main.ts') {
  const source = file === 'main.ts' ? mainSource : readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  return ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
// main.ts's own passages (and main-create.ts's Slice), as they are: the looks a model takes, the scene kept and made again, the Slice command,
// Delete, a glaze, and the material buttons (main-look.ts).
const pageJS = [
  between('  function shadingModels() {', '  // Only meshes have triangles worth showing'),
  between('  const arrivingWire = (shading: Shading)', '  /** A new material in a shading'),
  between('  function cuttingSDFs() {', '  // Escape ends a waiting Pick'),
  // (main-create.ts's Slice, given the selection and the edit's start as main.ts hands them over.)
  'const getSelected = () => selected, beginEdit = () => history?.begin();',
  between('  async function cutSDF() {', '  function addModifier(', 'main-create.ts'),
  between('  const shadingMaterial = (shading: Shading = activeShading', '  /** The matcap new models show'),
  between('  const pruneCeramics = () =>', '  /**\n   * Shows a ceramic on the selected models'),
  between('  function applyCeramic(', '  /** A new model\'s material:'),
  between('  function captureScene() {', '  function updateObjectCount() {'),
  between('  function removeObjects(removed: ModelMesh[]) {', '  // An object\'s extent in world space'),
  // (main-look.ts's material buttons, given the look as main.ts hands it over.)
  'const getActiveShading = () => activeShading, setActiveShading = value => { activeShading = value; };',
  between('  for (const button of shadingButtons) {\n    button.append(swatch(', '  wireframe.disabled = false;', 'main-look.ts'),
].join('\n');

const preset = id => CERAMIC_PRESETS.find(entry => entry.id === id);
// A surface of one triangle, with its normals: enough for three.js to draw.
function triangle() {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  return geometry;
}
// The materials made since, and those of them let go. (Each material takes the next number as it is made: one made
// now says how many came before it.)
function countMaterials() {
  const letGo = new Set(), dispose = THREE.Material.prototype.dispose, first = new THREE.Material().id;
  let asked = 0;
  THREE.Material.prototype.dispose = function () { if (this.id > first) letGo.add(this); return dispose.call(this); };
  return {
    made: () => new THREE.Material().id - first - ++asked,
    letGo: () => letGo.size,
    /** Whether `material` has been let go (1) or not (0). */
    of: material => Number(letGo.has(material)),
    remove: () => { THREE.Material.prototype.dispose = dispose; },
  };
}

/** The page's scene and its undo history, drawn by three.js's renderer on a stand-in card. `instances`: with the
 * page's own modifiers too, which give an Instance its source's surface and look (modifiers.ts). */
function studio({ instances = false } = {}) {
  const card = standInCard(), renderer = new THREE.WebGLRenderer({ canvas: card.canvas, context: card.gl });
  const scene = new THREE.Scene(), objects = [], camera = new THREE.PerspectiveCamera(60, 2, 0.1, 100);
  camera.position.set(0, 0, 6); camera.updateMatrixWorld();
  // (The keeper as the page makes it, from its renderer, and given to the cutters' frames; the last test here holds
  // main.ts to that. `left`: the materials it has left as their programs' holders.)
  const keeper = createProgramKeeper(renderer), left = new Set();
  const letGo = material => { const gone = keeper(material); if (!gone) left.add(material); return gone; };
  setSDFGuideRelease(letGo);
  const materials = createMaterials(), ceramics = createCeramicLibrary(), display = createDisplaySnapshots(scene, objects), wireOverlay = createWireOverlay(letGo);
  const shadingButtons = ['white', 'chrome', 'gold', 'redClay', 'greenClay', 'normals', 'silhouette'].map(shading => ({ dataset: { shading }, append() {} }));
  // (What takes a surface off the card once no model shows it, as in the page: geometry-resources.ts.)
  const geometryResources = createGeometryResources();
  const meshModifiers = instances ? createModifiers(objects, () => {}, undefined, undefined, letGo) : { update() {}, renew() {} };
  let history = null;
  // (The two pieces a Slice is given by the mesher: here a triangle each, apart.)
  const slices = () => [-1, 1].map(side => { const piece = triangle(); piece.translate(side, 0, 0); piece.computeBoundingBox(); return piece; });
  const register = mesh => { configureAffineBounds(mesh); setupLocator(mesh, renderer.domElement); setupModifier(mesh, renderer.domElement); setupSDFGuide(mesh, renderer.domElement); objects.push(mesh); scene.add(mesh); };
  const scope = {
    THREE, wholeFields: createWholeFields(objects), objects, scene, renderer, display, materials, ceramics, shadingButtons, letGo,
    DEFAULT_CERAMIC, parseCeramic, setWireDisplay, loadWire, wireDisplay, captureSceneObjects, restoreSceneObject, isSDF, isLocator, isModifier, isInstance,
    resolveInstanceSources, configureAffineBounds, setupLocator, setupModifier, setupSDFGuide, disposeSDFGuide, disposeModifierDisplay, colorSDFGuide, parentOf, dropFromList, reaimAtRemoved,
    sdf: { invalidate() {} }, meshModifiers, modifiers: { update: () => meshModifiers.update() }, geometryResources, projectSession: null,
    latticeHandles: null, cageHandles: null, curveEditor: null, polygonEditor: null, pivotEditor: null,
    updateObjectCount() {}, drawCeramicPins() {}, invalidate() {}, syncPalette: () => meshModifiers.update(), swatch: () => ({}), isInteracting: () => false,
    history: { begin: () => history.begin() }, commitEdit: () => history.commit(),
    sliceLeftOut, sliceRefusal, sliceTargets, sliceSDFAsync: async () => slices(), sdfAssemblies, normalizeSDF, isObjectHidden, registerObject: register,
    sliceCages, cagesComing, cagesAwaited, formsAwaited, holdCageGrids,
    workplane: { cancel() {} }, finishDrawing() {}, setSceneBusy() {}, report() {}, sdfWorker: null,
  };
  // (The selection as selection.ts keeps it for the scene: which models are chosen, and their guides' colours.)
  const made = new Function(...Object.keys(scope), `
    let activeShading = 'white', activeCeramic = { ...DEFAULT_CERAMIC }, spawnScale = 1, selected = [];
    const work = { slicing: false, baking: null };
    const selection = { release() {}, select(value) {
      for (const mesh of selected) colorSDFGuide(mesh, false);
      selected = value ? [value].flat() : [];
      for (const mesh of selected) colorSDFGuide(mesh, true, mesh === selected[selected.length - 1]);
    } };
    ${pageJS}
    return { captureScene, restoreScene, removeObjects, applyCeramic, shadingMaterial, cutSDF, select: value => selection.select(value), shading: () => activeShading, selected: () => selected };`)(...Object.values(scope));
  history = createHistory(made.captureScene, made.restoreScene, sceneHistoryKey);
  const edit = change => { history.begin(); change(); history.commit(); };
  return {
    card, renderer, scene, objects, history, edit, shadingButtons, letGo, left, ...made,
    /** A new model in the look new models take, as the page adds one: a mesh arrives with its edges on, an SDF or a null with none. */
    add(kind, { sdf, geometry, position = [0, 0, 0], source } = {}) {
      const shape = kind.startsWith('sdf-'), helper = kind === 'null' || kind === 'instance', material = made.shadingMaterial();
      setWireDisplay(material, shape || helper ? 'off' : 'shaded');
      const mesh = new THREE.Mesh(geometry ?? (helper ? createLocatorGeometry() : shape ? sdfSeed() : triangle()), material);
      mesh.userData = { kind, shading: made.shading(), parentId: null, ...(sdf ? { sdf } : {}), ...(source ? { instanceSourceId: source.uuid } : {}) };
      mesh.name = `${kind} ${objects.length + 1}`; mesh.position.fromArray(position);
      edit(() => register(mesh));
      return mesh;
    },
    /** A frame as the page draws one with Draw meshes ticked: what is shown and hidden, each shape's surface (a
     * snapshot of its mesh: display-snapshots.ts), the guides, the edges, then the draw. */
    frame() {
      applyObjectVisibility(objects);
      meshModifiers.update();
      display.update(objects.filter(isSDF).map(mesh => ({ members: [mesh], ready: true })));
      for (const mesh of objects) if (isSDF(mesh)) updateSDFGuide(mesh, null, false);
      geometryResources.sync(objects);
      wireOverlay.update(display.rendered, true);
      display.render(() => renderer.render(scene, camera));
    },
    /** The model of a name, as the scene has it now (an undo makes each model again). */
    named: name => objects.find(mesh => mesh.name === name),
    /** What is on the card: three.js's own tally and the card's. */
    onCard: () => ({ programs: renderer.info.programs.length, cardPrograms: card.live.programs, textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries,
      buffers: card.live.buffers, vertexArrays: card.live.vertexArrays }),
    /** The programs compiled since this was last asked, each by the kind of material it draws. */
    compiled: () => card.linkedKinds.splice(0),
    remove() { setSDFGuideRelease(); renderer.dispose(); },
  };
}
const frameOf = mesh => mesh.children.find(child => child.name === 'SDF operand guide');

test('an undo or a redo compiles no shader program again, and nothing climbs on the graphics card over fifty rounds', () => {
  const counted = countMaterials(), s = studio();
  try {
    // A mesh, a glazed mesh shaded flat under its edges, an SDF shape with its mesh, a cutter (its frame drawn) and a null.
    s.add('stl');
    const pot = s.add('stl', { position: [1, 0, 0] });
    s.add('sdf-sphere', { sdf: { blend: 0.25, operation: 'union' }, geometry: triangle(), position: [-1, 0, 0] });
    s.add('sdf-cylinder', { sdf: { blend: 0, operation: 'subtract' }, position: [-1, 0.5, 0] });
    s.add('null', { position: [0, 1, 0] });
    s.select(pot); s.edit(() => { s.applyCeramic(preset('celadon'), false); setWireDisplay(pot.material, 'flat'); });
    s.select(null); s.frame();
    assert.deepEqual(s.compiled().sort(), ['LineBasicMaterial', 'LineBasicMaterial, blended', 'MeshMatcapMaterial', 'MeshMatcapMaterial, flat', 'ShaderMaterial, blended'],
      'first drawn: the null\'s cross\'s program, the cutter\'s frame\'s, the meshes\', the flat one and the edges\', compiled once each');
    // An edit to undo: the first mesh moved.
    s.edit(() => { s.named('stl 1').position.x = -2; });
    s.frame();
    const before = s.onCard(), alive = counted.made() - counted.letGo();
    assert.deepEqual([before.programs, before.cardPrograms, before.textures], [5, 5, 2], 'five programs; two pictures, the white matcap and the glaze');
    assert.deepEqual(s.compiled(), []);
    for (let round = 1; round <= 50; round++) {
      const gone = counted.letGo();
      s.history.undo(); s.frame();
      assert.deepEqual(s.compiled(), [], `undo ${round}: no shader program compiled`);
      assert.equal(s.named('stl 1').position.x, 0);
      s.history.redo(); s.frame();
      assert.deepEqual(s.compiled(), [], `redo ${round}: no shader program compiled`);
      assert.equal(s.named('stl 1').position.x, -2);
      assert.deepEqual(s.onCard(), before, `round ${round}: as much on the card as before it`);
      // Every material replaced is let go, but the last holder of each program: three here (the meshes' program,
      // the flat one and the frame's lines'), left at the first undo and never added to. So from the second round
      // on all twelve are let go, as they always were: five models' and the frame's, at the undo and at the redo.
      assert.equal(counted.made() - counted.letGo(), alive + 3, `round ${round}: every replaced material let go but one for each program`);
      assert.equal(counted.letGo() - gone, round === 1 ? 9 : 12, `round ${round}: the materials let go in it`);
    }
    // Each model drawn has a material of its own again, none of them let go; and the cutter's frame its own.
    assert.equal(new Set(s.objects.map(mesh => mesh.material)).size, 5);
    assert.deepEqual(s.objects.map(mesh => counted.of(mesh.material)), [0, 0, 0, 0, 0]);
    assert.equal(counted.of(frameOf(s.named('sdf-cylinder 4')).material), 0);
  } finally { s.remove(); counted.remove(); }
});

test('a scene hidden over an undo and a redo, then shown, compiles nothing: its programs do not wait on the next frame to be kept', () => {
  const s = studio();
  try {
    const mesh = s.add('stl'), cutter = s.add('sdf-cube', { sdf: { blend: 0, operation: 'subtract' } });
    s.frame(); s.compiled();
    // Hidden (an edit), then another edit while nothing of the scene is drawn.
    s.edit(() => { mesh.userData.hidden = true; cutter.userData.hidden = true; }); s.frame();
    s.edit(() => { mesh.position.x = 1; }); s.frame();
    for (let round = 1; round <= 3; round++) { s.history.undo(); s.frame(); s.history.redo(); s.frame(); }
    assert.deepEqual(s.objects.map(object => object.visible), [false, false]);
    // Shown again (the undo of the move, then of the hiding): drawn with the programs it had.
    s.history.undo(); s.history.undo(); s.frame();
    assert.deepEqual(s.objects.map(object => object.visible), [true, true]);
    assert.deepEqual(s.compiled(), [], 'no shader program compiled');
  } finally { s.remove(); }
});

test('two undos with no frame between them, as a held Ctrl+Z gives, compile nothing', () => {
  const s = studio();
  try {
    const mesh = s.add('stl');
    s.add('sdf-cube', { sdf: { blend: 0, operation: 'subtract' } });
    s.edit(() => { mesh.position.x = 1; }); s.edit(() => { s.named('stl 1').position.x = 2; });
    s.frame(); s.compiled();
    s.history.undo(); s.history.undo(); s.frame();
    assert.deepEqual(s.compiled(), [], 'two undos, then a frame');
    s.history.redo(); s.history.redo(); s.frame();
    assert.deepEqual(s.compiled(), [], 'two redos, then a frame');
  } finally { s.remove(); }
});

test('Delete that leaves no mesh, and its undo, compile nothing again; nor does a scene emptied by an undo and filled by its redo', () => {
  const s = studio();
  try {
    const mesh = s.add('stl'), cutter = s.add('sdf-cube', { sdf: { blend: 0, operation: 'subtract' } });
    s.frame(); s.compiled();
    s.edit(() => s.removeObjects([mesh, cutter])); s.frame();
    assert.equal(s.objects.length, 0);
    s.history.undo(); s.frame();
    assert.equal(s.objects.length, 2);
    assert.deepEqual(s.compiled(), [], 'the delete undone: no shader program compiled');
    // Back to the empty scene before either was added, and forward again.
    s.history.undo(); s.history.undo(); s.frame();
    assert.equal(s.objects.length, 0);
    s.history.redo(); s.history.redo(); s.frame();
    assert.equal(s.objects.length, 2);
    assert.deepEqual(s.compiled(), [], 'emptied by undo, filled by redo: no shader program compiled');
  } finally { s.remove(); }
});

test('a Slice, which takes its shapes away and leaves two meshes, compiles nothing again; nor does its undo', async () => {
  const s = studio();
  try {
    // A ball drawn from its mesh, and the cutter that slices it: the only models.
    const ball = s.add('sdf-sphere', { sdf: { blend: 0, operation: 'union' }, geometry: triangle() });
    const cutter = s.add('sdf-cube', { sdf: { blend: 0, operation: 'subtract' }, position: [0.5, 0, 0] });
    s.frame(); s.compiled();
    s.select([ball, cutter]);
    await s.cutSDF(); s.frame();
    assert.deepEqual(s.objects.map(mesh => mesh.userData.kind), ['stl', 'stl'], 'two meshes in their place');
    assert.deepEqual(s.compiled(), ['ShaderMaterial, blended'], 'the pieces drawn: their edges\' program for the first time, and the meshes\' not again');
    s.history.undo(); s.frame();
    assert.deepEqual(s.objects.map(mesh => mesh.userData.kind), ['sdf-sphere', 'sdf-cube']);
    assert.deepEqual(s.compiled(), [], 'the Slice undone: no shader program compiled');
  } finally { s.remove(); }
});

test('a new material given to every mesh at once compiles nothing again', () => {
  const counted = countMaterials(), s = studio();
  try {
    const a = s.add('stl'), b = s.add('stl', { position: [1, 0, 0] });
    s.frame(); s.compiled();
    s.select([a, b]);
    const [before, old] = [counted.letGo(), [a.material, b.material]];
    s.shadingButtons.find(button => button.dataset.shading === 'gold').onclick(); s.frame();
    assert.deepEqual([a.userData.shading, b.userData.shading], ['gold', 'gold']);
    assert.ok(!old.includes(a.material) && !old.includes(b.material), 'each has a new material');
    assert.deepEqual(s.compiled(), [], 'gold on both: no shader program compiled');
    // (Of the two replaced, the first is let go; the second, the last to hold the meshes' program, is left as its holder.)
    assert.deepEqual([counted.letGo() - before, old.map(counted.of)], [1, [1, 0]]);
    // The next material given to both: both replaced ones are let go, the program having its lasting holder.
    s.shadingButtons.find(button => button.dataset.shading === 'chrome').onclick(); s.frame();
    assert.deepEqual([s.compiled(), counted.letGo() - before], [[], 3]);
  } finally { s.remove(); counted.remove(); }
});

test('a first glaze given to every mesh at once compiles nothing again', () => {
  const counted = countMaterials(), s = studio();
  try {
    const a = s.add('stl'), b = s.add('stl', { position: [1, 0, 0] });
    s.frame(); s.compiled();
    s.select([a, b]);
    const [before, old] = [counted.letGo(), [a.material, b.material]];
    s.applyCeramic(preset('celadon'), false); s.frame();
    assert.deepEqual([a.userData.shading, b.userData.shading], ['ceramic', 'ceramic']);
    assert.ok(!old.includes(a.material) && !old.includes(b.material), 'each has a new material');
    assert.deepEqual(s.compiled(), [], 'a first glaze on both: no shader program compiled');
    assert.deepEqual([counted.letGo() - before, old.map(counted.of)], [1, [1, 0]]);
    // Another glaze on the same models changes their pictures, not their materials.
    const glazed = [a.material, b.material];
    s.applyCeramic(preset('copper'), false); s.frame();
    assert.deepEqual([[a.material, b.material], s.compiled(), counted.letGo() - before], [glazed, [], 1]);
  } finally { s.remove(); counted.remove(); }
});

test('a mesh shown by its edges alone keeps its program over an undo and a redo', () => {
  const counted = countMaterials(), s = studio();
  try {
    const mesh = s.add('stl');
    s.edit(() => setWireDisplay(mesh.material, 'wire'));
    s.edit(() => { mesh.position.x = 1; });
    s.frame();
    assert.deepEqual(s.compiled(), ['MeshMatcapMaterial'], 'its edges are drawn in its own look: the meshes\' program');
    const alive = counted.made() - counted.letGo();
    for (let round = 1; round <= 3; round++) {
      const gone = counted.letGo();
      s.history.undo(); s.frame(); s.history.redo(); s.frame();
      assert.deepEqual(s.compiled(), [], `round ${round}: no shader program compiled`);
      // Each undo makes the mesh's material again, and with it the look its edges are drawn in (the only one of
      // the two that is drawn). Both are let go each time, but the first look replaced: the program's lasting holder.
      assert.equal(counted.made() - counted.letGo(), alive + 1, `round ${round}: every replaced material and look let go but one`);
      assert.equal(counted.letGo() - gone, round === 1 ? 3 : 4, `round ${round}: the materials let go in it`);
    }
  } finally { s.remove(); counted.remove(); }
});

test('where another model still holds the program, every replaced material is let go as before', () => {
  const counted = countMaterials(), s = studio();
  try {
    const a = s.add('stl'), b = s.add('stl', { position: [1, 0, 0] });
    s.frame(); s.compiled();
    // One of two meshes given a new material, and one of two deleted: the other holds the program.
    s.select(a);
    const first = a.material;
    s.shadingButtons.find(button => button.dataset.shading === 'chrome').onclick(); s.frame();
    assert.equal(counted.of(first), 1, 'the replaced material is let go');
    const second = a.material;
    s.edit(() => s.removeObjects([a])); s.frame();
    assert.equal(counted.of(second), 1, 'the deleted mesh\'s material is let go');
    assert.equal(counted.of(b.material), 0);
    assert.deepEqual(s.compiled(), []);
    // A material never drawn (a copy on the clipboard, say) holds no program, and is let go.
    const copy = b.material.clone();
    assert.equal(s.letGo(copy), true); assert.equal(counted.of(copy), 1);
  } finally { s.remove(); counted.remove(); }
});

test('a new material given to a mesh whose only company is its Instance compiles nothing again; nor does a first glaze', () => {
  // An Instance takes its source's look as a material of its own, made again whenever the source's changes
  // (modifiers.ts): the source's old material and then the instance's were let go, the last two to hold the program.
  const counted = countMaterials(), s = studio({ instances: true });
  try {
    const source = s.add('stl'), instance = s.add('instance', { position: [2, 0, 0], source });
    s.frame();
    assert.deepEqual(s.compiled().sort(), ['MeshMatcapMaterial', 'ShaderMaterial, blended'], 'first drawn: the meshes\' program and the edges\'');
    assert.notEqual(instance.material, source.material, 'the instance has a material of its own');
    assert.equal(instance.geometry, source.geometry, 'and its source\'s surface');
    s.select(source);
    for (const shading of ['gold', 'chrome']) {
      const old = [source.material, instance.material];
      s.shadingButtons.find(button => button.dataset.shading === shading).onclick(); s.frame();
      assert.deepEqual([source.userData.shading, instance.userData.shading], [shading, shading]);
      assert.ok(!old.includes(source.material) && !old.includes(instance.material) && instance.material !== source.material, `${shading}: each has a new material of its own`);
      assert.deepEqual(s.compiled(), [], `${shading}: no shader program compiled`);
      // (Of the two replaced the first time, the source's is let go and the instance's, the last to hold the meshes'
      // program, is left as its holder; after that both are let go.)
      assert.deepEqual(old.map(counted.of), shading === 'gold' ? [1, 0] : [1, 1], `${shading}: the replaced materials let go`);
    }
    const old = [source.material, instance.material];
    s.applyCeramic(preset('celadon'), false); s.frame();
    assert.deepEqual([source.userData.shading, instance.userData.shading, old.map(counted.of)], ['ceramic', 'ceramic', [1, 1]]);
    assert.deepEqual(s.compiled(), [], 'a first glaze: no shader program compiled');
    // An undo and a redo of the glaze.
    s.history.undo(); s.frame(); s.history.redo(); s.frame();
    assert.deepEqual(s.compiled(), [], 'the glaze undone and redone: no shader program compiled');
  } finally { s.remove(); counted.remove(); }
});

test('the cutters\' frames keep the lines\' program over an undo, and when the last cutter is deleted and brought back', () => {
  const counted = countMaterials(), s = studio();
  try {
    const a = s.add('sdf-cube', { sdf: { blend: 0, operation: 'subtract' } }), b = s.add('sdf-sphere', { sdf: { blend: 0, operation: 'subtract' }, position: [1, 0, 0] });
    const c = s.add('sdf-cone', { sdf: { blend: 0, operation: 'intersect' }, position: [-1, 0, 0] });
    const look = mesh => [frameOf(mesh).material.color.getHex(), frameOf(mesh).material.opacity];
    s.select(null); s.frame();
    // Each frame has a material of its own, in its colour and strength, as before: a cutter's red, an intersecting
    // shape's blue, both faint; chosen, the last amber and the other orange, both strong.
    assert.equal(new Set([a, b, c].map(mesh => frameOf(mesh).material)).size, 3);
    assert.deepEqual([a, b, c].map(look), [[0xd58b83, 0.45], [0xd58b83, 0.45], [0x82abc9, 0.45]]);
    s.select([a, b]);
    assert.deepEqual([a, b, c].map(look), [[0xf0783e, 0.9], [0xffc675, 0.9], [0x82abc9, 0.45]]);
    s.select(null);
    assert.deepEqual([a, b, c].map(look), [[0xd58b83, 0.45], [0xd58b83, 0.45], [0x82abc9, 0.45]]);
    s.frame(); s.compiled();
    // The frames made again by an undo: of the three replaced, the last to hold the lines' program is left as its
    // holder, the others let go; and the next three replaced are all let go.
    const first = [a, b, c].map(mesh => frameOf(mesh).material);
    s.edit(() => { a.position.y = 1; }); s.history.undo(); s.frame();
    assert.deepEqual(first.map(counted.of), [1, 1, 0]);
    const second = s.objects.map(mesh => frameOf(mesh).material);
    assert.ok(second.every(material => !first.includes(material)), 'each frame is made anew, with a material of its own');
    s.history.redo(); s.frame();
    assert.deepEqual(second.map(counted.of), [1, 1, 1]);
    assert.deepEqual(s.compiled(), [], 'an undo and a redo: no shader program compiled');
    // Every cutter deleted, and the delete undone.
    s.edit(() => s.removeObjects([...s.objects])); s.frame(); s.history.undo(); s.frame();
    assert.deepEqual(s.compiled(), [], 'deleted and brought back: no shader program compiled');
    assert.deepEqual(s.objects.map(look), [[0xd58b83, 0.45], [0xd58b83, 0.45], [0x82abc9, 0.45]]);
  } finally { s.remove(); counted.remove(); }
});

test('a lone cutter set to add and back compiles nothing again', () => {
  // Set to add where the graphics card draws the shapes, it shows a surface, so its frame goes: the last holder of
  // the lines' program. Set to cut again, its frame is made anew, and drawn.
  const s = studio();
  try {
    const cutter = s.add('sdf-cube', { sdf: { blend: 0, operation: 'subtract' } });
    s.frame();
    assert.deepEqual(s.compiled().sort(), ['LineBasicMaterial, blended', 'MeshMatcapMaterial'], 'first drawn: its frame\'s program (and its own, for a mesh with nothing in it)');
    s.edit(() => { cutter.userData.sdf = { blend: 0, operation: 'union' }; updateSDFGuide(cutter, null, true); });
    assert.equal(frameOf(cutter), undefined, 'set to add: no frame');
    s.frame();
    s.edit(() => { cutter.userData.sdf = { blend: 0, operation: 'subtract' }; });
    s.frame();
    assert.ok(frameOf(cutter), 'set to cut again: its frame is back');
    assert.deepEqual(s.compiled(), [], 'set to add and back: no shader program compiled');
  } finally { s.remove(); }
});

test('the cutters\' frames are let go at once where no other way is given, as before', () => {
  const counted = countMaterials(), scene = new THREE.Scene();
  try {
    const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
    mesh.userData = { kind: 'sdf-cube', sdf: { blend: 0, operation: 'subtract' } };
    scene.add(mesh); setupSDFGuide(mesh, { clientHeight: 600 });
    const { material } = frameOf(mesh);
    disposeSDFGuide(mesh);
    assert.deepEqual([frameOf(mesh), counted.of(material)], [undefined, 1]);
    // Set to add where the graphics card draws it: its frame goes, and the frame's material with it.
    setupSDFGuide(mesh, { clientHeight: 600 });
    const again = frameOf(mesh).material;
    mesh.userData.sdf.operation = 'union'; updateSDFGuide(mesh, null, true);
    assert.deepEqual([frameOf(mesh), counted.of(again)], [undefined, 1]);
    // A way given: the frame's material goes that way, and no other. Taken back: at once again.
    const given = [];
    setSDFGuideRelease(material => { given.push(material); });
    mesh.userData.sdf.operation = 'subtract'; updateSDFGuide(mesh);
    const third = frameOf(mesh).material;
    disposeSDFGuide(mesh);
    assert.deepEqual([given, counted.of(third)], [[third], 0]);
    setSDFGuideRelease();
    setupSDFGuide(mesh, { clientHeight: 600 });
    const fourth = frameOf(mesh).material;
    disposeSDFGuide(mesh);
    assert.deepEqual([given, counted.of(fourth)], [[third], 1]);
    third.dispose(); mesh.material.dispose(); mesh.geometry.dispose();
  } finally { setSDFGuideRelease(); counted.remove(); }
});

test('over scripted sessions of adds, deletes, looks, edges, hiding, Slices, Instances, undos and redos, no shader program is compiled twice, and no more materials are left than there are programs', async () => {
  // (Choices drawn from a seed, and three.js's ids with them, so that a session that fails can be run again.)
  const seeded = seed => { let s = seed; return () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; };
  const random = Math.random;
  let steps = 0, frames = 0, undone = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const pick = seeded(seed * 7919 + 13);
    Math.random = seeded(seed);
    const s = studio({ instances: true }), compiled = new Set();
    const int = n => Math.floor(pick() * n), any = list => list[int(list.length)], some = list => list.filter(() => pick() < 0.5);
    const place = () => [+(pick() * 4 - 2).toFixed(2), +(pick() * 2 - 1).toFixed(2), +(pick() * 2 - 1).toFixed(2)];
    try {
      s.add('stl', { position: place() }); s.add('sdf-cube', { sdf: { blend: 0, operation: 'subtract' }, position: place() }); s.frame();
      for (const kind of s.compiled()) compiled.add(kind);
      for (let step = 1; step <= 150; step++, steps++) {
        const roll = pick();
        let did;
        if (roll < 0.22) { did = 'undo'; s.history.undo(); undone++; }
        else if (roll < 0.40) { did = 'redo'; s.history.redo(); }
        else if (roll < 0.50) {
          const kind = any(['stl', 'stl', 'sdf-sphere', 'buried sdf-sphere', 'sdf-cube', 'sdf-cone', 'null', 'instance', 'instance']);
          did = `add ${kind}`;
          if (kind === 'stl' || kind === 'null') s.add(kind, { position: place() });
          else if (kind === 'instance') { const meshes = s.objects.filter(mesh => mesh.userData.kind === 'stl'); s.add('instance', { position: place(), source: meshes.length ? any(meshes) : undefined }); }
          else if (kind === 'sdf-sphere') s.add('sdf-sphere', { sdf: { blend: 0.25, operation: 'union' }, geometry: triangle(), position: place() });
          else if (kind === 'buried sdf-sphere') s.add('sdf-sphere', { sdf: { blend: 0.25, operation: 'union' }, position: place() });
          else s.add(kind, { sdf: { blend: 0, operation: kind === 'sdf-cone' ? 'intersect' : 'subtract' }, position: place() });
        } else if (roll < 0.58) {
          const gone = pick() < 0.3 ? [...s.objects] : some(s.objects);
          did = `delete ${gone.length} of ${s.objects.length}`;
          if (gone.length) { s.select(null); s.edit(() => s.removeObjects(gone)); }
        } else if (roll < 0.66) {
          const chosen = pick() < 0.3 ? [...s.objects] : some(s.objects);
          did = `select ${chosen.length}`; s.select(chosen.length ? chosen : null);
        } else if (roll < 0.74) {
          const shading = any(['white', 'chrome', 'gold', 'redClay', 'greenClay', 'normals', 'silhouette']);
          did = `${shading} on ${s.selected().length}`;
          s.shadingButtons.find(button => button.dataset.shading === shading).onclick();
        } else if (roll < 0.80) {
          const glaze = any(CERAMIC_PRESETS);
          did = `glaze ${glaze.id} on ${s.selected().length}`;
          s.edit(() => s.applyCeramic(glaze, false));
        } else if (roll < 0.86) {
          const meshes = s.objects.filter(mesh => mesh.userData.kind === 'stl'), mesh = meshes.length ? any(meshes) : null;
          did = `edges of ${mesh?.name ?? 'none'}`;
          if (mesh) s.edit(() => setWireDisplay(mesh.material, nextWireDisplay(wireDisplay(mesh.material))));
        } else if (roll < 0.92) {
          const mesh = s.objects.length ? any(s.objects) : null;
          did = `hide or show ${mesh?.name ?? 'none'}`;
          if (mesh) s.edit(() => { mesh.userData.hidden = !mesh.userData.hidden; });
        } else if (roll < 0.96) {
          const mesh = s.objects.length ? any(s.objects) : null;
          did = `move ${mesh?.name ?? 'none'}`;
          if (mesh) s.edit(() => { mesh.position.fromArray(place()); });
        } else {
          const balls = s.objects.filter(mesh => isSDF(mesh) && normalizeSDF(mesh.userData.sdf).operation === 'union' && mesh.geometry.getAttribute('position')?.count);
          const cutters = s.objects.filter(mesh => isSDF(mesh) && mesh.userData.sdf.operation === 'subtract');
          did = balls.length && cutters.length ? 'Slice' : 'nothing to Slice';
          if (balls.length && cutters.length) { s.select([any(balls), any(cutters)]); await s.cutSDF(); }
        }
        // (Most steps are followed by a frame; some are not, as when two keys land between frames.)
        if (pick() < 0.85) { s.frame(); frames++; }
        for (const kind of s.compiled()) {
          assert.ok(!compiled.has(kind), `session ${seed}, step ${step} (${did}): the program for ${kind} was compiled again`);
          compiled.add(kind);
        }
        assert.ok(s.left.size <= s.renderer.info.programs.length, `session ${seed}, step ${step} (${did}): ${s.left.size} materials left for ${s.renderer.info.programs.length} programs`);
      }
    } finally { s.remove(); Math.random = random; }
  }
  // (The sessions did what they were for.)
  assert.ok(steps === 1200 && frames > 900 && undone > 200, `${steps} steps, ${frames} frames, ${undone} undos`);
});

test('the keeper goes by three.js\'s own notes of a material as they are now, and lets go as before where it finds none it knows', () => {
  const disposed = new Set(), noted = new Map(), asked = [];
  const material = (notes, Kind = THREE.MeshBasicMaterial) => { const made = new Kind(); made.addEventListener('dispose', () => disposed.add(made)); if (notes) noted.set(made, notes); return made; };
  const renderer = { properties: { has: object => noted.has(object), get: object => { asked.push(object); return noted.get(object); } } };
  const letGo = createProgramKeeper(renderer), tried = (notes, Kind) => { const made = material(notes, Kind); return [letGo(made), disposed.has(made)]; };
  // Never drawn: nothing is noted of it, and nothing is asked that would make a note.
  assert.deepEqual(tried(null), [true, true]);
  assert.deepEqual(asked, []);
  // Drawn, but holding no program; holding programs others hold too: let go.
  assert.deepEqual(tried({}), [true, true]);
  assert.deepEqual(tried({ programs: new Map([['a', { usedTimes: 2 }], ['b', { usedTimes: 5 }]]) }), [true, true]);
  // The last holder of one of its programs: left, not let go.
  assert.deepEqual(tried({ programs: new Map([['a', { usedTimes: 2 }], ['b', { usedTimes: 1 }]]) }), [false, false]);
  // A material with shaders of its own, which three.js keeps hold of until it is let go: let go, the last holder or not.
  assert.deepEqual(tried({ programs: new Map([['a', { usedTimes: 1 }]]) }, THREE.ShaderMaterial), [true, true]);
  assert.deepEqual(tried({ programs: new Map([['a', { usedTimes: 1 }]]) }, THREE.RawShaderMaterial), [true, true]);
  // Notes kept some other way (another three.js): let go, as it always was.
  assert.deepEqual(tried({ programs: [{ usedTimes: 1 }] }), [true, true]);
  assert.deepEqual(tried({ programs: new Map([['a', {}], ['b', null]]) }), [true, true]);
  // A restored graphics context: the renderer has new notes, with none of the programs the lost one had.
  const before = material({ programs: new Map([['a', { usedTimes: 1 }]]) });
  renderer.properties = { has: () => false, get: () => { throw new Error('nothing is asked of a material with no notes'); } };
  assert.deepEqual([letGo(before), disposed.has(before)], [true, true]);
});

test('the page lets go of what it has drawn through its keeper: the cutters\' frames, the Instances\' looks, the looks made for edges alone, and Matrix\'s arrows', () => {
  // main.ts makes the keeper from its renderer, and hands it to the frames, to the modifiers (for the Instances), to
  // the edges and to Matrix (whose own tests show what each does with it: the tests above, and matrix-preview.test.mjs).
  const made = [], frames = [], keeper = () => true, renderer = {};
  const wiring = between('  const letGo = createProgramKeeper(', '  /** The matcaps (a look\'s own picture')
    + between('  const meshModifiers = createModifiers(', '  const display = createDisplaySnapshots(')
    + between('  const wireOverlay = createWireOverlay(', '  // A shape drawn without a mesh frames by its own extent');
  const wired = new Function('createProgramKeeper', 'setSDFGuideRelease', 'createModifiers', 'createWireOverlay', 'renderer', 'objects', 'report', 'sdf', `${wiring}; return { letGo, meshModifiers, wireOverlay };`)(
    from => { made.push(from); return keeper; }, release => { frames.push(release); }, (...given) => ({ given }), letGo => ({ letGo }), renderer, [], () => {}, {});
  assert.deepEqual(made, [renderer], 'the keeper is the page\'s renderer\'s');
  assert.deepEqual(frames, [keeper], 'the frames are given it');
  assert.equal(wired.meshModifiers.given[4], keeper, 'the modifiers are given it, for the Instances');
  assert.equal(wired.wireOverlay.letGo, keeper, 'the edges are given it');
  // (Matrix's options are one long list: the keeper is among them, before the form.)
  const start = mainSource.indexOf('  const matrixPreview = createMatrixPreview({'), end = mainSource.indexOf('    form: () => {', start);
  assert.ok(start >= 0 && end > start, 'main.ts still makes Matrix\'s preview, its form among what it is given');
  assert.match(mainSource.slice(start, end), /^\s*scene, invalidate, release: letGo,$/m, 'Matrix is given it');
});

test.after(() => page.remove());
