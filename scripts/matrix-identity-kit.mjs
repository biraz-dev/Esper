// Forms and a fingerprint for Matrix's "same answer" test (matrix-identity.test.mjs): whole jobs, as the worker
// runs them, and one hash of everything a job answers but its timings. A change meant to make a check quicker or
// lighter is run against the hashes recorded before it.
import { createHash } from 'node:crypto';
import * as THREE from 'three';

const shape = (id, kind, matrix, operation = 'union', blend = 0) => ({ id, kind, matrix: matrix.toArray(),
  parameters: { blend, operation, ...(operation === 'subtract' ? { hardCut: true } : {}) } });
const ball = (radius = 20) => shape('a-ball', 'sdf-sphere', new THREE.Matrix4().makeScale(radius, radius, radius));
/** A blind hole in a ball of `radius`, along a direction: `across` wide, `deep` into the ball and as far out of it.
 * (The cylinder primitive runs along y: 2 tall, 2 across.) */
const hole = (id, direction, radius = 20, across = 8, deep = 15) => {
  const along = new THREE.Vector3(...direction).normalize();
  return shape(id, 'sdf-cylinder', new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), along))
    .multiply(new THREE.Matrix4().makeScale(across / 2, deep, across / 2)).setPosition(along.multiplyScalar(radius)), 'subtract');
};
/** A ball 40 mm across with two blind holes at right angles. */
export const twoHoles = () => [ball(), hole('b-hole-x', [1, 0, 0]), hole('c-hole-z', [0, 0, 1])];
/** A ball 60 mm across with nine blind holes, no two along one line: a piece for most of them, so many arrangements. */
export const manyHoles = () => [ball(30), ...[[1, 0, 0], [0, 0, 1], [0, 1, 0], [-1, .3, .2], [.2, -1, .3], [.3, .2, -1], [1, 1, 1], [-1, -1, .6], [-1, 1, -1]]
  .map((direction, n) => hole(`h-${n}`, direction, 30, 10, 12))];
/** The benchmark's bust (matrix-benchmark.mjs): blended primitives, about 200 mm tall. */
export const bust = () => [
  ['sphere', [0, 0, 150], [36, 40, 46], 6], ['sphere', [0, -36, 146], [7, 9, 13], 3], ['sphere', [0, -30, 112], [15, 11, 9], 4],
  ['sphere', [0, -27, 165], [28, 8, 7], 4], ['sphere', [-38, 0, 150], [5, 10, 13], 2], ['sphere', [38, 0, 150], [5, 10, 13], 2],
  ['cylinder', [0, 0, 98], [17, 17, 26], 6], ['sphere', [0, 0, 52], [68, 34, 38], 10],
].map(([kind, position, scale, blend], n) => shape(`bust-${String(n).padStart(3, '0')}`, `sdf-${kind}`,
  new THREE.Matrix4().compose(new THREE.Vector3(...position), new THREE.Quaternion(), new THREE.Vector3(...scale)), 'union', blend));

const ring = (z, r, n = 48) => Array.from({ length: n + 1 }, (_, k) => [r * Math.cos(2 * Math.PI * k / n), r * Math.sin(2 * Math.PI * k / n), z]).flat();
/** A parting, two pulls with the places they were set, paint for each and a seam round the foot: the paths the pins take. */
export const pins = () => ({ parting: [1, 0, 0], pieces: [{ direction: [0, 0, 1], anchor: [0, 0, 20] }, { direction: [0, -1, 0], anchor: [0, -20, 0] }],
  paint: [{ role: 2, radius: 3, points: [6, 0, 19, 8, 2, 18, 9, 4, 17.4] }, { role: 3, radius: 4, points: [0, -19.5, 4, 3, -19.5, 3] }],
  seams: [{ points: ring(-16, 12) }] });

const job = (objects, matrix) => ({ objects, settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export', matrix: { millimetre: 1, ...matrix } });
/** The jobs, by name. */
export const jobs = {
  'two holes, Normal': () => job(twoHoles(), { pass: 'fine' }),
  'two holes, Fine': () => job(twoHoles(), { pass: 'fine', detail: 'fine' }),
  'bust, Normal': () => job(bust(), { pass: 'fine' }),
  'bust, Fine': () => job(bust(), { pass: 'fine', detail: 'fine' }),
  'two holes with pins, Normal': () => job(twoHoles(), { pass: 'fine', pins: pins() }),
  'many holes, Normal': () => job(manyHoles(), { pass: 'fine' }),
  'many holes, Fine': () => job(manyHoles(), { pass: 'fine', detail: 'fine' }),
  'two holes, rough': () => job(twoHoles(), { pass: 'rough' }),
};

// What a job answers, in a set order (so a field added later, or made in another order, leaves the hash alone):
// all but how long it took and how many helpers shared it.
const OF_RESULT = ['pass', 'rough', 'byBudget', 'parted', 'fewest', 'origin', 'cell', 'dims', 'extent', 'seams', 'adrift', 'pulled', 'points', 'tolerance', 'spacing',
  'allowance', 'detail', 'triangles'];
const OF_ARRANGEMENT = ['pieces', 'pulls', 'centres', 'roles', 'counts', 'areas', 'shapes', 'removal'];
const told = (_, value) => typeof value === 'number' && !Number.isFinite(value) ? String(value) : value === undefined ? 'undefined' : value;
/** One hash of a job's whole answer: every number of it to the last bit, and every arrangement's labels and
 * border bytes whole (`whole` gives an arrangement's `grid` and `edge`: its own, unless told how to make them). */
export function answerHash(result, whole = arrangement => arrangement) {
  const hash = createHash('sha256');
  hash.update(JSON.stringify(OF_RESULT.map(key => result[key]), told));
  for (const arrangement of result.arrangements) {
    const { grid, edge } = whole(arrangement);
    hash.update(JSON.stringify(OF_ARRANGEMENT.map(key => arrangement[key]), told));
    hash.update(grid); hash.update(edge);
  }
  return hash.digest('hex');
}
