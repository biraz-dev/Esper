import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The occlusion pass's bookkeeping (src/occlusion-pass.ts), without a GPU: its
// buffer sizes, its noise, what counts as a change, and which steps a frame
// draws: a still view refines over REFINE_FRAMES frames and is then reused.
const {
  OcclusionPass, REFINE_FRAMES, REFINE_MS, STILL_PIXELS, MOVING_PIXELS, occlusionScale, hilbertIndex, noiseOffset, sceneKey, sameKey,
  RADIUS_MULTIPLIER, TRACED_FRAMES, TRACED_MS, TRACED_REACH, TRACED_PRIOR_ERROR, TRACED_FRAME_BUDGET_MS, TRACED_MOVING_SHARE, TRACED_CARRIES, TRACED_MOVING_BUDGET_MS, TRACED_PROBATION, TRACED_MAX_RAYS, createTracedResolution, createTracedRays, createMovingTrace, TracedHistory,
  MOVING_SHADOW, R5_START, R4_STEP, MOVING_ROOM_CONES, movingCones, SHADOW_REFINE, SHADOW_REFINE_NARROW, SHADOW_REFINE_SLOW_MS, SHADOW_REST_MS, SHADOW_REFINE_SCALE,
} = await load('occlusion-pass');

test('the noise walks a Hilbert curve: every cell once, each next to the one before', () => {
  const at = new Map();
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) at.set(hilbertIndex(x, y), [x, y]);
  assert.equal(at.size, 64 * 64);
  for (let i = 1; i < 64 * 64; i++) {
    const [ax, ay] = at.get(i - 1), [bx, by] = at.get(i);
    assert.equal(Math.abs(ax - bx) + Math.abs(ay - by), 1, `step ${i}`);
  }
  // Each frame of a still view shifts it; the first frame (and every moving one) does not.
  assert.deepEqual(noiseOffset(0), [0, 0]);
  const shifts = new Set(Array.from({ length: 64 }, (_, frame) => noiseOffset(frame).map(v => v.toFixed(6)).join()));
  assert.equal(shifts.size, 64);
  assert.deepEqual(noiseOffset(64), noiseOffset(0));
});

// The traced occlusion's sequences (sdf-raymarch.ts occlusionTurn), in 32-bit
// fixed point, exact on every graphics card: a pixel starts at its place
// along the Hilbert curve stepped through R5's first four numbers, and each
// frame steps on through R4's (the generalized golden ratios' powers).
test('the traced occlusion\'s sequences: generalized golden ratios, a turn to 2^32', () => {
  const ratio = d => { let x = 2; for (let i = 0; i < 200; i++) x = (1 + x) ** (1 / (d + 1)); return x; };
  for (const [d, fixed] of [[5, R5_START], [4, R4_STEP]]) {
    const phi = ratio(d);
    assert.deepEqual([...fixed], [1, 2, 3, 4].map(k => Math.round(2 ** 32 / phi ** k)), `R${d}`);
    assert.ok(fixed.every(value => Number.isInteger(value) && value > 0 && value < 2 ** 32));
  }
});

test('occlusion resolution: about a CSS pixel each while still, a quarter of that while moving, bounded', () => {
  assert.equal(occlusionScale(1920, 1080, 1, 'still'), 1);
  assert.equal(occlusionScale(1920, 1080, 1, 'moving'), .5);
  // A high-density display: one per CSS pixel, not per device pixel.
  assert.equal(occlusionScale(2880, 1800, 2, 'still'), .5);
  assert.equal(occlusionScale(2880, 1800, 2, 'moving'), .25);
  // A frame already drawn at half resolution while moving.
  assert.equal(occlusionScale(1440, 900, 1, 'moving'), .5);
  // Large frames are bounded.
  for (const [width, height, ratio] of [[3840, 2160, 1], [5120, 2880, 1], [7680, 4320, 2]]) {
    const still = occlusionScale(width, height, ratio, 'still'), moving = occlusionScale(width, height, ratio, 'moving');
    assert(width * height * still * still <= STILL_PIXELS * 1.0001);
    assert(width * height * moving * moving <= MOVING_PIXELS * 1.0001);
    assert(moving < still);
  }
});

test('a scene key changes with the view, a surface, its placement or visibility; not with materials', () => {
  const camera = new THREE.PerspectiveCamera(); camera.position.set(0, 0, 5); camera.updateMatrixWorld();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()), line = new THREE.Line(new THREE.BufferGeometry());
  const objects = [mesh, line];
  const key = () => sceneKey(camera, objects, [10, 20]).slice();
  const before = key();
  assert(sameKey(before, key()));
  assert(!sameKey(null, before));
  mesh.material = new THREE.MeshBasicMaterial({ color: 'red' }); assert(sameKey(before, key()), 'colour does not change occlusion');
  line.position.x = 3; line.updateMatrixWorld(); assert(sameKey(before, key()), 'only meshes are drawn into the depth');
  for (const change of [
    () => { camera.position.x = .1; camera.updateMatrixWorld(); },
    () => { camera.zoom = 2; camera.updateProjectionMatrix(); },
    () => { mesh.position.y = .5; mesh.updateMatrixWorld(); },
    () => { mesh.geometry.attributes.position.needsUpdate = true; },
    () => { mesh.geometry = new THREE.BoxGeometry(); },
    () => { mesh.visible = false; },
  ]) {
    const was = key(); change(); assert(!sameKey(was, key()), String(change));
  }
  // Hidden by its layers (as display snapshots hide what a proxy stands in for).
  mesh.visible = true; const shown = key(); mesh.layers.mask = 0; assert(!sameKey(shown, key()));
  // Or by its material, as the edges-alone display hides the surface (wire-display.ts).
  mesh.layers.enableAll(); const drawn = key(); mesh.material.visible = false; assert(!sameKey(drawn, key()), 'a hidden material draws no depth');
  assert(!sameKey(sceneKey(camera, objects, [10, 20]).slice(), sceneKey(camera, objects, [10, 21])), 'the buffer size counts');
});

// A renderer that only records what is drawn: 'depth' (the scene with the
// depth material), or a full-screen material's name, and where.
function recorder() {
  const drawn = [];
  const renderer = {
    autoClear: true, autoClearColor: true, autoClearDepth: true, autoClearStencil: true,
    toneMapping: THREE.NoToneMapping, outputColorSpace: THREE.SRGBColorSpace, toneMappingExposure: 1, target: null,
    setRenderTarget(target) { this.target = target; }, getClearColor(color) { return color; }, getClearAlpha() { return 1; },
    setClearColor() {}, clear() {}, compile() { return new Set(); },
    render(object) {
      assert.equal(this.autoClear, false, 'full-screen draws overwrite: no clear first');
      drawn.push(object.isScene ? `depth${object.overrideMaterial ? '' : ' without its material'}` : `${object.material.name}${this.target ? '' : ' to screen'}`);
    },
  };
  return { renderer, drawn, frame() { drawn.length = 0; } };
}

// Cast shadows (light.ts) are drawn by the surfaces themselves
// (DepthExtra.shadow) from the depth, the occlusion on or off: at rest from
// the view's own depth, kept while the view, the scene and the light stay;
// while moving from a depth at MOVING_SHADOW of the resolution each way.
test('cast shadows: with the occlusion off too, kept at rest while nothing changes, lighter while moving', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1.5, .1, 100);
  camera.position.set(0, 1, 4); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); scene.add(mesh); mesh.updateMatrixWorld();
  const pass = new OcclusionPass(scene, camera, [mesh]); pass.renderToScreen = true; pass.occlusion = false;
  pass.setSize(300, 200);
  const cast = [];
  pass.depthExtra = {
    draw() {}, key(out) { out.push(7); },
    shadow(renderer, shadowCamera, o) {
      assert.equal(shadowCamera, camera);
      cast.push({ size: o.depthSize.toArray(), cones: o.cones.map(cone => [...cone.direction.toArray(), cone.radius, cone.light, cone.part]), floor: o.floor, depth: o.depth });
      renderer.render({ material: { name: 'Shadow' } });
    },
  };
  pass.shadow = { cones: [{ direction: new THREE.Vector3(0, 1, 0), radius: .07, light: 0, part: 1 }], strength: .5, floor: true, floorY: 0, shares: null, sharesVersion: 0 };
  const { renderer, drawn, frame } = recorder();
  const draw = () => { frame(); pass.render(renderer, null, { texture: new THREE.Texture() }); return [...drawn]; };
  const composite = pass['compositeMaterial'].uniforms;
  assert.deepEqual(draw(), ['depth', 'Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.deepEqual(cast[0].size, [300, 200], 'at rest, at the view\'s resolution');
  assert.equal(composite.shadowOn.value, 1); assert.equal(composite.shadowStrength.value, .5); assert.equal(composite.occlusion.value, 0);
  // Nothing changed: the shadows are reused.
  assert.deepEqual(draw(), ['OcclusionComposite to screen']);
  // Another light: shadows again, from the same depth.
  pass.shadow.cones[0].direction.set(1, 1, 0).normalize();
  assert.deepEqual(draw(), ['Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  // A softer one, or one more disc (of a light of the room's), or its part of that light: again; the same, reused.
  pass.shadow.cones[0].radius = .2; assert.deepEqual(draw(), ['Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  pass.shadow.cones.push({ direction: new THREE.Vector3(0, 0, 1), radius: .4, light: 1, part: 1 });
  assert.deepEqual(draw(), ['Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.deepEqual(cast.at(-1).cones.map(cone => cone.slice(3)), [[.2, 0, 1], [.4, 1, 1]], 'the key first, then the room\'s');
  assert.deepEqual(draw(), ['OcclusionComposite to screen']);
  pass.shadow.cones[1].part = .5; assert.deepEqual(draw(), ['Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  pass.shadow.cones.pop(); assert.deepEqual(draw(), ['Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  pass.shadow.strength = .8; assert.deepEqual(draw(), ['OcclusionComposite to screen'], 'strength only changes the composite');
  assert.equal(composite.shadowStrength.value, .8);
  // The studio's light divides anew (the key's brightness, the environment): shadows again.
  pass.shadow.sharesVersion = 1; assert.deepEqual(draw(), ['Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  // A surface's material changes (the shadows read its picture; the depth and the occlusion do not): shadows
  // again, from the same depth.
  let look = 3;
  pass.depthExtra.shadowKey = out => { out.push(look); };
  assert.deepEqual(draw(), ['Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.deepEqual(draw(), ['OcclusionComposite to screen']);
  look = 4; assert.deepEqual(draw(), ['Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.deepEqual(draw(), ['OcclusionComposite to screen']);
  // The view moves: a lighter depth of their own, and shadows from it.
  pass.quality = 'moving'; camera.position.x = .3; camera.updateMatrixWorld();
  assert.deepEqual(draw(), ['depth', 'Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.deepEqual(cast.at(-1).size, [Math.round(300 * MOVING_SHADOW), Math.round(200 * MOVING_SHADOW)]);
  // Back at rest: the view's own depth again.
  pass.quality = 'still';
  assert.deepEqual(draw(), ['depth', 'Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.deepEqual(cast.at(-1).size, [300, 200]);
  // A room's five discs: all cast at rest; the key and its largest few while the view moves, or a light is
  // being moved (drawn as a moving view is).
  // (A room's lights are cast in full once the view has rested a moment: SHADOW_REST_MS.)
  let clock = Math.ceil(performance.now()) + SHADOW_REST_MS;
  pass.now = () => clock;
  pass.shadow.cones.push(...[.4, .3, .15, .1, .05].map((part, k) => ({ direction: new THREE.Vector3(Math.cos(k), .5, Math.sin(k)).normalize(), radius: .3, light: 1, part })));
  draw(); assert.equal(cast.at(-1).cones.length, 6, 'at rest, every disc');
  pass.quality = 'moving'; camera.position.x = .35; camera.updateMatrixWorld();
  draw(); assert.equal(cast.at(-1).cones.length, 1 + MOVING_ROOM_CONES, 'moving, the key and the largest');
  assert.deepEqual(cast.at(-1).cones.map(cone => cone[5]), [1, .4, .3, .15]);
  pass.quality = 'still'; clock += SHADOW_REST_MS;
  draw(); assert.equal(cast.at(-1).cones.length, 6);
  pass.shadow.quick = true;
  draw(); assert.equal(cast.at(-1).cones.length, 1 + MOVING_ROOM_CONES, 'a light being moved: as a moving view');
  assert.deepEqual(cast.at(-1).size, [Math.round(300 * MOVING_SHADOW), Math.round(200 * MOVING_SHADOW)]);
  pass.shadow.quick = false; clock += SHADOW_REST_MS;
  draw(); assert.equal(cast.at(-1).cones.length, 6, 'let go: in full again');
  assert.deepEqual(cast.at(-1).size, [300, 200]);
  pass.shadow.cones.length = 1;
  // None: nothing drawn for them, and the composite has none.
  pass.shadow = null;
  assert.deepEqual(draw(), ['OcclusionComposite to screen']); assert.equal(composite.shadowOn.value, 0);
  // Light bounced off the surfaces about a crease, in their colour: none by default, a composite setting.
  assert.equal(composite.bounce.value, 0);
  pass.bounce = .6; assert.deepEqual(draw(), ['OcclusionComposite to screen'], 'bounce only changes the composite');
  assert.equal(composite.bounce.value, .6); pass.bounce = 0;
  // With the occlusion on, they start from the depth it drew (no second one).
  pass.occlusion = true; pass.shadow = { cones: [{ direction: new THREE.Vector3(0, 1, 0), radius: .07, light: 0, part: 1 }], strength: .5, floor: true, floorY: 0, shares: null, sharesVersion: 0 };
  camera.position.x = .6; camera.updateMatrixWorld();
  const denoised = ['OcclusionDenoise', 'OcclusionDenoise'];
  assert.deepEqual(draw(), ['depth', 'Occlusion (still)', ...denoised, 'Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.equal(cast.at(-1).depth, pass['depth'].texture);
  assert.equal(composite.shadowOn.value, 1); assert.equal(composite.occlusion.value, 1);
});

test('after the graphics card\'s context is lost nothing drawn before is reused: depth, occlusion and shadows are drawn anew', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1.5, .1, 100);
  camera.position.set(0, 1, 4); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); scene.add(mesh); mesh.updateMatrixWorld();
  const pass = new OcclusionPass(scene, camera, [mesh]); pass.renderToScreen = true;
  pass.setSize(300, 200);
  pass.depthExtra = { draw() {}, key(out) { out.push(7); }, shadow(renderer) { renderer.render({ material: { name: 'Shadow' } }); } };
  pass.shadow = { cones: [{ direction: new THREE.Vector3(0, 1, 0), radius: .07, light: 0, part: 1 }], strength: .5, floor: true, floorY: 0, shares: null, sharesVersion: 0 };
  const { renderer, drawn, frame } = recorder();
  const draw = () => { frame(); pass.render(renderer, null, { texture: new THREE.Texture() }); return [...drawn]; };
  const first = draw();
  assert.ok(first.includes('depth') && first.includes('Shadow') && first.some(name => name.startsWith('Occlusion (')));
  for (let i = 0; i < 40 && !pass.settled; i++) draw();
  assert.deepEqual(draw(), ['OcclusionComposite to screen'], 'settled: everything reused');
  pass.reset();
  const again = draw();
  assert.ok(again.includes('depth') && again.includes('Shadow') && again.some(name => name.startsWith('Occlusion (')), `drawn anew: ${again}`);
  assert.equal(pass.refined, 1, 'refining from its first frame');
});

test('a still view refines over REFINE_FRAMES frames, asking for each, then reuses its occlusion', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1.5, .1, 100);
  camera.position.set(0, 1, 4); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); scene.add(mesh); mesh.updateMatrixWorld();
  const pass = new OcclusionPass(scene, camera, [mesh]); pass.renderToScreen = true;
  pass.setSize(300, 200);
  let asked = 0, clock = 0; pass.onRefine = () => asked++;
  // Frames 16 ms apart, as on a graphics card that keeps up.
  pass.now = () => clock;
  const { renderer, drawn, frame } = recorder();
  const draw = () => { frame(); pass.render(renderer, null, { texture: new THREE.Texture() }); clock += 16; return [...drawn]; };
  const denoised = ['OcclusionDenoise', 'OcclusionDenoise'];
  assert.deepEqual(draw(), ['depth', 'Occlusion (still)', ...denoised, 'OcclusionComposite to screen']);
  assert.equal(pass.refined, 1); assert.equal(asked, 1);
  // Nothing changed: no new depth, one more frame of occlusion each time.
  for (let frames = 2; frames <= REFINE_FRAMES; frames++) {
    assert.deepEqual(draw(), ['Occlusion (still)', ...denoised, 'OcclusionComposite to screen']);
    assert.equal(pass.refined, frames);
  }
  assert.equal(asked, REFINE_FRAMES - 1, 'the final frame asks for no more');
  // Final: drawing again only composites (a hover, say).
  assert.deepEqual(draw(), ['OcclusionComposite to screen']);
  assert.equal(asked, REFINE_FRAMES - 1);
  // The view moves: depth and occlusion again, from the first frame.
  camera.position.x = .2; camera.updateMatrixWorld();
  assert.deepEqual(draw(), ['depth', 'Occlusion (still)', ...denoised, 'OcclusionComposite to screen']);
  assert.equal(pass.refined, 1);
  // A different radius starts over too; strength only changes the composite.
  for (let i = 0; i < REFINE_FRAMES; i++) draw();
  pass.strength = .8; assert.deepEqual(draw(), ['OcclusionComposite to screen']);
  pass.radius = .5; assert.deepEqual(draw(), ['depth', 'Occlusion (still)', ...denoised, 'OcclusionComposite to screen']);
  // A slow card: once REFINE_MS have passed since the first frame, what it
  // has is final, whatever the count.
  camera.position.x = .4; camera.updateMatrixWorld();
  asked = 0; draw(); draw(); clock += REFINE_MS;
  assert.equal(pass.refined, 2); assert.equal(asked, 2);
  assert.deepEqual(draw(), ['OcclusionComposite to screen']);
  assert.equal(asked, 2, 'and it asks for no more frames');
  assert.deepEqual(draw(), ['OcclusionComposite to screen']);
  // Moving frames elsewhere draw their own depth; back where the still view
  // was, its occlusion is reused, with its depth drawn again for the composite.
  pass.quality = 'moving'; camera.position.x = 1; camera.updateMatrixWorld();
  assert.deepEqual(draw(), ['depth', 'Occlusion (moving)', ...denoised, 'OcclusionComposite to screen']);
  pass.quality = 'still'; camera.position.x = .4; camera.updateMatrixWorld();
  assert.deepEqual(draw(), ['depth', 'OcclusionComposite to screen']);
});

test('moving frames draw the lighter occlusion once per change and never ask for more', () => {
  const scene = new THREE.Scene(), camera = new THREE.OrthographicCamera(-2, 2, 2, -2, .1, 100);
  camera.position.set(0, 0, 5); camera.updateMatrixWorld();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); scene.add(mesh); mesh.updateMatrixWorld();
  const pass = new OcclusionPass(scene, camera, [mesh]); pass.renderToScreen = true; pass.quality = 'moving';
  pass.setSize(300, 200);
  let asked = 0; pass.onRefine = () => asked++;
  const { renderer, drawn, frame } = recorder();
  const draw = () => { frame(); pass.render(renderer, null, { texture: new THREE.Texture() }); return [...drawn]; };
  assert.deepEqual(draw(), ['depth', 'Occlusion (moving)', 'OcclusionDenoise', 'OcclusionDenoise', 'OcclusionComposite to screen']);
  assert.deepEqual(draw(), ['OcclusionComposite to screen'], 'held still mid-gesture: reused');
  mesh.position.x = .3; mesh.updateMatrixWorld();
  assert.deepEqual(draw(), ['depth', 'Occlusion (moving)', 'OcclusionDenoise', 'OcclusionDenoise', 'OcclusionComposite to screen']);
  assert.equal(asked, 0);
  // Without occlusion this frame, only the display conversion; into the next
  // buffer when another pass follows.
  pass.occlusion = false; pass.renderToScreen = false;
  frame(); pass.render(renderer, new THREE.WebGLRenderTarget(1, 1), { texture: new THREE.Texture() });
  assert.deepEqual(drawn, ['OcclusionComposite']);
  // Without drawable float targets, only the display conversion.
  renderer.extensions = { has: name => name !== 'EXT_color_buffer_float' };
  mesh.position.x = .6; mesh.updateMatrixWorld();
  assert.deepEqual(draw(), ['OcclusionComposite to screen']);
  delete renderer.extensions;
  // The scene's own background and override come back after the depth pass.
  scene.background = new THREE.Color('red'); const override = new THREE.MeshBasicMaterial(); scene.overrideMaterial = override;
  pass.occlusion = true; pass.renderToScreen = true; mesh.position.x = 0; mesh.updateMatrixWorld();
  draw();
  assert.equal(scene.overrideMaterial, override); assert(scene.background.equals(new THREE.Color('red')));
});

test('surfaces besides the meshes draw into the depth after them, and a change to them starts the occlusion over', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1.5, .1, 100);
  camera.position.set(0, 1, 4); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); scene.add(mesh); mesh.updateMatrixWorld();
  const pass = new OcclusionPass(scene, camera, [mesh]); pass.renderToScreen = true;
  pass.setSize(300, 200);
  let clock = 0, revision = 1; pass.now = () => clock;
  const { renderer, drawn, frame } = recorder();
  pass.depthExtra = {
    draw(target, view) { assert.equal(target, renderer); assert.equal(view, camera); drawn.push('shapes\' depth'); },
    key(out) { out.push(revision); },
  };
  const draw = () => { frame(); pass.render(renderer, null, { texture: new THREE.Texture() }); clock += 16; return [...drawn]; };
  const denoised = ['OcclusionDenoise', 'OcclusionDenoise'];
  assert.deepEqual(draw(), ['depth', 'shapes\' depth', 'Occlusion (still)', ...denoised, 'OcclusionComposite to screen']);
  assert.deepEqual(draw(), ['Occlusion (still)', ...denoised, 'OcclusionComposite to screen'], 'unchanged: it refines');
  revision++;
  assert.deepEqual(draw(), ['depth', 'shapes\' depth', 'Occlusion (still)', ...denoised, 'OcclusionComposite to screen'], 'a shape changed: from the first frame');
});

// Ray-traced (every surface the GPU display's): each frame carries the
// last traced frame's averages into the view (OcclusionReproject: occlusion
// belongs to the shapes' points, not to the view), the shapes set up a ray
// for each pixel of theirs, then every shape marches every ray that passes
// near it (so groups occlude each other), and the pass turns the nearest
// hits into openness, each pixel averaging its own rays (beside the field's
// occlusion where its point is new, which the filter's last pass joins to
// them by TRACED_PRIOR_ERROR), with a reach TRACED_REACH times the
// screen-space radius. A still view refines over TRACED_FRAMES (or
// TRACED_MS); each pixel's blur fades with its own rays.
test('ray-traced, each pixel averages the rays every shape traces, carried from view to view; a still view refines over TRACED_FRAMES or TRACED_MS', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1.5, .1, 100);
  camera.position.set(0, 1, 4); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const pass = new OcclusionPass(scene, camera, []); pass.renderToScreen = true; pass.rayTraced = true;
  pass.setSize(300, 200); pass.radius = .3;
  let clock = 0, asked = 0, shapes = 1; pass.now = () => clock; pass.onRefine = () => asked++;
  const { renderer, drawn, frame } = recorder();
  const traced = [], denoises = [], resolved = [], carried = [], render = renderer.render;
  renderer.render = function (object) {
    const u = object.material?.uniforms;
    if (object.material?.name === 'OcclusionDenoise') denoises.push({ centre: u.centerWeight.value, counts: u.tCounts.value, mode: u.mode.value, last: u.last.value });
    if (object.material?.name === 'OcclusionResolve') resolved.push({ rays: u.tRays.value, average: u.tAverage.value, maxRays: u.maxRays.value, target: this.target });
    if (object.material?.name === 'OcclusionReproject') {
      carried.push({ has: u.hasHistory.value, moved: u.moved.value, refresh: u.refresh.value, maxRays: u.maxRays.value, toPrevious: u.toPrevious.value.clone(), target: this.target });
    }
    render.call(this, object);
  };
  pass.depthExtra = {
    draw() { drawn.push('shapes\' depth'); },
    key(out) { out.push(shapes); },
    occlude(target, view, stage, o) { assert.equal(target, renderer); assert.equal(view, camera); traced.push({ stage, ...o }); drawn.push(stage); },
  };
  const draw = () => { frame(); denoises.length = 0; pass.render(renderer, null, { texture: new THREE.Texture() }); clock += 16; return [...drawn]; };
  const denoised = ['OcclusionDenoise', 'OcclusionDenoise'], filtered = [...denoised, 'OcclusionDenoise'], traces = ['OcclusionReproject', 'setup', 'trace', 'OcclusionResolve'];
  const depths = ['depth', 'shapes\' depth', 'depth', 'shapes\' depth'];
  assert.deepEqual(draw(), [...depths, ...traces, ...filtered, 'OcclusionComposite to screen'], 'the occlusion\'s own depth, and the view\'s for the composite');
  const [setup, trace] = traced;
  // Its own depth, a depth pixel to each of its pixels: a pixel's rays leave
  // from its centre, where the next frame carries its averages from.
  assert.deepEqual([setup.depthSize.toArray(), trace.depthSize.toArray()], [setup.bufferSize.toArray(), setup.bufferSize.toArray()]);
  assert.equal(setup.frame, 0); assert.equal(trace.frame, 0);
  assert.equal(carried[0].has, 0, 'nothing traced yet: every point starts afresh');
  assert.equal(setup.input, carried[0].target.textures[0], 'setting up reads the averages carried into the view');
  assert.equal(resolved[0].average, carried[0].target.textures[0]);
  assert.equal(resolved[0].rays, trace.input, 'the rays the shapes traced are resolved');
  assert.notEqual(setup.input, trace.input);
  assert.ok(Math.abs(trace.radius - .3 * RADIUS_MULTIPLIER * TRACED_REACH) < 1e-12, 'the reach');
  assert.deepEqual([resolved[0].maxRays, carried[0].maxRays, carried[0].refresh, setup.share, trace.share], [TRACED_FRAMES, TRACED_FRAMES, 1, 1, 1], 'still: every pixel traces');
  assert.ok(denoises.every(d => d.counts === resolved[0].target.textures[1]), 'each pixel\'s blur follows its own rays');
  assert.deepEqual(denoises.map(d => d.mode), [1, 2, 2], 'the first pass reads the averages (the rays\' mean, their spread), the next two what the one before left');
  assert.deepEqual(denoises.map(d => d.last), [0, 0, 1], 'the last joins the field\'s occlusion to the rays');
  assert.ok(TRACED_PRIOR_ERROR > 0 && TRACED_PRIOR_ERROR < 1);
  assert.equal(pass.tracedHistory.average, resolved[0].target.textures[0], 'what the next traced frame carries');
  assert.equal(pass.settled, false);
  for (let frames = 2; frames <= TRACED_FRAMES; frames++) {
    assert.deepEqual(draw(), [...traces, ...filtered, 'OcclusionComposite to screen']);
    assert.equal(traced.at(-1).frame, frames - 1); assert.equal(pass.refined, frames);
    assert.deepEqual([carried.at(-1).has, carried.at(-1).moved], [1, 0], 'the same view: carried as it is');
  }
  assert.equal(pass.settled, true); assert.equal(asked, TRACED_FRAMES - 1, 'the final frame asks for no more');
  assert.deepEqual(draw(), ['OcclusionComposite to screen'], 'then reused');
  // The view moves: what was traced carries into it, from the last view,
  // and the still view refines again; on a slow card, what it has once
  // TRACED_MS have passed is final.
  const before = camera.matrixWorldInverse.clone();
  camera.position.x = .2; camera.updateMatrixWorld();
  assert.deepEqual(draw(), [...depths, ...traces, ...filtered, 'OcclusionComposite to screen']);
  assert.deepEqual([carried.at(-1).has, carried.at(-1).moved], [1, 1], 'carried into the moved view');
  assert.ok(carried.at(-1).toPrevious.equals(before.multiply(camera.matrixWorld)), 'from the last view');
  draw(); clock += TRACED_MS;
  assert.deepEqual(draw(), ['OcclusionComposite to screen']);
  assert.equal(pass.refined, 2); assert.equal(pass.settled, true);
  assert.equal(pass['compositeMaterial'].uniforms.coarse.value, 0, 'at rest the view\'s own depth places each pixel');
  // While moving, one pixel in TRACED_MOVING_SHARE traces a frame, and much-carried ones wait for a still view to refresh.
  pass.quality = 'moving'; camera.position.x = .3; camera.updateMatrixWorld();
  assert.deepEqual(draw(), ['depth', 'shapes\' depth', ...traces, ...filtered, 'OcclusionComposite to screen']);
  // (Its depth is then the occlusion's own, no finer: the composite blends the four pixels about each as they lie.)
  assert.equal(pass['compositeMaterial'].uniforms.coarse.value, 1);
  assert.deepEqual([carried.at(-1).has, carried.at(-1).moved, carried.at(-1).refresh, traced.at(-2).share, traced.at(-1).share],
    [1, 1, 0, TRACED_MOVING_SHARE, TRACED_MOVING_SHARE]);
  // A shape changes: every point starts afresh.
  shapes++; pass.quality = 'still';
  draw();
  assert.equal(carried.at(-1).has, 0, 'a shape changed: afresh');
  // Several rays a frame (tracedRays): so many frames' rays, each carried
  // into the next in the same view, the filter after the last; never past
  // TRACED_FRAMES. Moving views trace one.
  pass.tracedRays = 4;
  const before4 = traced.at(-1).frame;
  assert.deepEqual(draw(), [...traces, ...traces, ...traces, ...traces, ...filtered, 'OcclusionComposite to screen']);
  assert.equal(pass.refined, 5); assert.equal(pass.lastRays, 4);
  assert.deepEqual(traced.slice(-8).filter(t => t.stage === 'trace').map(t => t.frame), [1, 2, 3, 4].map(i => (before4 + i) % 4096), 'each its own place in the sequence');
  assert.deepEqual(carried.slice(-3).map(c => [c.has, c.moved]), [[1, 0], [1, 0], [1, 0]], 'each carried as it is');
  while (!pass.settled) draw();
  assert.equal(pass.refined, TRACED_FRAMES, 'no more than TRACED_FRAMES');
  assert.deepEqual(draw(), ['OcclusionComposite to screen']); assert.equal(pass.lastRays, 0);
  pass.quality = 'moving'; camera.position.x = .4; camera.updateMatrixWorld();
  assert.deepEqual(draw(), ['depth', 'shapes\' depth', ...traces, ...filtered, 'OcclusionComposite to screen'], 'moving: one');
  pass.quality = 'still'; pass.tracedRays = 1;
  // With nothing that traces rays, screen space, as before (its filter by its frames, not by noise).
  delete pass.depthExtra.occlude;
  assert.deepEqual(draw(), ['depth', 'shapes\' depth', 'Occlusion (still)', ...denoised, 'OcclusionComposite to screen']);
  assert.deepEqual(denoises.map(d => [d.mode, d.counts]), [[0, null], [0, null]]);
});

// Rays a frame: twice as many while a rest's frames keep up with the
// display, half once they fall behind, and no more than that for the rest of
// the rest; the next rest may grow again, from what was learned.
test('createTracedRays: more rays a frame while still frames keep pace with the display, fewer once they fall behind', () => {
  const rays = createTracedRays();
  let time = 0;
  const frames = (count, interval, traced = true) => { let k = 0; for (let i = 0; i < count; i++) { time += interval; k = rays.frame(time, traced); } return k; };
  assert.equal(frames(4, 16.7), 1, 'three intervals: not judged yet');
  assert.equal(frames(1, 16.7), 2, 'keeping up: twice as many');
  assert.equal(frames(4, 16.7), 4);
  assert.equal(frames(4, 16.7), TRACED_MAX_RAYS);
  assert.equal(frames(4, 16.7), TRACED_MAX_RAYS, 'no more than TRACED_MAX_RAYS');
  assert.equal(frames(4, 33.4), TRACED_MAX_RAYS / 2, 'behind: half');
  assert.equal(frames(8, 16.7), TRACED_MAX_RAYS / 2, 'and no more than that this rest');
  assert.equal(frames(1, 1000, false), TRACED_MAX_RAYS / 2, 'the rest over: as learned');
  assert.equal(frames(5, 16.7), TRACED_MAX_RAYS, 'the next may grow again');
  assert.equal(frames(4, 20), TRACED_MAX_RAYS, 'within a quarter of the display\'s interval: kept');
  frames(1, 0, false);
  assert.equal(frames(5, 100), TRACED_MAX_RAYS / 2);
  assert.equal(frames(4, 100), TRACED_MAX_RAYS / 4);
  assert.equal(frames(4, 100), 1); assert.equal(frames(4, 100), 1, 'never under one');
  // Steady but slow frames (fewer than 50 a second) keep up with nothing: one.
  const slow = createTracedRays(); let t = 0;
  for (let i = 0; i < 20; i++) slow.frame(t += 100, true);
  assert.equal(slow.frame(t += 100, true), 1, 'steady at 10 a second: one');
  // (Two frames for one of the display's: not taken for its interval, and no reason to hold back.)
  const quick = createTracedRays(); let at = 0;
  for (let i = 0; i < 20; i++) { at += i % 2 ? 0.1 : 16.6; quick.frame(at, true); }
  assert.equal(quick.frame(at += 16.6, true), TRACED_MAX_RAYS);
  // Frames are timed at their ends, a display's beat (60 a second) plus each frame's own work. A moving
  // frame of 6 ms, a rest's first of 9 ms, then refining frames of 3 ms end closer together than the beat:
  // that is not the display's interval, and the rest still grows.
  const real = createTracedRays();
  let beat = 0, most = 0;
  const shown = (work, traced) => { beat += 1000 / 60; const now = real.frame(beat + work, traced); most = Math.max(most, now); return now; };
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 30; i++) shown(6, false);
    shown(9, true);
    for (let i = 0; i < 40; i++) shown(3, true);
  }
  assert.equal(most, TRACED_MAX_RAYS, 'grows, whatever the frames before the rest cost');
  // One frame ending late, once, does not hold every later rest back.
  const late = createTracedRays();
  let tick = 0, reached = 0;
  late.frame(tick += 28.7, true); late.frame(tick += 4.7, true);
  for (let round = 0; round < 3; round++) { late.frame(tick += 500, false); for (let i = 0; i < 30; i++) reached = Math.max(reached, late.frame(tick += 1000 / 60, true)); }
  assert.equal(reached, TRACED_MAX_RAYS);
  // A card with room for two rays a frame (each ray 6 ms of a 16.7 ms beat) settles at two.
  const modest = createTracedRays();
  let clock = 0, now = 1, settled = [];
  for (let i = 0; i < 80; i++) { clock += Math.ceil((2 + 6 * now) / (1000 / 60)) * (1000 / 60); now = modest.frame(clock, true); if (i >= 60) settled.push(now); }
  assert.ok(settled.every(count => count === 2), `two a frame: ${settled}`);
});

// The traced occlusion's resolution follows the setting for resolution
// while moving: Full keeps it, Smooth halves it, and Auto halves it once a
// rest's traced frames come slower than TRACED_FRAME_BUDGET_MS, and keeps it so.
test('the traced occlusion\'s resolution: Full keeps it, Smooth halves it, Auto halves it once traced frames come slowly', () => {
  const rest = (resolution, mode, interval, frames = 10, from = 0) => {
    let scale;
    for (let i = 0; i < frames; i++) scale = resolution.frame(mode, from + i * interval, true, i + 1);
    return scale;
  };
  assert.equal(rest(createTracedResolution(), 'full', TRACED_FRAME_BUDGET_MS * 3), 1, 'Full: always full');
  assert.equal(rest(createTracedResolution(), 'smooth', 5), .5, 'Smooth: always half');
  const auto = createTracedResolution();
  assert.equal(rest(auto, 'auto', 16), 1, 'Auto: frames in time keep it full');
  assert.equal(rest(auto, 'auto', TRACED_FRAME_BUDGET_MS * 1.5, 6, 1e5), 1, 'five intervals do not decide');
  assert.equal(auto.frame('auto', 2e5, false, 0), 1, 'a moving frame starts the count over');
  assert.equal(rest(auto, 'auto', TRACED_FRAME_BUDGET_MS * 1.5, 7, 3e5), .5, 'six slow intervals of one rest halve it');
  assert.equal(rest(auto, 'auto', 16, 10, 4e5), .5, 'and it does not go back up by itself');
  assert.equal(auto.frame('full', 5e5, true, 1), 1, 'Full: full again');
  assert.equal(auto.frame('auto', 6e5, false, 0), 1, 'and it forgets what Auto learned');
});

test('the traced occlusion is drawn at tracedScale of a still view\'s resolution; at another size it carries what it traced', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1.5, .1, 100);
  camera.position.set(0, 1, 4); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const pass = new OcclusionPass(scene, camera, []); pass.renderToScreen = true; pass.rayTraced = true;
  pass.setSize(400, 300);
  const sizes = [], carried = [];
  pass.depthExtra = {
    draw() {}, key(out) { out.push(1); },
    occlude(target, view, stage, o) { if (stage === 'setup') sizes.push([o.bufferSize.x, o.bufferSize.y]); },
  };
  const { renderer, frame } = recorder(), render = renderer.render, resolved = [];
  renderer.render = function (object) {
    const u = object.material?.uniforms;
    if (object.material?.name === 'OcclusionReproject') {
      carried.push({ has: u.hasHistory.value, size: u.historySize.value.toArray(), average: u.tAverage.value, width: u.tAverage.value?.image.width });
    }
    if (object.material?.name === 'OcclusionResolve') resolved.push(this.target);
    render.call(this, object);
  };
  const draw = () => { frame(); pass.render(renderer, null, { texture: new THREE.Texture() }); };
  draw(); draw();
  assert.deepEqual(sizes, [[400, 300], [400, 300]]);
  const before = resolved.at(-1);
  pass.tracedScale = .5; draw();
  assert.deepEqual(sizes.at(-1), [200, 150], 'half resolution');
  assert.deepEqual([carried.at(-1).has, carried.at(-1).size], [1, [400, 300]], 'carrying what it traced at full resolution');
  assert.equal(carried.at(-1).average, before.textures[0], 'from the averages it left there');
  assert.equal(carried.at(-1).width, 400, 'not resized (which would lose them) until carried');
  assert.notEqual(resolved.at(-1), before, 'the new averages drawn into a target of the new size');
  assert.equal(pass.refined, 1, 'refining again, from its first frame');
  pass.rayTraced = false; pass.depthExtra.occlude = undefined; draw();
  assert.equal(pass.refined, 1, 'screen space at the still view\'s own resolution, from its first frame');
});

// The full-resolution chain's pass (still) and the reduced one's (moving)
// share one TracedHistory: a view that starts moving carries what the still
// view traced, and one that stops carries what the moving view traced.
test('passes sharing a TracedHistory carry what either traced, whatever their sizes', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1.5, .1, 100);
  camera.position.set(0, 1, 4); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const shared = new TracedHistory(), carried = [];
  const passes = [400, 200].map(width => {
    const pass = new OcclusionPass(scene, camera, []); pass.renderToScreen = true; pass.rayTraced = true;
    pass.tracedHistory = shared; pass.setSize(width, width * .75);
    pass.depthExtra = { draw() {}, key(out) { out.push(1); }, occlude() {} };
    return pass;
  });
  const [still, moving] = passes; moving.quality = 'moving';
  const { renderer, frame } = recorder(), render = renderer.render;
  renderer.render = function (object) {
    const u = object.material?.uniforms;
    if (object.material?.name === 'OcclusionReproject') carried.push({ has: u.hasHistory.value, size: u.historySize.value.toArray(), carries: u.moved.value });
    render.call(this, object);
  };
  const draw = pass => { frame(); pass.render(renderer, null, { texture: new THREE.Texture() }); };
  draw(still);
  assert.deepEqual(shared.size.toArray(), [400, 300]);
  camera.position.x = .3; camera.updateMatrixWorld(); draw(moving);
  assert.deepEqual(carried.at(-1), { has: 1, size: [400, 300], carries: 1 }, 'the moving view carries the still one\'s: one carry');
  assert.deepEqual(shared.size.toArray(), [200, 150]);
  assert.equal(shared.frame, 2, 'each traced frame takes the next place in the sequence');
  draw(still);
  assert.deepEqual(carried.at(-1), { has: 1, size: [200, 150], carries: TRACED_CARRIES },
    'and the still view the moving one\'s, coarser: as many carries as refresh it at rest');
});

// A moving view traces its occlusion where it keeps up. At each resolution
// while moving, its first traced frames are on probation: TRACED_PROBATION
// intervals slower than TRACED_MOVING_BUDGET_MS (the median), or four far
// slower, and moving views at that resolution or above read the field for the
// session; a lower resolution gets a probation of its own.
test('moving views trace where they keep up: a probation at each resolution while moving', () => {
  const slowly = TRACED_MOVING_BUDGET_MS * 1.5;
  const gesture = (trace, interval, frames, from = 0, scale = 1) => { for (let i = 0; i < frames; i++) trace.frame(from + i * interval, true, scale); };
  const fast = createMovingTrace();
  assert.equal(fast.probing(1), true, 'on probation at first');
  gesture(fast, 16, TRACED_PROBATION + 1);
  assert.equal(fast.allowed(1), true, 'frames in time: traced');
  assert.equal(fast.probing(1), false, 'and its probation is over');
  assert.equal(fast.probing(.5), false, 'at a lower resolution too');
  gesture(fast, slowly * 4, 60, 1e5);
  assert.equal(fast.allowed(1), true, 'later slow frames are Auto\'s to answer, by the resolution');

  const slow = createMovingTrace();
  gesture(slow, slowly, TRACED_PROBATION);
  assert.equal(slow.allowed(1), true, 'seven intervals do not decide');
  // A frame that did not move, or did not trace, is not measured, nor the
  // pause before the next: the count goes on from where it was.
  slow.frame(1e5, false, 1);
  gesture(slow, slowly, 2, 2e5);
  assert.equal(slow.allowed(1), false, 'eight slow intervals: the field, at this resolution');
  assert.equal(slow.probing(1), false);
  gesture(slow, 16, 60, 3e5);
  assert.equal(slow.allowed(1), false, 'for the session');
  assert.equal(slow.allowed(.75), true, 'a lower resolution traces again');
  assert.equal(slow.probing(.75), true, 'on probation of its own');
  gesture(slow, 16, TRACED_PROBATION + 1, 4e5, .75);
  assert.equal(slow.allowed(.75), true);
  assert.equal(slow.probing(.75), false, 'and keeps up there');
  assert.equal(slow.allowed(1), false);

  const far = createMovingTrace();
  gesture(far, 4 * TRACED_MOVING_BUDGET_MS, 5);
  assert.equal(far.allowed(1), false, 'four intervals far too slow decide');

  // (Within one gesture, as when Full is chosen while moving.)
  const switched = createMovingTrace();
  gesture(switched, slowly, 6);
  gesture(switched, slowly, 4, 6 * slowly, .5);
  assert.equal(switched.allowed(.5), true, 'another resolution starts the probation over');
  assert.equal(switched.allowed(1), true);
  gesture(switched, slowly, 5, 10 * slowly, .5);
  assert.equal(switched.allowed(.5), false);
  assert.equal(switched.allowed(.25), true);
});

// A form just made is drawn by a program that stands in for its own (sdf-raymarch.ts slower), and takes up to twice as long.
// Its frames can tell that tracing is too slow, where it is so even at half their time; never that it keeps up, or a
// form whose own come late would be traced for the session. (Wrong versions seen to fail here: such frames not judged at
// all; judged as they come; taken for a proof that it keeps up; counted together with those that came before or after.)
test('frames that a stand-in drew can end a moving view\'s tracing, by half their time, but not its probation', () => {
  const turn = (trace, interval, frames, slower, from = 0) => { for (let i = 0; i < frames; i++) trace.frame(from + i * interval, true, 1, slower); };
  const slowly = TRACED_MOVING_BUDGET_MS * 1.5;
  const heavy = createMovingTrace(); turn(heavy, 2 * slowly, TRACED_PROBATION + 1, 2); assert.equal(heavy.allowed(1), false, 'too slow even so');
  const later = createMovingTrace(); turn(later, slowly, 60, 2); assert.deepEqual([later.allowed(1), later.probing(1)], [true, true], 'late by the stand-in alone: nothing is told yet');
  turn(later, slowly, TRACED_PROBATION + 1, 1, 1e5); assert.equal(later.allowed(1), false, 'its own are late too');
  const quick = createMovingTrace(); turn(quick, 16, 60, 2); assert.equal(quick.probing(1), true); turn(quick, 16, TRACED_PROBATION, 1, 1e5); assert.equal(quick.probing(1), true, 'counted from its own first frame'); turn(quick, 16, 3, 1, 2e5); assert.deepEqual([quick.allowed(1), quick.probing(1)], [true, false]);
  // It grows heavy while the stand-in still draws it: the last few are what it goes by.
  const grown = createMovingTrace(); turn(grown, 16, 60, 2); turn(grown, 2 * slowly, TRACED_PROBATION, 2, 1e5); assert.equal(grown.allowed(1), false);
});

// Stats → GPU work by pass: a frame times one stage on the graphics card
// (OcclusionPass.timing), the card timing one stretch at a time; each stage
// brackets its own draws and no others, and a stage the frame does not draw
// times nothing.
test('a frame times the stage asked for, around that stage\'s draws alone', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1.5, .1, 100);
  camera.position.set(0, 1, 4); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const { renderer, drawn, frame } = recorder();
  const expected = {
    depth: ['depth', 'shapes\' depth', 'depth', 'shapes\' depth'], carry: ['OcclusionReproject'], rays: ['setup', 'trace'], resolve: ['OcclusionResolve'],
    filter: ['OcclusionDenoise', 'OcclusionDenoise', 'OcclusionDenoise'], composite: ['OcclusionComposite to screen'],
  };
  for (const [stage, draws] of Object.entries(expected)) {
    const pass = new OcclusionPass(scene, camera, []); pass.renderToScreen = true; pass.rayTraced = true;
    pass.setSize(300, 200); pass.radius = .3; pass.now = () => 0;
    pass.depthExtra = { draw() { drawn.push('shapes\' depth'); }, key(out) { out.push(1); }, occlude(target, view, step) { drawn.push(step); } };
    const timed = [];
    let open = -1;
    pass.timing = { stage, label: `still ${stage}`, timer: {
      begin(label) { assert.equal(label, `still ${stage}`); assert.equal(open, -1, 'one stretch at a time'); open = drawn.length; },
      end() { timed.push(drawn.slice(open)); open = -1; },
    } };
    frame(); pass.render(renderer, null, { texture: new THREE.Texture() });
    assert.equal(open, -1);
    assert.deepEqual(timed, stage === 'depth' ? [draws.slice(0, 2), draws.slice(2)] : [draws], stage);
    // Settled, the depth is kept: the next frame times no depth.
    if (stage === 'depth') { timed.length = 0; frame(); pass.render(renderer, null, { texture: new THREE.Texture() }); assert.deepEqual(timed, []); }
  }
});

test('while the view moves, the key and a room\'s largest discs cast: each light\'s first, then the largest left', () => {
  const cone = (light, part) => ({ direction: new THREE.Vector3(0, 1, 0), radius: .2, light, part });
  const key = cone(0, 1);
  assert.equal(MOVING_ROOM_CONES, 3);
  // A sky as six discs: its three largest.
  const sky = [.22, .2, .17, .16, .15, .1].map(part => cone(1, part));
  assert.deepEqual(movingCones([key, ...sky]), [key, sky[0], sky[1], sky[2]]);
  // A window, a ceiling as three and another window: each light's first.
  const window = cone(1, 1), ceiling = [.4, .35, .25].map(part => cone(2, part)), other = cone(3, 1);
  assert.deepEqual(movingCones([key, window, ...ceiling, other]), [key, window, ceiling[0], other]);
  // Two lights, one of them as four: each one's first, then the largest left.
  const broad = [.3, .28, .22, .2].map(part => cone(2, part));
  assert.deepEqual(movingCones([key, window, ...broad]), [key, window, broad[0], broad[1]]);
  // Few enough, all; the key alone, itself; into the list given.
  assert.deepEqual(movingCones([key, window, other]), [key, window, other]);
  const out = [cone(3, 1)];
  assert.equal(movingCones([key], out), out); assert.deepEqual(out, [key]);
  assert.deepEqual(movingCones([]), []);
});

// A room's lights are broad: one ray toward a disc's middle counts the disc
// as all hidden once its middle is. A still view's shadows are refined over
// the frames after its first, each casting toward another direction of each
// disc's part of the light with a narrower disc, and averaged.
test('a still view refines the shadows of a room\'s lights over SHADOW_REFINE frames after its first; a moving view, a light being moved and the key alone do not', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1.5, .1, 100);
  camera.position.set(0, 1, 4); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); scene.add(mesh); mesh.updateMatrixWorld();
  const pass = new OcclusionPass(scene, camera, [mesh]); pass.renderToScreen = true; pass.occlusion = false;
  pass.setSize(300, 200);
  const cast = [];
  pass.depthExtra = {
    draw() {}, key(out) { out.push(7); },
    shadow(renderer, shadowCamera, o) {
      cast.push({ skipKey: !!o.skipKey, width: o.depthSize.x, height: o.depthSize.y, depth: o.depth, cones: o.cones.map(cone => ({ direction: cone.direction.toArray(), radius: cone.radius, light: cone.light, part: cone.part })) });
      renderer.render({ material: { name: 'Shadow' } });
    },
  };
  // The key, and a sky as two discs, each with directions over its part (the view's frame).
  const unit = (x, y, z) => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; };
  const over = (x, z) => Float32Array.from(Array.from({ length: 16 }, (_, k) => unit(x + .2 * Math.cos(k), 1, z + .2 * Math.sin(k))).flat());
  const key = { direction: new THREE.Vector3(-.4, .6, .69).normalize(), radius: .07, light: 0, part: 1 };
  const discs = [{ direction: new THREE.Vector3(.3, 1, 0).normalize(), radius: .3, light: 1, part: .6, samples: over(.3, 0) }, { direction: new THREE.Vector3(-.3, 1, 0).normalize(), radius: .25, light: 1, part: .4, samples: over(-.3, 0) }];
  pass.shadow = { cones: [key, ...discs], strength: 1, floor: true, floorY: 0, shares: null, sharesVersion: 0 };
  let asked = 0;
  pass.onRefine = () => asked++;
  // (A clock of the test's own: a room's lights are cast in full once the view has rested SHADOW_REST_MS.)
  let clock = 1000;
  pass.now = () => clock;
  const { renderer, drawn, frame } = recorder();
  const draw = () => { frame(); pass.render(renderer, null, { texture: new THREE.Texture() }); return [...drawn]; };
  const average = pass['shadowAverage'], resolve = pass['shadowResolve'], upsample = pass['shadowUpsample'];
  assert.equal(SHADOW_REFINE, 16); assert.ok(SHADOW_REFINE_NARROW > .2 && SHADOW_REFINE_NARROW < .7);
  // The first frame: every disc toward its middle, the key with them, drawn as it is.
  assert.deepEqual(draw(), ['depth', 'Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.equal(cast[0].skipKey, false); assert.deepEqual(cast[0].cones.map(cone => cone.radius), [.07, .3, .25]);
  assert.equal(pass['quad'].material, pass['compositeMaterial']); assert.equal(asked, 1, 'and another frame asked for');
  // Each frame after: the key left out, each disc toward the next of its directions (into the world), narrower,
  // and averaged into what is there: the mean of all so far. Cast at SHADOW_REFINE_SCALE of the view's size each
  // way, from a depth of that size drawn once, and brought up to the view's size along its edges as it is averaged.
  assert.equal(SHADOW_REFINE_SCALE, .5);
  const world = (samples, k) => new THREE.Vector3(samples[k * 3], samples[k * 3 + 1], samples[k * 3 + 2]).transformDirection(camera.matrixWorld).toArray();
  for (let n = 1; n <= SHADOW_REFINE; n++) {
    assert.deepEqual(draw(), [...(n === 1 ? ['depth'] : []), 'Shadow', 'ShadowUpsample', 'OcclusionComposite to screen'], `frame ${n}`);
    const now = cast.at(-1);
    assert.deepEqual([now.width, now.height, now.depth], [150, 100, pass['refineDepth'].texture], 'cast at half the view\'s size each way, from a depth of that size');
    assert.equal(now.skipKey, true);
    assert.deepEqual(now.cones[0].direction, key.direction.toArray(), 'the key\'s direction still said (its share of the light)');
    for (const [i, disc] of discs.entries()) {
      world(disc.samples, n - 1).forEach((v, a) => assert.ok(Math.abs(now.cones[1 + i].direction[a] - v) < 1e-6, `frame ${n}, disc ${i}`));
      assert.ok(Math.abs(now.cones[1 + i].radius - disc.radius * SHADOW_REFINE_NARROW) < 1e-9);
      assert.equal(now.cones[1 + i].light, 1); assert.equal(now.cones[1 + i].part, disc.part);
    }
    assert.ok(Math.abs(upsample.blendAlpha - 1 / (n + 1)) < 1e-12, `frame ${n} is a ${n + 1}th of the mean`);
    assert.equal(asked, n < SHADOW_REFINE ? n + 1 : SHADOW_REFINE, 'frames asked for until the last');
  }
  assert.equal(average.blending, THREE.CustomBlending); assert.equal(average.blendSrcAlpha, THREE.ZeroFactor); assert.equal(average.blendDstAlpha, THREE.OneFactor);
  assert.equal(resolve.blending, THREE.NoBlending); assert.equal(average.uniforms, resolve.uniforms);
  assert.equal(average.blendSrc, THREE.ConstantAlphaFactor); assert.equal(average.blendDst, THREE.OneMinusConstantAlphaFactor);
  // The smaller frame is averaged the same way (the key's part left as it is), read from what was cast, against both depths.
  for (const name of ['blending', 'blendEquation', 'blendSrc', 'blendDst', 'blendSrcAlpha', 'blendDstAlpha']) assert.equal(upsample[name], average[name], name);
  assert.equal(upsample.uniforms.tDiscs.value, pass['refineTarget'].textures[0]); assert.equal(upsample.uniforms.tDiscsMore.value, pass['refineTarget'].textures[1]);
  assert.equal(upsample.uniforms.tDepth.value, pass['depth'].texture); assert.equal(upsample.uniforms.tDepthLow.value, pass['refineDepth'].texture);
  assert.deepEqual([pass['refineTarget'].width, pass['refineTarget'].height, pass['shadowKept'].width, pass['shadowKept'].height], [150, 100, 300, 200], 'what is shown stays the view\'s size');
  assert.match(upsample.fragmentShader, /abs\(z - low\) \/ max\(max\(z, low\), 1e-6\)/);
  assert.match(upsample.fragmentShader, /if \(nearest > 0\.05\) \{[^]*for \(int j = -1; j < 3; j\+\+\)/, 'where none of the four is on the pixel\'s surface, the ring about them is asked');
  // (The shaders' own wording: the room's lights' part into the colour and the key's into alpha, and both read by the composite.)
  assert.match(resolve.fragmentShader, /fragColor = vec4\(vec3\(room\), clamp\(first\.r, 0\.0, 1\.0\)\);/);
  assert.match(pass['compositeMaterial'].fragmentShader, /pow\(max\(kept\.a \+ kept\.r - 1\.0, 0\.0\), 1\.0 \/ 2\.2\)/);
  // Refined: reused, nothing asked for.
  assert.deepEqual(draw(), ['OcclusionComposite to screen']); assert.equal(asked, SHADOW_REFINE);
  // The studio's light divides anew: from the first frame again.
  pass.shadow.sharesVersion = 1;
  assert.deepEqual(draw(), ['Shadow', 'ShadowResolve', 'OcclusionComposite to screen']); assert.equal(cast.at(-1).skipKey, false);
  assert.deepEqual(draw(), ['Shadow', 'ShadowUpsample', 'OcclusionComposite to screen'], 'the smaller depth of this view is still good'); assert.equal(cast.at(-1).skipKey, true);
  // At the view's own size (shadowRefineScale 1): each frame cast from the view's depth and averaged texel for texel.
  pass.shadowRefineScale = 1; pass.shadow.sharesVersion = 2;
  assert.deepEqual(draw(), ['Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.deepEqual(draw(), ['Shadow', 'ShadowAverage', 'OcclusionComposite to screen']);
  assert.deepEqual([cast.at(-1).width, cast.at(-1).depth], [300, pass['depth'].texture]); assert.ok(Math.abs(average.blendAlpha - 1 / 2) < 1e-12);
  pass.shadowRefineScale = SHADOW_REFINE_SCALE;
  // A light being moved: as a moving view, a lighter depth and one frame, nothing refined.
  pass.shadow.quick = true; asked = 0;
  assert.deepEqual(draw(), ['depth', 'Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.equal(cast.at(-1).skipKey, false); assert.deepEqual(cast.at(-1).cones.map(cone => cone.radius), [.07, .3, .25]);
  assert.deepEqual(draw(), ['OcclusionComposite to screen']); assert.equal(asked, 0);
  // Let go: in full again once it has rested a moment, and refined.
  pass.shadow.quick = false; clock += SHADOW_REST_MS;
  assert.deepEqual(draw(), ['Shadow', 'ShadowResolve', 'OcclusionComposite to screen']); assert.equal(asked, 1);
  // The view moving: the same.
  pass.quality = 'moving'; camera.position.x = .5; camera.updateMatrixWorld(); asked = 0;
  assert.deepEqual(draw(), ['depth', 'Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.deepEqual(draw(), ['OcclusionComposite to screen']); assert.equal(asked, 0);
  // The key alone (the simple studio): one frame, as it was.
  pass.quality = 'still'; pass.shadow.cones = [key];
  assert.deepEqual(draw(), ['depth', 'Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.deepEqual(draw(), ['OcclusionComposite to screen']); assert.equal(asked, 0);
  // A render's sample (held; each a fraction of a pixel aside): one frame, the key with a direction of each
  // disc's part, which the render says by the sample's own number: the render's own average refines them, and
  // a sample drawn again (the view moved and come back, a pass chosen anew) is cast as it was.
  pass.shadow.cones = [key, ...discs]; pass.hold = true; pass.holdSamples = 16;
  const held = [];
  for (const k of [0, 1, 2, 1]) {
    pass.holdSample = k; camera.position.x = .5 + .001 * (held.length + 1); camera.updateMatrixWorld();
    assert.deepEqual(draw(), ['depth', 'Shadow', 'ShadowResolve', 'OcclusionComposite to screen'], `sample ${k}`);
    assert.equal(cast.at(-1).skipKey, false); assert.ok(Math.abs(cast.at(-1).cones[1].radius - .3 * SHADOW_REFINE_NARROW) < 1e-9);
    world(discs[0].samples, k).forEach((v, a) => assert.ok(Math.abs(cast.at(-1).cones[1].direction[a] - v) < 1e-6, `sample ${k}: its own direction`));
    held.push(cast.at(-1).cones[1].direction.map(v => v.toFixed(4)).join());
    assert.deepEqual(draw(), ['OcclusionComposite to screen'], 'the same sample again: reused');
    assert.equal(pass['compositeMaterial'].uniforms.tShadow.value, pass['shadowKept'].texture, 'what is composed is what was kept');
  }
  assert.equal(new Set(held).size, 3, 'a direction a sample'); assert.equal(held[3], held[1], 'and the same sample the same direction');
  assert.equal(asked, 0);
  // A sample standing alone (a render of one): as the view's first frame, each disc whole from its middle.
  pass.holdSample = 0; pass.holdSamples = 1; camera.position.x = .52; camera.updateMatrixWorld();
  assert.deepEqual(draw(), ['depth', 'Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.equal(cast.at(-1).skipKey, false); assert.deepEqual(cast.at(-1).cones.map(cone => cone.radius), [.07, .3, .25]);
  assert.deepEqual(cast.at(-1).cones[1].direction, discs[0].direction.toArray());
  // A render's sample while a light is being moved is drawn as the view is, lightly (the render starts over
  // when the light is let go: the page's key holds the sheet's word that one is moving).
  const sky = [.22, .2, .17, .16, .15, .1].map((part, k) => ({ direction: new THREE.Vector3(.1 * k, 1, 0).normalize(), radius: .2, light: 1, part, samples: over(.1 * k, 0) }));
  pass.shadow.cones = [key, ...sky]; pass.shadow.quick = true; pass.holdSample = 3; pass.holdSamples = 16; camera.position.x = .53; camera.updateMatrixWorld();
  assert.deepEqual(draw(), ['depth', 'Shadow', 'ShadowResolve', 'OcclusionComposite to screen']);
  assert.equal(cast.at(-1).cones.length, 4, 'a moving view\'s few'); assert.deepEqual(cast.at(-1).cones[1].direction, sky[0].direction.toArray(), 'each from its middle');
  pass.shadow.quick = false; pass.shadow.cones = [key, ...discs];
  // Refining is for a card with time to spare. Where its frames come slowly (two in a row
  // SHADOW_REFINE_SLOW_MS apart or more) the view keeps the mean it has and asks for no more; one slow frame
  // among quick ones (a pause of the page's) does not end it; the next view starts afresh.
  pass.hold = false; clock += SHADOW_REST_MS;
  const rest = gaps => {
    camera.position.x += .01; camera.updateMatrixWorld(); asked = 0;
    let shadows = 0;
    for (let k = 0; k < 2 + SHADOW_REFINE; k++) { clock += gaps[Math.min(k, gaps.length - 1)]; if (draw().includes('Shadow')) shadows++; }
    return shadows;
  };
  assert.equal(SHADOW_REFINE_SLOW_MS, 80);
  assert.equal(rest([16]), 1 + SHADOW_REFINE, 'quick frames: refined to the end');
  assert.equal(rest([120]), 2, 'slow frames: the first, one more, and enough');
  assert.equal(asked, 2, 'a frame asked for after each of the two, and none after that');
  assert.equal(rest([16, 16, 16, 300, 16]), 1 + SHADOW_REFINE, 'one slow frame among quick ones: carried on');
  assert.equal(rest([16, 16, 16, 100, 100, 16]), 4, 'two in a row: enough, with the mean of the four drawn');
  assert.equal(rest([16]), 1 + SHADOW_REFINE, 'and the next view is refined again');
  // Nor do frames that come late for a program built between them (a new shape's, sdf-raymarch.ts timed); but slow ones
  // after that do.
  let building = Infinity; pass.depthExtra.timed = () => --building < 0;
  assert.equal(rest([120]), 1 + SHADOW_REFINE, 'however many');
  building = 5; assert.equal(rest([120, 120, 120, 120, 120, 16]), 1 + SHADOW_REFINE); building = 5; assert.equal(rest([120]), 1 + 6, 'five of them, and two of its own');
  delete pass.depthExtra.timed; assert.equal(rest([120]), 2, 'none told: judged as they come');
});

// Turning a view in strokes stops it for a moment between them. A room's
// lights cast seven discs at full size the moment a view rests, and sixteen
// refining frames after: begun at every such pause, they hold the next
// stroke up. A view that has only just stopped keeps the shadows it moved
// with for SHADOW_REST_MS, and only then casts in full and refines.
test('a view only just at rest keeps its moving shadows of a room\'s lights for a moment; then casts in full and refines; the key alone is cast in full at once', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1.5, .1, 100);
  camera.position.set(0, 1, 4); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); scene.add(mesh); mesh.updateMatrixWorld();
  const pass = new OcclusionPass(scene, camera, [mesh]); pass.renderToScreen = true; pass.occlusion = false;
  pass.setSize(300, 200);
  const cast = [];
  pass.depthExtra = { draw() {}, key(out) { out.push(7); }, shadow(renderer, shadowCamera, o) { cast.push({ discs: o.cones.length, skipKey: !!o.skipKey, width: o.depthSize.x }); renderer.render({ material: { name: 'Shadow' } }); } };
  const unit = (x, y, z) => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; };
  const over = x => Float32Array.from(Array.from({ length: 16 }, (_, k) => unit(x + .2 * Math.cos(k), 1, .2 * Math.sin(k))).flat());
  const key = { direction: new THREE.Vector3(-.4, .6, .69).normalize(), radius: .07, light: 0, part: 1 };
  const sky = [.22, .2, .17, .16, .15, .1].map((part, k) => ({ direction: new THREE.Vector3(.1 * k, 1, 0).normalize(), radius: .2, light: 1, part, samples: over(.1 * k) }));
  pass.shadow = { cones: [key, ...sky], strength: 1, floor: true, floorY: 0, shares: null, sharesVersion: 0 };
  let asked = 0, clock = 5000;
  pass.onRefine = () => asked++; pass.now = () => clock;
  const { renderer, drawn, frame } = recorder();
  const draw = () => { frame(); cast.length = 0; pass.render(renderer, null, { texture: new THREE.Texture() }); return cast.map(c => `${c.discs} at ${c.width}${c.skipKey ? ' without the key' : ''}`); };
  assert.ok(SHADOW_REST_MS >= 100 && SHADOW_REST_MS <= 400);
  // A view that never moved (the page just opened): in full at once.
  assert.deepEqual(draw(), ['7 at 300']);
  // Moving: the key and three discs, at the moving size, each frame.
  pass.quality = 'moving';
  for (let k = 0; k < 3; k++) { camera.position.x = .1 * (k + 1); camera.updateMatrixWorld(); clock += 8; assert.deepEqual(draw(), ['4 at 100'], `moving frame ${k}`); }
  // Stopped: nothing more is cast while the rest is younger than SHADOW_REST_MS, and a frame is asked for each time
  // (so the full cast comes when it is due without anything else asking).
  pass.quality = 'still'; asked = 0;
  clock += 8; assert.deepEqual(draw(), [], 'the moving frame\'s shadows are kept');
  clock += SHADOW_REST_MS / 2; assert.deepEqual(draw(), []);
  assert.equal(asked, 2, 'a frame asked for while it waits');
  assert.equal(pass['compositeMaterial'].uniforms.tShadow.value, pass['shadowKept'].texture); assert.equal(pass['shadowKept'].width, 100, 'what is shown: the moving size\'s');
  // A stroke begun again inside the moment: moving, as if it had never stopped. Nothing was cast in full.
  pass.quality = 'moving'; camera.position.x = .5; camera.updateMatrixWorld(); clock += 8;
  assert.deepEqual(draw(), ['4 at 100']);
  // Stopped for good: after the moment, in full, then refined.
  pass.quality = 'still';
  clock += SHADOW_REST_MS - 1; assert.deepEqual(draw(), []);
  clock += 2; assert.deepEqual(draw(), ['7 at 300'], 'in full once it has rested');
  clock += 8; assert.deepEqual(draw(), ['7 at 150 without the key'], 'and refining, at half the size');
  // How far the refinement has come, for Stats.
  assert.deepEqual(pass.shadowRefinement, { frames: 1, of: SHADOW_REFINE, stopped: false });
  for (let k = 0; k < SHADOW_REFINE + 2; k++) { clock += 8; draw(); }
  assert.deepEqual(pass.shadowRefinement, { frames: SHADOW_REFINE, of: SHADOW_REFINE, stopped: false });
  // A light being moved, then let go: the same moment before the full cast.
  pass.shadow.quick = true; clock += 8; assert.deepEqual(draw(), ['4 at 100']);
  pass.shadow.quick = false; clock += 8; assert.deepEqual(draw(), []);
  clock += SHADOW_REST_MS; assert.deepEqual(draw(), ['7 at 300']);
  // A render's sample never waits.
  pass.quality = 'moving'; camera.position.x = .6; camera.updateMatrixWorld(); clock += 8; draw();
  pass.quality = 'still'; pass.hold = true; pass.holdSample = 0; pass.holdSamples = 1; clock += 8;
  assert.deepEqual(draw(), ['7 at 300']);
  pass.hold = false;
  // The key alone (the simple studio): in full the moment the view rests, as it always was.
  pass.shadow.cones = [key];
  pass.quality = 'moving'; camera.position.x = .7; camera.updateMatrixWorld(); clock += 8; assert.deepEqual(draw(), ['1 at 100']);
  pass.quality = 'still'; clock += 8; assert.deepEqual(draw(), ['1 at 300']);
  assert.deepEqual(pass.shadowRefinement, { frames: 0, of: 0, stopped: false });
});

test('the shadow stage is timed only where shadows are cast: a still view\'s first frame under the stage\'s label, a refining frame under its own', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1.5, .1, 100);
  camera.position.set(0, 1, 4); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); scene.add(mesh); mesh.updateMatrixWorld();
  const pass = new OcclusionPass(scene, camera, [mesh]); pass.renderToScreen = true; pass.occlusion = false;
  pass.setSize(300, 200); pass.now = () => 0;
  pass.depthExtra = { draw() {}, key(out) { out.push(7); }, shadow(renderer) { renderer.render({ material: { name: 'Shadow' } }); } };
  const key = { direction: new THREE.Vector3(-.4, .6, .69).normalize(), radius: .07, light: 0, part: 1 };
  const disc = { direction: new THREE.Vector3(.3, 1, 0).normalize(), radius: .3, light: 1, part: 1, samples: Float32Array.from(Array.from({ length: 16 }, () => [0, 1, 0]).flat()) };
  pass.shadow = { cones: [key, disc], strength: 1, floor: true, floorY: 0, shares: null, sharesVersion: 0 };
  const { renderer, drawn, frame } = recorder();
  const timed = [];
  let open = -1, label = '';
  const timer = { begin(name) { assert.equal(open, -1, 'one stretch at a time'); label = name; open = drawn.length; }, end() { timed.push([label, ...drawn.slice(open)]); open = -1; } };
  const draw = kind => { frame(); timed.length = 0; pass.timing = { stage: 'shadow', label: `${kind} shadow`, timer }; pass.render(renderer, null, { texture: new THREE.Texture() }); pass.timing = null; return timed.map(entry => entry.join(' | ')); };
  // The first still frame: the cast and its resolve (not the depth drawn for it: that is the depth stage's).
  assert.deepEqual(draw('still'), ['still shadow | Shadow | ShadowResolve']);
  // A refining frame: its own label, so Stats can say what one costs.
  assert.deepEqual(draw('still'), ['still shadow refining | depth | Shadow | ShadowUpsample'], 'with the smaller depth drawn for it');
  assert.deepEqual(draw('still'), ['still shadow refining | Shadow | ShadowUpsample']);
  for (let k = 0; k < SHADOW_REFINE; k++) draw('still');
  // Refined: nothing is cast, and nothing is timed (a nought here would say shadows cost nothing).
  assert.deepEqual(draw('still'), []);
  // Moving: each frame's cast, under the moving label.
  pass.quality = 'moving'; camera.position.x = .3; camera.updateMatrixWorld();
  assert.deepEqual(draw('moving'), ['moving shadow | Shadow | ShadowResolve']);
});
