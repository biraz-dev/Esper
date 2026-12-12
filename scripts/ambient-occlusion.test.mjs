import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The view's occlusion and shadows as the page draws them (src/ambient-occlusion.ts:
// its own composer and passes) over a renderer that only notes what is drawn.

const { createAmbientOcclusion } = await load('ambient-occlusion');

function stand() {
  const drawn = [], into = [], listeners = {};
  const renderer = {
    autoClear: true, autoClearColor: true, autoClearDepth: true, autoClearStencil: true,
    toneMapping: THREE.NoToneMapping, outputColorSpace: THREE.SRGBColorSpace, toneMappingExposure: 1, target: null,
    domElement: { addEventListener(type, listener) { (listeners[type] ??= []).push(listener); } },
    getPixelRatio() { return 1; }, getSize(v) { return v.set(300, 200); }, getDrawingBufferSize(v) { return v.set(300, 200); },
    getRenderTarget() { return this.target; }, setRenderTarget(target) { this.target = target; }, getClearColor(color) { return color; }, getClearAlpha() { return 1; },
    setClearColor() {}, setClearAlpha() {}, clear() {}, clearDepth() {}, compile() { return new Set(); },
    state: { buffers: { stencil: { setTest() {}, setOp() {}, setFunc() {}, setClear() {}, setLocked() {} }, color: { setMask() {}, setLocked() {} }, depth: { setMask() {}, setLocked() {} } } },
    render(object) {
      drawn.push(object.isScene ? (object.overrideMaterial ? 'depth' : 'scene') : object.material?.name ?? 'quad');
      // (Where: the canvas, or a target of so many pixels and samples.)
      into.push(this.target ? `${this.target.width}x${this.target.height} at ${this.target.samples}` : 'canvas');
    },
  };
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1.5, .1, 100);
  camera.position.set(0, 1, 4); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()); scene.add(mesh); mesh.updateMatrixWorld();
  const shadow = { cones: [{ direction: new THREE.Vector3(0, 1, 0), radius: .07, light: 0, part: 1 }], strength: .5, floor: true, floorY: 0, shares: null, sharesVersion: 0 };
  const ao = createAmbientOcclusion(renderer, scene, camera, [mesh], {
    refine() {}, shadow: () => shadow,
    depthExtra: { draw() {}, key(out) { out.push(7); }, shadow(r) { r.render({ material: { name: 'Shadow' } }); } },
  });
  ao.resize(300, 200);
  const frame = unchanged => { drawn.length = 0; ao.render(camera, 1, true, true, unchanged, false, false); return [...drawn]; };
  const settle = () => { for (let frames = 0; !ao.refined.done && frames < 200; frames++) frame(true); };
  // A frame of flat colours (Matrix's, Analysis's): what it draws, and into what.
  const flat = scale => { drawn.length = 0; into.length = 0; ao.renderFlat(camera, scale); return drawn.map((name, i) => `${name} to ${into[i]}`); };
  return { ao, frame, settle, flat, camera, drawn, send: type => { for (const listener of listeners[type] ?? []) listener({ preventDefault() {} }); } };
}

// While the context is lost nothing is drawn, yet the page still asks for
// frames (the GPU display standing down asks for one), and each marks the
// scene's picture, the depth and the shadows as drawn. Restored, every buffer
// is empty: none of them is reused.
test('once the graphics card\'s context is restored everything is drawn again, whether or not frames were asked for while it was lost', () => {
  for (const between of [false, true]) {
    const s = stand();
    s.frame(false); s.settle();
    assert.deepEqual(s.frame(true), ['OcclusionComposite'], 'at rest with nothing changed: what is kept is shown');
    s.send('webglcontextlost');
    if (between) { s.frame(false); s.settle(); }
    s.send('webglcontextrestored');
    const after = s.frame(true);
    for (const name of ['scene', 'depth', 'Shadow']) assert.ok(after.includes(name), `${name} drawn again${between ? ' after frames while lost' : ''}: ${after}`);
  }
});

// Matrix's colours and Analysis's are flat: no occlusion and no shadows over them, and neither paid for. Their
// frames are drawn at the resolution asked for (full while moving until frames come late, then a step lower:
// moving-resolution.ts): below full, the scene into the reduced chain's target (two samples) and one pass to
// stretch it to the canvas; at full resolution, the scene straight to the canvas and nothing after it.
test('a frame of flat colours is drawn at the resolution asked for, with no occlusion and no shadows, and the reduced target is kept from one gesture to the next', () => {
  const s = stand();
  s.frame(false); s.settle();
  assert.deepEqual(s.flat(1), ['scene to canvas'], 'at rest: one draw of the scene, to the canvas');
  assert.deepEqual(s.ao.drawn, { width: 300, height: 200 });
  assert.equal(s.ao.mode, 'none');
  assert.deepEqual(s.flat(0.5), ['scene to 150x100 at 2', 'OcclusionComposite to canvas'], 'moving at half: a quarter of the pixels, then the upscale');
  assert.deepEqual(s.ao.drawn, { width: 150, height: 100 });
  assert.equal(s.ao.mode, 'none');
  // The same target for every moving frame, and for the next gesture after a rest: nothing made anew.
  const made = [];
  const dispose = THREE.WebGLRenderTarget.prototype.dispose;
  THREE.WebGLRenderTarget.prototype.dispose = function () { made.push(this); return dispose.call(this); };
  try {
    for (let gesture = 0; gesture < 3; gesture++) {
      for (let moving = 0; moving < 4; moving++) assert.deepEqual(s.flat(0.5), ['scene to 150x100 at 2', 'OcclusionComposite to canvas']);
      assert.deepEqual(s.flat(1), ['scene to canvas']);
    }
  } finally { THREE.WebGLRenderTarget.prototype.dispose = dispose; }
  assert.equal(made.length, 0, 'no target given up or resized between gestures');
  // A step of Sharper while moving draws at that step.
  assert.deepEqual(s.flat(0.7), ['scene to 210x140 at 2', 'OcclusionComposite to canvas']);
  assert.deepEqual(s.ao.drawn, { width: 210, height: 140 });
  // And the display's own frame after it draws its scene again (nothing of a flat frame is taken for it).
  const after = s.frame(true);
  assert.ok(after.includes('scene'), `the scene drawn again once the flat colours are gone: ${after}`);
  assert.equal(s.ao.reused, false);
  assert.deepEqual(s.ao.drawn, { width: 300, height: 200 });
});
