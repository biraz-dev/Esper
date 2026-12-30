import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hand } from './cage-hand.mjs';
import { load } from './load-typescript.mjs';

// What a click on a Cage's clay is on (src/cage-pick.ts): the face whose patch of the skin is nearest, and the edge
// whose line on the screen is within reach. On forms the engine itself makes; each check says how much it judged.
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build'), { cageOuterFaces } = await load('cage-parts'), { CAGE_FORMS, cageForm } = await load('cage-forms');
const { skinFaceAt, lineNear, EDGE_NEAR, SKIN_NEAR } = await load('cage-pick');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** A place on a face's patch, `u` and `v` of the way across it (0 to 1), between the skin's own places. */
function onPatch({ side, at, charts }, f, u, v) {
  const x = Math.min(side - 1.001, u * (side - 1)), y = Math.min(side - 1.001, v * (side - 1)), i = Math.floor(x), j = Math.floor(y), s = x - i, t = y - j;
  const place = (a, b) => at.subarray(3 * charts[side * (side * f + b) + a], 3 * charts[side * (side * f + b) + a] + 3);
  return [0, 1, 2].map(axis => (1 - t) * ((1 - s) * place(i, j)[axis] + s * place(i + 1, j)[axis]) + t * ((1 - s) * place(i, j + 1)[axis] + s * place(i + 1, j + 1)[axis]));
}
const forms = [...CAGE_FORMS.map(form => [form.name, cageForm(form.name)]), ['a hand', hand(3).record]];

test('clay clicked anywhere on a face is that face\'s, up to its sides, on it or a little off it', () => {
  let judged = 0;
  for (const [name, record] of forms) {
    const { skin } = builder.build(record, 0), faces = cageOuterFaces(record);
    for (let f = 0; f < faces.length; f++) for (const u of [.01, .3, .5, .7, .99]) for (const v of [.01, .5, .99]) {
      const at = onPatch(skin, f, u, v);
      assert.equal(skinFaceAt(skin, at), f, `${name}, face ${f} at ${u}, ${v}`); judged++;
    }
  }
  assert.ok(judged > 1000, `${judged} places`);
});

test('every place of the form as it is made is the clay of the face with the nearest place of the skin, measured another way; far from the skin there is none', () => {
  let judged = 0, off = 0;
  for (const [name, record] of forms) {
    const built = builder.build(record, 0), { skin, triangles } = built, faces = cageOuterFaces(record).length, n = 24;
    const places = Array.from({ length: faces }, (_, f) => Array.from({ length: (n + 1) ** 2 }, (_, i) => onPatch(skin, f, i % (n + 1) / n, Math.floor(i / (n + 1)) / n)));
    const step = 9 * Math.ceil(triangles.length / 9 / 150);
    for (let i = 0; i < triangles.length; i += step) {
      const at = [0, 1, 2].map(axis => (triangles[i + axis] + triangles[i + 3 + axis] + triangles[i + 6 + axis]) / 3), ways = places.map(list => Math.min(...list.map(place => far(place, at))));
      const nearest = Math.min(...ways), found = skinFaceAt(skin, at);
      assert.ok(found >= 0, `${name}: clay with no face`);
      // (The nearest of the places laid out, 625 a patch, may lie half a step farther than the patch itself.)
      const patch = places[found]; assert.ok(ways[found] <= nearest + .75 * Math.max(far(patch[0], patch[1]), far(patch[312], patch[313]), far(patch[312], patch[337])) + 1e-6, `${name}: face ${found} is ${ways[found]} mm off, another ${nearest}`);
      judged++; if (nearest > 1) off++;
    }
    const [x0, y0, z0, x1, y1, z1] = built.bounds, long = Math.max(x1 - x0, y1 - y0, z1 - z0);
    assert.equal(skinFaceAt(skin, [x1 + 1.5 * SKIN_NEAR * long, y0, z0]), -1, name);
  }
  assert.ok(judged > 600, `${judged} places, ${off} of them more than 1 mm off the skin`);
});

test('a face with no patch, or places the skin lacks, is never the one', () => {
  const record = cageForm('box'), { skin } = builder.build(record, 0), middle = onPatch(skin, 2, .5, .5), without = { ...skin, corners: skin.corners.slice(), at: skin.at.slice() };
  assert.equal(skinFaceAt(skin, middle), 2);
  without.corners.fill(-1, 8, 12); assert.notEqual(skinFaceAt(without, middle), 2);
  // (Its places not known: the triangles about the click tell nothing, and the nearest that do are its own still.)
  const chart = skin.side * skin.side * 2 + (skin.side * skin.side >> 1), gone = { ...skin, at: skin.at.slice() }; gone.at.fill(NaN, 3 * skin.charts[chart], 3 * skin.charts[chart] + 3);
  assert.equal(skinFaceAt(gone, middle), 2);
  assert.equal(skinFaceAt({ ...skin, at: skin.at.slice().fill(NaN) }, middle), -1);
});

test('an edge is picked by a click beside its line, the nearest of them, no farther off than the lab has it', () => {
  const lines = [[[0, 0], [100, 0]], null, [[0, 20], null, [50, 20], [100, 20]], [[200, 200]]];
  assert.equal(EDGE_NEAR, 11);
  assert.deepEqual([[50, 4], [70, 13], [50, 10.5], [-8, 0], [-12, 0], [25, 28], [75, 30.5], [200, 200]].map(([x, y]) => lineNear(lines, x, y)), [0, 2, 2, 0, -1, -1, 2, -1]);
});
