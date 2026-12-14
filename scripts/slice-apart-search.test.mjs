import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { wasm, isSDF, withDescendants, sdfJobObjects, volumeFieldAt, instantiateVolumeKernel, createVolumeKernel } from './slice-kit.mjs';
import { makeScene, whole, samples, own, sdfFieldAt, sdfFormParts, JUST_INSIDE } from './slice-search-kit.mjs';

// The broad random search (docs/slice-pieces-apart.md, "How it will be proved", 2 and 3): random forms sliced through
// Slice's own code, and at every sample of every scene, with nothing allowed for noise:
//
//   alone     the pieces alone hold exactly the form's material: a sample inside the sliced form is inside exactly one
//             piece, never both, never neither; a sample outside it is inside none.
//   together  the pieces together hold exactly the form's material: where the form's value is 0 or more the scene's
//             value is the same bits, and where it is less the scene's value is less than 0.
//   plainly   where the pieces are all there is, the scene's value is the least of the pieces' own, bit for bit
//             (just inside where two of them read exactly nothing): however they have been moved, they never blend.
//   unmarked  where no two pieces of one Slice share a form (one hidden, or pulled far away), the scene's value is
//             what it is with every mark taken off, bit for bit.
//
// One case is counted and not held to the form: two pieces in place whose piece that was there before is hidden (the
// other side sliced again, the first piece's eye shut). They stand in the fold at the first of them by id, as any
// group does, which need not be where the piece stood before its own Slice ("without its first", below).
//
// "The form" is the first piece with its slice cutters moved far off, the other pieces out of the scene. Samples are
// taken at random through the scene and, in pairs of neighbouring numbers, on either side of every Slice's cut.
//
// Counted and reported apart, never passed over in silence:
//   - a sample exactly on a cut. Alone, it is in neither piece (a surface belongs to nobody), whatever the Slice.
//     Together it is just inside for a Circle or Poly slice, whose pieces share one cutter. A Line slice's two
//     boxes are each worked out in their own frame and can disagree about the cut in the last bit: there the
//     sample may be in both pieces or in neither, alone and together.
//   - a sample in a far shape of a shared group, beyond the reach of a Line slice's two boxes: it is in both
//     pieces (the second saucer), as before this rule.
//   - scenes with a Shell group round two pieces, or a cutter that is not hard and reaches a piece (its cut is rounded
//     by its own Blend or the form's): the note's picks 5 and 6. Together they are held to the meaning written in
//     slice-apart-meaning.test.mjs, not to the form.
//   - scenes where a second Slice, drawn across both pieces of a first that had cut several shapes, took shapes out
//     of the first Slice's pieces into a new group (Slice groups the shapes it reaches, not the groups that hold
//     them): the first Slice is undone for those shapes, all of them or some. A fault of Slice as it is, with this
//     rule or without it; nothing else is judged in such a scene.
//   - scenes where a piece was grouped alone, away from the Field beside it that bends it by name: a Field bends its
//     parent and the shapes beside it, so the piece springs back unbent. The grouping's doing, with this rule or
//     without it (the same scene with the piece left where it was is judged, and holds); nothing else is judged.
//   - alone only: scenes where the pieces cannot be set beside the form one at a time. A later Slice that took a
//     Shell group whole, the pieces of an earlier Slice inside it: alone in that Shell each is hollowed as a solid
//     of its own, with a wall across its cut where the form is hollow (the note's pick 5). And a later Slice of one
//     shape inside a piece that holds other shapes too: either of its pieces, taken alone, comes with those
//     neighbours, so a sample in a neighbour is in both. Together and plainly, such scenes are judged like any other.
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));

/** How near a Line slice's cut a sample must lie for its two boxes' disagreement to count as "on the cut", in scene
 * units. (The largest seen is reported; the boxes' own rounding is a thousand times smaller.) */
const ON_CUT = 1e-4;

const marked = object => typeof object.userData.sliceId === 'string';
// (A cut is hard only where it is ticked so: Hard cut on a Subtract, Hard edge on an Intersect. Any other is rounded by
// the larger of its own Blend and the Blends of what it cuts.)
const soft = object => object.userData.sdf?.operation === 'subtract' ? object.userData.sdf.hardCut !== true : object.userData.sdf?.operation === 'intersect' && object.userData.sdf.hardEdge !== true;

/** The field of `objects` as they are shown, at `points`: the mesher's where every shape is plain, otherwise the helper workers'. */
function fieldOf(scene, objects, points) {
  const models = sdfFormParts(objects);
  return scene.plain ? sdfFieldAt(wasm, models, objects)(points)
    : volumeFieldAt(wasm, nano, { objects: sdfJobObjects(models, objects), quality: 'export', settings: { resolution: 1, decimation: 0 } }, points, 0);
}
/** What the scene's Slices made of the first sliced form. `tops`: the pieces as the Scene list shows them (a later
 * Slice across both holds them in two groups). `leaves`: the pieces themselves, each with its top. */
function pieces(scene) {
  const { objects } = scene, branch = root => withDescendants([root], objects);
  let tops = [scene.slices[0].first, scene.slices[0].piece];
  for (const slice of scene.slices.slice(1)) {
    if (tops.includes(slice.first)) tops.push(slice.piece);
    else if (tops.some(top => branch(slice.first).includes(top))) tops = [slice.first, slice.piece];
  }
  const leaves = tops.flatMap(top => {
    const inside = branch(top).filter(object => marked(object) && !['subtract', 'intersect'].includes(object.userData.sdf?.operation));
    return inside.filter(object => !inside.some(other => other !== object && branch(object).includes(other))).map(leaf => ({ leaf, top }));
  });
  return { tops, leaves };
}

const bits = array => new Uint32Array(array.buffer, array.byteOffset, array.length);

/** One scene judged: what was counted, and every sample that broke a rule (`faults`, in words). */
export function judge(scene, { count = 300, pairs = 30 } = {}) {
  const { objects } = scene, tally = {}, faults = [], add = (key, n = 1) => { tally[key] = (tally[key] ?? 0) + n; };
  const branch = root => withDescendants([root], objects), points = samples(scene, count, pairs), total = points.length / 3;
  const { tops, leaves } = pieces(scene);
  const kinds = [...new Set(scene.slices.map(slice => slice.kind))].sort().join('+');
  add('scenes'); add('samples', total);
  // A piece that no longer holds a shape it held just after its own Slice: a later Slice took it away (see the top of the file).
  const solid = object => isSDF(object) && object.userData.sdf.operation === 'union';
  const taken = scene.slices.some(slice => [slice.first, slice.piece].some((root, k) => {
    const now = new Set(branch(root).map(object => object.uuid));
    return [...slice.held[k]].some(id => !now.has(id) && objects.some(object => object.uuid === id));
  }));
  if (taken) { add('scenes where a second Slice took shapes out of the first Slice\'s pieces'); add(`scenes where a second Slice took shapes out of the first Slice's pieces, ${kinds}`); return { tally, faults, kinds, pick: null }; }
  // A piece grouped alone, away from the Field beside it that bends it by name (see the top of the file).
  const unbent = ['grouped alone', 'in a Shell alone'].includes(scene.after) && objects.some(field => field.userData.kind === 'field' && (field.userData.fieldTargets ?? []).some(id => {
    const target = objects.find(object => object.uuid === id), holder = target && objects.find(object => object.uuid === target.userData.parentId);
    return !!holder && ['Group of one', 'Shell of one'].includes(holder.name) && field.userData.parentId !== target.userData.parentId;
  }));
  if (unbent) { add('scenes where a piece was grouped away from the Field that bends it'); return { tally, faults, kinds, pick: null }; }
  // Where a sample stands to each Slice's cut: exactly on it, beyond a Line slice's boxes, or neither.
  const cuts = scene.slices.map(slice => ({ kind: slice.kind, one: own(slice.cutter, points), two: slice.kind === 'line' ? own(slice.twin, points) : null }));
  let widest = 0;
  const place = i => {
    let on = false, beyond = false;
    for (const { kind, one, two } of cuts) {
      if (kind !== 'line') { if (one[i] === 0) on = true; continue; }
      const a = one[i], b = two[i];
      if (a < 0 && b > 0 || a > 0 && b < 0) continue;
      const near = Math.min(Math.abs(a), Math.abs(b));
      if (near <= ON_CUT) { on = true; widest = Math.max(widest, near); } else if (a > 0 && b > 0) beyond = true;
      else faults.push(`sample ${i}: a Line slice's two boxes both take it away, ${near} deep`);
    }
    return on ? 'on the cut' : beyond ? 'beyond the boxes' : null;
  };
  const said = i => `sample ${i} at ${[...points.subarray(i * 3, i * 3 + 3)].join(', ')}`;

  // The picks: a Shell group round two pieces; a cutter with a Blend, or a soft cutting group, that reaches a piece.
  const above = object => { const list = []; for (let node = objects.find(other => other.uuid === object.userData.parentId); node && !list.includes(node); node = objects.find(other => other.uuid === node.userData.parentId)) list.push(node); return list; };
  const shellRound = objects.some(object => object.userData.sdf?.operation === 'shell' && leaves.filter(({ leaf }) => above(leaf).includes(object)).length >= 2);
  const shown = sdfFormParts(objects), rounded = shown.some(mesh => (mesh.userData.sdf.blend ?? 0) > 0) || objects.some(object => soft(object) && (object.userData.sdf.blend ?? 0) > 0);
  const softOnes = rounded ? objects.filter(object => soft(object) && (isSDF(object) ? shown.includes(object) : branch(object).some(inner => shown.includes(inner)))) : [];
  const reaches = cutter => { const group = above(cutter).find(node => !['subtract', 'intersect'].includes(node.userData.sdf?.operation)); return !group || leaves.some(({ leaf }) => branch(group).includes(leaf) || branch(leaf).includes(group)); };
  const softAcross = softOnes.some(reaches);
  const pick = shellRound ? 'pick 5' : softAcross ? 'pick 6' : null;
  if (pick) add(`scenes of ${pick}`);

  const inPlace = !['a hair', 'far', 'hidden', 'sliced again, the first piece hidden'].includes(scene.after);
  const joined = fieldOf(scene, objects, points);

  // Scenes whose pieces cannot be set beside the form one at a time (see the top of the file).
  const within = top => leaves.filter(entry => entry.top === top);
  const shellInside = tops.some(top => branch(top).some(object => object.userData.sdf?.operation === 'shell' && within(top).filter(({ leaf }) => leaf === object || above(leaf).includes(object)).length >= 2));
  const neighbours = tops.some(top => within(top).length >= 2 && branch(top).some(object => solid(object) && !within(top).some(({ leaf }) => branch(leaf).includes(object))));
  const notAlone = shellInside ? 'a Shell group inside a piece holds two pieces: pick 5' : neighbours ? 'a later Slice cut one shape of a piece that holds others' : null;
  if (inPlace && notAlone) add(`alone: scenes not judged (${notAlone})`);

  // alone: each piece by itself (its top's branch without the other pieces) against the sliced form by itself.
  if (inPlace && !notAlone) {
    const lone = ({ leaf, top }) => { const others = new Set(leaves.filter(other => other.leaf !== leaf).flatMap(other => branch(other.leaf))); return branch(top).filter(object => !others.has(object)); };
    const first = leaves.find(({ leaf }) => leaf === scene.slices[0].first) ?? leaves[0];
    const form = whole(scene, kept => fieldOf(scene, lone(first).filter(object => kept.includes(object)), points));
    const each = leaves.map(entry => fieldOf(scene, lone(entry), points));
    add('alone: scenes'); add(`alone: scenes, ${kinds}`);
    for (let i = 0; i < total; i++) {
      const inside = each.filter(values => values[i] < 0).length, expected = form[i] < 0 ? 1 : 0;
      add(form[i] < 0 ? 'alone: samples inside the form' : 'alone: samples outside the form');
      if (inside === expected) continue;
      const where = place(i), what = form[i] < 0 ? inside ? 'in more than one piece' : 'in no piece' : 'outside the form but in a piece';
      if (where) add(`alone: ${where}, ${what} (${kinds})`);
      else faults.push(`alone: ${said(i)} is ${what} (form ${form[i]}, pieces ${each.map(values => values[i]).join(', ')})`);
    }
  }

  // together: the scene as it is against the scene with the first Slice undone.
  if (inPlace && scene.after !== 'in a Shell alone') {
    const form = whole(scene, kept => fieldOf(scene, kept, points)), a = bits(joined), b = bits(form);
    add(pick ? `together: scenes held to the meaning instead (${pick})` : 'together: scenes'); if (!pick) add(`together: scenes, ${kinds}`);
    for (let i = 0; i < total; i++) {
      const lost = form[i] < 0 && !(joined[i] < 0), changed = !(form[i] < 0) && a[i] !== b[i];
      if (!pick) add(form[i] < 0 ? 'together: samples inside the form' : 'together: samples outside the form');
      if (!pick && form[i] < 0 && cuts.some(({ kind, one }) => kind !== 'line' && one[i] === 0)) add(`together: exactly on a Circle or Poly cut inside the form, and inside (${joined[i] === JUST_INSIDE ? 'just inside' : 'deeper'})`);
      if (!lost && !changed) continue;
      const what = lost ? 'inside the form, outside the pieces together' : 'outside the form, another value together';
      if (pick) { add(`together, ${pick}: ${what}`); continue; }
      const where = place(i);
      if (where && kinds.includes('line')) add(`together: ${where}, ${what} (${kinds})`);
      else faults.push(`together: ${said(i)} is ${what} (form ${form[i]}, together ${joined[i]})`);
    }
  }

  // plainly: with nothing in the scene but the pieces (and what cuts them), the least of the pieces' own values.
  const every = new Set(leaves.flatMap(({ leaf }) => branch(leaf))), bare = shown.every(mesh => every.has(mesh) || mesh.userData.sdf.operation !== 'union');
  if (bare && !pick && scene.after !== 'in a Shell alone' && scene.after !== 'hidden') {
    // (A piece whose eye is shut is not there.)
    const there = leaves.filter(({ leaf }) => branch(leaf).some(object => shown.includes(object) && solid(object)));
    const each = there.map(({ leaf }) => { const others = new Set(leaves.filter(other => other.leaf !== leaf).flatMap(other => branch(other.leaf))); return fieldOf(scene, objects.filter(object => !others.has(object)), points); });
    const a = bits(joined);
    add('plainly: scenes'); add(`plainly: scenes, ${scene.after}`);
    for (let i = 0; i < total; i++) {
      let least = each[0], zeros = 0;
      for (const values of each) { if (values[i] < least[i]) least = values; if (values[i] === 0) zeros++; }
      add('plainly: samples');
      if (a[i] === bits(least)[i] || Object.is(joined[i], least[i]) || joined[i] === 0 && least[i] === 0) continue;
      if (zeros >= 2 && joined[i] === JUST_INSIDE) { add('plainly: two pieces at exactly nothing, just inside together'); continue; }
      faults.push(`plainly: ${said(i)} is ${joined[i]} together, the pieces alone ${each.map(values => values[i]).join(', ')}`);
    }
  }

  // without its first: two pieces in place, the piece that was there hidden. Against the piece as it was before its own
  // Slice (its new cutter far off, its new other side out): counted, not held.
  if (scene.after === 'sliced again, the first piece hidden' && !pick) {
    const [, second] = scene.slices, gone = new Set(branch(second.piece)), place = second.cutter.position.clone();
    second.cutter.position.x += 4096; second.cutter.updateMatrixWorld();
    let form;
    try { form = fieldOf(scene, objects.filter(object => !gone.has(object)), points); } finally { second.cutter.position.copy(place); second.cutter.updateMatrixWorld(); }
    const a = bits(joined), b = bits(form);
    let moved = 0, lost = 0, widest = 0;
    for (let i = 0; i < total; i++) {
      if (form[i] < 0) { if (!(joined[i] < 0) && !cuts.some(({ one, two }) => Math.abs(one[i]) <= ON_CUT || two && Math.abs(two[i]) <= ON_CUT)) lost++; }
      else if (a[i] !== b[i]) { moved++; widest = Math.max(widest, Math.abs(joined[i] - form[i])); }
    }
    add('without its first: scenes'); add('without its first: samples', total);
    if (moved || lost) { add('without its first: scenes that differ from the piece before its Slice'); add('without its first: samples outside with another value', moved); add('without its first: samples inside the piece and outside together', lost); }
    if (widest) tally['widest shift without its first'] = Math.max(tally['widest shift without its first'] ?? 0, widest);
  }

  // unmarked: with no two pieces of one Slice in one form, the marks change nothing.
  {
    const marks = objects.filter(marked).map(object => [object, object.userData.sliceId]);
    for (const [object] of marks) delete object.userData.sliceId;
    let plain;
    try { plain = fieldOf(scene, objects, points); } finally { for (const [object, mark] of marks) object.userData.sliceId = mark; }
    const a = bits(joined), b = bits(plain);
    let differing = 0;
    for (let i = 0; i < total; i++) if (a[i] !== b[i]) differing++;
    if (scene.slices.length === 1 && (scene.after === 'hidden' || scene.after === 'far')) {
      add('unmarked: scenes with a piece alone or far away'); add('unmarked: samples', total);
      if (differing) faults.push(`unmarked: ${differing} samples differ from the scene with no mark, a piece ${scene.after}`);
    } else if (differing) { add('scenes where the marks change the field'); add('samples the marks change', differing); }
  }
  if (widest) tally['widest Line disagreement'] = widest;
  return { tally, faults, kinds, pick };
}

/** `judge` over the scenes numbered `from` to `to`; every count summed, every fault kept with its scene. */
export function search(from, to, options) {
  const tally = {}, faults = [];
  for (let seed = from; seed <= to; seed++) {
    const scene = makeScene(seed);
    if (!scene.slices.length) { tally['scenes Slice refused'] = (tally['scenes Slice refused'] ?? 0) + 1; continue; }
    const result = judge(scene, options);
    for (const [key, value] of Object.entries(result.tally)) tally[key] = key.startsWith('widest') ? Math.max(tally[key] ?? 0, value) : (tally[key] ?? 0) + value;
    if (!scene.plain) tally['scenes with a converted or bent shape'] = (tally['scenes with a converted or bent shape'] ?? 0) + 1;
    for (const fault of result.faults) faults.push(`scene ${seed} (${scene.made.join('; ')}): ${fault}`);
  }
  return { tally, faults };
}

const [from, to] = (process.env.SLICE_SEARCH ?? '1-400').split('-').map(Number);
test(`a Slice loses no material and adds none: scenes ${from} to ${to} of the random search, every sample, nothing allowed for noise`, t => {
  const { tally, faults } = search(from, to);
  t.diagnostic(JSON.stringify(tally, null, 1));
  assert.deepEqual(faults.slice(0, 12), [], `${faults.length} samples broke a rule`);
  if (process.env.SLICE_SEARCH) return;
  // (The usual run is broad enough to mean something.)
  assert(tally.scenes >= 330 && tally['alone: scenes'] >= 200 && tally['together: scenes'] >= 120 && tally['plainly: scenes'] >= 60, JSON.stringify(tally));
});
