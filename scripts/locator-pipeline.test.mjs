import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import * as THREE from 'three';
import { load as loadTypeScript, moduleURL } from './load-typescript.mjs';

const dataURL = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const transpile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
async function load(name, replacements = {}) {
  let code = transpile(await readFile(new URL(`../src/${name}.ts`, import.meta.url), 'utf8'))
    .replace(/from ['"]three['"]/g, `from '${new URL('../node_modules/three/build/three.module.js', import.meta.url).href}'`);
  for (const [from, to] of Object.entries(replacements)) code = code.replaceAll(`from '${from}'`, `from '${to}'`);
  code = code.replace(/from ['"]three\/addons\/([^'"]+)['"]/g, (_, path) => `from '${new URL('../node_modules/three/examples/jsm/' + path, import.meta.url).href}'`);
  return import(dataURL(code));
}
const math = dataURL(transpile(await readFile(new URL('../src/surface-analysis-math.ts', import.meta.url), 'utf8')));
await loadTypeScript('geometry-core'); // registers the Rust geometry module
const stlCleanup = await moduleURL('stl-cleanup');
const { exportSTL } = await load('stl', { './stl-cleanup': stlCleanup, './solids-apart': await moduleURL('solids-apart'), './volume-types': await moduleURL('volume-types') });
const { dropToFloor } = await loadTypeScript('floor');
const { createSurfaceAnalysis } = await load('surface-analysis', { './surface-analysis-math': math });
function locator() {
  const object = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshMatcapMaterial());
  object.userData.kind = 'null';
  const display = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-1, 0, 0), new THREE.Vector3(1, 0, 0),
  ]), new THREE.LineBasicMaterial());
  display.scale.set(100, 200, 300);
  object.add(display);
  return object;
}

test('STL omits nulls and their displays without falling back when only nulls are selected', () => {
  const marker = locator(), model = new THREE.Mesh(new THREE.BoxGeometry());
  // Even accidental proxy geometry on the null is never exportable.
  marker.geometry = new THREE.BoxGeometry(100, 100, 100);
  assert.deepEqual(new Uint8Array(exportSTL([marker, model]).buffer), new Uint8Array(exportSTL([model]).buffer));
  assert.throws(() => exportSTL([marker]), /no mesh surfaces/);
  assert.equal(marker.children.length, 1);
});

test('floor snaps a standalone null origin and ignores display size on a tilted workplane', () => {
  const marker = locator();
  const normal = new THREE.Vector3(1, 2, 3).normalize();
  const workplane = { position: new THREE.Vector3(2, -1, 4), orientation: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal) };
  const tangent = new THREE.Vector3(2, -1, 0).normalize();
  marker.position.copy(workplane.position).addScaledVector(normal, -5).addScaledVector(tangent, 3);
  marker.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), .7);
  const rotation = marker.quaternion.clone();
  assert.equal(dropToFloor([[marker]], workplane), 1);
  assert(marker.position.distanceTo(workplane.position.clone().addScaledVector(tangent, 3)) < 1e-8);
  assert(marker.quaternion.equals(rotation)); assert.deepEqual(marker.scale.toArray(), [1, 1, 1]);
  assert.deepEqual(marker.children[0].scale.toArray(), [100, 200, 300]);
  assert.equal(dropToFloor([[marker]], workplane), 0);
});

test('a null branch lands using model vertices and travels rigidly with its model descendants', () => {
  const root = locator(), child = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  root.position.set(0, -30, 0); child.position.set(5, 10, 2);
  const separation = child.position.clone().sub(root.position);
  const workplane = { position: new THREE.Vector3(), orientation: new THREE.Quaternion() };
  assert.equal(dropToFloor([[root, child]], workplane), 1);
  assert.equal(child.position.y, 1); assert.equal(root.position.y, -39);
  assert(child.position.clone().sub(root.position).equals(separation));
  assert.equal(dropToFloor([[root, child]], workplane), 0);
});

test('surface analysis leaves null materials and display lines untouched', () => {
  const marker = locator(), model = new THREE.Mesh(new THREE.BoxGeometry());
  const original = marker.material, displayMaterial = marker.children[0].material, modelMaterial = model.material;
  const scene = new THREE.Scene(); scene.add(marker, model);
  const analysis = createSurfaceAnalysis({ render() {
    assert.equal(marker.material, original); assert.equal(marker.children[0].material, displayMaterial);
    assert.equal(marker.visible, true); assert.equal(marker.children[0].visible, true);
    assert.notEqual(model.material, modelMaterial);
  } }, [marker, model]);
  analysis.render(scene, new THREE.Camera());
  assert.equal(model.material, modelMaterial);
});

// Exercise the existing pass boundary without a GPU: the beauty pass must see
// displays, while the occlusion pass's depth (of model surfaces) must not see them.
const passesURL = dataURL(`
export class EffectComposer {
  constructor(){this.passes=[];} addPass(pass){this.passes.push(pass);}
  render(){for(const pass of this.passes)pass.render();} setSize(){}
}
export class RenderPass {
  static latest; constructor(){RenderPass.latest=this;} render(){this.onRender?.();}
}
export class OcclusionPass {
  static latest; constructor(scene,camera,objects){this.scene=scene;this.camera=camera;this.objects=objects;OcclusionPass.latest=this;}
  render(){this.onRender?.();} setSize(){} warm(){}
}
export const RADIUS_MULTIPLIER = 1.457;
export function createTracedResolution(){return {frame(){return 1;}};}
export function createTracedRays(){return {frame(){return 1;}};}
export function timedStage(timing, stage, draw){return draw();}
export class TracedHistory {}
export function createMovingTrace(){return {allowed(){return true;}, probing(){return false;}, frame(){}};}
export function sceneKey(camera, objects, extra = [], out = []){ out.length = 0; return out; }
export function sameKey(){ return false; }
`);
const passes = await import(passesURL);
const { createAmbientOcclusion } = await load('ambient-occlusion', {
  'three/addons/postprocessing/EffectComposer.js': passesURL, 'three/addons/postprocessing/RenderPass.js': passesURL, './occlusion-pass': passesURL,
  './display-targets': await moduleURL('display-targets'),
});
test('AO keeps null displays in beauty only and restores them even on a pass error', () => {
  const marker = locator(), model = new THREE.Mesh(new THREE.BoxGeometry());
  const scene = new THREE.Scene(); scene.add(marker, model);
  const camera = new THREE.PerspectiveCamera();
  const ao = createAmbientOcclusion({}, scene, camera, [marker, model]);
  passes.RenderPass.latest.onRender = () => {
    assert.equal(marker.visible, true); assert.equal(marker.children[0].visible, true);
  };
  passes.OcclusionPass.latest.onRender = () => {
    assert.equal(marker.visible, false); assert.equal(marker.children[0].visible, false);
    assert.equal(model.visible, true);
  };
  ao.render(camera);
  assert.equal(marker.visible, true); assert.equal(marker.children[0].visible, true);
  passes.OcclusionPass.latest.onRender = () => { throw new Error('normal pass failed'); };
  assert.throws(() => ao.render(camera), /normal pass failed/);
  assert.equal(marker.visible, true); assert.equal(marker.children[0].visible, true);
});

test('display snapshots use the same frozen surfaces in beauty, AO and analysis and restore failures', async () => {
  const { createDisplaySnapshots } = await loadTypeScript('display-snapshots');
  const a=new THREE.Mesh(new THREE.BoxGeometry()),b=new THREE.Mesh(new THREE.BoxGeometry());a.userData.kind=b.userData.kind='sdf-cube';
  const scene=new THREE.Scene(),objects=[a,b];scene.add(...objects);
  const display=createDisplaySnapshots(scene,objects);display.update([{members:objects,ready:true}]);a.position.x=2;display.update([{members:objects,ready:false}]);
  const proxy=display.surface(a),camera=new THREE.PerspectiveCamera(),ao=createAmbientOcclusion({},scene,camera,display.rendered),material=a.material;
  passes.RenderPass.latest.onRender=()=>{assert.equal(a.layers.mask,0);assert.equal(proxy.layers.mask,1);assert.equal(proxy.matrixWorld.elements[12],0);};
  passes.OcclusionPass.latest.onRender=()=>{assert.equal(a.visible,false);assert.equal(proxy.visible,true);assert.equal(proxy.geometry,a.geometry);};
  display.render(()=>ao.render(camera));assert.equal(a.visible,true);assert.equal(a.layers.mask,1);
  const analysis=createSurfaceAnalysis({render(){assert.equal(a.material,material);assert.notEqual(proxy.material,material);assert.equal(a.layers.mask,0);throw Error('analysis failed');}},display.rendered);
  assert.throws(()=>display.render(()=>analysis.render(scene,camera)),/analysis failed/);assert.equal(proxy.material,material);assert.equal(a.layers.mask,1);display.dispose();
});
