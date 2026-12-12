import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Sharper while moving (src/moving-resolution.ts): the resolution while moving follows the graphics card's
// own time, between Auto's resolution (the floor) and full.
const { createMovingResolution, MOVING_STEPS, LOWER_ABOVE, RAISE_UNDER, RAISE_RUN, SLOWEST_PACE_MS, STALE_FRAMES, SLOW_FRAMES, DWELL_MS, TRIES, FULL_COSTS } = await load('moving-resolution');

const HZ60 = 1000 / 60, HZ165 = 1000 / 165;
// A controller that has seen the display's pace: a few frames at rest, one after another.
function paced(interval = HZ60, base = 0.5) {
  const resolution = createMovingResolution();
  let time = 0;
  for (let i = 0; i < 6; i++, time += interval) resolution.frame(time, false, base);
  return { resolution, time };
}
// Turning the view: `frames` moving frames at the display's pace, every other one timed at `cost(scale, i)` ms
// (i: the frame's number), its time arriving two frames later, as a query's does. Returns each frame's scale.
// `interval`: the time to the next frame, or a function of the frame's scale and number giving it.
function turn(state, frames, cost, { interval = HZ60, base = 0.5, timed = true } = {}) {
  const scales = [], waiting = [];
  for (let i = 0; i < frames; state.time += typeof interval === 'function' ? interval(scales.at(-1), i) : interval, i++) {
    while (waiting.length && waiting[0].due <= i) { const { ms, scale } = waiting.shift(); state.resolution.sample(ms, scale); }
    const scale = state.resolution.frame(state.time, true, base);
    if (timed && i % 2 === 0 && scale === scales.at(-1)) waiting.push({ due: i + 2, ms: cost(scale, i), scale });
    scales.push(scale);
  }
  return scales;
}
// A frame whose whole cost is pixels: `half` ms at half resolution.
const pixels = half => scale => half * (scale / 0.5) ** 2;
const changes = scales => scales.filter((scale, i) => i > 0 && scale !== scales[i - 1]).length;
// (A fixed sequence, the same every run.)
function noise(seed = 1) { let state = seed; return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; }; }

test('the display\'s frame is the budget: its pace as the frames show it, never taken for slower than 60 a second', () => {
  assert.equal(createMovingResolution().budget, null, 'none before any frames');
  assert.ok(Math.abs(paced(HZ60).resolution.budget - HZ60) < 1e-9);
  assert.ok(Math.abs(paced(HZ165).resolution.budget - HZ165) < 1e-9, 'a 165 Hz screen has 6 ms');
  assert.ok(Math.abs(paced(33.3).resolution.budget - SLOWEST_PACE_MS) < 1e-9, 'frames that come slowly are not a slow display');
  // Frames that miss the display's pace now and then do not lengthen it; one odd short interval does not shorten it.
  const { resolution } = paced(HZ60);
  let time = 1000;
  for (const interval of [HZ60, 33.3, 33.3, 50, HZ60, 3, HZ60, HZ60, 33.3]) resolution.frame(time += interval, true, 0.5);
  assert.ok(Math.abs(resolution.budget - HZ60) < 1e-9);
});

test('without the card\'s time it is exactly Auto\'s resolution', () => {
  // No timing at all, however long the view turns.
  const untimed = paced();
  assert.deepEqual([...new Set(turn(untimed, 600, pixels(2), { timed: false }))], [0.5]);
  // Timed frames before the display's pace is known say nothing.
  const blind = createMovingResolution();
  for (let i = 0; i < 100; i++) blind.sample(1, 0.5);
  assert.equal(blind.scale, 0.5);
  // The timing going missing while raised: back to Auto's within STALE_FRAMES moving frames, and it stays there.
  const lost = paced();
  turn(lost, 400, pixels(2));
  assert.ok(lost.resolution.scale > 0.5);
  const after = turn(lost, STALE_FRAMES + 40, pixels(2), { timed: false });
  assert.equal(after[STALE_FRAMES], 0.5); assert.equal(after.at(-1), 0.5);
  // Broken readings are not readings.
  const broken = paced();
  for (let i = 0; i < 100; i++) { broken.resolution.sample(NaN, 0.5); broken.resolution.sample(-1, 0.5); }
  assert.equal(broken.resolution.scale, 0.5);
});

test('it rises a step only after a sustained run of frames with room for the next step', () => {
  const { resolution } = paced();
  // 5 ms at half resolution on a 60 Hz screen: 7.2 ms at 60% would be 43% of the frame.
  for (let i = 0; i < RAISE_RUN - 1; i++) resolution.sample(5, 0.5);
  assert.equal(resolution.scale, 0.5, 'not before the run is whole');
  // One frame without the room starts the run again.
  resolution.sample(0.7 * HZ60, 0.5);
  for (let i = 0; i < RAISE_RUN - 1; i++) resolution.sample(5, 0.5);
  assert.equal(resolution.scale, 0.5);
  resolution.sample(5, 0.5);
  assert.equal(resolution.scale, 0.6, 'one step, not more');
  // A frame timed at the step before, arriving late, says nothing about this one.
  for (let i = 0; i < 3 * RAISE_RUN; i++) resolution.sample(1, 0.5);
  assert.equal(resolution.scale, 0.6);
  // The room is judged at the next step: just under the mark rises, just over does not.
  const mark = at => RAISE_UNDER * HZ60 / (0.6 / 0.5) ** 2 * at;
  const under = paced().resolution, over = paced().resolution;
  for (let i = 0; i < 4 * RAISE_RUN; i++) { under.sample(mark(0.99), 0.5); over.sample(mark(1.01), 0.5); }
  assert.equal(under.scale, 0.6); assert.equal(over.scale, 0.5);
});

test('a light scene climbs step by step to where the frame still has room, and stays', () => {
  // 2 ms at half resolution: 8 ms at full, under half a 60 Hz frame.
  const light = paced(), scales = turn(light, 600, pixels(2));
  assert.equal(scales.at(-1), 1);
  assert.deepEqual([...new Set(scales)], [...MOVING_STEPS], 'every step on the way, in order');
  assert.equal(changes(scales), MOVING_STEPS.length - 1);
  // 5 ms at half: 9.8 ms at 70% (59% of the frame) leaves no room for 85% (14.5 ms).
  const middling = paced(), settled = turn(middling, 900, pixels(5));
  assert.equal(settled.at(-1), 0.7); assert.equal(changes(settled), 2);
  // 9.5 to 11 ms at half (a converted mesh on the Chromebook): as today.
  const heavy = paced();
  assert.deepEqual([...new Set(turn(heavy, 900, (scale, i) => pixels(i % 4 ? 9.5 : 11)(scale)))], [0.5]);
});

test('it drops at once when a frame comes close to filling the display\'s frame, to the step that fits', () => {
  const state = paced();
  turn(state, 600, pixels(2));
  assert.equal(state.resolution.scale, 1);
  // One frame a little over the mark: one step down, on that frame.
  state.resolution.sample(LOWER_ABOVE * HZ60 + 0.1, 1);
  assert.equal(state.resolution.scale, 0.85);
  // The scene far heavier (a second shape blended on): straight to the step whose frame fits.
  const far = paced();
  turn(far, 600, pixels(2));
  far.resolution.sample(30, 1);
  assert.equal(far.resolution.scale, 0.7, '30 ms at full, with its finer smoothing, is about 10 ms at 70%');
  // Heavier than any step can carry: Auto's resolution, and never below it.
  const worst = paced();
  turn(worst, 600, pixels(2));
  worst.resolution.sample(500, 1);
  assert.equal(worst.resolution.scale, 0.5);
  for (let i = 0; i < 50; i++) worst.resolution.sample(500, 0.5);
  assert.equal(worst.resolution.scale, 0.5);
});

test('it is never below Auto\'s resolution nor above full, whatever the frames cost', () => {
  const random = noise(7), state = paced();
  const scales = turn(state, 20000, scale => pixels(0.5 + 40 * random() ** 3)(scale));
  for (const scale of scales) assert.ok(MOVING_STEPS.includes(scale), String(scale));
  assert.equal(Math.min(...scales), 0.5); assert.ok(Math.max(...scales) <= 1);
  // Auto settled at three quarters: that is the floor, with the steps above it.
  const three = paced(HZ60, 0.75), climbed = turn(three, 600, pixels(1), { base: 0.75 });
  assert.deepEqual([...new Set(climbed)], [0.75, 0.85, 1]);
  three.resolution.sample(500, 1);
  assert.equal(three.resolution.scale, 0.75);
  // Auto at full resolution: nothing to do.
  const full = paced(HZ60, 1);
  assert.deepEqual([...new Set(turn(full, 200, pixels(1), { base: 1 }))], [1]);
});

test('a scene hovering at a threshold does not flicker between steps', () => {
  // About the mark for rising, a little under and a little over in turn: it stays where it is.
  const mark = RAISE_UNDER * HZ60 / (0.6 / 0.5) ** 2;
  const rising = paced();
  assert.equal(changes(turn(rising, 6000, (scale, i) => scale === 0.5 ? mark * (i % 6 ? 0.97 : 1.03) : 99)), 0);
  // A step that fits by the reckoning but in fact sits at the mark for dropping (its cost is more than
  // pixels), with noise: it is tried TRIES times, the second after a longer wait, and then left alone.
  const random = noise(3), dropping = paced();
  const cost = scale => scale === 0.5 ? 6 : LOWER_ABOVE * HZ60 * (0.97 + 0.06 * random());
  const scales = turn(dropping, 40000, cost);
  const flips = scales.flatMap((scale, i) => i > 0 && scale !== scales[i - 1] ? [i] : []);
  assert.ok(flips.length <= 2 * TRIES, `${flips.length} changes`);
  assert.equal(dropping.resolution.highest, 0.5);
  assert.ok(flips.every(i => i < 2000), 'all of them early');
  assert.ok(scales.filter(scale => scale === 0.5).length > 0.99 * scales.length, 'at the step that holds nearly all the time');
});

test('a step given up waits before the next try, is left alone after a second, and is tried afresh when the view is much lighter', () => {
  // 9 ms at half resolution: 60% should fit by its pixels (13 ms), but costs 14.5 ms.
  const failed = paced();
  for (let i = 0; i < RAISE_RUN; i++) failed.resolution.sample(9, 0.5);
  assert.equal(failed.resolution.scale, 0.6);
  failed.resolution.sample(14.5, 0.6);
  assert.equal(failed.resolution.scale, 0.5); assert.equal(failed.resolution.patience, 2 * RAISE_RUN);
  // No step up for DWELL_MS after a step down, however light the frames; then a run twice as long.
  const dwell = Math.ceil(DWELL_MS / HZ60);
  const waiting = turn(failed, dwell + 4 * RAISE_RUN - 6, () => 9);
  assert.deepEqual([...new Set(waiting)], [0.5]);
  const again = turn(failed, 40, scale => scale === 0.5 ? 9 : 14.5);
  assert.ok(again.includes(0.6), 'tried once more'); assert.equal(again.at(-1), 0.5, 'and given up again');
  assert.equal(failed.resolution.highest, 0.5);
  assert.equal(changes(turn(failed, 20000, scale => scale === 0.5 ? 9 : 14.5)), 0, 'not tried again while the view costs the same');
  // The view much lighter (zoomed out): a fresh start, as quick as at first, to where its frame has room.
  const lighter = turn(failed, 600, pixels(4));
  assert.equal(failed.resolution.patience, RAISE_RUN); assert.equal(failed.resolution.highest, 1);
  assert.equal(lighter.at(-1), 0.85, '4 ms at half is 11.6 ms at 85%; full would not fit');
  // Zoomed in after a long hold at full: down at once; light again, back up, but not within DWELL_MS.
  const zoomed = paced();
  turn(zoomed, 600, pixels(2));
  zoomed.resolution.sample(16, 1);
  assert.equal(zoomed.resolution.scale, 0.85);
  const back = turn(zoomed, dwell + 200, pixels(2));
  assert.deepEqual([...new Set(back.slice(0, dwell))], [0.85]); assert.equal(back.at(-1), 1);
});

test('full resolution is reckoned dearer than its pixels, so a view that fits only by its pixels is not tried there', () => {
  // 2.6 ms at half: 7.5 ms at 85%, and 10.4 ms at full by pixels alone, but 15 ms with its finer smoothing.
  const state = paced(), scales = turn(state, 40000, scale => scale === 1 ? 15 : pixels(2.6)(scale));
  assert.ok(2.6 * 4 <= RAISE_UNDER * HZ60 && 2.6 * 4 * FULL_COSTS > RAISE_UNDER * HZ60);
  assert.equal(Math.max(...scales), 0.85); assert.equal(changes(scales), 3);
});

// Frames of flat colours (Matrix's pieces, Analysis's zones): the owner's choice of 21 November 2026. A scene of
// them starts at FULL resolution while moving, as such frames were always drawn, and steps down only when frames
// come late; its level is its own, apart from Auto's.
const { flatMovingScale, flatSceneKey, createPageWork, FLAT_LONGEST_RUN, HELD_RUN, LIGHTER_RUN, OVER_NEEDED, OVER_OF, TRY_FIRST_MS, TRY_LONGEST_MS, TRY_TIMED_FIRST_MS } = await load('moving-resolution');
// Turning a view of flat colours: as `turn`, its frames flat ones. `cost(scale, i)`: what the scene takes on the
// card at that step; a step below full pays `composite` ms besides, for the pass that stretches it to the canvas
// (the page times that pass every eighteenth frame, and says). `climbs`: Sharper while moving is on and the card
// timed. `script`: the page's own script time in each frame, in ms (a number, or by the frame's number).
// `interval`: 'display' paces each frame by what it cost (the next refresh it is ready for).
function flatTurn(state, frames, cost, { interval = state.pace ?? HZ60, timed = true, climbs = true, script = 0, composite = 0, known = true, base = 0.5 } = {}) {
  const scales = [], waiting = [], pace = state.pace ?? HZ60;
  let scripted = 0;
  for (let i = 0; i < frames; i++) {
    while (waiting.length && waiting[0].due <= i) { const { ms, scale } = waiting.shift(); state.resolution.sample(ms, scale, true); }
    const scale = state.resolution.frame(state.time, true, base, { climbs, script: scripted });
    const ms = cost(scale, i) + (scale < 1 ? composite : 0);
    if (timed && i % 2 === 0 && scale === scales.at(-1)) waiting.push({ due: i + 2, ms, scale });
    if (timed && known && composite && scale < 1 && i % 18 === 3) state.resolution.composite(composite);
    scales.push(scale);
    scripted = typeof script === 'function' ? script(i) : script;
    state.time += interval === 'display' ? Math.max(1, Math.ceil((ms + scripted) / pace - 1e-9)) * pace : typeof interval === 'function' ? interval(scale, i) : interval;
  }
  return scales;
}
// The view at rest: its still frame a moment after the last moving one, then nothing for `ms`.
const rest = (state, ms = 600, flat = { climbs: true, script: 0 }) => { state.resolution.frame(state.time += 120, false, 0.5, flat); state.time += ms; };
const flatPaced = (interval = HZ60) => ({ ...paced(interval), pace: interval });
const flatPacedBudget = interval => { const state = flatPaced(interval); flatTurn(state, 2, () => 5); return state.resolution.budget; };
// A frame whose whole cost is its pixels: `full` ms at full resolution.
const scene = full => scale => full * scale * scale;
// Timed frames over the mark, one after another: as many as lower a flat scene's level (one alone does not).
const slowFrames = (resolution, ms = 16, scale = 1) => { for (let i = 0; i < OVER_NEEDED; i++) resolution.sample(ms, scale, true); };

// A session of work under Matrix, through the controller as main.ts calls it, on a 60 Hz display: turns of the
// view of one to four seconds, then strokes of the brush (one to three seconds) and dabs (50 to 200 ms), with rests
// between. What main.ts does is kept: every other moving frame is timed whole, its time back two frames later, but
// never a gesture's first frame, nor a step's first; the script time handed over is the frame loop's own (0.4 ms)
// and the page's work outside it since the frame before (a stroke's look-ups of the surface under the brush, which
// run between frames: `counted` false leaves them out, as before they were timed).
//  - `card(random, stroke)`: what the scene takes at full, in ms; a stroke's frames 1 to 3 ms more (its paint is
//    looped over per pixel). A gesture's first frame takes 15 to 30 ms more (what the rest left to do); a frame that takes a
//    check's answer 20 to 30 ms more (a texture goes to the card within the timed draw), once in a stroke and in
//    one turn out of three. A step below full pays 1.2 to 1.5 ms for the pass that stretches it.
//  - `lookups`: the share of a stroke's frames that look the surface up between frames, 8 to 18 ms each (a quick move).
//  - `burst`: once, half a minute in, three frames of a turn each held up 30 ms by something else (no page work).
// Returns each moving frame's scale and time, and the controller.
function matrixSession({ card, timer = true, climbs = true, counted = true, lookups = 0.4, burst = false, minutes = 20, seed = 1, pace = HZ60 } = {}) {
  const random = noise(seed), resolution = createMovingResolution(), work = createPageWork(() => 0), frames = [];
  let time = 0, turn = 0, drawn = 1, movedLast = false, waiting = [], burstLeft = burst ? 3 : 0;
  resolution.scene(1, 1);
  const frame = (moving, { first = false, stroke = false, upload = 0, outside = 0, held = 0 } = {}) => {
    const step = resolution.frame(time, moving, 0.5, { climbs: climbs && timer, script: work.take(0.4) }), scale = moving ? step : 1;
    if (moving) frames.push({ scale, time });
    const stretched = scale < 1 ? 1.2 + 0.3 * random() : 0;
    const ms = card(random, stroke) * scale * scale + stretched + (first ? 15 + 15 * random() : 0) + upload;
    const whole = moving && turn % 2 === 0, stage = timer && !whole ? turn % 9 : 0;
    if (timer) {
      waiting = waiting.filter(due => { if (due.turn > turn) return true; if (due.pass) resolution.composite(due.ms); else resolution.sample(due.ms, due.scale, true); return false; });
      if (stage === 0 && moving && movedLast && scale === drawn) waiting.push({ turn: turn + 2, ms, scale });
      else if (stage === 3 && moving && scale < 1) waiting.push({ turn: turn + 2, ms: stretched, pass: true });
    }
    drawn = scale; movedLast = moving; turn++;
    // (The look-ups run after the frame is drawn, and are known to the page by the next.)
    if (counted) work.add(outside);
    time += pace * Math.max(1, Math.ceil((0.4 + ms + outside + held) / pace));
  };
  const rest = ms => { frame(false); time += ms; };
  while (time < minutes * 60000) {
    const turning = Math.round((1 + 3 * random()) * 60), answer = random() < 1 / 3 ? Math.floor(random() * turning) : -1;
    for (let i = 0; i < turning; i++) frame(true, { first: i === 0, upload: i === answer ? 20 + 10 * random() : 0, held: i > 0 && time > 30000 && burstLeft-- > 0 ? 30 : 0 });
    rest(300 + 1500 * random());
    for (let k = 0; k < 6; k++) {
      const dab = random() < 0.5, length = Math.round(dab ? 3 + 9 * random() : 60 + 120 * random()), took = dab ? -1 : Math.floor(random() * length);
      for (let i = 0; i < length; i++) frame(true, { first: i === 0, stroke: true, upload: i === took ? 20 + 10 * random() : 0, outside: random() < lookups ? 8 + 10 * random() : 0 });
      rest(200 + 800 * random());
    }
  }
  return { frames, resolution };
}
// The owner's everyday scene (one converted mesh under Matrix on the Adreno): 9.5 to 10.9 ms of graphics work a
// frame at full (a stroke's 1 to 3 ms more), one frame in a hundred from 11 up to 14 ms.
const everyday = (random, stroke) => random() < 0.01 ? 11 + 3 * random() : 9.5 + 1.4 * random() + (stroke ? 1 + 2 * random() : 0);
const heavyScene = (random, stroke) => 15.6 + 6.4 * random() + (stroke ? 1 + 2 * random() : 0);
const below = frames => frames.filter(frame => frame.scale < 1).length;

test('the everyday scene never leaves full in twenty minutes of turns, strokes and dabs: with the card timed or not, Sharper while moving on or off', () => {
  for (const options of [{}, { climbs: false }, { timer: false }]) for (const seed of [1, 2, 3]) {
    const { frames, resolution } = matrixSession({ card: everyday, ...options, seed });
    assert.ok(frames.length > 30000, `${frames.length} moving frames`);
    assert.equal(below(frames), 0, `moving frames below full (${JSON.stringify(options)}, seed ${seed}): first at ${frames.findIndex(frame => frame.scale < 1)}`);
    assert.equal(resolution.lowered, null);
  }
  // (The session does bite: a heavy scene in its place steps down within its first frames, and stays down.)
  for (const timer of [true, false]) {
    const { frames } = matrixSession({ card: heavyScene, timer, minutes: 2 });
    const first = frames.findIndex(frame => frame.scale < 1);
    assert.ok(first > 0 && first <= (timer ? 8 : 400), `a heavy scene, timed ${timer}: down at moving frame ${first}`);
    assert.ok(below(frames) > 0.9 * frames.length);
  }
});

test('a stroke\'s look-ups of the surface, between frames, are the page\'s own work: counted, they do not lower the scene; left out, they did', () => {
  // The page adds up its work outside the frame loop, and hands it over with the loop's script time, once.
  let clock = 0;
  const work = createPageWork(() => clock);
  assert.equal(work.take(0.4), 0.4);
  work.add(12); work.add(3.5); work.add(-1);
  work.begin(); clock += 2; work.end(); work.end();
  assert.equal(work.take(0.4), 17.9, 'the look-ups, a pointer\'s handlers and the loop\'s script');
  assert.equal(work.take(0.4), 0.4, 'each counted once');
  // Without the card's time, quick strokes: two frames in five wait 8 to 18 ms on look-ups and come a refresh late.
  for (const timer of [false, true]) {
    const counted = matrixSession({ card: everyday, timer, seed: 4 });
    assert.equal(below(counted.frames), 0, `timed ${timer}: every frame at full`);
  }
  // As it was, the controller told 0.4 ms of script: at half within seconds, for the session.
  const unseen = matrixSession({ card: everyday, timer: false, counted: false, minutes: 3, seed: 4 });
  assert.ok(below(unseen.frames) > 0.5 * unseen.frames.length, 'left out, the look-ups pass for a slow card');
  // By hand: every frame a refresh late with 12 ms of look-ups before it. Told of them, full; not told, lowered.
  const told = flatPaced(), untold = flatPaced();
  assert.deepEqual([...new Set(flatTurn(told, 600, scene(10), { timed: false, script: 12.4, interval: 2 * HZ60 }))], [1]);
  assert.ok(flatTurn(untold, 600, scene(10), { timed: false, script: 0.4, interval: 2 * HZ60 }).at(-1) < 1);
});

test('one timed frame over the mark is an odd frame and lowers nothing; two of the last three do', () => {
  const state = flatPaced();
  flatTurn(state, 100, scene(10));
  // A frame that sent a texture to the card: 25 ms, once. And again, any number of times, with frames in time between.
  for (let i = 0; i < 50; i++) {
    state.resolution.sample(25, 1, true);
    assert.equal(state.resolution.scale, 1, 'one alone');
    state.resolution.sample(10, 1, true); state.resolution.sample(10, 1, true);
  }
  assert.equal(state.resolution.lowered, null);
  // Two with one in time between them: the scene's own cost.
  assert.equal(OVER_NEEDED, 2); assert.equal(OVER_OF, 3);
  state.resolution.sample(16, 1, true); state.resolution.sample(10, 1, true);
  assert.equal(state.resolution.scale, 1);
  state.resolution.sample(15, 1, true);
  assert.equal(state.resolution.scale, 0.85);
  assert.deepEqual(state.resolution.lowered, { by: 'card', ms: 15 });
  // (The count starts again at the new step: one more frame over does not lower it twice.)
  state.resolution.sample(16, 0.85, true);
  assert.equal(state.resolution.scale, 0.85);
  // Two with two in time between them are two odd frames.
  const apart = flatPaced();
  flatTurn(apart, 10, scene(10));
  for (const ms of [16, 10, 10, 16, 10, 10, 16]) apart.resolution.sample(ms, 1, true);
  assert.equal(apart.resolution.scale, 1);
});

test('where the level cannot climb by timing, a step up is tried as a gesture begins: ten seconds after it was lowered, then twice as long after each try that fails', () => {
  // One burst of three late frames, once, with no timer: it used to leave 85% for the rest of the session.
  const { frames, resolution } = matrixSession({ card: everyday, timer: false, burst: true });
  const low = frames.filter(frame => frame.scale < 1);
  assert.ok(low.length > 0, 'the burst lowered it');
  assert.ok(low.every(frame => frame.scale === 0.85)); assert.ok(low.at(-1).time - low[0].time < TRY_FIRST_MS + 8000, `below full for ${((low.at(-1).time - low[0].time) / 1000).toFixed(1)} s`);
  assert.equal(resolution.scale, 1); assert.equal(resolution.lowered, null);
  // Not within a gesture, however long, and not before the wait is over.
  for (const flat of [{ timed: false }, { climbs: false }]) {
    const state = flatPaced();
    state.resolution.scene(1, 1);
    flatTurn(state, 8, scene(21), flat.timed === false ? { ...flat, interval: 'display' } : flat);
    const lowered = state.resolution.scale;
    assert.ok(lowered < 1);
    assert.deepEqual([...new Set(flatTurn(state, 2000, scene(6), flat))], [lowered], 'none within the gesture');
    const again = { ...flat, climbs: false };
    const restFlat = { climbs: false, script: 0 };
    // (That turn took over half a minute: the next gesture's first frame is a step higher, and so on up, a wait apart.)
    rest(state, 600, restFlat);
    const up = MOVING_STEPS[MOVING_STEPS.indexOf(lowered) + 1];
    assert.equal(flatTurn(state, 30, scene(6), again)[0], up, 'a step up on the gesture\'s first frame');
    rest(state, 600, restFlat);
    assert.equal(flatTurn(state, 30, scene(6), again)[0], up, 'the next step waits its ten seconds too');
    rest(state, TRY_FIRST_MS, restFlat);
    assert.equal(flatTurn(state, 30, scene(6), again).at(-1), MOVING_STEPS[MOVING_STEPS.indexOf(up) + 1] ?? 1);
  }
  // A heavy scene, no timer: each try fails within a few frames, and the tries come 10, 20, 40, 80, 160 and 160 s apart.
  const heavy = flatPaced();
  heavy.resolution.scene(1, 1);
  const untimed = { timed: false, climbs: false, interval: 'display' }, restFlat = { climbs: false, script: 0 };
  flatTurn(heavy, 40, scene(20), untimed);
  assert.equal(heavy.resolution.scale, 0.85);
  const tries = [];
  let lowered = heavy.time;
  for (let gesture = 0; gesture < 1500 && tries.length < 7; gesture++) {
    rest(heavy, 300, restFlat);
    const scales = flatTurn(heavy, 30, scene(20), untimed);
    if (scales[0] === 1) { tries.push(Math.round((heavy.time - lowered) / 10000) * 10); assert.equal(scales.at(-1), 0.85, 'given up within the gesture'); assert.ok(scales.indexOf(0.85) <= 8); lowered = heavy.time; }
    else assert.deepEqual([...new Set(scales)], [0.85]);
  }
  assert.deepEqual(tries, [10, 20, 40, 80, 160, 160, 160]);
  assert.equal(TRY_LONGEST_MS, 16 * TRY_FIRST_MS);
  // A changed scene starts at full, and its first wait is ten seconds again.
  heavy.resolution.scene(1, 2);
  flatTurn(heavy, 40, scene(20), untimed);
  rest(heavy, TRY_FIRST_MS, restFlat);
  assert.equal(flatTurn(heavy, 2, scene(20), untimed)[0], 1);
  // With Sharper while moving on and the card timed, the try is of full at once, after a shorter wait: its frames
  // say within a few whether it holds. A heavy scene is back at its step within those frames, and the wait doubles.
  const sharper = flatPaced();
  flatTurn(sharper, 8, scene(21));
  assert.equal(sharper.resolution.scale, 0.7);
  rest(sharper, TRY_TIMED_FIRST_MS / 2);
  assert.equal(flatTurn(sharper, 4, scene(21))[0], 0.7, 'not before the wait is over');
  rest(sharper, TRY_TIMED_FIRST_MS);
  let tried = flatTurn(sharper, 12, scene(21));
  assert.equal(tried[0], 1, 'full is tried as the gesture begins');
  assert.ok(tried.indexOf(0.7) > 0 && tried.indexOf(0.7) <= 8 && tried.at(-1) === 0.7, `back at its step within a few frames: ${tried}`);
  rest(sharper, TRY_TIMED_FIRST_MS);
  assert.equal(flatTurn(sharper, 4, scene(21))[0], 0.7, 'the next try waits twice as long');
  rest(sharper, TRY_TIMED_FIRST_MS);
  assert.equal(flatTurn(sharper, 4, scene(21))[0], 1);
});

// The owner's Stats of 22 November 2026 (Adreno X1-85, Suzanne under Matrix): lowered to half by two frames of
// 24.2 ms, and there for good, though a frame took 10.1 to 11.5 ms at full: at half it took 8.7 to 11.1 ms on the
// card's clock (a card that runs slower when it has less to do), so a step up, reckoned by its pixels, never fitted.
test('a level lowered by a hitch is full again within seconds, though the card takes as long over fewer pixels', () => {
  const state = flatPaced(), flatCost = () => 10.5;
  assert.deepEqual([...new Set(flatTurn(state, 60, flatCost))], [1]);
  // The hitch: two timed frames of 24.2 ms.
  slowFrames(state.resolution, 24.2);
  assert.ok(state.resolution.scale < 1, 'lowered');
  // Turning on at once: it stays lowered (the reckoning says a step up would not fit) ...
  assert.ok(flatTurn(state, 300, flatCost).every(scale => scale < 1));
  // ... but the next gesture after the wait is at full from its first frame, and stays there.
  rest(state, TRY_TIMED_FIRST_MS);
  assert.deepEqual([...new Set(flatTurn(state, 600, flatCost))], [1]);
  assert.equal(state.resolution.lowered, null);
  // A hitch now and then through a session (one a minute, ten of them): each is over as quickly as the first. A try
  // that held is not a failed try, and does not make the next wait longer.
  for (let hitch = 0; hitch < 10; hitch++) {
    slowFrames(state.resolution, 24.2);
    assert.ok(state.resolution.scale < 1, `hitch ${hitch}: lowered`);
    rest(state, TRY_TIMED_FIRST_MS);
    assert.deepEqual([...new Set(flatTurn(state, 3600, flatCost))], [1], `hitch ${hitch}: full again at the next gesture, three seconds on`);
  }
});

test('taking Matrix\'s piece out or putting it back is not a new scene: a heavy scene that stepped down stays down', () => {
  const shown = { objects: 3, shapes: 5, analysis: false, matrix: true, render: false, motionOcclusion: true };
  const key = flatSceneKey({ ...shown, matrixRay: 'off' });
  for (const matrixRay of ['ready', 'waiting', 'unavailable', 'off']) assert.equal(flatSceneKey({ ...shown, matrixRay }), key, matrixRay);
  // What the cost does follow still tells: a shape more, an object more, Analysis for Matrix, a render, the occlusion while moving.
  const others = [{ shapes: 6 }, { objects: 4 }, { analysis: true, matrix: false }, { matrix: false }, { render: true }, { motionOcclusion: false }].map(change => flatSceneKey({ ...shown, ...change }));
  assert.equal(new Set([key, ...others]).size, others.length + 1);
  // Through the controller: lowered, the piece out and back a few times, still lowered; a shape added, full.
  const state = flatPaced();
  state.resolution.scene(1, flatSceneKey({ ...shown, matrixRay: 'off' }));
  flatTurn(state, 12, scene(21));
  assert.equal(state.resolution.scale, 0.7);
  for (const matrixRay of ['waiting', 'ready', 'off', 'ready']) {
    rest(state); state.resolution.scene(1, flatSceneKey({ ...shown, matrixRay }));
    // (Not a new scene: lowered still, before a frame is drawn. A try of full as the gesture begins is another matter, and is soon over.)
    assert.equal(state.resolution.scale, 0.7, `the look ${matrixRay}`); assert.notEqual(state.resolution.lowered, null);
    assert.equal(flatTurn(state, 60, scene(21)).at(-1), 0.7, `the look ${matrixRay}`);
  }
  state.resolution.scene(1, flatSceneKey({ ...shown, shapes: 6 }));
  assert.equal(state.resolution.scale, 1);
});

test('a light scene of flat colours is drawn at full while moving from its first frame, whatever Auto has learned', () => {
  // (A whole session of the owner's everyday scene, as the page really calls: matrixSession, above.)
  // Whatever Auto has learned for ordinary frames: half, three quarters or full.
  for (const base of [0.5, 0.75, 1]) assert.deepEqual([...new Set(flatTurn(flatPaced(), 600, scene(10), { base }))], [1]);
  for (const options of [{ climbs: false }, { timed: false }]) assert.deepEqual([...new Set(flatTurn(flatPaced(), 600, (scale, i) => scene(9.5 + 1.4 * ((i * 7) % 10) / 10)(scale), { ...options, interval: 'display', script: 0.4 }))], [1]);
});

test('a heavy scene of flat colours steps down within a few frames, to the step that holds the display\'s pace, and stays there', () => {
  // 15.6 to 22 ms at full on a 60 Hz display: some frames make the refresh, most miss it.
  const random = noise(5), state = flatPaced(), costs = [];
  const cost = scale => { const ms = scene(15.6 + 6.4 * random())(scale); costs.push(ms); return ms; };
  const scales = flatTurn(state, 20000, cost, { interval: 'display' });
  assert.equal(scales[0], 1, 'it starts at full');
  assert.ok(scales.findIndex(scale => scale < 1) > 0 && scales.findIndex(scale => scale < 1) <= 8, `down within a few frames (two timed frames over the mark): ${scales.slice(0, 10)}`);
  assert.equal(scales.at(-1), 0.7, '22 ms at full is 10.8 ms at 70%');
  assert.ok(changes(scales) <= 2, `${changes(scales)} changes: no flicker`);
  assert.ok(costs.slice(12).every(ms => ms < HZ60), 'after the first frames every frame is ready for the next refresh: 60 a second');
  assert.equal(state.resolution.lowered.by, 'card'); assert.ok(state.resolution.lowered.ms > LOWER_ABOVE * HZ60);
  // The step is kept from one drag to the next, as long as the scene is the same.
  rest(state);
  assert.equal(state.resolution.scale, 0.7);
  // (The next drag may begin with a try of full; it is over within a few frames.)
  const next = flatTurn(state, 200, cost, { interval: 'display' });
  assert.ok(next.slice(16).every(scale => scale === 0.7) && next.indexOf(0.7) <= 12, `at its step after the first frames: ${next.slice(0, 20)}`);
  // Far heavier than any step carries: half, and never below it.
  const worst = flatPaced();
  assert.equal(flatTurn(worst, 400, scene(200)).at(-1), 0.5);
  assert.equal(Math.min(...flatTurn(worst, 400, scene(2000))), 0.5);
});

test('a flat scene that stepped down comes back up when the view is much lighter, where Sharper while moving is on and the card timed; without, not within a gesture; a changed scene starts at full', () => {
  const heavy = () => { const state = flatPaced(); state.resolution.scene(1, 1); flatTurn(state, 8, scene(21)); assert.equal(state.resolution.scale, 0.7); return state; };
  // Zoomed out: 6 ms at full. Not before the dwell; then step by step to full.
  const sharper = heavy(), dwell = Math.ceil(DWELL_MS / HZ60), back = flatTurn(sharper, 600, scene(6));
  assert.deepEqual([...new Set(back.slice(0, dwell - 8))], [0.7]);
  assert.deepEqual([...new Set(back)], [0.7, 0.85, 1]); assert.equal(back.at(-1), 1);
  assert.equal(sharper.resolution.lowered, null, 'at full again, nothing to explain');
  // Sharper while moving off (or no card's time): no way up within a gesture, however light the view turns (a step is tried as the next begins: below).
  const plain = heavy();
  assert.deepEqual([...new Set(flatTurn(plain, 20000, scene(6), { climbs: false }))], [0.7]);
  assert.deepEqual([...new Set(flatTurn(plain, 2000, scene(6), { timed: false }))], [0.7]);
  // The scene changed (a shape added, the picture's size, Matrix to Analysis): full again.
  rest(plain); plain.resolution.scene(1, 2);
  assert.equal(plain.resolution.scale, 1);
  assert.equal(flatTurn(plain, 4, scene(6), { climbs: false })[0], 1);
});

test('spells of slow frames far apart never bar a flat scene from full: each costs a moment at the step below', () => {
  const state = flatPaced();
  flatTurn(state, 300, scene(10));
  const below = [];
  for (let slow = 0; slow < 12; slow++) {
    // Frames timed over the mark (another program, a hitch), any time apart.
    slowFrames(state.resolution);
    assert.equal(state.resolution.scale, 0.85, `slow frame ${slow + 1}: one step down`);
    const after = flatTurn(state, 1100 + 137 * slow, scene(10));
    assert.equal(after.at(-1), 1, `slow frame ${slow + 1}: back at full`);
    below.push(after.filter(scale => scale < 1).length);
    assert.equal(state.resolution.highest, 1);
  }
  // The dwell, then a run twice the first: the same wait after the twelfth as after the first.
  const wait = Math.ceil(DWELL_MS / HZ60) + 4 * RAISE_RUN + 8;
  assert.ok(below.every(frames => frames <= wait), `frames below full after each: ${below}`);
  assert.equal(state.resolution.patience, RAISE_RUN, 'a step that held is trusted again');
  // Two close together: the second wait is longer (the run doubled again), and it still comes back.
  slowFrames(state.resolution);
  const first = flatTurn(state, wait + 10, scene(10));
  assert.equal(first.at(-1), 1);
  slowFrames(state.resolution);
  assert.equal(state.resolution.patience, 4 * RAISE_RUN);
  assert.equal(flatTurn(state, 400, scene(10)).at(-1), 1);
});

test('a flat scene hovering at the mark does not flicker', () => {
  // At the mark for stepping down, a little under and over in turn: down once, and no room is seen for full again.
  const random = noise(3), hovering = flatPaced();
  const scales = flatTurn(hovering, 40000, scale => scene(LOWER_ABOVE * HZ60 * (0.97 + 0.06 * random()))(scale));
  assert.equal(changes(scales), 1); assert.equal(scales.at(-1), 0.85);
  // Full costs more than its pixels here (9 ms at 85% promises 12.5 ms, yet full sits at the mark): it is tried
  // again, never barred, but ever more seldom, and all but a few frames are drawn at the step that holds.
  const dearer = flatPaced(), tried = flatTurn(dearer, 60000, scale => scale === 1 ? LOWER_ABOVE * HZ60 * (0.97 + 0.06 * random()) : 9 * (scale / 0.85) ** 2);
  const ups = tried.flatMap((scale, i) => i > 0 && scale > tried[i - 1] ? [i] : []);
  assert.ok(ups.length >= 3 && ups.length <= 24, `${ups.length} tries in over a quarter of an hour of turning`);
  assert.ok(tried.filter(scale => scale === 0.85).length > 0.995 * tried.length, 'at the step that holds nearly all the time');
  assert.equal(dearer.resolution.patience, FLAT_LONGEST_RUN);
  assert.ok(ups.at(-1) - ups.at(-2) >= 2 * FLAT_LONGEST_RUN, 'the last tries most of a minute of turning apart');
  assert.equal(dearer.resolution.highest, 1, 'not barred');
  // A view whose cost swings as it turns (±35% over four seconds, or over ten): a few tries, then the lower step for good.
  const swinging = flatPaced(), swung = flatTurn(swinging, 36000, (scale, i) => scene(13 * (1 + 0.35 * Math.sin(2 * Math.PI * i / 240)))(scale));
  assert.ok(changes(swung) <= 8, `${changes(swung)} changes`);
  assert.equal(changes(swung.slice(6000)), 0, 'settled within the first minutes');
  const slower = flatTurn(flatPaced(), 36000, (scale, i) => scene(13 * (1 + 0.35 * Math.sin(2 * Math.PI * i / 600)))(scale));
  assert.ok(changes(slower) <= 10, `${changes(slower)} changes`); assert.equal(changes(slower.slice(9000)), 0);
  assert.ok(HELD_RUN >= LIGHTER_RUN);
});

test('frames made late by the page\'s own script do not lower a flat scene; frames late beyond it do', () => {
  // A stroke of paint: 20 ms of page work in each frame, so every frame comes a refresh late. The card is idle.
  for (const timed of [true, false]) {
    const painting = flatPaced();
    assert.deepEqual([...new Set(flatTurn(painting, 3000, scene(8), { timed, script: 20, interval: 2 * HZ60 }))], [1], `timed ${timed}`);
    assert.equal(painting.resolution.lowered, null);
  }
  // The same late frames with 2 ms of script: the script does not account for them, and the step is lowered.
  const late = flatPaced(), scales = flatTurn(late, 12, scene(8), { timed: false, script: 2, interval: 2 * HZ60 });
  assert.ok(scales.at(-1) < 1); assert.deepEqual(late.resolution.lowered, { by: 'late' });
  // Three refreshes late with 20 ms of script: 30 ms is left unexplained, more than a late frame's 25.
  const both = flatPaced();
  assert.ok(flatTurn(both, 12, scene(8), { timed: false, script: 20, interval: 3 * HZ60 }).at(-1) < 1);
  // An odd late frame among timely ones is forgiven, as ever; so is the first frame after a rest.
  const steady = flatPaced();
  assert.deepEqual([...new Set(flatTurn(steady, 600, scene(8), { timed: false, interval: (scale, i) => i % 5 ? HZ60 : 2 * HZ60 }))], [1]);
  for (let drag = 0; drag < 20; drag++) { rest(steady, 40); assert.deepEqual([...new Set(flatTurn(steady, 3, scene(8), { timed: false }))], [1]); }
});

test('without the card\'s time a heavy flat scene steps down by its late frames alone, and never up within a gesture', () => {
  // 15.6 to 22 ms at full on a 60 Hz display, every frame paced by what it cost: about half come a refresh late.
  const random = noise(9), state = flatPaced();
  state.resolution.scene(1, 1);
  const heavy = scale => scene(15.6 + 6.4 * random())(scale);
  const scales = flatTurn(state, 6000, heavy, { timed: false, interval: 'display' });
  assert.equal(scales[0], 1);
  assert.ok(scales.indexOf(0.85) > 0 && scales.indexOf(0.85) <= 12, `down within a dozen frames: ${scales.slice(0, 14)}`);
  assert.equal(scales.at(-1), 0.85, 'where every frame is ready in time (15.9 ms at most), it stays');
  assert.equal(changes(scales), 1);
  assert.deepEqual(state.resolution.lowered, { by: 'late' });
  // Light again: no way up within the gesture without the card's time; the scene changed: full.
  assert.deepEqual([...new Set(flatTurn(state, 6000, scene(3), { timed: false, interval: 'display' }))], [0.85]);
  state.resolution.scene(2, 1);
  assert.equal(flatTurn(state, 100, scene(3), { timed: false, interval: 'display' }).at(-1), 1);
  // Far too slow (120 ms a frame at full: eight a second): a step every few frames, to where the frames are in time.
  const crawling = flatPaced(), crawl = flatTurn(crawling, 60, scene(120), { timed: false, interval: 'display' });
  assert.equal(crawl.at(-1), 0.5); assert.ok(crawl.indexOf(0.5) <= 16, `at half within sixteen frames: ${crawl.indexOf(0.5)}`);
  // Late frames are counted within one stretch of movement: dabs of three frames, each a refresh late, do not add up.
  const dabs = flatPaced();
  for (let dab = 0; dab < 200; dab++) { assert.deepEqual([...new Set(flatTurn(dabs, 3, scene(20), { timed: false, interval: 'display' }))], [1]); rest(dabs, 80); }
  // Before the display's pace has been seen (every frame far slower than it, from the first, as on software
  // graphics): the display is taken for 60 a second, and frames that come steadily at 15 a second on the way
  // down are not taken for a display's pace; so the scene still steps down, with the card's time or without.
  for (const timed of [true, false]) {
    const unseen = { resolution: createMovingResolution(), time: 0, pace: HZ60 };
    assert.equal(unseen.resolution.budget, null);
    const slowest = flatTurn(unseen, 40, scene(170), { timed, interval: 'display' });
    assert.equal(slowest[0], 1); assert.equal(slowest.at(-1), 0.5, `timed ${timed}: ${slowest}`);
  }
  // Not so a display that paces its frames at 30 a second from the first: its pace is seen before a third frame counts.
  const paces30 = { resolution: createMovingResolution(), time: 0 };
  assert.deepEqual([...new Set(flatTurn(paces30, 600, scene(10), { timed: false, interval: 2 * HZ60 }))], [1]);
  // A display that paces frames at 30 a second is not late.
  const thirty = flatPaced(2 * HZ60);
  assert.deepEqual([...new Set(flatTurn(thirty, 2000, scene(10), { timed: false }))], [1]);
  // A timer that reads nothing is no timer: the late frames still lower it.
  const zero = flatPaced();
  assert.equal(flatTurn(zero, 6000, () => 0, { interval: (scale) => scale === 1 ? 2 * HZ60 : HZ60 }).at(-1), 0.85);
});

test('a flat scene on a 165 Hz screen is judged against a 60 Hz frame: what was drawn in full there before still is', () => {
  // The owner's handheld. A 10 ms Matrix frame was always drawn in full there, at the pace it managed (every other
  // refresh): it stays so, with the card's time or without it, Sharper while moving on or off.
  for (const options of [{}, { climbs: false }, { timed: false }]) {
    const fast = flatPaced(HZ165), random = noise(7);
    flatTurn(fast, 2, scene(10), options);
    assert.ok(Math.abs(fast.resolution.budget - SLOWEST_PACE_MS) < 1e-9, 'a 60 Hz frame to fit, not 6 ms');
    assert.deepEqual([...new Set(flatTurn(fast, 6000, scale => scene(9.5 + 1.4 * random())(scale), { ...options, interval: 'display', script: 0.4 }))], [1], JSON.stringify(options));
    assert.equal(fast.resolution.lowered, null);
  }
  for (const pace of [1000 / 120, 1000 / 144, HZ165, 1000 / 240]) for (const timed of [true, false]) {
    // Up to 14 ms: in time for 60 a second on any of them.
    assert.deepEqual([...new Set(flatTurn(flatPaced(pace), 3000, scene(14), { timed, interval: 'display' }))], [1], `${Math.round(1000 / pace)} Hz, timed ${timed}`);
    // A heavy scene (22 ms at full) is too slow for 60 a second there as anywhere, and steps down.
    const heavy = flatPaced(pace), scales = flatTurn(heavy, 600, scene(22), { timed, interval: 'display' });
    assert.ok(scales.at(-1) < 1, `${Math.round(1000 / pace)} Hz, timed ${timed}: a heavy scene steps down`);
    assert.ok(scales.findIndex(scale => scale < 1) <= 10);
    assert.ok(scene(22)(scales.at(-1)) < SLOWEST_PACE_MS, 'to a step that holds 60 a second');
  }
  // A 60 Hz screen, and slower ones, are judged as they were.
  assert.ok(Math.abs(flatPacedBudget(HZ60) - HZ60) < 1e-9); assert.ok(Math.abs(flatPacedBudget(2 * HZ60) - HZ60) < 1e-9);
});

test('the pass that stretches a reduced flat frame to the canvas is taken off when reckoning what full would cost', () => {
  // 12.5 ms at full; at 85% the scene takes 9 ms and the pass 2 ms more: 11 ms.
  const down = known => {
    const state = flatPaced();
    flatTurn(state, 100, scene(12.5));
    slowFrames(state.resolution);
    assert.equal(state.resolution.scale, 0.85);
    return { state, scales: flatTurn(state, 3000, scene(12.5), { composite: 2, known }) };
  };
  // By its pixels alone 11 ms at 85% would be 15.2 ms at full: no room seen, and it would stay soft for good.
  assert.deepEqual([...new Set(down(false).scales)], [0.85]);
  // With the pass's time known: 9 ms of scene is 12.5 ms at full, which fits. Back to full, and it holds.
  const { state, scales } = down(true);
  assert.equal(scales.at(-1), 1); assert.equal(changes(scales), 1);
  // The way down counts the pass too: 17 ms at full is 12.3 ms at 85% by pixels, 15.3 ms with a 3 ms pass, so 70%.
  const light = flatPaced(), heavy = flatPaced();
  flatTurn(heavy, 10, scene(10)); flatTurn(light, 10, scene(10));
  slowFrames(heavy.resolution);
  for (let i = 0; i < 5; i++) heavy.resolution.composite(3);
  flatTurn(heavy, 400, scene(10), { composite: 3 });
  assert.equal(heavy.resolution.scale, 1, 'back at full, the pass\'s time remembered');
  slowFrames(heavy.resolution, 17); slowFrames(light.resolution, 17);
  assert.equal(heavy.resolution.scale, 0.7); assert.equal(light.resolution.scale, 0.85);
  assert.equal(state.resolution.lowered, null);
  // Wild readings for the pass (more than the frame itself) do little harm: never more than half a frame is
  // taken for it, and a full that then proves too dear (16.6 ms here) is given up at once and tried ever more seldom.
  const odd = flatPaced();
  flatTurn(odd, 2, scene(16.6));
  for (let i = 0; i < 9; i++) odd.resolution.composite(40);
  const wild = flatTurn(odd, 30000, scene(16.6));
  assert.ok(wild.filter(scale => scale === 1).length < 0.01 * wild.length, 'few frames at a full that does not hold');
  assert.equal(Math.min(...wild), 0.5);
});

test('Full is as chosen for flat frames, and Smoothest gives them their own level as Auto does; ordinary frames go on from Auto\'s resolution as before', () => {
  // Under Full the page does not ask: a flat frame is drawn at every pixel. Under Smoothest, as under Auto, at
  // the flat scene's own level: full until frames come late, whatever ordinary frames are halved to.
  assert.equal(flatMovingScale('full', 1, 0.7), 1);
  assert.equal(flatMovingScale('smooth', 0.5, 1), 1);
  assert.equal(flatMovingScale('smooth', 0.5, 0.7), 0.7);
  assert.equal(flatMovingScale('auto', 0.5, 1), 1);
  assert.equal(flatMovingScale('auto', 1, 0.7), 0.7);
  // Matrix on: full. Matrix off again: ordinary frames start from Auto's resolution, climb as they did, and stop
  // short of full where its finer smoothing would not fit (2.6 ms at half is 15 ms at full for them).
  const state = flatPaced();
  assert.deepEqual([...new Set(flatTurn(state, 600, scene(10.4)))], [1]);
  assert.equal(state.resolution.flat, true);
  const ordinary = turn(state, 2000, scale => scale === 1 ? 15 : pixels(2.6)(scale));
  assert.equal(state.resolution.flat, false);
  assert.equal(ordinary[0], 0.5); assert.equal(Math.max(...ordinary), 0.85); assert.equal(state.resolution.lowered, null);
  // A timed frame of the other kind, asked for before the kind changed, says nothing.
  state.resolution.sample(500, 0.85, true);
  assert.equal(state.resolution.scale, 0.85);
  // Matrix on again: full, whatever the ordinary frames had settled on; and an ordinary frame's time says nothing of it.
  assert.equal(flatTurn(state, 4, scene(10.4))[0], 1);
  state.resolution.sample(500, 1);
  assert.equal(state.resolution.scale, 1);
});

test('frames paced at 30 a second (a power saver, a 30 Hz display) are not late frames', () => {
  // The budget stays a 60 Hz frame; lateness is judged against the pace the display has shown.
  const state = paced(2 * HZ60), scales = turn(state, 2000, pixels(2), { interval: 2 * HZ60 });
  assert.equal(scales.at(-1), 1); assert.equal(changes(scales), MOVING_STEPS.length - 1);
});

test('a timer that reads nothing, or too little, cannot hold the resolution up', () => {
  // Zero is no reading: Auto's resolution, as with no timer.
  const zero = paced();
  assert.deepEqual([...new Set(turn(zero, 2000, () => 0))], [0.5]);
  // It reads 1 ms whatever is drawn, while above half resolution every other frame comes a refresh late:
  // the late frames lower the step though no three come in a row, and after TRIES it is left alone.
  const low = paced(), scales = turn(low, 20000, () => 1, { interval: (scale, i) => scale > 0.5 && i % 2 ? 2 * HZ60 : HZ60 });
  assert.ok(changes(scales) <= 2 * TRIES, `${changes(scales)} changes`);
  assert.equal(low.resolution.highest, 0.5); assert.equal(scales.at(-1), 0.5);
  assert.ok(scales.filter(scale => scale > 0.5).length < 100, 'few frames spent above what holds');
});

test('a view whose cost swings as it turns settles; it does not pump', () => {
  // ±35% over a four-second turn, for ten minutes.
  const state = paced(), scales = turn(state, 36000, (scale, i) => pixels(4.5 * (1 + 0.35 * Math.sin(2 * Math.PI * i / 240)))(scale));
  assert.ok(changes(scales) <= 20, `${changes(scales)} changes`);
  assert.equal(changes(scales.slice(6000)), 0, 'settled within the first minutes');
  // A far wider swing (±60%): the light part of each turn is too short to count as a lighter view.
  const wide = paced(), wider = turn(wide, 36000, (scale, i) => pixels(4.5 * (1 + 0.6 * Math.sin(2 * Math.PI * i / 240)))(scale));
  assert.ok(changes(wider) <= 30, `${changes(wider)} changes`);
  assert.equal(changes(wider.slice(12000)), 0);
});

test('a 165 Hz screen has a 6 ms frame, and the step follows that', () => {
  // 5 ms at half resolution: room to spare at 60 Hz, none at 165 Hz.
  const slow = paced(HZ60), fast = paced(HZ165);
  assert.ok(turn(slow, 900, pixels(5)).at(-1) > 0.5);
  assert.deepEqual([...new Set(turn(fast, 900, pixels(5), { interval: HZ165 }))], [0.5]);
  // 1.5 ms at half: up to where a frame still has room in 6 ms (85%: 4.3 ms; full would be all 6 of 6.06).
  const light = paced(HZ165), scales = turn(light, 1500, pixels(1.5), { interval: HZ165 });
  assert.equal(scales.at(-1), 0.85);
  assert.ok(pixels(1.5)(scales.at(-1)) < LOWER_ABOVE * HZ165);
  // 0.7 ms at half: full resolution at 165 frames a second.
  assert.equal(turn(paced(HZ165), 1500, pixels(0.7), { interval: HZ165 }).at(-1), 1);
});

test('each drag starts at the step the last one settled on; a changed scene starts from Auto\'s resolution', () => {
  const state = paced();
  state.resolution.scene(1, 1);
  turn(state, 900, pixels(5));
  assert.equal(state.resolution.scale, 0.7);
  // A rest (a full-quality frame, then nothing for a while), then another drag of the same scene.
  state.resolution.frame(state.time += 120, false, 0.5); state.resolution.scene(1, 1);
  state.time += 5000;
  const again = turn(state, 60, pixels(5));
  assert.deepEqual([...new Set(again)], [0.7]);
  // A shape added while it rests.
  state.resolution.frame(state.time += 3000, false, 0.5); state.resolution.scene(1, 2);
  assert.equal(state.resolution.scale, 0.5);
  assert.equal(turn(state, 4, pixels(5))[0], 0.5);
  // The picture's size changed.
  turn(state, 900, pixels(5)); assert.equal(state.resolution.scale, 0.7);
  state.resolution.scene(2, 2); assert.equal(state.resolution.scale, 0.5);
  // Reset (the option switched, another display): Auto's resolution, and the pace is learned again.
  turn(state, 900, pixels(5)); state.resolution.reset();
  assert.equal(state.resolution.scale, 0.5); assert.equal(state.resolution.budget, null);
});

test('frames that come slowly while raised lower the step, whatever the card reports', () => {
  const state = paced();
  turn(state, 900, pixels(5));
  assert.equal(state.resolution.scale, 0.7);
  // The card says 9.8 ms, yet frames come every other refresh: SLOW_FRAMES of them in a row, and the next step down.
  const scales = [];
  for (let i = 0; i < SLOW_FRAMES; i++) { scales.push(state.resolution.frame(state.time += 2 * HZ60, true, 0.5)); state.resolution.sample(9.8, scales.at(-1)); }
  assert.equal(scales[SLOW_FRAMES - 2], 0.7); assert.equal(scales[SLOW_FRAMES - 1], 0.6);
  assert.equal(state.resolution.patience, 2 * RAISE_RUN, 'and the step is tried again later');
  // One late frame among timely ones does not.
  const steady = paced();
  turn(steady, 900, pixels(5));
  for (let i = 0; i < 60; i++) { steady.resolution.frame(steady.time += i % 5 ? HZ60 : 2 * HZ60, true, 0.5); steady.resolution.sample(9.8, 0.7); }
  assert.equal(steady.resolution.scale, 0.7);
  // The first frame of a drag, long after the last frame drawn, is not a slow one.
  const rested = paced();
  turn(rested, 900, pixels(5));
  for (let i = 0; i < 5; i++) { rested.resolution.frame(rested.time += 4000, true, 0.5); rested.resolution.sample(9.8, 0.7); }
  assert.equal(rested.resolution.scale, 0.7);
});

test('the timer hands each timed stretch back with the resolution it was begun at, and drops interrupted ones', async () => {
  // (A stand-in for the graphics card: each stretch takes as many ms as its number, ready when the next begins.)
  globalThis.WebGL2RenderingContext = class {
    QUERY_RESULT_AVAILABLE = 1; QUERY_RESULT = 2; made = 0; disjoint = false;
    canvas = { addEventListener() {} };
    getExtension(name) { return name === 'EXT_disjoint_timer_query_webgl2' ? { TIME_ELAPSED_EXT: 3, GPU_DISJOINT_EXT: 4 } : null; }
    getParameter() { const was = this.disjoint; this.disjoint = false; return was; }
    createQuery() { return {}; }
    beginQuery(_, query) { query.ms = ++this.made; }
    endQuery() {} deleteQuery() {}
    getQueryParameter(query, what) { return what === this.QUERY_RESULT_AVAILABLE ? true : query.ms * 1e6; }
  };
  const { createGPUTimer } = await load('gpu-timer');
  const heard = [], gl = new WebGL2RenderingContext(), timer = createGPUTimer(gl, (label, ms, tag) => heard.push([label, ms, tag]));
  timer.begin('moving', 0.6); timer.end();
  timer.begin('moving rays'); timer.end();
  timer.begin('moving', 0.7); timer.end();
  // (Interrupted while this one was waiting: it is not a reading.)
  gl.disjoint = true;
  timer.begin('still'); timer.end();
  timer.begin('still'); timer.end();
  assert.deepEqual(heard, [['moving', 1, 0.6], ['moving rays', 2, undefined], ['still', 4, undefined]]);
  assert.equal(timer.median('moving'), 1);
  delete globalThis.WebGL2RenderingContext;
});

// The Troubleshooting ticks start Stats' graphics times over, to compare the
// two settings: a stretch drawn before the change, whose time comes back
// after it (a few frames later), is not a reading of the new setting. The
// resolution while moving still hears it as it comes back, as it always
// did: it is the time of a frame drawn at the resolution it was begun with.
test('the timer starts over without the stretches drawn before, though their times come back after; the resolution while moving still hears them', async () => {
  // (A stand-in for the graphics card: each stretch takes ten times its number in ms, its time back once `back` is set.)
  globalThis.WebGL2RenderingContext = class {
    QUERY_RESULT_AVAILABLE = 1; QUERY_RESULT = 2; made = 0; back = false;
    canvas = { addEventListener() {} };
    getExtension(name) { return name === 'EXT_disjoint_timer_query_webgl2' ? { TIME_ELAPSED_EXT: 3, GPU_DISJOINT_EXT: 4 } : null; }
    getParameter() { return false; }
    createQuery() { return {}; }
    beginQuery(_, query) { query.ms = ++this.made * 10; }
    endQuery() {} deleteQuery() {}
    getQueryParameter(query, what) { return what === this.QUERY_RESULT_AVAILABLE ? this.back : query.ms * 1e6; }
  };
  const { createGPUTimer } = await load('gpu-timer');
  const heard = [], gl = new WebGL2RenderingContext(), timer = createGPUTimer(gl, (label, ms, tag) => heard.push([label, ms, tag]));
  // (The last frame of a turn, drawn at 0.7, and the click's own frame, both with the old setting, their times not back yet.)
  timer.begin('moving', 0.7); timer.end();
  timer.begin('still'); timer.end();
  timer.reset();
  gl.back = true;
  assert.equal(timer.median('still'), null, 'drawn before the change: not a reading');
  assert.equal(timer.median('moving'), null, 'nor the moving one');
  assert.deepEqual(heard, [['moving', 10, 0.7], ['still', 20, undefined]], 'but heard as their times come back, with the resolution each was drawn at, as before');
  timer.begin('still'); timer.end();
  assert.equal(timer.median('still'), 30, 'drawn after it: the reading');
  assert.deepEqual(heard.slice(2), [['still', 30, undefined]]);
  delete globalThis.WebGL2RenderingContext;
});

// The frame loop's timing of each frame (src/main.ts, cut out and run with
// stand-ins). A frame drawn just after a gesture, as the moving ones are (at
// their resolution, with their occlusion: motion-quality.ts settleIn), is not
// one at rest: counted as still, it put a half-resolution frame beside each
// full one with occlusion off, and Stats' "still" figure fell between them.
test('a frame just after a gesture, drawn as the moving ones are, is not timed as still; flat colours at full are the frame at rest', async () => {
  const { default: ts } = await import('typescript');
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const from = source.indexOf('    // On the graphics card, the whole frame or'), to = source.indexOf('    drawnScale = motionFrame.scale; movedLast = moving;');
  assert.ok(from > 0 && to > from, 'main.ts holds the passage');
  const passage = ts.transpileModule(source.slice(from, to), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const GPU_STAGES = [null, 'rays', 'filter', 'composite', 'scene', 'carry', 'resolve', 'depth', 'shadow'];
  // The labels a frame is timed under: whole (turn 0), or a stage (turn 1, the rays).
  const labels = (motionFrame, { moving = false, flat = null } = {}) => [0, 1].flatMap(turn => {
    const heard = [];
    const scope = { moving, following: false, gpuFrames: turn, motionFrame, movedLast: false, drawnScale: 1, flatFrames: !!flat, GPU_STAGES,
      gpuTimer: { supported: true, begin: label => heard.push(label) }, ambientOcclusion: { time: timing => { if (timing) heard.push(timing.label); } },
      renderMode: { active: false }, surfaceAnalysis: { enabled: flat === 'Analysis' }, matrixShown: flat === 'Matrix' };
    new Function(...Object.keys(scope), passage)(...Object.values(scope));
    return heard;
  });
  const neither = list => list.length === 2 && list.every(label => !/^(still|moving)\b/.test(label));
  assert.deepEqual(labels({ scale: .5, ao: false }, { moving: true }), ['moving', 'moving rays']);
  assert.deepEqual(labels({ scale: 1, ao: true }), ['still', 'still rays'], 'at rest');
  assert.ok(neither(labels({ scale: .5, ao: false, settleIn: 80 })), 'just stopped, at the moving resolution: neither');
  assert.ok(neither(labels({ scale: 1, ao: false, settleIn: 80 })), 'just stopped, at full but without its occlusion: neither');
  // Flat colours (Matrix, Analysis): moving at full, the frame just after is the frame at rest, and nothing follows it.
  assert.deepEqual(labels({ scale: 1, ao: false, settleIn: 80 }, { flat: 'Matrix' }), ['still', 'still rays']);
  assert.deepEqual(labels({ scale: 1, ao: false, settleIn: 80 }, { flat: 'Analysis' }), ['still', 'still rays']);
  assert.ok(neither(labels({ scale: .5, ao: false, settleIn: 80 }, { flat: 'Matrix' })), 'a lowered Matrix level: its full frame follows');
});
