import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Free tumble (src/tumble.ts): the view turns about the screen's own axes, so
// it has no poles to stop at, as the turntable orbit has.
const { tumble } = await load('tumble');
const near = (a, b, message, slack = 1e-9) => assert.ok(a.distanceTo(b) < slack, `${message}: ${a.toArray()} is not ${b.toArray()}`);
const view = (position, target = new THREE.Vector3()) => {
  const camera = new THREE.PerspectiveCamera(45, 1.5, .1, 100);
  camera.position.copy(position); camera.lookAt(target); camera.updateMatrixWorld();
  return camera;
};
const sight = (camera, target) => target.clone().sub(camera.position).normalize();

test('a drag turns the view as the turntable does away from the poles: right brings the left side round, down looks from above', () => {
  const target = new THREE.Vector3(1, 2, 3), camera = view(new THREE.Vector3(1, 2, 8), target);
  tumble(camera, target, 30, 0, 600);
  assert.ok(camera.position.x < 1 && Math.abs(camera.position.y - 2) < 1e-12, 'a drag to the right: the camera goes round to the left');
  assert.ok(Math.abs(camera.position.distanceTo(target) - 5) < 1e-12, 'at the distance it was');
  near(new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion), sight(camera, target), 'looking at the target');
  const level = view(new THREE.Vector3(1, 2, 8), target);
  tumble(level, target, 0, 30, 600);
  assert.ok(level.position.y > 2 && Math.abs(level.position.x - 1) < 1e-12, 'a drag down: the camera rises');
  // A view's height is a whole turn, the turntable's speed.
  const quarter = view(new THREE.Vector3(1, 2, 8), target);
  tumble(quarter, target, 150, 0, 600);
  near(quarter.position, new THREE.Vector3(-4, 2, 3), 'a quarter of the height, a quarter turn', 1e-9);
});

test('there are no poles: a drag goes over the top and on round, and looking straight down a sideways drag still turns the view', () => {
  const target = new THREE.Vector3(), camera = view(new THREE.Vector3(0, 0, 5));
  const start = camera.position.clone();
  // Up and over in small steps: above, behind and upside down, below, and back.
  const drag = steps => { for (let i = 0; i < steps; i++) tumble(camera, target, 0, 5, 600); };
  drag(30); near(camera.position, new THREE.Vector3(0, 5, 0), 'a quarter turn: straight above', 1e-9);
  drag(30); near(camera.position, new THREE.Vector3(0, 0, -5), 'half: behind', 1e-9);
  near(camera.up, new THREE.Vector3(0, -1, 0), 'upside down there, as a form turned over is', 1e-9);
  drag(60); near(camera.position, start, 'a whole turn: where it began', 1e-9); near(camera.up, new THREE.Vector3(0, 1, 0), 'and upright', 1e-9);
  // Straight above (where the turntable stops, and a sideways drag only spins the view about its own middle).
  const above = view(new THREE.Vector3(0, 0, 5)); tumble(above, target, 0, 150, 600);
  near(above.position, new THREE.Vector3(0, 5, 0), 'straight above', 1e-9);
  const before = above.position.clone();
  tumble(above, target, 75, 0, 600);
  assert.ok(above.position.distanceTo(before) > 3, 'a sideways drag there carries the view round, off the pole');
  assert.ok(Math.abs(above.position.length() - 5) < 1e-9);
});

test('long, wandering drags keep the distance, the aim and a square, unit up; nothing to turn by changes nothing', () => {
  const target = new THREE.Vector3(-2, 1, .5), camera = view(new THREE.Vector3(3, 4, 6), target), distance = camera.position.distanceTo(target);
  let seed = 7; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - .5;
  for (let i = 0; i < 5000; i++) tumble(camera, target, random() * 80, random() * 80, 700);
  assert.ok(Math.abs(camera.position.distanceTo(target) - distance) < 1e-6, 'the distance');
  assert.ok(Math.abs(camera.up.length() - 1) < 1e-9 && Math.abs(camera.up.dot(sight(camera, target))) < 1e-9, 'up: a unit, square to the line of sight');
  near(new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion), sight(camera, target), 'the aim', 1e-9);
  const pose = [camera.position.clone(), camera.quaternion.clone()];
  for (const [dx, dy, height] of [[0, 0, 600], [5, 5, 0], [NaN, 1, 600], [1, Infinity, 600]]) tumble(camera, target, dx, dy, height);
  assert.ok(camera.position.equals(pose[0]) && camera.quaternion.equals(pose[1]));
});

// The turntable (the default), done here now so that Shift can snap a drag:
// OrbitControls' own arithmetic, checked against OrbitControls itself.
const { turntable, axisView, attachTurning, SNAP_DEGREES } = await load('tumble');
const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
const stubElement = () => {
  const listeners = new Map();
  return { style: {}, clientHeight: 600, clientWidth: 900, listeners,
    addEventListener(type, handler, capture) { listeners.set(`${type}${capture ? ' capture' : ''}`, handler); },
    removeEventListener(type, handler, capture) { listeners.delete(`${type}${capture ? ' capture' : ''}`); },
    getRootNode() { return { addEventListener() {}, removeEventListener() {} }; }, ownerDocument: { addEventListener() {}, removeEventListener() {} },
    setPointerCapture() {}, releasePointerCapture() {},
    send(type, event, capture = false) { listeners.get(`${type}${capture ? ' capture' : ''}`)?.({ pointerId: 1, pointerType: 'mouse', button: 0, ...event }); } };
};

test('the turntable turns as OrbitControls does, drag for drag, and stops at its poles', () => {
  for (const upright of [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1)]) {
    const target = new THREE.Vector3(.5, -1, 2), mine = view(new THREE.Vector3(4, 3, 5), target), theirs = mine.clone();
    for (const camera of [mine, theirs]) { camera.up.copy(upright); camera.lookAt(target); }
    const controls = new OrbitControls(theirs, stubElement()); controls.target.copy(target); controls.enableDamping = false; controls.update();
    let seed = 11; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - .5;
    for (let i = 0; i < 400; i++) {
      const dx = Math.round(random() * 120), dy = Math.round(random() * 120);
      turntable(mine, target, dx, dy, 600);
      controls._rotateLeft(2 * Math.PI * dx / 600); controls._rotateUp(2 * Math.PI * dy / 600); controls.update();
      near(mine.position, theirs.position, `drag ${i}`, 1e-7);
      assert.ok(mine.quaternion.angleTo(theirs.quaternion) < 1e-6, `drag ${i}: the same way round`);
    }
    controls.dispose();
  }
  const target = new THREE.Vector3(), camera = view(new THREE.Vector3(0, 0, 5));
  turntable(camera, target, 0, 600, 600);
  assert.ok(camera.position.y > 4.999 && camera.position.length() - 5 < 1e-9, 'a long drag down: straight above, and no further');
  assert.ok(camera.up.equals(new THREE.Vector3(0, 1, 0)), 'the upright is the turntable\'s still');
});

test('near an axis view Shift takes it, squarely; away from one it takes nothing', () => {
  const target = new THREE.Vector3(1, 1, 1), at = (x, y, z) => view(new THREE.Vector3(x, y, z).normalize().multiplyScalar(5).add(target), target);
  // Ten degrees off the front, on the turntable: the front, upright.
  const tilt = THREE.MathUtils.degToRad(10), front = axisView(at(Math.sin(tilt), 0, Math.cos(tilt)), target, false);
  near(front.offset, new THREE.Vector3(0, 0, 5), 'the front, at the distance it was'); near(front.up, new THREE.Vector3(0, 1, 0), 'upright');
  near(front.direction, new THREE.Vector3(0, 0, 1), 'named as the view buttons name it');
  const off = THREE.MathUtils.degToRad(SNAP_DEGREES + 2);
  assert.equal(axisView(at(Math.sin(off), 0, Math.cos(off)), target, false), null, 'beyond its reach: no view');
  assert.equal(axisView(at(1, 1, 1), target, false), null);
  // From above on the turntable: a hair off its pole, headed along the axis nearest the screen's upright.
  const above = at(.05, 1, .12), top = axisView(above, target, false);
  near(top.direction, new THREE.Vector3(0, 1, 0), 'the top');
  assert.ok(top.offset.clone().normalize().angleTo(new THREE.Vector3(0, 1, 0)) < 2e-4 && top.up.equals(new THREE.Vector3(0, 1, 0)), 'a hair off the pole, the turntable\'s upright kept');
  above.position.copy(target).add(top.offset); above.lookAt(target); above.updateMatrixWorld();
  near(new THREE.Vector3().setFromMatrixColumn(above.matrixWorld, 1), new THREE.Vector3(0, 0, -1), 'headed squarely: the screen\'s upright along an axis', 1e-3);
  const below = at(-.1, -1, .03), bottom = axisView(below, target, false);
  below.position.copy(target).add(bottom.offset); below.lookAt(target); below.updateMatrixWorld();
  const heading = new THREE.Vector3().setFromMatrixColumn(below.matrixWorld, 1);
  assert.ok(Math.max(Math.abs(heading.x), Math.abs(heading.z)) > 1 - 1e-6 && Math.abs(heading.y) < 1e-3, 'from below too');
  // Free: square whichever way up the view is.
  const rolled = at(.1, .05, 1); rolled.up.set(1, .1, 0).normalize(); rolled.lookAt(target);
  const free = axisView(rolled, target, true);
  near(free.offset, new THREE.Vector3(0, 0, 5), 'the front'); near(free.up, new THREE.Vector3(1, 0, 0), 'its upright the axis nearest the screen\'s');
});

test('a drag with Shift snaps into an axis view and goes on from where it would have been; a Shift-click that slips does not; Shift is not the controls\' pan', () => {
  const element = stubElement(), target = new THREE.Vector3(), camera = view(new THREE.Vector3(0, 0, 5));
  turntable(camera, target, 60, 0, 600);           // 36 degrees round from the front
  let panHeld = false, snapped = null, updates = 0;
  const detach = attachTurning(element, { free: () => false, enabled: () => true, camera: () => camera, target: () => target,
    after: () => updates++, holdsPan: held => { panHeld = held; }, onSnap: direction => { snapped = direction.clone(); } });
  const angle = () => THREE.MathUtils.radToDeg(camera.position.angleTo(new THREE.Vector3(0, 0, 1)));
  element.send('pointerdown', { clientX: 300, clientY: 300, shiftKey: true }, true);
  assert.equal(panHeld, true, 'the controls are kept from panning by it');
  element.send('pointermove', { clientX: 290, clientY: 300, shiftKey: true });   // back by 6 degrees: 30 off, no view yet
  assert.ok(Math.abs(angle() - 30) < 1e-6);
  element.send('pointermove', { clientX: 265, clientY: 300, shiftKey: true });   // 15 off: within reach
  assert.ok(angle() < 1e-9, 'the front, exactly');
  element.send('pointermove', { clientX: 260, clientY: 300, shiftKey: true });   // 12 off underneath: the front still
  assert.ok(angle() < 1e-9);
  element.send('pointermove', { clientX: 260, clientY: 300, shiftKey: false });  // Shift let go: where the drag itself is
  assert.ok(Math.abs(angle() - 12) < 1e-6, 'without Shift, the view the drag made');
  element.send('pointermove', { clientX: 200, clientY: 300, shiftKey: true });   // on past it: 24 the other side
  assert.ok(Math.abs(angle() - 24) < 1e-6 && camera.position.x > 0, 'left as easily as taken: no sticking');
  element.send('pointermove', { clientX: 225, clientY: 300, shiftKey: true });   // back within reach
  element.send('pointerup', {});
  assert.ok(angle() < 1e-9 && snapped?.equals(new THREE.Vector3(0, 0, 1)), 'ended in the front: said so'); assert.equal(panHeld, false);
  // A Shift-click (to add to a selection) that slips two pixels near a view turns it by that, and takes no view.
  turntable(camera, target, 10, 0, 600); snapped = null;
  element.send('pointerdown', { clientX: 300, clientY: 300, shiftKey: true }, true);
  element.send('pointermove', { clientX: 302, clientY: 300, shiftKey: true });
  element.send('pointerup', {});
  assert.ok(angle() > 4 && snapped === null);
  // Ctrl is the controls' pan, and another button theirs: neither turns the view.
  const before = camera.position.clone();
  element.send('pointerdown', { clientX: 300, clientY: 300, ctrlKey: true }, true); element.send('pointermove', { clientX: 400, clientY: 300, ctrlKey: true }); element.send('pointerup', {});
  element.send('pointerdown', { clientX: 300, clientY: 300, button: 2 }, true); element.send('pointermove', { clientX: 400, clientY: 300 }); element.send('pointerup', {});
  assert.ok(camera.position.equals(before));
  detach(); assert.equal(element.listeners.size, 0);
});

// A drag on a stand-in element: pressed, moved 100 pixels across, let go (a sixth of a turn on the turntable).
const dragOn = element => event => {
  element.send('pointerdown', { clientX: 300, clientY: 300, ...event }, true);
  element.send('pointermove', { clientX: 400, clientY: 300, ...event });
  element.send('pointerup', event);
};

test('over the controls (the canvas), a pen\'s side or middle button, or its tip with Ctrl held, does not turn the view, as the mouse\'s other buttons and Ctrl do not; its tip and a finger turn it as before', () => {
  const element = stubElement(), target = new THREE.Vector3(), camera = view(new THREE.Vector3(0, 0, 5));
  const detach = attachTurning(element, { free: () => false, enabled: () => true, camera: () => camera, target: () => target, after() {}, overControls: true });
  const drag = dragOn(element);
  const before = camera.position.clone();
  // (A pen's side button comes as the right button, as Windows gives it; a second side button as the middle one.)
  for (const event of [{ button: 2, buttons: 2 }, { button: 1, buttons: 4 }, { button: 0, buttons: 1, ctrlKey: true }, { button: 0, buttons: 1, metaKey: true }]) {
    drag({ pointerType: 'pen', ...event });
    assert.ok(camera.position.equals(before), `a pen with ${JSON.stringify(event)} leaves the view to the controls (they pan or zoom by it)`);
  }
  drag({ pointerType: 'pen', button: 0, buttons: 1 });
  assert.ok(camera.position.distanceTo(before) > 1, 'its tip turns the view');
  // (A finger has no other button: with Ctrl held on a keyboard too, it turns the view as it always did.)
  const turned = camera.position.clone();
  drag({ pointerType: 'touch', button: 0, buttons: 1, ctrlKey: true });
  assert.ok(camera.position.distanceTo(turned) > 1, 'a finger turns it');
  detach();
});

test('over the controls, a pen turns the view as before where they take nothing from it: its eraser, its side button with Shift, Ctrl or Meta (their turning, which is off), its tip with Ctrl and Shift (Shift holds their pan off)', () => {
  const element = stubElement(), target = new THREE.Vector3(), camera = view(new THREE.Vector3(0, 0, 5)), held = [];
  const detach = attachTurning(element, { free: () => false, enabled: () => true, camera: () => camera, target: () => target, after() {},
    holdsPan: on => { held.push(on); }, overControls: true });
  const drag = dragOn(element);
  // (Its eraser comes as button 5.)
  for (const event of [{ button: 5, buttons: 32 }, { button: 5, buttons: 32, ctrlKey: true }, { button: 2, buttons: 2, shiftKey: true }, { button: 2, buttons: 2, ctrlKey: true },
    { button: 2, buttons: 2, metaKey: true }, { button: 0, buttons: 1, ctrlKey: true, shiftKey: true }, { button: 0, buttons: 1, metaKey: true, shiftKey: true }]) {
    const before = camera.position.clone(); held.length = 0;
    drag({ pointerType: 'pen', ...event });
    assert.ok(camera.position.distanceTo(before) > 1, `a pen with ${JSON.stringify(event)} turns the view`);
    assert.deepEqual(held, event.shiftKey ? [true, false] : [], 'with Shift, the controls are kept from panning while it turns');
  }
  detach();
});

test('with no controls under it (the view cube), a pen turns the view with any of its buttons, and its tip with Ctrl or Meta, as before; the mouse\'s other buttons and Ctrl still do not', () => {
  const element = stubElement(), target = new THREE.Vector3(), camera = view(new THREE.Vector3(0, 0, 5));
  // (As the cube attaches it: a whole turn in 240 pixels, a press that wanders 4 still a click.)
  const detach = attachTurning(element, { free: () => false, enabled: () => true, camera: () => camera, target: () => target, after() {}, height: () => 240, slack: 4 });
  const drag = dragOn(element);
  for (const event of [{ button: 2, buttons: 2 }, { button: 1, buttons: 4 }, { button: 5, buttons: 32 }, { button: 0, buttons: 1, ctrlKey: true }, { button: 0, buttons: 1, metaKey: true }]) {
    const before = camera.position.clone();
    drag({ pointerType: 'pen', ...event });
    assert.ok(camera.position.distanceTo(before) > 1, `a pen with ${JSON.stringify(event)} turns the view`);
  }
  const before = camera.position.clone();
  for (const event of [{ button: 2, buttons: 2 }, { button: 0, buttons: 1, ctrlKey: true }]) drag({ pointerType: 'mouse', ...event });
  assert.ok(camera.position.equals(before), 'the mouse\'s right button or Ctrl: not turned, as before');
  detach();
});
