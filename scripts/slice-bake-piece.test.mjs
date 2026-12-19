import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { page, sphere, wasm, isSDF, normalizeSDF, withDescendants, parentOf, reparent, sdfJobObjects, volumeFieldAt, createVolumeKernel } from './slice-kit.mjs';
import { exportedSTL, stlTriangles, enlarged } from './slice-export-kit.mjs';

// Bake SDF of one piece of a Slice, and the Hollower's Bake SDF of one (which its refusal of both pieces asks for:
// "Select one piece and open the Hollower again"), make a new converted object at the top of the Scene list that stands
// for the piece. It had no Slice mark, so it blended with the piece's other side as any shape does, and the welt along
// the cut came back: on a ball 100 mm across of Blend 10 mm, the surface stood 2.5 mm proud all round the cut, as on the
// live site before the Slice release (the third review, 18 December). Now it keeps the piece's mark, and so never
// blends with the other piece.
//
// A set of pieces stands within one group (sdf-scope.ts), and the new object lands at the top of the Scene list: so it
// takes the mark of the outermost piece that holds what it bakes. A quarter of a ball sliced twice (the second Slice
// across both pieces of the first) takes the second Slice's mark, which keeps it apart from the other three quarters.
// It takes none where that would lose a blend it had (part of a piece, the rest of which it blended with), nor where it
// stands for the whole form (by design, as before: no other piece of that Slice is left). Where it cannot stay apart
// from a piece it was apart from (a piece inside a group with a cutter of its own, which it is outside now), its line
// says so, first.
//
// Wrong cures tried against these tests, each failing one: a fresh mark of its own (the welt stays); the innermost
// piece's mark first, not the outermost's (the welt stays at a twice-sliced ball's cuts); a mark with no other piece of
// the Slice left (the whole form gets one); `sliceFirst` where a piece holding what is baked had it (a quarter says
// first while its outer Slice's first piece is still there); a mark for part of a piece (its blend with the rest of the
// piece is lost); hidden shapes left out of the reckoning (the other side, hidden while one piece is baked, blends with
// it once shown).
const { sdfFormParts } = await load('sdf');
const { sdfAssemblies, sdfShells, sdfScopeGroups, sdfPiecesApart } = await load('sdf-scope');
const { isObjectHidden, setObjectsHidden, applyObjectVisibility } = await load('object-visibility');
const { exportObjects, exportSDFSources, shellForm } = await load('export-selection');
const { isLocator, createLocatorGeometry } = await load('locator');
const { isModifier } = await load('modifier-objects');
const { sourceGeometry } = await load('modifiers');
const { primitiveBounds } = await load('sdf-primitives');
const { configureAffineBounds } = await load('affine-bounds');
const { normalizeVolumeSettings, MAX_VOLUME_MEMORY_MB } = await load('volume-types');
const { hollowVoxelSize, bakeTriangleRefusal, bakeVoxelSize, bakeWall, formatLength, BAKE_WALL_VOXELS, bakeFailure } = await load('hollower');
const { weldPositions } = await load('mesh-data');
const { prepareVolumeConversion } = await load('volume-conversion');
const { VOLUME_DETAIL_PRESETS, volumeDetailId } = await load('volume-quality');
const { needsVolumeCPU } = await load('sdf-job');
const { executeSDFJob } = await load('sdf-job-executor');
const { executeVolumeJob } = await load('volume');

// The bake as main-bake.ts runs it (bakeSubject, stowForm, bakeSDFObject, bakeLine), with the helpers main.ts hands it
// (registerObject, cuttingSDFs, worldBounds, groupUnder, rootCutters, cuttersNear), its conversion done here as the
// helper workers do it. With no GPU display: no textures asked.
const kernel = new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
const volumes = createVolumeKernel(new WebAssembly.Instance(kernel).exports);
const runner = { async run(job) { return needsVolumeCPU(job) ? executeVolumeJob(wasm, volumes, job) : executeSDFJob(wasm, job); } };
const between = (from, to, file = 'main.ts') => {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'), start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `${file} holds "${from.trim()}"`);
  return source.slice(start, end);
};
const bakeJS = ts.transpileModule([
  between('  function registerObject(', '  // A new object out of view says so'),
  between('  function cuttingSDFs() {', '  // Escape ends a waiting Pick'),
  between('  function worldBounds(', '  // Make Panels and Make blocks (main-make.ts).'),
  between('  function rootCutters() {', '  // Bake SDF, and the host given'),
  between('  const listed = (meshes', '  // Mesh Master (mesh-master-panel.ts)', 'main-bake.ts'),
  between('  const stowedOf = ', '  // The Hollower\'s form is stowed once per opening', 'main-bake.ts'),
  between('  const bakeCancelled = ', '  // Why the Bake SDF command cannot take a form', 'main-bake.ts'),
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const KINDS = ['sphere', 'cube', 'cylinder', 'suzanne', 'null', 'stl', 'lattice', 'symmetry', 'curve', 'circle', 'radial', 'field', 'scatter', 'instance',
  'sdf-sphere', 'sdf-cube', 'sdf-cone', 'sdf-cylinder', 'sdf-torus', 'sdf-polygon', 'sdf-volume'];

/** The bake around `objects`: `bake(chosen, { wall })` bakes what Export STL writes of `chosen` as drawn (nothing chosen:
 * the scene's form), as the Bake SDF command does, or with a wall as the Hollower's Bake SDF does. Its record, and its
 * line. */
function bakery(objects) {
  const deps = { THREE, objects, isSDF, normalizeSDF, sdfAssemblies, sdfShells, sdfScopeGroups, sdfPiecesApart,
    isObjectHidden, setObjectsHidden, applyObjectVisibility, exportObjects, exportSDFSources, shellForm, isLocator, isModifier, sourceGeometry, primitiveBounds,
    configureAffineBounds, withDescendants, parentOf, reparent, normalizeVolumeSettings, MAX_VOLUME_MEMORY_MB, hollowVoxelSize, bakeTriangleRefusal, bakeVoxelSize,
    bakeWall, formatLength, BAKE_WALL_VOXELS, bakeFailure, weldPositions, prepareVolumeConversion, VOLUME_DETAIL_PRESETS, volumeDetailId,
    objectNumbers: Object.fromEntries(KINDS.map(kind => [kind, 0])), setupLocator() {}, setupModifier() {}, setupSDFGuide() {}, setWireDisplay() {},
    scene: { add() {} }, frameDisplayed() {}, framedAll() {}, renderer: { domElement: {} }, updateObjectCount() {}, modifiers: { update() {} },
    beginEdit() {}, commitEdit() {}, shadingMaterial: () => new THREE.MeshBasicMaterial(), modelMaterial: () => new THREE.MeshBasicMaterial(),
    activeShading: 'white', getActiveShading: () => 'white', geometries: { null: createLocatorGeometry() }, spawnScale: 1, NULL_SIZE: 25,
    sdfDisplayOn: () => false, volumeTextures: null, volumeSourcePositions: null, volumeDescriptor: null, volumeAsk: null, work: {},
    sdf: { meshing: { resolution: 2, decimation: 0 } }, sdfWorker: runner };
  const scope = new Function(...Object.keys(deps), `
    let selected = [];
    const getSelected = () => selected, selection = { select(chosen) { selected = !chosen ? [] : Array.isArray(chosen) ? [...chosen] : [chosen]; } };
    ${bakeJS}
    return { choose: chosen => { selected = [...chosen]; }, bakeSubject, bakeSDFObject, bakeLine };`)(...Object.values(deps));
  return {
    async bake(chosen = [], { wall } = {}) {
      scope.choose(chosen);
      const subject = scope.bakeSubject();
      // (What Export STL writes of the selection as drawn, at the bake's own detail, as the bake asks for it.)
      const positions = stlTriangles((await exportedSTL(objects, subject.chosen, { resolution: 2, apart: false })).stl);
      const done = await scope.bakeSDFObject(positions, subject, { cancelled: false, panel: wall !== undefined }, wall === undefined
        ? { suffix: 'baked', stowing: () => subject.form } : { wall, suffix: 'hollow', bakedIn: [], stowing: () => subject.form });
      return { ...done, line: scope.bakeLine(done) };
    },
  };
}

// A ball 100 mm across, Blend 10 mm (the size it is printed at), sliced in place by a Line 4 mm right of its middle.
const SIZE = 40, RADIUS = 50, BLEND = 10;
function slicedBall() {
  const ball = sphere(0, 'Ball', RADIUS / SIZE), objects = [ball], tools = page(objects);
  tools.selection.select([ball]);
  tools.cut(tools.pixel(.1, 2), tools.pixel(.1, -2));
  const other = objects.find(object => object.name === 'Ball · other side');
  assert.ok(other, tools.reports.at(-1));
  return { objects, ball, other, tools };
}
const printSized = objects => {
  enlarged(objects, SIZE);
  for (const object of objects) if (object.userData.sdf?.operation === 'union') object.userData.sdf.blend = BLEND;
  return objects;
};
// Points 1 mm outside the ball, all round where a cut's plane meets it (`axis` 0: x = `at`; 1: y = `at`): the welt of
// two pieces blended into each other stands a quarter of the Blend proud there (2.5 mm), and a converted ball's
// surface is within a tenth of a millimetre of the ball's.
function rim(axis, at, count = 36) {
  const points = new Float32Array(count * 3), across = Math.sqrt((RADIUS + 1) ** 2 - at * at);
  for (let k = 0; k < count; k++) {
    const angle = 2 * Math.PI * k / count, p = [across * Math.cos(angle), across * Math.sin(angle)];
    points.set(axis === 0 ? [at, p[0], p[1]] : [p[0], at, p[1]], k * 3);
  }
  return points;
}
/** How many of `points` lie inside the form, as the helper workers work it out (hidden shapes left out). */
function inside(objects, points) {
  for (const mesh of objects) mesh.updateMatrixWorld(true);
  const models = sdfFormParts(objects).filter(isSDF), field = volumeFieldAt(wasm, createVolumeKernel(new WebAssembly.Instance(kernel).exports),
    { objects: sdfJobObjects(models, objects), quality: 'export', indexed: false, settings: { resolution: 2, decimation: 0 } }, points, 0);
  return field.reduce((count, value) => count + (value < 0 ? 1 : 0), 0);
}
const CUT = .1 * SIZE;

test('Bake SDF of one piece of a Slice keeps the Slice\'s mark: it never blends with the other piece, which keeps no welt at the cut', async () => {
  const { objects, ball, other } = slicedBall(), bakes = bakery(printSized(objects)), cut = rim(0, CUT);
  assert.equal(inside(objects, cut), 0, 'sliced in place: no welt');
  const one = await bakes.bake([ball]);
  assert.equal(inside(objects, cut), 0, `one piece baked: points 1 mm outside the ball at the cut that lie inside the form (${one.mesh.name})`);
  assert.equal(one.mesh.userData.sliceId, ball.userData.sliceId, 'the baked piece carries the Slice\'s mark');
  assert.equal(one.mesh.userData.sliceFirst, true, 'and stands where the piece that was there before the Slice stood');
  assert.ok(!/Not kept apart/.test(one.line), one.line);
  const two = await bakes.bake([other]);
  assert.equal(inside(objects, cut), 0, 'both pieces baked: no welt');
  assert.equal(two.mesh.userData.sliceId, ball.userData.sliceId);
  assert.equal(two.mesh.userData.sliceFirst, undefined, 'the other side\'s bake was not there before the Slice');
});

test('a piece baked while its other side is hidden keeps the mark: shown again, the other side does not blend with it', async () => {
  const { objects, ball, other } = slicedBall(), bakes = bakery(printSized(objects)), cut = rim(0, CUT);
  other.userData.hidden = true; applyObjectVisibility(objects);
  const one = await bakes.bake([ball]);
  delete other.userData.hidden; applyObjectVisibility(objects);
  assert.equal(inside(objects, cut), 0, 'points 1 mm outside the ball at the cut that lie inside the form');
  assert.equal(one.mesh.userData.sliceId, ball.userData.sliceId);
});

test('the Hollower\'s Bake SDF of one piece keeps the Slice\'s mark: no welt at the cut', async () => {
  const { objects, ball } = slicedBall(), bakes = bakery(printSized(objects)), cut = rim(0, CUT);
  const hollow = await bakes.bake([ball], { wall: 3 });
  assert.equal(hollow.wall, 3, 'a wall of its own');
  assert.equal(inside(objects, cut), 0, 'points 1 mm outside the ball at the cut that lie inside the form');
  assert.equal(hollow.mesh.userData.sliceId, ball.userData.sliceId);
});

test('Bake SDF of the whole form, both pieces, makes one form with no mark, as before', async () => {
  const { objects } = slicedBall(), bakes = bakery(printSized(objects));
  const whole = await bakes.bake([]);
  assert.equal(whole.mesh.userData.sliceId, undefined, 'no mark');
  assert.equal(whole.mesh.userData.sliceFirst, undefined);
  assert.ok(!/Not kept apart/.test(whole.line), whole.line);
});

test('a quarter of a ball sliced twice, baked, takes the outer Slice\'s mark: no welt at either cut', async () => {
  const { objects, ball, tools } = slicedBall();
  // The second Slice across both pieces, nothing selected: a new group holds them, and its other side.
  tools.selection.select([]);
  tools.cut(tools.pixel(-2, .2), tools.pixel(2, .2));
  const outer = objects.find(object => object.name === 'Group');
  assert.ok(outer && objects.some(object => object.name === 'Group · other side'), tools.reports.at(-1));
  const bakes = bakery(printSized(objects)), cuts = [rim(0, CUT), rim(1, .2 * SIZE)];
  assert.deepEqual(cuts.map(points => inside(objects, points)), [0, 0], 'four quarters in place: no welt');
  const quarter = await bakes.bake([ball]);
  assert.deepEqual(cuts.map(points => inside(objects, points)), [0, 0], 'a quarter baked: points 1 mm outside the ball at each cut that lie inside the form');
  assert.equal(quarter.mesh.userData.sliceId, outer.userData.sliceId, 'the outer Slice\'s mark');
  assert.equal(quarter.mesh.userData.sliceFirst, undefined, 'the outer Slice\'s first piece is still there');
});

test('part of a piece baked takes no mark, so that it still blends with the rest of its piece, and its line says what it is no longer kept apart from', async () => {
  // Two balls sliced together: the new group is one piece and its other side the other. One ball of the first piece baked
  // alone: marked, it would join the other ball of its piece plainly, and their fillet would go.
  const left = sphere(-.6, 'Left'), right = sphere(.6, 'Right'), objects = [left, right], tools = page(objects);
  tools.cut(tools.pixel(.1, 2), tools.pixel(.1, -2));
  const piece = objects.find(object => object.name === 'Group');
  assert.ok(piece && objects.some(object => object.name === 'Group · other side'), tools.reports.at(-1));
  const bakes = bakery(printSized(objects));
  const part = await bakes.bake([left]);
  assert.equal(part.mesh.userData.sliceId, undefined, 'no mark');
  assert.ok(part.line.startsWith('Not kept apart from Group · other side: they blend where they meet · '), part.line);
});

test('a piece inside a group with a cutter of its own, baked, keeps the mark, and its line says it now blends with its other side', async () => {
  // The set of its pieces stands inside that group, and the baked piece lands outside it.
  const { objects, ball } = slicedBall(), bite = sphere(-3, 'Bite', .5), cup = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  cup.userData = { kind: 'null', shading: 'white', parentId: null }; cup.name = 'Cup';
  bite.userData.sdf = { ...bite.userData.sdf, operation: 'subtract', blend: 0 };
  for (const object of [...objects.filter(object => !parentOf(object, objects)), bite]) object.userData.parentId = cup.uuid;
  objects.push(cup, bite);
  const bakes = bakery(printSized(objects));
  const one = await bakes.bake([ball]);
  assert.equal(one.mesh.userData.sliceId, ball.userData.sliceId);
  assert.ok(one.line.startsWith('Not kept apart from Ball · other side: they blend where they meet · '), one.line);
});
