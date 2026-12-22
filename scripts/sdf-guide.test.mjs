import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { setupSDFGuide, updateSDFGuide, colorSDFGuide, disposeSDFGuide } = await load('sdf-guide');
const { sdfSeed } = await load('sdf');
test('a buried additive SDF keeps a pickable frame and releases it when its surface reappears', () => {
  const mesh = new THREE.Mesh(sdfSeed()); mesh.userData = { kind: 'sdf-cube', sdf: { blend: .25, operation: 'union' } };
  const ordinaryRaycast = mesh.raycast;
  setupSDFGuide(mesh, { clientHeight: 600 });
  assert.equal(mesh.children.length, 1); assert.notEqual(mesh.raycast, ordinaryRaycast);
  colorSDFGuide(mesh, true, true);
  assert.equal(mesh.children[0].material.opacity, .9);
  const camera = new THREE.PerspectiveCamera(50, 1, .1, 100); camera.position.z = 5; camera.updateMatrixWorld();
  const ray = new THREE.Raycaster(); const point = new THREE.Vector3(1 / Math.sqrt(3), 0, 1 / Math.sqrt(3)).project(camera);
  ray.setFromCamera(new THREE.Vector2(point.x, point.y), camera);
  mesh.updateMatrixWorld(); assert(ray.intersectObject(mesh, false).length > 0, 'operand frame is pickable through the existing surface raycast');
  const source = mesh.geometry; mesh.geometry = new THREE.BoxGeometry(); updateSDFGuide(mesh);
  assert.equal(mesh.children.length, 0); assert.equal(mesh.raycast, ordinaryRaycast);
  mesh.userData.sdf.operation = 'subtract'; updateSDFGuide(mesh); assert.equal(mesh.children.length, 1);
  disposeSDFGuide(mesh); assert.equal(mesh.children.length, 0); assert.equal(mesh.raycast, ordinaryRaycast);
  source.dispose(); mesh.geometry.dispose(); mesh.material.dispose();
});

// A Cage whose form has not come (its code or its grid still coming, or the cage helper in trouble) has an empty frame,
// with no lines at all: a click in the view meets it as the page picks (its frame's lines), and must pick nothing of it.
// Seen failing before the change: "Cannot read properties of undefined (reading 'count')" for every click in the view
// while such a Cage was on show, said as "Something went wrong" in the footer, and the click did nothing, a click on the
// Ball beside it neither (the final review of 22 December, finding walk 0; on the page with Stats open or meshes drawn,
// where the Cage keeps its frame). And on a wrong cure: a Cage's frame left out of picking altogether (the Ball is
// picked, but a Cage whose form has come is not: the second half). (An empty frame given an empty list of lines, the
// other way of the same cure, passes.)
test('a Cage with no form yet has an empty frame: a click in the view picks nothing of it, with no error, and the Ball beside it is picked', async () => {
  const { newCageMesh } = await load('cage-record');
  const { cageForm } = await load('cage-forms');
  const { setCageGridMaker, clearCageGrids, cageShown } = await load('cage-volumes');
  clearCageGrids(); setCageGridMaker(undefined);
  const material = new THREE.MeshBasicMaterial();
  const cage = newCageMesh(cageForm('box'), material, 'white');
  const ball = new THREE.Mesh(sdfSeed(), material); ball.userData = { kind: 'sdf-sphere', sdf: { blend: 0, operation: 'union', radius: 1 } };
  ball.position.x = 3;
  const canvas = { clientHeight: 600 };
  setupSDFGuide(cage, canvas); setupSDFGuide(ball, canvas);
  cage.updateMatrixWorld(); ball.updateMatrixWorld();
  assert.equal(cageShown(cage), undefined, 'the Cage has no form');
  const camera = new THREE.PerspectiveCamera(50, 1, .1, 100); camera.position.z = 10; camera.updateMatrixWorld();
  const click = (x, y) => { const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2(x, y), camera); return ray.intersectObjects([cage, ball], false).map(hit => hit.object === ball ? 'Ball' : 'Cage'); };
  // On empty space, on the Cage's middle, and on the Ball's frame (the sphere's ring in the view's plane, its right edge).
  const edge = new THREE.Vector3(4, 0, 0).project(camera);
  assert.deepEqual([click(-.8, .8), click(0, 0), [...new Set(click(edge.x, edge.y))]], [[], [], ['Ball']]);
  // Its form come, the Cage's frame is picked as any shape's is.
  setCageGridMaker({ build: () => ({ grid: new Uint8Array(64), triangles: new Float32Array(9), points: new Float32Array(0), normals: new Float32Array(0),
    voxel: 1, band: 13, bounds: [-1, -1, -1, 1, 1, 1] }) });
  cageShown(cage); await new Promise(resolve => setTimeout(resolve, 0));
  updateSDFGuide(cage);
  const corner = new THREE.Vector3(1, 1, 1).project(camera);
  assert.ok(click(corner.x, corner.y).includes('Cage'), 'the Cage\'s frame, once its form has come');
  setCageGridMaker(undefined); clearCageGrids();
  disposeSDFGuide(cage); disposeSDFGuide(ball);
});
