// Sharper while moving (Settings → Performance). Where Auto has lowered the
// resolution while moving (motion-quality.ts), that level is a floor learned
// once and never raised: a display's pace hides spare time, so frame
// intervals cannot say how much is left. The graphics card's own time can
// (gpu-timer.ts, where the browser reports it). This follows it: while the
// timed moving frames leave room in the display's frame, the resolution steps
// up from the floor toward full; when one comes close to filling the frame,
// it steps back down at once.
//
// The rules, on each timed moving frame (`sample`), against the budget (the
// display's own frame, as the frames' pace shows it, never taken for slower
// than SLOWEST_PACE_MS):
//  - Over LOWER_ABOVE of the budget: down at once, to the highest step whose
//    frame should fit (never below the floor).
//  - Raised only after a run of `patience` frames (RAISE_RUN at first), each
//    of which would stay under RAISE_UNDER of the budget at the next step.
//    One frame over starts the run again. Full resolution is reckoned dearer
//    than its pixels (FULL_COSTS): it is drawn with finer edge smoothing.
//  - After any step down, none up for DWELL_MS, and the run asked for doubles
//    (to LONGEST_RUN). A step given up TRIES times is not tried again. Both
//    are forgotten when the view has become much lighter and stays so (a
//    pixel costing under LIGHTER of what it did when the step was given up,
//    for LIGHTER_RUN timed frames) or the scene changes: so a view that sits
//    at a threshold, or whose cost swings as it turns, settles on the lower
//    step rather than pumping.
//  - Frames that come late while raised lower it too, whatever the card
//    reports: late against the pace the display has shown (SLOW_FACTOR), a
//    few close together (SLOW_FRAMES; an odd late one is forgiven).
//  - No timed frame for STALE_FRAMES moving frames, or none ever, or a timer
//    that reads nothing (under NO_READING_MS): the floor, exactly as without
//    this.
// The step is kept from one drag to the next; a changed scene starts from the
// floor again (`scene`).
//
// Frames of flat colours (Matrix's pieces, Analysis's zones) go the other way
// about, by the owner's choice of 21 November 2026: a scene of them starts at
// FULL resolution while moving, as such frames were always drawn, and steps
// down only when frames come late (`frame` with `flatFrames`). Their level is
// their own, apart from Auto's for ordinary frames, and is kept in memory
// alone: a heavy scene yesterday leaves a light one sharp today.
//  - The floor is the lowest step (half), whatever Auto has learned. Auto's
//    level was learned from ordinary frames; on a computer where those hold
//    full resolution, a heavy Matrix scene would otherwise have no way down
//    but Auto's own, which is stored and softens everything after it.
//  - A frame is judged against a 60 Hz frame (16.7 ms), however fast the
//    screen: on a 165 Hz screen a 10 ms Matrix frame was always drawn in full,
//    at the pace it managed, and that is kept. Only a frame too slow for 60 a
//    second steps down.
//  - Down, with the card's time: timed frames over LOWER_ABOVE of that frame,
//    OVER_NEEDED of the last OVER_OF (one alone is an odd frame: a texture
//    sent to the card, another program), lower it to the highest step whose
//    frame should fit. A step below full also pays for the pass that
//    stretches it to the canvas (the page says what that costs:
//    `composite`), which a full frame, drawn straight to the screen, does
//    not. The page does not time a gesture's first frame.
//  - Down, with or without it: late frames (SLOW_FRAMES close together, each
//    SLOW_FACTOR over the display's pace and later than the refresh a 60 Hz
//    frame is ready for), a step at a time. A frame is late only after another moving frame (the
//    count starts again with each stretch of movement), and not where the
//    page's own work accounts for it (a stroke of paint: its script, and the
//    surface it looks up under the brush between frames, which the page
//    adds up: createPageWork), which fewer pixels would not cure.
//  - Up, only where the page says so (`climbs`: Sharper while moving is on
//    and the card is timed), by the patient rule above: a run of frames with
//    room, the dwell after a step down, the run doubled (to
//    FLAT_LONGEST_RUN). No step is ever barred: one given up is tried again
//    after the wait, and once a step taken has held (HELD_RUN timed frames,
//    or the run asked for if that is longer) the run is as short as at
//    first. So odd slow frames far apart cost a moment each, not the session,
//    while a scene sitting at the mark is tried ever more seldom.
//  - Up, where the card is timed, also by a try: full at once as a gesture
//    begins, TRY_TIMED_FIRST_MS after the level was lowered or last tried,
//    the wait doubling after each try that is lowered again. (The run above,
//    which reckons a step's cost by its pixels, cannot be relied on alone: on
//    the owner's Adreno a frame at half resolution took as long on the card's
//    clock as one at full, and a level lowered by a hitch stayed at half.)
//  - Up, where it cannot climb by timing (no card's time, or Sharper while
//    moving off): one step is tried as a gesture begins, once TRY_FIRST_MS
//    have passed since the level was lowered or last tried. A try that is
//    lowered again doubles the wait (to TRY_LONGEST_MS); one that held that
//    long is trusted, and the wait is as at first. So one burst of late
//    frames costs ten seconds a step, not the session, and a heavy scene is
//    disturbed ever more seldom. A changed scene starts at full again.
//  - Nothing goes stale: with no timed frames the level stays where it is.
//  - Until the display's pace has been seen it is taken for 60 a second, and
//    never for slower than 30 a second (SLOWEST_SHOWN_MS), so a scene whose
//    every frame is too slow to learn the pace from still steps down.
//  - What the scene's cost follows is the page's to say (`scene`,
//    flatSceneKey): not whether Matrix's piece that is out is looked along at
//    each pixel, which comes and goes as a piece is taken out and put back.

/** The resolutions while moving it steps through, above the floor. */
export const MOVING_STEPS = [0.5, 0.6, 0.7, 0.85, 1] as const;
/** A timed frame over this share of the display's frame lowers the step at once. */
export const LOWER_ABOVE = 0.85;
/** A step is raised only while the next one's frame should stay under this share. */
export const RAISE_UNDER = 0.8;
/** Timed frames in a row with room for the next step, before it is taken. */
export const RAISE_RUN = 12;
/** The longest such run asked for, after steps that did not hold. */
export const LONGEST_RUN = 384;
/** Full resolution costs this much more than its pixels: its edges are smoothed at four samples, the steps below
 * at two (ambient-occlusion.ts). Not so for a flat frame (Matrix's colours, Analysis's), which at full resolution
 * is drawn straight to the screen, with no pass after it: that one is reckoned by its pixels alone (and a step
 * below it by its pixels and the pass that stretches it to the canvas). */
export const FULL_COSTS = 1.45;
/** After a step down, none up for this long. */
export const DWELL_MS = 1500;
/** A step given up this many times is not tried again until the view is much lighter. */
export const TRIES = 2;
/** Much lighter: a pixel costs under this share of what it did when a step was last given up. */
export const LIGHTER = 0.5;
/** ...for this many timed frames in a row (about three seconds of turning at 60 a second). */
export const LIGHTER_RUN = 90;
/** No display is taken for slower than this (60 a second) when reckoning what a frame may cost. */
export const SLOWEST_PACE_MS = 1000 / 60;
/** Moving frames above the floor with no timed one among them: the timing is gone, so the floor. */
export const STALE_FRAMES = 30;
/** Late frames close together, while raised, lower the step: this many, each this far over the display's pace. */
export const SLOW_FRAMES = 3;
export const SLOW_FACTOR = 1.5;
/** A reading under this is no reading: a timer that reports nothing must not send the resolution up. */
export const NO_READING_MS = 0.05;
/** Flat frames: the longest run asked for. No step of theirs is barred, so the wait grows further instead. */
export const FLAT_LONGEST_RUN = 4 * LONGEST_RUN;
/** Flat frames: a step taken that holds for this many timed frames (about thirteen seconds of turning at 60 a second; or the
 * run asked for, if longer) is trusted again. Long enough that a view whose cost swings as it turns settles on the lower step. */
export const HELD_RUN = LONGEST_RUN;
/** Flat frames: moving frames further apart than this are not judged (the page was hidden, or waited on something else). */
export const LATE_MOST_MS = 1000;
/** Flat frames: no display is taken to pace its frames slower than this (30 a second) when late frames are judged:
 * frames that come slower than that are slow frames, not a slow display. */
export const SLOWEST_SHOWN_MS = 2 * SLOWEST_PACE_MS;
/** Flat frames: how many of the stretching pass's times are kept; the middle one is used. */
export const PASSES_KEPT = 9;
/** Flat frames: this many of the last so many timed frames over the mark lower the level; one alone does not. */
export const OVER_NEEDED = 2;
export const OVER_OF = 3;
/** Flat frames, where the level cannot climb by timing: a step up is tried as a gesture begins, this long after
 * the level was lowered or last tried; the wait doubles after each try that did not hold, to the longest. */
export const TRY_FIRST_MS = 10000;
export const TRY_LONGEST_MS = 160000;
/** The first wait where the card is timed: a try that does not hold is seen within two or three frames there, so it
 * costs little, and a level lowered by a passing hitch is full again within seconds. */
export const TRY_TIMED_FIRST_MS = 3000;
/** A try on a timed card is trusted once this many timed frames have held at it for each first wait's worth of the
 * wait that came before it (about three seconds of turning for the first; twice that after a try that failed): a
 * hitch long afterwards is then a new matter, with the first wait again, not a failed try that doubles it. */
export const TRY_HELD_FRAMES = 90;

/** How flat frames are followed: whether their level may climb back (Sharper while moving is on, and the card is
 * timed), and the page's own script time in the frame before this one, in ms. */
export type FlatFrames = { climbs: boolean; script: number };
/** What a flat scene's cost follows besides the picture's size, as one number for `scene`: its objects and shapes,
 * and how they are drawn. Not whether Matrix's piece that is out is looked along at each pixel (`matrixRay`, taken
 * and left out): that flips each time a piece is taken out or put back, and a heavy scene that had stepped down
 * would start at full, and stutter, each time. If the look costs more, the frames say so themselves. */
export const flatSceneKey = (scene: { objects: number; shapes: number; analysis: boolean; matrix: boolean; render: boolean; motionOcclusion: boolean; matrixRay?: string }) =>
  (scene.objects * 4096 + scene.shapes) * 32 + (scene.analysis ? 1 : 0) + (scene.matrix ? 2 : 0) + (scene.render ? 4 : 0) + (scene.motionOcclusion ? 8 : 0);
/** The page's own work that the frame loop's script time does not see (a pointer's handlers, a stroke's look-ups
 * of the surface under the brush, which run between frames and read the picture back from the card), added up
 * for the next frame: `take(script)` gives the loop's script time and all of it, and starts the sum again. */
export function createPageWork(now: () => number = () => performance.now()) {
  let sum = 0, began: number | null = null;
  return {
    add(ms: number) { if (ms > 0) sum += ms; },
    /** A stretch of such work begins (a pointer's event reaches the page) and ends (it has been through its handlers). */
    begin() { began = now(); },
    end() { if (began !== null) { sum += Math.max(0, now() - began); began = null; } },
    take(script = 0) { const all = script + sum; sum = 0; return all; },
  };
}
/** Why a flat scene's level is below full: a timed frame over the mark (its ms), or frames that came late. */
export type Lowered = { by: 'card'; ms: number } | { by: 'late' };
/** What a moving frame of flat colours is drawn at: every pixel under Full (`chosen`); under Auto and under
 * Smoothest, the flat scene's own level (`level`: createMovingResolution's, asked with `flatFrames`), which starts
 * at full and is lowered only when frames come late. (Under Smoothest too, the owner's choice of 21 November 2026:
 * Matrix was always drawn at full there, and half resolution from the first frame would be a softer picture than
 * the one they had. Smoothest still halves every ordinary frame.) */
export const flatMovingScale = (mode: 'auto' | 'full' | 'smooth', chosen: number, level: number) => mode === 'full' ? chosen : level;

export function createMovingResolution() {
  // Whether the frames are flat ones (Matrix's colours, Analysis's: ambient-occlusion.ts renderFlat), and whether
  // their level may climb.
  let flat = false, climbs = false;
  /** What an ordinary frame at `scale` costs beside one at another: its pixels, and full resolution's finer smoothing. */
  const weight = (scale: number) => scale * scale * (scale >= 1 ? FULL_COSTS : 1);
  let floor = 0.5, steps: number[] = [...MOVING_STEPS], at = 0;
  // The display's pace: the shortest steady time between frames seen (the
  // middle of three in a row, so one odd interval does not set it).
  let pace: number | null = null, last: number | null = null, wasMoving = false;
  const recent: number[] = [];
  let run = 0, patience = RAISE_RUN, unsampled = 0, slow = 0, lighter = 0;
  // Steps given up: how often each, the highest still tried, what a pixel cost at the last one, and until when none is taken.
  let tries: number[] = steps.map(() => 0), ceiling = steps.length - 1, gaveUp: number | null = null, lastUnit: number | null = null, held = -Infinity;
  // Flat frames: why the level is below full; whether the last change was a step up, and the timed frames it has
  // held for; and the stretching pass's latest times.
  let why: Lowered | null = null, risen = false, kept = 0;
  const passes: number[] = [];
  // Flat frames: whether each of the last timed frames was over the mark; and, where the level cannot climb by
  // timing, when it was lowered or last tried a step up, when it was tried (null: not since it was lowered),
  // and the wait before the next try.
  const over: boolean[] = [];
  let since = -Infinity, tried: number | null = null, tryWait: number | null = null;
  // (The wait before the next try: the first one, until a try has failed.)
  // (Timed frames a try has held for.)
  let triedKept = 0;
  const waitNow = () => tryWait ?? (climbs ? TRY_TIMED_FIRST_MS : TRY_FIRST_MS);
  let sceneA = NaN, sceneB = NaN;
  // (A flat scene starts at full, and slow frames must not leave it there by passing for a slow display: until
  // the display's pace has been seen it is taken for 60 a second, and never for slower than 30 a second. An
  // ordinary scene starts at the floor and waits to know.)
  const shown = () => flat ? Math.min(pace ?? SLOWEST_PACE_MS, SLOWEST_SHOWN_MS) : pace;
  // (A flat frame is judged against no less than a 60 Hz frame, however fast the screen: such frames were always
  // drawn in full, at the pace they managed, and a 10 ms one on a 165 Hz screen must stay so.)
  const budget = () => { if (flat) return SLOWEST_PACE_MS; const paced = shown(); return paced === null ? null : Math.min(paced, SLOWEST_PACE_MS); };
  // When a frame is late: SLOW_FACTOR over the display's pace; a flat one, also later (by half a refresh) than
  // the refresh a frame of 16.7 ms is ready for. The same on a 60 Hz screen and slower; on a faster one, a frame
  // that takes no longer than a 60 Hz frame is not late (on a 144 Hz screen it is shown at the third refresh).
  const lateAfter = (paced: number) => flat ? Math.max(SLOW_FACTOR * paced, (Math.ceil(SLOWEST_PACE_MS / paced - 1e-6) + 0.5) * paced) : SLOW_FACTOR * paced;
  const top = () => steps.length - 1;
  const move = (to: number) => { risen = flat && to > at; kept = 0; at = to; run = 0; unsampled = 0; slow = 0; over.length = 0; if (at === top()) why = null; };
  const forgive = () => { patience = RAISE_RUN; tries = steps.map(() => 0); ceiling = steps.length - 1; gaveUp = null; lighter = 0; };
  // (An ordinary scene starts from the floor; a flat one from full.)
  const settle = () => { move(flat ? top() : 0); forgive(); lastUnit = null; held = -Infinity; why = null; risen = false; passes.length = 0; since = -Infinity; tried = null; tryWait = null; };
  const lower = (to: number, reason: Lowered) => {
    // (A flat frame's step is never barred: its run only grows.)
    if (flat) patience = Math.min(FLAT_LONGEST_RUN, patience * 2);
    else { if (++tries[at] >= TRIES) ceiling = Math.min(ceiling, at - 1); patience = Math.min(LONGEST_RUN, patience * 2); }
    gaveUp = lastUnit; lighter = 0; held = (last ?? 0) + DWELL_MS;
    move(to);
    if (flat) {
      why = reason;
      // (A step tried that did not hold: the next try waits twice as long. One that held the longest wait is trusted.)
      if (tried !== null) tryWait = (last ?? 0) - tried >= TRY_LONGEST_MS ? null : Math.min(TRY_LONGEST_MS, waitNow() * 2);
      tried = null; since = last ?? 0;
    }
  };
  // What the pass that stretches a reduced flat frame to the canvas costs: the middle of its latest times; 0 until one is known.
  const pass = () => passes.length ? [...passes].sort((a, b) => a - b)[passes.length >> 1] : 0;
  // A timed flat frame: its scene costs by the pixel; below full there is the stretching pass besides.
  const flatSample = (ms: number, scale: number, allowed: number) => {
    // (Never more than half the frame is taken for the pass: an odd reading must not make the scene out to cost nothing.)
    const stretched = Math.min(pass(), ms / 2), unit = (ms - (scale < 1 ? stretched : 0)) / (scale * scale);
    const cost = (to: number) => unit * steps[to] * steps[to] + (steps[to] < 1 ? stretched : 0);
    lastUnit = unit;
    if (gaveUp !== null && unit < LIGHTER * gaveUp) { if (++lighter >= LIGHTER_RUN) forgive(); } else lighter = 0;
    // (One frame over the mark is an odd frame: a texture sent to the card within it, another program. Two of the
    // last three are the scene's own cost. An odd one still starts the run toward the next step again.)
    over.push(ms > LOWER_ABOVE * allowed);
    if (over.length > OVER_OF) over.shift();
    if (ms > LOWER_ABOVE * allowed) {
      run = 0;
      if (at === 0 || over.filter(Boolean).length < OVER_NEEDED) return;
      let to = at - 1;
      while (to > 0 && cost(to) > RAISE_UNDER * allowed) to--;
      lower(to, { by: 'card', ms });
      return;
    }
    // (A try that has held its while is trusted: what lowers the level after it is a new matter.)
    if (climbs && tried !== null && ++triedKept >= TRY_HELD_FRAMES * waitNow() / TRY_TIMED_FIRST_MS) { tried = null; tryWait = null; }
    // (A step taken that has held is trusted again: the next wait is as short as the first.)
    if (risen && ++kept >= Math.max(HELD_RUN, patience)) { patience = RAISE_RUN; risen = false; }
    if (climbs && at < top() && (last ?? 0) >= held && cost(at + 1) <= RAISE_UNDER * allowed) { if (++run >= patience) move(at + 1); }
    else run = 0;
  };
  return {
    /** The resolution while moving now (the floor, or a step above it; for flat frames, full or a step below it). */
    get scale() { return steps[at]; },
    /** The time a frame has, in ms: the display's own frame; null until its pace has been seen. A flat scene's: a 60 Hz frame, whatever the screen. */
    get budget() { return budget(); },
    /** Timed frames in a row asked for before the next step up. */
    get patience() { return patience; },
    /** The highest resolution still tried (full, until a step has been given up TRIES times; always full for flat frames). */
    get highest() { return steps[ceiling]; },
    /** Whether the frames followed are flat ones (as `frame` was last told). */
    get flat() { return flat; },
    /** Why a flat scene is drawn below full while moving; null at full, and for ordinary frames. */
    get lowered(): Lowered | null { return flat && at < top() ? why : null; },
    /**
     * Called for each frame drawn: its time, whether the view is moving, and
     * the resolution while moving without this (the floor). Returns the
     * resolution to draw moving frames at. `flatFrames`: the frames are flat
     * ones (Matrix's colours, Analysis's), which start at full and step down
     * when frames come late, to half at the lowest whatever `base` is; a
     * change of kind starts afresh.
     */
    frame(time: number, moving: boolean, base: number, flatFrames: FlatFrames | null = null): number {
      const flatNow = flatFrames !== null;
      if (flatNow !== flat || !flat && base !== floor) {
        flat = flatNow;
        floor = flat ? MOVING_STEPS[0] : base; steps = flat ? [...MOVING_STEPS] : [base, ...MOVING_STEPS.filter(step => step > base + 0.01)];
        settle();
      }
      climbs = flatFrames?.climbs ?? false;
      const interval = last === null ? NaN : time - last, afterMoving = wasMoving;
      last = time; wasMoving = moving;
      if (interval > 0 && interval < 100) {
        recent.push(interval);
        if (recent.length > 3) recent.shift();
        const typical = recent.length === 3 ? [...recent].sort((a, b) => a - b)[1] : 0;
        if (typical >= 2) pace = Math.min(pace ?? Infinity, typical);
      } else recent.length = 0;
      const paced = shown();
      if (flat && moving && !afterMoving) {
        // (A flat frame's late frames are counted within one stretch of movement: a new one starts the count again.)
        slow = 0;
        // A gesture's first frame tries a higher level, once the wait is over. Where the card is not timed, one step.
        // Where it is, full at once: the frames there say within two or three whether it holds, and reckoning a
        // step's cost by its pixels cannot be relied on to bring the level back (on the owner's Adreno a frame at
        // half resolution took as long on the card's clock as one at full, 8.7 to 11.1 ms against 10.1 to 11.5: a
        // card that runs slower when it has less to do. So a level lowered by a hitch of two slow frames stayed
        // at half for good, the softer picture the owner had turned down.)
        if (at < top() && time >= since + waitNow()) { move(climbs ? top() : at + 1); tried = time; since = time; triedKept = 0; }
      }
      if (moving && at > 0) {
        if (!flat && ++unsampled > STALE_FRAMES) settle();
        // (Late against the pace the display itself has shown, not the 60 a second a frame's cost is reckoned
        // against: a display or a power saver that paces frames at 30 a second is not late. Frames one after
        // another: the first of a drag, after a rest, has no interval to judge.)
        // (A flat frame: one moving frame after another, however slow, short of a page that was hidden; and not
        // where the page's own script before it accounts for the lateness.)
        else if (paced !== null && interval > lateAfter(paced) && (flat ? afterMoving && interval < LATE_MOST_MS : interval < 100)) {
          if (flat && interval - flatFrames!.script <= lateAfter(paced)) { /* The page's own work: nothing is counted. */ }
          else if (++slow >= SLOW_FRAMES) lower(at - 1, { by: 'late' });
        }
        else slow = Math.max(0, slow - 0.5);
      }
      return steps[at];
    },
    /** A moving frame the card timed: its time in ms, the resolution it was drawn at, and whether it was a flat
     * frame (one of the other kind, asked for before the kind changed, says nothing). */
    sample(ms: number, scale: number, flatFrame = false) {
      if (!(ms >= NO_READING_MS) || flatFrame !== flat) return;
      unsampled = 0;
      const allowed = budget();
      // (One drawn at another step, asked for before the step changed, says nothing about this one.)
      if (allowed === null || scale !== steps[at]) return;
      if (flat) { flatSample(ms, scale, allowed); return; }
      const unit = ms / weight(scale);
      lastUnit = unit;
      if (gaveUp !== null && unit < LIGHTER * gaveUp) { if (++lighter >= LIGHTER_RUN) forgive(); } else lighter = 0;
      if (ms > LOWER_ABOVE * allowed) {
        if (at === 0) { run = 0; return; }
        let to = at - 1;
        while (to > 0 && unit * weight(steps[to]) > RAISE_UNDER * allowed) to--;
        lower(to, { by: 'card', ms });
      } else if (at < ceiling && (last ?? 0) >= held && unit * weight(steps[at + 1]) <= RAISE_UNDER * allowed) { if (++run >= patience) move(at + 1); }
      else run = 0;
    },
    /** What the pass that stretches a reduced flat frame to the canvas took on the card, in ms (the page's
     * "moving composite" stage, timed while flat frames are drawn): taken off when reckoning what the same scene
     * would cost at full, where there is no such pass. Until one is known, frames are reckoned by their pixels alone. */
    composite(ms: number) {
      if (!flat || !(ms >= NO_READING_MS)) return;
      passes.push(ms);
      if (passes.length > PASSES_KEPT) passes.shift();
    },
    /** What the scene's cost follows, as two numbers (the picture's size; its shapes and how they are drawn:
     * flatSceneKey): a change starts from the floor again (a flat scene: from full). */
    scene(a: number, b: number) {
      if (a === sceneA && b === sceneB) return;
      sceneA = a; sceneB = b; settle();
    },
    /** Forget everything (the option switched, the display changed): the floor (a flat scene: full), and the pace learned again. */
    reset() { settle(); pace = null; last = null; wasMoving = false; recent.length = 0; },
  };
}
