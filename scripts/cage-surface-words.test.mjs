import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { sphere, isSDF, normalizeSDF, converted } from './slice-kit.mjs';
import { exportedOnPage, helperRunner } from './export-page-kit.mjs';
import { bakery } from './bake-kit.mjs';

// Plain words where a Cage's surface cannot be meshed (the lead's pick 7, stage 1c's fourth round). A Cage's grid comes
// with the surface the lab's mesher made of it, which the volume kernel reads as a closed surface where it needs the
// Cage's exact distances (rust/src/volume.rs read_mesh). Where it could not, Export STL said "Unable to export: Volume:
// Mesh contains a degenerate triangle." (census pose 49 at Extra fine, where the lab's mesher made five triangles with no
// area) or "...: Volume: Mesh must be closed and consistently wound: each edge needs two opposite faces.", and a Slice,
// Mesh Master and the Hollower the same, Bake SDF worse ("the form's surface is not closed, so it has no inside to fill
// (a mirror or an array can leave it open)"): Mesh for a Cage, no shape named, no way out. Now such a stop names the
// Cage, at the level of the grid its surface came with, with a way out: "Cage 1's surface could not be made whole at
// Extra fine: choose another Detail for it, or move a point a little." Converted meshes and other shapes keep their words.
//
// The kernel's words name no shape, so the page reads the surfaces of the Cages a job sent as the kernel reads them,
// after such a stop (src/cage-surface.ts). That reading is held to the kernel's own on the Cages' real surfaces, whole and
// with faults planted in them; the faults the page meets here are planted the same way (a grid maker that hands on the
// engine's grid with its surface spoiled): the mesher's own are for the lab's mesher to mend.
//
// Run through the page's own Export STL (main-files.ts, scripts/export-page-kit.mjs), main-bake.ts's own Bake SDF and its
// host for Mesh Master and the Hollower (scripts/bake-kit.mjs), and main-create.ts's own Slice.
// Seen failing before the change: the kernel's words everywhere ("Unable to export: Volume: Mesh contains a degenerate
// triangle.", "Slice: Volume: ...", Mesh Master's and the Hollower's "Volume: ...", Bake SDF's "the form's surface is not
// closed ..."), and no reading of a surface.
// Wrong cures, each failing here: the Cage's words for any such stop of a job with a Cage in it (a converted mesh's fault
// said to be the Cage's); every Cage of the job named, not only those whose surfaces the kernel cannot read; the
// reading's area worked out in single precision (the sliver), or held to a small area rather than to none, or its checks
// made in another order (edges or volume before area); the words given only where the selection is exported (Export
// STL, Bake SDF and the panels share that meshing; a Slice said the kernel's); the level of the Cage's Detail rather than
// of the grid sent; and, of the panels' stop (main-bake.ts collectExport), a Cage taken as drawn said there too.
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh, setCageDetail } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageHelperTrouble, holdCageGrids } = await load('cage-volumes');
const { sliceSDFAsync, sliceRefusal, sliceTargets, sliceLeftOut, sliceCages } = await load('sdf-slice');
const { isObjectHidden, cagesComing, cagesAwaited, formsAwaited } = await load('object-visibility');
const { sdfAssemblies } = await load('sdf-scope');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');

const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
/** A Cage named `name` at `at` (millimetres), Blend 12 mm: the Rounded box unless `record` is given. (A Blend wider
 * than its grid's band has the mesher ask the kernel for its exact distances beyond the band, from its triangles, as a
 * cut's Blend reaching past it does: one of a few millimetres at Balanced, with nothing near it, is meshed from its grid
 * alone, its surface never read.) */
function cage(name, at = [0, 0, 0], record = cageForm('box')) {
  const mesh = newCageMesh(structuredClone(record), new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.parentId = null; mesh.userData.sdf.blend = 12; mesh.name = name; mesh.position.fromArray(at); mesh.updateMatrixWorld();
  return mesh;
}
/** Each Cage of `cages` made and drawn, as the page's next frame draws it once its grid has come. */
async function drawn(...cages) {
  await cagesSettled(cages);
  for (const mesh of cages) assert.ok(cageShown(mesh), `${mesh.name} drawn`);
}

// Faults planted in a surface (nine numbers a triangle), the surface otherwise as it was. A corner is every corner of
// the surface at the same place (as the kernel joins them: the same bits, -0 as 0).
function cornersAt(triangles, i) {
  const bits = new Uint32Array(triangles.buffer, triangles.byteOffset, triangles.length), of = at => triangles[at] === 0 ? 0 : bits[at];
  const [x, y, z] = [of(i), of(i + 1), of(i + 2)], found = [];
  for (let at = 0; at < triangles.length; at += 3) if (of(at) === x && of(at + 1) === y && of(at + 2) === z) found.push(at);
  return found;
}
/** `triangles` with the corner at `i` (where its x is) moved to `to`, wherever it is a corner. */
function moved(triangles, i, to) {
  const out = triangles.slice();
  for (const at of cornersAt(triangles, i)) out.set(to, at);
  return out;
}
/** A point moved onto its neighbour: triangle `n`'s first corner onto its second (the triangles along that edge have
 * no area; the surface is otherwise closed). */
const ontoNeighbour = (triangles, n = 0) => moved(triangles, n * 9, triangles.slice(n * 9 + 3, n * 9 + 6));
/** A point moved onto the line through two others: triangle `n`'s last corner to `t` of the way from its first to its
 * second, as near as single precision holds it (no area, or next to none). */
const ontoEdge = (triangles, n, t) => {
  const a = triangles.slice(n * 9, n * 9 + 3), b = triangles.slice(n * 9 + 3, n * 9 + 6);
  return moved(triangles, n * 9 + 6, a.map((value, k) => value + t * (b[k] - value)));
};
/** Triangle `n` turned over (its last two corners swapped): it runs its edges as its neighbours do. */
const turned = (triangles, n = 0) => {
  const out = triangles.slice();
  out.set(triangles.slice(n * 9 + 6, n * 9 + 9), n * 9 + 3); out.set(triangles.slice(n * 9 + 3, n * 9 + 6), n * 9 + 6);
  return out;
};
/** Triangle `n` taken out: a hole. */
const holed = (triangles, n = 0) => { const out = new Float32Array(triangles.length - 9); out.set(triangles.subarray(0, n * 9)); out.set(triangles.subarray(n * 9 + 9), n * 9); return out; };
/** Every point moved onto the plane z = 0. */
const flattened = triangles => triangles.map((value, i) => i % 3 === 2 ? 0 : value);

/** The cage engine's grids, with the surface of each that `which` picks spoiled by `spoil` (its grid as it was made). */
const spoiling = (which, spoil) => ({ async build(model, ...rest) {
  const built = await builder.build(model, ...rest);
  return which(model) ? { ...built, triangles: spoil(built.triangles) } : built;
} });
const surfaceSaid = (name, level) => `${name}'s surface could not be made whole at ${level}: choose another Detail for it, or move a point a little.`;

test('Export STL names a Cage whose surface cannot be made whole, at the level of its grid, with a way out', async () => {
  const wrong = [];
  for (const [spoil, how] of [[ontoNeighbour, 'a point moved onto its neighbour'], [turned, 'a triangle turned over'], [holed, 'a hole']]) {
    clearCageGrids(); setCageGridMaker(spoiling(() => true, spoil));
    const one = cage('Cage 1');
    await drawn(one);
    const { line, file } = await exportedOnPage([one]);
    if (line !== `Unable to export: ${surfaceSaid('Cage 1', 'Balanced')}` || file) wrong.push(`${how}: ${line}`);
    // At Extra fine, said so.
    if (spoil === ontoNeighbour) {
      setCageDetail(one, 'extra-fine');
      await drawn(one);
      const finer = await exportedOnPage([one]);
      if (finer.line !== `Unable to export: ${surfaceSaid('Cage 1', 'Extra fine')}`) wrong.push(`${how}, at Extra fine: ${finer.line}`);
    }
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

test('only the Cages whose surfaces cannot be made whole are named; a converted mesh keeps the kernel\'s words', async () => {
  // Cage 2's surface turned at a triangle, Cage 1's whole, the two in one form (one job of the mesher).
  const curl = JSON.stringify(cageForm('curl'));
  clearCageGrids(); setCageGridMaker(spoiling(model => JSON.stringify(model) === curl, turned));
  const one = cage('Cage 1'), two = cage('Cage 2', [30, 0, 0], cageForm('curl'));
  await drawn(one, two);
  assert.equal((await exportedOnPage([one, two])).line, `Unable to export: ${surfaceSaid('Cage 2', 'Balanced')}`);
  // Both turned: both named, the level once. (New Cages: one keeps the grid it shows, cagesSettled.)
  clearCageGrids(); setCageGridMaker(spoiling(() => true, turned));
  const three = cage('Cage 1'), four = cage('Cage 2', [30, 0, 0], cageForm('curl'));
  await drawn(three, four);
  assert.equal((await exportedOnPage([three, four])).line,
    'Unable to export: The surfaces of Cage 1 and Cage 2 could not be made whole at Balanced: choose another Detail for them, or move a point a little.');
  // A converted mesh (To SDF) whose surface has a triangle with no area, in one form with a Cage whose surface is whole:
  // the kernel's words, as before.
  clearCageGrids(); setCageGridMaker(builder);
  const ball = converted('Ball'), position = ball.geometry.getAttribute('position'), [first, second] = ball.geometry.index.array;
  position.setXYZ(second, position.getX(first), position.getY(first), position.getZ(first));
  ball.scale.setScalar(30); ball.updateMatrixWorld();
  const five = cage('Cage 1');
  await drawn(five);
  assert.equal((await exportedOnPage([five, ball])).line, 'Unable to export: Volume: Mesh contains a degenerate triangle.');
});

// The level said is that of the grid whose surface was sent, not the Cage's Detail: set to Extra fine as the cage helper
// stops, a Cage is still drawn, and exported, from its Balanced grid (the lead's pick 6).
test('a Cage still drawn from a grid at another level than its Detail is said at its grid\'s level', async () => {
  clearCageGrids(); setCageGridMaker(spoiling(() => true, ontoNeighbour));
  const one = cage('Cage 1');
  await drawn(one);
  setCageDetail(one, 'extra-fine');
  setCageGridMaker({ build: () => Promise.reject(cageHelperTrouble('The cage helper stopped.')) });
  assert.equal((await exportedOnPage([one])).line, `Unable to export: ${surfaceSaid('Cage 1', 'Balanced')}`);
});

test('Bake SDF, Mesh Master and the Hollower name a Cage whose surface cannot be made whole', async () => {
  const made = async () => {
    clearCageGrids(); setCageGridMaker(spoiling(() => true, ontoNeighbour));
    const one = cage('Cage 1');
    await drawn(one);
    return [one];
  };
  const said = surfaceSaid('Cage 1', 'Balanced'), wrong = [];
  const line = await bakery(await made()).command([]);
  if (line !== `Bake SDF · Nothing changed: ${said}`) wrong.push(`Bake SDF: ${line}`);
  for (const hollowing of [false, true]) {
    const why = await bakery(await made()).collect([], hollowing).then(() => 'collected', error => error.message);
    if (why !== said) wrong.push(`${hollowing ? 'the Hollower' : 'Mesh Master'}: ${why}`);
  }
  // Still drawn from its Balanced grid, set to Extra fine as the cage helper stops: named at Balanced, and nothing said of
  // it as drawn, for nothing was baked or meshed.
  const drawnBefore = async () => {
    const objects = await made();
    setCageDetail(objects[0], 'extra-fine');
    setCageGridMaker({ build: () => Promise.reject(cageHelperTrouble('The cage helper stopped.')) });
    return objects;
  };
  const before = await bakery(await drawnBefore()).command([]);
  if (before !== `Bake SDF · Nothing changed: ${said}`) wrong.push(`Bake SDF, drawn from an older grid: ${before}`);
  for (const hollowing of [false, true]) {
    const why = await bakery(await drawnBefore()).collect([], hollowing).then(() => 'collected', error => error.message);
    if (why !== said) wrong.push(`${hollowing ? 'the Hollower' : 'Mesh Master'}, drawn from an older grid: ${why}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// The Slice as the page runs it: main-create.ts's own cutSDF, its pieces meshed as the helper workers mesh them.
const createSource = readFileSync(new URL('../src/main-create.ts', import.meta.url), 'utf8');
const sliceJS = (() => {
  const start = createSource.indexOf('  async function cutSDF() {'), end = createSource.indexOf('  function addModifier(', start);
  assert.ok(start >= 0 && end > start, 'main-create.ts still has its Slice');
  return ts.transpileModule(createSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
})();
/** The Slice of `selected` (its cutter last), and the last line it said. */
async function sliced(objects, selected) {
  const lines = [];
  const cuttingSDFs = () => {
    const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
    return new Set(models.filter(mesh => (normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh)) && !isObjectHidden(mesh, objects)));
  };
  const scope = { isInteracting: () => false, getSelected: () => selected, isSDF, sliceRefusal, report: line => lines.push(line), workplane: { cancel() {} }, finishDrawing() {},
    sliceTargets, sliceLeftOut, sliceCages, cagesComing, cagesAwaited, formsAwaited, holdCageGrids, cuttingSDFs, objects, work: { slicing: false, baking: null }, setSceneBusy() {},
    sliceSDFAsync, sdf: { meshing: { resolution: 1, decimation: 0 } },
    sdfWorker: helperRunner, THREE, setWireDisplay() {}, arrivingWire: () => false, beginEdit() {}, selection: { select() {}, release() {} }, parentOf: () => null,
    isModifier: () => false, disposeSDFGuide() {}, letGo() {}, registerObject() {}, updateObjectCount() {}, modifiers: { update() {} }, commitEdit() {} };
  const cutSDF = new Function(...Object.keys(scope), `${sliceJS}\nreturn cutSDF;`)(...Object.values(scope));
  await cutSDF();
  return lines.at(-1);
}

test('a Slice names a Cage whose surface cannot be made whole', async () => {
  clearCageGrids(); setCageGridMaker(spoiling(() => true, ontoNeighbour));
  const one = cage('Cage 1'), cutter = sphere(40, 'Cutter', 30), objects = [one, cutter];
  await drawn(one);
  assert.equal(await sliced(objects, [one, cutter]), `Slice: ${surfaceSaid('Cage 1', 'Balanced')}`);
});

test('the words name two Cages at most, then how many more, and each level once', async () => {
  const { cageSurfaceSaid } = await load('cage-surface');
  assert.equal(cageSurfaceSaid([{ name: 'Cage 1', level: 'Fine' }]), surfaceSaid('Cage 1', 'Fine'));
  assert.equal(cageSurfaceSaid([{ name: 'Cage 1' }]), 'Cage 1\'s surface could not be made whole: choose another Detail for it, or move a point a little.');
  assert.equal(cageSurfaceSaid([{ name: 'Cage 1', level: 'Balanced' }, { name: 'Cage 2', level: 'Extra fine' }, { name: 'Cage 3', level: 'Balanced' }]),
    'The surfaces of Cage 1 and 2 more could not be made whole at Balanced and Extra fine: choose another Detail for them, or move a point a little.');
});

// The page's reading of a surface held to the kernel's: the surfaces the cage engine makes of the starting forms (at
// Balanced, and the Rounded box at Extra fine), whole and with faults planted, and a flat sheet with nothing inside; the
// kernel's verdict is that of its own conversion of each (rust/src/volume.rs read_mesh, through volume-kernel.ts).
test('the page reads a surface as the volume kernel reads it: the same words, or none, for every surface', async () => {
  const { surfaceUnread } = await load('cage-surface');
  const kernel = createVolumeKernel(await instantiateVolumeKernel(generated('sphere.wasm')));
  const READ = ['Mesh contains a non-finite coordinate.', 'Mesh contains a degenerate triangle.',
    'Mesh must be closed and consistently wound: each edge needs two opposite faces.', 'Mesh has no reliable enclosed volume.'];
  /** What the kernel says of `triangles` converted (at a coarse voxel: only its reading matters), in the words above;
   * null where it reads them; anything else as it said it. */
  const kernelSays = triangles => {
    let size = 0;
    for (let i = 0; i < triangles.length; i++) size = Math.max(size, Math.abs(triangles[i]));
    try { kernel.convert(triangles, { voxelSize: Math.max(size, 1) / 4, bandVoxels: 2, memoryLimitMB: 256 }); return null; }
    catch (error) { return READ.find(words => error.message === `Volume: ${words}`) ?? `other: ${error.message}`; }
  };
  const plants = [];
  // (The Rounded box at Extra fine, four times the triangles, with fewer points moved onto an edge.)
  const surfaces = [...['box', 'curl', 'handle', 'horns'].map(name => [name, builder.build(cageForm(name), 0, { factor: 1 }).triangles, 24]),
    ['box at Extra fine', builder.build(cageForm('box'), 0, { factor: 2 }).triangles, 6]];
  for (const [name, triangles, edges] of surfaces) {
    const count = triangles.length / 9, spread = k => Math.floor(count * k);
    plants.push([name, triangles], [`${name} flattened`, flattened(triangles)], [`${name} turned`, turned(triangles, spread(.5))], [`${name} holed`, holed(triangles, spread(.25))]);
    for (const k of [0, 1 / 3, 2 / 3]) plants.push([`${name} onto its neighbour at ${spread(k)}`, ontoNeighbour(triangles, spread(k))]);
    for (let j = 0; j < edges; j++) for (const t of [.5, 1 / 3]) plants.push([`${name} onto an edge at ${spread(j / edges)}, ${t}`, ontoEdge(triangles, spread(j / edges), t)]);
  }
  // (Two triangles back to back: closed, each edge run both ways, and nothing inside. Then the same as a sliver, its
  // area too small for single precision's sums, not for the kernel's.)
  plants.push(['a sheet', new Float32Array([0, 0, 0, 10, 0, 0, 3, 7, 1, 0, 0, 0, 3, 7, 1, 10, 0, 0])],
    ['a sliver', new Float32Array([0, 0, 0, 10, 0, 0, 3, 1e-25, 0, 0, 0, 0, 3, 1e-25, 0, 10, 0, 0])]);
  const disagree = [], verdicts = new Map();
  for (const [name, triangles] of plants) {
    const read = kernelSays(triangles), mirrored = surfaceUnread(triangles);
    verdicts.set(read, (verdicts.get(read) ?? 0) + 1);
    if (read !== mirrored) disagree.push(`${name}: the kernel says ${read}, the page ${mirrored}`);
  }
  assert.equal(disagree.length, 0, `${disagree.length} of ${plants.length} differ:\n${disagree.slice(0, 4).join('\n')}`);
  // (Each verdict met but the non-finite one, which the kernel's conversion refuses before it reads: the plants try the
  // reading, not only its agreement.)
  const met = [null, ...READ.slice(1)].map(words => verdicts.get(words) ?? 0);
  assert.ok(met.every(count => count > 0) && [...verdicts.keys()].every(words => !words?.startsWith('other')), JSON.stringify([...verdicts]));
});
