import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { wasm, isSDF, withDescendants, deformers, sdfJobObjects, volumeFieldAt, instantiateVolumeKernel, createVolumeKernel, page } from './slice-kit.mjs';
import { makeScene, whole, samples, own, sdfFieldAt, sdfFormParts, JUST_INSIDE, meaning, walled, rng, seeded } from './slice-search-kit.mjs';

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
//   twin      in every scene, whatever else is judged in it: each Slice's other side keeps what its cutter takes away
//             by an exact copy of that cutter, as the Slice wrote them: the cutter a hard cut, the copy of the same
//             shape and sizes, place, turn and size (moved with its piece where the scene moved it), set to keep what is
//             inside it with Hard edge ticked, its eye as the cutter's, in that piece. A copy a hair off loses or adds a
//             sliver at the cut, which no other rule sees where alone is left out: there the meaning reads the copy
//             as it stands (the fourth round's check).
//
// One case is counted and not held to the form: two pieces in place whose piece that was there before is hidden (the
// other side sliced again, the first piece's eye shut). They stand in the fold at the first of them by id, as any
// group does, which need not be where the piece stood before its own Slice ("without its first", below).
//
// "The form" is the first piece with its slice cutters moved far off, the other pieces out of the scene. A piece alone, and
// the form, have with them what bends them from beside them (a Field stands beside what it bends by name, and the other side
// of a form that one bends has a copy of it, beneath it): the judge stops where one of them is bent as it is not in the scene.
// (Until 31 December such a form was set alone without its Field, unbent, and so were its pieces, which said nothing of a
// piece that lost its bend; and the scenes that grouped a piece away from its Field, as no command does, were not judged.)
// Samples are taken at random through the scene and, in pairs of neighbouring numbers, on either side of every Slice's cut.
//
// Counted and reported apart, never passed over in silence:
//   - a sample exactly on a cut (its cutter's own value there is exactly nothing). Alone, it is in neither piece: a
//     surface belongs to nobody. Together it is inside, like any other sample of the form: just inside where both
//     pieces read exactly nothing. The two pieces of every Slice share one cutter in one place (a Line's too, since
//     the owner's choice A of 14 December: before it a Line slice had two boxes, each worked out in its own frame,
//     which could disagree about the cut in the last bit, and 4,350 samples on Line cuts were in neither piece
//     together in 6,400 scenes). So nothing is allowed on a cut but that one case alone; a sample in a far shape of
//     a shared group, beyond the cutter's reach, is in the first piece only, and the rules above hold it too.
//   - scenes with a Shell group round two pieces, or a shape with a wall of its own round two (it hollows all beneath
//     it in the Scene list, as a Shell does: walls back to back across the hollow), or a cutter that is not hard and
//     reaches a piece (its cut is rounded by its own Blend or the form's: a V along the cut): the note's picks 5 and 6.
//     Together they are held instead to the meaning written in slice-search-kit.mjs (meaning()), bit for bit at every
//     sample, inside the form as well as outside, where every shape is plain (the mesher's field). With a converted
//     or bent shape (the helper workers' arithmetic, which nothing here follows bit for bit) they are counted only.
//     What the pick does to the form is counted apart.
//   - alone only: scenes where the pieces cannot be set beside the form one at a time. A later Slice that took a
//     Shell group, or a shape with a wall of its own, whole, the pieces of an earlier Slice inside it: alone in it
//     each is hollowed as a solid of its own, with a wall across its cut where the form is hollow (the note's pick 5).
//     A later Slice that took whole a group whose soft cutter cuts two pieces of an earlier Slice: alone, each keeps
//     the cutter's rounding of its own edge, a V along the cut (pick 6). And a later Slice of one shape inside a piece
//     that holds other shapes too: either of its pieces, taken alone, comes with those neighbours, so a sample in a
//     neighbour is in both. Together and plainly, such scenes are judged like any other.
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));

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

/** Whether `a` and `b` are the same to the bit: numbers (0 and -0 apart), and lists and records of them. */
const exact = (a, b) => {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => exact(value, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && exact(a[key], b[key]));
  }
  return Object.is(a, b);
};
/** Where each Slice's other side's copy of its cutter (its twin) is not that cutter as the Slice wrote them (see the top
 * of the file), in words: what differs. */
function twinFaults(scene) {
  const faults = [], branch = root => withDescendants([root], scene.objects);
  scene.slices.forEach(({ cutter, twin, piece }, n) => {
    const said = `twin: Slice ${n + 1}'s copy of its cutter`;
    if (!twin) { faults.push(`${said} is not there`); return; }
    const { operation: cuts, ...shape } = cutter.userData.sdf, { operation: keeps, hardEdge, ...kept } = twin.userData.sdf;
    // (Moved with its piece after the Slice, by what the scene added to the place of every shape in it.)
    const shift = scene.moved && branch(scene.moved.root).includes(twin) && !branch(scene.moved.root).includes(cutter) ? scene.moved.offset : null;
    const place = shift ? cutter.position.clone().add(shift) : cutter.position;
    // (The field works each shape's matrix out afresh from its place, turn and size: sdf.ts placed. Its stored matrix is
    // whatever was worked out last, so it is not compared; that it is worked out so is.)
    const differs = [
      cuts !== 'subtract' || shape.hardCut !== true ? 'the cutter is no hard cut' : '',
      keeps !== 'intersect' || hardEdge !== true ? 'it does not keep what is inside it with Hard edge ticked' : '',
      twin.userData.kind !== cutter.userData.kind || !exact(kept, shape) ? 'shape or sizes' : '',
      !exact(twin.position.toArray(), place.toArray()) ? 'place' : '',
      !exact(twin.quaternion.toArray(), cutter.quaternion.toArray()) ? 'turn' : '',
      !exact(twin.scale.toArray(), cutter.scale.toArray()) ? 'size' : '',
      twin.matrixAutoUpdate !== true || cutter.matrixAutoUpdate !== true ? 'a matrix not worked out from its place, turn and size' : '',
      (twin.userData.hidden === true) !== (cutter.userData.hidden === true) ? 'its eye' : '',
      twin.userData.parentId !== piece.uuid ? 'not in the other side' : '',
    ].filter(Boolean);
    if (differs.length) faults.push(`${said} differs from it: ${differs.join(', ')}`);
  });
  return faults;
}

/** One scene judged: what was counted, and every sample that broke a rule (`faults`, in words). `engine`: how the scene
 * as it is reads at the samples (the field under judgement; a test of the judge hands it a wrong one). */
export function judge(scene, { count = 300, pairs = 30, engine = fieldOf } = {}) {
  const { objects } = scene, tally = {}, faults = [], add = (key, n = 1) => { tally[key] = (tally[key] ?? 0) + n; };
  const branch = root => withDescendants([root], objects), points = samples(scene, count, pairs), total = points.length / 3;
  const { tops, leaves } = pieces(scene);
  const kinds = [...new Set(scene.slices.map(slice => slice.kind))].sort().join('+');
  add('scenes'); add('samples', total);
  // Each Slice's copy of its cutter, before anything else (see the top of the file).
  faults.push(...twinFaults(scene));
  add('twin: copies held to their cutters', scene.slices.length);
  // A piece that no longer holds a shape it held just after its own Slice: a later Slice took it away (see the top of the file).
  const solid = object => isSDF(object) && object.userData.sdf.operation === 'union';
  const taken = scene.slices.some(slice => [slice.first, slice.piece].some((root, k) => {
    const now = new Set(branch(root).map(object => object.uuid));
    return [...slice.held[k]].some(id => !now.has(id) && objects.some(object => object.uuid === id));
  }));
  // (A fault: until 14 December the cut tools grouped the shapes a cut reached, wherever they sat, and a second Slice
  // across both pieces of a first that had cut several shapes took them out of its pieces, undoing it. Now a cut takes
  // the groups that hold them in whole. Nothing else is judged in such a scene.)
  if (taken) { faults.push('a later Slice took shapes out of an earlier Slice\'s pieces'); return { tally, faults, kinds, pick: null }; }
  // Whether a sample stands exactly on a Slice's cut: its cutter's own value there is exactly nothing.
  const cuts = scene.slices.map(slice => own(slice.cutter, points));
  const onCut = i => cuts.some(one => one[i] === 0);
  const said = i => `sample ${i} at ${[...points.subarray(i * 3, i * 3 + 3)].join(', ')}`;

  // The picks: a Shell group, or a shape with a wall of its own (the kit's own test), round two pieces; a cutter with
  // a Blend, or a soft cutting group, that reaches a piece.
  const above = object => { const list = []; for (let node = objects.find(other => other.uuid === object.userData.parentId); node && !list.includes(node); node = objects.find(other => other.uuid === node.userData.parentId)) list.push(node); return list; };
  const shown = sdfFormParts(objects);
  const hollows = object => object.userData.sdf?.operation === 'shell' || walled(object) && shown.includes(object);
  const round = objects.filter(object => hollows(object) && leaves.filter(({ leaf }) => above(leaf).includes(object)).length >= 2), shellRound = round.length > 0;
  const rounded = shown.some(mesh => (mesh.userData.sdf.blend ?? 0) > 0) || objects.some(object => soft(object) && (object.userData.sdf.blend ?? 0) > 0);
  const softOnes = rounded ? objects.filter(object => soft(object) && (isSDF(object) ? shown.includes(object) : branch(object).some(inner => shown.includes(inner)))) : [];
  // (What a cutter cuts: all beneath its nearest parent that is no cutter itself; with none, everything.)
  const cutsIn = cutter => above(cutter).find(node => !['subtract', 'intersect'].includes(node.userData.sdf?.operation));
  const reaches = cutter => { const group = cutsIn(cutter); return !group || leaves.some(({ leaf }) => branch(group).includes(leaf) || branch(leaf).includes(group)); };
  const softAcross = softOnes.some(reaches);
  const pick = shellRound ? 'pick 5' : softAcross ? 'pick 6' : null;
  if (pick) add(`scenes of ${pick}`);
  if (round.some(walled)) add('scenes of pick 5 by a shape with a wall of its own');

  const inPlace = !['a hair', 'far', 'hidden', 'sliced again, the first piece hidden'].includes(scene.after);
  const joined = engine(scene, objects, points);

  // Scenes whose pieces cannot be set beside the form one at a time (see the top of the file).
  const within = top => leaves.filter(entry => entry.top === top);
  const hollowInside = kind => tops.some(top => branch(top).some(object => kind(object) && within(top).filter(({ leaf }) => leaf === object || above(leaf).includes(object)).length >= 2));
  const shellInside = hollowInside(object => object.userData.sdf?.operation === 'shell'), wallInside = hollowInside(object => walled(object) && shown.includes(object));
  // (A soft cutter inside a piece that cuts two of its pieces: it rounds the edge of each, after their own cuts.)
  const softInside = tops.some(top => softOnes.some(cutter => { const group = cutsIn(cutter); return !!group && branch(top).includes(cutter) && within(top).filter(({ leaf }) => branch(group).includes(leaf)).length >= 2; }));
  const neighbours = tops.some(top => within(top).length >= 2 && branch(top).some(object => solid(object) && !within(top).some(({ leaf }) => branch(leaf).includes(object))));
  const notAlone = shellInside ? 'a Shell group inside a piece holds two pieces: pick 5' : wallInside ? 'a shape with a wall of its own inside a piece holds two pieces: pick 5'
    : softInside ? 'a soft cutter inside a piece cuts two of its pieces: pick 6' : neighbours ? 'a later Slice cut one shape of a piece that holds others' : null;
  if (inPlace && notAlone) add(`alone: scenes not judged (${notAlone})`);

  // alone: each piece by itself (its top's branch without the other pieces) against the sliced form by itself.
  if (inPlace && !notAlone) {
    const bends = (object, among) => deformers(object, among).map(bend => bend.uuid).join(' ');
    const lone = ({ leaf, top }) => {
      const others = new Set(leaves.filter(other => other.leaf !== leaf).flatMap(other => branch(other.leaf))), its = new Set(branch(top).filter(object => !others.has(object)));
      for (const object of [...its]) for (const bend of deformers(object, objects)) its.add(bend);
      const alone = objects.filter(object => its.has(object));
      for (const object of alone) if (isSDF(object)) { assert.equal(bends(object, alone), bends(object, objects), `${object.name} alone is bent as in the scene`); if (deformers(object, alone).length) add('alone: shapes bent'); }
      return alone;
    };
    const first = leaves.find(({ leaf }) => leaf === scene.slices[0].first) ?? leaves[0];
    const form = whole(scene, kept => fieldOf(scene, lone(first).filter(object => kept.includes(object)), points));
    const each = leaves.map(entry => fieldOf(scene, lone(entry), points));
    add('alone: scenes'); add(`alone: scenes, ${kinds}`);
    for (let i = 0; i < total; i++) {
      const inside = each.filter(values => values[i] < 0).length, expected = form[i] < 0 ? 1 : 0;
      add(form[i] < 0 ? 'alone: samples inside the form' : 'alone: samples outside the form');
      if (inside === expected) continue;
      const what = form[i] < 0 ? inside ? 'in more than one piece' : 'in no piece' : 'outside the form but in a piece';
      if (onCut(i) && what === 'in no piece') add(`alone: exactly on a cut, in no piece (${kinds})`);
      else faults.push(`alone: ${said(i)} is ${what} (form ${form[i]}, pieces ${each.map(values => values[i]).join(', ')})`);
    }
  }

  // together: the scene as it is against the scene with the first Slice undone. A pick's scene is held to the meaning
  // instead, at every sample, where every shape is plain, and counted only where one is converted or bent (see the top
  // of the file); what the pick does to the form is counted, the clay it adds apart.
  if (inPlace && scene.after !== 'in a Shell alone') {
    const form = whole(scene, kept => fieldOf(scene, kept, points)), a = bits(joined), b = bits(form);
    const meant = pick && scene.plain ? meaning(objects, shown, points) : null, m = meant && bits(meant);
    if (!pick) { add('together: scenes'); add(`together: scenes, ${kinds}`); }
    else if (meant) { add(`together: scenes held to the meaning instead (${pick})`); add('together: samples held to the meaning', total); }
    else add(`together: scenes counted only, converted or bent (${pick})`);
    for (let i = 0; i < total; i++) {
      const lost = form[i] < 0 && !(joined[i] < 0), changed = !(form[i] < 0) && a[i] !== b[i];
      if (pick) {
        if (m && a[i] !== m[i]) faults.push(`together, ${pick}: ${said(i)}${onCut(i) ? ', exactly on a cut,' : ''} is ${joined[i]} together, not the meaning's ${meant[i]} (form ${form[i]})`);
        if (lost || changed) add(`together, ${pick}: ${lost ? 'inside the form, outside the pieces together' : joined[i] < 0 ? 'outside the form, inside together' : 'outside the form, another value together'}`);
        continue;
      }
      add(form[i] < 0 ? 'together: samples inside the form' : 'together: samples outside the form');
      if (!lost && form[i] < 0 && onCut(i)) add(`together: exactly on a cut inside the form, and inside (${joined[i] === JUST_INSIDE ? 'just inside' : 'deeper'}; ${kinds})`);
      if (!lost && !changed) continue;
      const what = lost ? 'inside the form, outside the pieces together' : 'outside the form, another value together';
      faults.push(`together: ${said(i)}${onCut(i) ? ', exactly on a cut,' : ''} is ${what} (form ${form[i]}, together ${joined[i]})`);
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
      if (form[i] < 0) { if (!(joined[i] < 0)) lost++; }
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
  return { tally, faults, kinds, pick };
}

/** `judge` over the scenes numbered `from` to `to`, as `made` has them made; every count summed, every fault kept with its scene. */
export function search(from, to, options, made = process.env.SLICE_SEARCH_BEFORE ? { before: process.env.SLICE_SEARCH_BEFORE } : {}) {
  const tally = {}, faults = [];
  for (let seed = from; seed <= to; seed++) {
    // (SLICE_SEARCH_BEFORE: what is done to a shape of the form's group before the Slice, slice-search-kit.mjs makeScene.)
    const scene = makeScene(seed, made);
    if (!scene.slices.length) { tally['scenes Slice refused'] = (tally['scenes Slice refused'] ?? 0) + 1; continue; }
    const result = judge(scene, options);
    for (const [key, value] of Object.entries(result.tally)) tally[key] = key.startsWith('widest') ? Math.max(tally[key] ?? 0, value) : (tally[key] ?? 0) + value;
    if (!scene.plain) tally['scenes with a converted or bent shape'] = (tally['scenes with a converted or bent shape'] ?? 0) + 1;
    for (const fault of result.faults) faults.push(`scene ${seed} (${scene.made.join('; ')}): ${fault}`);
  }
  return { tally, faults };
}

// The judge's picks on the scenes of the nested search where the engine follows the note's meaning to the bit and the
// form does not (the investigation of 19 December): 239, 1276 and 326. Each test also holds scenes a pick drawn too
// wide would hide. Each was seen failing on the judge before the fourth round of mends, and on these wrong ones: any
// scene with a wall of its own taken as pick 5 (the first test); a walled shape round one piece taken as pick 5 (the
// first); a pick's scene held to the meaning only outside the form (the second); alone left out wherever a soft
// cutter is, or wherever one is inside a piece, or wherever one reaches two pieces (the third); no wall's reason for
// leaving alone out (the fourth, by the reason given), or alone left out wherever a walled shape holds one piece, or
// two pieces from outside them (the fourth).
const nested = seed => makeScene(seed, { before: 'nested' });
const ruled = (faults, rule) => faults.filter(fault => fault.startsWith(rule)).length;

test('a shape with a wall of its own round two pieces of another is pick 5, held to the meaning; sliced itself, or round one piece only, it is held to the form', () => {
  // 239: a walled ball round both pieces of a box that lies in its hollow; there the hollow reads another value, still
  // air. 1276: a walled ring round three pieces of a cone; each gets a wall across its cut, back to back, clay added.
  for (const [seed, what] of [[239, 'outside the form, another value together'], [1276, 'outside the form, inside together']]) {
    const { faults, pick, tally } = judge(nested(seed));
    assert.equal(faults.length, 0, `scene ${seed}: ${faults.length} faults, the first ${faults[0]}`);
    assert.equal(pick, 'pick 5', `scene ${seed}`);
    assert.equal(tally['together: scenes held to the meaning instead (pick 5)'], 1, `scene ${seed}`);
    assert(tally[`together, pick 5: ${what}`] > 0, `scene ${seed}: nothing counted as "${what}"`);
  }
  // 1 (the same search): a walled shape sliced itself. Each piece is hollowed before it is cut, so the hollow runs
  // through and the form holds to the bit. With its other side's wall dropped (as a Slice that lost it in the copy
  // would leave it), the clay in that half of the hollow is found together.
  const sliced = judge(nested(1));
  assert.equal(sliced.faults.length, 0, sliced.faults[0]);
  assert.equal(sliced.pick, null);
  assert.equal(sliced.tally['together: scenes'], 1);
  const solid = nested(1);
  delete solid.slices[0].piece.userData.sdf.wall;
  const filled = judge(solid);
  assert.equal(filled.pick, null);
  assert(ruled(filled.faults, 'together:') > 0, `the other side's clay in the hollow is not found together (${filled.faults.length} faults)`);
  // 239 with its other piece put at the top of the Scene list (as a Slice that lost its place would leave it): the ball
  // holds one piece only, and the box's other half is clay in its hollow. Not pick 5: found together.
  const out = nested(239);
  out.slices[0].piece.userData.parentId = null;
  const left = judge(out);
  assert.equal(left.pick, null);
  assert(ruled(left.faults, 'together:') > 0, `the half outside the ball is not found together (${left.faults.length} faults)`);
});

test('a pick\'s scene is held to the meaning at every sample, inside the form too: a groove along a cut that the meaning has not is found', () => {
  // 1276 (pick 5) and 326 (pick 6), their field given a groove along every cut, a fiftieth deep, inside the form
  // where the meaning has clay (as an engine that lost the samples by the cut would give).
  for (const seed of [1276, 326]) {
    let grooved = 0;
    const engine = (scene, objects, points) => {
      const values = fieldOf(scene, objects, points), form = whole(scene, kept => fieldOf(scene, kept, points)), cuts = scene.slices.map(slice => own(slice.cutter, points));
      for (let i = 0; i < values.length; i++) if (values[i] < 0 && form[i] < 0 && cuts.some(cut => Math.abs(cut[i]) < .02)) { values[i] = .02; grooved++; }
      return values;
    };
    const { faults, pick } = judge(nested(seed), { engine });
    assert(pick && grooved > 0, `scene ${seed}: ${pick}, ${grooved} samples in the groove`);
    assert.equal(ruled(faults, `together, ${pick}:`), grooved, `scene ${seed}: ${grooved} samples in the groove, ${faults.length} faults, the first ${faults[0]}`);
    assert.equal(faults.length, grooved, `scene ${seed}: ${faults.find(fault => !fault.startsWith(`together, ${pick}:`))}`);
  }
});

test('a soft cutter inside a piece that cuts two of its pieces is pick 6 alone; a soft cutter anywhere else leaves alone judged', () => {
  // 326: a later Slice took whole the group that holds a Line slice's pieces and a soft cutter, which rounds the edge
  // of each piece where the cut crosses the hollow it makes: neither piece alone holds the form there.
  const v = judge(nested(326));
  assert.equal(v.faults.length, 0, `${v.faults.length} faults, the first ${v.faults[0]}`);
  assert.equal(v.tally['alone: scenes not judged (a soft cutter inside a piece cuts two of its pieces: pick 6)'], 1, JSON.stringify(v.tally));
  assert.equal(v.tally['together: scenes held to the meaning instead (pick 6)'], 1);
  // 434: a soft cutter beneath the sliced shape, so each piece holds a copy, which cuts before the Slice's own: alone,
  // each piece is exact. 133: a soft cutter in the group round both pieces, outside each of them. With the cutter that
  // keeps one side grown by a hundredth (the pieces overlap, as a Slice that set it wrongly would leave them), alone
  // finds samples by the cut in both pieces.
  for (const seed of [434, 133]) {
    const { faults, tally } = judge(nested(seed));
    assert.equal(faults.length, 0, `scene ${seed}: ${faults[0]}`);
    assert.equal(tally['alone: scenes'], 1, `scene ${seed}: alone not judged (${JSON.stringify(tally)})`);
    const overlapping = nested(seed), keeps = [overlapping.slices[0].cutter, overlapping.slices[0].twin].find(cutter => cutter.userData.sdf.operation === 'intersect');
    keeps.scale.multiplyScalar(1.01); keeps.updateMatrixWorld();
    const found = judge(overlapping);
    assert(ruled(found.faults, 'alone:') > 0, `scene ${seed}: the overlap is not found alone (${found.faults.length} faults)`);
  }
});

test('a later Slice that takes whole a shape with a wall of its own, two pieces of an earlier Slice beneath it, leaves alone not judged: pick 5', () => {
  // 1276 with its walled ring sliced in turn, by a Line across its middle: each piece of the ring holds pieces of the
  // cone, which stick out of it. Taken alone in its piece of the ring, each piece of the cone is hollowed as a solid of
  // its own, with a wall across its cut where the form is hollow, as in a Shell group. (The ring itself also comes with
  // every piece of the cone, so the rule for a piece that holds other shapes would leave alone out too: the reason
  // given is the wall's. No scene of the searches has such a Slice; together, it is held to the meaning.)
  const scene = nested(1276), cone = scene.slices[0].first;
  const ring = scene.objects.find(object => walled(object) && withDescendants([object], scene.objects).includes(cone));
  seeded(rng(12760), () => {
    const tools = page(scene.objects, { eye: [0, 0, 12] }), before = scene.objects.length;
    tools.selection.select([ring]);
    const [x, y] = tools.screen(ring.position.clone());
    tools.cut([x - 250, y + 20], [x + 250, y - 20]);
    assert.match(tools.reports.at(-1) ?? '', /is two pieces now/);
    // (As the kit records a Slice: the new cutter is the one new shape that is no copy.)
    const cutter = scene.objects.slice(before).find(object => isSDF(object) && !('sourceId' in object.userData)), piece = tools.selected()[0];
    const first = scene.objects.find(object => object.uuid === cutter.userData.parentId), held = root => new Set(withDescendants([root], scene.objects).filter(isSDF).map(object => object.uuid));
    scene.slices.push({ kind: 'line', first, piece, cutter, twin: scene.objects.find(object => object.userData.sourceId === cutter.uuid), held: [held(first), held(piece)] });
  });
  const { faults, pick, tally } = judge(scene);
  assert.equal(faults.length, 0, `${faults.length} faults, the first ${faults[0]}`);
  assert.equal(pick, 'pick 5');
  assert.equal(tally['alone: scenes not judged (a shape with a wall of its own inside a piece holds two pieces: pick 5)'], 1, JSON.stringify(tally));
  // The ring before that Slice, round the pieces from outside them, and scene 1's walled shape sliced itself (each of
  // its pieces holds only itself): both judged alone.
  for (const seed of [1276, 1]) assert.equal(judge(nested(seed)).tally['alone: scenes'], 1, `scene ${seed}`);
});

test('each Slice\'s other side keeps an exact copy of its cutter: a copy a hair off is found in every scene, where alone is left out too', () => {
  // The fourth round's check planted a fault in the Slice (main-tools.ts): the other side's copy of the cutter scaled
  // by 0.99, so that piece lost a sliver at the cut. The search found it wherever alone ran and a sample fell in the
  // sliver, but not in the pick scenes where alone is left out, as their meaning reads the copy as it stands: broad
  // 4356, 1463 and 1507, nested 326, 673, 1069 and 574. Each is found now, as is a copy a hair off in any other way,
  // and in a scene alone and together never see (broad 1 and 24, a piece moved far off and by a hair after its Slice).
  // Wrong guards tried, each failing here: the scale alone compared; place, turn and size compared but not the shape's
  // own sizes, its operation, Hard edge, eye or piece; numbers compared within a millionth; the copy held to its cutter
  // only in pick scenes where alone is left out; a copy moved with its piece after the Slice not allowed for.
  const copyFaults = faults => ruled(faults, 'twin:');
  const scenes = [[4356], [1463], [1507], [326, 'nested'], [673, 'nested'], [1069, 'nested'], [574, 'nested'], [1], [24]];
  const made = ([seed, before]) => makeScene(seed, before ? { before } : {});
  for (const which of scenes) {
    const clean = judge(made(which));
    assert.equal(clean.faults.length, 0, `scene ${which.join(' ')}: ${clean.faults[0]}`);
    const scene = made(which), { twin } = scene.slices[0];
    twin.scale.multiplyScalar(.99); twin.updateMatrixWorld();
    assert.ok(copyFaults(judge(scene).faults) > 0, `scene ${which.join(' ')} (${scene.made.join('; ')}): the copy scaled by 0.99 is not found`);
  }
  assert.deepEqual([made([1]).after, made([24]).after], ['far', 'a hair']);
  // Broad 4356 (pick 6, alone left out), its first Slice a Line: its copy a hair off in each other way.
  const hairs = {
    'moved a billionth': twin => { twin.position.x += 1e-9; },
    'turned a billionth of a radian': twin => { twin.rotateY(1e-9); },
    'a hundredth narrower': twin => { twin.userData.sdf = { ...twin.userData.sdf, width: twin.userData.sdf.width * .99 }; },
    'Hard edge unticked': twin => { twin.userData.sdf = { ...twin.userData.sdf, hardEdge: false }; },
    'set to Subtract': twin => { twin.userData.sdf = { ...twin.userData.sdf, operation: 'subtract' }; },
    'its eye shut': twin => { twin.userData.hidden = true; twin.visible = false; },
    'out of its piece': twin => { twin.userData.parentId = null; },
  };
  for (const [what, change] of Object.entries(hairs)) {
    const scene = made([4356]), { twin, kind } = scene.slices[0];
    assert.equal(kind, 'line');
    change(twin); twin.updateMatrixWorld();
    assert.ok(copyFaults(judge(scene).faults) > 0, `the copy ${what} is not found`);
  }
});

const [from, to] = (process.env.SLICE_SEARCH ?? '1-400').split('-').map(Number);
test(`a Slice loses no material and adds none: scenes ${from} to ${to} of the random search, every sample, nothing allowed for noise`, t => {
  const { tally, faults } = search(from, to);
  t.diagnostic(JSON.stringify(tally, null, 1));
  assert.deepEqual(faults.slice(0, 12), [], `${faults.length} samples broke a rule`);
  if (process.env.SLICE_SEARCH) return;
  // (The usual run is broad enough to mean something.)
  assert(tally.scenes >= 330 && tally['alone: scenes'] >= 200 && tally['together: scenes'] >= 120 && tally['plainly: scenes'] >= 60, JSON.stringify(tally));
});

// (Of the usual scenes one in twelve is bent. On 31 December 600 that all are were judged so, 61 to 660, and none broke a rule.)
test('nor of a form that a Field bends: scenes 61 to 100, each with one', { skip: !!process.env.SLICE_SEARCH }, t => {
  const { tally, faults } = search(61, 100, undefined, { bent: true });
  t.diagnostic(JSON.stringify(tally, null, 1));
  assert.deepEqual(faults.slice(0, 12), [], `${faults.length} samples broke a rule`);
  assert(tally.scenes >= 38 && tally['alone: scenes'] >= 20 && tally['alone: shapes bent'] >= 25 && tally['together: scenes'] >= 10, JSON.stringify(tally));
});
