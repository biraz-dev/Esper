import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

const { createMotionQuality, MOTION_SCALES, SETTLE_MS } = await load('motion-quality');

// Frames every `interval` ms while moving, with the given script time.
function move(motion, start, count, interval, scriptMs = 2) {
  let time = start, frame;
  for (let i = 0; i < count; i++, time += interval) frame = motion.frame(time, true, scriptMs);
  return { time, frame };
}

test('Auto keeps full resolution while frames keep up with the display', () => {
  const levels = [];
  const motion = createMotionQuality({ mode: () => 'auto', onLevel: level => levels.push(level) });
  const { frame } = move(motion, 0, 60, 16.7);
  assert.equal(frame.scale, 1); assert.equal(motion.level, 0); assert.deepEqual(levels, []);
});

test('Auto steps down a level when frames come slowly, and again if still slow', () => {
  const levels = [];
  const motion = createMotionQuality({ mode: () => 'auto', onLevel: level => levels.push(level) });
  let { time, frame } = move(motion, 0, 14, 33.3);
  assert.equal(motion.level, 1); assert.equal(frame.scale, MOTION_SCALES[1]);
  ({ time, frame } = move(motion, time, 14, 33.3));
  assert.equal(motion.level, 2); assert.equal(frame.scale, MOTION_SCALES[2]);
  // The lowest level is the floor.
  move(motion, time, 30, 50);
  assert.equal(motion.level, MOTION_SCALES.length - 1); assert.deepEqual(levels, [1, 2]);
});

test('slow frames caused by the page script do not lower the resolution', () => {
  const motion = createMotionQuality({ mode: () => 'auto' });
  move(motion, 0, 40, 40, 30);
  assert.equal(motion.level, 0);
});

// Frames that tried something out (ambient-occlusion.ts: occlusion traced
// while moving, on probation) are not the level's to judge by: tracing found
// too slow leaves the resolution as it was.
test('frames on probation do not lower the resolution', () => {
  const motion = createMotionQuality({ mode: () => 'auto' });
  let time = 0;
  for (let i = 0; i < 40; i++, time += 120) motion.frame(time, true, 2, false);
  assert.equal(motion.level, 0);
  move(motion, time, 14, 33.3);
  assert.equal(motion.level, 1, 'the frames after are measured');
});

test('pauses between gestures are not measured as slow frames', () => {
  const motion = createMotionQuality({ mode: () => 'auto' });
  let time = 0;
  for (let gesture = 0; gesture < 20; gesture++) {
    ({ time } = move(motion, time, 3, 16.7));
    motion.frame(time, false); time += 500; // still between gestures
  }
  assert.equal(motion.level, 0);
});

test('a still view gets its full-quality frame after the settle delay, not at once', () => {
  const motion = createMotionQuality({ mode: () => 'smooth' });
  const { time } = move(motion, 0, 10, 16.7);
  const lastMoving = time - 16.7;
  const justStopped = motion.frame(lastMoving + 10, false);
  assert.equal(justStopped.scale, MOTION_SCALES.at(-1));
  assert(Math.abs(justStopped.settleIn - (SETTLE_MS - 10)) < 1e-9);
  assert.deepEqual(motion.frame(lastMoving + SETTLE_MS, false), { scale: 1, ao: true });
});

test('Full never lowers the resolution, and Auto resumes from the stored level', () => {
  let mode = 'full';
  const motion = createMotionQuality({ mode: () => mode, level: 1 });
  assert.equal(move(motion, 0, 30, 50).frame.scale, 1);
  assert.equal(motion.movingScale, 1);
  mode = 'auto';
  assert.equal(motion.movingScale, MOTION_SCALES[1]);
  motion.reset();
  assert.equal(motion.level, 0);
});

test('frames far too slow step down after four, not a dozen', () => {
  const motion = createMotionQuality({ mode: () => 'auto' });
  move(motion, 0, 5, 120);
  assert.equal(motion.level, 1);
});

test('ambient occlusion is left out while moving, and back with the still frame', () => {
  const motion = createMotionQuality({ mode: () => 'full' });
  const { time, frame } = move(motion, 0, 5, 16.7);
  assert.deepEqual(frame, { scale: 1, ao: false });
  const paused = motion.frame(time, false);
  assert.equal(paused.ao, false); assert(paused.settleIn > 0, 'A short pause keeps the lighter frame.');
  assert.deepEqual(motion.frame(time + SETTLE_MS, false), { scale: 1, ao: true });
});

test('keeping ambient occlusion while moving draws moving frames like still ones', () => {
  let keep = true;
  const motion = createMotionQuality({ mode: () => 'full', aoWhileMoving: () => keep });
  assert.deepEqual(move(motion, 0, 5, 16.7).frame, { scale: 1, ao: true });
  assert.deepEqual(motion.frame(100, false), { scale: 1, ao: true });
  keep = false;
  const smooth = createMotionQuality({ mode: () => 'smooth', aoWhileMoving: () => true });
  assert.deepEqual(move(smooth, 0, 5, 16.7).frame, { scale: MOTION_SCALES.at(-1), ao: true });
});
