import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { installPage } from './page-stand-in.mjs';
import { load } from './load-typescript.mjs';

// What Frame All and Frame Selected take in (src/view.ts, framedBox), when
// the form is drawn from meshes (Stats open, meshes ticked, snapping).
const { framedBox, createView } = await load('view');

// A Line cut's cutter as main.ts makes it: no triangles of its own, its
// guide (sdf-guide.ts, a frame of lines, a child) far larger than the form
// and hidden while the cutter is not selected.
function lineCut(size) {
  const cutter = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  const guide = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2, 2, 2)), new THREE.LineBasicMaterial());
  guide.name = 'SDF operand guide';
  cutter.add(guide); cutter.scale.setScalar(size); cutter.position.set(size, 0, 0); cutter.updateMatrixWorld(true);
  return { cutter, guide };
}
const ball = () => { const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 8), new THREE.MeshBasicMaterial()); mesh.updateMatrixWorld(true); return mesh; };
const same = (a, b) => assert.deepEqual([...a.min.toArray(), ...a.max.toArray()], [...b.min.toArray(), ...b.max.toArray()]);

test('framing leaves out a hidden guide inside a cutter: Frame All after a Line cut frames the form, not the cutter\'s box', () => {
  const form = ball(), { cutter, guide } = lineCut(20);
  guide.visible = false;
  same(framedBox([form, cutter]), new THREE.Box3().setFromObject(form));
});

test('what is shown frames as before, to the last bit: shapes, a guide that shows, extents', () => {
  const form = ball(), { cutter } = lineCut(20), extent = new THREE.Box3(new THREE.Vector3(-3, -1, 0), new THREE.Vector3(0, 4, 2));
  const expected = new THREE.Box3().setFromObject(form).union(new THREE.Box3().setFromObject(cutter)).union(extent);
  same(framedBox([form, cutter, extent]), expected);
  // A shape itself hidden takes no part, as before.
  const hidden = ball(); hidden.position.set(50, 0, 0); hidden.visible = false; hidden.updateMatrixWorld(true);
  same(framedBox([form, hidden]), new THREE.Box3().setFromObject(form));
});

test('a cutter framed alone, its guide hidden (Guides off), frames as before: nothing shown has a size', () => {
  const { cutter, guide } = lineCut(20);
  guide.visible = false;
  same(framedBox([cutter]), new THREE.Box3().expandByObject(cutter));
});

// The view itself (createView) on a stand-in page, framing as Frame All does.
function standInView() {
  const page = installPage();
  // (What view.ts asks of an element beyond the stand-in's: a style.)
  const make = page.document.createElement;
  page.document.createElement = tag => Object.assign(make(tag), { style: { setProperty() {} } });
  // The canvas as the view's controls listen on it (three's OrbitControls, tumble.ts).
  const listened = { addEventListener() {}, removeEventListener() {} };
  const canvas = { ...listened, style: {}, clientHeight: 600, getRootNode: () => listened, ownerDocument: listened, setPointerCapture() {} };
  const viewport = page.document.createElement('main');
  const view = createView(viewport, canvas, () => {});
  const elements = [], gather = element => { elements.push(element); for (const child of element.children) gather(child); };
  gather(viewport);
  return { page, view, face: name => elements.find(element => element.textContent === name) };
}
const finite = (values, what) => assert.ok(values.every(Number.isFinite), `${what}: ${values}`);
// (A 50 mm cube, as a new shape is in millimetres: well beyond the zoom's nearest.)
const unitCube = () => [new THREE.Box3(new THREE.Vector3(-25, -25, -25), new THREE.Vector3(25, 25, 25))];

test('Frame All while the view has no width (two docks in a narrow window) leaves the camera as it was, and once widened frames as always', () => {
  const { page, view, face } = standInView();
  try {
    // In perspective. (main.ts gives the view its width over its height: none wide, 0.)
    view.resize(1.5); const before = view.camera.position.clone();
    view.resize(0); view.frameObjects(unitCube()); view.resize(1.5);
    finite(view.camera.position.toArray(), 'the camera after framing with no width');
    assert.deepEqual(view.camera.position.toArray(), before.toArray(), 'where it was');
    view.frameObjects(unitCube());
    const half = THREE.MathUtils.degToRad(view.camera.fov / 2), expected = before.clone().normalize().multiplyScalar(25 * Math.sqrt(3) / Math.sin(half) * 1.15);
    assert.ok(view.camera.position.distanceTo(expected) < 1e-9, `framed as always: ${view.camera.position.toArray()}, not ${expected.toArray()}`);
    // In the front view (orthographic).
    face('Front').onclick({ isTrusted: true });
    const position = view.camera.position.clone(), projection = [...view.camera.projectionMatrix.elements];
    view.resize(0); view.frameObjects(unitCube()); view.resize(1.5);
    finite(view.camera.position.toArray(), 'the front camera after framing with no width');
    finite(view.camera.projectionMatrix.elements, 'its projection');
    assert.deepEqual(view.camera.position.toArray(), position.toArray()); assert.deepEqual(view.camera.projectionMatrix.elements, projection);
    view.frameObjects(unitCube());
    assert.ok(Math.abs(view.camera.top - 25 * Math.sqrt(3) * 1.15) < 25e-12, `framed as always: ${view.camera.top}`);
    // The cube's faces work from there, as ever.
    face('Top').onclick({ isTrusted: true });
    finite(view.camera.position.toArray(), 'after the top view'); finite(view.camera.projectionMatrix.elements, 'its projection');
  } finally { page.remove(); }
});

// Camera near and far (Settings, and Reset settings) against where the camera stands.
const around = (half, x = 0) => [new THREE.Box3(new THREE.Vector3(x - half, -half, -half), new THREE.Vector3(x + half, half, half))];

test('a change of Camera near or far brings the camera within the new limits at once, looking where it looked: the form does not vanish until the next scroll', () => {
  const { page, view, face } = standInView();
  try {
    view.resize(1.5);
    const distance = () => view.camera.position.distanceTo(view.target);
    const sight = () => view.camera.position.clone().sub(view.target).normalize();
    // In millimetres: far raised to 10 m, a scene 1.5 m across framed, then Reset settings (far 2000 again).
    view.setClipping(.01, 10000); view.frameObjects(around(750));
    const target = view.target.clone(), along = sight();
    assert.ok(distance() > 2000, `framed beyond the old far: ${distance()}`);
    view.setClipping(.01, 2000);
    assert.ok(distance() <= 1800 + 1e-9, `within the zoom's farthest (0.9 of far): ${distance()}`);
    assert.ok(view.target.distanceTo(target) < 1e-9 && sight().distanceTo(along) < 1e-9, 'still looking at the same place from the same side');
    // Far lowered below the camera's distance.
    view.setClipping(.01, 1000);
    assert.ok(distance() <= 900 + 1e-9, `within the lower far: ${distance()}`);
    // Near raised past the camera (the Settings hint: raise Near for depth precision), a 10 mm form framed close.
    view.setClipping(.01, 2000); view.frameObjects(around(5));
    assert.ok(distance() < 50, `framed close: ${distance()}`);
    view.setClipping(50, 2000);
    assert.ok(distance() >= 50.5 - 1e-9, `beyond the zoom's nearest (just past near): ${distance()}`);
    // The front view (orthographic) alike: its picture as it was, the camera within the limits.
    view.setClipping(.01, 10000); face('Front').onclick({ isTrusted: true }); view.frameObjects(around(750));
    const top = view.camera.top, zoom = view.camera.zoom;
    assert.ok(distance() > 2000, `framed beyond the old far: ${distance()}`);
    view.setClipping(.01, 2000);
    assert.ok(distance() <= 1800 + 1e-9, `the front camera within far: ${distance()}`);
    assert.equal(view.camera.top, top); assert.equal(view.camera.zoom, zoom);
  } finally { page.remove(); }
});

test('a change of Camera near or far that leaves the camera within its limits leaves it exactly where it was', () => {
  const { page, view, face } = standInView();
  try {
    view.resize(1.5);
    const pose = () => [...view.camera.position.toArray(), ...view.camera.quaternion.toArray(), ...view.target.toArray(), view.camera.zoom];
    for (const enter of [() => {}, () => face('Front').onclick({ isTrusted: true }), () => face('Top').onclick({ isTrusted: true })]) {
      enter(); view.frameObjects(around(1, 3));
      const before = pose();
      for (const [near, far] of [[.01, 5000], [.001, 2000], [.1, 300], [.01, 2000]]) {
        view.setClipping(near, far);
        assert.deepEqual(pose(), before, `near ${near}, far ${far}`);
        assert.equal(view.camera.near, near); assert.equal(view.camera.far, far);
      }
    }
  } finally { page.remove(); }
});
