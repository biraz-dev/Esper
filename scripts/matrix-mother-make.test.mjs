import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Matrix's mother mould, step 5 (docs/matrix-mother.md): the halves kept. On the worker (src/matrix-mother-make.ts):
// each section of each half a solid of its own, from the halves' own triangles, put to Mesh Master's print check and
// cleaned only where it needs it. On the page (src/matrix-kept.ts): named, in the same group as the pieces, at the
// mould's size, standing closed round the pieces' backs, said in the line, kept by the project file. Through the
// worker's job, with Make blocks: scripts/matrix-make.test.mjs; the press on the page: scripts/matrix-preview.test.mjs.
const { motherSolids, weldCorners, MOTHER_CLEAN_DEGREES } = await load('matrix-mother-make');
const { motherMould, motherPoseFit, MOTHER_NOT } = await load('matrix-mother');
const { backFrame } = await load('matrix-backs');
const { findSeams, seamSurface } = await load('matrix-seams');
const { keptSet, keptSaid, addKept, addKeptWhenFree, mouldScale, sectionName } = await load('matrix-kept');
const { printCheck } = await load('print-check');
const { encodeProject, decodeProject } = await load('project');
const { createHistory } = await load('history');

const WALL = 25, S = Math.SQRT1_2;
/** A ball of `radius` (a Fibonacci spiral, normals outward) in three pieces, as in matrix-mother.test.mjs. */
function ball({ radius = 30, count = 9000 } = {}) {
  const out = [], piece = [], spacing = radius * Math.sqrt(4 * Math.PI / count);
  for (let i = 0; i < count; i++) {
    const z = 1 - 2 * (i + .5) / count, r = Math.sqrt(1 - z * z), a = i * Math.PI * (3 - Math.sqrt(5)), x = r * Math.cos(a), y = r * Math.sin(a);
    out.push(x * radius, y * radius, z * radius, x, y, z); piece.push(z >= 0 ? 0 : x >= 0 ? 1 : 2);
  }
  return { points: Float32Array.from(out), piece: Uint8Array.from(piece), spacing };
}
const PULLS = [0, 0, 1, S, 0, -S, -S, 0, -S];
const frameOf = surface => backFrame({ points: surface.points, piece: surface.piece, pieces: 3, pulls: PULLS, seams: findSeams(seamSurface(surface.points, surface.spacing), surface.piece, PULLS, WALL), wall: WALL, spacing: surface.spacing, unit: 1 });
/** A ball 60 mm across (each half one section) and one 200 mm across (each half in two sections, the printer's bed
 * being 300 × 300: matrix-mother.test.mjs), each with its mother mould and the halves kept. */
const forms = await Promise.all([30, 100].map(async radius => {
  const mother = await motherMould(await frameOf(ball({ radius, count: radius > 50 ? 20000 : 9000 })), { colours: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] });
  const started = performance.now(), kept = await motherSolids(mother), ms = performance.now() - started;
  console.log(`ball ${radius * 2} mm: kept in ${Math.round(ms)} ms (${JSON.stringify(Object.fromEntries(Object.entries(kept.timings).map(([k, v]) => [k, Math.round(v)])))}); ${kept.sections.map(s => `${sectionName(s)} ${s.triangles} triangles${s.cleaned ? ' cleaned' : ''}`).join(', ')}`);
  return { radius, mother, kept };
}));

/** Each section's own triangles in its half, in turn. */
const rawOf = (half, k) => { let at = 0; for (let n = 0; n < k; n++) at += half.print.sections[n].triangles; return half.positions.slice(at * 9, (at + half.print.sections[k].triangles) * 9); };
/** A closed mesh's signed volume (indexed). */
const volumeOf = (positions, index) => {
  let volume = 0;
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map(k => index[t + k] * 3);
    volume += (positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1]) - positions[a + 1] * (positions[b] * positions[c + 2] - positions[b + 2] * positions[c])
      + positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c])) / 6;
  }
  return volume;
};

test('each section of each half kept as a solid of its own, passing Mesh Master\'s print check (watertight, manifold, no self-intersections, no slivers); the halves\' own triangles kept exactly where they pass', () => {
  for (const { radius, mother, kept } of forms) {
    assert.equal(kept.unit, 1); assert.equal(kept.lift, mother.lift); assert.equal(kept.doubt, false); assert.equal(kept.scale, 1);
    const wanted = mother.halves.flatMap((half, n) => half.print.sections.map((_, k) => [n, k, half.print.sections.length]));
    assert.deepEqual(kept.sections.map(s => [s.half, s.section, s.sections]), wanted, `ball ${radius * 2}: the sections in order, the upper half's first`);
    if (radius > 50) assert.ok(kept.sections.every(s => s.sections === 2), 'the large ball\'s halves are in two sections each');
    for (const s of kept.sections) {
      const half = mother.halves[s.half], part = half.print.sections[s.section], raw = rawOf(half, s.section), check = printCheck(s.positions, s.index, 1);
      assert.equal(s.failed, '');
      assert.equal(s.passes, true, `${sectionName(s)}: ${JSON.stringify(s.problems)}`);
      assert.equal(check.passes, true); assert.equal(check.shells, 1); assert.ok(check.volume > 0);
      assert.ok(Math.abs(s.volume - check.volume) < 1e-6 * check.volume);
      assert.deepEqual(Array.from(s.turns), Array.from(part.turns)); assert.equal(s.tall, part.tall);
      const before = printCheck(raw, null, 1);
      if (before.passes) {
        // Passing as they are, the half's own triangles exactly: the same corners, welded.
        assert.equal(s.cleaned, false); assert.equal(s.triangles, part.triangles);
        const welded = weldCorners(raw);
        assert.deepEqual(Array.from(s.positions), Array.from(welded.positions)); assert.deepEqual(Array.from(s.index), Array.from(welded.index));
      } else {
        // Failing only on slivers, cleaned to 2 degrees: a few triangles changed, the volume within 0.5%.
        assert.deepEqual(Object.keys(before.counts).filter(kind => before.counts[kind]), ['sliver']);
        assert.equal(s.cleaned, true); assert.ok(check.minAngle >= 1, `${check.minAngle}`);
        assert.ok(Math.abs(s.triangles - part.triangles) <= 20, `${s.triangles} against ${part.triangles}`);
        assert.ok(Math.abs(s.volume / before.volume - 1) < .005, `${s.volume} against ${before.volume}`);
      }
    }
  }
  assert.equal(MOTHER_CLEAN_DEGREES, 2);
  // (The large ball's plan leaves slivers in at least one section: the cleaning is tried on a real one.)
  assert.ok(forms[1].kept.sections.some(s => s.cleaned), 'no section of the large ball needed cleaning');
});

test('none where there is no mother mould, and why; the weld takes 0 and −0 as one corner', async () => {
  assert.deepEqual(await motherSolids(undefined), { none: 'it was not worked out' });
  assert.deepEqual(await motherSolids({ made: false, why: MOTHER_NOT.two }), { none: 'two pieces have none (their blocks clamp on their own)' });
  assert.deepEqual(await motherSolids({ made: false, why: MOTHER_NOT.backs }), { none: 'there are no backs for it' });
  const welded = weldCorners(Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, -0, 0, -0, 0, 1, 0, 0, 0, 1));
  assert.deepEqual(Array.from(welded.index), [0, 1, 2, 0, 2, 3]); assert.equal(welded.positions.length, 12);
});

/** A made answer of pieces with backs and their mother mould, as the worker sends it: a box a piece, beside the halves. */
const box = (x, size = 10) => { const g = new THREE.BoxGeometry(size, size, size).translate(x, 0, 0); return { positions: Float32Array.from(g.getAttribute('position').array), index: Uint32Array.from(g.index.array) }; };
const madeWith = (kept, more = {}) => ({ kind: 'backs', step: 1, detail: 'normal', timings: {},
  solids: [0, 1, 2].map(piece => ({ piece, ...box(piece * 12 - 12), meshed: 12, triangles: 12, passes: true, problems: {}, volume: 1000, why: 0, parted: 0, failed: '' })),
  mother: structuredClone(kept), ...more });

test('on the page: each section named in the same group as the pieces ("Mother upper 1 of 2"), at the mould\'s size, the set scaled and placed as one so the halves stand closed round the pieces as on screen', () => {
  const { kept } = forms[1], formBounds = new THREE.Box3(new THREE.Vector3(-100, -100, -100), new THREE.Vector3(100, 100, 100));
  const model = keptSet(madeWith(kept), 'Ball', formBounds, 25, 1), mould = keptSet(madeWith(kept), 'Ball', formBounds, 25, mouldScale('fired', .07));
  assert.equal(model.name, 'Ball · pieces with backs and mother mould');
  assert.deepEqual(model.pieces.map(piece => piece.name), ['Piece 1', 'Piece 2', 'Piece 3', 'Mother upper 1 of 2', 'Mother upper 2 of 2', 'Mother lower 1 of 2', 'Mother lower 2 of 2']);
  assert.deepEqual(model.pieces.map(piece => piece.half), [undefined, undefined, undefined, 0, 0, 1, 1]);
  assert.equal(model.skipped.length, 0);
  const sizeOf = piece => { piece.geometry.computeBoundingBox(); return piece.geometry.boundingBox.getSize(new THREE.Vector3()); };
  for (let n = 0; n < model.pieces.length; n++) {
    // Each 7.5% larger every way, and as far from each other piece and section, scaled the same: still closed round the pieces.
    const a = sizeOf(model.pieces[n]), b = sizeOf(mould.pieces[n]);
    for (const k of ['x', 'y', 'z']) assert.ok(Math.abs(b[k] / a[k] - 1 / .93) < 1e-4, `${model.pieces[n].name} ${k}: ${a[k]} ${b[k]}`);
    if (n) assert.ok(Math.abs(mould.pieces[n].position.distanceTo(mould.pieces[0].position) / model.pieces[n].position.distanceTo(model.pieces[0].position) - 1 / .93) < 1e-4);
  }
  // Where the halves stood over the backs: each section's middle, less the set's, as it was in the answer (scaled).
  const answerMiddle = section => { const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(section.positions, 3)); g.computeBoundingBox(); return g.boundingBox.getCenter(new THREE.Vector3()); };
  kept.sections.forEach((section, n) => {
    const was = answerMiddle(section).sub(answerMiddle({ positions: madeWith(kept).solids[0].positions })), now = mould.pieces[3 + n].position.clone().sub(mould.pieces[0].position);
    assert.ok(now.distanceTo(was.multiplyScalar(1 / .93)) < 1e-3, `${sectionName(section)}: ${now.toArray()} against ${was.toArray()}`);
  });
  // Beside the form along x, clear of it by the gap, the halves and all.
  const all = mould.pieces.reduce((union, piece) => { piece.geometry.computeBoundingBox(); return union.union(piece.geometry.boundingBox.clone().translate(piece.position)); }, new THREE.Box3());
  assert.ok(Math.abs(all.min.x - 125) < 1e-3, `${all.min.x}`);
  // Flat, and still closed once their corners are welded as placed: the print check passes on what is added.
  for (const piece of mould.pieces.slice(3)) {
    assert.equal(piece.geometry.index, null);
    const placed = piece.geometry.clone().translate(piece.position.x, piece.position.y, piece.position.z);
    const check = printCheck(Float32Array.from(placed.getAttribute('position').array), null, 1);
    assert.equal(check.passes, true, `${piece.name}: ${JSON.stringify(Object.fromEntries(Object.entries(check.counts).filter(([, n]) => n)))}`);
  }
  // A single section a half: "Mother upper", "Mother lower".
  assert.deepEqual(keptSet(madeWith(forms[0].kept), 'Ball', formBounds, 25, 1).pieces.slice(3).map(piece => piece.name), ['Mother upper', 'Mother lower']);
});

test('the line: how each half was kept, each section passing the print check, any not fitting the printer as it prints, any in doubt or not added; none, and why', () => {
  const units = 'mm', small = forms[0].kept, large = forms[1].kept, formBounds = new THREE.Box3();
  const said = (kept, scale = 1, more) => { const made = madeWith(kept, more); return keptSaid(keptSet(made, 'Ball', formBounds, 25, scale), made, units, 9.5); };
  assert.match(said(small), /^Make blocks · Ball · pieces with backs and mother mould: 3 pieces, [\d.,]+ × [\d.,]+ × [\d.,]+ mm together, [\d,]+ triangles, in 9\.5 s · each passes the print check · with the mother mould \([\d.,]+ × [\d.,]+ × [\d.,]+ mm with the pieces in it\): the upper half whole, the lower half whole, each section passes the print check · each half prints cavity up, on the flat foot on its outside · the seam faces are plain \(no joggle or land yet\) · the form is as it was; Undo takes them away$/);
  const cleaned = large.sections.filter(s => s.cleaned).length;
  assert.match(said(large), new RegExp(`with the mother mould \\([\\d.,]+ × [\\d.,]+ × [\\d.,]+ mm with the pieces in it\\): the upper half in 2 sections, the lower half in 2 sections, each section passes the print check \\(Mesh Master's cleaning took sliver triangles out of ${cleaned === 1 ? 'one of them' : `${cleaned} of them`}\\) · each half prints`));
  // (Its halves were cut for the printer at the model's size: at the mould's, 7.5% larger, its larger sections no
  // longer fit, and the line says which. The page never keeps them so: it asks at Stats' size and refuses a change.)
  assert.match(said(large, 1 / .93), / · Mother upper 1 of 2 and Mother lower 1 of 2 do not fit the printer's 300 × 300 × 350 mm as they print · /);
  // (The triangles counted with the halves'.)
  const total = 36 + small.sections.reduce((sum, s) => sum + s.triangles, 0);
  assert.match(said(small), new RegExp(` ${total.toLocaleString('en-GB')} triangles`));
  // A section that does not pass, one not fitting the printer as it prints, one Mesh Master could not take, and doubt.
  const odd = structuredClone(large);
  odd.sections[1].passes = false; odd.sections[1].problems = { intersecting: 3 };
  odd.sections[2].tall = 400; odd.sections[3].failed = 'Mesh Master could not take it (these triangles are not whole)'; odd.doubt = true;
  const line = said(odd);
  assert.match(line, / · with the mother mould \([\d.,]+ × [\d.,]+ × [\d.,]+ mm with the pieces in it\): the upper half in 2 sections, the lower half in 2 sections, Mother upper 2 of 2 did not pass the print check \(Mesh Master's cleaning took sliver triangles out of .*\)? ?\(the pieces it holds are not all certain: said in its names\) · Mother lower 1 of 2 does not fit the printer's 300 × 300 × 350 mm as it prints · nothing added for Mother lower 2 of 2: Mesh Master could not take it \(these triangles are not whole\) · each half prints cavity up/);
  const set = keptSet(madeWith(odd), 'Ball', formBounds, 25, 1);
  assert.deepEqual(set.pieces.slice(3).map(piece => piece.name), ['Mother upper 1 of 2 (in doubt: the pieces it holds are not all certain)', 'Mother upper 2 of 2 (in doubt: the pieces it holds are not all certain, not print ready: self-intersections)', 'Mother lower 1 of 2 (in doubt: the pieces it holds are not all certain)']);
  assert.equal(motherPoseFit(odd.sections[2].turns, 400, 1, 1).fits, false);
  // None: said, and nothing added for it.
  assert.match(said({ none: 'there are no backs for it' }), / · each passes the print check · no mother mould: there are no backs for it · the seam faces are plain/);
  assert.equal(keptSet(madeWith({ none: 'there are no backs for it' }), 'Ball', formBounds, 25, 1).pieces.length, 3);
  // Without it (the Mother tick off), the line and the set as before step 5.
  const plain = madeWith(small); delete plain.mother;
  const before = keptSet(plain, 'Ball', formBounds, 25, 1);
  assert.equal(before.name, 'Ball · pieces with backs'); assert.equal(before.pieces.length, 3);
  assert.doesNotMatch(keptSaid(before, plain, units, 1), /mother/i);
});

test('one Undo takes the pieces and the halves away together; the project file keeps each section, named, under the group, still passing the print check', () => {
  const set = keptSet(madeWith(forms[1].kept), 'Ball', new THREE.Box3(), 25, mouldScale('fired', .07));
  let scene = [{ name: 'Ball', parent: null }];
  const history = createHistory(() => scene.map(object => ({ ...object })), state => { scene = state.map(object => ({ ...object })); }, state => JSON.stringify(state));
  addKept(set, { begin: () => history.begin(), group: name => { const group = { name, parent: null }; scene.push(group); return group; },
    piece: (piece, group, name) => { const object = { name, parent: group.name }; scene.push(object); return object; }, commit: () => history.commit() });
  assert.deepEqual(scene.slice(-4).map(object => object.name), ['Mother upper 1 of 2', 'Mother upper 2 of 2', 'Mother lower 1 of 2', 'Mother lower 2 of 2'].map(name => `Ball · pieces with backs and mother mould · ${name}`));
  history.undo(); assert.deepEqual(scene.map(object => object.name), ['Ball']);
  // (Plain meshes, as Make blocks' pieces: no new setting on an object, so rust/src/project.rs is as it was.)
  const object = (id, kind, geometry, position = [0, 0, 0], parentId = null, name = id) => ({ id, parentId, name, kind, shading: 'white', wireframe: false, hidden: false, isolatedOut: false,
    matrix: new THREE.Matrix4().makeTranslation(...position).toArray(), matrixAutoUpdate: true, geometry, position, rotation: [0, 0, 0, 1], scale: [1, 1, 1],
    displayScale: kind === 'null' ? [1, 1, 1] : null, cylinder: null, lattice: null, symmetrySize: undefined, curve: null, radial: null, pivot: null, field: null, fieldTargets: null, sdf: null, volume: null });
  const halves = set.pieces.slice(3).map((piece, n) => object(`half-${n}`, 'stl', piece.geometry, piece.position.toArray(), 'group', `${set.name} · ${piece.name}`));
  const back = decodeProject(encodeProject({ objects: [object('group', 'null', new THREE.BoxGeometry(), set.position.toArray(), null, set.name), ...halves], selected: ['group'], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } })).scene;
  assert.deepEqual(back.objects.slice(1).map(each => [each.name, each.kind, each.parentId]), halves.map(each => [each.name, 'stl', 'group']));
  for (const [n, each] of back.objects.slice(1).entries()) {
    const positions = Float32Array.from(each.geometry.getAttribute('position').array), before = halves[n].geometry.getAttribute('position').array;
    assert.ok(positions.length === before.length && positions.every((value, i) => Math.abs(value - before[i]) < 1e-5), 'the same corners');
    assert.equal(printCheck(positions, each.geometry.index ? Uint32Array.from(each.geometry.index.array) : null, 1).passes, true);
  }
  // (The volume of what is added: the section's own, at the mould's size.)
  const s = forms[1].kept.sections[0];
  assert.ok(Math.abs(volumeOf(s.positions, s.index) - s.volume) < 1e-3 * s.volume);
});

// The reviewer's findings (25 November).
test('after review: the line gives the pieces\' own size, as without the halves, and the mother mould\'s with the pieces in it apart', () => {
  const made = madeWith(forms[1].kept), plain = madeWith(forms[1].kept); delete plain.mother;
  const formBounds = new THREE.Box3(), withHalves = keptSet(made, 'Ball', formBounds, 25, 1), without = keptSet(plain, 'Ball', formBounds, 25, 1);
  assert.deepEqual(withHalves.size.toArray(), without.size.toArray(), 'the pieces\' size the same with the halves');
  assert.equal(without.whole, undefined);
  assert.ok(withHalves.whole.x > withHalves.size.x && withHalves.whole.y > withHalves.size.y);
  const sizes = vector => [vector.x, vector.y, vector.z].map(value => (Math.round(value * 10) / 10).toLocaleString('en-GB')).join(' × ');
  const line = keptSaid(withHalves, made, 'mm', 1);
  assert.ok(line.includes(`3 pieces, ${sizes(without.size)} mm together`), line);
  assert.ok(line.includes(` · with the mother mould (${sizes(withHalves.whole)} mm with the pieces in it): `), line);
});

test('after review: where nothing of the mother mould could be added, the group is named for the pieces alone, and the line says so and why, with nothing of how it prints', () => {
  const none = structuredClone(forms[0].kept);
  for (const section of none.sections) section.failed = 'Mesh Master could not take it (these triangles are not whole)';
  const made = madeWith(none), set = keptSet(made, 'Ball', new THREE.Box3(), 25, 1), line = keptSaid(set, made, 'mm', 1);
  assert.equal(set.name, 'Ball · pieces with backs'); assert.equal(set.pieces.length, 3); assert.equal(set.whole, undefined);
  assert.match(line, / · each passes the print check · nothing of the mother mould was added: Mother upper: Mesh Master could not take it \(these triangles are not whole\); Mother lower: Mesh Master could not take it \(these triangles are not whole\) · the seam faces are plain/);
  assert.doesNotMatch(line, /each section|prints cavity up/);
});

test('after review: a print check that cannot take a section fails that section alone, said, and the press goes on', async () => {
  let calls = 0;
  const kept = await motherSolids(forms[0].mother, undefined, (...args) => { if (++calls === 1) throw new Error('These triangles cannot be checked (too many, or not whole triangles).'); return printCheck(...args); });
  assert.equal(kept.sections[0].failed, 'the print check could not take it (These triangles cannot be checked (too many, or not whole triangles).)');
  assert.equal(kept.sections[0].triangles, 0);
  assert.equal(kept.sections[1].failed, ''); assert.equal(kept.sections[1].passes, true);
  // A trap is still the worker's to recover from.
  await assert.rejects(motherSolids(forms[0].mother, undefined, () => { throw new WebAssembly.RuntimeError('unreachable'); }), WebAssembly.RuntimeError);
  // And on the page: nothing added for it, said.
  const made = madeWith(kept), set = keptSet(made, 'Ball', new THREE.Box3(), 25, 1);
  assert.deepEqual(set.pieces.slice(3).map(piece => piece.name), ['Mother lower']);
  assert.match(keptSaid(set, made, 'mm', 1), / · nothing added for Mother upper: the print check could not take it /);
});

test('after review: a set waiting to be added is refused in words where something besides the form changed (the Mother tick, the size basis)', async () => {
  const set = keptSet(madeWith(forms[0].kept), 'Ball', new THREE.Box3(), 25, 1), scene = [];
  const host = stale => ({ busy: () => false, stale: () => stale, wait: async () => {}, begin() {}, commit() {},
    group: name => { const group = { name }; scene.push(group); return group; }, piece: (piece, group, name) => { const object = { name }; scene.push(object); return object; } });
  assert.match((await addKeptWhenFree(set, host('the Mother tick was unticked'))).refused, /^the Mother tick was unticked while the blocks waited to be added, so nothing was added: press Make blocks again$/);
  assert.match((await addKeptWhenFree(set, host(true))).refused, /^the form changed while the blocks waited to be added/);
  assert.equal(scene.length, 0);
  assert.equal((await addKeptWhenFree(set, host(''))).pieces.length, 5);
});
