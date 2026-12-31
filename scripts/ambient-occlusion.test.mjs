import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The view's occlusion and shadows as the page draws them (src/ambient-occlusion.ts:
// its own composer and passes) over a renderer that only notes what is drawn.

const { createAmbientOcclusion } = await load('ambient-occlusion');

/** `ready`: whether the surfaces drawn besides the meshes can draw what is asked; `timed`: whether how long a rest's frames
 * take tells of them; `slower`: how many times too long the last one can have taken (DepthExtra). */
function stand({ ready, timed, slower, motionMode } = {}) {
  const drawn = [], into = [], listeners = {}, field = { strength: 0 };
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
    depthExtra: { draw() {}, key(out) { out.push(7); }, shadow(r) { r.render({ material: { name: 'Shadow' } }); }, occlude(r, _, stage) { r.render({ material: { name: `Traced ${stage}` } }); }, ready, timed, slower },
    motionMode,
    worldSpace: strength => { field.strength = strength; },
  });
  ao.resize(300, 200);
  const frame = unchanged => { drawn.length = 0; ao.render(camera, 1, true, true, unchanged, false, false); return [...drawn]; };
  const settle = () => { for (let frames = 0; !ao.refined.done && frames < 200; frames++) frame(true); };
  // A frame of flat colours (Matrix's, Analysis's): what it draws, and into what.
  const flat = scale => { drawn.length = 0; into.length = 0; ao.renderFlat(camera, scale); return drawn.map((name, i) => `${name} to ${into[i]}`); };
  // One whose every surface is the graphics card's own: its occlusion is traced, or read from their field.
  const own = (moving = false) => { drawn.length = 0; ao.render(camera, 1, true, !moving, false, true, moving); return [...drawn]; };
  return { ao, frame, own, field, settle, flat, camera, drawn, send: type => { for (const listener of listeners[type] ?? []) listener({ preventDefault() {} }); } };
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

// A program that a frame's occlusion or shadows need, and that has yet to be built, would hold the frame up: it goes
// without them, is not done, and draws them once they can be drawn (sdf-raymarch.ts ready). Wrong versions seen to fail
// here: a frame that goes without counted as done; the field's occlusion left out as well while the traced one is on its
// way; the shadows held back with the occlusion; what was missing in one frame still counted against the next.
test('a frame goes without an occlusion or shadows that cannot be drawn yet, is not done meanwhile, and has them as soon as they can', () => {
  const can = new Set(['depth']), asked = [], s = stand({ ready: what => { asked.push(what); return can.has(what); } });
  // Every surface the graphics card's own: the occlusion is read from their field meanwhile.
  let drawn = s.own();
  assert.equal(s.ao.mode, 'field'); assert.ok(s.field.strength > 0); assert.ok(drawn.includes('scene') && !drawn.some(name => /Traced|Shadow/.test(name)), `${drawn}`);
  assert.deepEqual(asked, ['occlusion', 'shadow']);
  for (let frame = 0; frame < 100; frame++) s.own();
  assert.equal(s.ao.refined.done, false, 'however long it rests');
  can.add('shadow'); drawn = s.own();
  assert.equal(s.ao.mode, 'field'); assert.ok(drawn.includes('Shadow') && !drawn.some(name => /Traced/.test(name)), 'the shadows wait for no occlusion'); assert.equal(s.ao.refined.done, false);
  can.add('occlusion'); drawn = s.own();
  assert.equal(s.ao.mode, 'traced'); assert.equal(s.field.strength, 0); assert.ok(['Traced setup', 'Traced trace', 'Shadow'].every(name => drawn.includes(name)), `${drawn}`);
  for (let frame = 0; !s.ao.refined.done && frame < 2000; frame++) s.own();
  assert.equal(s.ao.refined.done, true, 'refined, with nothing missing');
  // Missing again (a first bend asks for other programs; a card that was reset): what was done before says nothing of it.
  for (const what of ['occlusion', 'shadow']) { can.delete(what); s.own(); assert.equal(s.ao.refined.done, false, `without its ${what}`); can.add(what); s.own(); assert.equal(s.ao.refined.done, true); }
  // Meshes among them: the occlusion is read from every surface's depth, or not drawn at all.
  const mixed = new Set(), t = stand({ ready: what => mixed.has(what) });
  drawn = t.frame(false);
  assert.equal(t.ao.mode, 'none'); assert.ok(drawn.includes('scene') && !drawn.includes('depth') && !drawn.includes('Shadow'), `${drawn}`); assert.equal(t.ao.refined.done, false);
  mixed.add('depth'); mixed.add('shadow'); drawn = t.frame(false);
  assert.equal(t.ao.mode, 'screen'); assert.ok(drawn.includes('depth') && drawn.includes('Shadow')); t.settle(); assert.equal(t.ao.refined.done, true);
  // Flat colours want neither.
  mixed.clear(); t.flat(1); assert.equal(t.ao.mode, 'none'); mixed.add('depth'); mixed.add('shadow'); t.frame(false); t.settle(); assert.equal(t.ao.refined.done, true);
});

// Three rules judge the traced occlusion by how long its frames take: its resolution, halved for the rest of the session
// where a rest's come slowly; whether moving views trace at all, for the session too; and how many rays a frame adds, fewer
// for the rest of a rest that falls behind. A new shape's programs are built between the frames of a rest, a tenth of a
// second or more each (sdf-raymarch.ts timed), and the frames of a movement are drawn by slower ones until then (slower),
// which is told of each once it is drawn. Wrong versions seen to fail here: each rule in turn told of every frame; the
// rules told of nothing once one frame was not to be counted; a movement's frames not judged at all while a stand-in
// draws them, or judged as they come; each judged by what the frame after it was drawn with.
test('nothing is learned from a rest\'s frames that programs were built between, and from a movement\'s that a stand-in drew only what is so even at half their time', t => {
  let now = 1000; t.mock.method(performance, 'now', () => now);
  const learnt = (building, { moving = false, gap = 100, frames = 20 } = {}) => {
    let count = 0;
    const s = stand({ motionMode: () => 'auto', timed: () => count > building, slower: () => count > building ? 1 : 2 });
    for (; count < frames; count++) { now += typeof gap === 'function' ? gap(count) : gap; s.own(moving); }
    return s.ao;
  };
  // A rest whose frames come 100 ms apart, as long as programs are built, and quickly after that; then one that stays slow.
  const quickly = until => count => count <= until ? 100 : 16;
  assert.equal(learnt(12, { gap: quickly(12) }).tracedScale, 1, 'late for the programs built between them'); assert.equal(learnt(-1).tracedScale, .5, 'slow of itself');
  assert.equal(learnt(6).tracedScale, .5, 'slow of itself once they are built');
  // A movement's, by a program that stands in and then by its own: 40 ms by the one and 16 by the other; 40 by both; 100
  // while the stand-in draws it, and never its own.
  const turned = (standsIn, gap) => learnt(standsIn, { moving: true, gap, frames: 30 }).tracesMoving;
  assert.equal(turned(12, count => count <= 13 ? 40 : 16), true, 'late by the stand-in alone'); assert.equal(turned(12, 40), false, 'its own are late too'); assert.equal(turned(-1, 40), false);
  assert.equal(turned(Infinity, 40), true, 'nothing told yet'); assert.equal(turned(Infinity, 100), false, 'too slow even so');
  // The rays a frame adds: many where frames keep up; still as many after one that programs were built in; fewer once they fall behind.
  const s = (late, building) => { let count = 0; const at = stand({ motionMode: () => 'auto', timed: () => !(building && count >= 20 && count < 32) }); let most = 0;
    for (; count < 40; count++) { now += late && count >= 20 && count < 32 ? 100 : 16; at.own(); if (count < 20) most = Math.max(most, at.ao.tracedRays); } return [most, at.ao.tracedRays]; };
  const [most, held] = s(true, true); assert.equal(most, 8); assert.equal(held, 8, 'late for the programs'); assert.ok(s(true, false)[1] < 8, 'behind'); assert.equal(s(false, false)[1], 8);
});

// Stats' line on how the occlusion on screen is made (src/main-stats.ts, cut out and run).
test('Stats says of a view at rest that its occlusion waits for a program, not that shapes change or the view moves', async () => {
  const { default: ts } = await import('typescript'), { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/main-stats.ts', import.meta.url), 'utf8'), from = source.indexOf('  const occlusionReadout = () => {'), to = source.indexOf('  // What the GPU draws converted meshes from, for Stats');
  assert.ok(from > 0 && to > from, 'main-stats.ts holds the passage');
  const passage = ts.transpileModule(source.slice(from, to), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const said = (mode, still, tracesMoving = true, lacking = still) => new Function('getFlatShown', 'ambientOcclusion', `${passage}\nreturn occlusionReadout();`)(() => null,
    { mode, still, tracesMoving, lacking, refined: { frames: 3, done: false }, tracedScale: 1, tracedRays: 1 });
  assert.equal(said('field', true), 'read from the distance field until its shader programs are built'); assert.equal(said('none', true), 'none until its shader program is built');
  // (A render's greyball, once it is done: nothing is on its way.)
  assert.equal(said('none', true, true, false), 'none in this picture');
  assert.equal(said('field', false), 'read from the distance field while shapes change'); assert.match(said('field', false, false), /came too slowly/); assert.equal(said('none', false), 'off while moving');
  assert.equal(said('traced', true), 'ray-traced, full resolution · 3 rays a pixel, refining'); assert.equal(said('traced', false), 'ray-traced, carried along as the view moves');
});
