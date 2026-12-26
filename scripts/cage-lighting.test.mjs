import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { standInRenderer } from './display-sources.mjs';

// How a Cage's curves are lit. The display's crease rule (src/sdf-raymarch.ts surfaceGradient) reads a surface's slope
// a pixel wide wherever the form curves tighter than about seven of its grid's cells, and so lit a Cage there as flat
// tiles, one a cell, along the edge of every shade (the owner's tube, 24 December). A Cage is lit by the rule a
// converted mesh has for its Smooth shading tick (src/volume-shading.ts), without a tick, and by its six nearest
// readings alone. Its group's own program holds the rule, and so does every interpreter of an unbent group, a Cage in it
// or not: the one that drew the scene before the first Cage lights it so at once, with nothing more to compile, and
// stands in for each new program without a change of light.

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled } = await load('cage-volumes');
const { smoothLight } = await load('grid-shape');
const { sdfPreviewShapes, sdfSeed } = await load('sdf');
const { SHADE_READS_NEAREST, shadedGradientGLSL, shadedSlope, volumeShadeGLSL } = await load('volume-shading');
const { createRaymarchPreview, previewGroup, previewProgram, PREVIEW_VOLUMES, programKey, smoothSlots } = await load('sdf-raymarch');
const wasm = new WebAssembly.Instance(new WebAssembly.Module(generated('sphere.wasm'))).exports;
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
clearCageGrids(); setCageGridMaker(builder);

const white = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });
const cage = newCageMesh(cageForm('curl'), white, 'white'); cage.updateMatrixWorld();
assert.deepEqual(await cagesSettled([cage]), []);
const ball = new THREE.Mesh(sdfSeed(), white);
ball.userData = { kind: 'sdf-sphere', sdf: { operation: 'union', blend: .25 }, parentId: null }; ball.updateMatrixWorld();
/** A converted mesh, its Smooth shading ticked or not. */
const converted = ticked => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).toNonIndexed(), white);
  mesh.userData = { kind: 'sdf-volume', sdf: { operation: 'union', blend: 0 }, volume: { voxelSize: .05, bandVoxels: 4, ...(ticked ? { smoothShading: true } : {}) }, parentId: null };
  mesh.updateMatrixWorld(); return mesh;
};
/** The textures of a grid shape, as far as the shader's code asks of them. */
const textures = { near: null, far: null, nearOrigin: new THREE.Vector3(), nearSpacing: .05, nearCounts: new THREE.Vector3(8, 8, 8), farOrigin: new THREE.Vector3(), farSpacing: .1,
  farCounts: new THREE.Vector3(4, 4, 4), band: .2, threshold: .15, cap: 1, stride: 1 };
/** One shape's group as the display takes it, a new one each time as each frame makes it. */
const drawn = (mesh, objects = [mesh], held = textures) => { const [source] = sdfPreviewShapes(objects, new Set([mesh]), undefined, () => ({ ...held })); return previewGroup(source, previewProgram(wasm, source)); };
const holds = (slots, material) => material.fragmentShader.includes(shadedGradientGLSL(slots, 0, PREVIEW_VOLUMES)), CAGE = 1 << PREVIEW_VOLUMES, MESH = 1;
/** What an interpreter holds: a Cage's rule in every slot but those of `ticked` converted meshes, which have their own. */
const every = (ticked = 0) => ticked | (CAGE - 1 & ~ticked) << PREVIEW_VOLUMES;

/** The display with a renderer that compiles when the test says so (`ready`), its one box and the shadow of what it shows. */
function display(options) {
  const renderer = standInRenderer(), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), preview = createRaymarchPreview(scene, renderer, options);
  camera.position.set(0, 2, 8); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const show = what => { preview.show([what.isMesh ? drawn(what) : what], 1e-3); return scene.children.find(child => child.userData.gpuPreview).material; };
  const shadow = () => {
    renderer.drawn.length = 0;
    preview.drawShadow(renderer, camera, { cones: [{ direction: new THREE.Vector3(1, 1, 0).normalize(), radius: .07, light: 0, part: 1 }], strength: 1, floor: true, floorY: 0, shares: null, sharesVersion: 0,
      depth: null, depthSize: new THREE.Vector2(4, 4), unproject: new THREE.Vector4(1, 1, 0, 0), perspective: 1 });
    const [material] = renderer.drawn.filter(one => one.defines?.SHADOW_PASS !== undefined);
    return material;
  };
  return { renderer, preview, show, shadow };
}

test('a Cage\'s curves are lit smoothly, always; a converted mesh\'s by its Smooth shading tick', () => {
  assert.deepEqual([cage, converted(true), converted(false), ball].map(smoothLight), ['nearest', true, false, false]);
  const groups = [cage, converted(true), converted(false)].map(mesh => drawn(mesh));
  // (Its second size says so to the shader, and the rule is part of its group's program: keys of their own.)
  assert.deepEqual(groups.map(smoothSlots), [CAGE, MESH, 0]); assert.deepEqual(groups.map(group => group.sizes[1]), [2, 1, 0]);
  assert.equal(new Set(groups.map(programKey)).size, 3);
});

// Exact distances to a form at a random place and turn, at the nodes of a texture, as a Cage's grid holds them.
let seed = 20261224;
const random = () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
const SIZE = 20, spread = () => random() + random() + random() - 1.5;
const turned = () => new THREE.Matrix4().compose(new THREE.Vector3(SIZE / 2 + random(), SIZE / 2 + random(), SIZE / 2 + random()),
  new THREE.Quaternion(spread(), spread(), spread(), spread()).normalize(), new THREE.Vector3(1, 1, 1));
function held(distance, frame) {
  const values = new Float32Array(SIZE ** 3), back = frame.clone().invert(), at = new THREE.Vector3();
  for (let k = 0, n = 0; k < SIZE; k++) for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++, n++) values[n] = distance(at.set(i, j, k).applyMatrix4(back));
  return { origin: [0, 0, 0], spacing: 1, counts: [SIZE, SIZE, SIZE], band: 1, values, channels: 1 };
}
/** The form's value at a point, as the shader finds it: its distances joined by straight lines. */
function valueAt({ values }, q) {
  const [i, j, k] = q.map(Math.floor), [u, v, w] = [q[0] - i, q[1] - j, q[2] - k], at = (a, b, c) => values[((k + c) * SIZE + j + b) * SIZE + i + a];
  const row = (b, c) => at(0, b, c) * (1 - u) + at(1, b, c) * u;
  return (row(0, 0) * (1 - v) + row(1, 0) * v) * (1 - w) + (row(0, 1) * (1 - v) + row(1, 1) * v) * w;
}
/** The slope a pixel wide, a tenth of a cell: what the crease rule goes back to. */
const narrow = (near, q) => ({ slope: [0, 1, 2].map(a => valueAt(near, q.map((v, b) => b === a ? v + .1 : v)) - valueAt(near, q.map((v, b) => b === a ? v - .1 : v))) });
const RULES = { nearest: (near, q) => shadedSlope(near, q, valueAt(near, q), true), all: (near, q) => shadedSlope(near, q, valueAt(near, q)), narrow };
const between = (slope, normal) => 180 / Math.PI * new THREE.Vector3(...slope).angleTo(normal);
/** Each rule's angle off the true normal that 95 points in 100 lie within, over `points` of [near, point, normal]. */
const off = points => Object.fromEntries(Object.entries(RULES).map(([name, rule]) => [name, points.map(([near, q, normal]) => between(rule(near, q).slope, normal)).sort((a, b) => a - b)[Math.floor(points.length * .95)]]));

// (Seen failing with the readings a quarter of a cell and a whole cell away in place of half, and with all fourteen; the
// next test, on the shader's text, with all fourteen there.)
test('by its six nearest readings a Cage\'s light follows its curves more truly than by all fourteen, in even steps, and keeps a crisp edge\'s faces flat up to two cells from it', () => {
  // A round bar of `radius` cells: points all round it, and the turn of the light from each point to the next, a fiftieth of a cell on.
  for (const [radius, nearest, all] of [[1.5, 2.2, 3.5], [3, .6, 1.2], [6, .2, .3]]) {
    const points = [], steps = { nearest: 0, narrow: 0 }, turn = 180 / Math.PI / 50 / radius;
    for (let n = 0; n < 24; n++) {
      const frame = turned(), near = held(p => Math.hypot(p.x, p.y) - radius, frame), start = random() * 2 * Math.PI, last = {};
      for (let s = 0; s < 120; s++) {
        const a = start + s / 50 / radius, normal = new THREE.Vector3(Math.cos(a), Math.sin(a), 0), q = normal.clone().multiplyScalar(radius).applyMatrix4(frame).toArray();
        normal.transformDirection(frame); points.push([near, q, normal]);
        for (const name of ['nearest', 'narrow']) {
          const light = new THREE.Vector3(...RULES[name](near, q).slope).normalize();
          if (last[name]) steps[name] = Math.max(steps[name], 180 / Math.PI * light.angleTo(last[name]));
          last[name] = light;
        }
      }
    }
    const found = off(points);
    assert.ok(found.nearest < nearest && found.all > all, `a bar of ${radius} cells: ${JSON.stringify(found)}`);
    // (Within a cell the pixel-wide slope hardly turns, and from one cell to the next it jumps: the tiles.)
    assert.ok(steps.nearest < 1.6 * turn && steps.narrow > 4 * turn, `the light's longest steps on a bar of ${radius} cells, whose own turn is ${turn}: ${JSON.stringify(steps)}`);
  }
  // Two flat faces meeting at a crisp edge, 90 degrees outward: points of one face, 1.5 to 2 cells from the edge and 2 to 3.
  const bands = [[1.5, 2], [2, 3]].map(([low, high]) => {
    const points = [];
    for (let n = 0; n < 40; n++) {
      const frame = turned(), near = held(p => p.x <= 0 || p.y <= 0 ? Math.max(p.x, p.y) : Math.hypot(p.x, p.y), frame);
      for (let s = 0; s < 40; s++) points.push([near, new THREE.Vector3(-low - random() * (high - low), 0, random() * 4 - 2).applyMatrix4(frame).toArray(), new THREE.Vector3(0, 1, 0).transformDirection(frame)]);
    }
    return off(points);
  });
  assert.ok(bands[0].nearest < 1.6 && bands[0].all > 3, `beside a crisp edge: ${JSON.stringify(bands[0])}`);
  assert.ok(bands[1].nearest < .01 && bands[1].all > 1.2, `further from it: ${JSON.stringify(bands[1])}`);
});

test('the shader reads the near texture as that rule does: once at the point and six times half a texel away, and nothing else', () => {
  const code = volumeShadeGLSL(0, false, true), whole = volumeShadeGLSL(0, false);
  assert.equal(code.match(/volumeNearAt0\(/g).length, 4, 'its definition, the point, and the two readings of a loop of three');
  assert.match(code, /for \(int a = 0; a < 3; a\+\+\) \{[^}]*volumeNearAt0\(c - e\)[^}]*volumeNearAt0\(c \+ e\)/);
  assert.match(code, /slope = \(high - low\) \* volumeRange0\.x \/ near\.w;/); assert.equal(SHADE_READS_NEAREST, 7);
  // Up to there it is the converted meshes' rule, to the letter.
  assert.ok(whole.startsWith(code.slice(0, code.indexOf('slope = ')).trimEnd()));
  // In a group of both, each slot has its own.
  const both = shadedGradientGLSL(MESH | CAGE << 1, 0, PREVIEW_VOLUMES);
  assert.ok(both.includes(whole) && both.includes(volumeShadeGLSL(1, false, true)) && !both.includes('volumeShade2('));
  assert.match(both, /took = volumeShade0\([\s\S]*took = volumeShade1\(/);
});

// (These seen failing on the wrong versions: no rule in the interpreter, or none in the larger one; one with the rule made
// for the first Cage, in place of the one that drew the scene; the rule left out of the Cage's own program, or out of a
// ticked mesh's stand-in; the shadow's interpreter with the rule in it, made either way; the rule asked for once in the
// picture and once more for a render's normals.)
test('the first Cage waits for no other interpreter: the one that drew the scene lights it by the rule, and casts its shadow, until its own program is ready with the rule', async () => {
  const { renderer, preview, show, shadow } = display({});
  try {
    const interpreter = show(ball), itsShadow = shadow();
    assert.equal(interpreter.defines.ESPER_SDF_COMPILED, undefined, 'the interpreter while the ball\'s own program compiles');
    assert.equal(show(cage), interpreter, 'the same one draws the Cage: nothing to compile before the frame');
    assert.ok(holds(every(), interpreter), 'and lights it by the rule, whichever slot it has: no tiles until its own program is ready, nor at its group\'s next one');
    assert.doesNotMatch(itsShadow.fragmentShader, /volumeShade/);
    assert.equal(interpreter.fragmentShader.match(/shadedGradient\(/g).length, 2, 'the rule\'s definition, and one place that asks for it: a second one is one more copy of it, and of the field, for everyone\'s first wait');
    assert.equal(shadow().fragmentShader, itsShadow.fragmentShader, 'the same code casts its shadow, so the same program');
    assert.ok(renderer.compiled.length > 0 && renderer.compiled.every(material => material.defines.ESPER_SDF_COMPILED !== undefined), 'all that is compiled, behind the frames, is groups\' own programs');
    // Its own program ready, and its shadow's not yet: that same code still casts it.
    renderer.ready = material => material.defines.SHADOW_PASS === undefined;
    const own = show(cage);
    assert.notEqual(own.defines.ESPER_SDF_COMPILED, undefined); assert.ok(holds(CAGE, own), 'its own program lights it by the rule');
    assert.equal(shadow().fragmentShader, itsShadow.fragmentShader);
    renderer.ready = () => true;
    assert.notEqual(shadow().defines.ESPER_SDF_COMPILED, undefined);
    assert.ok(!show(ball).fragmentShader.includes('shadedGradient(vec3 p'));
  } finally { preview.dispose(); }
});

// (A bent group's shader is at the edge of what software WebGL compiles: no line more. The light's rule stands aside
// under a bend, so that a tick there changes nothing, and is not worth a wait: it brought the rule along unused, and
// with it a shader to compile, seconds of it. Seen failing so, and with a Cage's rule in every bent interpreter that is
// not the plain one.)
test('in a group a Field bends, a Cage and a ticked mesh are lit as before, by the shader it always had', () => {
  // (A lattice about it, one of its points moved.)
  const [group, lattice] = [0, 1].map(() => new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())), offsets = Array(81).fill(0), bent = newCageMesh(cageForm('curl'), white, 'white');
  offsets[13 * 3 + 1] = .2; group.userData = { kind: 'null', parentId: null }; lattice.userData = { kind: 'lattice', parentId: group.uuid, lattice: { targets: null, offsets } };
  lattice.scale.set(8, 8, 8); lattice.updateMatrixWorld(); bent.userData.parentId = group.uuid; bent.updateMatrixWorld();
  const make = () => drawn(bent, [group, bent, lattice]), { renderer, preview, show } = display({});
  try {
    assert.equal(smoothSlots(make()), CAGE); assert.equal(make().deformers.count, 1);
    for (const compiled of [false, true]) {
      renderer.ready = () => compiled;
      const material = show(make());
      assert.notEqual(material.defines.WARPED, undefined); assert.equal(material.defines.ESPER_SDF_COMPILED !== undefined, compiled);
      assert.equal(material.userData.smooth, undefined); assert.doesNotMatch(material.fragmentShader, /volumeShade/);
      const mesh = converted(true); mesh.userData.parentId = group.uuid;
      const ticked = show(drawn(mesh, [group, mesh, lattice]));
      assert.notEqual(ticked.defines.WARPED, undefined); assert.equal(ticked.userData.smooth, undefined); assert.doesNotMatch(ticked.fragmentShader, /volumeShade/);
      const plain = converted(false); plain.userData.parentId = group.uuid;
      assert.equal(show(drawn(plain, [group, plain, lattice])).fragmentShader, ticked.fragmentShader, 'the tick compiles nothing there');
      // (With Crisp edges, or a texture widened for a wide blend, the interpreter is one of its own: neither does that hold it.)
      const crisp = show(drawn(mesh, [group, mesh, lattice], { ...textures, crisp: true }));
      assert.equal(crisp.userData.crisp, 1); assert.notEqual(crisp.defines.WARPED, undefined); assert.doesNotMatch(crisp.fragmentShader, /volumeShade/);
    }
  } finally { preview.dispose(); }
});

test('where a Cage has no program of its own to wait for, the interpreter lights it by the rule; so does the larger one of a group of many shapes; a converted mesh\'s stand-in holds its tick\'s rule as it did', () => {
  // The general shader (Settings, Troubleshooting), and a program that does not link.
  const general = display({ compiled: () => false });
  try { const material = general.show(cage); assert.equal(material.defines.ESPER_SDF_COMPILED, undefined); assert.ok(holds(every(), material)); } finally { general.preview.dispose(); }
  const failing = display({}), warn = console.warn;
  failing.renderer.ready = () => true; failing.renderer.links = () => false; console.warn = () => {};
  try { for (const frame of [1, 2]) { const material = failing.show(cage); assert.equal(material.defines.ESPER_SDF_COMPILED, undefined); assert.ok(holds(every(), material), `frame ${frame}`); } } finally { console.warn = warn; failing.preview.dispose(); }
  const many = display({}), balls = Array.from({ length: 20 }, (_, n) => { const mesh = ball.clone(); mesh.userData = structuredClone(ball.userData); mesh.position.set(n / 4 - 2, 0, 0); mesh.updateMatrixWorld(); return mesh; });
  try {
    const [source] = sdfPreviewShapes([cage, ...balls], new Set([cage, ...balls]), undefined, () => ({ ...textures })), group = previewGroup(source, previewProgram(wasm, source), undefined, true, true);
    assert.equal(group.large, true); assert.ok(holds(every(), many.show(group)));
  } finally { many.preview.dispose(); }
  const waiting = display({});
  try {
    const material = waiting.show(converted(true));
    assert.equal(material.defines.ESPER_SDF_COMPILED, undefined); assert.ok(holds(every(MESH), material), 'a ticked mesh\'s lighting does not go back and forth as its group changes');
  } finally { waiting.preview.dispose(); }
});
