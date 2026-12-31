import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { openPage } from './display-page.mjs';

// The display over many frames, as the page runs it: three.js itself on a stand-in for a graphics card, the page's own
// modules, and a loop like its own (display-page.mjs). Which program is asked for when is display-programs.test.mjs's;
// here is what comes of it: what a frame finds built, what the page learns of its own pace, what stays behind, and what a
// card that is reset does to it. Found by a review of the first build (31 December), whose own tests had none of these.
const warned = []; console.warn = (...said) => { warned.push(said.join(' ').split('\n')[0]); }; console.error = () => {};
const log = console.log; console.log = (...said) => { if (!/^THREE\.WebGLRenderer: Context/.test(said[0])) log(...said); };

/** Chance, told over again by its seed. */
function dice(seed) {
  let state = Math.imul(seed, 2654435761) >>> 0;
  const random = () => { state = state + 0x6D2B79F5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  return { random, pick: list => list[Math.floor(random() * list.length)] };
}
const THIRTY = 30_000, { kinds, converted } = await openPage();
// (By the larger programs, which read all their far textures from one: far-atlas.ts.)
kinds['five converted meshes'] = () => converted(5);
/** A page an hour into its day: every kind of form has been on show, so each general program is there. */
async function warm(options = {}) {
  let bends = false;
  const page = await openPage({ bends: () => bends, ...options });
  page.change().run(THIRTY); bends = true;
  for (const name of ['a ball', 'twenty shapes (the larger programs)', 'a ball bent by a lattice']) page.change({ groups: [kinds[name]()] }).run(THIRTY);
  page.change({ groups: [] }).run(THIRTY); page.builtInFrames; page.late = 0;
  return page;
}
/** The display's programs left on the card. (Not those with no name, made while it was gone.) */
const left = page => [...page.card.programs].map(({ name }) => name).filter(name => name !== 'other' && name !== '?');
const row = (page, count, turn = 0) => page.drawn(Array.from({ length: count }, (_, i) => page.sdf((i + turn) % 2 ? 'sphere' : 'cube', { position: [i * .3, 0, 0], operation: i && (turn >> i) % 2 ? 'subtract' : 'union' })), { roomy: true });

// three.js makes one copy of a program for the canvas and another for a render target, and a frame goes to the one or the
// other by the soft shade, the shadows, its resolution, Matrix and Analysis. The first build told by the frame before
// where a frame would go: Matrix opened on a cube just made built that cube's own program inside the frame, and one
// random walk in ten met it somewhere. (Wrong versions seen to fail here: that one; `straight` that forgets the shadows, or
// the resolution; a frame that goes straight to the canvas while the shadows' program is still on its way; a form's own
// copy for the other place never asked for.)
test('no frame builds a program of the display once each kind of form has been seen, whatever is switched on or off; and then the page comes to rest', async () => {
  let frames = 0, drawn = 0;
  for (let seed = 1; seed <= 24; seed++) {
    const { random, pick } = dice(seed), linkMs = 5 + 200 * random(), drawMs = 10 + 200 * random(), names = Object.keys(kinds), steps = [];
    const page = await warm({ linkMs, drawMs, parallel: random() < .5, level: pick([0, 1, 2]), occlusionMoving: random() < .5 });
    for (let step = 0; step < 14; step++) {
      const what = pick(['groups', 'groups', 'groups', 'moving', 'flat', 'occlusion', 'shadows', 'hidden', 'held', 'wait']);
      if (what === 'groups') { const chosen = Array.from({ length: pick([1, 1, 2]) }, () => pick(names)); steps.push(chosen.join(' and ')); page.change({ groups: chosen.map(name => kinds[name]()) }); }
      else if (what !== 'wait') { page.change({ [what]: !page[what] }); steps.push(`${what}: ${page[what]}`); }
      const from = page.frames; page.run(pick([30, 100, 300, 1000, 4000])); if (page.last.of) drawn += page.frames - from;
      assert.deepEqual(page.builtInFrames, [], `walk ${seed}: ${steps.join(', ')}`);
    }
    page.change({ moving: false, hidden: false, held: false }).run(60_000);
    assert.deepEqual(page.builtInFrames, [], `walk ${seed}, at its end: ${steps.join(', ')}`);
    // (`timed`: no program waits any more, also none that was put off while a hand held the page.)
    assert.deepEqual([page.waiting, page.dirty, page.last.own, page.preview.timed], [0, false, page.last.of, true], `walk ${seed} at rest: ${steps.join(', ')}`);
    // (One step at a time: no frame waits for longer than one takes.)
    assert.ok(page.late <= Math.max(linkMs, drawMs) + 1, `walk ${seed}: a frame waited ${page.late} ms`);
    frames += page.frames; page.dispose(); assert.deepEqual([page.waiting, left(page)], [0, []], 'put away');
  }
  assert.ok(drawn > 3000, `${drawn} frames of forms, ${frames} in all`);
});

test('the first frame of a new form with Matrix\'s or Analysis\'s colours, or without soft shade and shadows, finds its program', async () => {
  for (const change of [{ flat: true }, { occlusion: false, shadows: false }]) for (const rest of [0, 300, 900, 5000]) {
    const page = await openPage({ linkMs: 20, drawMs: 100 }), back = Object.fromEntries(Object.keys(change).map(name => [name, page[name]]));
    page.change().run(THIRTY); page.change({ groups: [kinds['five shapes, cut and kept']()] }).run(rest); page.builtInFrames;
    page.change(change).run(3000); assert.deepEqual(page.builtInFrames, [], `${JSON.stringify(change)} after ${rest} ms`); assert.deepEqual(page.last.drew, ['own'], 'and is drawn by its own');
    page.change(back).run(3000); assert.deepEqual(page.builtInFrames, [], `and back`); page.dispose();
  }
});

// With the soft shade off a frame goes straight to the canvas, unless there are shadows; and their program may still be on
// its way. Such a frame goes into its target all the same, without them, or it and the next would ask for two copies.
test('with the soft shade off the shadows are drawn, and a frame that waits for their program goes where the next will', async () => {
  for (const parallel of [true, false]) for (let at = 0; at <= 1600; at += 80) {
    const page = await openPage({ linkMs: 60, drawMs: 100, parallel }); page.change({ occlusion: false }).run(at); page.builtInFrames;
    page.change({ groups: [kinds['a ball']()] }).run(THIRTY);
    // (The first frame builds the general colour, where the building ahead had not come so far.)
    const inside = page.builtInFrames.filter(what => what.startsWith('link')); assert.ok(inside.length === 0 || inside.length === 1 && inside[0] === 'link general', `after ${at} ms: ${inside}`);
    page.change({ moving: true }).run(300); page.change({ moving: false }).run(THIRTY);
    assert.deepEqual([page.last.drew.sort(), page.last.mode, page.builtInFrames, page.waiting], [['own', 'own DEPTH_PASS', 'own SHADOW_PASS'], 'none', [], 0], `after ${at} ms`); page.dispose();
  }
});

// A form drawn by a general program can take five times as long as by its own (sdf-raymarch.ts slower). Auto keeps what it
// learns, so it must not take that for the form's weight; and a form that really is too heavy must not go on at full
// resolution for as long as it is turned: 423 frames did, one every 60 ms, where today's page lowered it at the thirteenth.
// It is learned from while it is drawn so where even a fifth of that is too much, and else once its own programs have come.
test('a form turned as soon as it is made: Auto lowers its resolution where its own programs would be too slow as well, and not where only the ones that stand in are', async () => {
  const turned = async (own, by, { form = 'a ball', occlusionMoving = false, turns = 7000 } = {}) => {
    // (`by`: how many times as long by the general programs, its colour with the rest, and the rest alone.)
    const standsIn = page => page.drew.some(name => name.startsWith('general')), page = await openPage({ linkMs: 20, drawMs: 100, occlusionMoving, bends: () => true,
      frameMs: last => last.of ? (last.own < last.of ? by[0] : standsIn(last) ? by[1] : 1) * own * last.scale ** 2 : 0 });
    page.change().run(THIRTY); page.change({ groups: [kinds[form]()], moving: true }).run(1900);
    const told = () => [page.motion.level, page.ambientOcclusion.tracesMoving], early = told(), stoodIn = standsIn(page.last); page.run(turns); const late = told();
    page.change({ moving: false }).run(THIRTY); page.change({ moving: true }).run(6000); const after = told(); page.dispose();
    assert.ok(stoodIn); return { early, late, after };
  };
  assert.deepEqual(await turned(14, [5, 3.5]), { early: [0, true], late: [0, true], after: [0, true] }, 'in time by its own, late by the other');
  for (const [own, by, early] of [[34, [5, 3.5], 0], [34, [2, 1.6], 0], [80, [5, 3.5], 1]]) {
    const heavy = await turned(own, by); assert.deepEqual([heavy.early[0], heavy.late[0], heavy.after[0]], [early, own > 40 ? 2 : 1, own > 40 ? 2 : 1], `${own} ms by its own, ${by} times that by the other: ${JSON.stringify(heavy)}`);
  }
  // A bent one's soft shade is by the general programs for as long as it is turned: it counts for less, not for nothing.
  assert.deepEqual((await turned(14, [2.5, 1.6], { form: 'a ball bent by a lattice', occlusionMoving: true })).late, [0, true]);
  assert.equal((await turned(34, [1.5, 1.2], { form: 'a ball bent by a lattice', occlusionMoving: true })).late[0], 1);
  // The soft shade while moving is on trial at each resolution, and given up for the session where it comes too slowly:
  // one that keeps up by its own programs is still on trial until they come.
  assert.deepEqual((await turned(14, [5, 3.5], { occlusionMoving: true })).after, [0, true]);
  // (A second a frame, and a step of a program's building comes only after one.)
  assert.deepEqual((await turned(200, [5, 3.5], { occlusionMoving: true, turns: 20_000 })).late, [2, false], 'too slow at the lowest too');
});

// (A browser that draws on the processor takes 14 s over a frame that the general program draws of a form in a Lattice, and
// 1 to 3 s with its own. Where it says so, each is built in its frame, below; one that does not say goes this way.
// Wrong version seen to fail here: the queue not told which program makes the frames faster.)
test('on a card that takes seconds over what the stand-in draws, a new form has its own colour before what its frames lack; on others after', async () => {
  const built = async (general, own) => {
    const page = await openPage({ linkMs: 200, drawMs: 100, parallel: false, frameMs: last => !last.of ? 0 : last.own < last.of ? general : own });
    page.change().run(THIRTY); page.card.log.length = 0;
    page.change({ groups: [kinds['a ball bent by a lattice']()] });
    let frames = 0; const from = page.clock.now;
    while (page.last.own < 1 && page.clock.now - from < 200_000) { page.run(16); if (page.last.of) frames = page.frames; }
    assert.equal(page.last.own, 1, 'its own is there');
    return { links: page.card.log.filter(({ what, stage, name }) => what === 'link' && stage === 'between frames' && name !== 'other').map(({ name }) => name), after: page.clock.now - from };
  };
  const slow = await built(14_000, 2000), usual = await built(12, 6);
  assert.equal(slow.links[0], 'own bent');
  assert.deepEqual(usual.links.slice(0, 5), ['general bent DEPTH_PASS', 'general bent SETUP_PASS', 'general bent TRACE_PASS', 'general bent SHADOW_PASS', 'general bent PICK_PASS']);
  // (Its first frame, and one more at the most while its own is on its way.)
  assert.ok(slow.after < 3 * 14_000, `after ${slow.after} ms`);
});

// Where the browser draws without a graphics card, each program is built in the frame that first draws with it, and a form's
// own from its first (display-programs.test.mjs): over many frames, with cards that are reset, and programs that do not link.
// (Wrong versions seen to fail here: every form drawn first by the general program; a program built that the frame does not
// draw with; one asked for as the card was gone written down as one that does not link. One is built that a frame may not
// draw with, and none of these frames is of that kind: a form's plain colour, where Matrix, a gradient or a render's data
// are drawn in its place.)
test('without a graphics card every frame draws with each form\'s own programs, builds no others, and nothing is built between frames', async () => {
  let drawn = 0, built = 0, resets = 0, meanwhile = 0; const names = Object.keys(kinds); warned.length = 0;
  for (let seed = 1; seed <= 16; seed++) {
    const { random, pick } = dice(seed), steps = [], page = await openPage({ named: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)', linkMs: 5 + 200 * random(), drawMs: 0, parallel: random() < .5, level: pick([0, 1, 2]), occlusionMoving: random() < .5, bends: () => true });
    const look = () => {
      const log = page.card.log.splice(0).filter(({ name }) => name !== 'other'), links = log.filter(({ what }) => what === 'link'), first = log.filter(({ what }) => what === 'first draw');
      assert.deepEqual(log.filter(({ stage }) => stage !== 'frame'), [], `walk ${seed}: ${steps.join(', ')}`);
      assert.ok(links.every(({ name }) => name.startsWith('own') || name === 'bend'), `walk ${seed}: ${links.map(({ name }) => name)} after ${steps.join(', ')}`);
      // (A picture of a group drawn into both of a frame's kinds of target is drawn first in each.)
      assert.ok(first.length >= links.length, `walk ${seed}: ${links.length} built, ${first.length} drawn with, after ${steps.join(', ')}`); built += links.length;
      if (page.last.of) { drawn++; assert.ok(page.last.own === page.last.of && page.last.drew.every(name => name.startsWith('own') || name === 'bend'), `walk ${seed}: ${JSON.stringify(page.last)} after ${steps.join(', ')}`); }
      assert.deepEqual([page.preview.settled, page.preview.timed, page.preview.slower], [true, true, 1]);
    };
    for (let step = 0; step < 20; step++) {
      const what = pick(['groups', 'groups', 'groups', 'moving', 'flat', 'occlusion', 'shadows', 'reset', 'held', 'wait']);
      if (what === 'groups') { const chosen = Array.from({ length: pick([1, 1, 2]) }, () => pick(names)); steps.push(chosen.join(' and ')); page.change({ groups: chosen.map(name => kinds[name]()) }); }
      // (Half of the time another form comes while the card is gone.)
      else if (what === 'reset') {
        const form = random() < .5 ? pick(names) : null; steps.push(form ? `reset, and ${form} meanwhile` : what); resets++; if (form) meanwhile++;
        page.card.lose(); page.change(form ? { groups: [kinds[form]()] } : {}).run(pick([0, 20, 300])); page.card.log.length = 0; page.card.restore();
      }
      else if (what !== 'wait') { page.change({ [what]: !page[what] }); steps.push(`${what}: ${page[what]}`); }
      const from = page.frames; page.run(pick([20, 100, 1000])); if (page.frames > from) look(); else page.card.log.length = 0;
    }
    page.change({ moving: false, held: false }).run(60_000); look(); assert.deepEqual([page.waiting, page.dirty], [0, false], `walk ${seed} at rest`);
    page.dispose(); assert.deepEqual([page.waiting, left(page)], [0, []], 'put away');
  }
  assert.deepEqual(warned, []); assert.ok(drawn > 200 && built > 300 && resets > 15 && meanwhile > 5, `${drawn} looks at forms, ${built} programs, ${resets} resets, ${meanwhile} of them with another form`);
});

// Programs that no form is drawn with are let go of by three.js, and what the page keeps of each holds on to its whole
// text: 660 of them after 150 changes to the scene, some 230 MB of a tab's memory after 300, where the page before had 21.
test('of programs let go of the page keeps nothing', async () => {
  setFlagsFromString('--expose-gc'); const collect = runInNewContext('gc');
  const page = await openPage({ linkMs: 5, drawMs: 20 }), seen = new Map(), { programs } = page.renderer.info; page.change().run(THIRTY);
  const watch = () => { for (const program of page.renderer.info.programs) if (!seen.has(program.id)) seen.set(program.id, new WeakRef(program)); };
  for (let turn = 0; turn < 40; turn++) { page.change({ groups: [row(page, 3 + turn % 4, turn)] }).run(2500); watch(); page.card.log.length = 0; }
  page.change({ groups: [] }).run(THIRTY); watch();
  // (Collected between turns of the event loop: what a turn has read by its reference is kept to its end.)
  for (let i = 0; i < 4; i++) { await new Promise(done => setImmediate(done)); collect(); }
  const kept = [...seen.values()].filter(ref => ref.deref()).length, living = programs.length;
  assert.ok(seen.size > 100, `${seen.size} programs made`); assert.ok(kept <= living + 6, `${kept} of ${seen.size} still held, with ${living} in use`);
  assert.ok(page.card.programs.size <= living, 'and none on the card'); page.dispose();
});

// Nor of a form that is gone: what a box tells as it is drawn was first made with the box, in the frame of its first form,
// and held on to that form and its textures (some 20 MB for a Cage at Extra fine) until the page was closed.
test('of a deleted form the display keeps nothing, the first that a box drew as little as any other', async () => {
  setFlagsFromString('--expose-gc'); const collect = runInNewContext('gc');
  const page = await openPage({ linkMs: 5, drawMs: 20 }), seen = [];
  const draw = (...counts) => { const groups = counts.map((count, i) => row(page, count, i)); seen.push(...groups.map(group => new WeakRef(group))); page.change({ groups }).run(2500); };
  page.change().run(THIRTY); draw(3, 4); draw(5, 6); page.change({ groups: [row(page, 2, 9), row(page, 2, 8)] }).run(THIRTY); page.card.log.length = 0;
  for (let i = 0; i < 4; i++) { await new Promise(done => setImmediate(done)); collect(); }
  assert.deepEqual(seen.map(ref => !!ref.deref()), [false, false, false, false]); page.dispose();
});

// A box keeps the programs of the last few forms it drew, and two boxes with alike forms wait for one program, by its name:
// the first one's. That one can let go of it, a few changes on, in the middle of a step of its building, while the other
// still waits for it: what the step goes on to build is then nobody's, and nobody lets go of it. (Wrong version seen to fail
// here, with two forms: the queue handing the old step back.)
test('a form whose program is let go of while it is being built is drawn by a new one, and none stays behind', async () => {
  const judged = [0, 0];
  for (const twins of [0, 1]) for (const linkMs of [60, 300, 900]) for (let passing = 5; passing <= 8; passing++) {
    const page = await openPage({ linkMs, drawMs: 50 }), forms = first => [first, ...twins ? [row(page, 3)] : []]; page.change().run(THIRTY); page.card.log.length = 0;
    const links = () => page.card.log.filter(({ what, name }) => what === 'link' && name === 'own').length;
    page.change({ groups: forms(row(page, 3)) }); for (let waited = 0; waited < 3000 && !links(); waited += 10) page.run(10);
    for (let turn = 1; turn <= passing; turn++) page.change({ groups: forms(row(page, 3 + turn % 3, turn)) }).run(17);
    if (links() === 1) judged[twins]++;
    page.change({ groups: forms(row(page, 3)) }).run(THIRTY); page.change({ moving: true }).run(300); page.change({ moving: false }).run(THIRTY);
    assert.deepEqual([page.builtInFrames, page.last.own, page.waiting, page.last.drew.every(name => name.startsWith('own'))], [[], 1 + twins, 0, true]);
    page.dispose(); assert.deepEqual(left(page), [], `${twins ? 'two forms' : 'one form'}, ${linkMs} ms, ${passing} others in between`);
  }
  assert.ok(judged.every(count => count >= 8), `${judged} with the first step still under way`);
});

// A card can fall over a program, and Chrome restores it a second later. Over an empty scene the page would ask for the same
// one again, each time: 40 resets in two minutes, and after a few Chrome takes WebGL from the page altogether.
test('a card that falls over a program built ahead is not asked for it again, and draws what comes with what it has', async () => {
  const page = await openPage({ linkMs: 20, drawMs: 200 }); let falls = 0, seen = 0, fragile = true; page.change();
  for (let second = 0; second < 120; second++) {
    page.run(1000);
    if (fragile && !page.card.lost && page.card.log.slice(seen).some(({ what, name }) => what === 'first draw' && name === 'general SHADOW_PASS')) { falls++; page.card.lose(); page.run(1000); page.card.restore(); }
    seen = page.card.log.length;
  }
  assert.equal(falls, 1); assert.equal(page.waiting, 0);
  // (It was the driver's bad moment: the next form is drawn as any, its programs built between frames but for the first.)
  fragile = false; page.builtInFrames; page.change({ groups: [kinds['a ball']()] }).run(20_000);
  assert.deepEqual(page.builtInFrames, ['link general', 'waited general', 'first draw general']); assert.deepEqual([page.last.own, page.last.mode, page.last.done, page.waiting], [1, 'traced', true, 0]); page.dispose();
});

// The first to hear of a reset can be whoever asks whether a program linked: "no", then, for every one. The first build
// wrote it down as one that does not link here, and never tried it again (9 of 101 moments).
test('a reset at any moment of the building ahead costs no form its soft shade, its shadows or its own programs, and nothing is said not to link', async () => {
  const ends = new Map(); warned.length = 0;
  for (const [how, away] of [['a second', 1000], ['at once', 0]]) for (let at = 0; at <= 2000; at += 40) {
    const page = await openPage({ linkMs: 30, drawMs: 100 }); page.change().run(at);
    page.card.lose(); page.run(away); page.card.restore(); page.run(40_000); page.change({ groups: [kinds['a ball']()] }).run(12_000);
    // (Turned a little: the view is not drawn again merely because its own soft shade's program has come.)
    page.change({ moving: true }).run(300); page.change({ moving: false }).run(12_000);
    const { own, mode, done, drew } = page.last, end = JSON.stringify([own, mode, done, drew.length > 0 && drew.every(name => name.startsWith('own')), page.waiting]);
    ends.set(end, [...ends.get(end) ?? [], `${at} ms, back ${how}`]); page.dispose();
  }
  assert.deepEqual([...ends.keys()], [JSON.stringify([1, 'traced', true, true, 0])], JSON.stringify([...ends.values()].map(list => list.slice(0, 5))));
  assert.deepEqual(warned, []);
});

// Where the general program for a picture does not link, the form's own, a tenth of its length, still may.
test('a form whose soft shade or shadows the general program cannot draw here has them from its own', async () => {
  for (const [fails, mode] of [['general SHADOW_PASS', 'traced'], ['general TRACE_PASS', 'traced'], ['general DEPTH_PASS', 'traced']]) {
    const page = await openPage({ linkMs: 20, drawMs: 50, links: name => name !== fails }); page.change().run(THIRTY); page.change({ groups: [kinds['a ball']()] }).run(THIRTY);
    const drew = page.card.log.filter(({ what, name }) => what === 'first draw' && name.startsWith('own')).map(({ name }) => name);
    assert.ok(drew.includes(fails.replace('general', 'own')), fails); assert.deepEqual([page.last.mode, page.last.done, page.waiting], [mode, true, 0], fails); page.dispose();
  }
});

// What the page itself hands these modules (src/main.ts, the lines cut out and run): the loop above does the same.
test('the page tells the display where each frame goes, whether it is quiet or held, and hands its pace on', () => {
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const lines = /( +const flat = !renderMode\.active && .+\n +const straight = .+\n)/.exec(source)?.[1]; assert.ok(lines, 'main.ts holds the two lines');
  assert.match(source, /raymarch\.show\(previewed, [^;]+, straight\);/); assert.ok(source.indexOf(lines) < source.indexOf('raymarch.show(previewed'));
  const goes = ({ render = false, still = true, analysis = false, matrix = false, scale = 1, shadows = false, occlusion = false } = {}) => new Function('renderMode', 'surfaceAnalysis', 'matrixPreview', 'ambientOcclusion', 'motionFrame', 'light', 'view', 'still', `${lines} return straight;`)(
    { active: render }, { enabled: analysis }, { shading: () => matrix ? {} : null }, { straight: (scale, flat, casting) => scale >= 1 && (flat || !occlusion && !casting()) }, { scale }, { shadow: () => shadows ? {} : null }, {}, still);
  assert.deepEqual([goes(), goes({ occlusion: true }), goes({ shadows: true }), goes({ scale: .5 })], [true, false, false, false]);
  for (const flat of [{ analysis: true }, { matrix: true }]) assert.deepEqual([goes({ ...flat, occlusion: true, shadows: true }), goes({ ...flat, scale: .7 }), goes({ ...flat, render: true, still: false, occlusion: true })], [true, false, false]);
  assert.deepEqual([goes({ render: true }), goes({ render: true, still: false })], [false, true], 'a render at rest goes into its own targets');
  const asked = /quiet: (\(\) => .+),\n +held: (\(\) => .+) \}\);/.exec(source); assert.ok(asked, 'and these');
  const now = { hand: false, moved: false, gesture: false, slider: false, tool: false }, scope = ['pointerHeld', 'performance', 'lastMoved', 'QUIET_MS', 'hasActiveGesture', 'sliderDragging', 'placementActive'];
  const [quiet, held] = asked.slice(1).map(text => new Function(...scope, `return ${text};`)(() => now.hand, { now: () => 1000 }, { valueOf: () => now.moved ? 900 : 0 }, 250, () => now.gesture, () => now.slider, () => now.tool));
  assert.deepEqual([quiet(), held()], [true, false]);
  for (const [what, holds] of [['hand', true], ['moved', false], ['gesture', false], ['slider', false], ['tool', true]]) { now[what] = true; assert.deepEqual([quiet(), held()], [false, holds], what); now[what] = false; }
  assert.match(source, /ready: what => raymarch\.ready\(what\), timed: \(\) => raymarch\.timed, slower: \(\) => raymarch\.slower \}/);
});
