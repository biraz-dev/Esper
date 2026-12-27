import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { load } from './load-typescript.mjs';

// A Cage's outer edges and faces, numbered for the page and the cage helper alike (src/cage-parts.ts; stage 2 of
// docs/cage-in-esper.md). Held against the lab's own count (cage/cage.js topology), on Esper's starting forms and the
// lab's example files.
// Seen failing on a list that counts a face two cells share, on edges written higher point first, on a face's edges
// given out of order, and on a point's weight taken from the last of its parts instead of the most.

const { cageOuterEdges, cageOuterFaces, cageFaceEdges, cagePartCount, cagePartPoints, cagePartsPoints, cagePartKey, CAGE_PARTS } = await load('cage-parts');
const { CAGE_FORMS, cageForm } = await load('cage-forms');
const { cageLab } = await import('../src/generated/cage-scripts.js');
const lab = cageLab();
const examples = new URL('../cage/examples/', import.meta.url);
const models = [...CAGE_FORMS.map(form => [form.name, cageForm(form.name)]),
  ...readdirSync(examples).filter(name => name.endsWith('.esper')).map(name => [name, JSON.parse(readFileSync(new URL(name, examples), 'utf8')).model])];

test('a cage\'s outer edges and faces are the lab\'s, each once: no face two cells share, and no edge of such a face alone', () => {
  assert.ok(models.length >= 6, `${models.length} cages`);
  let shared = 0;
  for (const [name, model] of models) {
    const top = lab.Cage.topology(model), edges = cageOuterEdges(model), faces = cageOuterFaces(model);
    const keys = list => list.map(ids => cagePartKey(ids)).sort();
    assert.deepEqual(keys(faces), keys(top.surface.map(face => face.ids)), `${name}: faces`);
    assert.deepEqual(keys(edges), [...new Set(top.surface.flatMap(face => face.ids.map((a, i) => cagePartKey([a, face.ids[(i + 1) % 4]]))))].sort(), `${name}: edges`);
    assert.equal(new Set(keys(edges)).size, edges.length, `${name}: an edge twice`);
    assert.ok(edges.every(([a, b]) => a < b), `${name}: lower point first`);
    shared += 6 * model.cells.length - faces.length;
    assert.deepEqual([cagePartCount(model, 'point'), cagePartCount(model, 'edge'), cagePartCount(model, 'face')], [model.verts.length, edges.length, faces.length]);
    // Around each face: its four edges in order, each from one corner to the next, and which way it runs.
    cageFaceEdges(model).forEach((sides, f) => {
      assert.equal(sides.length, 4);
      sides.forEach(({ edge, back }, i) => {
        const a = faces[f][i], b = faces[f][(i + 1) % 4];
        assert.deepEqual(back ? [...edges[edge]].reverse() : edges[edge], [a, b], `${name}: face ${f}, side ${i}`);
      });
    });
  }
  assert.ok(shared > 0, 'a cage of several cells among them');
});

test('an edge moves its two points, a face its four; parts chosen together move each point once, by the most any of them weighs', () => {
  const box = cageForm('box'), edges = cageOuterEdges(box), faces = cageOuterFaces(box);
  assert.deepEqual([edges.length, faces.length, CAGE_PARTS.join(' ')], [12, 6, 'point edge face']);
  assert.deepEqual(cagePartPoints(box, 'point', 5), [5]);
  assert.deepEqual(cagePartPoints(box, 'edge', 3), edges[3]);
  assert.deepEqual(cagePartPoints(box, 'face', 2), faces[2]);
  for (const part of CAGE_PARTS) for (const item of [-1, 1.5, NaN, cagePartCount(box, part)]) assert.deepEqual(cagePartPoints(box, part, item), [], `${part} ${item}`);
  // Two edges that share a point.
  const first = 0, second = edges.findIndex((edge, e) => e !== first && edge.some(id => edges[first].includes(id)));
  const both = cagePartsPoints(box, 'edge', [first, second], [.25, 1]), common = edges[first].find(id => edges[second].includes(id));
  assert.equal(both.ids.length, 3);
  assert.deepEqual(both.ids.map((id, i) => [id, both.weights[i]]).sort(([a], [b]) => a - b),
    [...new Set([...edges[first], ...edges[second]])].sort((a, b) => a - b).map(id => [id, edges[second].includes(id) ? 1 : .25]));
  assert.equal(both.weights[both.ids.indexOf(common)], 1);
  // The other way round, the same: the most, not the last.
  const turned = cagePartsPoints(box, 'edge', [second, first], [1, .25]);
  assert.equal(turned.weights[turned.ids.indexOf(common)], 1);
  assert.deepEqual(cagePartsPoints(box, 'face', [0]), { ids: faces[0], weights: [1, 1, 1, 1] });
  assert.deepEqual(cagePartsPoints(box, 'face', []), { ids: [], weights: [] });
});
