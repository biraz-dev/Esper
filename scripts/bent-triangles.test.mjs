import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import './slice-kit.mjs';

// A bent surface parted where it leaves its triangles (src/bent-triangles.ts). Only the corners of a mesh are bent, so what a
// small pull draws out between them was cut off: a horn 10 mm wide and 25 mm long left the file up to 9 mm shorter than it
// stood on the screen (31 December).
//
// (Wrong versions seen to fail here, 22 of them, one at a time: nothing parted; a side judged by its whole triangle and not by
// its two ends; one round alone; as many triangles as it takes; what stays not counted against the most allowed; with two sides
// parted, the triangle turned by the first of them; the four-sided rest always parted one way, or by its longer diagonal; what
// is parted kept as well; a surface that needs nothing handed back as a copy; a triangle whose corners stay not asked; the last
// round left out; a side measured to its other corner; the middle of a side bent twice; the middles of the bent sides taken for
// the bent middles; one side parted, its halves the wrong way round; the widened limit forgotten by the next round; the next
// round's lists, or what is kept, a triangle short; three sides parted, the middle triangle left out; a side's middle taken from
// its bent ends; a corner of the next round taken at rest from where it was bent to.)

const { bentTriangles } = await load('bent-triangles');
const { fieldGeometry } = await load('field');

const rowed = seed => { let state = seed * 7919 + 13; return () => (state = state * 48271 % 2147483647) / 2147483647; };
const rest = made => Float32Array.from((made.index ? made.toNonIndexed() : made).getAttribute('position').array);
/** What a pull of a ball `radius` wide about `at` makes of any places, a soft one's way. */
const pulled = (at, move, radius) => {
  const frame = new THREE.Matrix4().makeTranslation(-at[0], -at[1], -at[2]), data = { radius, strength: 1, translation: move, rotation: [0, 0, 0], scale: [1, 1, 1], flow: true };
  return places => {
    const given = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(places, 3)).setAttribute('normal', new THREE.BufferAttribute(new Float32Array(places.length), 3));
    return fieldGeometry(given, frame, data).getAttribute('position').array;
  };
};
/** How many sides of a surface's triangles are not run as often one way as the other. */
function open(triangles) {
  const runs = new Map(), place = at => `${triangles[at] + 0} ${triangles[at + 1] + 0} ${triangles[at + 2] + 0}`;
  for (let at = 0; at < triangles.length; at += 9) for (let side = 0; side < 3; side++) { const [a, b] = [place(at + side * 3), place(at + (side + 1) % 3 * 3)]; if (a !== b) { runs.set(`${a} ${b}`, (runs.get(`${a} ${b}`) ?? 0) + 1); runs.set(`${b} ${a}`, (runs.get(`${b} ${a}`) ?? 0) - 1); } }
  return [...runs.values()].filter(count => count > 0).length;
}

test('a closed surface stays closed, however small the pull', () => {
  let parted = 0, small = 0;
  for (let scene = 1; scene <= 240; scene++) {
    const random = rowed(scene), among = (a, b) => a + (b - a) * random();
    const given = rest([new THREE.BoxGeometry(2, 2, 2, 3, 3, 3), new THREE.IcosahedronGeometry(1, 3), new THREE.BoxGeometry(2, .3, 2)][scene % 3]), radius = among(.05, .9);
    const bend = pulled([among(-1, 1), among(-1, 1), among(-1, 1)], [among(-1, 1), among(-1, 1), among(-1, 1)], radius), bent = bend(given), had = open(bent);
    // (One in four is held to twice what it was given. The others may have far more than they need, which is 9,230 at most.)
    const allowed = scene % 4 ? 200000 : given.length / 9 * 2, enough = Math.min(allowed, 20000), made = bentTriangles(given, bent, bend, among(.002, .02), allowed);
    // (The count first: a wrong version that makes too many must not be measured, which takes its time.)
    assert(made.length / 9 <= enough, `scene ${scene}: ${made.length / 9} triangles where ${enough} are ${enough < 20000 ? 'allowed' : 'more than enough'}`); assert.equal(open(made), had, `scene ${scene}: sides left open`);
    if (made.length > given.length) { parted++; if (radius < .25) small++; }
  }
  assert(parted > 100 && small > 10, `${parted} surfaces parted, ${small} of them by a pull smaller than a triangle`);
});

test('a horn stands as high as it was pulled, in no more triangles than it needs', () => {
  // (Its tip in the middle of a triangle, as a hand's press puts it there as well as on a corner.)
  const given = rest(new THREE.IcosahedronGeometry(1, 24)), high = triangles => { let most = -Infinity; for (let i = 1; i < triangles.length; i += 3) most = Math.max(most, triangles[i]); return most; };
  for (const radius of [.1, .2]) {
    const middles = Array.from({ length: given.length / 9 }, (_, i) => [0, 1, 2].map(axis => (given[i * 9 + axis] + given[i * 9 + 3 + axis] + given[i * 9 + 6 + axis]) / 3)), at = middles.reduce((top, one) => one[1] > top[1] ? one : top);
    const bend = pulled(at, [0, 1, 0], radius), bent = bend(given), tip = bend(Float32Array.from(at))[1], made = bentTriangles(given, bent, bend, .002, 100000);
    assert(tip - high(bent) > .01, `its corners alone miss by ${tip - high(bent)}`); assert(Math.abs(tip - high(made)) < .002, `short by ${tip - high(made)}`);
    assert(made.length > given.length && made.length < given.length * 1.5, `${made.length / 9} triangles from ${given.length / 9}`);
  }
});

test('what lies as its triangles do is handed back as it is, and more than are allowed are not made', () => {
  const given = rest(new THREE.IcosahedronGeometry(1, 12)), moved = places => places.map(value => value + .5), away = pulled([0, 5, 0], [0, 1, 0], .5);
  for (const bend of [moved, away]) { const bent = bend(given); assert.ok(bentTriangles(given, bent, bend, .001, 1e6) === bent, 'handed back as it is'); }
  // (Asked for fewer than there are: as it was. Nothing at all: nothing.)
  const bend = pulled([0, 1, 0], [0, 1, 0], .4), bent = bend(given); assert.equal(bentTriangles(given, bent, bend, .001, 10).length, bent.length); assert.equal(bentTriangles(new Float32Array(), new Float32Array(), bend, .001, 10).length, 0);
});

test('a triangle with two sides parted has its four-sided rest parted by the shorter diagonal', () => {
  // (By the longer one, or always the same way, more of what is made comes out as slivers, which a pull can press flat, and more
  // triangles are made in all: 45,337 slivers among 244,694 and 31,487 among 218,390 in these 80 scenes, where it is 17,323 among 191,930.)
  /** How many triangles are lower over their longest side than a hundredth of it. */
  const slivers = list => {
    let count = 0;
    for (let t = 0; t < list.length; t += 9) {
      const side = c => Math.hypot(list[t + c] - list[t + (c + 3) % 9], list[t + c + 1] - list[t + (c + 3) % 9 + 1], list[t + c + 2] - list[t + (c + 3) % 9 + 2]);
      const u = [0, 1, 2].map(axis => list[t + 3 + axis] - list[t + axis]), v = [0, 1, 2].map(axis => list[t + 6 + axis] - list[t + axis]);
      const twice = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]), longest = Math.max(side(0), side(3), side(6));
      if (twice < longest * longest * .01) count++;
    }
    return count;
  };
  let thin = 0, all = 0;
  for (let scene = 1; scene <= 80; scene++) {
    const random = rowed(scene + 500), among = (a, b) => a + (b - a) * random();
    const given = rest([new THREE.BoxGeometry(2, 2, 2, 6, 6, 6), new THREE.IcosahedronGeometry(1, 6)][scene % 2]);
    const bend = pulled([among(-1, 1), among(-1, 1), among(-1, 1)], [among(-2, 2), among(-2, 2), among(-2, 2)], among(.05, .9)), made = bentTriangles(given, bend(given), bend, among(.002, .02), 200000);
    thin += slivers(made); all += made.length / 9;
  }
  assert(thin < 22000 && all < 205000, `${thin} slivers among ${all} triangles`);
});
