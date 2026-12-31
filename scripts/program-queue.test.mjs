import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
import { standInTimer } from './display-sources.mjs';

// The display's shader programs, built one at a time between frames (src/program-queue.ts). A stand-in for the graphics
// card takes each thing it is handed in turn and so long over it, and holds up whoever asks for an answer before it has
// got there, as a real one does: nothing may be handed to it, or asked of it, while it is still at work.

const { createProgramQueue, BEHIND_MS, MARK_MS, REST_MS, STEP_MS, WAIT_MS } = await load('program-queue');

/** A card that takes `ms` over whatever it is handed next (`work`), beside a page's clock; `lost`: its context is. */
function card(timer) {
  const gl = { SYNC_GPU_COMMANDS_COMPLETE: 1, SYNC_STATUS: 2, SIGNALED: 3, lost: false, free: 0, kept: 0,
    /** Hands it something that takes `ms`. */
    work(ms) { gl.free = Math.max(gl.free, timer.now()) + ms; },
    fenceSync() { gl.kept++; return { at: Math.max(gl.free, timer.now()) }; }, deleteSync() { gl.kept--; }, flush() {}, isContextLost: () => gl.lost,
    getSyncParameter: sync => sync.at <= timer.now() ? gl.SIGNALED : 0 };
  return gl;
}

function queueWith({ quiet = () => true, held } = {}) {
  const timer = standInTimer(), gl = card(timer), told = [], queue = createProgramQueue({ gl: () => gl, later: timer.later, now: timer.now, quiet, held });
  const idle = what => assert.ok(gl.free <= timer.now(), `${what} while the card was still at work`), at = (what, name) => told.push([what, name, timer.now()]);
  /** A program that takes the driver `builds` ms, and `draws` ms at its first draw into each of its targets. */
  const job = (name, turn = 0, { builds = 100, draws = [100], links = true, patience = Infinity, rest, quickens, more = {} } = {}) => ({ name, turn, patience, rest, quickens,
    build() { idle(`${name}: handed over`); at('build', name); gl.work(builds); },
    linked() { idle(`${name}: asked whether it linked`); return links; },
    draws: draws.map((ms, i) => () => { idle(`${name}: drawn`); at(`draw${i || ''}`, name); gl.work(ms); }),
    done(built) { idle(`${name}: said to be built`); at(built ? 'done' : 'failed', name); }, ...more });
  return { timer, gl, queue, told, job, words: () => told.map(([what, name]) => `${what} ${name}`), when: (what, name) => told.find(entry => entry[0] === what && entry[1] === name)?.[2] };
}
const all = names => names.flatMap(name => ['build', 'draw', 'done'].map(what => `${what} ${name}`));

test('programs are built one at a time, by their turn and then as they were asked for, and each is done only once its first draws are', () => {
  const { timer, gl, queue, job, words, when } = queueWith();
  queue.add(job('a picture', 3)); queue.add(job('the colour', 2, { draws: [100, 60] })); queue.add(job('another picture', 3)); queue.add(job('what a frame lacks', 0)); queue.add(job('a picture', 3));
  assert.deepEqual(queue.jobs.map(each => each.name), ['what a frame lacks', 'the colour', 'a picture', 'another picture'], 'one of a name is asked for once');
  timer.pass();
  assert.deepEqual(words(), [...all(['what a frame lacks']), 'build the colour', 'draw the colour', 'draw1 the colour', 'done the colour', ...all(['a picture', 'another picture'])]);
  // (Between one step and the next: the frames asked for meanwhile are drawn.)
  for (const [before, after, name] of [['build', 'draw', 'the colour'], ['draw', 'draw1', 'the colour']]) assert.ok(when(after, name) - when(before, name) >= 100 + REST_MS, `${before}, ${after}`);
  assert.ok(when('build', 'the colour') - when('done', 'what a frame lacks') >= REST_MS);
  assert.equal(gl.kept, 0, 'no mark is left with the card');
});

test('a step that took no time is followed at once by the next', () => {
  const { timer, queue, job, when } = queueWith();
  queue.add(job('one', 0, { builds: 5, draws: [100, 0, 0] }));
  timer.pass();
  assert.ok(when('draw', 'one') - when('build', 'one') < REST_MS && when('done', 'one') - when('draw1', 'one') < REST_MS);
});

test('nothing is handed to a card that still has frames to draw, and a program with nothing to draw is done once it has linked', () => {
  const { timer, gl, queue, job, words, when } = queueWith();
  gl.work(500);
  queue.add(job('not drawn', 0, { draws: [] }));
  timer.pass();
  assert.deepEqual(words(), ['build not drawn', 'done not drawn']);
  assert.ok(when('build', 'not drawn') >= 500 && when('build', 'not drawn') < 500 + 2 * STEP_MS + WAIT_MS, 'soon after the last frame');
});

test('where the browser tells when the driver is done, its word is waited for before the program is asked anything', () => {
  let done = false, asked = 0;
  const { timer, queue, job, words } = queueWith();
  queue.add(job('one', 0, { more: { finished: () => { asked++; return done; }, linked() { assert.ok(done, 'asked too soon'); return true; } } }));
  timer.pass({ ms: 2000 });
  assert.deepEqual(words(), ['build one']); assert.ok(asked > 10);
  done = true; timer.pass();
  assert.deepEqual(words(), all(['one']));
});

test('while something moves no step is begun, of a program on its way neither, but for one whose patience is over', () => {
  let moving = true;
  const { timer, queue, job, words, when } = queueWith({ quiet: () => !moving });
  queue.add(job('missed', 0, { patience: 2000 })); queue.add(job('can wait', 1, { draws: [100, 100] }));
  timer.pass({ ms: 1900 }); assert.deepEqual(words(), []);
  timer.pass({ ms: 8000 }); assert.deepEqual(words(), all(['missed'])); assert.ok(when('build', 'missed') >= 2000);
  moving = false; timer.pass({ ms: 250 }); assert.deepEqual(words().slice(3), ['build can wait', 'draw can wait']);
  moving = true; timer.pass({ ms: 5000 }); assert.deepEqual(words().slice(5), [], 'its second draw waits');
  moving = false; timer.pass(); assert.deepEqual(words().slice(5), ['draw1 can wait', 'done can wait']);
});

test('one asked for now goes ahead of the steps still to come of one that could wait', () => {
  let moving = false;
  const { timer, queue, job, words } = queueWith({ quiet: () => !moving });
  queue.add(job('ahead', 5, { draws: [100, 100] }));
  timer.pass({ ms: 150 }); assert.deepEqual(words(), ['build ahead']);
  queue.add(job('the colour', 2)); timer.pass();
  assert.deepEqual(words(), ['build ahead', ...all(['the colour']), 'draw ahead', 'draw1 ahead', 'done ahead']);
  // (Also while something moves, which the first would wait for to be over.)
  queue.add(job('ahead too', 5, { draws: [100, 100] })); timer.pass({ ms: 150 }); moving = true;
  queue.add(job('missed', 0, { patience: 2000 })); timer.pass({ ms: 8000 });
  assert.deepEqual(words().slice(7), ['build ahead too', ...all(['missed'])]);
});

// (A browser without a graphics card takes 14 s over a frame that the general program draws of a bent form, and the form's
// own came last, after four others with such a frame between them: 79 s, found by a comparison of the display's pictures
// that gave up waiting. One that says so builds each program in its frame since: sdf-raymarch.ts, `between`.
// Wrong versions seen to fail here: one that goes first for its next step only; the time that a step itself takes counted
// as being behind; one that rests not let another by.)
test('where the card is far behind with its frames, a program that makes them faster goes first, with all its steps; not where only the building takes long', () => {
  const frames = 4 * BEHIND_MS, asked = (build, ...lags) => {
    const { timer, gl, queue, job, words } = queueWith(), lag = () => { gl.work(lags.length > 1 ? lags.shift() : lags[0]); };
    // (A frame drawn again whenever a program is there, as the page does.)
    const drawnAgain = made => ({ ...made, done(built) { made.done(built); lag(); } });
    lag();
    queue.add(drawnAgain(job('what a frame lacks', 0, { builds: build }))); queue.add(drawnAgain(job('something else it lacks', 0, { builds: build })));
    queue.add(drawnAgain(job('the colour', 2, { draws: [100, 60], rest: 250, quickens: true }))); queue.add(job('a picture', 3));
    timer.pass(); return words();
  };
  const colour = ['build the colour', 'draw the colour', 'draw1 the colour', 'done the colour'], lacked = all(['what a frame lacks', 'something else it lacks']);
  assert.deepEqual(asked(100, frames), [...colour, ...lacked, ...all(['a picture'])], 'far behind');
  assert.deepEqual(asked(100, BEHIND_MS - 2 * STEP_MS), [...lacked, ...colour, ...all(['a picture'])], 'a little behind');
  assert.deepEqual(asked(frames, 0), [...lacked, ...colour, ...all(['a picture'])], 'only the building takes long');
  // (Behind only once a program is there, and the frame with it.)
  assert.deepEqual(asked(100, 0, frames, 0), [...lacked.slice(0, 3), ...colour, ...lacked.slice(3), ...all(['a picture'])], 'behind later');
});

test('one that makes frames faster and is still to rest lets others by, and one asked for so later counts as well', () => {
  const { timer, gl, queue, job, words } = queueWith();
  gl.work(2 * BEHIND_MS);
  queue.add(job('what a frame lacks', 0)); queue.add(job('the colour', 2, { rest: 6 * BEHIND_MS, quickens: true })); queue.add(job('a picture', 3));
  timer.pass();
  assert.deepEqual(words(), all(['what a frame lacks', 'a picture', 'the colour']));
  const later = queueWith(); later.gl.work(2 * BEHIND_MS);
  later.queue.add(later.job('what a frame lacks', 0)); later.queue.add(later.job('the colour', 6)); later.queue.add(later.job('the colour', 2, { quickens: true }));
  later.timer.pass();
  assert.deepEqual(later.words(), all(['the colour', 'what a frame lacks']));
});

test('one that waits goes up where it is asked for sooner than before, with the patience it is asked for with now, and never down', () => {
  const { timer, queue, job, words, when } = queueWith({ quiet: () => false });
  const kept = job('its depth', 5, { patience: Infinity });
  queue.add(job('a pick', 1)); queue.add(kept); queue.add(job('another', 5));
  timer.pass({ ms: 5000 });
  queue.add(job('its depth', 0, { patience: 2000, more: { build() { assert.fail('the one that waits is that one'); } } }));
  assert.deepEqual(queue.jobs.map(each => each.name), ['its depth', 'a pick', 'another']); assert.equal(queue.find('its depth'), kept); assert.equal(kept.turn, 0);
  queue.add(job('its depth', 5)); assert.equal(kept.turn, 0); assert.equal(kept.patience, 2000);
  timer.pass({ ms: 20_000 });
  assert.deepEqual(words(), all(['its depth'])); assert.ok(when('build', 'its depth') >= 7000 - WAIT_MS, 'its patience is counted from when it was missed');
});

test('one that is to rest first is not begun before it has, and lets another go ahead of it meanwhile', () => {
  const { timer, queue, job, words, when } = queueWith();
  queue.add(job('a new shape\'s', 2, { rest: 250 })); queue.add(job('ahead', 5, { builds: 10, draws: [10] }));
  timer.pass();
  assert.equal(words()[0], 'build ahead'); assert.ok(when('build', 'a new shape\'s') >= 250);
});

test('one let go of is not built; let go of in the middle of a step, nothing more is asked of it or said, unless it is wanted again', () => {
  for (const again of ['no', 'found', 'asked for']) {
    // (Of a program thrown away the browser never says that the driver is done with it: it is not asked.)
    let thrown = false;
    const { timer, queue, job, words, when } = queueWith(), first = job('first', 0, { builds: 400, more: { finished: () => !thrown } });
    queue.add(first); queue.add(job('second', 1)); queue.add(job('third', 2));
    timer.pass({ ms: 200 }); assert.deepEqual(words(), ['build first']);
    queue.drop(each => each.name !== 'third'); thrown = again === 'no';
    assert.deepEqual(queue.jobs.map(each => each.name), ['third']);
    if (again === 'found') assert.equal(queue.find('first'), first); else if (again === 'asked for') queue.add(job('first', 0)); else assert.equal(queue.find('second'), undefined);
    timer.pass();
    assert.deepEqual(words(), ['build first', ...again === 'no' ? [] : ['draw first', 'done first'], ...all(['third'])], again);
    assert.ok(when('build', 'third') < 1000);
  }
});

// (A group's own programs go with their materials. One asked for again by the same name has new ones: the step under way
// with the first is of no use to it.)
test('one let go of for good in the middle of a step is built from the start where it is wanted again, and nothing is said of the first', () => {
  const { timer, gl, queue, job, words, told } = queueWith();
  queue.add(job('first', 0, { builds: 400 })); queue.add(job('second', 1)); timer.pass({ ms: 200 });
  queue.forget(each => each.name === 'first' || each.name === 'second');
  assert.equal(queue.find('first'), undefined); assert.equal(queue.jobs.length, 0);
  queue.add(job('first', 0)); assert.equal(queue.jobs.length, 1); timer.pass();
  assert.deepEqual(words(), ['build first', ...all(['first'])]); assert.ok(told[1][2] >= 400); assert.equal(gl.kept, 0);
  // (Let go of again meanwhile, as a group that comes and goes: `drop` after `forget` does not bring the first back.)
  queue.add(job('third', 0)); timer.pass({ ms: 60 }); queue.forget(() => true); queue.drop(() => true); assert.equal(queue.find('third'), undefined); timer.pass();
  assert.deepEqual(words().slice(4), ['build third']);
});

// (Wrong versions seen to fail here: one that looks 25 times a second for as long as a tool is out; one that sleeps
// through the patience of what a frame is missing, or of what is asked for while it sleeps; one that the next frame does
// not wake, or only where it would not have woken by itself.)
test('while a hand or a tool holds the page the queue sleeps: until the page is drawn again, or what a frame lacks has waited long enough', () => {
  let held = true, looks = 0;
  const { timer, queue, job, words, when } = queueWith({ quiet: () => { looks++; return !held; }, held: () => held });
  queue.add(job('can wait', 3)); queue.add(job('missed', 0, { patience: 2000 }));
  assert.equal(timer.pass({ ms: 60_000 }), 0, 'asleep'); assert.deepEqual(words(), all(['missed']));
  assert.ok(when('build', 'missed') >= 2000 && when('build', 'missed') < 2000 + 2 * WAIT_MS); assert.ok(looks > 0 && looks < 12, `${looks} looks in a minute`);
  queue.add(job('missed too', 0, { patience: 2000 })); timer.pass({ ms: 10_000 }); assert.deepEqual(words().slice(3), all(['missed too'])); assert.ok(when('build', 'missed too') >= 62_000);
  held = false; queue.look(); assert.equal(timer.pass(), 0); assert.deepEqual(words().slice(6), all(['can wait']));
  queue.look(); assert.equal(timer.pass({ most: 0 }), 0, 'and with nothing waiting nothing runs');
  // Let go of while it sleeps towards the end of a patience: looked at then, and not only at that end.
  held = true; queue.add(job('let go early', 0, { patience: 2000 })); timer.pass({ ms: 500 }); assert.equal(when('build', 'let go early'), undefined);
  held = false; queue.look(); const from = timer.now(); timer.pass(); assert.ok(when('build', 'let go early') - from <= WAIT_MS + 2 * STEP_MS, `${when('build', 'let go early') - from} ms`);
});

test('one that does not link is told so, and one that throws holds up none behind it', () => {
  const { timer, queue, job, words } = queueWith(), said = console.error, fails = () => { throw new Error('no memory'); };
  queue.add(job('too long', 0, { links: false }));
  queue.add(job('throws', 1, { more: { build: fails } })); queue.add(job('throws at its draw', 2, { more: { draws: [fails] } })); queue.add(job('throws when asked', 3, { more: { linked: fails } })); queue.add(job('sound', 4));
  let heard = 0; console.error = () => { heard++; };
  try { timer.pass(); } finally { console.error = said; }
  assert.deepEqual(words(), ['build too long', 'failed too long', 'failed throws', 'build throws at its draw', 'failed throws at its draw', 'build throws when asked', 'failed throws when asked', ...all(['sound'])]);
  assert.equal(heard, 3);
  // (What it tells throwing: the next is built all the same.)
  queue.add(job('tells', 0, { more: { done: fails } })); queue.add(job('after it', 1));
  console.error = () => { heard++; }; try { timer.pass(); } finally { console.error = said; }
  assert.deepEqual(words().slice(-5), ['build tells', 'draw tells', ...all(['after it'])]); assert.equal(heard, 4);
});

test('with the context lost nothing is asked of the card or said, what waited is let go of, and what is asked for after is built', () => {
  const { timer, gl, queue, job, words } = queueWith();
  queue.add(job('on its way', 0, { builds: 300 })); queue.add(job('waiting', 1));
  timer.pass({ ms: 100 }); assert.deepEqual(words(), ['build on its way']);
  gl.lost = true; gl.getSyncParameter = () => assert.fail('asked of a lost context'); timer.pass();
  assert.deepEqual(words(), ['build on its way']); assert.equal(queue.jobs.length, 0);
  gl.lost = false; gl.getSyncParameter = sync => sync.at <= timer.now() ? gl.SIGNALED : 0; queue.add(job('after', 0)); timer.pass();
  assert.deepEqual(words().slice(1), all(['after']));
});

// The browser tells the page of a reset a moment after it, and the first to hear of it can be whoever asks after a program:
// the answer is then "no" for every one, which says nothing of it. (Wrong versions seen to fail here: one that takes that
// answer for a program that does not link, which is then never tried again; one that waits on for the mark of a step the
// card has forgotten; one that remembers a fall where nothing was being built, or none.)
test('a reset card has nothing said of what waited or was on its way, whoever hears of it first, and that it fell over a step is remembered', () => {
  const lose = { 'told, at rest': ({ queue, gl }) => { queue.lose(); }, 'told, in the middle of a step': ({ timer, queue }) => { timer.pass({ ms: 60 }); queue.lose(); },
    'asked, as it is built': ({ timer, gl }) => { timer.pass({ ms: 60 }); gl.lost = true; gl.getSyncParameter = () => gl.SIGNALED; },
    'asked whether it linked': ({ timer, gl }) => { gl.dies = 'linked'; timer.pass({ ms: 160 }); }, 'asked, and it throws': ({ timer, gl }) => { gl.dies = 'throws'; timer.pass({ ms: 160 }); } };
  for (const [how, does] of Object.entries(lose)) {
    const all4 = queueWith(), { timer, gl, queue, job, words } = all4, said = console.error;
    const linked = () => { if (gl.dies) { gl.lost = true; if (gl.dies === 'throws') { gl.dies = ''; throw new Error('gone'); } gl.dies = ''; return false; } return true; };
    queue.add(job('one', 0, { more: { linked } })); queue.add(job('two', 1));
    console.error = () => {}; try { does(all4); timer.pass(); } finally { console.error = said; }
    assert.deepEqual(words().filter(word => /^(done|failed)/.test(word)), [], how); assert.equal(queue.jobs.length, 0, how); assert.equal(queue.find('one'), undefined);
    assert.equal(queue.fell, how !== 'told, at rest', how);
    gl.lost = false; gl.getSyncParameter = sync => sync.at <= timer.now() ? gl.SIGNALED : 0; const before = words().length;
    queue.add(job('one', 0)); timer.pass(); assert.deepEqual(words().slice(before), all(['one']), how);
  }
});

test('a mark that the card never reaches is waited for no longer than so long', () => {
  const { timer, gl, queue, job, words } = queueWith();
  gl.getSyncParameter = () => 0;
  queue.add(job('one', 0)); timer.pass({ ms: 10 * MARK_MS, most: Infinity });
  assert.deepEqual(words(), all(['one']));
});

test('nothing runs while nothing waits, and nothing after it is put away', () => {
  const { timer, queue, job } = queueWith();
  assert.equal(timer.pass(), 0);
  queue.add(job('one')); assert.equal(timer.pass(), 0, 'done, and no timer left');
  queue.add(job('two')); queue.add(job('three', 1)); timer.pass({ ms: 100 }); queue.dispose();
  assert.equal(timer.pass({ most: 0 }), 0, 'put away with one on its way'); assert.equal(queue.jobs.length, 0);
});

test('without marks (a browser that has none), each step is taken as done', () => {
  const timer = standInTimer(), told = [], queue = createProgramQueue({ gl: () => ({}), later: timer.later, now: timer.now, quiet: () => true });
  queue.add({ name: 'one', turn: 0, patience: 0, build: () => told.push('build'), linked: () => true, draws: [() => told.push('draw')], done: built => told.push(built) });
  timer.pass(); assert.deepEqual(told, ['build', 'draw', true]);
});
