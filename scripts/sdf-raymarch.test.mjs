import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { withoutDefine } from './display-sources.mjs';

// What the GPU drag preview's shader is given (src/sdf-raymarch.ts): the
// records Rust reads, in the mesher's group order, and the program Rust makes
// of the group (rust/src/sdf.rs preview_program; its test checks it against
// the field point by point); and the groups it declines.
const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;
const { createRaymarchPreview, previewGroup, previewProgram, PREVIEW_SHAPES, PREVIEW_SHAPES_MORE, PREVIEW_VOLUMES, LARGE, previewRefusal } = await load('sdf-raymarch');
const { ANALYSIS_COLORS } = await load('surface-analysis');
const { setWireDisplay } = await load('wire-display');
const { sdfPreviewShapes, sdfSeed } = await load('sdf');
const { isGridShape } = await load('grid-shape');
const OPEN = 0, OPERAND = 1, CLOSE = 2, CUT = 3, CLOSE_CUT = 4;
const steps = program => Array.from({ length: program.length / 4 }, (_, i) => Array.from(program.slice(i * 4, i * 4 + 4)));

const white = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() }), gold = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });
function sdf(kind, { position = [0, 0, 0], scale = [1, 1, 1], operation = 'union', blend = .25, parent = null, extra = {}, material = white } = {}) {
  const mesh = new THREE.Mesh(sdfSeed(), material);
  mesh.userData = { kind: `sdf-${kind}`, sdf: { operation, blend, ...extra }, parentId: parent?.uuid ?? null };
  mesh.position.fromArray(position); mesh.scale.fromArray(scale); mesh.updateMatrixWorld();
  return mesh;
}
function locator(extra = {}) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: 'null', parentId: null, ...extra };
  return mesh;
}
const sources = (objects, moving = objects) => sdfPreviewShapes(objects, new Set(moving));
const drawn = (source, selection) => previewGroup(source, previewProgram(wasm, source), selection);

// Every model has its own copy of its material: copies that look the same
// (matcap and colour, all the shader reads) share a slot, so where their
// shapes blend nothing changes in the shader (a hairline appeared there on
// some GPUs); a different colour or matcap takes a slot of its own.
test('shapes whose materials look the same share a material slot; another colour or matcap takes its own', () => {
  const red = new THREE.MeshMatcapMaterial({ matcap: white.matcap, color: 0xc0503a });
  const a = sdf('cube', { material: red.clone() }), b = sdf('sphere', { position: [.9, 0, 0], material: red.clone() });
  const same = drawn(sources([a, b])[0]);
  assert.equal(same.materials.length, 1, 'one slot for two copies of one look');
  assert.deepEqual([same.extras[2] % 4, same.extras[6] % 4], [0, 0]);
  const tinted = red.clone(); tinted.color.set(0x3a50c0);
  const c = sdf('sphere', { position: [-.9, 0, 0], material: tinted });
  const mixed = drawn(sources([a, b, c])[0]);
  assert.equal(mixed.materials.length, 2, 'another colour: its own slot');
  const other = new THREE.MeshMatcapMaterial({ matcap: gold.matcap, color: 0xc0503a });
  const d = sdf('cone', { position: [0, .9, 0], material: other });
  assert.equal(drawn(sources([a, b, d])[0]).materials.length, 2, 'another matcap: its own slot');
});

test('a flat group: its solids fold in the mesher\'s order, then each operation, each shape with its own blend', () => {
  const cut = sdf('cylinder', { operation: 'subtract', blend: .1, scale: [.3, 2, .3] });
  const a = sdf('sphere', { blend: .2 }), b = sdf('cube', { position: [.8, 0, 0], blend: .4, material: gold });
  const keep = sdf('torus', { operation: 'intersect', blend: .05, scale: [3, 3, 3] }), c = sdf('cone', { position: [-.7, 0, 0], blend: .1 });
  const objects = [cut, a, b, keep, c], [source] = sources(objects);
  assert.equal(source.shapes.length, 5);
  const program = previewProgram(wasm, source), group = previewGroup(source, program, mesh => mesh === b ? 2 : mesh === a ? 1 : 0);
  const index = mesh => source.shapes.findIndex(shape => shape.mesh === mesh);
  const solids = source.shapes.filter(shape => shape.solid).map(shape => shape.mesh);
  assert.deepEqual(new Set(solids), new Set([a, b, c]));
  assert.deepEqual(steps(program), [[OPEN, 0, 0, 0], ...solids.map(mesh => [OPERAND, index(mesh), 0, 0]), [CUT, index(cut), 1, 0], [CUT, index(keep), 2, 0]]);
  assert.equal(group.steps, steps(program).length);
  // Kind (sphere 0, cube 1, cone 2, cylinder 3, torus 4), operation, its own blend.
  for (const [mesh, kind, operation, blend] of [[a, 0, 0, .2], [b, 1, 0, .4], [c, 2, 0, .1], [cut, 3, 1, .1], [keep, 4, 2, .05]]) {
    const i = index(mesh);
    assert.deepEqual(Array.from(group.head.slice(i * 4, i * 4 + 3)), [kind, operation, Math.fround(blend)]);
  }
  assert.deepEqual(group.solids, solids);
  assert.deepEqual(new Set(group.materials), new Set([white, gold]));
  for (const mesh of solids) assert.equal(group.materials[group.extras[index(mesh) * 4 + 2]], mesh.material, 'each solid shades with its own material');
  assert.deepEqual([a, b, c, cut].map(mesh => group.extras[index(mesh) * 4 + 3]), [1, 2, 0, 0], 'selected solids are outlined, cutters never');
  assert(group.lipschitz >= 1, 'a shape scaled up changes its distance faster');
  for (const solid of [a, b, c]) assert(group.bounds.containsBox(new THREE.Box3().setFromObject(solid).expandByScalar(-1e-6)), 'the drawn box holds every solid');
});

test('grouped cutters and a subtracting group are drawn too, as nested steps', () => {
  const group = locator(), assembly = locator({ sdf: { operation: 'subtract', blend: .05 } });
  assembly.userData.parentId = group.uuid;
  const solid = sdf('sphere', { scale: [2, 2, 2], parent: group });
  const members = [[-1.1, 1.55], [0, 1.85], [1.1, 1.55]].map(([x, y]) => sdf('sphere', { position: [x, y, 0], scale: [.62, .62, .62], blend: .45, parent: assembly }));
  const flatten = sdf('cube', { position: [0, -1.8, 0], scale: [5, 1, 5], operation: 'subtract', blend: 0, parent: group });
  const loose = sdf('sphere', { position: [2.3, 0, 0], scale: [.6, .6, .6] });
  const objects = [group, assembly, solid, ...members, flatten, loose];
  const [source] = sources(objects, [solid]);
  assert(source, 'drawn, not declined');
  assert(source.assemblies.length > 0, 'with its assembly');
  const program = steps(previewProgram(wasm, source));
  assert(program.some(([op]) => op === CLOSE_CUT), 'the assembly cuts as one shape');
  assert.equal(program.filter(([op]) => op === OPEN).length, program.filter(([op]) => op === CLOSE || op === CLOSE_CUT).length + 1, 'every inner group closes');
  const preview = drawn(source);
  assert.deepEqual(new Set(preview.solids), new Set([solid, loose]), 'an assembly\'s shapes only cut');
});

test('the preview declines what it cannot draw', () => {
  assert.equal(previewGroup({ shapes: [], contour: [], assemblies: [] }, new Float32Array(4)), null);
  assert.equal(sources([sdf('sphere', { operation: 'subtract' })]).length, 0, 'a cutter alone forms no group');
  const lonely = sources([sdf('sphere', { operation: 'subtract' }), sdf('cube', { operation: 'subtract' })]);
  assert(lonely.every(source => !source || drawn(source) === null), 'no solid');
  const wire = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture(), wireframe: true });
  assert.equal(drawn(sources([sdf('sphere', { material: wire })])[0]), null, 'wireframe display');
  for (const mode of ['shaded', 'flat', 'wire']) {
    const material = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() }); setWireDisplay(material, mode);
    assert.equal(drawn(sources([sdf('sphere', { material })])[0]), null, `edges ${mode}: lines (and flat shading) it does not draw`);
  }
  assert.equal(drawn(sources([sdf('sphere', { material: new THREE.MeshNormalMaterial() })])[0]), null, 'not a matcap');
  const many = Array.from({ length: PREVIEW_SHAPES + 1 }, (_, i) => sdf('sphere', { position: [i * .3, 0, 0] }));
  assert.equal(drawn(sources(many)[0]), null, 'more shapes than the shader takes');
  assert.equal(previewGroup(sources([sdf('sphere')])[0], null), null, 'no program (an older module)');
  // A converted mesh (a volume) with no textures to draw it from leaves its
  // group to its meshes, its shapes named for the pure SDF display. The
  // mesher sends every shape with it as one request; the display groups
  // them by reach, so a sphere apart from it is still drawn.
  const volume = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), white);
  volume.userData = { kind: 'sdf-volume', sdf: { operation: 'union', blend: .25 }, parentId: null };
  const beside = sdf('sphere', { position: [.6, 0, 0] }), apart = sdf('sphere', { position: [10, 0, 0] }), undrawable = new Set();
  const withVolume = sdfPreviewShapes([volume, beside, apart], new Set([volume, beside, apart]), undrawable);
  assert.equal(withVolume.length, 2);
  assert.equal(withVolume.filter(group => group === null).length, 1, 'the converted mesh and the sphere it blends with');
  assert.deepEqual(new Set(undrawable), new Set([volume, beside]));
  assert.deepEqual(withVolume.find(Boolean).shapes.map(shape => shape.mesh), [apart], 'the sphere apart is drawn');
  const plain = new Set();
  sdfPreviewShapes([beside, apart], new Set([beside, apart]), plain);
  assert.equal(plain.size, 0, 'without one, nothing is named');
  // Only groups holding a moving shape count.
  const lone = sdf('sphere', { position: [-10, 0, 0] }), other = sdf('sphere', { position: [10, 0, 0] });
  assert.deepEqual(sources([other, lone], [lone]).map(source => source?.shapes.map(shape => shape.mesh)), [[lone]]);
  // A polygon is drawn from its contour points; one with too many is not.
  const corners = [[-1, -1], [1, -1], [0, 1]].map(position => ({ position, in: [0, 0], out: [0, 0] }));
  const polygon = sdf('polygon', { extra: { height: .5, contour: corners } });
  const [source] = sources([polygon]), group = drawn(source);
  assert(group, 'a polygon is drawn');
  assert.deepEqual(Array.from(group.radii.slice(0, 2)), [0, 3], 'its contour\'s offset and length');
  assert.equal(group.contour.length, 6);
  // A round contour of 20 curved corners: 160 points sampled.
  const curvy = Array.from({ length: 20 }, (_, i) => {
    const angle = i / 20 * Math.PI * 2, tangent = [-Math.sin(angle) * .05, Math.cos(angle) * .05];
    return { position: [Math.cos(angle), Math.sin(angle)], in: tangent.map(v => -v), out: tangent };
  });
  assert.equal(drawn(sources([sdf('polygon', { extra: { height: .5, contour: curvy } })])[0]), null, 'more contour points than the shader reads');
});
// A mirror, a radial or path array and a Scatter remake a shape's finished
// mesh (modifiers.ts). The ray marcher folds space by mirrors (PreviewSource
// mirrors), but draws no copies: shapes under the others keep their meshes,
// as does a group whose shapes are not all under the same mirrors.
test('mirrored shapes are drawn with their mirrors; arrays, Scatters and mixed groups keep their meshes', () => {
  const mirror = locator({ kind: 'symmetry' }), radial = locator({ kind: 'radial' }), scatter = locator({ kind: 'scatter' });
  mirror.position.set(0, 0, 0); mirror.rotation.set(0, Math.PI / 6, 0); mirror.updateMatrixWorld();
  const mirrored = sdf('sphere', { position: [1.2, 0, 0], parent: mirror }), arrayed = sdf('cube', { position: [10, 0, 0], parent: radial });
  const scattered = sdf('sphere', { position: [20, 0, 0], parent: scatter }), pathed = sdf('torus', { position: [30, 0, 0] });
  const path = locator({ kind: 'curve', parentId: pathed.uuid }), plain = sdf('sphere', { position: [40, 0, 0] });
  // Deeper: a shape inside a null inside the mirror is mirrored by it too.
  const inner = locator({ parentId: mirror.uuid }), nested = sdf('cone', { position: [50, 0, 0], parent: inner });
  // A mirrored shape blended with one the mirror is not above: not one surface mirrored.
  const half = sdf('sphere', { position: [60, 0, 0], parent: mirror }), whole = sdf('cube', { position: [60.5, 0, 0] });
  const shapes = [mirrored, arrayed, scattered, pathed, plain, nested, half, whole], undrawable = new Set();
  const groups = sdfPreviewShapes([mirror, radial, scatter, path, inner, ...shapes], new Set(shapes), undrawable);
  const drawn = groups.filter(Boolean), of = mesh => drawn.find(group => group.shapes.some(shape => shape.mesh === mesh));
  assert.equal(drawn.length, 3);
  for (const mesh of [mirrored, plain, nested]) assert.deepEqual(of(mesh)?.shapes.map(shape => shape.mesh), [mesh]);
  assert.deepEqual(new Set(undrawable), new Set([arrayed, scattered, pathed, half, whole]));
  assert.deepEqual([mirrored, plain, nested].map(mesh => of(mesh).mirrors?.length ?? 0), [1, 0, 1], 'the mirror above, as its world matrix');
  assert.deepEqual(of(mirrored).mirrors[0], mirror.matrixWorld.toArray());
  // The drawn box holds the mirrored copy too; a turned mirror stretches nothing.
  const group = previewGroup(of(mirrored), previewProgram(wasm, of(mirrored)));
  const copy = new THREE.Vector3(1.2, 0, 0).applyMatrix4(mirror.matrixWorld.clone().multiply(new THREE.Matrix4().makeScale(-1, 1, 1)).multiply(mirror.matrixWorld.clone().invert()));
  assert(group.bounds.containsPoint(copy) && group.bounds.containsPoint(new THREE.Vector3(1.2, 0, 0)), `${copy.toArray()} in the box`);
  assert.equal(group.mirrorCount, 1);
  assert.deepEqual(Array.from(group.mirrorFrames.slice(0, 16)), Array.from(new Float32Array(mirror.matrixWorld.elements)));
  const unmirrored = previewGroup(of(plain), previewProgram(wasm, of(plain)));
  assert(Math.abs(group.lipschitz - unmirrored.lipschitz) < 1e-9, 'a turned mirror keeps the step length');
  // Scaled along its own axes, a mirror still reflects without stretching;
  // sheared (turned inside a parent scaled unevenly), it stretches space,
  // here up to 3 times: steps three times shorter.
  mirror.scale.set(3, 1, 1); mirror.rotation.set(0, Math.PI / 4, 0); mirror.updateMatrixWorld();
  const [scaled] = sdfPreviewShapes([mirror, mirrored], new Set([mirrored]));
  assert(Math.abs(previewGroup(scaled, previewProgram(wasm, scaled)).lipschitz - unmirrored.lipschitz) < 1e-6);
  mirror.matrixAutoUpdate = false;
  mirror.matrix.makeScale(3, 1, 1).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 4)); mirror.updateMatrixWorld(true);
  const [sheared] = sdfPreviewShapes([mirror, mirrored], new Set([mirrored]));
  assert(Math.abs(previewGroup(sheared, previewProgram(wasm, sheared)).lipschitz / unmirrored.lipschitz - 3) < 1e-3);
  // More than two nested mirrors: meshes.
  const outer = locator({ kind: 'symmetry' }), middle = locator({ kind: 'symmetry', parentId: outer.uuid }), inner2 = locator({ kind: 'symmetry', parentId: middle.uuid });
  const deep = sdf('sphere', { parent: inner2 });
  const [deepSource] = sdfPreviewShapes([outer, middle, inner2, deep], new Set([deep]));
  assert.equal(deepSource.mirrors.length, 3);
  assert.equal(previewGroup(deepSource, previewProgram(wasm, deepSource)), null);
});

// A path with no length copies nothing: one knot (a stray click with the
// Bézier pen, then Enter or Escape), or every knot in one place (a double
// click). Its shape's mesh is left as it is (modifiers.ts, curveGeometry),
// so the shape and those it blends with are drawn as with no path at all.
test('a path that copies nothing leaves its shape drawn, as with no path; one that copies keeps its mesh, as before', async () => {
  const { curveGeometry } = await load('curve-geometry');
  const knot = at => ({ position: [...at], in: [...at], out: [...at] });
  const sphere = sdf('sphere'), cube = sdf('cube', { position: [.8, 0, 0] });
  const path = points => locator({ kind: 'curve', parentId: sphere.uuid, curve: { points, closed: false, copies: 8 } });
  const look = paths => {
    const undrawable = new Set(), why = [];
    const groups = sdfPreviewShapes([...paths, sphere, cube], new Set([sphere]), undrawable, undefined, undefined, why);
    return { groups, undrawable, why };
  };
  const plain = look([]);
  for (const [name, points] of [['one knot', [knot([1, 0, 0])]], ['two knots in one place', [knot([1, 0, 0]), knot([1, 0, 0])]]]) {
    const stray = path(points), source = new THREE.BoxGeometry();
    assert.equal(curveGeometry(source, sphere.matrixWorld, stray.matrixWorld, stray.userData.curve), source, `${name}: the mesh is left as it is`);
    const { groups, undrawable, why } = look([stray]);
    assert.deepEqual([groups.length, undrawable.size, why], [1, 0, []], `${name}: drawn, and Stats says nothing of copies`);
    assert.deepEqual(groups[0].shapes.map(shape => shape.mesh), plain.groups[0].shapes.map(shape => shape.mesh));
    assert.deepEqual(groups[0].shapes.map(shape => shape.row), plain.groups[0].shapes.map(shape => shape.row), `${name}: drawn exactly as with no path`);
    assert.equal(groups[0].mirrors, undefined);
  }
  // A path that copies (two knots apart, a handle pulled from one place, a circle): its group keeps its mesh, as before.
  const pulled = knot([1, 0, 0]); pulled.out = [1, 0, .5];
  const circle = locator({ kind: 'circle', parentId: sphere.uuid, curve: { points: [], closed: true, copies: 8, circle: 2 } });
  for (const copying of [path([knot([-1, 0, 0]), knot([1, 0, 0])]), path([pulled, knot([1, 0, 0])]), circle]) {
    const { groups, undrawable, why } = look([copying]);
    assert.deepEqual([groups, [...undrawable].sort((a, b) => a.uuid.localeCompare(b.uuid)), why],
      [[null], [sphere, cube].sort((a, b) => a.uuid.localeCompare(b.uuid)), ['a Radial array, a path or a Scatter copies it, and the graphics card draws no copies']]);
  }
  // Beside one that copies, one that copies nothing changes nothing.
  assert.deepEqual(look([path([knot([1, 0, 0])]), path([knot([-1, 0, 0]), knot([1, 0, 0])])]).groups, [null]);
});

// Stats says why a form is left to its mesh. A head under one Symmetry and
// ears blended into it under another (or under a Symmetry inside the
// head's) are all mirrored: the words name the different Symmetries, which
// putting them under one would mend, not shapes that are not mirrored.
test('a form whose shapes are all mirrored, by different Symmetries, is said to be so; one partly unmirrored keeps its words', () => {
  const reason = objects => {
    const why = [], shapes = objects.filter(object => object.userData.kind.startsWith('sdf-'));
    assert.deepEqual(sdfPreviewShapes(objects, new Set(shapes), new Set(), undefined, undefined, why), [null], 'left to its mesh');
    return why;
  };
  const left = locator({ kind: 'symmetry' }), right = locator({ kind: 'symmetry' });
  const head = sdf('sphere', { position: [1, 0, 0], parent: left }), ear = sdf('sphere', { position: [1.6, 0, 0], scale: [.5, .5, .5], parent: right });
  assert.deepEqual(reason([left, right, head, ear]), ['its shapes are mirrored by different Symmetries'], 'side by side');
  const outer = locator({ kind: 'symmetry' }), inner = locator({ kind: 'symmetry', parentId: outer.uuid });
  const face = sdf('sphere', { position: [1, 0, 0], parent: outer }), nose = sdf('sphere', { position: [1.6, 0, 0], scale: [.5, .5, .5], parent: inner });
  assert.deepEqual(reason([outer, inner, face, nose]), ['its shapes are mirrored by different Symmetries'], 'one inside the other');
  const loose = sdf('sphere', { position: [1.6, 0, 0], scale: [.5, .5, .5] }), held = sdf('sphere', { position: [1, 0, 0], parent: left });
  assert.deepEqual(reason([left, held, loose]), ['some of its shapes are mirrored and others are not'], 'one mirrored, one not: as before');
});



// A form of many shapes (an artist's: a dozen blended solids and their
// cutters) is past what the usual programs hold. Where the card has the
// uniforms, programs with room for it draw it; small groups keep theirs.
test('a group of more shapes than the usual programs hold is drawn by the larger ones where the card has room, and Stats is told why not where it has none', () => {
  const many = Array.from({ length: 20 }, (_, i) => sdf(i % 3 ? 'sphere' : 'cone', { position: [i * .3, 0, 0], operation: i > 12 ? 'subtract' : 'union' }));
  const [source] = sources(many), program = previewProgram(wasm, source);
  assert.equal(previewGroup(source, program), null, 'a card without the room: its mesh, as before');
  assert.equal(previewRefusal(source, program), '20 shapes combine in it, and this graphics card draws up to 16 together');
  const group = previewGroup(source, program, undefined, true, true);
  assert.ok(group && group.large, 'with room: drawn');
  assert.equal(previewRefusal(source, program, true, true), null);
  assert.deepEqual([group.count, group.head.length, group.program.length, group.shortcuts.length], [20, PREVIEW_SHAPES_MORE * 4, 144 * 4, PREVIEW_SHAPES_MORE]);
  const small = sources(many.slice(0, PREVIEW_SHAPES))[0], usual = previewGroup(small, previewProgram(wasm, small), undefined, true, true);
  assert.deepEqual([usual.large, usual.head.length], [false, PREVIEW_SHAPES * 4], 'a group the usual programs hold keeps them, whatever the card');
  const beyond = Array.from({ length: PREVIEW_SHAPES_MORE + 1 }, (_, i) => sdf('sphere', { position: [i * .3, 0, 0] }));
  const [far] = sources(beyond), farProgram = previewProgram(wasm, far);
  assert.equal(previewGroup(far, farProgram, undefined, true, true), null);
  assert.equal(previewRefusal(far, farProgram, true, true), `${PREVIEW_SHAPES_MORE + 1} shapes combine in it, and the graphics card draws up to ${PREVIEW_SHAPES_MORE} together`);
  // Drawn: a material with the larger arrays, by the define; then a small group again, with the usual one.
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene);
  preview.show([group], 1e-3);
  const box = scene.children.find(child => child.userData.gpuPreview), large = box.material;
  assert.equal(large.defines[LARGE], ''); assert.equal(large.uniforms.head.value.length, PREVIEW_SHAPES_MORE * 4);
  assert.deepEqual(Array.from(large.uniforms.head.value.subarray(0, 80)), Array.from(group.head.subarray(0, 80)));
  preview.show([usual], 1e-3);
  assert.notEqual(box.material, large); assert.equal(LARGE in box.material.defines, false); assert.equal(box.material.uniforms.head.value.length, PREVIEW_SHAPES * 4);
  const text = box.material.fragmentShader;
  assert.match(text, new RegExp(`#ifdef ${LARGE}\\s+#define SHAPES ${PREVIEW_SHAPES_MORE}\\s+#define STEPS 144\\s+#else\\s+#define SHAPES ${PREVIEW_SHAPES}\\s+#define STEPS 48\\s+#endif`));
  preview.dispose();
  // Why the others are left to their meshes, as Stats says it.
  for (const [material, reason] of [[new THREE.MeshNormalMaterial(), /material the graphics card does not shade/]]) {
    const [plain] = sources([sdf('sphere', { material })]);
    assert.equal(previewGroup(plain, previewProgram(wasm, plain)), null); assert.match(previewRefusal(plain, previewProgram(wasm, plain)), reason);
  }
  const wired = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() }); setWireDisplay(wired, 'shaded');
  const [edges] = sources([sdf('sphere', { material: wired })]);
  assert.match(previewRefusal(edges, previewProgram(wasm, edges)), /wireframe or flat shading/);
  const ring = locator({ kind: 'radial' }), copied = sdf('sphere', { parent: ring }), undrawable = new Set(), why = [];
  assert.deepEqual(sdfPreviewShapes([ring, copied], new Set([copied]), undrawable, undefined, undefined, why), [null]);
  assert.deepEqual([undrawable.size, why], [1, ['a Radial array, a path or a Scatter copies it, and the graphics card draws no copies']]);
});

// A pick (and a render's surface data, render-mode.ts) is a code the shader
// writes: 1 + the shape (its place in its group) + 32 times the uniform
// pickIndex, read back as a row of 32 and a place in it. The larger programs
// hold 48 shapes: a group of more than 32 takes a row for each 32, so its
// 33rd shape on are not read as another group's.
test('a click on a large group\'s 33rd shape or later picks that shape, with other groups shown or none, and a render names it too; smaller groups are numbered as before', () => {
  const beads = Array.from({ length: 40 }, (_, i) => sdf('sphere', { position: [i * .3, 0, 0] }));
  const [source] = sources(beads), large = previewGroup(source, previewProgram(wasm, source), undefined, true, true);
  assert.ok(large?.large && large.shapes.length === 40, 'one group of 40, drawn by the larger programs');
  const other = drawn(sources(Array.from({ length: 4 }, (_, i) => sdf('sphere', { position: [i * .3, 20, 0] })))[0]);
  const third = drawn(sources([sdf('cube', { position: [0, -20, 0] })])[0]);
  // A stand-in for the renderer: the pixel as the shader draws it where the
  // ray meets the large group's shape `hit` (the first pass: where, and
  // whose; the second: the normal there), the other groups meeting nothing.
  let hit = 0, pixel = [0, 0, 0, 0];
  const indices = [];
  const renderer = { capabilities: { isWebGL2: false }, extensions: { has: name => name === 'EXT_color_buffer_float' }, autoClear: true,
    getRenderTarget: () => null, setRenderTarget() {}, getClearColor: color => color, getClearAlpha: () => 0, setClearColor() {},
    clear() { pixel = [0, 0, 0, 0]; },
    render(mesh) {
      const u = mesh.material.uniforms;
      indices.push(u.pickIndex.value);
      if (LARGE in mesh.material.defines) pixel = u.pickPass.value === 1 ? [.6, 0, 1, 1 + hit + 32 * u.pickIndex.value] : [0, 0, 1, 1];
    },
    readRenderTargetPixels(_target, _x, _y, _width, _height, out) { out.set(pixel); } };
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene, renderer), camera = new THREE.PerspectiveCamera();
  try {
    assert.ok(preview.picks);
    const pick = () => preview.pick(camera, 0, 0, 1, 1)?.mesh ?? null;
    preview.show([large], 1e-3);
    for (hit of [0, 31, 32, 35, 39]) assert.equal(pick(), large.shapes[hit], `shape ${hit + 1} of 40, shown alone`);
    for (const groups of [[large, other], [other, large], [other, third, large]]) {
      preview.show(groups, 1e-3);
      for (hit of [3, 35]) assert.equal(pick(), large.shapes[hit], `shape ${hit + 1} of 40, among ${groups.length} groups`);
      // A render's codes, read as render-mode.ts reads them: a row of
      // `shapes` (its colours' row) and a place in it; the meshes' codes
      // follow every row, so no group's reaches them.
      indices.length = 0;
      preview.drawData(renderer, camera, 1);
      const code = pixel[3], row = Math.floor((code - 1) / 32);
      assert.equal(preview.shapes[row]?.[code - 1 - 32 * row], large.shapes[hit], 'a render names it');
      assert.ok(preview.shapes.every(shapes => shapes.length <= 32), 'no row past the 32 a render reads');
      groups.forEach((group, i) => assert.ok(group.shapes.length + 32 * indices[i] < 1 + 32 * preview.shapes.length, 'below the first mesh\'s code'));
    }
    // Groups of 32 shapes or fewer: numbered by their order, as they always were.
    preview.show([other, third], 1e-3);
    indices.length = 0; preview.drawData(renderer, camera, 1);
    assert.deepEqual(indices, [0, 1]);
    assert.deepEqual(preview.shapes, [other.shapes, third.shapes]);
    assert.equal(preview.shapes[0], other.shapes);
  } finally { preview.dispose(); }
});

test('the shadows\' key follows the materials\' pictures, which the surfaces\' key leaves out', () => {
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene);
  const objects = [sdf('sphere'), sdf('cube', { position: [5, 0, 0] })];
  const show = () => { preview.show([objects.slice(0, 1), objects.slice(1)].map(group => drawn(sources(group)[0])), 1e-3); const surfaces = [], shadows = []; preview.depthKey(surfaces); preview.shadowKey(shadows); return { surfaces, shadows }; };
  const first = show();
  assert.deepEqual(show(), first, 'nothing changed: both keys stand');
  // Another matcap on a shape; the same matcap drawn again in place; another colour.
  const texture = () => { const made = new THREE.Texture(); made.needsUpdate = true; return made; };
  objects[0].material = objects[0].material.clone(); objects[0].material.matcap = texture();
  const other = show();
  assert.deepEqual(other.surfaces, first.surfaces, 'the surfaces are as they were'); assert.notDeepEqual(other.shadows, first.shadows, 'the shadows read another picture');
  assert.deepEqual(show(), other);
  objects[0].material.matcap.needsUpdate = true;
  const redrawn = show();
  assert.deepEqual(redrawn.surfaces, first.surfaces); assert.notDeepEqual(redrawn.shadows, other.shadows, 'the picture drawn again in place');
  objects[1].material = objects[1].material.clone(); objects[1].material.color.set('#804020');
  const tinted = show();
  assert.deepEqual(tinted.surfaces, first.surfaces); assert.notDeepEqual(tinted.shadows, redrawn.shadows, 'another colour');
  // A shape moved: the surfaces' key (the shadows' own is not needed for that).
  objects[1].position.x = 6; objects[1].updateMatrixWorld(true);
  assert.notDeepEqual(show().surfaces, first.surfaces);
  preview.dispose();
  // The rule the shadows keep by the picture is the one tested on real bakes (ceramic.ts shadowFloor): a ratio of light.
  assert.match(readFileSync(new URL('../src/sdf-raymarch.ts', import.meta.url), 'utf8'), /take = min\(take, 1\.0 - clamp\(turned \/ max\(lit, 1e-4\), 0\.0, 1\.0\)\);/);
});

test('with Analysis on, each group drawn is given its mode, world direction and threshold, and its colours; off, the matcaps again', () => {
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene);
  const groups = [[sdf('sphere')], [sdf('cube', { position: [5, 0, 0] })]].map(objects => drawn(sources(objects)[0]));
  const direction = new THREE.Vector3(0, 1, 0);
  preview.show(groups, 1e-3, 1.5, undefined, { mode: 2, direction, threshold: .5 });
  const boxes = scene.children.filter(child => child.userData.gpuPreview);
  assert.equal(boxes.length, 2);
  const { positive, negative, near, neutral, severe } = ANALYSIS_COLORS;
  for (const box of boxes) {
    const u = box.material.uniforms;
    assert.equal(u.analysis.value, 2); assert.deepEqual(u.pull.value.toArray(), [0, 1, 0]); assert.equal(u.threshold.value, .5);
    assert.deepEqual(u.zones.value.map(color => `#${color.getHexString()}`), [positive, negative, near, neutral, severe], "the analysis's own colours, in the shader's order");
  }
  direction.set(1, 0, 0);
  assert.deepEqual(boxes[0].material.uniforms.pull.value.toArray(), [0, 1, 0], 'each box keeps its own copy of the direction');
  preview.show(groups, 1e-3, 1.5, undefined, { mode: 1, direction, threshold: .25 });
  assert.equal(boxes[1].material.uniforms.analysis.value, 1); assert.deepEqual(boxes[1].material.uniforms.pull.value.toArray(), [1, 0, 0]);
  preview.show(groups, 1e-3);
  for (const box of boxes) assert.equal(box.material.uniforms.analysis.value, 0, 'Analysis off: matcap shading');
  preview.dispose();
});

// (Matrix's piece that is out, looked along its pull at each pixel: scripts/matrix-held.test.mjs.)

// A converted mesh: a box's triangles as its source, at `position`.
function volumeMesh(position = [0, 0, 0], blend = 0) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).toNonIndexed(), white);
  mesh.userData = { kind: 'sdf-volume', sdf: { operation: 'union', blend }, volume: { voxelSize: .05, bandVoxels: 4 }, parentId: null };
  mesh.position.fromArray(position); mesh.updateMatrixWorld();
  return mesh;
}
const texturesFor = meshes => new Map(meshes.map(mesh => [mesh, { cap: 1, name: mesh.uuid }]));

test('a converted mesh is drawn from its textures: in its own component, kind 6 in its slot, Rust\'s program as for any shape', () => {
  const volume = volumeMesh(), apart = sdf('sphere', { position: [6, 0, 0] }), textures = texturesFor([volume]), asked = [];
  const lookup = (mesh, reach) => { asked.push([mesh, reach]); return textures.get(mesh) ?? null; };
  const groups = sdfPreviewShapes([volume, apart], new Set([volume, apart]), undefined, lookup);
  assert.equal(groups.length, 2, 'not one request for everything, as the mesher sends');
  const [source] = groups.filter(group => group?.shapes.some(shape => shape.mesh === volume));
  assert.equal(source.shapes.length, 1); assert.equal(source.shapes[0].volume, textures.get(volume));
  const group = drawn(source);
  assert.deepEqual([group.head[0], group.sizes[0]], [6, 0], 'kind 6, the first slot');
  assert.deepEqual(group.volumes, [textures.get(volume)]);
  assert(group.lipschitz > 1, 'shorter steps through interpolated distances');
  assert.deepEqual(steps(group.program).slice(0, group.steps), [[OPEN, 0, 0, 0], [OPERAND, 0, 0, 0]]);
  // Blended into a sphere: one group, and its textures must reach the blend.
  const near = sdf('sphere', { position: [.6, 0, 0], blend: .3 });
  asked.length = 0;
  const [both] = sdfPreviewShapes([volume, near], new Set([near]), undefined, lookup);
  assert.equal(both.shapes.length, 2);
  assert.deepEqual(asked, [[volume, .3]], 'asked for distances as far as the blend reaches, in its own units');
  assert.equal(drawn(both).volumes.length, 1);
});

// Past the band less a texel a converted mesh's near texture hands over to its
// far one (volumeDistances), whose coarser lattice reads a little differently
// there. A group whose surface can lie that far from the mesh (a blend's 1.25
// times its width, a grouped cutter's too; the wall of a shell over it, and a
// blend into its hollow deeper still) is drawn across the hand-over gradually
// (its slot's range w is 1): a blended Suzanne showed the step as a crack
// across her forehead. The flag errs toward that (sdf.ts volumeReach); these are
// drawn as they always were (w 0): a mesh alone, whatever its own blend, one
// whose blends reach less far than its hand-over, in its own units, and one
// beside a shell that does not hold it. The same place works out how far its
// textures must reach.
test('a converted mesh is drawn across the hand-over to its far texture gradually where its group\'s blends or walls reach it, and its textures reach as far', () => {
  const textures = new Map(), asked = new Map(), nearAsked = new Map(), held = (mesh, reach, near) => {
    asked.set(mesh, reach); nearAsked.set(mesh, near);
    if (!textures.has(mesh)) textures.set(mesh, { near: null, far: null, nearOrigin: new THREE.Vector3(), nearSpacing: .05, nearCounts: new THREE.Vector3(8, 8, 8),
      farOrigin: new THREE.Vector3(), farSpacing: .1, farCounts: new THREE.Vector3(4, 4, 4), band: .2, threshold: .15, cap: 1, stride: 1 });
    return textures.get(mesh);
  };
  const wide = objects => { const [source] = sdfPreviewShapes(objects, new Set(objects), undefined, held); return previewGroup(source, previewProgram(wasm, source)).volumeWide; };
  assert.deepEqual(wide([volumeMesh([0, 0, 0], .3)]), [0], 'alone, its own blend meets nothing');
  const ball = blend => sdf('sphere', { position: [.6, 0, 0], blend });
  assert.deepEqual(wide([volumeMesh(), ball(.1)]), [0], 'a blend of .1 moves the surface .125 from it at most: short of its hand-over at .15');
  assert.deepEqual(wide([volumeMesh(), ball(.2)]), [1], 'one of .2, as far as .25');
  assert.deepEqual(wide([volumeMesh([0, 0, 0], .2), ball(0)]), [1], 'its own blend, met by a shape');
  const scaled = volumeMesh(); scaled.scale.setScalar(2); scaled.updateMatrixWorld();
  assert.deepEqual(wide([scaled, ball(.2)]), [0], 'scaled up twice, its hand-over lies .3 from it');
  const walled = volumeMesh(); walled.userData.sdf.wall = .2;
  assert.deepEqual(wide([walled]), [1], 'a wall of .2 lays its inner surface past the hand-over');
  const shell = locator({ sdf: { operation: 'shell', blend: 0, wall: .2 } }), inner = locator({ sdf: { operation: 'shell', blend: 0, wall: .01 } }), deep = volumeMesh();
  inner.userData.parentId = shell.uuid; deep.userData.parentId = inner.uuid;
  assert.deepEqual(wide([shell, inner, deep, sdf('sphere', { position: [.6, 0, 0], blend: 0, parent: shell })]), [1], 'a shell\'s, over the group that holds it');
  assert.deepEqual(wide([volumeMesh(), sdf('sphere', { position: [.6, 0, 0], blend: 0, extra: { wall: .2 } })]), [0], 'a wall hollowing only the ball beside it, joined hard, lays no surface near it');
  const assembly = blend => { const cutter = locator({ sdf: { operation: 'subtract', blend } });
    return [cutter, ...[[.6, 0], [.6, .3]].map(([x, y]) => sdf('sphere', { position: [x, y, 0], blend: 0, parent: cutter }))]; };
  assert.deepEqual(wide([volumeMesh(), ...assembly(.2)]), [1], 'a grouped cutter\'s blend of .2, its shapes\' none');
  assert.deepEqual(wide([volumeMesh(), ...assembly(.1)]), [0], 'and of .1');
  // Where a shape blends into a hollow from inside, the surface runs as deep in the mesh as its wall and the blend
  // together; and its textures must reach that far, and as far as a grouped cutter's blend.
  const hollow = volumeMesh(); hollow.userData.sdf.wall = .1;
  assert.deepEqual(wide([hollow, sdf('sphere', { scale: [.2, .2, .2], blend: .1 })]), [1], 'a wall of .1 and a blend of .1, past the hand-over together');
  assert(Math.abs(asked.get(hollow) - .2) < 1e-9, `textures asked to reach the wall and the blend: ${asked.get(hollow)}`);
  const cut = volumeMesh();
  wide([cut, ...assembly(.2)]);
  assert(Math.abs(asked.get(cut) - .2) < 1e-9, `and a grouped cutter's blend: ${asked.get(cut)}`);
  // Its near texture is asked to hold exact distances a quarter of the blends it meets out from it (where its
  // value is the lesser of the two blended, and so moves the surface most), and inside it as far again past a
  // wall over it, or where a blended cutter cuts it (volume-texture.ts widen); none where no blend is met.
  const near = (objects, mesh) => { wide(objects); return nearAsked.get(mesh).map(v => Math.round(v * 1e9) / 1e9); };
  const alone = volumeMesh([0, 0, 0], .3), joined = volumeMesh(), hard = volumeMesh();
  assert.deepEqual(near([alone], alone), [0, 0], 'alone: none, whatever its own blend');
  assert.deepEqual(near([hard, ball(0)], hard), [0, 0], 'joined hard: none');
  const ownBlend = volumeMesh([0, 0, 0], .3);
  assert.deepEqual(near([ownBlend, sdf('cube', { position: [.3, 0, 0], blend: 0, operation: 'subtract', extra: { hardCut: true } })], ownBlend), [0, 0], 'its own blend, cut hard: none');
  assert.deepEqual(near([joined, ball(.2)], joined), [.05, 0], 'a blend of .2 met: .05 out, none in');
  assert.deepEqual(near([hollow, sdf('sphere', { scale: [.2, .2, .2], blend: .1 })], hollow), [.025, .125], 'a wall of .1 under a blend of .1: and .125 in');
  assert.deepEqual(near([cut, ...assembly(.2)], cut), [.05, .05], 'a grouped cutter\'s blend of .2: .05 out and in');
  const blendedCut = volumeMesh();
  assert.deepEqual(near([blendedCut, sdf('sphere', { position: [.3, 0, 0], blend: .2, operation: 'subtract' })], blendedCut), [.05, .05], 'and a cutter\'s');
  const bigger = volumeMesh(); bigger.scale.setScalar(2); bigger.updateMatrixWorld();
  assert.deepEqual(near([bigger, ball(.2)], bigger), [.025, 0], 'in its own units');
  // None in a bent group: software WebGL lost the page its graphics context drawing one's widened lookup.
  const pushed = volumeMesh();
  assert.deepEqual(near([pushed, ball(.2), deformer('field', pushed)], pushed), [0, 0], 'pushed by a Field: none');
  const beside = volumeMesh(), bentBall = ball(.2);
  assert.deepEqual(near([beside, bentBall, deformer('lattice', bentBall, { offsets: lifted(), position: [.6, 0, 0], scale: [2, 2, 2] })], beside), [0, 0], 'blended with a shape a Lattice bends: none');
  // The slot's range says so to the shader, w beside the band, the hand-over and the cap.
  const objects = [volumeMesh(), ball(.2)], [source] = sdfPreviewShapes(objects, new Set(objects), undefined, held);
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene);
  try {
    preview.show([previewGroup(source, previewProgram(wasm, source))], 1e-3);
    const box = scene.children.find(child => child.userData.gpuPreview);
    assert.deepEqual(box.material.uniforms.volumeRange0.value.toArray(), [.2, .15, 1, 1]);
    const narrow = [volumeMesh(), ball(.1)], [other] = sdfPreviewShapes(narrow, new Set(narrow), undefined, held);
    preview.show([previewGroup(other, previewProgram(wasm, other))], 1e-3);
    assert.deepEqual(box.material.uniforms.volumeRange0.value.toArray(), [.2, .15, 1, 0]);
    // How far its near texture holds exact distances, outside and inside: its band both ways, as the shader takes it.
    assert.deepEqual([box.material.uniforms.volumeNearCounts0.value.w, box.material.uniforms.volumeFarCounts0.value.w], [.2, .2]);
    // A near texture widened past its band (its hand-over then a texel short of the farther reach, as
    // volume-textures.ts upload gives it) is drawn as far as its group asks now, two texels past the ask: gradual
    // where that passes its band, its reaches beside its counts and its hand-over a texel short of them. One asked
    // farther before (a blend tried wider) draws no farther; asked nothing, as one of its band.
    const range = () => [box.material.uniforms.volumeRange0.value.toArray(), box.material.uniforms.volumeNearCounts0.value.w, box.material.uniforms.volumeFarCounts0.value.w]
      .flat().map(v => Math.round(v * 1e9) / 1e9);
    for (const [blend, expected] of [[.8, [.2, .25, 1, 1, .3, .2]], [1.2, [.2, .35, 1, 1, .4, .2]], [.1, [.2, .15, 1, 0, .2, .2]]]) {
      const widened = [volumeMesh(), ball(blend)];
      textures.set(widened[0], { ...held(widened[0]), reach: [.4, .3], threshold: .35 });
      const [third] = sdfPreviewShapes(widened, new Set(widened), undefined, held);
      preview.show([previewGroup(third, previewProgram(wasm, third))], 1e-3);
      assert.deepEqual(range(), expected, `a blend of ${blend} met`);
    }
  } finally { preview.dispose(); }
});

// The few GLSL statements a hand-over's lines are made of, run here: declarations of floats and vectors,
// `if` with a block, `return`; arithmetic on floats and vectors (one float with a vector: each component), the
// comparisons, `?:`, swizzles (.x, .xyz, .w), and abs, min, max, clamp, mix and step. Enough to run the lines
// themselves against volumeHandOver, not a GLSL compiler: anything else throws.
function runGLSL(code, variables) {
  const tokens = code.match(/\d+\.\d*(?:e[-+]?\d+)?|\d+(?:e[-+]?\d+)?|[A-Za-z_]\w*|<=|>=|==|[-+*/<>?:(),;{}=.]/g), scope = { ...variables };
  let at = 0, skipping = false;
  const peek = () => tokens[at], take = expected => { const token = tokens[at++]; if (expected && token !== expected) throw new Error(`GLSL: ${expected} expected, ${token} found`); return token; };
  // (Each component of the vectors among `given`, a float standing for every one.)
  const each = (f, ...given) => { const vector = given.find(Array.isArray); return vector ? vector.map((_, i) => f(...given.map(a => Array.isArray(a) ? a[i] : a))) : f(...given); };
  const functions = { abs: a => each(Math.abs, a), min: (a, b) => each(Math.min, a, b), max: (a, b) => each(Math.max, a, b),
    clamp: (a, low, high) => each((x, l, h) => Math.min(Math.max(x, l), h), a, low, high), mix: (a, b, t) => each((x, y, w) => x + (y - x) * w, a, b, t),
    step: (edge, a) => each((e, x) => x < e ? 0 : 1, edge, a) };
  const binary = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '<': (a, b) => a < b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b };
  const levels = [['<', '>', '<=', '>='], ['+', '-'], ['*', '/']];
  const primary = () => {
    const token = take();
    let value;
    if (token === '(') { value = expression(); take(')'); }
    else if (token === '-') value = each(a => -a, primary());
    else if (/^\d/.test(token)) value = Number(token);
    else if (peek() === '(') {
      take('('); const given = [];
      while (peek() !== ')') { given.push(expression()); if (peek() === ',') take(','); }
      take(')');
      if (!functions[token]) throw new Error(`GLSL: no ${token}`);
      value = functions[token](...given);
    } else { if (!(token in scope) && !skipping) throw new Error(`GLSL: no ${token}`); value = scope[token] ?? 0; }
    while (peek() === '.') { take('.'); const letters = take(); const picked = [...letters].map(letter => value['xyzw'.indexOf(letter)]); value = picked.length === 1 ? picked[0] : picked; }
    return value;
  };
  const level = n => {
    if (n === levels.length) return primary();
    let value = level(n + 1);
    while (levels[n].includes(peek())) { const op = take(); value = each(binary[op], value, level(n + 1)); }
    return value;
  };
  const expression = () => { const value = level(0); if (peek() !== '?') return value; take('?'); const yes = expression(); take(':'); const no = expression(); return value ? yes : no; };
  // One statement (`run` false: passed over); a `return` gives { value }.
  const statement = (run = true) => {
    const was = skipping;
    skipping = !run;
    try { return step(run); } finally { skipping = was; }
  };
  const step = run => {
    const token = take();
    if (token === '{') { let done = null; while (peek() !== '}') done = statement(run && !done) ?? done; take('}'); return done; }
    if (token === 'if') { take('('); const condition = expression(); take(')'); return statement(run && !!condition); }
    if (token === 'return') { const value = expression(); take(';'); return run ? { value } : null; }
    if (!['float', 'vec2', 'vec3', 'vec4'].includes(token)) throw new Error(`GLSL: ${token}`);
    do { const name = take(); take('='); const value = expression(); if (run) scope[name] = value; } while (peek() === ',' && take(','));
    take(';');
    return null;
  };
  const block = () => { let done = null; while (at < tokens.length) done = statement(!done) ?? done; return done; };
  return block()?.value;
}

// What a converted mesh's lookup gives near its hand-over (volumeDistances), as
// the shader's own lines give it: volumeHandOver follows them line for line,
// and the shader is made of those lines.
test('a converted mesh\'s hand-over to its far texture: the plain switch unflagged, and flagged no step, no value under the hand-over or over both reads', async () => {
  const { volumeHandOver, VOLUME_HAND_OVER_GLSL } = await load('sdf-raymarch');
  const band = .2, threshold = .15, reads = [-.3, -.17, -.12, -.05, 0, .05, .12, .149, .15, .17, .2, .3, .6];
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene);
  try {
    const objects = [volumeMesh(), sdf('sphere', { position: [.6, 0, 0], blend: .2 })];
    const [source] = sdfPreviewShapes(objects, new Set(objects), undefined, () => ({ near: null, far: null, nearOrigin: new THREE.Vector3(), nearSpacing: .05,
      nearCounts: new THREE.Vector3(8, 8, 8), farOrigin: new THREE.Vector3(), farSpacing: .1, farCounts: new THREE.Vector3(4, 4, 4), band, threshold, cap: 1, stride: 1 }));
    preview.show([previewGroup(source, previewProgram(wasm, source))], 1e-3);
    const text = scene.children.find(child => child.userData.gpuPreview).material.fragmentShader;
    for (let slot = 0; slot < PREVIEW_VOLUMES; slot++) {
      const lookup = text.slice(text.indexOf(`float volumeDistance${slot}(`), text.indexOf(`float volumeBound${slot}(`));
      assert(lookup.includes(`${VOLUME_HAND_OVER_GLSL(slot)}\n  }`), `slot ${slot}'s lookup ends with the lines volumeHandOver follows`);
    }
  } finally { preview.dispose(); }
  for (const stored of [-.3, -.2, -.17, -.12, -.01, 0, .01, .12, .149, .15, .17, .2, .3]) for (const extended of reads) {
    const plain = volumeHandOver(stored, extended, band, threshold, 0), flagged = volumeHandOver(stored, extended, band, threshold, 1);
    const sign = stored < 0 ? -1 : 1, own = Math.abs(stored);
    if (own < threshold) { assert.equal(plain, stored); assert.equal(flagged, stored, 'short of the hand-over, the near value'); continue; }
    assert.equal(plain, sign * Math.max(threshold, Math.abs(extended)), 'unflagged, past the hand-over: the far value, at least the hand-over');
    if (own >= band) assert.equal(flagged, plain, 'flagged, at the band: as unflagged');
    assert(Math.abs(flagged) >= threshold - 1e-12, 'never under the hand-over');
    assert(Math.abs(flagged) <= Math.max(own, Math.abs(extended)) + 1e-12, 'never over the larger of the two reads');
    assert.equal(Math.sign(flagged) || 1, sign, 'the near value\'s side');
  }
  // No step: across the hand-over and up to the band, a near value moving by a hair moves it by about as much.
  for (const extended of reads) for (let own = threshold - .01; own < band + .01; own += .0005) {
    const step = Math.abs(volumeHandOver(own + 1e-5, extended, band, threshold, 1) - volumeHandOver(own, extended, band, threshold, 1));
    assert(step < 1e-5 * (1 + Math.abs(Math.abs(extended) - threshold) / (band - threshold)) + 1e-12, `no step at ${own.toFixed(4)} beside a far value of ${extended}`);
  }
  assert(Math.abs(volumeHandOver(threshold - 1e-7, .3, band, threshold, 0) - volumeHandOver(threshold, .3, band, threshold, 0)) > .1, 'unflagged, the step it always had');
  // The shader's lines themselves, run, give what volumeHandOver gives: unflagged, flagged, widened, inside and
  // outside, within the near texture's box and past it (its outermost texels' middles at 0 and counts - 1).
  let seed = 3;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let n = 0; n < 4000; n++) {
    const bandAt = .1 + random() * .3, spacing = bandAt / (3 + Math.floor(random() * 6)), reachAt = [bandAt + random() * .4, bandAt + random() * .3];
    const flagged = random() < .7 ? 1 : 0, wide = flagged && random() < .6, slot = Math.floor(random() * PREVIEW_VOLUMES);
    const thresholdAt = wide ? Math.max(...reachAt) - spacing : bandAt - spacing;
    const counts = [5 + Math.floor(random() * 20), 5 + Math.floor(random() * 20), 5 + Math.floor(random() * 20)], origin = [random() - .5, random() - .5, random() - .5];
    const p = counts.map((count, axis) => origin[axis] + (random() * (count + 2) - 1.5) * spacing);
    const stored = (random() * 2 - 1) * (wide ? Math.max(...reachAt) * 1.1 : bandAt), extended = (random() * 2 - 1) * .8;
    const top = wide ? reachAt : [bandAt, bandAt], c = p.map((v, axis) => (v - origin[axis]) / spacing);
    const edge = wide ? Math.min(...c.map((v, axis) => Math.min(v, counts[axis] - 1 - v))) : Infinity;
    const expected = volumeHandOver(stored, extended, bandAt, thresholdAt, flagged, top, spacing, edge);
    const got = runGLSL(VOLUME_HAND_OVER_GLSL(slot, wide), { stored, extended, p, near: [...origin, spacing], range: [bandAt, thresholdAt, 1, flagged],
      [`volumeNearCounts${slot}`]: [...counts, top[0]], [`volumeFarCounts${slot}`]: [4, 4, 4, top[1]] });
    assert(Math.abs(got - expected) < 1e-9, `the shader's lines give what volumeHandOver gives (${JSON.stringify({ stored, extended, flagged, wide, top, edge })}: ${got} against ${expected})`);
  }
  // A near texture holding exact distances past its band (volume-texture.ts widen), .5 outside and .3 inside:
  // its own hand-over lies a texel short of each, and it is always flagged.
  const spacing = .05, reach = [.5, .3], wide = (stored, extended, edge) => volumeHandOver(stored, extended, band, .45, 1, reach, spacing, edge);
  for (const extended of reads) {
    for (const stored of [.25, .4, .449, -.2, -.249]) assert.equal(wide(stored, extended), stored, `past the band, short of its own hand-over, the near value (${stored})`);
    assert.equal(wide(.5, extended), Math.max(.45, Math.abs(extended)), 'at its reach outside, the far value, at least its hand-over');
    assert.equal(wide(-.3, extended), -Math.max(.25, Math.abs(extended)), 'and inside, its own');
    for (const top of [.5, -.3]) for (let own = Math.abs(top) - .06; own < Math.abs(top); own += .001) {
      const stored = Math.sign(top) * own, step = Math.abs(wide(stored + Math.sign(top) * 1e-6, extended) - wide(stored, extended));
      assert(step < 1e-4, `no step across its last texel (${stored}, ${extended})`);
    }
    // Its reach outside can pass its box (the band past the grid's domain): past the box, where it reads its
    // outermost texels' exact distances at the box's face, the far value, at least that; within it as before,
    // and no step across its outermost texel (`edge`: texels in from their middles).
    for (const stored of [.21, .3, .44, .5]) {
      assert.equal(wide(stored, extended, 0), Math.max(Math.min(stored, .45), Math.abs(extended)), `past its box (${stored}, ${extended})`);
      assert.equal(wide(stored, extended, 1), wide(stored, extended), 'a texel in, as with no box');
      for (let edge = -.5; edge < 1.5; edge += .01) {
        const step = Math.abs(wide(stored, extended, edge + 1e-5) - wide(stored, extended, edge));
        assert(step <= 1e-5 * Math.abs(wide(stored, extended, -1) - wide(stored, extended)) + 1e-12, `no step across its outermost texel (${stored}, ${extended}, ${edge.toFixed(2)})`);
      }
    }
  }
});

// Only a slot whose near texture reaches past its band outside reads how far
// inside its box the point is: every other draws by the lines it had.
test('a widened converted mesh\'s lookup goes over to its far texture past its near texture\'s box; no other lookup changes', async () => {
  const { VOLUME_HAND_OVER_GLSL } = await load('sdf-raymarch');
  // (A blend of .8 asks it to hold exact distances .2 out, which with two texels passes its band.)
  const band = .2, threshold = .15, objects = [volumeMesh(), sdf('sphere', { position: [.6, 0, 0], blend: .8 })];
  // (Its hand-over as volume-textures.ts upload gives it: a texel short of the farther reach.)
  const textures = reach => () => ({ near: null, far: null, nearOrigin: new THREE.Vector3(), nearSpacing: .05, nearCounts: new THREE.Vector3(8, 8, 8),
    farOrigin: new THREE.Vector3(), farSpacing: .1, farCounts: new THREE.Vector3(4, 4, 4), band, threshold: reach ? Math.max(band, ...reach) - .05 : threshold, cap: 1, stride: 1, ...(reach ? { reach } : {}) });
  const shader = (reach, shapes = objects, uniforms) => {
    const scene = new THREE.Scene(), preview = createRaymarchPreview(scene);
    try {
      const [source] = sdfPreviewShapes(shapes, new Set(shapes), undefined, textures(reach));
      preview.show([previewGroup(source, previewProgram(wasm, source))], 1e-3);
      const { material } = scene.children.find(child => child.userData.gpuPreview);
      uniforms?.(material.uniforms);
      return material.fragmentShader;
    } finally { preview.dispose(); }
  };
  const lookup = (text, slot) => text.slice(text.indexOf(`float volumeDistance${slot}(`), text.indexOf(`float volumeBound${slot}(`));
  const plain = shader(), inside = shader([band, .35]), outside = shader([.3, band]);
  assert.notEqual(VOLUME_HAND_OVER_GLSL(0, true), VOLUME_HAND_OVER_GLSL(0));
  assert.equal(inside, plain, 'widened inside alone: no box to pass, the same shader');
  assert(lookup(outside, 0).includes(`${VOLUME_HAND_OVER_GLSL(0, true)}\n  }`), 'widened outside: its lookup reads its box');
  for (let slot = 1; slot < PREVIEW_VOLUMES; slot++) assert.equal(lookup(outside, slot), lookup(plain, slot), `slot ${slot}'s as it was`);
  assert.equal(outside.replace(lookup(outside, 0), ''), plain.replace(lookup(plain, 0), ''), 'and the rest of the shader');
  // In a bent group (software WebGL lost the page its graphics context drawing those lines there, through the
  // bent shader that stands in for its own program) a widened near texture is drawn as one of its band: its
  // values to the band are the same, and past it the far one is taken, as it was.
  const pushed = volumeMesh(), bent = [pushed, sdf('sphere', { position: [.6, 0, 0], blend: .8 }), deformer('field', pushed)];
  let reaches;
  const widened = shader([.3, .35], bent, uniforms => { reaches = [uniforms.volumeNearCounts0.value.w, uniforms.volumeFarCounts0.value.w, ...uniforms.volumeRange0.value.toArray().slice(1, 2), uniforms.volumeRange0.value.w]; });
  assert.equal(lookup(widened, 0), lookup(shader(undefined, bent), 0), 'bent: its lookup as its band\'s');
  assert.deepEqual(reaches.map(v => Math.round(v * 1e9) / 1e9), [band, band, threshold, 1], 'its band both ways, and its hand-over, gradually');
});

// A bake (main-bake.ts) waits for its object's textures before it is shown, so that its first frame draws it:
// it asks through the same function that frame does (volumeAsk, sdfPreviewShapes and volumeReach), so no second
// build follows. A wall with a blend, a blended cutter and a wide blend, as the first frame asks.
test('a bake asks for its object\'s textures as its first frame does', async () => {
  const { volumeAsk } = await load('sdf');
  const frame = (objects, mesh) => { let asked = null; sdfPreviewShapes(objects, new Set(objects), undefined, (shape, reach, near) => { if (shape === mesh) asked = { reach, near: near ?? [0, 0] }; return null; }); return asked; };
  const walled = volumeMesh([0, 0, 0], .06); walled.userData.sdf.wall = .12;
  const cutter = sdf('cube', { position: [.3, 0, 0], blend: .2, operation: 'subtract' });
  const wide = volumeMesh(), ball = sdf('sphere', { position: [.6, 0, 0], blend: .8 });
  for (const [objects, mesh] of [[[walled], walled], [[walled, cutter], walled], [[wide, ball], wide], [[wide], wide]]) {
    const asked = volumeAsk(objects, mesh);
    assert.deepEqual(asked, frame(objects, mesh));
    assert.ok(asked && asked.reach >= 0);
  }
  assert.ok(volumeAsk([wide, ball], wide).near[0] > 0, 'a wide blend: widened');
});

// The bake's own lines (main-bake.ts, from its first frame's ask to the textures it waits for), run here with the
// scene as it stands before the bake: what they ask for is what the baked object's first frame asks once its form
// is hidden and it is placed, a neighbour left live and blended with it included, and cutters left cutting it.
test('the bake waits for the textures its object\'s first frame asks, with what is left live about it', async () => {
  const { volumeAsk, normalizeSDF } = await load('sdf');
  const { withDescendants } = await load('hierarchy');
  const { shellForm } = await load('export-selection');
  const ts = (await import('typescript')).default;
  const source = readFileSync(new URL('../src/main-bake.ts', import.meta.url), 'utf8');
  const from = source.indexOf('        // (As its first frame will ask for them'), to = source.indexOf('\n        if (job.cancelled) throw bakeCancelled();', from);
  assert.ok(from > 0 && to > from, 'the bake\'s ask, in main-bake.ts');
  const passage = ts.transpileModule(source.slice(from, to), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const AsyncFunction = (async () => {}).constructor;
  const bake = async (objects, form, cutters, blend) => {
    const mesh = volumeMesh([0, 0, 0], blend), got = [];
    // (`stowedOf` as main-bake.ts has it.)
    const scope = { mesh, objects, cutters, wall: 0, blend, options: { stowing: () => form }, stowedOf: given => shellForm([], objects, given), withDescendants, volumeAsk, normalizeSDF,
      volumeDescriptor: () => ({ settings: { voxelSize: .05, bandVoxels: 4 }, source: { key: 'baked', grid: new Uint8Array(1), positions: new Float32Array(9) } }),
      volumeTextures: { get: (...given) => { got.push(given); return {}; }, built: async () => {} }, job: { cancelled: false }, bakeCancelled: () => new Error('cancelled') };
    await new AsyncFunction(...Object.keys(scope), passage)(...Object.values(scope));
    assert.equal(got.length, 1);
    // (Then the bake hides its form and places it: its first frame's ask.)
    for (const shape of form) shape.userData.hidden = true;
    const after = [...objects, mesh];
    let asked = null;
    sdfPreviewShapes(after, new Set(after), undefined, (shape, reach, near) => { if (shape === mesh) asked = { reach, near: near ?? [0, 0] }; return null; });
    for (const shape of form) delete shape.userData.hidden;
    return { reach: got[0][4], near: got[0][8] ?? [0, 0], frame: asked };
  };
  const form = () => sdf('sphere', { blend: .8 }), neighbour = () => sdf('sphere', { position: [.6, 0, 0], blend: .8 });
  // A neighbour not baked, left live, blended widely with it: widened, as its first frame asks.
  const [a, b] = [form(), neighbour()], alongside = await bake([a, b], [a], [], .8);
  assert.deepEqual({ reach: alongside.reach, near: alongside.near }, alongside.frame, 'a neighbour left live');
  assert.ok(alongside.near[0] > 0, 'widened for the neighbour\'s blend');
  // Both baked: nothing left to blend with, nothing widened.
  const [c, d] = [form(), neighbour()], alone = await bake([c, d], [c, d], [], .8);
  assert.deepEqual({ reach: alone.reach, near: alone.near }, alone.frame, 'both baked');
  // A blended cutter left cutting it, and a hidden shape that takes no part.
  const [e, f] = [form(), neighbour()], cutter = sdf('cube', { position: [.3, 0, 0], blend: .2, operation: 'subtract' }), hidden = neighbour();
  hidden.userData.hidden = true;
  const cut = await bake([e, f, cutter, hidden], [e, f], [cutter], .8);
  assert.deepEqual({ reach: cut.reach, near: cut.near }, cut.frame, 'a cutter left live');
  // A group baked, the shape in it blended widely, beside a neighbour blended narrowly: what is in the group
  // goes with it.
  const group = locator(), inside = sdf('sphere', { blend: .8, parent: group }), near = sdf('sphere', { position: [.6, 0, 0], blend: .1 });
  const grouped = await bake([group, inside, near], [group], [], .1);
  assert.deepEqual({ reach: grouped.reach, near: grouped.near }, grouped.frame, 'a group baked');
});

test('a converted mesh without textures yet, or a group with too many, is left to its meshes', () => {
  const volume = volumeMesh(), sphere = sdf('sphere', { position: [.6, 0, 0], blend: .2 }), undrawable = new Set();
  assert.deepEqual(sdfPreviewShapes([volume, sphere], new Set([sphere]), undrawable, () => null), [null]);
  assert.deepEqual(undrawable, new Set([volume, sphere]), 'the group meshes as before');
  const many = Array.from({ length: PREVIEW_VOLUMES + 1 }, (_, i) => volumeMesh([i * .3, 0, 0], .2)), textures = texturesFor(many);
  const [crowded] = sdfPreviewShapes(many, new Set(many), undefined, mesh => textures.get(mesh));
  assert.equal(crowded.shapes.length, many.length);
  assert.equal(drawn(crowded), null, `more than ${PREVIEW_VOLUMES} converted meshes in a group`);
});

/** An unbent group's interpreter without the rules that light its shapes smoothly (volume-shading.ts): the shader it had
 * before there were any. It holds a Cage's in each texture slot, a Cage in the group or not, but in those of `ticked`
 * meshes, which have a rule of their own; `crisp`: the slots read with Crisp edges. */
async function withoutLight(shader, ticked = 0, crisp = 0) {
  const { shadedGradientGLSL } = await load('volume-shading'), slots = 2 ** PREVIEW_VOLUMES - 1, rules = shadedGradientGLSL(ticked | (slots & ~ticked) << PREVIEW_VOLUMES, crisp, PREVIEW_VOLUMES);
  assert.equal(shader.split(rules).length, 2, 'it holds those rules, once');
  // (They are asked for in one place, before the picture and a render's normals part: each had the crease rule's for itself.)
  const asked = /\n    \/\/ \(Asked for once[^\n]*\n[^\n]*\n    vec2 there = value;\n    if \(pickPass > 0\.5\) there = field\(point\);\n    vec3 gradient = shadedGradient\(point, fineStep, h, there\);\n/;
  const places = [[asked, '\n'], ['vec4(normalize(gradient), thickness)', 'vec4(normalize(surfaceGradient(point, fineStep, h, value.x)), thickness)'],
    ['\n    vec3 shaded = shade(point, gradient, value.y);', '\n    vec3 gradient = surfaceGradient(point, fineStep, h, value.x);\n    vec3 shaded = shade(point, gradient, value.y);']];
  // (A soft selection's gradient lies behind a define of its own, which no plain program sets: soft-tint.test.mjs. And a
  // Field that flows lies behind FLOWS, which only a group that holds one sets.)
  // (And the room for more Fields and Lattices behind MANY, taken out first: it stands within FLOWS.)
  return withoutDefine(withoutDefine(places.reduce((text, [asks, was]) => { assert.equal(text.split(asks).length, 2, String(asks)); return text.replace(asks, was); }, withoutDefine(shader.replace(rules, ''), 'MANY')), 'SOFT_TINT'), 'FLOWS');
}

// Crisp edges (a converted object's tick): its near texture holds two values a
// texel, and its slot's lookup joins them after its one read. A group with no
// such mesh is drawn by the shader it always had, to the letter: the digests
// below were taken from the source before Crisp edges existed (and taken again
// on 13 December, when each slot's lookup gained its gradual hand-over to the
// far texture, volumeDistances: those lines and a comment are all that changed;
// and again when that hand-over learnt of a near texture widened past its band:
// those lines alone; since 25 December, when it came to hold the rule that
// lights a Cage's curves, that rule is taken out first: withoutLight).
test('a group with no Crisp edges is drawn by the shader it always had; one with them joins two values in that mesh\'s lookup alone, with no further read', async () => {
  const { createHash } = await import('node:crypto');
  const { specializedProgram, programKey, crispSlots } = await load('sdf-raymarch');
  const sha = text => createHash('sha256').update(text).digest('hex');
  const held = crisp => ({ near: null, far: null, nearOrigin: new THREE.Vector3(), nearSpacing: .05, nearCounts: new THREE.Vector3(8, 8, 8), farOrigin: new THREE.Vector3(), farSpacing: .1,
    farCounts: new THREE.Vector3(4, 4, 4), band: .2, threshold: .15, cap: 1, stride: 1, ...(crisp ? { crisp: true } : {}) });
  const a = volumeMesh(), b = volumeMesh([.4, 0, 0], .2), ball = sdf('sphere', { position: [.6, 0, 0], blend: .3 });
  // (Shapes fold in the order of their ids: named, so that the group's own code is the one whose digest was taken.)
  [a, b, ball].forEach((mesh, index) => { mesh.uuid = `00000000-0000-4000-8000-00000000000${index}`; });
  const group = ticked => {
    const textures = new Map([[a, held(false)], [b, held(ticked)]]);
    const [source] = sdfPreviewShapes([a, b, ball], new Set([a, b, ball]), undefined, mesh => textures.get(mesh) ?? null);
    return previewGroup(source, previewProgram(wasm, source));
  };
  const plain = group(false), crisp = group(true);
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene);
  preview.show([plain], 1e-3);
  const box = scene.children.find(child => child.userData.gpuPreview), before = box.material, drawn = before.fragmentShader, text = await withoutLight(drawn);
  assert.equal(text.length, 101890); assert.equal(sha(text), '60209afe227189152ce80e9cf779482c3e3bf26f655ab8cda17c72fb64c76f8d');
  assert.equal(programKey(plain), '0 1.0.6s0 1.1.6s1 1.2.0S '); assert.equal(sha(specializedProgram(plain).code), 'e69144cbfc9aa7e38df715ad687327fbd0e2c68158cfe992b928cf930a2499f3');
  assert.equal(crispSlots(plain.volumes), 0); assert.equal(text.includes('vec2 faces'), false);
  // With the tick on the second mesh: another material, whose shader differs in that slot's lookup alone.
  assert.equal(crispSlots(crisp.volumes), 2); assert.equal(programKey(crisp), '0 1.0.6s0 1.1.6s1c 1.2.0S ');
  assert.equal(specializedProgram(crisp).code, specializedProgram(plain).code, 'the group\'s own steps are the same: they call the slot\'s lookup');
  preview.show([crisp], 1e-3);
  const joined = await withoutLight(box.material.fragmentShader, 0, 2);
  assert.notEqual(box.material, before); assert.equal(box.material.userData.crisp, 2);
  const lookup = (shader, slot) => shader.slice(shader.indexOf(`float volumeDistance${slot}(`), shader.indexOf(`float volumeBound${slot}(`));
  assert.equal(lookup(joined, 0), lookup(text, 0)); assert.equal(lookup(joined, 2), lookup(text, 2));
  assert.match(lookup(joined, 1), /vec2 faces = textureLod\(volumeNear1, [^;]+\)\.rg;\s+float stored = range\.x \* min\(max\(faces\.x, faces\.y - 1\.0\), faces\.y \+ 1\.0\);/);
  const reads = shader => shader.match(/textureLod\(/g).length;
  assert.equal(reads(lookup(joined, 1)), reads(lookup(text, 1)), 'one near read and one far, as before');
  assert.equal(joined.replace(lookup(joined, 1), lookup(text, 1)), text, 'nothing else in the shader differs');
  // And back: the material it had, with the shader it had.
  preview.show([plain], 1e-3);
  assert.equal(box.material, before); assert.equal(box.material.fragmentShader, drawn);
  preview.dispose();
});

// Smooth shading (a converted object's tick): where the mesh alone decides
// the surface its normal is read from its near texture by a rule of its own
// (volume-shading.ts), after the ray has found the surface as it always did.
// A group with no such mesh is drawn by the shader it always had, to the
// letter (the same digest as above, taken before either tick existed; a Cage's
// rule, which every interpreter of an unbent group holds, taken out first).
// Seen failing with a Cage's rule in a ticked mesh's slot too.
test('a group with no Smooth shading is drawn by the shader it always had; one with it shades that mesh by the rule, and reads nothing more to find the surface', async () => {
  const { createHash } = await import('node:crypto');
  const { specializedProgram, programKey, smoothSlots, crispSlots } = await load('sdf-raymarch');
  const { shadedGradientGLSL, volumeShadeGLSL } = await load('volume-shading');
  const sha = text => createHash('sha256').update(text).digest('hex');
  const held = (crisp, band = .2) => ({ near: null, far: null, nearOrigin: new THREE.Vector3(), nearSpacing: .05, nearCounts: new THREE.Vector3(8, 8, 8), farOrigin: new THREE.Vector3(), farSpacing: .1,
    farCounts: new THREE.Vector3(4, 4, 4), band, threshold: band - .05, cap: 1, stride: 1, ...(crisp ? { crisp: true } : {}) });
  const a = volumeMesh(), b = volumeMesh([.4, 0, 0], .2), ball = sdf('sphere', { position: [.6, 0, 0], blend: .3 });
  [a, b, ball].forEach((mesh, index) => { mesh.uuid = `00000000-0000-4000-8000-00000000000${index}`; });
  const group = (ticked, crisp = false, band) => {
    b.userData.volume = { ...b.userData.volume, smoothShading: ticked };
    const textures = new Map([[a, held(false)], [b, held(crisp, band)]]);
    const [source] = sdfPreviewShapes([a, b, ball], new Set([a, b, ball]), undefined, mesh => textures.get(mesh) ?? null);
    assert.equal(source.shapes[1].shaded, ticked || undefined); assert.equal('shaded' in source.shapes[0], false);
    return previewGroup(source, previewProgram(wasm, source));
  };
  const plain = group(false), smooth = group(true);
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene);
  preview.show([plain], 1e-3);
  const box = scene.children.find(child => child.userData.gpuPreview), before = box.material, drawn = before.fragmentShader, text = await withoutLight(drawn);
  assert.equal(text.length, 101890); assert.equal(sha(text), '60209afe227189152ce80e9cf779482c3e3bf26f655ab8cda17c72fb64c76f8d');
  assert.equal(smoothSlots(plain), 0); assert.equal(programKey(plain), '0 1.0.6s0 1.1.6s1 1.2.0S ');
  assert.deepEqual([...plain.sizes.subarray(0, 8)], [0, 0, 0, 0, 1, 0, 0, 0]);
  // With the tick on the second mesh: its second size says so, and the group is drawn by another material.
  assert.deepEqual([...smooth.sizes.subarray(0, 8)], [0, 0, 0, 0, 1, 1, 0, 0]);
  assert.equal(smoothSlots(smooth), 2); assert.equal(programKey(smooth), '0 1.0.6s0 1.1.6s1h 1.2.0S ');
  assert.equal(specializedProgram(smooth).code, specializedProgram(plain).code, 'the group\'s own steps are the same: the field is what it was');
  preview.show([smooth], 1e-3);
  const shaded = box.material.fragmentShader;
  assert.notEqual(box.material, before); assert.equal(box.material.userData.smooth, 2 + 8 * 5, 'its own rule, and a Cage\'s in the two other slots'); assert.equal('crisp' in box.material.userData, false);
  // The rule for that slot alone (its group's own program holds no other), and one place asks for it, for the picture and a render's normals.
  const rule = shadedGradientGLSL(2, 0, 3);
  assert.match(rule, /float volumeShade1\(/); assert.equal(/volumeShade[02]\(|volumeNear[02]\b/.test(rule), false);
  assert.ok(shaded.includes(volumeShadeGLSL(1, false)));
  assert.equal(await withoutLight(shaded, 2), text, 'nothing else in the shader differs: the ray finds the surface by the same lookups, with the same reads in its loop');
  // (Where it stands aside, the crease rule as it was; and it is asked for the mesh that owns the point, under no mirror, and not
  // while draft Analysis or Matrix colours the form by its normal. A bent group's shader never holds it: cage-lighting.test.mjs.)
  assert.match(rule, /vec2 value\) \{\s+int i = int\(value\.y \+ 0\.5\);\s+float took = 0\.0;\s+vec3 lit = vec3\(0\.0\);\s+if \(analysis == 0 && mirrorCount == 0 && head\[i\]\.x > 5\.5 && sizes\[i\]\.y > 0\.5\) \{/);
  assert.match(rule, /return mix\(surfaceGradient\(p, fine, h, value\.x\), lit, took\);\s+\}$/);
  // With Crisp edges too: the rule's readings join the two values, as the lookup does.
  const both = group(true, true);
  assert.equal(smoothSlots(both), 2); assert.equal(crispSlots(both.volumes), 2); assert.equal(programKey(both), '0 1.0.6s0 1.1.6s1ch 1.2.0S ');
  preview.show([both], 1e-3);
  assert.deepEqual(box.material.userData, { crisp: 2, smooth: 2 + 8 * 5 });
  assert.match(box.material.fragmentShader, /float volumeNearAt1\(vec3 c\) \{\s+vec2 faces = textureLod\(volumeNear1, c, 0\.0\)\.rg;\s+return min\(max\(faces\.x, faces\.y - 1\.0\), faces\.y \+ 1\.0\);/);
  // A texture whose band is under two of its texels cannot hold the rule's readings: drawn as without the tick.
  const thin = group(true, false, .09);
  assert.equal(smoothSlots(thin), 0); assert.equal(programKey(thin), programKey(plain));
  // And back: the material it had, with the shader it had.
  preview.show([group(false)], 1e-3);
  assert.equal(box.material, before); assert.equal(box.material.fragmentShader, drawn);
  preview.dispose();
});

// The frame's grouping (src/main.ts previewVolume and the frame loop's
// regroup, cut out and run with the real sdfPreviewShapes and previewGroup).
// What Stats → To SDF display and To SDF boxes, and Options' Detail, say of
// the converted meshes drawn comes from `volumesShown`. A converted mesh
// asked for its textures in a group then left to its mesh (mirrored unlike
// the rest of it, or one of more than the card draws together) is not drawn.
test('converted meshes in groups left to their meshes are not among those the display shows', async () => {
  const { default: ts } = await import('typescript');
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const cut = (from, to) => {
    const start = source.indexOf(from), end = source.indexOf(to, start);
    assert.ok(start > 0 && end > start, `main.ts holds "${from.trim()}"`);
    return ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  };
  const lookup = cut('  const previewVolume = (mesh: THREE.Mesh, reach: number, near?: readonly [number, number]) => {', '  // A converted mesh drawn without a mesh, whose textures need a grid the');
  const grouping = cut('      const regroup = () => {', '      // What it cannot draw is meshed (meshlessModels), from the next frame,');
  const frame = objects => {
    const volumesShown = new Map();
    const scope = { objects, drawn: new Set(objects.filter(mesh => mesh.userData.kind.startsWith('sdf-'))), volumesShown,
      volumeFor: mesh => ({ volume: { cap: 1, name: mesh.uuid }, own: true }), sdfPreviewShapes, previewProgram, wasm, previewGroup, previewRefusal,
      selection: () => 0, raymarch: { warps: true, roomy: true }, tightVolumes: true, pure: true, previewGroups: null, renderMode: { active: false },
      selected: [], checkGroups: false, viewport: { dataset: {} }, groupsDiffer: () => null, meshedWhy: [], previewed: [], isGridShape };
    const run = new Function(...Object.keys(scope), `let volumesWaiting = false;\n${lookup}\n${grouping}\nreturn { previewed, why: meshedWhy };`);
    const { previewed, why } = run(...Object.values(scope));
    return { shown: [...volumesShown.keys()], drawn: previewed.length, why };
  };
  const alone = volumeMesh();
  assert.deepEqual(frame([alone]), { shown: [alone.uuid], drawn: 1, why: [] }, 'drawn: shown');
  // Blended into an ear under a Symmetry it is not under: the group is left to its mesh.
  const head = volumeMesh(), mirror = locator({ kind: 'symmetry' }), ear = sdf('sphere', { position: [.7, 0, 0], scale: [.3, .3, .3], blend: .2, parent: mirror });
  assert.deepEqual(frame([head, mirror, ear]), { shown: [], drawn: 0, why: ['some of its shapes are mirrored and others are not'] });
  // Four blended into one: more than the card draws together.
  const four = Array.from({ length: PREVIEW_VOLUMES + 1 }, (_, i) => volumeMesh([i * .3, 0, 0], .2)), crowded = frame(four);
  assert.deepEqual([crowded.shown, crowded.drawn, crowded.why], [[], 0, [`more than ${PREVIEW_VOLUMES} converted meshes combine in it`]]);
  // Beside one left to its mesh, one drawn is still shown.
  const apart = volumeMesh([10, 0, 0]), beside = frame([...four, apart]);
  assert.deepEqual([beside.shown, beside.drawn], [[apart.uuid], 1]);
});

// Deformers (sdf-warp.ts): a lattice or Field, as main.ts makes them.
function deformer(kind, parent, { offsets = Array(81).fill(0), field = {}, position = [0, 0, 0], scale = [1, 1, 1] } = {}) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind, parentId: parent?.uuid ?? null };
  if (kind === 'lattice') mesh.userData.lattice = { targets: null, offsets };
  else { mesh.userData.fieldTargets = null; mesh.userData.field = { radius: 2, strength: 1, translation: [0, .3, 0], rotation: [0, 0, 0], scale: [1, 1, 1], ...field }; }
  mesh.position.fromArray(position); mesh.scale.fromArray(scale); mesh.updateMatrixWorld();
  return mesh;
}
const lifted = (point = 13, by = .2) => { const offsets = Array(81).fill(0); offsets[point * 3 + 1] = by; return offsets; };

// A converted mesh takes Fields alone: anything else bending, mirroring or
// copying it is `unsupported` (volume-source.ts), the mesher refuses it, and
// main.ts volumeFor gives it no textures. One bent by a Lattice, or mirrored
// by a Symmetry, is left to its mesh for that, and Stats says so: not that
// the graphics card has no textures for it.
test('a converted mesh bent by a Lattice or mirrored by a Symmetry is said to be so, not to lack textures on the graphics card', async () => {
  const { volumeDescriptor } = await load('volume-source');
  // (As main.ts volumeFor: no textures for a converted mesh under a modifier it does not take.)
  const lookup = objects => mesh => volumeDescriptor(mesh, objects).unsupported?.length ? null : { cap: 1, name: mesh.uuid };
  const reason = (objects, volume) => {
    const why = [];
    assert.deepEqual(sdfPreviewShapes(objects, new Set([volume]), new Set(), lookup(objects), undefined, why), [null], 'left to its mesh');
    return why;
  };
  const bent = volumeMesh(), lattice = deformer('lattice', bent, { offsets: lifted(), scale: [2, 2, 2] });
  assert.deepEqual(reason([bent, lattice], bent), ['a converted mesh in it is bent by a Lattice, which converted meshes do not take (only Fields bend them)']);
  const mirror = locator({ kind: 'symmetry' }), half = volumeMesh([1, 0, 0]);
  half.userData.parentId = mirror.uuid;
  assert.deepEqual(reason([mirror, half], half), ['a converted mesh in it is mirrored by a Symmetry, which converted meshes do not take (only Fields bend them)']);
  const both = volumeMesh([1, 0, 0]), bends = deformer('lattice', both, { offsets: lifted(), position: [1, 0, 0], scale: [2, 2, 2] });
  both.userData.parentId = mirror.uuid;
  assert.deepEqual(reason([mirror, both, bends], both), ['a converted mesh in it is bent by a Lattice and mirrored by a Symmetry, which converted meshes do not take (only Fields bend them)']);
  // A Field it takes, on the graphics card as in the mesher: drawn.
  const fielded = volumeMesh(), field = deformer('field', fielded);
  assert.ok(sdfPreviewShapes([fielded, field], new Set([fielded]), new Set(), lookup([fielded, field]))[0], 'bent by a Field: drawn');
  // Without textures for want of them (they could not be made): as before.
  const plain = volumeMesh(), why = [];
  assert.deepEqual(sdfPreviewShapes([plain], new Set([plain]), new Set(), () => null, undefined, why), [null]);
  assert.deepEqual(why, ['a converted mesh in it has no textures on this graphics card']);
});

test('a lattice bending a whole group is drawn: one stack, bending its finished surface, its box grown as far as the lattice moves it', () => {
  const group = locator(), a = sdf('sphere', { parent: group }), b = sdf('cube', { position: [.8, 0, 0], parent: group });
  const lattice = deformer('lattice', group, { offsets: lifted(), position: [.4, 0, 0], scale: [3, 2, 2] });
  const objects = [group, a, b, lattice], [source] = sources(objects, [a]);
  assert.equal(source.warps.length, 1); assert.equal(source.warps[0][0].id, lattice.uuid);
  assert.equal(source.whole, true, 'one stack bends every shape: the group blends at rest, then bends (sdfBentWhole)');
  assert.deepEqual(source.shapes.map(shape => shape.warp), [0, 0]);
  // The middle point lifted .2 of the cage's 2 units of height: .4 at most.
  for (const shape of source.shapes) assert(shape.bounds.containsBox(new THREE.Box3().setFromObject(shape.mesh).expandByScalar(.4 - 1e-6)), 'grown by the reach');
  const unbent = drawn(sources([locator(), sdf('sphere'), sdf('cube', { position: [.8, 0, 0] })])[0]);
  const bent = drawn(source);
  assert.equal(bent.deformers.count, 1); assert.equal(bent.deformers.stackCount, 1); assert.equal(bent.whole, true);
  assert.deepEqual(Array.from(bent.deformers.stacks.slice(0, 4)), [0, -1, -1, -1]);
  assert.deepEqual(Array.from(bent.deformers.data.slice(0, 4)), [0, 3, 3, 3], 'a lattice of 3 x 3 x 3 points');
  assert.equal(bent.deformers.offsets[13 * 4 + 1], Math.fround(.2), 'its points\' offsets, four floats a point');
  assert.deepEqual(Array.from(bent.deformers.frames.slice(0, 16)), Array.from(new Float32Array(lattice.matrixWorld.elements)));
  for (let i = 0; i < 2; i++) assert.equal(Math.floor(bent.extras[i * 4 + 2] / 4), 1, 'each shape marked with its warp (index + 1)');
  assert.equal(bent.extras[2] % 4, unbent.extras[2], 'beside its material slot');
  assert(Math.abs(bent.lipschitz / unbent.lipschitz - 1.5) < 1e-6, 'shorter steps where the bend squeezes space');
  assert(bent.warpBounds.containsBox(bent.bounds), 'the warp covers the drawn box');
  // Without warps (a renderer that cannot solve them), it is left to its meshes.
  assert.equal(previewGroup(source, previewProgram(wasm, source), () => 0, false), null);
});

test('a lattice on one of two blended shapes bends that shape alone, before they blend', () => {
  const cube = sdf('cube'), sphere = sdf('sphere', { position: [.9, 0, 0] });
  const lattice = deformer('lattice', sphere, { offsets: lifted(16), position: [.9, 0, 0], scale: [2.2, 2.2, 2.2] });
  const [source] = sources([cube, sphere, lattice], [cube]);
  assert.equal(source.shapes.length, 2, 'one group: they blend');
  assert.equal(source.whole, false);
  assert.equal(source.shapes.find(shape => shape.mesh === sphere).warp, 0);
  assert.equal(source.shapes.find(shape => shape.mesh === cube).warp, undefined);
  const group = drawn(source), index = mesh => source.shapes.findIndex(shape => shape.mesh === mesh);
  assert.equal(Math.floor(group.extras[index(sphere) * 4 + 2] / 4), 1);
  assert.equal(Math.floor(group.extras[index(cube) * 4 + 2] / 4), 0, 'the cube is not bent');
  // An identity lattice bends nothing: no stack at all.
  lattice.userData.lattice.offsets = Array(81).fill(0);
  assert.equal(sources([cube, sphere, lattice], [cube])[0].warps, undefined);
});

test('a Field and a lattice: a stack for each set of deformers, in order; more than the shader takes is left to its meshes', () => {
  const group = locator(), a = sdf('sphere', { parent: group }), b = sdf('sphere', { position: [.7, 0, 0], parent: group });
  const lattice = deformer('lattice', group, { offsets: lifted(), position: [.35, 0, 0], scale: [3, 2, 2] });
  const field = deformer('field', a);
  const objects = [group, a, b, lattice, field], [source] = sources(objects, [a]);
  assert.equal(source.warps.length, 2); assert.equal(source.whole, false, 'a Field bends each shape before it blends');
  const stackOf = mesh => source.warps[source.shapes.find(shape => shape.mesh === mesh).warp].map(deformation => deformation.id);
  assert.deepEqual(new Set(stackOf(a)), new Set([lattice.uuid, field.uuid]));
  assert.deepEqual(stackOf(b), [lattice.uuid]);
  const drawnGroup = drawn(source);
  assert.equal(drawnGroup.deformers.count, 2, 'the lattice once, for both stacks');
  assert.deepEqual(Array.from(drawnGroup.deformers.data.slice(4, 8)), [1, 2, 1, 1], 'the Field: its radius, its strength and its one step');
  // A third stack (another Field on a third shape) is more than the shader takes.
  const c = sdf('sphere', { position: [-.7, 0, 0], parent: group }), second = deformer('field', c);
  const [crowded] = sources([...objects, c, second], [a]);
  assert.equal(crowded.warps.length, 3);
  assert.equal(drawn(crowded), null);
});

// (28 December: with the lines of a Field that flows in every bent group's program, software WebGL lost the page its
// graphics context over groups that hold none.)
test('only a group that holds a Field that flows is drawn by the programs that hold its lines, from the start of its pull', () => {
  const renderer = { capabilities: {}, extensions: { has: () => true }, autoClear: true,
    getRenderTarget: () => null, getActiveCubeFace: () => 0, setRenderTarget() {}, render() {} };
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene, renderer);
  const group = locator(), a = sdf('sphere', { parent: group }), field = deformer('field', a), lattice = deformer('lattice', group, { offsets: lifted(), scale: [2, 2, 2] });
  const show = objects => {
    const packed = drawn(sources(objects, [a])[0]); assert.ok(packed, 'drawn on the GPU');
    preview.show([packed], 1e-3);
    return scene.children.find(child => child.userData.gpuPreview).material;
  };
  // On a card with the room: more Fields than three, and one that flows, by the program that holds more.
  const more = Array.from({ length: 4 }, () => deformer('field', a)), [crowded] = sources([group, a, ...more], [a]), roomy = previewGroup(crowded, previewProgram(wasm, crowded), undefined, true, true);
  assert.equal(previewGroup(crowded, previewProgram(wasm, crowded), undefined, true, false), null, 'its mesh, on any other');
  preview.show([roomy], 1e-3); const wide = scene.children.find(child => child.userData.gpuPreview).material;
  assert.ok('MANY' in wide.defines && !('FLOWS' in wide.defines)); assert.equal(wide.uniforms.stackSize.value[0], 4); assert.equal(wide.uniforms.deformerInverse.value.length, 12 * 16);
  const plain = show([group, a, field]), both = show([group, a, field, lattice]);
  assert.ok(!('MANY' in plain.defines));
  assert.equal(plain, both, 'an ordinary Field, with a lattice or without: the one bent program');
  assert.ok('WARPED' in plain.defines && !('FLOWS' in plain.defines));
  field.userData.field.flow = true;
  const flowing = show([group, a, field]);
  assert.ok('WARPED' in flowing.defines && 'FLOWS' in flowing.defines, 'however short its move');
  assert.equal(show([group, a, field, lattice]), flowing);
  assert.equal(show([group, a, lattice]), plain, 'and the other again without it');
  assert.ok(!('WARPED' in show([group, a]).defines));
  // Pulled on within one count of steps only the last step differs: the soft shade and the shadows are drawn anew all the same.
  const revisions = [2.05, 2.1, 2.15, 2.2].map(up => { field.userData.field.translation = [0, up * 2, 0]; show([group, a, field]); const key = []; preview.depthKey(key); return key.join(); });
  assert.equal(new Set(revisions).size, 4, 'each pose of a pull is a surface of its own');
});

test('a drawn box keeps a material for bent groups and one for the rest, and solves its warp again only when its deformers change', () => {
  // A stand-in for the renderer: what the warp pass asks of it (sdf-warp.ts).
  const layers = [];
  const renderer = { capabilities: {}, extensions: { has: () => true }, autoClear: true,
    getRenderTarget: () => null, getActiveCubeFace: () => 0, setRenderTarget(target, layer) { if (target) layers.push(layer); }, render() {} };
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene, renderer);
  assert.equal(preview.warps, true);
  const group = locator(), a = sdf('sphere', { parent: group }), lattice = deformer('lattice', group, { offsets: lifted(), scale: [2, 2, 2] });
  const bent = () => drawn(sources([group, a, lattice], [a])[0]), plain = drawn(sources([sdf('cube', { position: [9, 0, 0] })])[0]);
  preview.show([bent()], 1e-3);
  const box = scene.children.find(child => child.userData.gpuPreview), warped = box.material;
  assert('WARPED' in warped.defines, 'the bent variant');
  assert.equal(layers.length, 48, 'every layer of the warp solved once');
  preview.show([bent()], 1e-3);
  assert.equal(layers.length, 48, 'the same deformers: the warp is kept');
  lattice.userData.lattice.offsets[13 * 3 + 1] = .3;
  preview.show([bent()], 1e-3);
  assert.equal(layers.length, 96, 'a moved point: solved again');
  preview.show([plain], 1e-3);
  assert(!('WARPED' in box.material.defines), 'an unbent group: the plain variant');
  const unbent = box.material;
  preview.show([bent()], 1e-3);
  assert.equal(box.material, warped, 'back to the very material (and program) it had');
  assert.equal(layers.length, 144, 'its warp, freed with the frame that drew no bent group, solved again');
  preview.show([plain], 1e-3);
  assert.equal(box.material, unbent);
  preview.dispose();
  // Without warps, a bent group is not drawn at all (previewGroup declines it).
  assert.equal(createRaymarchPreview(new THREE.Scene()).warps, false);
});

test('for the occlusion, each shown group draws its depth alone, and its key follows its surfaces, not its selection', () => {
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene);
  const a = sdf('sphere'), b = sdf('cube', { position: [5, 0, 0] });
  const make = selection => [[a], [b]].map(objects => drawn(sources(objects)[0], selection));
  const key = () => { const out = []; preview.depthKey(out); return out; };
  preview.show(make(() => 0), 1e-3);
  const first = key();
  preview.show(make(() => 0), 1e-3);
  assert.deepEqual(key(), first, 'the same surfaces');
  preview.show(make(mesh => mesh === a ? 2 : 0), 1e-3);
  assert.deepEqual(key(), first, 'a selection is not a surface');
  a.position.x = .5; a.updateMatrixWorld();
  preview.show(make(() => 0), 1e-3);
  assert.notDeepEqual(key(), first, 'a moved shape is');
  // Each shown box drawn alone, in its depth mode, then as it was (the
  // occlusion's pass hides what is not a model).
  const boxes = scene.children.filter(child => child.userData.gpuPreview);
  for (const box of boxes) box.visible = false;
  const rendered = [], camera = new THREE.PerspectiveCamera();
  preview.drawDepth({ render(object, view) { rendered.push([object, object.material.uniforms.depthPass.value, object.visible, view]); } }, camera);
  assert.deepEqual(rendered, boxes.map(box => [box, 1, true, camera]));
  for (const box of boxes) { assert.equal(box.material.uniforms.depthPass.value, 0); assert.equal(box.visible, false); }
  preview.hide();
  const none = []; preview.drawDepth({ render(object) { none.push(object); } }, camera);
  assert.deepEqual(none, [], 'nothing shown, nothing drawn');
  preview.dispose();
});

// Rays are marched only within each solid's box and the sphere about it,
// grown by how far blends reach (previewGroup culls): every point the
// mesher's field puts on or inside the surface lies in one of them, for
// groups of shapes turned, stretched, blended and cut.
const { sdfFieldAt } = await load('sdf');
function seeded(seed) {
  let state = seed >>> 0;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
}
// With no culls (more solids than the shader takes), the drawn box alone.
const culled = (group, point) => group.cullCount === 0 ? group.bounds.containsPoint(point) : Array.from({ length: group.cullCount }, (_, i) => i).some(i => {
  const low = new THREE.Vector3().fromArray(group.cullLow, i * 4), high = new THREE.Vector3().fromArray(group.cullHigh, i * 4);
  const box = new THREE.Box3(low, high), centre = box.getCenter(new THREE.Vector3());
  return box.containsPoint(point) && point.distanceTo(centre) <= group.cullLow[i * 4 + 3];
});
test('the culls hold the surface: every point the field puts on or inside it lies in a solid\'s box and sphere', () => {
  const random = seeded(20261107), kinds = ['sphere', 'cube', 'cone', 'cylinder', 'torus'];
  let inside = 0, groups = 0;
  for (let trial = 0; trial < 80; trial++) {
    const stretched = trial % 2 === 1, spread = () => (random() - .5) * 2.4;
    const shapes = Array.from({ length: 2 + Math.floor(random() * 4) }, () => {
      const s = .4 + random(), scale = stretched ? [s * (.4 + random() * 2), s * (.4 + random() * 2), s * (.4 + random() * 2)] : [s, s, s];
      const mesh = sdf(kinds[Math.floor(random() * kinds.length)], { position: [spread(), spread(), spread()], scale, blend: Math.round(random() * 60) / 100 });
      mesh.rotation.set(random() * 6, random() * 6, random() * 6); mesh.updateMatrixWorld();
      return mesh;
    });
    const cutters = random() < .5 ? [sdf('sphere', { operation: 'subtract', position: [spread(), spread(), spread()], blend: Math.round(random() * 30) / 100 })] : [];
    const objects = [...shapes, ...cutters];
    for (const source of sources(objects)) {
      const group = source && drawn(source);
      if (!group) continue;
      groups++;
      assert(group.cullCount > 0, 'culled by its solids');
      const field = sdfFieldAt(wasm, source.shapes.map(shape => shape.mesh), objects);
      const box = group.bounds.clone().expandByScalar(.5), size = box.getSize(new THREE.Vector3()), count = 3000;
      const points = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) points.set([box.min.x + random() * size.x, box.min.y + random() * size.y, box.min.z + random() * size.z], i * 3);
      const values = field(points);
      for (let i = 0; i < count; i++) {
        if (!(values[i] <= 0)) continue;
        inside++;
        const point = new THREE.Vector3().fromArray(points, i * 3);
        assert(group.bounds.containsPoint(point), `trial ${trial}: ${point.toArray()} (field ${values[i]}) outside the drawn box`);
        assert(culled(group, point), `trial ${trial}: ${point.toArray()} (field ${values[i]}) in no solid's cull`);
      }
    }
  }
  assert(groups > 60 && inside > 5000, `${groups} groups, ${inside} points inside`);
  // Two long shapes blended end to end bridge a gap wider than their blend
  // where they keep their own space and least scale (bevelled cubes here:
  // along its length, such a stretched shape's distance grows slowly): the
  // bridge lies in their culls. (A ball or a plain cube so stretched has its
  // true distance, sdf-primitives.ts absorbedPrimitive, and does not bridge.)
  const r = 1 / Math.sqrt(3), gap = 1.4, half = 6 * r + gap / 2, long = { scale: [6, 1, 1], blend: .6, extra: { bevel: .2 } };
  const left = sdf('cube', { position: [-half, 0, 0], ...long }), right = sdf('cube', { position: [half, 0, 0], ...long });
  const bridge = drawn(sources([left, right])[0]), middle = new THREE.Vector3();
  assert(sdfFieldAt(wasm, [left, right], [left, right])(new Float32Array(3))[0] < 0, 'bridged');
  assert(culled(bridge, middle), 'the bridge is culled in');
  // Where unions reach farthest: shapes at one place, each union lowering
  // the last; the surface's farthest point, found along x, is culled in.
  for (const count of [2, 3, 6, 12]) {
    const stack = Array.from({ length: count }, () => sdf('sphere', { blend: .6 })), field = sdfFieldAt(wasm, stack, stack);
    const at = x => field(new Float32Array([x, 0, 0]))[0];
    let lo = 1, hi = 2;
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (at(mid) <= 0) lo = mid; else hi = mid; }
    const together = drawn(sources(stack)[0]);
    assert(lo > 1.1, `${count} together reach past one sphere (${lo})`);
    assert(culled(together, new THREE.Vector3(lo, 0, 0)), `${count} together: the surface at ${lo} is culled in (radius ${together.cullLow[3]})`);
  }
});

test('the culls: a sphere\'s is its own sphere, a mirror doubles them, more than the shader takes are none', () => {
  // The default sphere's radius is 1.
  const ball = sdf('sphere', { position: [1, 2, 3], scale: [2, 2, 2] }), group = drawn(sources([ball])[0]);
  assert.equal(group.cullCount, 1);
  assert(Math.abs(group.cullLow[3] - 2) < 1e-4, `radius ${group.cullLow[3]}: the sphere's own, scaled`);
  assert.deepEqual(Array.from(group.cullLow.slice(0, 3)).map(x => Math.round(x) + 0), [-1, 0, 1]);
  const blended = [sdf('sphere', { blend: .4 }), sdf('sphere', { position: [.8, 0, 0], blend: .2 })], pair = drawn(sources(blended)[0]);
  assert.equal(pair.cullCount, 2);
  for (let i = 0; i < 2; i++) assert(Math.abs(pair.cullLow[i * 4 + 3] - 1.1) < 1e-4, 'grown by a quarter of the larger blend: as far as one union reaches');
  const mirror = locator({ kind: 'symmetry' }), half = sdf('sphere', { position: [2, 0, 0], parent: mirror });
  const [mirrored] = sdfPreviewShapes([mirror, half], new Set([half]));
  const reflected = previewGroup(mirrored, previewProgram(wasm, mirrored));
  assert.equal(reflected.cullCount, 2, 'the shape and its reflection');
  assert(culled(reflected, new THREE.Vector3(-2, 0, 0)) && culled(reflected, new THREE.Vector3(2, 0, 0)));
  const many = Array.from({ length: 9 }, (_, i) => sdf('sphere', { position: [2 + i * .3, 0, 0], parent: mirror }));
  const [crowd] = sdfPreviewShapes([mirror, ...many], new Set(many));
  const crowded = previewGroup(crowd, previewProgram(wasm, crowd));
  assert.equal(crowded.cullCount, 0, 'eighteen culls, more than the shader takes: the drawn box alone');
  const eight = drawn(sources(Array.from({ length: 8 }, (_, i) => sdf('sphere', { position: [i * .3, 0, 0] })))[0]), nine = drawn(sources(Array.from({ length: 9 }, (_, i) => sdf('sphere', { position: [i * .3, 0, 0] })))[0]);
  assert.deepEqual([eight.cullCount, nine.cullCount], [8, 0], 'eight solids are culled, nine are not');
  assert(crowded.bounds.containsPoint(new THREE.Vector3(-4.4, 0, 0)), 'which holds the reflections');
});

// Shortcuts that give the same distances (sphereWorld, boxWorld): a sphere
// moved, turned and scaled alike is measured from its world centre; a box one
// of whose faces decides its distance over the drawn region (a Line cut's
// cutter, as screenCutBox makes it) is that face's plane.
const { boxPlane } = await load('sdf-raymarch');
const { screenCutBox } = await load('screen-cut');
function boxDistance(sizes, bevel, p) {
  const b = Math.min(bevel, Math.min(sizes[1], sizes[2], sizes[3]) * .49);
  const q = [0, 1, 2].map(a => Math.abs(p[a]) - sizes[a + 1] / 2 + b);
  return Math.hypot(...q.map(v => Math.max(v, 0))) + Math.min(Math.max(...q), 0) - b;
}
const local = (group, i, point) => new THREE.Vector3(...point).applyMatrix4(new THREE.Matrix4().fromArray(group.inverses, i * 16)).toArray();
test('a sphere moved, turned and scaled alike is measured from its centre; one stretched is not', () => {
  const ball = sdf('sphere', { position: [.4, -1, 2], scale: [1.7, 1.7, 1.7] });
  ball.rotation.set(.3, 1.1, -.4); ball.updateMatrixWorld();
  const group = drawn(sources([ball])[0]), random = seeded(7);
  const [cx, cy, cz, radius] = group.radii.slice(0, 4);
  assert(radius > 0, 'its shortcut');
  for (let n = 0; n < 200; n++) {
    const point = [cx + (random() - .5) * 6, cy + (random() - .5) * 6, cz + (random() - .5) * 6];
    const general = (Math.hypot(...local(group, 0, point)) - group.sizes[0]) * group.head[3];
    assert(Math.abs(Math.hypot(point[0] - cx, point[1] - cy, point[2] - cz) - radius - general) < 1e-5, `${point}: ${general}`);
  }
  assert.equal(group.shortcuts[0], 1);
  const egg = sdf('sphere', { scale: [1, 1.3, 1] });
  assert.equal(drawn(sources([egg])[0]).shortcuts[0], 0, 'stretched: its own space');
});

test('a Line cut\'s cutter is drawn as its cutting face\'s plane where that is its distance, and only while the drawn box lies there', () => {
  const ball = sdf('sphere', { position: [.3, .2, -.1], scale: [1.2, 1.2, 1.2] });
  const camera = new THREE.PerspectiveCamera(35, 4 / 3, .1, 100); camera.position.set(2, 1.5, 6); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const cut = screenCutBox(camera, new THREE.Vector2(380, 60), new THREE.Vector2(470, 540), { width: 800, height: 600 }, new THREE.Box3().setFromCenterAndSize(ball.position, new THREE.Vector3(2.4, 2.4, 2.4)));
  const cutter = sdf('cube', { operation: 'subtract', blend: 0, parent: ball, extra: { hardCut: true, width: 2, height: 2, depth: 2 } });
  cutter.position.copy(cut.position); cutter.quaternion.copy(cut.orientation); cutter.scale.setScalar(cut.size); cutter.updateMatrixWorld();
  const [source] = sources([ball, cutter]), group = drawn(source), index = source.shapes.findIndex(shape => shape.mesh === cutter);
  assert.deepEqual(Array.from(group.shortcuts.slice(0, source.shapes.length)), source.shapes.map((_, i) => i === index ? 2 : 1), 'the cutter as a plane, the ball from its centre');
  const region = group.bounds.clone().expandByScalar(group.planeReach), size = region.getSize(new THREE.Vector3()), random = seeded(11);
  const plane = group.radii.slice(index * 4, index * 4 + 4), sizes = group.sizes.slice(index * 4, index * 4 + 4);
  for (let n = 0; n < 2000; n++) {
    const point = [region.min.x + random() * size.x, region.min.y + random() * size.y, region.min.z + random() * size.z];
    const own = boxDistance(sizes, group.extras[index * 4], local(group, index, point)) * group.head[index * 4 + 3];
    const flat = plane[0] * point[0] + plane[1] * point[1] + plane[2] * point[2] + plane[3];
    assert(Math.abs(own - flat) < 1e-4 * (1 + Math.abs(own)), `${point}: the box ${own}, the plane ${flat}`);
  }
  // Far beyond the region, past the cutter's own edge, it is a box again.
  const far = new THREE.Vector3(1, 1, 1).applyMatrix4(cutter.matrixWorld).toArray();
  const own = boxDistance(sizes, group.extras[index * 4], local(group, index, far)) * group.head[index * 4 + 3];
  assert(Math.abs(own - (plane[0] * far[0] + plane[1] * far[1] + plane[2] * far[2] + plane[3])) > .1, 'at its corner, the plane is not its distance');
  // A box no face of which rules the region is not one.
  const block = sdf('cube', { operation: 'subtract', position: [.8, 0, 0], scale: [.6, .6, .6], parent: ball });
  const [small] = sources([ball, block]);
  assert.equal(drawn(small).shortcuts[small.shapes.findIndex(shape => shape.mesh === block)], 0, 'a small box keeps its box');
  assert.equal(boxPlane(drawn(small), small.shapes.findIndex(shape => shape.mesh === block), drawn(small).bounds), null);
  // Shown: a plane while the drawn box, grown by the outline's reach, lies in its region.
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene);
  preview.show([group], 1e-3, 1.5, camera.position);
  assert.equal(group.shortcuts[index], 2);
  preview.show([group], 1, 1.5, camera.position);
  assert.equal(group.shortcuts[index], 0, 'seen from so far that its outline reaches past the region');
  preview.dispose();
});

// Cast shadows' program (SHADOW_PASS): its discs of light are a row each of
// the fragment shader's uniforms and only its own (every row counts against
// a limit of 256 on some phones), and however many discs there are it
// marches through one copy of the field.
test('a group\'s shadows are drawn over where they can fall: to the far end of their fade on the floor, and no farther than its own', async () => {
  // Two balls of radius 1 on the floor, far apart, each its own group; a renderer that notes the box each is drawn as.
  const boxes = [], rows = [];
  const renderer = {
    capabilities: {}, extensions: { has: () => false }, autoClear: true, getRenderTarget: () => null, setRenderTarget() {},
    render(mesh) { if (mesh.material.defines?.SHADOW_PASS !== undefined) { boxes.push(new THREE.Box3().setFromCenterAndSize(mesh.position, mesh.scale)); rows.push(Array.from(mesh.material.uniforms.shadowLights.value)); } },
    compile() {}, properties: { get: () => ({}) }, getContext: () => ({ LINK_STATUS: 1, getProgramParameter: () => true, getProgramInfoLog: () => '' }),
  };
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene, renderer, {});
  try {
    const balls = [[0, 1, 0], [40, 1, 0]].map(position => sdf('sphere', { position }));
    preview.show(balls.map(ball => drawn(sources([ball])[0])), 1e-3);
    const camera = new THREE.PerspectiveCamera(); camera.position.set(0, 3, 12); camera.updateMatrixWorld();
    const cast = cones => {
      boxes.length = 0;
      preview.drawShadow(renderer, camera, { cones, strength: 1, floor: true, floorY: 0, shares: null, sharesVersion: 0, depth: null, depthSize: new THREE.Vector2(4, 4), unproject: new THREE.Vector4(1, 1, 0, 0), perspective: 1 });
      return boxes.map(box => box.clone());
    };
    const light = (degrees, heading = 0) => new THREE.Vector3(Math.cos(degrees * Math.PI / 180) * Math.cos(heading), Math.sin(degrees * Math.PI / 180), Math.cos(degrees * Math.PI / 180) * Math.sin(heading));
    // The key 30 degrees up, 8 degrees across, toward +x: shadows fall toward -x.
    for (const [elevation, size] of [[30, 8], [20, 16], [50, 30]]) {
      const radius = size / 2 * Math.PI / 180, [near, far] = cast([{ direction: light(elevation), radius, light: 0, part: 1 }]);
      for (const [box, centre] of [[near, 0], [far, 40]]) {
        assert.ok(box.containsPoint(new THREE.Vector3(centre, 1, 0)) && box.min.x <= centre - 1 && box.max.x >= centre + 1 && box.min.z <= -1 && box.max.z >= 1, 'the ball itself');
        // The shadow of the ball's top runs to where the lower edge of the fade from it lands.
        const end = centre - 2 / Math.tan((elevation - size / 2) * Math.PI / 180);
        assert.ok(box.min.x <= end + 0.05, `key at ${elevation}, ${size} across: drawn to x ${box.min.x.toFixed(2)}, the shadow ends at ${end.toFixed(2)}`);
        assert.ok(box.min.x >= end - 2.5, `and little past it: ${box.min.x.toFixed(2)} for ${end.toFixed(2)}`);
        assert.ok(box.min.y >= -0.1 && box.max.y <= 2.2, `between the floor and the highest shape: ${box.min.y.toFixed(2)} to ${box.max.y.toFixed(2)}`);
      }
      assert.ok(near.max.x < 20 && far.min.x > 20, 'each over its own shadow, not over the other\'s (they are 40 apart)');
    }
    // A room's low, broad disc: its shadow runs far, and still no farther than the heights allow from this ball.
    const [low] = cast([{ direction: light(60), radius: 0.07, light: 0, part: 1 }, { direction: light(25, 1), radius: 0.26, light: 1, part: 1 }]);
    const sweep = low.getSize(new THREE.Vector3());
    assert.ok(sweep.x > 3 && sweep.z > 4 && sweep.x < 20 && sweep.z < 20, `a low disc's: ${sweep.toArray().map(v => v.toFixed(1))}`);
    // The key left out of a frame (a refining one) sweeps nothing: the ball's own box.
    boxes.length = 0;
    preview.drawShadow(renderer, camera, { cones: [{ direction: light(30), radius: 0.07, light: 0, part: 1 }], skipKey: true, strength: 1, floor: true, floorY: 0, shares: null, sharesVersion: 0, depth: null, depthSize: new THREE.Vector2(4, 4), unproject: new THREE.Vector4(1, 1, 0, 0), perspective: 1 });
    assert.ok(boxes[0].getSize(new THREE.Vector3()).x < 2.6);
    // (The shader is told so by the key's row: its fourth number below zero, where a key cast has its light and part.)
    assert.equal(rows.at(-1)[3], -1); assert.ok(Math.hypot(...rows.at(-1).slice(0, 3)) > 1, 'its direction still said');
    assert.ok(Math.abs(rows[0][3] - 0.9999) < 1e-6, 'a key that casts: light 0, all of it');
    // No floor: only as far as the other shapes are.
    boxes.length = 0;
    preview.drawShadow(renderer, camera, { cones: [{ direction: light(30), radius: 0.07, light: 0, part: 1 }], strength: 1, floor: false, floorY: 0, shares: null, sharesVersion: 0, depth: null, depthSize: new THREE.Vector2(4, 4), unproject: new THREE.Vector4(1, 1, 0, 0), perspective: 1 });
    assert.ok(boxes.every(box => box.min.y >= -0.1 && box.max.y <= 2.2));
  } finally { preview.dispose(); }
});

test('the shadow pass keeps its discs to a row each, in its own program, and marches them through one copy of the field', async () => {
  const { SHADOW_CONES } = await load('sdf-raymarch');
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene);
  try {
    const white = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });
    const mesh = new THREE.Mesh(sdfSeed(), white);
    mesh.userData = { kind: 'sdf-sphere', sdf: { operation: 'union', blend: .25 }, parentId: null }; mesh.updateMatrixWorld();
    const wasm = new WebAssembly.Instance(new WebAssembly.Module((await import('node:fs')).readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;
    const [source] = sdfPreviewShapes([mesh], new Set([mesh]));
    preview.show([previewGroup(source, previewProgram(wasm, source))], 1e-3);
    const box = scene.children.find(child => child.userData.gpuPreview), shader = box.material.fragmentShader;
    assert.equal(SHADOW_CONES, 7, 'the key and six discs of a room\'s lights');
    const block = shader.slice(shader.indexOf('#ifdef SHADOW_PASS'), shader.indexOf('void traceShadow()')), before = shader.slice(0, shader.indexOf('#ifdef SHADOW_PASS'));
    assert.match(block, /uniform vec4 shadowLights\[SHADOW_CONES\];/);
    assert.equal((block.match(/^\s*uniform /gm) ?? []).length, 2, 'its discs and how the light divides among them: no more');
    assert.doesNotMatch(before, /shadowLights|shadowShares/, 'not in the display\'s program');
    const march = shader.slice(shader.indexOf('void traceShadow()'), shader.indexOf('gl_FragColor = 1.0 - taken'));
    // (The point's own field and normal, then one march for every disc.)
    // (The key's row is made a unit before its facing is read, and a key left out of a frame is not marched.)
    assert.match(march, /key = keyLong > 0\.5 \? key \/ keyLong : vec3\(0\.0\);/);
    assert.match(march, /keyShare > 0\.004 && shadowLights\[0\]\.w >= 0\.0/);
    // (As each program is compiled: those with a Field that flows read it in a line of their own, in place of the plain one.)
    const flowing = march.replace(/#ifdef FLOWS\n([\s\S]*?)(?:#else\n[\s\S]*?)?#endif/g, (_, lines) => lines);
    for (const [name, text] of [['plain', withoutDefine(march, 'FLOWS')], ['flowing', flowing]]) {
      assert.doesNotMatch(text, /FLOWS/);
      const places = (text.match(/\bfield\(/g) ?? []).length; assert.equal(places, 2, `field() in traceShadow, ${name}: ${places} places`);
      assert.equal((text.match(/\bfor \(/g) ?? []).length, 2, `one loop for the discs' shares, one for all their marches, ${name}`);
    }
  } finally { preview.dispose(); }
});

// A shell's cut is rounded by a blend, and a rounded cut changes up to √2
// times as fast as what it cuts: rays step that much shorter. With no blend
// on any shape of the group the cut is the plain larger of two values, and
// the steps are the field's own (a hollow opened by a hard cut was marched
// in the shorter ones all the same).
test('a walled shape cut hard is marched by its own slope; rounded by a blend, in steps √2 shorter', () => {
  const group = (solid, cutter) => drawn(sources([sdf('sphere', { blend: solid, extra: { wall: .1 } }), sdf('cube', { operation: 'subtract', blend: cutter, position: [0, .9, 0] })])[0]);
  const hard = group(0, 0), plain = drawn(sources([sdf('sphere', { blend: 0 }), sdf('cube', { operation: 'subtract', blend: 0, position: [0, .9, 0] })])[0]);
  assert(Math.abs(hard.lipschitz - plain.lipschitz) < 1e-9, 'a hard cut of a walled shape steps as a hard cut of a solid one');
  for (const [solid, cutter] of [[0, .1], [.2, 0], [.2, .1]])
    assert(Math.abs(group(solid, cutter).lipschitz / hard.lipschitz - Math.SQRT2) < 1e-5, `blends ${solid} and ${cutter}: a rounded cut`);
});

// Smooth rounds a coarse converted mesh before it is converted
// (smooth-source.ts), and its rounded form reaches past its own mesh's box (a
// twenty-sided ball's by 7% on each side). The worker meshes it in
// that form's box (volume.ts prepare); the display draws it in the same, and
// groups it with what that reaches, as the worker groups them.
test('a converted mesh rounded by Smooth is drawn in the box of its rounded form, and grouped by it; without Smooth, by its own mesh\'s box as before', async () => {
  const { volumeSourcePositions } = await load('volume-source');
  const coarse = smooth => {
    const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 0), white);
    mesh.userData = { kind: 'sdf-volume', sdf: { operation: 'union', blend: .01 }, volume: { voxelSize: .05, bandVoxels: 4, ...(smooth ? { smooth } : {}) }, parentId: null };
    mesh.position.set(2, 1, 0); mesh.updateMatrixWorld();
    return mesh;
  };
  const textures = () => ({ cap: 1, nearSpacing: .05 });
  const ball = coarse(true), positions = volumeSourcePositions(ball, true), rounded = new THREE.Box3(), point = new THREE.Vector3();
  for (let i = 0; i < positions.length; i += 3) rounded.expandByPoint(point.fromArray(positions, i).applyMatrix4(ball.matrixWorld));
  ball.geometry.computeBoundingBox();
  const own = ball.geometry.boundingBox.clone().applyMatrix4(ball.matrixWorld);
  assert.ok(rounded.max.x > own.max.x + .05 && rounded.min.y < own.min.y - .05, `rounded out past its own mesh: ${rounded.max.x} against ${own.max.x}`);
  const [source] = sdfPreviewShapes([ball], new Set([ball]), undefined, textures), group = drawn(source);
  assert.ok(group.bounds.containsBox(rounded), `the drawn box (to ${group.bounds.max.x}) holds the rounded form (to ${rounded.max.x})`);
  for (let i = 0; i < positions.length; i += 3) {
    point.fromArray(positions, i).applyMatrix4(ball.matrixWorld);
    assert.ok(culled(group, point), `${point.toArray()} of the rounded form is culled in`);
  }
  // Without Smooth: its own mesh's box, exactly as before.
  const plain = coarse(false), [flat] = sdfPreviewShapes([plain], new Set([plain]), undefined, textures);
  plain.geometry.computeBoundingBox();
  assert.deepEqual(flat.shapes[0].localBounds, plain.geometry.boundingBox);
  assert.deepEqual(flat.shapes[0].bounds, plain.geometry.boundingBox.clone().applyMatrix4(plain.matrixWorld));
  // A bead blended on beside it, within reach of its rounded form but not of
  // its own mesh's box: one group, as the worker groups them; without
  // Smooth, apart, as before.
  const bead = () => sdf('sphere', { position: [own.max.x + .14, 1, 0], scale: [.1, .1, .1], blend: .01 });
  assert.ok(own.max.x + .04 < rounded.max.x, 'the bead begins within the rounded form\'s box, past its own mesh\'s and the blend');
  const together = bead(), withBall = sdfPreviewShapes([ball, together], new Set([ball, together]), undefined, textures);
  assert.deepEqual(withBall.map(group => group?.shapes.length), [2], 'one group');
  const beside = bead(), withPlain = sdfPreviewShapes([plain, beside], new Set([plain, beside]), undefined, textures);
  assert.deepEqual(withPlain.map(group => group?.shapes.length), [1, 1], 'apart');
});

// Every uniform a program names is counted against the card's rows, and a card with 1024 of them is the least that is
// given the larger programs (ROOMY_UNIFORMS). Counted with nothing packed together, for the program that holds most.
test('the largest program, many Fields and the gradient in it, fits the rows a roomy card has', async () => {
  const { ROOMY_UNIFORMS } = await load('sdf-raymarch');
  const renderer = { capabilities: {}, extensions: { has: () => true }, autoClear: true, getRenderTarget: () => null, getActiveCubeFace: () => 0, setRenderTarget() {}, render() {} };
  const scene = new THREE.Scene(), preview = createRaymarchPreview(scene, renderer), group = locator();
  const shapes = Array.from({ length: 20 }, (_, i) => sdf('sphere', { position: [i * .3, 0, 0], parent: group })), bends = Array.from({ length: 5 }, () => deformer('field', group));
  for (const bend of bends) bend.userData.field.flow = true;
  const [source] = sources([group, ...shapes, ...bends], shapes), packed = previewGroup(source, previewProgram(wasm, source), undefined, true, true);
  preview.show([packed], 1e-3);
  const material = scene.children.find(child => child.userData.gpuPreview).material, defines = { ...material.defines, SOFT_TINT: '' };
  for (const name of ['ESPER_LARGE', 'WARPED', 'FLOWS', 'MANY']) assert.ok(name in defines, name);
  const kept = [], on = [];
  for (const line of material.fragmentShader.split('\n')) {
    const [, word, name, value] = /^\s*#\s*(\w+)\s*(\w*)\s*(.*)$/.exec(line) ?? [];
    if (word === 'ifdef' || word === 'ifndef') on.push((name in defines) === (word === 'ifdef'));
    else if (word === 'else') on.push(!on.pop());
    else if (word === 'endif') on.pop();
    else if (on.every(Boolean)) { if (word === 'define') defines[name] = value; else kept.push(line); }
  }
  const size = text => { let at = text; while (/[A-Z_]{2,}/.test(at)) at = at.replace(/[A-Z_][A-Z_0-9]+/g, name => { assert.ok(name in defines, name); return `(${defines[name]})`; }); return new Function(`return ${at}`)(); };
  let rows = 0;
  for (const [, type, names] of kept.join('\n').matchAll(/^\s*uniform\s+(?:(?:high|medium|low)p\s+)?(\w+)\s+([^;]+);/gm)) if (!/sampler/.test(type))
    for (const name of names.split(',')) rows += (type === 'mat4' ? 4 : type === 'mat3' ? 3 : 1) * (/\[(.+)\]/.test(name) ? size(/\[(.+)\]/.exec(name)[1]) : 1);
  assert.ok(rows > 700, `${rows} rows: it counts them`); assert.ok(rows <= ROOMY_UNIFORMS - 24, `${rows} rows`);
});

// Said as a soft pull lets go (src/soft-spot.ts tooMany): main.ts asks it of the scene as it is, since a number typed for
// a spot makes its Field and is done before any frame is drawn. (Read off the last frame's reasons until the review of 30
// December, it missed such a Field, and named Fields for a form that was a mesh for another reason.)
test('a form bent in more ways than the display draws is told as the scene is now, and no other form is', async () => {
  const { default: ts } = await import('typescript'), { sdfDisplayBends, isSDF } = await load('sdf'), { packDeformers, PREVIEW_DEFORMERS, PREVIEW_DEFORMERS_MORE } = await load('sdf-warp'), { withDescendants } = await load('hierarchy');
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8'), from = source.indexOf('  const bendsRefused = '), to = source.indexOf('  // The modelling tools, from the cylinder handles');
  assert.ok(from > 0 && to > from, 'main.ts holds bendsRefused');
  const card = { warps: true, roomy: true }, display = { on: true }, group = locator(), ball = sdf('sphere', { parent: group }), other = sdf('sphere', { position: [40, 0, 0] }), objects = [group, ball, other];
  const code = ts.transpileModule(source.slice(from, to), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const refused = new Function('objects', 'raymarch', 'sdfDisplayOn', 'sdfDisplayBends', 'packDeformers', 'withDescendants', 'isSDF', `${code}; return bendsRefused;`)(objects, card, () => display.on, sdfDisplayBends, packDeformers, withDescendants, isSDF);
  const bend = (count, over = group) => { for (let i = 0; i < count; i++) objects.push(deformer('field', over, { field: { flow: true } })); };
  bend(1, other); bend(PREVIEW_DEFORMERS_MORE); assert.deepEqual([refused(group), refused(ball), refused(other)], [false, false, false]);
  bend(1); assert.deepEqual([refused(group), refused(ball), refused(other)], [true, true, false], 'the last one tips it over, with no frame drawn; another form is not blamed');
  display.on = false; assert.equal(refused(group), false, 'every form is a mesh then'); display.on = true;
  card.warps = false; assert.equal(refused(group), false, 'nor on a card that bends nothing'); card.warps = true;
  // (A card without the room: from the fourth.)
  card.roomy = false; assert.equal(refused(other), false); bend(PREVIEW_DEFORMERS - 1, other); assert.equal(refused(other), false); bend(1, other); assert.equal(refused(other), true);
});
