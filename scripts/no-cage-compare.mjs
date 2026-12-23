// Compares two trees' outputs written by scripts/no-cage-run.mjs, no-cage-commands.mjs or no-cage-extra.mjs: for each
// check, how many scenes give the same answer, how many differ (with the first few seeds and answers), and how many threw
// (the same words in both counts as same); then every answer that differs, each named as one of the changes stage 1c
// meant for scenes without a Cage (docs/cage-in-esper.md, stage 1c), held to what that change says, or as unexplained:
//   (a) the Hollower stops where its bakes would hide a cutter that may cut a hidden shape ('Stop and say'), where the
//       older tree opened: the cutters it names were those the older tree hid with the originals, and each hidden shape
//       it names is one of them may cut;
//   (b) the Hollower keeps a cutter that may cut a shape on show only through the form's Blend or a bend, where the older
//       tree hid it with the originals: the same form, the cutter moved from those hidden to those that stay, and each
//       such cutter may cut a shape on show that its bakes leave;
//   (c) Bake SDF, and the Hollower for a cutter in its form, judge a cutter or a shape that a mirror, an array, a Field or
//       a Lattice moves by the cut's reach, where the older tree refused every such pair: each pair it no longer names
//       that the older tree named holds a moved cutter or shape, and none of them cuts (no sample of the shape's does its
//       cutter touch); a bake that now goes ahead takes no cut away from the shapes it left out (no-cage-extra.mjs samples
//       them), or, past the cuts, is refused for the form itself, as the older tree refuses a bake in that scene.
// Whether a cutter may cut a shape is told by the scene's samples (no-cage-extra.mjs evidenceOf, 'the cuts', the older
// tree's: the newer tree's is compared with it as any answer is): where hiding the cutter changes the side of some of the
// shape's samples, a cut a bake hiding it would take away ('a cut lost in samples', as the Hollower and Bake SDF mean
// it), or only their distance (the surface moved less than a sample's step, or the cut reaching the shape only through
// a Blend); else, where no sample tells (a cut finer than the samples, or a rule that judges a bent shape or a fillet by
// boxes), by the rule alone (cutJudge's), named apart, so that a change that stops or keeps a cutter where the rule finds
// no cut comes out unexplained (the check of 22 December planted two: the Hollower stopping for every hidden shape, and
// keeping a cutter wherever any shape was on show; named by their words alone they were all (a) and (b)).
// Only no-cage-extra.mjs's answers can be any of these; any other difference is unexplained.
// Usage: node scripts/no-cage-compare.mjs <old.json> <new.json>
import { readFileSync } from 'node:fs';
const [a, b] = process.argv.slice(2).map(path => JSON.parse(readFileSync(path, 'utf8')));
const tally = new Map();
let scenes = 0, missing = 0;
for (const seed of Object.keys(a)) {
  if (!b[seed]) { missing++; continue; }
  scenes++;
  for (const what of new Set([...Object.keys(a[seed]), ...Object.keys(b[seed])])) {
    const entry = tally.get(what) ?? { same: 0, differ: 0, threw: 0, first: [] };
    const x = a[seed][what], y = b[seed][what];
    if (x === y) entry.same++; else { entry.differ++; if (entry.first.length < 4) entry.first.push({ seed, old: x, new: y }); }
    if (String(x).startsWith('threw') || String(y).startsWith('threw')) entry.threw++;
    tally.set(what, entry);
  }
}
let differ = 0, compared = 0;
for (const [what, entry] of tally) {
  differ += entry.differ; compared += entry.same + entry.differ;
  console.log(`${what}: ${entry.same} same, ${entry.differ} different (${entry.threw} threw in either)${entry.first.length ? ` first: ${JSON.stringify(entry.first)}` : ''}`);
}
console.log(`summary: ${scenes} scenes in both (${missing} missing), ${compared} comparisons, ${differ} different`);
const threw = new Map();
for (const seed of Object.keys(a)) for (const [what, answer] of Object.entries(a[seed])) if (String(answer).startsWith('threw')) threw.set(`${what}: ${answer}`, (threw.get(`${what}: ${answer}`) ?? 0) + 1);
if (threw.size) console.log(`threw (old tree): ${JSON.stringify(Object.fromEntries(threw))}`);

// Every difference, named.
/** Names as the page lists them ("A", "A and B", "A, B and C"; "A and 2 more" gives A alone). */
const namesIn = text => !text || text === 'none' ? [] : text.split(/, | and /).filter(name => !/^\d+ more$/.test(name));
/** What an answer says it would take a cut away from (no-cage-extra.mjs takenOf): cutters, shapes, or null for none. */
function takenIn(answer) {
  const at = answer.lastIndexOf(' · taken: '), text = at < 0 ? '' : answer.slice(at + ' · taken: '.length);
  const found = /^(.+?) (may cut|cut) (.+)$/.exec(text);
  return found ? { cutters: found[1].split('+'), may: found[2] === 'may cut', shapes: found[3].split('+') } : null;
}
/** The Hollower's answer in words: opened (`own`, `kept`, `label`, `form`) or stopped (`message`); `taken`. */
function hollowerIn(answer) {
  const taken = takenIn(answer);
  if (answer.startsWith('stopped: ')) return { stopped: true, message: answer.slice('stopped: '.length, answer.lastIndexOf(' · taken: ')), taken };
  const [, own, kept, label, , form] = answer.split(' · ');
  return { stopped: false, own: namesIn(own?.replace(/^own: /, '')), kept: namesIn(kept?.replace(/^kept: /, '')), label, form, taken };
}
const sameSet = (x, y) => x.length === y.length && x.every(name => y.includes(name));
// (The stop of (a): a cutter its bakes would hide may cut shapes out of view, each hidden or isolated, none "not in this form".)
const HIDDEN_STOP = /^(.+?) (?:may also cut|also cuts?) (.+?): the Hollower's bakes would hide (.+?), and (?:any cut there|the cut) would close\./;
const hiddenStop = message => {
  const stop = HIDDEN_STOP.exec(message);
  return stop && !/not in this form/.test(stop[2]) && /which (?:is|are) (?:hidden|isolated out of view)/.test(stop[2]) ? stop : null;
};
/** The shapes a stop names ("Pot, which is hidden, and Rim, which is isolated out of view"), by name. */
const stoppedFor = said => namesIn(said.replace(/,? which (?:is|are) (?:hidden|isolated out of view)/g, '').replace(/, and /g, ' and '));
/** The scene's evidence (no-cage-extra.mjs evidenceOf), as the older tree's run has it. */
function evidenceIn(seed) { try { return JSON.parse(a[seed]['the cuts']); } catch { return null; } }
/** What the evidence says of `cutter` on `shape`: the rule's word, and the samples touched, lost and counted. */
function pairIn(evidence, cutter, shape) {
  const found = /^(no|may|yes) · touched (\d+) · lost (\d+) · of (\d+)$/.exec(evidence?.pairs?.[`${cutter} on ${shape}`] ?? '');
  return found ? { rule: found[1], touched: Number(found[2]), lost: Number(found[3]) } : null;
}
// How a cut is borne out, strongest first (see above); null where nothing tells of it.
const BORNE = ['a cut lost in samples', 'the cut reaching samples', 'by the rule alone'];
const borne = pair => !pair ? null : pair.lost ? BORNE[0] : pair.touched ? BORNE[1] : pair.rule !== 'no' ? BORNE[2] : null;
/** How a cut of some of `cutters` on some of `shapes` is borne out, the strongest (its place in BORNE; BORNE.length for
 * none). */
const strongest = (evidence, cutters, shapes) => Math.min(BORNE.length, ...cutters.flatMap(cutter => shapes.map(shape => {
  const how = borne(pairIn(evidence, cutter, shape)); return how ? BORNE.indexOf(how) : BORNE.length;
})));
/** For each of `each`, how a cut there is borne out (`of(one)`: its place in BORNE), and the weakest of them; null where
 * one has none, or there are none. */
function weakest(each, of) {
  const places = each.map(of);
  return places.length && places.every(place => place < BORNE.length) ? BORNE[Math.max(...places)] : null;
}
/** The pairs of cutter and shape that what a bake would take a cut away from (`old`, then `now`: takenIn) no longer
 * names, each of which the newer tree judges cuts nothing: each shape no longer named with every cutter named before (no
 * cutter its bake hides may cut that shape now), and each cutter no longer named with every shape named before (with
 * none named now, every pair named before). */
function droppedPairs(old, now) {
  const shapes = old.shapes.filter(shape => !now?.shapes.includes(shape)), cutters = old.cutters.filter(cutter => !now?.cutters.includes(cutter));
  return [...shapes.flatMap(shape => old.cutters.map(cutter => [cutter, shape])), ...cutters.flatMap(cutter => old.shapes.map(shape => [cutter, shape]))];
}
/** Whether `now` names fewer of the same pairs than `old`, and each pair it no longer names that the older tree named
 * holds a cutter or a shape a modifier moves (`moved`). An unmoved pair is judged alike by both trees, by its reach: one
 * no longer named must be one the older tree did not name either, that reach finding no cut (the scene's evidence). (A
 * cutter dropped beside one that stays was not let through before: Dent, bent by a Lattice, no longer named beside
 * Hole, in no-cage-extra.mjs's scenes 2029 and 2037.) */
function droppedMoved(old, now, moved, evidence) {
  const pairs = droppedPairs(old, now), movedPair = ([cutter, shape]) => moved.includes(cutter) || moved.includes(shape);
  if (!pairs.length) return false;
  if (now && !(now.shapes.every(shape => old.shapes.includes(shape)) && now.cutters.every(cutter => old.cutters.includes(cutter)))) return false;
  return old.may && pairs.some(movedPair) && pairs.every(pair => movedPair(pair) || pairIn(evidence, ...pair)?.rule === 'no');
}
/** Whether every pair a difference of (c) no longer names (droppedPairs) cuts nothing: no sample of the shape's does the
 * cutter touch. */
const untouched = (evidence, old, now) => droppedPairs(old, now).every(([cutter, shape]) => {
  const pair = pairIn(evidence, cutter, shape); return pair !== null && pair.touched === 0 && pair.lost === 0;
});
/** (a), held: each hidden shape the stop names is one the cutters it names may cut, and how that is borne out. */
const stopHeld = (evidence, stop) => weakest(stoppedFor(stop[2]), shape => strongest(evidence, namesIn(stop[3]), [shape]));
function hollowerKind(old, now, evidence, key) {
  const x = hollowerIn(old), y = hollowerIn(now);
  if (!x.stopped && y.stopped && !x.taken && !y.taken) {
    const stop = hiddenStop(y.message), how = stop && namesIn(stop[3]).every(cutter => x.own.includes(cutter)) ? stopHeld(evidence, stop) : null;
    return how ? { kind: 'a', how } : null;
  }
  if (!x.stopped && !y.stopped) {
    const freed = x.own.filter(cutter => !y.own.includes(cutter));
    if (!(x.label === y.label && x.form === y.form && freed.length && y.own.every(cutter => x.own.includes(cutter)) && sameSet(y.kept, [...x.kept, ...freed]))) return null;
    // (Each cutter it now keeps may cut a shape on show that its bakes leave.)
    const outside = evidence?.outside?.[key] ?? [], how = weakest(freed, cutter => strongest(evidence, [cutter], outside));
    return how ? { kind: 'b', how } : null;
  }
  return null;
}
function kindOf(seed, what, old, now) {
  if (typeof old !== 'string' || typeof now !== 'string') return null;
  const scene = (() => { try { return JSON.parse(b[seed]['the scene']); } catch { return null; } })();
  const moved = scene?.moved ?? [], evidence = evidenceIn(seed);
  // The first answers of the Hollower on a shape, as a hash: as its words say.
  const hashed = /^the Hollower on shape (\d+)$/.exec(what);
  if (hashed) {
    const words = `the Hollower on shape ${hashed[1]}, in words`;
    return a[seed][words] !== b[seed][words] ? kindOf(seed, words, a[seed][words], b[seed][words]) : null;
  }
  const hollower = /^the Hollower on (.+), in words$/.exec(what);
  if (hollower) {
    const plain = hollowerKind(old, now, evidence, hollower[1]);
    if (plain) return plain;
    // (c): stopped for a cutter in its form before; now that cutter's pairs with moved shapes are judged by reach.
    const x = hollowerIn(old), y = hollowerIn(now);
    if (!(x.stopped && x.taken && droppedMoved(x.taken, y.taken, moved, evidence) && untouched(evidence, x.taken, y.taken))) return null;
    if (!y.stopped) return { kind: 'c' };
    if (y.taken) return HIDDEN_STOP.test(y.message) ? { kind: 'c' } : null;
    // (Then stopped as (a) has it, which the older tree, stopped before, never reached.)
    const stop = hiddenStop(y.message), how = stop ? stopHeld(evidence, stop) : null;
    return how ? { kind: 'c, then a', how } : null;
  }
  if (/^Bake SDF of /.test(what)) {
    const x = takenIn(old), y = takenIn(now);
    if (!old.startsWith('refused · ') || !/may also cut/.test(old) || !x || !droppedMoved(x, y, moved, evidence) || !untouched(evidence, x, y)) return null;
    if (now.startsWith('refused · ') && y) return /may also cut|also cuts?/.test(now) ? { kind: 'c' } : null;
    // (Past the cuts, refused for the form itself, in words the older tree gives in this scene for a bake that got that
    // far: the rest of a bake is as it was. Every bake of no-cage-extra.mjs's scenes above 2000 whose shapes a Symmetry
    // group holds stops so on both trees: "the form's surface is not closed".)
    const said = answer => typeof answer === 'string' && answer.startsWith('refused · ') ? answer.split(' · taken: ')[0] : null;
    if (now.startsWith('refused · ')) return Object.entries(a[seed]).some(([key, answer]) => /^Bake SDF of /.test(key) && said(answer) === said(now)) ? { kind: 'c, then refused' } : null;
    if (!now.startsWith('baked · ')) return null;
    // (A bake that now goes ahead: no cut lost from the shapes no longer named, by its own samples too.)
    const cuts = /· cuts: (.+?) · taken: /.exec(now)?.[1].split('; ') ?? [];
    const dropped = x.shapes.filter(shape => !y?.shapes.includes(shape));
    const sampled = dropped.flatMap(shape => cuts.filter(cut => cut.includes(` on ${shape}: `)));
    return sampled.length && sampled.every(cut => /: none of \d+ lost$/.test(cut)) ? { kind: 'c' } : null;
  }
  return null;
}
const KINDS = { a: '(a) the Hollower stops for a hidden shape', b: '(b) a cutter the Hollower now keeps', c: '(c) a moved shape or cutter judged by reach',
  'c, then a': '(c) a moved shape or cutter judged by reach, then (a)', 'c, then refused': '(c) a moved shape or cutter judged by reach, then refused as before for the form' };
const counts = new Map();
for (const seed of Object.keys(a)) {
  if (!b[seed]) continue;
  for (const what of new Set([...Object.keys(a[seed]), ...Object.keys(b[seed])])) {
    const old = a[seed][what], now = b[seed][what];
    if (old === now) continue;
    const found = kindOf(seed, what, old, now), said = found ? KINDS[found.kind] : 'unexplained';
    counts.set(said, (counts.get(said) ?? 0) + 1);
    if (found?.how) counts.set(`${said}, ${found.how}`, (counts.get(`${said}, ${found.how}`) ?? 0) + 1);
    console.log(`difference: seed ${seed} · ${what} · ${said}${found?.how ? `, ${found.how}` : ''}\n  old: ${old}\n  new: ${now}`);
  }
}
const borneSaid = said => BORNE.map(how => `${how} ${counts.get(`${said}, ${how}`) ?? 0}`).join(', ');
console.log(`kinds: ${[...Object.entries(KINDS)].map(([kind, said]) => `${said}: ${counts.get(said) ?? 0}${kind === 'a' || kind === 'b' || kind === 'c, then a' ? ` (${borneSaid(said)})` : ''}`).join('; ')}; unexplained: ${counts.get('unexplained') ?? 0}`);
