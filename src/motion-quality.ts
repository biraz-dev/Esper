// Resolution while the view moves. Integrated graphics spend most of a frame
// filling pixels: the scene draws into a multisampled half-float target, and
// ambient occlusion runs on top. While you orbit or drag, frames can be drawn
// at a lower resolution and stretched to the canvas, and without ambient
// occlusion (its own geometry pass, occlusion, denoise and blend); once the
// view has been still for a moment, one frame is drawn at full quality.
//
// Auto mode learns the level from the frames themselves: while moving at a
// level, if most frames come slower than the display can show (a frame
// interval over FRAME_BUDGET_MS) and the page's own script is not the reason,
// the next level down is used. It never goes up again by itself, since a
// display's refresh rate hides spare time; Full resets it.

export type MotionMode = 'auto' | 'full' | 'smooth';
/** Render scale while moving, by level: full, three quarters, half. */
export const MOTION_SCALES = [1, 0.75, 0.5] as const;
/** A still view this long gets its full-quality frame. */
export const SETTLE_MS = 120;
const FRAME_BUDGET_MS = 22;
const SCRIPT_BUDGET_MS = 12;
const WINDOW = 12;

export type MotionFrame = {
  /** Render scale for this frame (1 = full quality). */
  scale: number;
  /** Whether this frame draws ambient occlusion (when it is on at all). */
  ao: boolean;
  /** Ask for another frame after this many milliseconds (the settled frame). */
  settleIn?: number;
};

export function createMotionQuality(options: {
  mode: () => MotionMode; level?: number; onLevel?: (level: number) => void;
  /** Keep ambient occlusion while moving (off by default). */
  aoWhileMoving?: () => boolean;
}) {
  let level = Math.max(0, Math.min(MOTION_SCALES.length - 1, Math.floor(options.level ?? 0)));
  let lastMoving = -Infinity, lastFrame: number | null = null, intervals: number[] = [];
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];
  const effective = (mode: MotionMode) => mode === 'full' ? 0 : mode === 'smooth' ? MOTION_SCALES.length - 1 : level;
  return {
    /** The level Auto has learned (0 = full resolution while moving). */
    get level() { return level; },
    /** The scale used while moving under the current mode. */
    get movingScale() { return MOTION_SCALES[effective(options.mode())]; },
    /** Forget what Auto learned. */
    reset() { level = 0; intervals = []; options.onLevel?.(level); },
    /**
     * Called for each frame drawn: its time, whether the view is moving (a
     * camera change or a gesture), the script time the previous frame took,
     * whether the previous frame is one to judge the level by (not one that
     * tried something out, ambient-occlusion.ts probation()), and how many
     * times as long as the frames to come it can have taken, at most (drawn
     * by a program that stood in for a form's own, sdf-raymarch.ts slower):
     * it counts for that much less, and one too slow even so is too slow.
     */
    frame(time: number, moving: boolean, scriptMs = 0, measured = true, slower = 1): MotionFrame {
      const mode = options.mode();
      if (moving) {
        // Consecutive moving frames measure the level in use.
        if (lastFrame !== null && mode === 'auto' && level < MOTION_SCALES.length - 1) {
          if (scriptMs < SCRIPT_BUDGET_MS && measured) intervals.push((time - lastFrame) / slower);
          if (intervals.length > WINDOW) intervals.shift();
          // A dozen frames decide; four decide when they are far too slow.
          const slow = intervals.length >= WINDOW && median(intervals) > FRAME_BUDGET_MS
            || intervals.length >= 4 && median(intervals) > 3 * FRAME_BUDGET_MS;
          if (slow) {
            level++; intervals = []; options.onLevel?.(level);
          }
        }
        lastMoving = time; lastFrame = time;
      } else lastFrame = null;
      const scale = MOTION_SCALES[effective(mode)], ao = options.aoWhileMoving?.() ?? false;
      // Moving frames that draw just like still ones need no settling.
      if (scale === 1 && ao) return { scale: 1, ao: true };
      if (moving) return { scale, ao };
      // Just stopped: stay lighter until still for SETTLE_MS, so a pause
      // mid-drag neither costs a slow full-quality frame nor flickers AO.
      // (A millisecond's slack: the timer and frame clocks differ slightly.)
      const still = time - lastMoving;
      return still >= SETTLE_MS - 1 ? { scale: 1, ao: true } : { scale, ao, settleIn: SETTLE_MS - still };
    },
  };
}
