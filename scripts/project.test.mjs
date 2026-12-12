import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { encodeProject, encodeProjectSnapshot, prepareProjectSnapshot, decodeProject, boundingSphereOf, createProjectRecovery, SNAPSHOT_TEXT_LIMIT } = await load('project');
const { captureSceneObjects, restoreSceneObject } = await load('scene-state');
const { createModifiers } = await load('modifiers');
const identity = () => new THREE.Matrix4().toArray();
function object(id, kind = 'cube', geometry = new THREE.BoxGeometry()) {
  return { id, parentId: null, name: id, kind, shading: 'white', wireframe: false, hidden: false, isolatedOut: false,
    matrix: identity(), matrixAutoUpdate: true, geometry, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
    displayScale: null, cylinder: null, lattice: null, symmetrySize: undefined, curve: null, radial: null, pivot: null,
    field: null, fieldTargets: null, sdf: null, volume: null };
}
function scene(objects) {
  return { objects, selected: objects.length ? [objects[0].id] : [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } };
}
const positions = geometry => Array.from(geometry.getAttribute('position').array);
function modify(text, callback) { const data = JSON.parse(text); callback(data); return JSON.stringify(data); }

test('editable project round-trip deduplicates geometry and preserves hierarchy, transforms, materials, and settings', () => {
  const geometry = new THREE.BoxGeometry(), parent = object('parent', 'cube', geometry), child = object('child', 'cube', geometry);
  parent.name = '<script>render as a name</script>'; parent.shading = 'gold'; child.parentId = parent.id; child.wireframe = true;
  child.position = [4, -2, 3]; child.scale = [-1, 2, .5]; child.rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(.1, .2, .3)).toArray();
  child.matrix = new THREE.Matrix4().compose(new THREE.Vector3(...child.position), new THREE.Quaternion(...child.rotation), new THREE.Vector3(...child.scale)).toArray();
  child.matrix[4] += .3; child.matrixAutoUpdate = false; child.pivot = { position: [.2, .3, .4], rotation: [0, 0, 0, 1] };
  const before = positions(geometry), input = scene([parent, child]); input.selected = ['child', 'parent']; input.editingPivot = 'parent';
  const extras = { units: 'mm', meshing: { resolution: 3, decimation: .45 }, workplane: { position: [1, 2, 3], orientation: [0, 0, 0, 1] } };
  const text = encodeProject(input, extras), json = JSON.parse(text), restored = decodeProject(text);
  assert.equal(json.format, 'esper-project'); assert.equal(json.version, 1); assert.equal(json.geometries.length, 1);
  assert.equal(restored.scene.objects[0].geometry, restored.scene.objects[1].geometry, 'linked immutable buffers remain shared');
  assert.notEqual(restored.scene.objects[0].geometry, geometry);
  for (let i = 0; i < 2; i++) {
    const { geometry: oldGeometry, ...old } = input.objects[i], { geometry: newGeometry, ...fresh } = restored.scene.objects[i];
    assert.deepEqual(fresh, old); assert.deepEqual(positions(newGeometry), positions(oldGeometry));
    assert.deepEqual(Array.from(newGeometry.index.array), Array.from(oldGeometry.index.array));
  }
  assert.deepEqual(restored.scene.selected, input.selected); assert.deepEqual(restored.extras, extras);
  assert.deepEqual(positions(geometry), before, 'saving does not alter source geometry');
});

test('project files retain editable primitive, modifier, component selection, and SDF definitions', () => {
  const data = [object('sdf', 'sdf-cone'), object('cylinder', 'cylinder'), object('cage', 'lattice'), object('field', 'field'),
    object('path', 'curve'), object('circle', 'circle'), object('radial', 'radial'), object('null', 'null'), object('linked', 'instance'), object('mirror', 'symmetry')];
  data[0].sdf = { operation: 'subtract', blend: .6 };
  data[1].cylinder = { topRadius: 0, bottomRadius: .8, height: 2, facets: 32, topBevel: 0, bottomBevel: .1, sweep: 270 };
  data[2].lattice = { offsets: Array(81).fill(.1), targets: ['sdf', 'old-deleted-target'] }; data[2].parentId = 'sdf';
  data[3].field = { radius: 4, strength: .8, translation: [0, .6, 0], rotation: [0, 30, 0], scale: [1, 1.5, 1] }; data[3].fieldTargets = ['sdf'];
  const curve = { points: [{ position: [0, 0, 0], in: [-1, 0, 0], out: [1, 0, 0] }, { position: [2, 0, 0], in: [2, 0, 0], out: [2, 0, 0] }], closed: false, copies: 8 };
  data[4].curve = curve; data[5].curve = { ...curve, circle: 2, closed: true };
  data[6].radial = { count: 12, radius: 3 }; data[7].displayScale = [2, 3, 4]; data[8].parentId = 'sdf'; data[9].symmetrySize = 2;
  const input = scene(data); input.selected = ['cage']; input.points = { id: 'cage', indices: [0, 13, 26], weights: [1, .5, .2] };
  const restored = decodeProject(encodeProject(input)).scene;
  for (let i = 0; i < data.length; i++) for (const key of ['cylinder', 'lattice', 'field', 'fieldTargets', 'curve', 'radial', 'displayScale', 'sdf']) {
    assert.deepEqual(restored.objects[i][key], data[i][key], key);
  }
  assert.deepEqual(restored.points, input.points);
  input.selected = ['path']; input.points = null; input.curvePoints = { id: 'path', keys: ['0:position', '1:in'], weights: [1, .5] };
  assert.deepEqual(decodeProject(encodeProject(input)).scene.curvePoints, input.curvePoints);
});

function volumeObject() {
  const source = object('volume', 'sdf-volume', new THREE.BoxGeometry(10, 8, 6));
  source.sdf = { operation: 'union', blend: 0 };
  source.volume = { voxelSize: .25, bandVoxels: 4, previewVoxelSize: .5, exportVoxelSize: .25, memoryLimitMB: 128 };
  return source;
}

test('NanoVDB projects retain original mesh and conversion settings without storing derived grids', () => {
  const source = volumeObject(), linked = object('instance', 'instance', source.geometry);
  linked.parentId = source.id; source.shading = 'greenClay'; source.position = [2, 4, 6];
  const before = positions(source.geometry), text = encodeProject(scene([source, linked]));
  const json = JSON.parse(text), restored = decodeProject(text).scene.objects;
  assert.equal(json.version, 1); assert.equal(json.geometries.length, 1);
  assert.equal(restored[0].kind, 'sdf-volume'); assert.deepEqual(restored[0].volume, source.volume);
  assert.deepEqual(restored[0].sdf, source.sdf); assert.equal(restored[0].shading, 'greenClay');
  assert.deepEqual(restored[0].position, source.position); assert.equal(restored[1].parentId, source.id);
  assert.equal(restored[0].geometry, restored[1].geometry); assert.deepEqual(positions(restored[0].geometry), before);
  assert.deepEqual(positions(source.geometry), before);
  assert.deepEqual(Object.keys(json.scene.objects[0].volume).sort(), Object.keys(source.volume).sort());
  restored[0].volume.voxelSize = 1; assert.equal(source.volume.voxelSize, .25);
});

test('an SDF object keeps its own wall through a save; a cutter or a null keeps none', () => {
  const source = volumeObject();
  source.sdf = { ...source.sdf, operation: 'union', wall: .08 };
  const sphere = object('sphere', 'sdf-sphere'); sphere.sdf = { blend: .25, operation: 'union', radius: 1, wall: .2 };
  const cutter = object('cutter', 'sdf-sphere'); cutter.sdf = { blend: 0, operation: 'subtract', radius: 1, wall: .2 };
  const restored = decodeProject(encodeProject(scene([source, sphere, cutter]))).scene.objects;
  assert.equal(restored[0].sdf.wall, .08); assert.equal(restored[1].sdf.wall, .2);
  assert.equal('wall' in restored[2].sdf, false, 'only an additive SDF is hollowed by itself');
  // Without one, nothing is added; one out of range is refused.
  assert.equal('wall' in decodeProject(encodeProject(scene([volumeObject()]))).scene.objects[0].sdf, false);
  const bad = object('bad', 'sdf-sphere'); bad.sdf = { blend: 0, operation: 'union', radius: 1, wall: -1 };
  assert.throws(() => encodeProject(scene([bad])), /SDF wall/);
});

test('a file from before hidden cutters stopped cutting opens with them shown; one saved since keeps them hidden', () => {
  const sphere = object('sphere', 'sdf-sphere'); sphere.sdf = { blend: 0, operation: 'union', radius: 1 }; sphere.hidden = true;
  const cutter = object('cutter', 'sdf-cube'); cutter.sdf = { blend: 0, operation: 'subtract', hardCut: true, width: 2, height: 2, depth: 2 }; cutter.hidden = true;
  const group = object('group', 'null'); group.sdf = { blend: 0, operation: 'subtract' }; group.hidden = true; group.displayScale = [1, 1, 1];
  const plain = object('plain', 'null'); plain.hidden = true; plain.displayScale = [1, 1, 1];
  const mesh = object('mesh'); mesh.hidden = true;
  const input = () => scene([sphere, cutter, group, plain, mesh]);
  // An old file (no rule in its settings): cutters and cutting groups are shown, everything else stays hidden.
  const old = decodeProject(encodeProject(input())).scene.objects;
  assert.deepEqual(old.map(row => row.hidden), [true, false, false, true, true]);
  // Saved with the rule: hidden is hidden.
  const text = encodeProject(input(), { hiddenRule: 1 });
  assert.equal(JSON.parse(text).extras.hiddenRule, 1);
  const fresh = decodeProject(text);
  assert.deepEqual(fresh.scene.objects.map(row => row.hidden), [true, true, true, true, true]);
  assert.equal(fresh.extras.hiddenRule, 1);
  assert.throws(() => encodeProject(input(), { hiddenRule: 2 }), /hidden rule/);
});

test('a file from before hidden cutters stopped cutting opens with the hidden shapes of its cutting groups shown, as they cut then', () => {
  // Then, every SDF beneath a null set to Subtract or Intersect cut, hidden or not, as a cutter did (src/sdf.ts
  // took sdfAssemblies' shapes as operators whatever their eyes). Set to Add itself, such a shape was left hidden,
  // and its bite was gone from the form the file opened as.
  const body = object('body', 'sdf-sphere'); body.sdf = { blend: 0, operation: 'union', radius: 1 };
  const bite = object('bite', 'null'); bite.sdf = { blend: 0, operation: 'subtract' }; bite.displayScale = [1, 1, 1];
  const tooth = object('tooth', 'sdf-sphere'); tooth.sdf = { blend: 0, operation: 'union', radius: .5 }; tooth.parentId = 'bite'; tooth.hidden = true;
  // Deeper in the group, under a plain null of its own: it cut too.
  const inner = object('inner', 'null'); inner.parentId = 'bite'; inner.displayScale = [1, 1, 1];
  const root = object('root', 'sdf-cube'); root.sdf = { blend: 0, operation: 'union', width: 1, height: 1, depth: 1 }; root.parentId = 'inner'; root.hidden = true;
  // An Intersect lens hidden with its shape: both cut, both are shown.
  const lens = object('lens', 'null'); lens.sdf = { blend: 0, operation: 'intersect' }; lens.displayScale = [1, 1, 1]; lens.hidden = true;
  const glass = object('glass', 'sdf-sphere'); glass.sdf = { blend: 0, operation: 'union', radius: 2 }; glass.parentId = 'lens'; glass.hidden = true;
  // Hidden and in no cutting group, or no SDF: they never cut, and stay hidden.
  const loose = object('loose', 'sdf-sphere'); loose.sdf = { blend: 0, operation: 'union', radius: 1 }; loose.hidden = true;
  const plain = object('plain', 'null'); plain.displayScale = [1, 1, 1];
  const under = object('under', 'sdf-sphere'); under.sdf = { blend: 0, operation: 'union', radius: 1 }; under.parentId = 'plain'; under.hidden = true;
  const mesh = object('mesh'); mesh.parentId = 'bite'; mesh.hidden = true;
  const input = () => scene([body, bite, tooth, inner, root, lens, glass, loose, plain, under, mesh]);
  const old = decodeProject(encodeProject(input())).scene.objects;
  assert.deepEqual(old.map(row => [row.id, row.hidden]), [['body', false], ['bite', false], ['tooth', false], ['inner', false], ['root', false],
    ['lens', false], ['glass', false], ['loose', true], ['plain', false], ['under', true], ['mesh', true]]);
  // Saved since: hidden is hidden.
  const fresh = decodeProject(encodeProject(input(), { hiddenRule: 1 })).scene.objects;
  assert.deepEqual(fresh.map(row => row.hidden), input().objects.map(row => row.hidden));
});

test('Matrix\'s turned pulls are saved and read back; a file without them opens as before; ones that are not directions are refused', () => {
  const sphere = object('sphere', 'sdf-sphere'); sphere.sdf = { blend: 0, operation: 'union', radius: 1 };
  const input = () => scene([sphere]);
  const matrix = { parting: [0, 0, 1], pieces: [{ direction: [.6, 0, .8], anchor: [1, 2, 3] }] };
  const text = encodeProject(input(), { matrix });
  assert.deepEqual(JSON.parse(text).extras.matrix, matrix);
  assert.deepEqual(decodeProject(text).extras.matrix, matrix);
  assert.equal(decodeProject(encodeProject(input())).extras.matrix, undefined);
  // Piece pulls alone, with no parting set.
  assert.deepEqual(decodeProject(encodeProject(input(), { matrix: { pieces: matrix.pieces } })).extras.matrix, { pieces: matrix.pieces });
  assert.throws(() => encodeProject(input(), { matrix: { parting: [0, 0, 2], pieces: [] } }), /matrix parting direction/);
  assert.throws(() => encodeProject(input(), { matrix: { parting: [0, .5, .5], pieces: [] } }), /unit direction/);
  assert.throws(() => encodeProject(input(), { matrix: { pieces: [{ direction: [1, 0, 0] }] } }), /anchor/);
  // Painted strokes are kept with them, in order.
  const paint = [{ role: 2, radius: .25, points: [1, 2, 3, 4, 5, 6] }, { role: -1, radius: .5, points: [0, 0, 0] }];
  assert.deepEqual(decodeProject(encodeProject(input(), { matrix: { ...matrix, paint } })).extras.matrix, { ...matrix, paint });
  assert.throws(() => encodeProject(input(), { matrix: { ...matrix, paint: [{ role: 2, radius: .25, points: [1, 2] }] } }), /xyz triples/);
  assert.throws(() => encodeProject(input(), { matrix: { ...matrix, paint: [{ role: 2, radius: 0, points: [1, 2, 3] }] } }), /matrix paint radius/);
  assert.throws(() => encodeProject(input(), { matrix: { ...matrix, paint: [{ role: 12, radius: 1, points: [1, 2, 3] }] } }), /matrix paint role/);
  // Locked pieces are saved and read back; what is not a part's number is refused.
  assert.deepEqual(decodeProject(encodeProject(input(), { matrix: { ...matrix, locked: [0, 2] } })).extras.matrix, { ...matrix, locked: [0, 2] });
  assert.throws(() => encodeProject(input(), { matrix: { ...matrix, locked: [12] } }), /matrix locked piece/);
  assert.throws(() => encodeProject(input(), { matrix: { ...matrix, locked: [-1] } }), /matrix locked piece/);
  assert.throws(() => encodeProject(input(), { matrix: { ...matrix, locked: [1.5] } }), /matrix locked piece/);
  // Seams are saved and read back, with pulls or alone; a line of one point, or of loose numbers, is refused.
  const seams = [{ points: [0, 0, 0, 1, 0, 0, 2, 1, 0] }, { points: [5, 5, 5, 6, 6, 6] }];
  assert.deepEqual(decodeProject(encodeProject(input(), { matrix: { ...matrix, seams } })).extras.matrix, { ...matrix, seams });
  assert.deepEqual(decodeProject(encodeProject(input(), { matrix: { pieces: [], seams } })).extras.matrix, { pieces: [], seams });
  assert.throws(() => encodeProject(input(), { matrix: { ...matrix, seams: [{ points: [0, 0, 0] }] } }), /matrix seam points/);
  assert.throws(() => encodeProject(input(), { matrix: { ...matrix, seams: [{ points: [0, 0, 0, 1, 0] }] } }), /matrix seam points/);
  assert.throws(() => encodeProject(input(), { matrix: { ...matrix, seams: Array.from({ length: 61 }, () => seams[1]) } }), /matrix/);
  // A pull that follows its paint is saved as such; anything but true or false there is refused.
  const following = { parting: matrix.parting, pieces: [{ ...matrix.pieces[0], follows: true }] };
  assert.deepEqual(decodeProject(encodeProject(input(), { matrix: following })).extras.matrix, following);
  assert.deepEqual(decodeProject(encodeProject(input(), { matrix: { ...following, pieces: [{ ...matrix.pieces[0], follows: false }] } })).extras.matrix.pieces, matrix.pieces);
  assert.throws(() => encodeProject(input(), { matrix: { ...following, pieces: [{ ...matrix.pieces[0], follows: 'yes' }] } }), /matrix piece pull follows/);
  // So is a pull begun by a stroke of the brush.
  const begun = { parting: matrix.parting, pieces: [{ ...matrix.pieces[0], follows: true, begun: true }] };
  assert.deepEqual(decodeProject(encodeProject(input(), { matrix: begun })).extras.matrix, begun);
  assert.throws(() => encodeProject(input(), { matrix: { ...begun, pieces: [{ ...matrix.pieces[0], begun: 1 }] } }), /matrix piece pull begun/);
  // What a pull, a stroke and a seam hold to (a shape's id, and its place) is saved and read back; a hold without a place, or with a bad id, is refused.
  const hold = { on: 'a1b2-c3_d4', at: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1] };
  const holding = { parting: matrix.parting, pieces: [{ ...matrix.pieces[0], hold }], paint: [{ role: 2, radius: .25, points: [1, 2, 3], hold }], seams: [{ points: [0, 0, 0, 1, 0, 0], hold }] };
  assert.deepEqual(decodeProject(encodeProject(input(), { matrix: holding })).extras.matrix, holding);
  assert.throws(() => encodeProject(input(), { matrix: { ...holding, seams: [{ points: [0, 0, 0, 1, 0, 0], hold: { on: 'x' } }] } }), /matrix hold place/);
  assert.throws(() => encodeProject(input(), { matrix: { ...holding, paint: [{ role: 2, radius: .25, points: [1, 2, 3], hold: { on: 'no spaces', at: hold.at } }] } }), /matrix hold shape/);
  // At the limits the page keeps to (matrix-pins.ts): 400 strokes of 500 points are saved and read back; one more of either is refused.
  const full = Array.from({ length: 400 }, (_, n) => ({ role: 2, radius: .25, points: new Array(n ? 3 : 1500).fill(1) }));
  assert.equal(decodeProject(encodeProject(input(), { matrix: { ...matrix, paint: full } })).extras.matrix.paint.length, 400);
  assert.throws(() => encodeProject(input(), { matrix: { ...matrix, paint: [...full, full[1]] } }), /matrix/);
  assert.throws(() => encodeProject(input(), { matrix: { ...matrix, paint: [{ role: 2, radius: .25, points: new Array(1503).fill(1) }] } }), /matrix/);
  assert.throws(() => encodeProject(input(), { matrix: { pieces: Array.from({ length: 11 }, () => matrix.pieces[0]) } }), /matrix piece pulls/);
});

test('a hollow volume keeps its nested-shells flag through a save', () => {
  const source = volumeObject();
  source.volume = { ...source.volume, nested: true };
  const restored = decodeProject(encodeProject(scene([source]))).scene.objects;
  assert.deepEqual(restored[0].volume, source.volume);
  // Without it, nothing is added.
  const plain = volumeObject();
  assert.equal('nested' in decodeProject(encodeProject(scene([plain]))).scene.objects[0].volume, false);
});

test('a converted mesh keeps its Crisp edges tick through a save; a file without it opens as it always did', () => {
  const source = volumeObject();
  source.volume = { ...source.volume, crisp: true };
  const text = encodeProject(scene([source]));
  assert.equal(JSON.parse(text).scene.objects[0].volume.crisp, true);
  assert.deepEqual(decodeProject(text).scene.objects[0].volume, source.volume);
  // Beside the other flags, each kept.
  const all = volumeObject(); all.volume = { ...all.volume, nested: true, smooth: true, crisp: true };
  assert.deepEqual(decodeProject(encodeProject(scene([all]))).scene.objects[0].volume, all.volume);
  // Without it nothing is added, and a file from before the tick existed reads as it did.
  const plain = volumeObject(), saved = encodeProject(scene([plain]));
  assert.equal('crisp' in JSON.parse(saved).scene.objects[0].volume, false);
  assert.deepEqual(decodeProject(saved).scene.objects[0].volume, plain.volume);
  // Off is not written back; what is no tick is refused, as any setting that is not what it should be.
  assert.equal('crisp' in decodeProject(modify(text, data => { data.scene.objects[0].volume.crisp = false; })).scene.objects[0].volume, false);
  assert.throws(() => decodeProject(modify(text, data => { data.scene.objects[0].volume.crisp = 'yes'; })), /volume crisp edges/);
});

test('a converted mesh keeps its Smooth shading tick through a save; a file without it opens as it always did', () => {
  const source = volumeObject();
  source.volume = { ...source.volume, smoothShading: true };
  const text = encodeProject(scene([source]));
  assert.equal(JSON.parse(text).scene.objects[0].volume.smoothShading, true);
  assert.deepEqual(decodeProject(text).scene.objects[0].volume, source.volume);
  // Beside the other flags, each kept, in the order they are written.
  const all = volumeObject(); all.volume = { ...all.volume, nested: true, smooth: true, crisp: true, smoothShading: true };
  const saved = encodeProject(scene([all]));
  assert.deepEqual(decodeProject(saved).scene.objects[0].volume, all.volume);
  assert.deepEqual(Object.keys(JSON.parse(saved).scene.objects[0].volume).slice(-4), ['nested', 'smooth', 'crisp', 'smoothShading']);
  // Without it nothing is added: a file from before the tick existed reads as it did.
  const plain = volumeObject(), before = encodeProject(scene([plain]));
  assert.equal('smoothShading' in JSON.parse(before).scene.objects[0].volume, false);
  assert.deepEqual(decodeProject(before).scene.objects[0].volume, plain.volume);
  // Off is not written back; what is no tick is refused, as any setting that is not what it should be.
  assert.equal('smoothShading' in decodeProject(modify(text, data => { data.scene.objects[0].volume.smoothShading = false; })).scene.objects[0].volume, false);
  assert.throws(() => decodeProject(modify(text, data => { data.scene.objects[0].volume.smoothShading = 'yes'; })), /volume smooth shading/);
});

test('a converted mesh keeps its Finer where detailed tick through a save; a file without it opens as it always did', () => {
  const source = volumeObject();
  source.volume = { ...source.volume, finer: true };
  const text = encodeProject(scene([source]));
  assert.equal(JSON.parse(text).scene.objects[0].volume.finer, true);
  assert.deepEqual(decodeProject(text).scene.objects[0].volume, source.volume);
  // Beside the other flags, each kept, in the order they are written.
  const all = volumeObject(); all.volume = { ...all.volume, nested: true, smooth: true, crisp: true, smoothShading: true, finer: true };
  const saved = encodeProject(scene([all]));
  assert.deepEqual(decodeProject(saved).scene.objects[0].volume, all.volume);
  assert.deepEqual(Object.keys(JSON.parse(saved).scene.objects[0].volume).slice(-5), ['nested', 'smooth', 'crisp', 'smoothShading', 'finer']);
  const plain = volumeObject(), before = encodeProject(scene([plain]));
  assert.equal('finer' in JSON.parse(before).scene.objects[0].volume, false);
  assert.equal('finer' in decodeProject(modify(text, data => { data.scene.objects[0].volume.finer = false; })).scene.objects[0].volume, false);
  assert.throws(() => decodeProject(modify(text, data => { data.scene.objects[0].volume.finer = 'yes'; })), /volume finer where detailed/);
});

test('a null set to Shell keeps its wall through a save, and only a null can be one', () => {
  const shell = object('shell', 'null'), ball = object('ball', 'sdf-sphere');
  shell.sdf = { blend: 0, operation: 'shell', wall: 0.2 };
  ball.parentId = 'shell'; ball.sdf = { blend: 0, operation: 'union', radius: 1 };
  const restored = decodeProject(encodeProject(scene([shell, ball]))).scene.objects;
  assert.deepEqual(restored.find(row => row.id === 'shell').sdf, { blend: 0, operation: 'shell', wall: 0.2 });
  const text = encodeProject(scene([shell, ball]));
  assert.throws(() => decodeProject(modify(text, data => delete data.scene.objects.find(row => row.id === 'shell').sdf.wall)), /shell wall/);
  assert.throws(() => decodeProject(modify(text, data => data.scene.objects.find(row => row.id === 'ball').sdf.operation = 'shell')), /only a null can be a shell/);
});

test('a null set to Panel keeps its joint and sizes through a save, and only a null can be one', () => {
  const cut = object('cut', 'null');
  cut.sdf = { blend: 0, operation: 'panel', joint: 'butt', key: 0.6, spacing: 5, clearance: 0.04 };
  const restored = decodeProject(encodeProject(scene([cut]))).scene.objects;
  assert.deepEqual(restored.find(row => row.id === 'cut').sdf, { blend: 0, operation: 'panel', joint: 'butt', key: 0.6, spacing: 5, clearance: 0.04 });
  const text = encodeProject(scene([cut]));
  assert.throws(() => decodeProject(modify(text, data => data.scene.objects[0].sdf.joint = 'glue')), /panel joint/);
  assert.throws(() => decodeProject(modify(text, data => data.scene.objects[0].sdf.key = 0)), /panel key size/);
  assert.throws(() => decodeProject(modify(text, data => delete data.scene.objects[0].sdf.clearance)), /panel clearance/);
  const ball = object('ball', 'sdf-sphere');
  ball.sdf = { blend: 0, operation: 'panel', joint: 'keys', key: 1, spacing: 1, clearance: 0 };
  assert.throws(() => decodeProject(encodeProject(scene([ball]))), /only a null can be a Panel cut/);
});

test('whatever a shell\'s wall, a panel\'s key and spacing or a volume\'s steps are set to, the scene can still be saved', async () => {
  const { normalizeShellSDF, normalizePanelSDF } = await load('sdf-scope');
  const { normalizeVolumeSettings } = await load('volume-types');
  // Lengths far below what a project keeps (a form modelled very small, where a wall is a twentieth of its
  // smallest side and a key 0.6 of the wall), given as the value and as what stands in for a missing one.
  for (const tiny of [1e-320, 1e-30, 1e-7, 0.000009]) {
    for (const sdf of [normalizeShellSDF({ operation: 'shell', wall: tiny }), normalizeShellSDF({ operation: 'shell' }, tiny)]) {
      const shell = object('shell', 'null'), ball = object('ball', 'sdf-sphere');
      shell.sdf = sdf; ball.parentId = 'shell'; ball.sdf = { blend: 0, operation: 'union', radius: 1 };
      assert.equal(sdf.wall, 0.00001, `a wall of ${tiny}`);
      assert.deepEqual(decodeProject(encodeProject(scene([shell, ball]))).scene.objects.find(row => row.id === 'shell').sdf, sdf);
    }
    for (const sdf of [normalizePanelSDF({ operation: 'panel', key: tiny, spacing: tiny, clearance: tiny }), normalizePanelSDF({ operation: 'panel' }, { key: tiny, spacing: tiny, clearance: tiny })]) {
      const cut = object('cut', 'null'); cut.sdf = sdf;
      assert.equal(sdf.key, 0.00001); assert.equal(sdf.spacing, 0.00001); assert.equal(sdf.clearance, tiny, 'a clearance may be anything from nothing up');
      assert.deepEqual(decodeProject(encodeProject(scene([cut]))).scene.objects[0].sdf, sdf);
    }
  }
  assert.equal(normalizeShellSDF({ operation: 'shell', wall: 0.2 }).wall, 0.2); assert.equal(normalizePanelSDF({ operation: 'panel', key: 0.5 }).key, 0.5);
  // A volume at the coarsest step a project keeps: its preview's step, when none is stored, is no coarser than that.
  const source = volumeObject();
  source.volume = normalizeVolumeSettings({ voxelSize: 100_000 });
  assert.equal(source.volume.previewVoxelSize, 100_000);
  assert.deepEqual(decodeProject(encodeProject(scene([source]))).scene.objects[0].volume, source.volume);
  assert.equal(normalizeVolumeSettings({ voxelSize: 0.25 }).previewVoxelSize, 0.5, 'otherwise twice the stored step, as before');
});

test('volume history snapshots retain source geometry and settings without runtime caches or metrics', () => {
  const row = volumeObject(), source = row.geometry;
  const mesh = new THREE.Mesh(source, new THREE.MeshMatcapMaterial());
  mesh.userData = { kind: row.kind, shading: row.shading, sdf: row.sdf, volume: row.volume, volumeMetrics: { sourceBytes: 1234 } };
  const preview = new THREE.BoxGeometry(5, 4, 3);
  createModifiers([mesh], () => {}, () => preview).update();
  assert.equal(mesh.geometry, preview);
  const snapshot = captureSceneObjects([mesh])[0];
  assert.equal(snapshot.geometry, source); assert.deepEqual(snapshot.volume, row.volume);
  assert.deepEqual(snapshot.sdf, row.sdf); assert.equal(snapshot.volumeMetrics, undefined);
  const restored = restoreSceneObject(snapshot, mesh.material.clone());
  assert.equal(restored.geometry, source); assert.equal(restored.userData.volumeMetrics, undefined);
  restored.userData.volume.voxelSize = 1;
  assert.equal(snapshot.volume.voxelSize, .25); assert.equal(mesh.userData.volume.voxelSize, .25);
});

test('older v1 projects without volumes still load while volume sources require conversion settings', () => {
  const legacy = modify(encodeProject(scene([object('mesh')])), data => delete data.scene.objects[0].volume);
  assert.equal(decodeProject(legacy).scene.objects[0].volume, null);
  const text = encodeProject(scene([volumeObject()]));
  for (const mutate of [row => delete row.volume, row => row.volume = null, row => row.sdf = null]) {
    assert.throws(() => decodeProject(modify(text, data => mutate(data.scene.objects[0]))), /missing sdf-volume parameters/);
  }
});

test('volume voxel steps reject nonpositive, nonfinite, unsafe, and finer-than-source values', () => {
  const source = volumeObject();
  for (const key of ['voxelSize', 'previewVoxelSize', 'exportVoxelSize']) for (const value of [0, -1, NaN, Infinity, .000001, 100_001]) {
    const bad = { ...source, volume: { ...source.volume, [key]: value } };
    assert.throws(() => encodeProject(scene([bad])), /volume .*voxel size/);
  }
  const text = encodeProject(scene([source]));
  for (const key of ['previewVoxelSize', 'exportVoxelSize']) {
    assert.throws(() => decodeProject(modify(text, data => data.scene.objects[0].volume[key] = .125)), /output step below source/);
  }
});

test('volume narrow bands and CPU memory budgets are validated before opening', () => {
  const text = encodeProject(scene([volumeObject()]));
  for (const value of [1, 17, 2.5, null]) {
    assert.throws(() => decodeProject(modify(text, data => data.scene.objects[0].volume.bandVoxels = value)), /volume band width/);
  }
  for (const value of [0, 31, 4097, null]) {
    assert.throws(() => decodeProject(modify(text, data => data.scene.objects[0].volume.memoryLimitMB = value)), /volume memory budget/);
  }
  const smallest = modify(text, data => { data.scene.objects[0].volume.bandVoxels = 2; data.scene.objects[0].volume.memoryLimitMB = 32; });
  assert.equal(decodeProject(smallest).scene.objects[0].volume.memoryLimitMB, 32);
  const largest = modify(text, data => { data.scene.objects[0].volume.memoryLimitMB = 4096; });
  assert.equal(decodeProject(largest).scene.objects[0].volume.memoryLimitMB, 4096);
});

test('project geometry handles interleaved attributes, indices, groups, and changed attribute cache revisions', () => {
  const data = new Float32Array([0,0,0, 0,0,1, 1,0,0, 0,0,1, 0,1,0, 0,0,1]);
  const buffer = new THREE.InterleavedBuffer(data, 6);
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0))
    .setAttribute('normal', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
  geometry.setIndex([0, 1, 2]); geometry.addGroup(0, 3, 0);
  const input = scene([object('mesh', 'stl', geometry)]);
  let restored = decodeProject(encodeProject(input)).scene.objects[0].geometry;
  assert.deepEqual(positions(restored), [0,0,0,1,0,0,0,1,0]); assert.deepEqual(restored.groups, geometry.groups);
  buffer.set(data, 0); geometry.getAttribute('position').setX(1, 2); buffer.needsUpdate = true;
  restored = decodeProject(encodeProject(input)).scene.objects[0].geometry; assert.equal(restored.getAttribute('position').getX(1), 2);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0,0,0, 3,0,0, 0,1,0], 3));
  restored = decodeProject(encodeProject(input)).scene.objects[0].geometry; assert.equal(restored.getAttribute('position').getX(1), 3);
  assert.equal(data[9], 0, 'normal interleaving remains untouched');
});

test('a project\'s text is its document as JSON.stringify writes it, whichever base64 encoder the browser has', () => {
  const make = () => {
    const box = new THREE.BoxGeometry(1, 2, 3), sphere = new THREE.SphereGeometry(1, 12, 8).toNonIndexed();
    const objects = [object('box', 'cube', box), object('twin', 'cube', box), object('sphere', 'stl', sphere)];
    objects[1].parentId = 'box';
    return scene(objects);
  };
  const extras = { units: 'mm', meshing: { resolution: 2, decimation: 0 } };
  const text = encodeProject(make(), extras);
  assert.equal(JSON.stringify(JSON.parse(text)), text, 'the canonical text of its document');
  assert.equal(JSON.parse(text).geometries.length, 2);
  assert.ok(decodeProject(text).scene.objects.length === 3);
  // The browser's own encoder (Uint8Array.prototype.toBase64), here standing
  // in for it, gives the same text; and a second save, from the cache, too.
  const had = Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'toBase64');
  let used = 0;
  Object.defineProperty(Uint8Array.prototype, 'toBase64', { configurable: true, writable: true,
    value() { used++; return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString('base64'); } });
  try {
    const input = make();
    assert.equal(encodeProject(input, extras), text);
    assert.ok(used >= 4, 'positions and normals of both geometries');
    const before = used;
    assert.equal(encodeProject(input, extras), text);
    assert.equal(used, before, 'nothing encoded again');
  } finally {
    if (had) Object.defineProperty(Uint8Array.prototype, 'toBase64', had); else delete Uint8Array.prototype.toBase64;
  }
  // Plain float attributes, encoded as they are, give what the same values
  // interleaved, copied out one component at a time, give.
  const sphere = new THREE.SphereGeometry(1, 12, 8).toNonIndexed(), count = sphere.getAttribute('position').count;
  const packed = new Float32Array(count * 6);
  for (let i = 0; i < count; i++) for (let a = 0; a < 3; a++) {
    packed[i * 6 + a] = sphere.getAttribute('position').getComponent(i, a); packed[i * 6 + 3 + a] = sphere.getAttribute('normal').getComponent(i, a);
  }
  const buffer = new THREE.InterleavedBuffer(packed, 6), interleaved = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0)).setAttribute('normal', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
  const geometries = geometry => JSON.parse(encodeProject(scene([object('mesh', 'stl', geometry)]))).geometries;
  assert.deepEqual(geometries(sphere), geometries(interleaved));
});

test('opening rejects invalid versions, metadata, parameters, and hierarchy before changing existing sources', () => {
  const geometry = new THREE.BoxGeometry(), input = scene([object('a', 'cube', geometry), object('b', 'cube', geometry)]), text = encodeProject(input);
  const before = positions(geometry);
  assert.throws(() => decodeProject('not json'), /valid JSON/);
  for (const mutate of [
    data => data.version = 99, data => data.format = 'other-app', data => data.scene.objects[0].kind = 'eval',
    data => data.scene.objects[1].id = 'a', data => data.scene.objects[0].parentId = 'unknown',
    data => { data.scene.objects[0].parentId = 'b'; data.scene.objects[1].parentId = 'a'; },
    data => data.scene.objects[0].position[0] = null, data => data.scene.objects[0].rotation = [0,0,0,0],
    data => data.scene.objects[0].matrix[3] = 1, data => data.scene.objects[0].shading = 'bad-material',
    data => data.scene.objects[0].geometry = 99, data => data.scene.selected.push('missing'),
    data => { data.scene.objects[0].kind = 'sdf-sphere'; data.scene.objects[0].sdf = { operation: 'eval', blend: .2 }; },
    data => { data.scene.objects[0].kind = 'lattice'; data.scene.objects[0].lattice = { offsets: [], targets: null }; },
    data => data.extras.meshing = { resolution: 99, decimation: .5 },
  ]) assert.throws(() => decodeProject(modify(text, mutate)), /project|supported/);
  assert.deepEqual(positions(geometry), before); assert.equal(input.objects[0].geometry, geometry);
});

test('project validation rejects malformed geometry, nonfinite data and out-of-range indices', () => {
  const input = scene([object('a')]), text = encodeProject(input);
  const encode = values => Buffer.from(new Float32Array(values).buffer).toString('base64');
  for (const mutate of [
    data => data.geometries[0].positions = 'not base64', data => data.geometries[0].normals = '',
    data => data.geometries[0].positions = encode([NaN, 0, 0]),
    data => data.geometries[0].index = Buffer.from(new Uint32Array([0, 1, 999999]).buffer).toString('base64'),
    data => data.geometries[0].groups = [{ start: -1, count: 3, materialIndex: 0 }],
  ]) assert.throws(() => decodeProject(modify(text, mutate)), /Invalid Esper project/);
  const bad = input.objects[0].geometry.clone(); bad.getAttribute('position').setX(0, Infinity);
  assert.throws(() => encodeProject(scene([object('bad', 'stl', bad)])), /nonfinite geometry/);
  // Any one value, in either array, of either sign: Infinity, -Infinity and NaN, and both infinities apart.
  for (const [attribute, values] of [['normal', [NaN]], ['position', [-Infinity]], ['normal', [Infinity]], ['position', [Infinity, -Infinity]]]) {
    const geometry = input.objects[0].geometry.clone();
    values.forEach((value, i) => geometry.getAttribute(i ? 'normal' : attribute).setY(i + 2, value));
    assert.throws(() => encodeProject(scene([object('bad', 'stl', geometry)])), /nonfinite geometry/);
  }
});

test('empty projects round-trip without invented geometry or selection', () => {
  const restored = decodeProject(encodeProject(scene([])));
  assert.deepEqual(restored.scene, scene([])); assert.deepEqual(restored.extras, {});
});

function storageFixture() {
  // Two object stores: the latest snapshot and the kept earlier versions.
  // A transaction completes once its requests have run, or aborts on a
  // simulated quota failure (`fail` for the snapshot, `failVersions` for versions).
  // (`text` is the snapshot stored as 'latest', and `reads` counts its reads;
  // the snapshot store's other records are `records`.)
  const state = { text: null, fail: false, failVersions: false, commits: [], closes: 0, versions: new Map(), records: new Map(), reads: 0 };
  const database = { objectStoreNames: { contains: () => true }, close: () => state.closes++, onversionchange: null,
    transaction: () => {
      const transaction = { oncomplete: null, onabort: null, onerror: null, error: null };
      let pending = 0, aborted = false;
      const abort = message => { if (aborted) return; aborted = true; transaction.error = new Error(message); setTimeout(() => transaction.onabort?.(), 1); };
      const request = run => {
        const handle = { onsuccess: null, onerror: null, result: null }; pending++;
        setTimeout(() => {
          if (!aborted) { handle.result = run(); handle.onsuccess?.(); }
          if (--pending === 0 && !aborted) setTimeout(() => { if (!aborted) transaction.oncomplete?.(); }, 1);
        }, 1);
        return handle;
      };
      const snapshots = { get: key => request(() => key === 'latest' ? (state.reads++, state.text) : state.records.get(key)),
        put: (value, key) => request(() => {
          if (key !== 'latest') { state.records.set(key, value); return; }
          if (state.fail) { state.fail = false; abort('quota exceeded'); return; } state.text = value; state.commits.push(value);
        }),
        delete: key => request(() => { if (key !== 'latest') { state.records.delete(key); return; } state.text = null; state.commits.push(null); }) };
      const versions = { get: key => request(() => state.versions.get(key)), getAllKeys: () => request(() => [...state.versions.keys()]),
        put: (value, key) => request(() => { if (state.failVersions) { abort('quota exceeded'); return; } state.versions.set(key, value); }),
        delete: key => request(() => { state.versions.delete(key); }) };
      transaction.objectStore = name => name === 'versions' ? versions : snapshots;
      return transaction;
    } };
  return { state, factory: { open: () => {
    const request = { result: database, onsuccess: null, onerror: null };
    queueMicrotask(() => request.onsuccess?.()); return request;
  } } };
}
test('browser recovery serializes newer writes after older writes and clears atomically', async () => {
  const { factory, state } = storageFixture(), recovery = createProjectRecovery(factory);
  const first = recovery.save('first'), second = recovery.save('second');
  await Promise.all([first, second]); assert.equal(await recovery.load(), 'second'); assert.deepEqual(state.commits, ['first', 'second']);
  await recovery.clear(); assert.equal(await recovery.load(), null);
  recovery.close(); await Promise.resolve(); assert.equal(state.closes, 1);
});

test('failed browser recovery preserves the previous snapshot and reports errors without poisoning later saves', async () => {
  const { factory, state } = storageFixture(), recovery = createProjectRecovery(factory);
  await recovery.save('safe'); state.fail = true;
  await assert.rejects(recovery.save('new scene'), /quota/); assert.equal(await recovery.load(), 'safe');
  await recovery.save('retry'); assert.equal(await recovery.load(), 'retry'); recovery.close();
  await assert.rejects(createProjectRecovery().load(), /unavailable/);
});

test('browser recovery says whether the browser has IndexedDB at all, a full storage among those that have it', async () => {
  const { factory, state } = storageFixture(), recovery = createProjectRecovery(factory);
  state.fail = true; await assert.rejects(recovery.save('scene'), /quota/); assert.equal(recovery.available, true); recovery.close();
  // (A browser with no IndexedDB at all: every read and save fails as unavailable.)
  const none = createProjectRecovery();
  assert.equal(none.available, false);
  await assert.rejects(none.load(), /unavailable/); await assert.rejects(none.save('scene'), /unavailable/);
});

test('a project too long to store as text is a snapshot Blob of the same text, its large geometry written out once', async () => {
  // 360,000 triangles, each corner its own vertex: 34.6 million characters of positions and normals.
  const floats = 360_000 * 9, coordinates = new Float32Array(floats), normals = new Float32Array(floats);
  for (let i = 0; i < floats; i++) { coordinates[i] = (Math.imul(i, 2654435761) >>> 8) / 4096 - 2048; normals[i] = i % 3 === 2 ? 1 : 0; }
  const large = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(coordinates, 3)).setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  // (One character outside Latin-1, as an object's name may hold.)
  const sculpt = object('sculpt', 'stl', large); sculpt.name = '\u9676 sculpt';
  // The characters written into each Blob made (a Blob among its parts writes none).
  const written = [], Native = globalThis.Blob;
  globalThis.Blob = class extends Native { constructor(parts = [], options) { super(parts, options);
    written.push(parts.reduce((sum, part) => sum + (typeof part === 'string' ? part.length : 0), 0)); } };
  try {
    const small = scene([object('cube')]);
    assert.equal(encodeProjectSnapshot(small), encodeProject(small)); assert.deepEqual(written, []);
    // Made ahead as an autosave does, a slice at a time with a pause after
    // each, once though two saves ask for it: no more than two million
    // characters are written out at once.
    let pauses = 0;
    const pause = async () => { pauses++; };
    await Promise.all([prepareProjectSnapshot(scene([sculpt, object('cube')]), pause), prepareProjectSnapshot(scene([sculpt]), pause)]);
    assert.equal(pauses, 19); assert.ok(Math.max(...written) <= 2 * 1024 * 1024, `${Math.max(...written)} characters at once`);
    const first = encodeProjectSnapshot(scene([sculpt, object('cube')])), text = encodeProject(scene([sculpt, object('cube')]));
    assert.ok(text.length > SNAPSHOT_TEXT_LIMIT); assert.ok(first instanceof Blob);
    assert.equal(await first.text(), text);
    assert.equal(written.reduce((sum, length) => sum + length, 0), text.length, 'all of it written out, once');
    // After an edit, only what is around the geometry is written again.
    written.length = 0;
    const moved = object('cube'); moved.position = [1, 2, 3];
    const second = encodeProjectSnapshot(scene([sculpt, moved]));
    assert.equal(await second.text(), encodeProject(scene([sculpt, moved])));
    assert.equal(written.length, 1); assert.ok(written[0] < 8192, `${written[0]} characters written out for the edit`);
    assert.equal(decodeProject(await second.text()).scene.objects[1].position[2], 3);
    // A geometry that changes is written out again: all at once, with nothing made ahead.
    large.getAttribute('position').setX(0, 5); large.getAttribute('position').needsUpdate = true;
    written.length = 0;
    assert.equal(await encodeProjectSnapshot(scene([sculpt, moved])).text(), encodeProject(scene([sculpt, moved])));
    assert.ok(written.reduce((sum, length) => sum + length, 0) > SNAPSHOT_TEXT_LIMIT);
    // What cannot be saved is left for the snapshot to say.
    large.getAttribute('normal').setX(0, NaN); large.getAttribute('normal').needsUpdate = true;
    await prepareProjectSnapshot(scene([sculpt]), pause);
    assert.throws(() => encodeProjectSnapshot(scene([sculpt])), /nonfinite geometry/);
  } finally { globalThis.Blob = Native; large.dispose(); }
});

test('a recovery snapshot that is a Blob is stored and read back as it is, and no earlier version is kept of it', async () => {
  let time = 0;
  const { factory, state } = storageFixture(), recovery = createProjectRecovery(factory, () => time);
  const blob = new Blob(['{"name":"\u9676"}', new Blob([' '.repeat(1000)])]);
  await recovery.save(blob);
  assert.equal(state.text, blob); assert.equal(await recovery.load(), blob);
  // Read by another session, and replaced by a short one, stored as text.
  const read = await createProjectRecovery(factory).load();
  assert.ok(read instanceof Blob); assert.equal(await read.text(), `{"name":"\u9676"}${' '.repeat(1000)}`);
  time = 500_000; await recovery.save('short'); assert.equal(state.text, 'short'); assert.equal(await recovery.load(), 'short');
  assert.deepEqual(await recovery.versions(), []);
  // Nothing but a project's text or a Blob of it, within the project limit.
  await assert.rejects(recovery.save({ size: 1 }), /256 MB limit/);
  await assert.rejects(recovery.save(Object.defineProperty(new Blob(['x']), 'size', { value: 2 ** 30 })), /256 MB limit/);
  assert.equal(await recovery.load(), 'short');
  recovery.close();
});

test('browser recovery keeps earlier versions, spaced apart, before replacing the latest', async () => {
  let time = 0;
  const { factory, state } = storageFixture(), recovery = createProjectRecovery(factory, () => time);
  state.text = 'last session'; assert.equal(await recovery.load(), 'last session');
  // The first edit of a session keeps the scene as it was opened.
  await recovery.save('edit 1'); assert.deepEqual(await recovery.versions(), [0]); assert.equal(await recovery.version(0), 'last session');
  time = 1_000; await recovery.save('edit 2'); // Too soon after the last version.
  assert.deepEqual(await recovery.versions(), [0]);
  time = 200_000; await recovery.save('edit 3');
  assert.deepEqual(await recovery.versions(), [200_000, 0]); assert.equal(await recovery.version(200_000), 'edit 2');
  assert.equal(await recovery.load(), 'edit 3'); assert.equal(await recovery.version(5), null);
  for (let i = 1; i <= 10; i++) { time = 200_000 + i * 130_000; await recovery.save(`later ${i}`); }
  const kept = await recovery.versions();
  assert.equal(kept.length, 6); assert.equal(kept[0], 200_000 + 10 * 130_000);
  assert.equal(await recovery.version(kept[0]), 'later 9'); assert.equal(state.versions.size, 6);
  recovery.close();
});

test('a save in one tab over work another tab saved since keeps that work as an earlier version', async () => {
  // Two tabs on the one browser storage: both opened on the same recovery.
  let time = 0;
  const { factory, state } = storageFixture();
  const first = createProjectRecovery(factory, () => time), second = createProjectRecovery(factory, () => time);
  state.text = 'start'; assert.equal(await first.load(), 'start'); assert.equal(await second.load(), 'start');
  time = 10_000; await first.save('work in the first tab');
  // The second tab, still on the scene it opened with, saves it over that work.
  time = 300_000; await second.save('start');
  assert.equal(state.text, 'start');
  assert.deepEqual(await second.versions(), [300_000, 10_000]);
  assert.equal(await second.version(300_000), 'work in the first tab', 'the copy replaced is the one kept');
  assert.equal(await second.version(10_000), 'start');
  first.close(); second.close();
});

// A project's text of so many Mi characters, the edit it holds at its end.
const projectText = (mi, edit, fill = 'x') => `${fill.repeat(mi * 1024 * 1024 - 3)}${String(edit).padStart(3, '0')}`;

test('in one tab, autosaves of a long recovery read none of it back', async () => {
  // A sculpt of about 180,000 triangles: 17 Mi characters, kept as text but
  // too long to keep as an earlier version. An earlier page saved it.
  let time = 0;
  const { factory, state } = storageFixture();
  const earlier = createProjectRecovery(factory, () => time); await earlier.save(projectText(17, 0)); earlier.close();
  const recovery = createProjectRecovery(factory, () => time);
  assert.equal(await recovery.load(), projectText(17, 0));
  const reads = state.reads;
  // Ten edits, each autosaved 600 ms after it; then ten with an earlier version due at each.
  for (let edit = 1; edit <= 10; edit++) { time += 600; await recovery.save(projectText(17, edit)); }
  assert.equal(state.reads - reads, 0, 'the stored copy read back by ten autosaves');
  for (let edit = 11; edit <= 20; edit++) { time += 130_000; await recovery.save(projectText(17, edit)); }
  assert.equal(state.reads - reads, 0, 'the stored copy read back with a version due');
  assert.equal(state.text, projectText(17, 20)); assert.deepEqual(await recovery.versions(), []);
  recovery.close();
});

test('in one tab, the earlier versions kept are the tab\'s own copies, none read back but one stored before writers were named', async () => {
  let time = 0;
  const { factory, state } = storageFixture(), recovery = createProjectRecovery(factory, () => time);
  // (Stored without the writer's name, as before.)
  state.text = projectText(1, 0, 'y'); assert.equal(await recovery.load(), projectText(1, 0, 'y'));
  const reads = state.reads;
  for (let edit = 1; edit <= 10; edit++) { time += 130_000; await recovery.save(projectText(1, edit, 'y')); }
  assert.equal(state.reads - reads, 1, 'read back by the first save alone');
  const kept = await recovery.versions();
  assert.equal(kept.length, 6);
  for (const [index, at] of kept.entries()) assert.equal(await recovery.version(at), projectText(1, 9 - index, 'y'));
  recovery.close();
});

test('a recovery from before writers were named is read back once, though every save then fails', async () => {
  let time = 0;
  const { factory, state } = storageFixture(), recovery = createProjectRecovery(factory, () => time);
  state.text = 'last session'; assert.equal(await recovery.load(), 'last session');
  const reads = state.reads;
  for (let edit = 1; edit <= 5; edit++) { time += 130_000; state.fail = true; await assert.rejects(recovery.save(`edit ${edit}`), /quota/); }
  assert.equal(state.reads - reads, 1, 'read back by the first save alone');
  assert.equal(state.text, 'last session');
  const kept = await recovery.versions();
  assert.deepEqual(kept, [650_000, 520_000, 390_000, 260_000, 130_000]);
  for (const at of kept) assert.equal(await recovery.version(at), 'last session');
  recovery.close();
});

test('with two tabs, a save reads the recovery back only when the other tab saved or cleared it since', async () => {
  let time = 0;
  const { factory, state } = storageFixture();
  const earlier = createProjectRecovery(factory, () => time); await earlier.save('start'); earlier.close();
  const first = createProjectRecovery(factory, () => time), second = createProjectRecovery(factory, () => time);
  assert.equal(await first.load(), 'start'); assert.equal(await second.load(), 'start');
  let reads = state.reads;
  time = 10_000; await first.save('work in the first tab');
  assert.equal(state.reads - reads, 0); reads = state.reads;
  time = 300_000; await second.save('start');
  assert.equal(state.reads - reads, 1, 'the first tab saved since'); reads = state.reads;
  time = 600_000; await second.save('more in the second tab');
  assert.equal(state.reads - reads, 0, 'the second tab saved it');
  assert.deepEqual(await second.versions(), [600_000, 300_000, 10_000]);
  assert.equal(await second.version(600_000), 'start'); assert.equal(await second.version(300_000), 'work in the first tab');
  assert.equal(await second.version(10_000), 'start');
  // Cleared in the first tab: the second keeps nothing of what it saved there before.
  await first.clear(); reads = state.reads;
  time = 900_000; await second.save('after the clear');
  assert.equal(state.reads - reads, 1); assert.deepEqual(await second.versions(), [600_000, 300_000, 10_000]);
  assert.equal(await first.load(), 'after the clear');
  first.close(); second.close();
});

test('a version that cannot be kept never blocks saving the latest snapshot', async () => {
  let time = 0;
  const { factory, state } = storageFixture(), recovery = createProjectRecovery(factory, () => time);
  await recovery.save('first'); state.failVersions = true;
  time = 500_000; await recovery.save('second');
  assert.equal(await recovery.load(), 'second'); assert.deepEqual(await recovery.versions(), []);
  state.failVersions = false; time = 1_000_000; await recovery.save('third');
  assert.deepEqual(await recovery.versions(), [1_000_000]); assert.equal(await recovery.version(1_000_000), 'second');
  recovery.close();
});

const { markRepairedGeometry, repairSource } = await load('mesh-repair-source');
const repairReport = () => ({ inputTriangles: 12, outputTriangles: 12, weldedVertices: 4,
  removedInvalid: 0, removedDegenerate: 0, removedDuplicates: 2, flippedFaces: 1,
  filledHoles: 1, addedTriangles: 2, boundaryEdges: 0, nonManifoldEdges: 0,
  inconsistentEdges: 0, unresolvedHoles: 0, closed: true, changed: true,
  tolerance: .000001, warnings: ['Only simple planar boundaries were filled.'] });

test('repair provenance preserves the first immutable source and keeps report copies independent', () => {
  const original = new THREE.BoxGeometry(2, 2, 2), first = original.clone(), second = first.clone(), report = repairReport();
  const before = positions(original);
  markRepairedGeometry(first, original, report);
  report.filledHoles = 100;
  assert.equal(repairSource(first).report.filledHoles, 1);
  const fetched = repairSource(first); fetched.report.warnings.push('temporary UI text');
  assert.equal(repairSource(first).report.warnings.length, 1);
  markRepairedGeometry(second, first, repairReport());
  assert.equal(repairSource(second).original, original, 'a later pass does not replace the unrepaired original');
  assert.deepEqual(positions(original), before); assert.deepEqual(first.userData, {});
});

test('repair source and report survive generated volume previews, snapshots, and restores', () => {
  const original = new THREE.BoxGeometry(10, 8, 6), repaired = original.clone(), preview = new THREE.BoxGeometry(5, 4, 3);
  markRepairedGeometry(repaired, original, repairReport());
  const mesh = new THREE.Mesh(repaired, new THREE.MeshMatcapMaterial());
  mesh.userData = { kind: 'sdf-volume', shading: 'white', sdf: { blend: 0, operation: 'union' },
    volume: { voxelSize: .25, bandVoxels: 4, previewVoxelSize: .5, exportVoxelSize: .25, memoryLimitMB: 128 } };
  createModifiers([mesh], () => {}, () => preview).update();
  const snapshot = captureSceneObjects([mesh])[0];
  assert.equal(snapshot.geometry, repaired); assert.equal(snapshot.repair.originalGeometry, original);
  assert.deepEqual(snapshot.repair.report, repairReport());
  assert.equal(mesh.userData.repair, undefined, 'geometry provenance is not stored in JSON-cloned object metadata');
  snapshot.repair.report.warnings.push('snapshot only');
  assert.equal(repairSource(repaired).report.warnings.length, 1);
  const restored = restoreSceneObject(snapshot, mesh.material.clone());
  assert.equal(restored.geometry, repaired); assert.equal(repairSource(restored.geometry).original, original);
  assert.equal(restored.userData.repair, undefined);
});

test('project roundtrip retains repaired and original meshes once, including after volume conversion', () => {
  const original = new THREE.BoxGeometry(10, 8, 6), repaired = original.clone(), row = volumeObject();
  row.geometry = repaired; row.repair = { originalGeometry: original, report: repairReport() };
  const linked = { ...row, id: 'copy', name: 'copy', parentId: row.id };
  const before = positions(original), text = encodeProject(scene([row, linked])), json = JSON.parse(text);
  assert.equal(json.geometries.length, 2);
  assert.equal(typeof json.scene.objects[0].repair.originalGeometry, 'number');
  const rows = decodeProject(text).scene.objects;
  assert.equal(rows[0].geometry, rows[1].geometry);
  assert.equal(rows[0].repair.originalGeometry, rows[1].repair.originalGeometry);
  assert.notEqual(rows[0].geometry, rows[0].repair.originalGeometry);
  assert.deepEqual(positions(rows[0].repair.originalGeometry), before);
  assert.deepEqual(rows[0].repair.report, repairReport());
  const restored = restoreSceneObject(rows[0], new THREE.MeshMatcapMaterial());
  assert.equal(repairSource(restored.geometry).original, rows[0].repair.originalGeometry);
  assert.deepEqual(positions(original), before);
});

test('older v1 files omit repair metadata while malformed repair records reject before restore', () => {
  const legacy = encodeProject(scene([object('ordinary')]));
  assert.equal(decodeProject(legacy).scene.objects[0].repair, undefined);
  const row = object('repaired'); row.repair = { originalGeometry: row.geometry.clone(), report: repairReport() };
  const text = encodeProject(scene([row]));
  for (const mutate of [
    repair => repair.originalGeometry = 1000,
    repair => repair.originalGeometry = 0,
    repair => repair.report.inputTriangles = -1,
    repair => repair.report.outputTriangles = .5,
    repair => repair.report.closed = 'true',
    repair => repair.report.boundaryEdges = 2,
    repair => repair.report.tolerance = 0,
    repair => repair.report.warnings = Array(65).fill('warning'),
    repair => repair.report.warnings = ['x'.repeat(1025)],
  ]) assert.throws(() => decodeProject(modify(text, data => mutate(data.scene.objects[0].repair))), /repair/);
});

test('editable SDF shape dimensions, Bézier contours, polygon selections and hard cuts round-trip', () => {
  const cylinder = object('cylinder-sdf', 'sdf-cylinder'), torus = object('torus-sdf', 'sdf-torus'), polygon = object('polygon-sdf', 'sdf-polygon');
  cylinder.sdf = { operation: 'subtract', blend: 0, bottomRadius: 1, topRadius: .4, height: 3, bevel: .1, sweep: 270, hardCut: true };
  torus.sdf = { operation: 'union', blend: .2, majorRadius: 2, tubeRadius: .3, sweep: 300 };
  polygon.sdf = { operation: 'union', blend: 0, height: 2, bevel: .05, contour: [[-1,-1], [1,-1], [1,1], [-1,1]].map(position => ({ position, in: [0,0], out: [0,0] })) };
  polygon.sdf.contour[0].out = [.3, -.1];
  const input = scene([cylinder, torus, polygon]); input.selected = [polygon.id];
  input.polygonPoints = { id: polygon.id, keys: ['0:out', '1:position'], weights: [1,.5] };
  const text = encodeProject(input), restored = decodeProject(text).scene;
  for (let i = 0; i < input.objects.length; i++) assert.deepEqual(restored.objects[i].sdf, input.objects[i].sdf);
  assert.deepEqual(restored.polygonPoints, input.polygonPoints);
  assert.throws(() => decodeProject(modify(text, data => data.scene.polygonPoints.keys[0] = '99:out')), /polygon handle/);
  assert.throws(() => decodeProject(modify(text, data => data.scene.objects[0].sdf.sweep = 999)), /SDF sweep/);
  assert.throws(() => decodeProject(modify(text, data => data.scene.objects[2].sdf.contour[0].position[0] = 1e20)), /polygon anchor/);
  assert.equal(decodeProject(modify(text, data => delete data.scene.polygonPoints)).scene.polygonPoints, null);
});

test('project saving rejects invalid original indices before integer conversion', () => {
  for (const value of [NaN, Infinity, -Infinity, -.5, .5, -1, 2 ** 32, 24]) {
    const geometry = new THREE.BoxGeometry(); geometry.clearGroups();
    geometry.setIndex(new THREE.BufferAttribute(new Float64Array([value, 1, 2]), 1));
    assert.throws(() => encodeProject(scene([object('bad-index', 'stl', geometry)])), /triangle indices/, String(value));
    geometry.dispose();
  }
  const malformed = new THREE.BoxGeometry(); malformed.clearGroups();
  malformed.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 3, 4, 5]), 2));
  assert.throws(() => encodeProject(scene([object('bad-layout', 'stl', malformed)])), /triangle indices/);
  malformed.dispose();
  for (const ArrayType of [Uint16Array, Uint32Array, Float64Array]) {
    const geometry = new THREE.BoxGeometry(); geometry.clearGroups();
    geometry.setIndex(new THREE.BufferAttribute(new ArrayType([0, 1, 2]), 1));
    const input = scene([object('valid-index', 'stl', geometry)]), text = encodeProject(input);
    assert.equal(encodeProject(input), text, 'cached valid output is unchanged');
    const restored = decodeProject(text).scene.objects[0].geometry;
    assert.deepEqual(Array.from(restored.index.array), [0, 1, 2]);
    assert.deepEqual(positions(restored), positions(geometry));
    restored.dispose(); geometry.dispose();
  }
});

test('saving material groups uses the same constraints as opening the saved project', () => {
  for (const patch of [{ count: Infinity }, { count: NaN }, { count: -1 }, { start: .5 }, { start: -1 },
    { start: 36, count: 1 }, { materialIndex: 1024 }, { materialIndex: .5 }]) {
    const geometry = new THREE.BoxGeometry(), input = scene([object('groups', 'cube', geometry)]);
    encodeProject(input); // Invalid later edits must not reuse the valid cache.
    Object.assign(geometry.groups[0], patch);
    assert.throws(() => encodeProject(input), /group/);
    geometry.dispose();
  }
  const geometry = new THREE.BoxGeometry(); geometry.groups = Array.from({ length: 1025 }, () => ({ start: 0, count: 0, materialIndex: 0 }));
  assert.throws(() => encodeProject(scene([object('too-many-groups', 'cube', geometry)])), /material groups/);
  geometry.dispose();
  const valid = new THREE.BoxGeometry(), input = scene([object('valid-groups', 'cube', valid)]);
  const text = encodeProject(input), restored = decodeProject(text).scene.objects[0].geometry;
  assert.deepEqual(restored.groups, valid.groups);
  assert.equal(encodeProject(input), text);
  restored.dispose(); valid.dispose();
});

test('project binary decoding preserves finite float bit patterns and base64 whitespace', () => {
  const bits = new Uint32Array(3072 * 3), patterns = [0, 0x80000000, 1, 0x80000001, 0x3f800000, 0xbf800000, 0x7f7fffff, 0xff7fffff];
  for (let i = 0; i < bits.length; i++) bits[i] = patterns[i % patterns.length];
  const positions = new Float32Array(bits.buffer), normals = new Float32Array(bits.buffer.slice(0));
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3)).setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from({ length: 3072 }, (_, i) => i), 1));
  const text = encodeProject(scene([object('binary', 'stl', geometry)]));
  const data = JSON.parse(text);
  for (const key of ['positions', 'normals', 'index']) data.geometries[0][key] = data.geometries[0][key].replace(/.{80}/g, '$&\n');
  const decoded = decodeProject(JSON.stringify(data)).scene.objects[0].geometry;
  try {
    assert.deepEqual(new Uint8Array(decoded.attributes.position.array.buffer), new Uint8Array(positions.buffer));
    assert.deepEqual(new Uint8Array(decoded.attributes.normal.array.buffer), new Uint8Array(normals.buffer));
    assert.deepEqual(decoded.index.array, geometry.index.array);
  } finally { geometry.dispose(); decoded.dispose(); }
});

test('wireframe displays round-trip: an overlay in wireframeOn beside the old flag, which edges alone keep', () => {
  const shaded = object('shaded'), flat = object('flat'), alone = object('alone'), plain = object('plain');
  shaded.wireframeOn = 'shaded'; flat.wireframeOn = 'flat'; alone.wireframe = true;
  const input = scene([shaded, flat, alone, plain]); input.defaults = { ...input.defaults, defaultWireframeOn: 'flat' };
  const text = encodeProject(input), restored = decodeProject(text).scene;
  assert.deepEqual(restored.objects.map(row => [row.wireframe, row.wireframeOn]),
    [[false, 'shaded'], [false, 'flat'], [true, undefined], [false, undefined]]);
  assert.equal(restored.defaults.defaultWireframeOn, 'flat');
  assert.equal('wireframeOn' in restored.objects[3], false, 'no overlay, no field: as files before it');
  // Edges alone win over an overlay; null is none; nothing else is read.
  const both = decodeProject(modify(text, data => { data.scene.objects[2].wireframeOn = 'shaded'; data.scene.defaults.defaultWireframe = true; })).scene;
  assert.equal(both.objects[2].wireframeOn, undefined); assert.equal(both.defaults.defaultWireframeOn, undefined);
  assert.equal(decodeProject(modify(text, data => { data.scene.objects[0].wireframeOn = null; })).scene.objects[0].wireframeOn, undefined);
  assert.throws(() => decodeProject(modify(text, data => { data.scene.objects[0].wireframeOn = 'wire'; })), /Invalid Esper project: wireframe display\./);
  assert.throws(() => decodeProject(modify(text, data => { data.scene.defaults.defaultWireframeOn = true; })), /Invalid Esper project: default wireframe display\./);
});

test('ceramic surfaces round-trip with their objects and as new objects\' surface; bad ones are refused', () => {
  const vase = object('vase'), plain = object('plain');
  vase.shading = 'ceramic'; vase.ceramic = { color: '#9cc2ae', finish: 0.85, glaze: 1, metal: 0, lustre: 0.3 };
  const input = scene([vase, plain]);
  input.defaults = { ...input.defaults, activeShading: 'ceramic', activeCeramic: { color: '#c2643d', finish: 0.6, glaze: 0, metal: 0, lustre: 0 } };
  const text = encodeProject(input), restored = decodeProject(text).scene;
  assert.deepEqual(restored.objects[0].ceramic, vase.ceramic);
  assert.equal(restored.objects[0].shading, 'ceramic');
  assert.equal('ceramic' in restored.objects[1], false, 'a matcap has no ceramic settings');
  assert.deepEqual(restored.defaults.activeCeramic, input.defaults.activeCeramic);
  assert.equal(restored.defaults.activeShading, 'ceramic');
  // Older files have none; a ceramic object without settings is raw clay;
  // settings on another material are not kept; a colour is lower case.
  assert.equal('activeCeramic' in decodeProject(modify(text, data => { delete data.scene.defaults.activeCeramic; })).scene.defaults, false);
  assert.deepEqual(decodeProject(modify(text, data => { delete data.scene.objects[0].ceramic; })).scene.objects[0].ceramic,
    { color: '#d9cfc0', finish: 0, glaze: 0, metal: 0, lustre: 0 });
  assert.equal(decodeProject(modify(text, data => { delete data.scene.objects[0].ceramic.lustre; })).scene.objects[0].ceramic.lustre, 0, 'no word of a lustre: none');
  assert.equal('ceramic' in decodeProject(modify(text, data => { data.scene.objects[1].ceramic = vase.ceramic; })).scene.objects[1], false);
  assert.equal(decodeProject(modify(text, data => { data.scene.objects[0].ceramic.color = '#9CC2AE'; })).scene.objects[0].ceramic.color, '#9cc2ae');
  for (const bad of [{ color: 'green' }, { color: '#9cc2a' }, { finish: 1.5 }, { glaze: -0.1 }, { metal: '1' }, { lustre: 2 }, { lustre: null }, { color: '#9cc2aé' }]) {
    assert.throws(() => decodeProject(modify(text, data => { Object.assign(data.scene.objects[0].ceramic, bad); })), /Invalid Esper project: ceramic\./, JSON.stringify(bad));
  }
  assert.throws(() => decodeProject(modify(text, data => { data.scene.objects[0].ceramic = 'celadon'; })), /Invalid Esper project: ceramic\./);
  assert.throws(() => decodeProject(modify(text, data => { data.scene.defaults.activeCeramic.finish = 2; })), /Invalid Esper project: default ceramic\./);
  assert.throws(() => encodeProject({ ...input, objects: [{ ...vase, ceramic: { ...vase.ceramic, color: 'x' } }] }), /Invalid Esper project: ceramic\./, 'saving checks it too');
});

test('a scene\'s capture keeps a ceramic object\'s settings, from its material', () => {
  const material = new THREE.MeshMatcapMaterial();
  material.userData.ceramic = { color: '#d6aa45', finish: 0.5, glaze: 0, metal: 1, lustre: 0.2 };
  const gilded = new THREE.Mesh(new THREE.BoxGeometry(), material), plain = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshMatcapMaterial());
  gilded.userData = { kind: 'cube', shading: 'ceramic' }; plain.userData = { kind: 'cube', shading: 'white' };
  const [row, other] = captureSceneObjects([gilded, plain]);
  assert.deepEqual(row.ceramic, { color: '#d6aa45', finish: 0.5, glaze: 0, metal: 1, lustre: 0.2 });
  assert.equal('ceramic' in other, false);
  // A copy of the material (a duplicate's, a cut piece's) keeps it.
  gilded.material = material.clone();
  assert.deepEqual(captureSceneObjects([gilded])[0].ceramic, row.ceramic);
});

test("a decoded geometry's bounding sphere, read from its array, is the one three computes", () => {
  // The same bits: its box's centre, out to its farthest vertex.
  let seed = 7; const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const cases = [new Float32Array(0), new Float32Array([1, 2, 3]), new Float32Array([0, -0, 0, -0, 0, -0]), new Float32Array([-0, -0, -0]),
    new Float32Array([1e30, -1e30, 3, -1e30, 1e30, -3, 1e-30, 0, 5])];
  for (const count of [2, 3, 17, 1000]) for (const scale of [1e-6, 1, 3e7]) cases.push(Float32Array.from({ length: count * 3 }, () => (random() - 0.3) * scale));
  for (const positions of cases) {
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.computeBoundingSphere();
    const expected = geometry.boundingSphere, found = boundingSphereOf(positions);
    for (const [a, b] of [[found.center.x, expected.center.x], [found.center.y, expected.center.y], [found.center.z, expected.center.z], [found.radius, expected.radius]])
      assert(Object.is(a, b), `${a} should be ${b} (${positions.length / 3} vertices)`);
  }
});
