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
const { faceInSight, skinFaceAt, lineNear, EDGE_NEAR, SKIN_NEAR } = await load('cage-pick');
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

// Seen failing on: the tiles that look away taken for those that look at the eye; an eye far off taken for one at that
// place, and one near by for a way; the first outline found and not the longest; the tiles' own way round trusted on a
// Cage turned inside out; tiles without a place counted.
test('what is in sight of a face is outlined on its own patch: all of its border where all of it looks at the eye, none where none does, and else the clay between, by an area taken another way', () => {
  const minus = (a, b) => a.map((x, k) => x - b[k]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const count = { whole: 0, none: 0, part: 0, two: 0 };
  // (And two whose every point has been pulled about, on which a face may show in two pieces.)
  const pulled = [3, 8].map(seed => ['curl', 'handle'].map(name => { const form = cageForm(name); let now = seed * 7919; return [`${name} pulled about, ${seed}`, { ...form, freeform: true, verts: form.verts.map(at => at.map(x => x + ((now = (now * 16807) % 2147483647) / 2147483647 - .5))) }]; })).flat();
  for (const [name, form, inside] of [...forms.flatMap(each => [[...each, false], [...each, true]]), ...pulled.map(each => [...each, false])]) {
    // (Turned inside out as a whole: drawn in the mirror.)
    const record = inside ? { ...form, freeform: true, verts: form.verts.map(([x, y, z]) => [-x, y, z]) } : form;
    const { skin, parts, bounds } = builder.build(record, 0), { side } = skin, faces = cageOuterFaces(record).length, long = Math.max(...[0, 1, 2].map(k => bounds[k + 3] - bounds[k])), middle = [0, 1, 2].map(k => (bounds[k] + bounds[k + 3]) / 2);
    const place = (f, slot) => { const at = 3 * skin.charts[side * side * f + slot]; return [...skin.at.subarray(at, at + 3)]; };
    for (let turn = 0; turn < 7; turn++) {
      const way = [Math.cos(turn * .9 + .2), .8 * Math.sin(turn * 1.7), Math.sin(turn * .9 + .2)], far = turn % 2 === 0;
      const eye = far ? [...way, 0] : [...middle.map((x, k) => x + 1.6 * long * way[k]), 1];
      for (let f = 0; f < faces; f++) {
        const out = [...parts.faceNormals.subarray(3 * f, 3 * f + 3)], found = faceInSight(skin, f, eye, out);
        // Each tile as its two triangles, facing the way the form does there: by the face's middle, whose normal is known.
        const tiles = Array.from({ length: (side - 1) ** 2 }, (_, i) => { const a = side * Math.floor(i / (side - 1)) + i % (side - 1); return [a, a + 1, a + side + 1, a + side].map(slot => place(f, slot)); });
        const area = ([a, b, c, d]) => cross(minus(c, a), minus(d, b)).map(x => x / 2), sign = Math.sign(dot(area(tiles[(side - 1) * ((side - 1) >> 1) + ((side - 1) >> 1)]), out));
        const share = tiles.map(tile => sign * dot(area(tile), far ? way : minus(eye.slice(0, 3), [0, 1, 2].map(k => tile.reduce((sum, at) => sum + at[k], 0) / 4)))), seen = share.filter(value => value > 0).length;
        if (!seen) { count.none++; assert.deepEqual(found, [], `${name}, face ${f}`); continue; }
        // A closed way round, each place a step of the patch from the one before.
        const slots = found.map(at => Array.from({ length: side * side }, (_, slot) => slot).filter(slot => minus(place(f, slot), at).every(x => x === 0)));
        assert.ok(found.length >= 4 && slots.every(list => list.length), `${name}, face ${f}: its own places`);
        assert.ok(slots.every((list, i) => list.some(slot => slots[(i + 1) % slots.length].some(next => [1, side].includes(Math.abs(next - slot))))), `${name}, face ${f}: step by step`);
        if (seen === tiles.length) { count.whole++; assert.equal(found.length, 4 * (side - 1), `${name}, face ${f}: its whole border`); continue; }
        if (!far) { count.part++; continue; }
        // From far off, the area drawn is that of the tiles in sight (where they lie in one piece; else the most of it).
        const drawn = sign * dot(found.reduce((sum, at, i) => sum.map((x, k) => x + cross(at, found[(i + 1) % found.length])[k] / 2), [0, 0, 0]), way), all = share.reduce((sum, value) => sum + Math.max(0, value), 0);
        const single = Math.abs(drawn - all) < 1e-4 * all; count[single ? 'part' : 'two']++;
        if (single) continue;
        // (In more than one piece: the one with the longest border, each piece's told by going over its tiles; two that meet
        // in a corner may be taken as one.)
        const left = new Set(share.flatMap((value, i) => value > 0 ? [i] : [])), wide = side - 1, over = i => [i % wide ? i - 1 : -1, i % wide < wide - 1 ? i + 1 : -1, i - wide, i + wide < wide * wide ? i + wide : -1], borders = [];
        for (const from of [...left]) if (left.delete(from)) {
          const piece = [from];
          for (const i of piece) for (const next of over(i)) if (left.delete(next)) piece.push(next);
          borders.push(piece.reduce((sum, i) => sum + over(i).filter(next => !(next >= 0 && share[next] > 0)).length, 0));
        }
        assert.ok(drawn < 1.0001 * all && found.length >= Math.max(...borders) - (borders.length > 1 ? 0 : 4 * wide) && found.length <= borders.reduce((sum, border) => sum + border, 0), `${name}, face ${f}: ${drawn} of ${all}, ${found.length} places of ${borders}`);
      }
    }
  }
  assert.ok(count.whole > 300 && count.none > 300 && count.part > 200 && count.two > 5, JSON.stringify(count));
  // A face with no patch, or no places, has none.
  const { skin, parts } = builder.build(cageForm('box'), 0), out = parts.faceNormals.subarray(0, 3), eye = [...out, 0];
  assert.equal(faceInSight(skin, 0, eye, out).length, 4 * (skin.side - 1));
  assert.deepEqual(faceInSight({ ...skin, corners: skin.corners.slice().fill(-1) }, 0, eye, out), []); assert.deepEqual(faceInSight({ ...skin, at: skin.at.slice().fill(NaN) }, 0, eye, out), []);
});
