import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { asCompiled, programName, standInRenderer, standInTimer } from './display-sources.mjs';

// How a Cage's curves are lit. The display's crease rule (src/sdf-raymarch.ts surfaceGradient) reads a surface's slope
// a pixel wide wherever the form curves tighter than about seven of its grid's cells, and so lit a Cage there as flat
// tiles, one a cell, along the edge of every shade (the owner's tube, 24 December). A Cage is lit by the rule a
// converted mesh has for its Smooth shading tick (src/volume-shading.ts), without a tick, and by its six nearest
// readings alone. Its group's own program holds the rule, and so does the general program of unbent groups, which is
// told by each shape whether to use it: the one that drew the scene before the first Cage lights it so at once, with
// nothing more to compile, and stands in for each new program without a change of light.

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled } = await load('cage-volumes');
const { smoothLight } = await load('grid-shape');
const { sdfPreviewShapes, sdfSeed } = await load('sdf');
const { SHADE_READS_NEAREST, litSlopeGLSL, shadedGradientGLSL, shadedSlope, volumeShadeGLSL } = await load('volume-shading');
const { createRaymarchPreview, previewGroup, previewProgram, PREVIEW_VOLUMES_MORE, programKey, smoothSlots } = await load('sdf-raymarch');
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
const holds = (slots, material) => material.fragmentShader.includes(shadedGradientGLSL(slots, 0)), CAGE = 1 << PREVIEW_VOLUMES_MORE, MESH = 1;
/** What the graphics card's compiler reads of a program; and whether the general program's rule, for any grid in any slot, is in it. */
const read = material => asCompiled(material.fragmentShader, material.defines), holdsAll = material => read(material).includes(asCompiled(litSlopeGLSL('told', 0), material.defines));

/** The display with a renderer that compiles when the test says so (`ready`), its one box and the shadow of what it shows.
 * `pass`: the time between frames, in which programs are asked for and looked at. */
function display(options) {
  const { later, now, pass } = standInTimer(), renderer = standInRenderer(), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), preview = createRaymarchPreview(scene, renderer, { later, now, ...options });
  camera.position.set(0, 2, 8); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const show = what => { preview.show([what.isMesh ? drawn(what) : what], 1e-3); return scene.children.find(child => child.userData.gpuPreview).material; };
  const shadow = () => {
    renderer.drawn.length = 0;
    preview.drawShadow(renderer, camera, { cones: [{ direction: new THREE.Vector3(1, 1, 0).normalize(), radius: .07, light: 0, part: 1 }], strength: 1, floor: true, floorY: 0, shares: null, sharesVersion: 0,
      depth: null, depthSize: new THREE.Vector2(4, 4), unproject: new THREE.Vector4(1, 1, 0, 0), perspective: 1 });
    const [material] = renderer.drawn.filter(one => one.defines?.SHADOW_PASS !== undefined);
    return material;
  };
  return { renderer, preview, show, shadow, pass };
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
  const both = shadedGradientGLSL(MESH | CAGE << 1, 0);
  assert.ok(both.includes(whole) && both.includes(volumeShadeGLSL(1, false, true)) && !both.includes('volumeShade2('));
  assert.match(both, /took = volumeShade0\([\s\S]*took = volumeShade1\(/);
});

// (These seen failing on the wrong versions: no rule in the general program, or none in the larger one; one with the rule
// made for the first Cage, in place of the one that drew the scene; the rule left out of the Cage's own program; the
// shape not telling the general program how it is lit; the shadow's program with the rule in it; the rule asked for in
// two places, or its share of the light mixed in nowhere; the general program's shadow let go of before the Cage's own is built.)
test('the first Cage waits for no other program: the general one that drew the scene lights it by the rule, and casts its shadow, until its own are built, with the rule', () => {
  const { renderer, preview, show, shadow, pass } = display({}), own = material => programName(material).startsWith('own');
  try {
    renderer.ready = material => !own(material);
    const general = show(ball), itsShadow = shadow(); pass({ ms: 1000 });
    assert.deepEqual([general, itsShadow].map(programName), ['general', 'general SHADOW_PASS'], 'while the ball\'s own go on compiling');
    const before = renderer.compiled.length;
    assert.equal(show(cage), general, 'the same one draws the Cage: nothing to build before the frame'); assert.equal(shadow(), itsShadow);
    assert.ok(holdsAll(general), 'and lights it by the rule, whichever slot it has: no tiles until its own program is built, nor at its group\'s next one');
    assert.equal(general.uniforms.sizes.value[1], 2, 'told that it is lit as a Cage');
    assert.equal(read(general).match(/\blitSlope\(/g).length, 2, 'the rule\'s definition, and one place that asks for it');
    assert.match(read(general), /took = litSlope\(point, value, lit\);\s*if \(took > 0\.9999\) \{ gradient = lit; told = true; \}/); assert.match(read(general), /gradient = mix\(gradient, lit, took\);/);
    assert.doesNotMatch(read(itsShadow), /volumeShade/);
    pass({ ms: 1000 }); assert.ok(renderer.compiled.slice(before).every(own), 'all that is compiled for it are its group\'s own programs');
    // Its own program built, and its shadow's not yet: the general one goes on casting it.
    renderer.ready = material => programName(material) !== 'own SHADOW_PASS'; pass({ ms: 1000 });
    const its = show(cage);
    assert.equal(programName(its), 'own'); assert.ok(holds(CAGE, its), 'its own program lights it by the rule');
    assert.equal(shadow(), itsShadow); pass({ ms: 1000 }); assert.equal(shadow(), itsShadow, 'nor while its shadow\'s own is on its way');
    renderer.ready = () => true; pass({ ms: 1000 });
    assert.equal(programName(shadow()), 'own SHADOW_PASS');
    assert.equal(show(ball), general); pass({ ms: 1000 });
    const balls = show(ball); assert.equal(programName(balls), 'own'); assert.doesNotMatch(balls.fragmentShader, /shadedGradient\(vec3 p/);
  } finally { preview.dispose(); }
});

// (Under a bend the light's rule stands aside, so that a tick there changes nothing, and is not worth a program of its
// own: it brought the rule along unused, and with it seconds of building. Seen failing so, and with the rule in the
// bent general program.)
test('in a group a Field bends, a Cage and a ticked mesh are lit by the crease rule, and a tick makes no new program', () => {
  // (A lattice about it, one of its points moved.)
  const [group, lattice] = [0, 1].map(() => new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())), offsets = Array(81).fill(0), bent = newCageMesh(cageForm('curl'), white, 'white');
  offsets[13 * 3 + 1] = .2; group.userData = { kind: 'null', parentId: null }; lattice.userData = { kind: 'lattice', parentId: group.uuid, lattice: { targets: null, offsets } };
  lattice.scale.set(8, 8, 8); lattice.updateMatrixWorld(); bent.userData.parentId = group.uuid; bent.updateMatrixWorld();
  const make = () => drawn(bent, [group, bent, lattice]), { renderer, preview, show: frame, pass } = display({});
  // (A frame, the time after it, and the next one: with its own program, if that is built.)
  const show = what => { frame(what); pass({ ms: 1000 }); return frame(what); };
  try {
    assert.equal(smoothSlots(make()), CAGE); assert.equal(make().deformers.count, 1);
    for (const whose of ['general', 'own']) {
      renderer.ready = material => whose === 'own' || programName(material).startsWith('general');
      const its = show(make());
      assert.equal(programName(its), `${whose} bent`); assert.doesNotMatch(read(its), /volumeShade|litSlope/);
      const mesh = converted(true); mesh.userData.parentId = group.uuid;
      const ticked = show(drawn(mesh, [group, mesh, lattice]));
      assert.equal(programName(ticked), `${whose} bent`); assert.doesNotMatch(read(ticked), /volumeShade|litSlope/);
      const plain = converted(false); plain.userData.parentId = group.uuid;
      assert.equal(show(drawn(plain, [group, plain, lattice])).fragmentShader, ticked.fragmentShader, 'the tick makes no other text');
      // (Read with Crisp edges its own is another: neither does that hold it.)
      const crisp = show(drawn(mesh, [group, mesh, lattice], { ...textures, crisp: true }));
      assert.equal(programName(crisp), `${whose} bent`); assert.doesNotMatch(read(crisp), /volumeShade|litSlope/);
      assert.equal(crisp.fragmentShader === ticked.fragmentShader, whose === 'general'); assert.equal(crisp.uniforms.sizes.value[2], 1, 'the general one is told');
    }
  } finally { preview.dispose(); }
});

test('where a Cage has no program of its own to wait for, the general one lights it by the rule; so does the larger one of a group of many shapes; a converted mesh\'s tick is told to it', () => {
  // The general program alone (Settings, Troubleshooting), and a program that does not link.
  const general = display({ compiled: () => false });
  try { for (let frame = 0; frame < 2; frame++) { const material = general.show(cage); general.renderer.ready = () => true; general.pass(); assert.equal(programName(material), 'general'); assert.ok(holdsAll(material)); } } finally { general.preview.dispose(); }
  const failing = display({}), warn = console.warn, isOwn = material => programName(material).startsWith('own');
  failing.renderer.ready = () => true; failing.renderer.links = material => !isOwn(material); console.warn = () => {};
  try {
    for (const frame of [1, 2, 3]) { const material = failing.show(cage); assert.equal(programName(material), 'general', `frame ${frame}`); assert.ok(holdsAll(material)); failing.pass(); }
    assert.equal(failing.renderer.compiled.filter(isOwn).length, 1, 'tried, once');
  } finally { console.warn = warn; failing.preview.dispose(); }
  const many = display({}), balls = Array.from({ length: 20 }, (_, n) => { const mesh = ball.clone(); mesh.userData = structuredClone(ball.userData); mesh.position.set(n / 4 - 2, 0, 0); mesh.updateMatrixWorld(); return mesh; });
  try {
    const [source] = sdfPreviewShapes([cage, ...balls], new Set([cage, ...balls]), undefined, () => ({ ...textures, far: new THREE.Data3DTexture(new Uint16Array(64), 4, 4, 4) })), group = previewGroup(source, previewProgram(wasm, source), undefined, true, true);
    assert.equal(group.large, true); const material = many.show(group); assert.equal(programName(material), 'general large'); assert.ok(holdsAll(material));
  } finally { many.preview.dispose(); }
  const waiting = display({});
  try {
    const material = waiting.show(converted(false)); assert.equal(material.uniforms.sizes.value[1], 0);
    assert.equal(waiting.show(converted(true)), material); assert.equal(material.uniforms.sizes.value[1], 1, 'a ticked mesh\'s lighting does not go back and forth as its group changes');
    assert.ok(holdsAll(material));
  } finally { waiting.preview.dispose(); }
});
