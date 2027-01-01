// Forms that Fields and Lattices bend, and what a cut drawn across them is to leave: for the tests of cuts on pulled
// forms (cut-bent.test.mjs, cut-bent-groups.test.mjs, cut-carried.test.mjs). The scenes are laid out small, a ball 1 across
// the middle, as the kit of the cut tools draws them (slice-kit.mjs).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { sphere, field, lattice, group, wasm, isSDF, sdfJobObjects, volumeFieldAt, createVolumeKernel } from './slice-kit.mjs';

const { sdfFormParts } = await load('sdf');
const { createLocatorGeometry } = await load('locator');
const { fieldGeometry } = await load('field');
const { parentOf } = await load('hierarchy');

export const named = (objects, name) => objects.find(object => object.name === name);
export const cutterOf = objects => objects.find(object => isSDF(object) && object.userData.sdf.operation === 'subtract');
/** A Field as a soft pull leaves one (main-tools.ts softField): of a ball `radius` wide about `at`, its middle moved by `move`. */
export function pull(parent, targets, { at = [0, 1, 0], move = [0, 1.4, 0], radius = 1.2, name = 'Soft move 1' } = {}) {
  const bend = field(targets, parent); bend.geometry = createLocatorGeometry();
  bend.userData.field = { radius, strength: 1, translation: move, rotation: [0, 0, 0], scale: [1, 1, 1], flow: true };
  bend.position.set(...at); bend.updateMatrixWorld(); bend.name = name; return bend;
}
/** A soft pull as the page makes one of the shapes `chosen`: several are taken together first (main-arrange.ts gatherSelection, which
 * `scene`, a group-kit.mjs scenePage of the same objects, runs as it is), and the Field it leaves goes beneath what they were taken
 * into. The Field; what it names, where it bends only some of what stands there; and what the footer adds. */
export function pulls(scene, objects, chosen, options) {
  let owner = chosen[0], only = null, said = '';
  if (chosen.length > 1) {
    scene.select(chosen); const taken = scene.gather(); assert.ok(!('refused' in taken), taken.refused);
    ({ only, said } = taken); [owner] = scene.selected();
  }
  const bend = pull(owner, only, { name: `Soft move ${objects.filter(object => object.userData.kind === 'field').length + 1}`, ...options }); objects.push(bend);
  if (chosen.length > 1) scene.done();
  return { bend, owner, only, said };
}
/** What main-tools.ts tells a soft spot of a Field it left beneath `owner`: whether the next nudge may still join it. */
export function mayJoin(objects, field, owner) {
  const source = readFileSync(new URL('../src/main-tools.ts', import.meta.url), 'utf8'), from = source.indexOf('      last: (field, owner) =>'), to = source.indexOf('\n    } }));', from);
  assert.ok(from > 0 && to > from, 'main-tools.ts holds what a nudge may join');
  const text = ts.transpile(`x = {${source.slice(from, to)}}`, { target: ts.ScriptTarget.ES2022 }).replace(/^x = \{|\};?\s*$/g, '');
  return new Function('objects', 'parentOf', `return ({ ${text} }).last;`)(objects, parentOf)(field, owner);
}
/** A ball drawn out upwards, to a height of 2.4 (it is 1 across the middle), by each thing that can bend it. (`drawn`: how
 * the bent ball lies, where the form's own distances do not tell: a Lattice that bends all of a form alike bends its
 * finished surface.) */
export const BENT = {
  'a Field beneath it, as a pull leaves one': () => { const ball = sphere(0, 'Ball'); return { ball, objects: [ball, pull(ball, null)] }; },
  'a Field beside it that names it': () => { const ball = sphere(0, 'Ball'); return { ball, objects: [ball, pull(null, [ball])] }; },
  'a Field beneath its group': () => { const ball = sphere(0, 'Ball'), set = group('Set', [ball]); return { ball, objects: [set, ball, pull(set, null)] }; },
  // (Every point of its cage lifted: the ball stands 1.2 higher than at rest.)
  'a Lattice beneath it': () => { const ball = sphere(0, 'Ball'); return { ball, objects: [ball, lattice(null, ball, [0, 1.2, 0])], drawn: (x, y, z) => Math.hypot(x, y - 1.2, z) - 1 }; },
};
/** Each cut tool across what is drawn out, and what it is to take off: how far within the cutter a point lies (outside, less than 0). */
export const CUTS = {
  Line: { draw: tools => tools.cut(tools.pixel(-3, 1.7), tools.pixel(3, 1.7)), within: (x, y) => y - 1.7 },
  Circle: { draw: tools => tools.circle(tools.pixel(0, 1.9), 40), within: (x, y) => .4 - Math.hypot(x, y - 1.9) },
  Polygon: { draw: tools => tools.polygon([tools.pixel(-.7, 1.6), tools.pixel(.7, 1.6), tools.pixel(0, 2.65)]),
    within: (x, y) => Math.min(y - 1.6, ...[-1, 1].map(side => (1.05 * (.7 - side * x) - .7 * (y - 1.6)) / Math.hypot(1.05, .7))) },
};

// The form as the helper workers work it out for an export (volume.ts volumeFieldAt), at points spread evenly through a
// box (the R3 sequence), of all in the scene or of `shown` alone. Each time with a volume kernel of its own.
const kernel = new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
export function form(objects, samples, shown = objects) {
  for (const mesh of objects) mesh.updateMatrixWorld(true);
  const models = sdfFormParts(objects).filter(mesh => isSDF(mesh) && shown.includes(mesh));
  return volumeFieldAt(wasm, createVolumeKernel(new WebAssembly.Instance(kernel).exports),
    { objects: sdfJobObjects(models, objects), settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export' }, samples, 0);
}
export function spread(n, min, max) {
  const g = 1.2207440845519782, steps = [1 / g, 1 / g ** 2, 1 / g ** 3], samples = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) for (let axis = 0; axis < 3; axis++) samples[k * 3 + axis] = Math.fround(min[axis] + ((.5 + steps[axis] * (k + 1)) % 1) * (max[axis] - min[axis]));
  return samples;
}
export const ABOUT = spread(3000, [-1, .4, -1], [1, 2.6, 1]);
export const each = (samples, tell) => Float32Array.from({ length: samples.length / 3 }, (_, k) => tell(...samples.subarray(k * 3, k * 3 + 3)));
/** Whether `after` is `before` where `kept` says so and nothing elsewhere. Points nearer than this to a face tell nothing. */
export const NEAR = .05;
export function judge(before, after, samples, kept, message) {
  let taken = 0, left = 0, wrong = [];
  for (let k = 0; k < before.length; k++) {
    const [x, y, z] = samples.subarray(k * 3, k * 3 + 3), into = kept(x, y, z);
    if (Math.abs(before[k]) < NEAR || Math.abs(into) < NEAR) continue;
    const should = before[k] < 0 && into > 0;
    if (before[k] < 0) if (should) left++; else taken++;
    if (after[k] < 0 !== should) wrong.push([x, y, z].map(value => value.toFixed(2)).join(' '));
  }
  assert.ok(taken >= 15 && left >= 15, `${message}: the samples tell of both sides (${taken} taken off, ${left} left)`);
  assert.equal(wrong.length, 0, `${message}: ${wrong.length} samples are not as the cut was drawn, the first at ${wrong[0]}`);
}
/** Where `bend` carries each of `points` (x, y, z after each other). */
export function carried(points, bend) {
  bend.updateMatrixWorld(true);
  return new Float32Array(fieldGeometry(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(Float32Array.from(points), 3)),
    bend.matrixWorld.clone().invert(), bend.userData.field).getAttribute('position').array);
}
