import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import * as THREE from 'three';

const transpile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const dataURL = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const math = dataURL(transpile(await readFile(new URL('../src/surface-analysis-math.ts', import.meta.url), 'utf8')));
const code = transpile(await readFile(new URL('../src/surface-analysis.ts', import.meta.url), 'utf8'))
  .replace("from 'three'", `from '${new URL('../node_modules/three/build/three.module.js', import.meta.url).href}'`)
  .replace("from './surface-analysis-math'", `from '${math}'`);
const { createSurfaceAnalysis } = await import(dataURL(code));

test('analysis reuses one GPU material, leaves helpers alone, and restores exact saved shading', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const geometry = new THREE.BoxGeometry();
  const originals = [new THREE.MeshMatcapMaterial({ wireframe: true }), new THREE.MeshMatcapMaterial({ color: 'gold' })];
  const objects = originals.map(material => new THREE.Mesh(geometry, material));
  const helper = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  objects[0].add(helper); scene.add(...objects);
  const helperMaterial = helper.material;
  const positions = Array.from(geometry.getAttribute('position').array);
  let shared;
  const renderer = { render() {
    shared ??= objects[0].material;
    assert.equal(objects[0].material, shared); assert.equal(objects[1].material, shared);
    assert.equal(helper.material, helperMaterial);
    assert.equal(shared.side, THREE.DoubleSide);
  } };
  const analysis = createSurfaceAnalysis(renderer, objects);
  assert.equal(analysis.enabled, false); analysis.setEnabled(true);
  analysis.render(scene, camera);
  const version = shared.version;
  assert.deepEqual(shared.uniforms.direction.value.toArray(), [0, 0, 1]);
  for (const degrees of [3, 12, 45, 75]) {
    analysis.setMode('overhang'); analysis.setThreshold(degrees);
    analysis.setDirection(new THREE.Vector3(0, 2, 2));
    analysis.render(scene, camera);
    assert.equal(shared.version, version, 'threshold/direction/mode do not recompile');
    assert.equal(shared.uniforms.mode.value, 1);
    assert(Math.abs(shared.uniforms.threshold.value - Math.sin(degrees * Math.PI / 180)) < 1e-12);
    assert.deepEqual(objects.map(object => object.material), originals);
  }
  analysis.setDirection(new THREE.Vector3(1e-320, 0, 0));
  analysis.setDirection(new THREE.Vector3()); analysis.setThreshold(NaN);
  assert.deepEqual(shared.uniforms.direction.value.toArray(), [1, 0, 0]);
  assert.equal(shared.uniforms.threshold.value, Math.sin(75 * Math.PI / 180));
  analysis.setEnabled(false);
  assert.equal(originals[0].wireframe, true);
  assert.deepEqual(Array.from(geometry.getAttribute('position').array), positions);
  assert(objects.every(object => object.geometry === geometry));
});

test('saved materials are restored even when rendering fails, including material arrays', () => {
  const original = [new THREE.MeshMatcapMaterial(), new THREE.MeshMatcapMaterial()];
  const object = new THREE.Mesh(new THREE.BoxGeometry(), original);
  const failure = new Error('render failed');
  const analysis = createSurfaceAnalysis({ render() { throw failure; } }, [object]);
  assert.throws(() => analysis.render(new THREE.Scene(), new THREE.Camera()), failure);
  assert.equal(object.material, original);
});

test('analysis keeps world direction camera-independent while projecting small forms far from the origin', () => {
  const object = new THREE.Mesh(new THREE.BoxGeometry()), camera = new THREE.PerspectiveCamera();
  object.position.set(1e8, 2e8, -3e8); camera.position.copy(object.position).add(new THREE.Vector3(4, 3, 5));
  camera.lookAt(object.position); camera.updateMatrixWorld(); object.updateMatrixWorld();
  let material;
  const analysis = createSurfaceAnalysis({ render() { material = object.material; } }, [object]);
  const direction = new THREE.Vector3(1, 2, 3).normalize(); analysis.setDirection(direction);
  analysis.render(new THREE.Scene(), camera);
  assert(material.vertexShader.includes('modelViewMatrix * vec4(position'));
  assert(!material.vertexShader.includes('modelMatrix * vec4(position'));
  const expected = direction.clone().transformDirection(camera.matrixWorldInverse);
  assert(material.uniforms.viewDirection.value.distanceTo(expected) < 1e-12);
  assert(material.uniforms.direction.value.distanceTo(direction) < 1e-12);
  const modelView = camera.matrixWorldInverse.clone().multiply(object.matrixWorld);
  const a = new THREE.Vector3(-.5, 0, 0).applyMatrix4(modelView).toArray().map(Math.fround);
  const b = new THREE.Vector3(.5, 0, 0).applyMatrix4(modelView).toArray().map(Math.fround);
  assert(new THREE.Vector3(...a).distanceTo(new THREE.Vector3(...b)) > .99, 'camera-relative float32 positions retain the one-unit edge');
  camera.position.copy(object.position).add(new THREE.Vector3(-3, 7, 2)); camera.lookAt(object.position);
  analysis.render(new THREE.Scene(), camera);
  assert(material.uniforms.direction.value.distanceTo(direction) < 1e-12, 'orbit never modifies the stored world-space direction');
  assert(material.uniforms.viewDirection.value.distanceTo(direction.clone().transformDirection(camera.matrixWorldInverse)) < 1e-12);
});

test('analysis tells the pure SDF display its mode, world direction and threshold as set', () => {
  const analysis = createSurfaceAnalysis({ render() {} }, []);
  assert.equal(analysis.shading.mode, 1, 'draft by default');
  assert.deepEqual(analysis.shading.direction.toArray(), [0, 0, 1]);
  assert(Math.abs(analysis.shading.threshold - Math.sin(3 * Math.PI / 180)) < 1e-12, 'the 3° default, as its sine');
  analysis.setMode('overhang'); analysis.setThreshold(45); analysis.setDirection(new THREE.Vector3(0, -2, 0));
  const { mode, direction, threshold } = analysis.shading;
  assert.equal(mode, 2); assert.deepEqual(direction.toArray(), [0, -1, 0]); assert(Math.abs(threshold - Math.SQRT1_2) < 1e-12);
  analysis.setMode('draft'); assert.equal(analysis.shading.mode, 1);
});
