// Shader programs built one at a time, between frames (sdf-raymarch.ts).
//
// A graphics driver takes a tenth of a second or more to build one of the
// display's programs, and holds every frame behind it for as long: on OpenGL
// from when it is handed the program; on Vulkan at its first draw, which is
// when it builds one at all, and again at the first into each other kind of
// target. So each goes through in steps, and each step is begun only when the
// graphics card is done with everything it was handed before:
//
//   - the program is handed to the driver (`build`), and once that is done
//     with it, asked whether it linked (`linked`);
//   - a first draw with it, which covers no pixel, into a target of each kind
//     that it is for (`draws`), one a step;
//   - with the last of them drawn, it costs a frame nothing more (`done`).
//
// How far the card has come is told by a mark in its work (a fence), which is
// asked about without waiting for it. Asking whether a program has linked, or
// for its uniforms, before the driver is done would hold up the page itself.
//
// After each step comes a rest as long as the step was, three frames at the
// most, so that the frames asked for meanwhile are drawn before the next, the
// one that shows the last program's work among them. No step is begun while
// something moves (`quiet`), but for a program that a frame is missing, which
// waits so long and no longer (`patience`). And it is chosen afresh before
// each step which program is next, so that one asked for now does not wait
// for all the steps of one that could. Where the card is far behind with its
// frames, one that makes them faster (`quickens`) goes first of all: until it
// is there every frame costs that long again, those drawn between the steps of
// the others too. While nothing waits here, nothing runs; nor while a hand or
// a tool holds the page (`held`), until the page is drawn again (`look`) or
// what a frame is missing has waited long enough.

export type ProgramJob = {
  /** What it is, and for where: one of a name is taken once. */
  readonly name: string;
  /** Its place in the queue: the lowest is built first, then the one asked for first. */
  turn: number;
  /** How long it waits for a quiet moment (ms; Infinity: until there is one). */
  patience: number;
  /** Not begun sooner than this after it was asked for (ms). */
  rest?: number;
  /** Whether the frames come faster once it is there: it goes ahead of all others where the card is far behind with them. */
  quickens?: boolean;
  build(): void;
  /** Whether the driver is done with it, where the browser can tell (KHR_parallel_shader_compile). */
  finished?(): boolean;
  linked(): boolean;
  readonly draws: readonly (() => void)[];
  /** Built, or not to be had here (`false`: it did not link). */
  done(built: boolean): void;
};

/** How long nothing has moved for before the page calls it quiet (ms): a turn of the view made in several strokes has pauses. */
export const QUIET_MS = 250;
/** How often the card is asked how far it has come, while a step is under way (ms). */
export const STEP_MS = 8;
/** How often a waiting queue looks whether it may begin (ms). */
export const WAIT_MS = 40;
/** The longest rest after a step (ms): three frames of a 60 Hz screen. */
export const REST_MS = 50;
/** A mark not reached after this long is waited for no more (ms). */
export const MARK_MS = 30_000;
/** A card that takes this long to be done with the frames it was handed is far behind (ms): nothing but frames that are
 * too heavy for it do that. (A browser that has no card at all takes 14 s over one of a bent form's. Where it says so,
 * nothing waits here: sdf-raymarch.ts, `between`.) */
export const BEHIND_MS = 500;

type Marks = Pick<WebGL2RenderingContext, 'fenceSync' | 'getSyncParameter' | 'deleteSync' | 'flush' | 'isContextLost'
  | 'SYNC_GPU_COMMANDS_COMPLETE' | 'SYNC_STATUS' | 'SIGNALED'>;

export function createProgramQueue<Job extends ProgramJob = ProgramJob>(options: {
  gl: () => Marks;
  /** Runs `run` after `ms`; hands back what calls it off. */
  later: (run: () => void, ms: number) => () => void;
  now: () => number;
  /** Whether nothing on the page is moving. */
  quiet: () => boolean;
  /** Whether something holds the page that time alone does not end: a hand on it, a tool that is out. The page is drawn
   * again once it is let go of (`look`), and until then there is no use in looking whether it is quiet. */
  held?: () => boolean;
}) {
  /** `drawn`: how many of its first draws are done; -1 until it has linked. `dropped`: let go of with a step under way;
   * `gone`: for good, its materials with it, so that it is not to be had back. `ahead`: gone to the front, the card being
   * far behind, and there it stays for the steps it still has. */
  type Entry = { job: Job; since: number; drawn: number; dropped: boolean; gone: boolean; ahead: boolean };
  // Those that wait, in the order they will be built, the one a step is under way with among them.
  const waiting: Entry[] = [];
  let busy: Entry | null = null;
  let mark: { sync: WebGLSync | null; since: number } | null = null;
  let restUntil = -Infinity;
  let armed: (() => void) | null = null, due = Infinity;
  let fell = false;

  /** The next look comes after `ms` at the latest (Infinity: none is asked for). */
  function arm(ms: number) {
    const at = options.now() + ms;
    if (armed ? due <= at : ms === Infinity) return;
    armed?.(); due = at; armed = options.later(step, ms);
  }
  function setMark() {
    clearMark();
    const gl = options.gl(), sync = typeof gl.fenceSync === 'function' ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
    if (sync) gl.flush();
    mark = { sync, since: options.now() };
  }
  function clearMark() {
    if (mark?.sync) options.gl().deleteSync(mark.sync);
    mark = null;
  }
  /** Whether the card has come to the mark (the asking does not wait). */
  function reached(): boolean {
    if (!mark?.sync) return true;
    const gl = options.gl();
    return gl.getSyncParameter(mark.sync, gl.SYNC_STATUS) === gl.SIGNALED || options.now() - mark.since > MARK_MS;
  }
  const order = ({ job, ahead }: Entry) => ahead ? -1 : job.turn;
  const place = (entry: Entry) => { const at = waiting.findIndex(other => order(other) > order(entry)); waiting.splice(at < 0 ? waiting.length : at, 0, entry); };
  /** The first whose next step may be begun now. */
  function next(): Entry | undefined {
    const now = options.now(), quiet = options.quiet();
    return waiting.find(({ job, since }) => now - since >= (job.rest ?? 0) && (quiet || now - since >= job.patience));
  }
  /** The graphics card was reset: every program is gone, those on their way too, and the page draws with none until it is told otherwise. */
  function lose() { fell ||= !!busy; waiting.length = 0; busy = mark = null; armed?.(); armed = null; }
  const lost = () => !!options.gl().isContextLost?.();
  /** (`built` null: let go of meanwhile, and nothing is said of it.) */
  function finish(entry: Entry, built: boolean | null) {
    busy = null; clearMark(); waiting.splice(waiting.indexOf(entry), 1);
    if (built !== null) entry.job.done(built);
  }
  /** The end of the step under way, or the beginning of the next. */
  function advance() {
    const now = options.now();
    // (Before the page has been told of it, as below.)
    if (lost()) { lose(); return; }
    if (busy) {
      const entry = busy, { job } = entry;
      if (!reached() || (entry.drawn < 0 && !entry.dropped && job.finished?.() === false && now - mark!.since < MARK_MS)) return;
      restUntil = now + Math.min(REST_MS, now - mark!.since);
      if (entry.dropped) finish(entry, null);
      // (The asking can be what finds the card gone, which says nothing of the program.)
      else if (entry.drawn < 0 && !job.linked()) { if (lost()) lose(); else finish(entry, false); }
      else if (++entry.drawn >= job.draws.length) finish(entry, true);
      else { busy = null; clearMark(); }
      return;
    }
    let entry = now >= restUntil ? next() : undefined;
    // (No mark is kept while nothing may be begun: it would be long past by then, and frames drawn since with it.)
    if (!entry) clearMark();
    else if (!mark) setMark();
    else if (reached()) {
      if (now - mark.since > BEHIND_MS) {
        const quicker = waiting.filter(({ job, ahead }) => job.quickens && !ahead);
        for (const each of quicker) { waiting.splice(waiting.indexOf(each), 1); each.ahead = true; place(each); }
        if (quicker.length) entry = next() ?? entry;
      }
      busy = entry;
      if (entry.drawn < 0) entry.job.build(); else entry.job.draws[entry.drawn]();
      setMark();
    }
  }
  function step() {
    armed = null;
    // (A step that throws has built nothing, and must not hold up those behind it.)
    try { advance(); } catch (error) { console.error(error); if (lost()) lose(); else if (busy) finish(busy, false); }
    finally { const rest = restUntil - options.now(); if (waiting.length) arm(busy || mark ? STEP_MS : rest > 0 ? rest : options.held?.() ? patience() : WAIT_MS); }
  }
  /** How long until the first of them has waited long enough (Infinity: they all wait for a quiet moment). */
  const patience = () => Math.max(WAIT_MS, Math.min(...waiting.map(({ job, since }) => since + job.patience)) - options.now());
  const named = (name: string) => waiting.find(entry => entry.job.name === name && !entry.gone);
  function letGo(gone: (job: Job) => boolean, forGood: boolean) {
    for (let i = waiting.length; i--;) if (gone(waiting[i].job)) { if (waiting[i] !== busy) waiting.splice(i, 1); else { busy.dropped = true; busy.gone ||= forGood; } }
  }

  return {
    /** The one of this name that waits, if any; wanted again, if it had been let go of with a step under way. */
    find(name: string): Job | undefined {
      const entry = named(name);
      if (entry) entry.dropped = false;
      return entry?.job;
    },
    /** Asks for a program, in its turn. One of its name that waits is that one: it goes up, if this asks for it sooner. */
    add(job: Job) {
      const kept = named(job.name);
      if (kept) kept.dropped = false;
      if (kept && kept.job.turn <= job.turn) return;
      if (kept) {
        kept.job.turn = job.turn; kept.job.patience = job.patience; kept.job.rest = job.rest; kept.job.quickens = job.quickens; kept.since = options.now();
        waiting.splice(waiting.indexOf(kept), 1); place(kept);
      } else place({ job, since: options.now(), drawn: -1, dropped: false, gone: false, ahead: false });
      arm(busy ? STEP_MS : WAIT_MS);
    },
    /** Lets go of those that `which` names: of one that a step is under way with, nothing more is said, unless it is
     * wanted again meanwhile. */
    drop(which: (job: Job) => boolean) { letGo(which, false); },
    /** Lets go of them for good, their materials being let go of too: one of that name wanted again is built from the start. */
    forget(which: (job: Job) => boolean) { letGo(which, true); },
    /** The page is being drawn: what waited for a hand or a tool to let go of it is looked at again. */
    look() { if (waiting.length) arm(WAIT_MS); },
    /** The graphics card was reset. */
    lose,
    /** Whether it has been, with a step under way: a card that falls over a program falls over it again. */
    get fell() { return fell; },
    /** Those that wait, in the order they will be built. */
    get jobs(): readonly Job[] { return waiting.filter(entry => !entry.dropped).map(entry => entry.job); },
    dispose() { waiting.length = 0; busy = null; clearMark(); armed?.(); armed = null; },
  };
}
