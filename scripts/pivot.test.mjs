import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { setWorldPivot, worldPivotPosition, worldPivotQuaternion, centerPivot } = await load('pivot');
const { captureTransform, applyTransform } = await load('group-transform');
const { applyChannels, channelValues } = await load('channel-math');
const { createHistory } = await load('history');
const close = (a,b) => assert(a.distanceTo(b)<1e-7,`${a.toArray()} != ${b.toArray()}`);

test('editing pivot preserves model and descendants through mirrored/sheared parent transforms', () => {
  const parent = new THREE.Group(), mesh = new THREE.Mesh(new THREE.BoxGeometry()), child = new THREE.Mesh(new THREE.BoxGeometry());
  parent.position.set(3,2,-1);parent.rotation.set(.2,.5,-.3);parent.scale.set(-2,1,.5);
  mesh.rotation.set(.4,.2,-.7);parent.add(mesh);mesh.add(child);mesh.updateWorldMatrix(true,true);
  const source = mesh.geometry.getAttribute('position').array.slice(), matrix=mesh.matrixWorld.clone(), childMatrix=child.matrixWorld.clone();
  const point=new THREE.Vector3(5,-2,3), orientation=new THREE.Quaternion().setFromEuler(new THREE.Euler(.7,.4,.2));
  assert(setWorldPivot(mesh,point,orientation));
  close(worldPivotPosition(mesh),point);assert(worldPivotQuaternion(mesh).angleTo(orientation)<1e-7);
  assert(mesh.matrixWorld.equals(matrix));assert(child.matrixWorld.equals(childMatrix));
  assert.deepEqual(mesh.geometry.getAttribute('position').array,source);
});

test('object rotations and axis scale preserve the customized pivot position', () => {
  const mesh=new THREE.Mesh(new THREE.BoxGeometry());mesh.position.set(2,1,-1);mesh.rotation.z=.3;
  const point=new THREE.Vector3(4,3,2);setWorldPivot(mesh,point,new THREE.Quaternion());
  const delta=new THREE.Matrix4().makeTranslation(...point.toArray())
    .multiply(new THREE.Matrix4().makeRotationY(Math.PI/2)).multiply(new THREE.Matrix4().makeScale(2,1,.5))
    .multiply(new THREE.Matrix4().makeTranslation(-point.x,-point.y,-point.z));
  applyTransform(captureTransform(mesh),delta);close(worldPivotPosition(mesh),point);
});

test('numeric rotation/scale pivots in place and absolute position fields move the pivot', () => {
  const mesh=new THREE.Mesh(new THREE.BoxGeometry()), child=new THREE.Mesh(new THREE.BoxGeometry());
  child.userData.parentId=mesh.uuid;child.position.set(3,0,0);
  const point=new THREE.Vector3(1,2,3);setWorldPivot(mesh,point,new THREE.Quaternion());
  applyChannels([mesh],[mesh,child],{rz:90,sx:2,sy:3});close(worldPivotPosition(mesh),point);
  applyChannels([mesh],[mesh,child],{px:0,py:0,pz:0});close(worldPivotPosition(mesh),new THREE.Vector3());
  assert.deepEqual([channelValues(mesh).px,channelValues(mesh).py,channelValues(mesh).pz],[0,0,0]);
});

test('center pivot resets to actual geometry bounds without changing transforms or vertices', () => {
  const mesh=new THREE.Mesh(new THREE.BoxGeometry().translate(4,2,-1));mesh.position.set(-2,3,1);mesh.updateMatrix();
  const matrix=mesh.matrix.clone(), source=mesh.geometry.getAttribute('position').array.slice();
  setWorldPivot(mesh,new THREE.Vector3(9,8,7),new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),1));
  centerPivot(mesh);close(worldPivotPosition(mesh),new THREE.Vector3(2,5,0));
  assert(worldPivotQuaternion(mesh).angleTo(mesh.quaternion)<1e-7);assert(mesh.matrix.equals(matrix));
  assert.deepEqual(mesh.geometry.getAttribute('position').array,source);
});

test('pivot data is independent on copies and survives undo/redo', () => {
  const mesh=new THREE.Mesh(new THREE.BoxGeometry());
  const capture=()=>({pivot:structuredClone(mesh.userData.pivot??null)});
  const history=createHistory(capture,saved=>{if(saved.pivot)mesh.userData.pivot=structuredClone(saved.pivot);else delete mesh.userData.pivot;},JSON.stringify);
  history.begin();setWorldPivot(mesh,new THREE.Vector3(2,3,4),new THREE.Quaternion());history.commit();
  const copy=mesh.clone(false);copy.userData.pivot.position[0]=8;assert.equal(mesh.userData.pivot.position[0],2);
  history.undo();close(worldPivotPosition(mesh),new THREE.Vector3());history.redo();close(worldPivotPosition(mesh),new THREE.Vector3(2,3,4));
});

test('singular objects keep a finite pivot orientation and reject undefined inverse editing', () => {
  const mesh=new THREE.Mesh(new THREE.BoxGeometry());mesh.scale.set(0,1,1);
  assert(worldPivotQuaternion(mesh).toArray().every(Number.isFinite));
  assert.equal(setWorldPivot(mesh,new THREE.Vector3(1,2,3),new THREE.Quaternion()),false);
});
