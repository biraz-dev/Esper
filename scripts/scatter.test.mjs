import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { normalizeScatter, scatterPlacements, pieceExtent, DEFAULT_SCATTER } = await load('scatter');
// A 10 × 10 floor in XZ, facing up.
const floor = new THREE.PlaneGeometry(10, 10, 40, 40).rotateX(-Math.PI / 2);
const identity = new THREE.Matrix4();
const layout = (patch, extents = [.25]) => scatterPlacements(normalizeScatter({ ...DEFAULT_SCATTER, ...patch }), floor, identity, identity, extents);
const position = placement => new THREE.Vector3().setFromMatrixPosition(placement.matrix);

test('parameters are clamped and defaults fill gaps', () => {
  const data = normalizeScatter({ count: 1e9, seed: -4, scaleMin: 2, scaleMax: 1, overlap: 7, targetId: 42 });
  assert.equal(data.count, 5000); assert.equal(data.seed, 0); assert.equal(data.scaleMax, 2); assert.equal(data.overlap, 1);
  assert.equal(data.targetId, null);
  assert.deepEqual(normalizeScatter({}), { ...DEFAULT_SCATTER });
});

test('copies land on the surface, standing on its normal, and the same seed gives the same layout', () => {
  const a = layout({ count: 30 }), b = layout({ count: 30 }), c = layout({ count: 30, seed: 2 });
  assert.equal(a.length, 30);
  for (const placement of a) {
    const p = position(placement);
    assert.ok(Math.abs(p.y) < 1e-9 && Math.abs(p.x) <= 5 + 1e-9 && Math.abs(p.z) <= 5 + 1e-9);
    const up = new THREE.Vector3(0, 1, 0).transformDirection(placement.matrix);
    assert.ok(up.y > .999, 'aligned to the floor normal');
  }
  assert.deepEqual(a.map(p => p.matrix.elements), b.map(p => p.matrix.elements));
  assert.notDeepEqual(a.map(p => p.matrix.elements), c.map(p => p.matrix.elements));
});

test('overlap 0 keeps copies apart by their reach; 1 lets them crowd', () => {
  const apart = layout({ count: 400, overlap: 0, scaleMin: 1, scaleMax: 1 }, [.5]);
  for (let i = 0; i < apart.length; i++) for (let j = i + 1; j < apart.length; j++) {
    assert.ok(position(apart[i]).distanceTo(position(apart[j])) >= 1 - 1e-9, 'two reaches of 0.5 apart');
  }
  assert.ok(apart.length < 400, 'a 10 × 10 floor holds fewer than 400 copies of reach 0.5');
  const crowded = layout({ count: 400, overlap: 1, scaleMin: 1, scaleMax: 1 }, [.5]);
  assert.equal(crowded.length, 400);
  const half = layout({ count: 400, overlap: .5, scaleMin: 1, scaleMax: 1 }, [.5]);
  assert.ok(half.length > apart.length && half.length <= 400);
});

test('an area radius limits copies to the surface around the Scatter object', () => {
  const near = layout({ count: 50, radius: 2, overlap: 1 });
  for (const placement of near) assert.ok(position(placement).length() <= 2 + .6, 'within the radius (plus a triangle)');
});

test('lift, spin, tilt, scale and stretch shape each copy', () => {
  const lifted = layout({ count: 10, lift: .5, overlap: 1 });
  for (const placement of lifted) assert.ok(Math.abs(position(placement).y - .5) < 1e-9);
  const flat = layout({ count: 20, spin: 0, tilt: 0, overlap: 1 });
  for (const placement of flat) {
    const x = new THREE.Vector3(1, 0, 0).transformDirection(placement.matrix);
    assert.ok(x.x > .999, 'no spin keeps the Scatter object\'s X');
  }
  const tilted = layout({ count: 40, tilt: 60, overlap: 1 });
  const leans = tilted.map(p => new THREE.Vector3(0, 1, 0).transformDirection(p.matrix).y);
  assert.ok(Math.min(...leans) < .9 && Math.min(...leans) >= Math.cos(Math.PI / 3) - 1e-9);
  const sized = layout({ count: 40, scaleMin: .5, scaleMax: 2, stretch: .5, overlap: 1 });
  for (const placement of sized) {
    const scale = new THREE.Vector3().setFromMatrixScale(placement.matrix);
    for (const axis of ['x', 'y', 'z']) assert.ok(scale[axis] >= .25 - 1e-9 && scale[axis] <= 3 + 1e-9);
  }
});

test('a piece reaches as far as its bounding sphere from the Scatter origin', () => {
  const box = new THREE.BoxGeometry(1, 1, 1);
  const piece = new THREE.Matrix4().makeTranslation(0, 2, 0), scatter = identity;
  const reach = pieceExtent(box, piece, scatter);
  assert.ok(Math.abs(reach - (2 + Math.sqrt(3) / 2)) < 1e-9);
});
