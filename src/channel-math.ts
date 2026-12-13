import * as THREE from 'three';
import { applyTransform, captureTransform, keepScaleSigns } from './group-transform';
import { parentOf, withDescendants } from './hierarchy';
import { getLocatorDisplayScale, isLocator, setLocatorDisplayScale } from './locator';
import { pivotData, worldPivotPosition } from './pivot';
import { localExtent } from './object-extent';

/** Position, rotation, scale, and size: an object's own extent times its
 * scale along each of its axes, in scene units (object-extent.ts). */
export type Channel = 'px' | 'py' | 'pz' | 'rx' | 'ry' | 'rz' | 'sx' | 'sy' | 'sz' | 'dx' | 'dy' | 'dz';
export type ChannelPatch = Partial<Record<Channel, number>>;
const axes = ['x', 'y', 'z'] as const;

// The editor stores ordinary object transforms in world space. Rotation fields
// are XYZ Euler degrees; scale fields on nulls edit their display, as before.
// Size is NaN where an object has no extent of its own (a null).
export function channelValues(object: THREE.Mesh): Record<Channel, number> {
  const scale = isLocator(object) ? getLocatorDisplayScale(object) : object.scale;
  const position = worldPivotPosition(object), extent = localExtent(object);
  return {
    px: position.x, py: position.y, pz: position.z,
    rx: THREE.MathUtils.radToDeg(object.rotation.x), ry: THREE.MathUtils.radToDeg(object.rotation.y), rz: THREE.MathUtils.radToDeg(object.rotation.z),
    sx: scale.x, sy: scale.y, sz: scale.z,
    dx: extent ? extent.x * Math.abs(object.scale.x) : NaN, dy: extent ? extent.y * Math.abs(object.scale.y) : NaN,
    dz: extent ? extent.z * Math.abs(object.scale.z) : NaN,
  };
}

/** One object's patch: sizes as the scales that give them (keeping each
 * scale's sign; an axis with no extent stays), and with `proportional`,
 * one scale or size as a factor on all three scales. Null when it asks
 * this object for a size it does not have. */
function ownPatch(object: THREE.Mesh, patch: ChannelPatch, proportional: boolean): ChannelPatch | null {
  const before = channelValues(object), own: ChannelPatch = { ...patch };
  const sized = axes.filter(axis => patch[`d${axis}`] !== undefined), scaled = axes.filter(axis => patch[`s${axis}`] !== undefined);
  for (const axis of axes) delete own[`d${axis}`];
  if (sized.length && !Number.isFinite(before.dx)) return Object.keys(own).length ? own : null;
  if (proportional && sized.length + scaled.length === 1) {
    const key = sized.length ? `d${sized[0]}` as Channel : `s${scaled[0]}` as Channel, from = before[key];
    if (!(Math.abs(from) > 1e-12)) return null;
    const factor = patch[key]! / from;
    for (const axis of axes) own[`s${axis}`] = before[`s${axis}`] * factor;
    return own;
  }
  const extent = sized.length ? localExtent(object)! : null;
  for (const axis of sized) {
    if (!(extent![axis] > 1e-12)) continue;
    own[`s${axis}`] = (Math.sign(object.scale[axis]) || 1) * patch[`d${axis}`]! / extent![axis];
  }
  return Object.keys(own).length ? own : null;
}

// How many ancestors an object has in the scene's hierarchy.
function depth(object: THREE.Mesh, objects: THREE.Mesh[]) {
  let result = 0;
  for (let parent = parentOf(object, objects); parent; parent = parentOf(parent, objects)) result++;
  return result;
}

/** The largest number a channel takes: the largest a project file holds. */
export const CHANNEL_LIMIT = 1e30;

/** Sets channels on `targets`, each to its own absolute value. With
 * `proportional`, a single scale or size channel scales all three axes by
 * the same factor (the Proportional box in channels.ts). */
export function applyChannels(targets: THREE.Mesh[], objects: THREE.Mesh[], input: ChannelPatch, proportional = false): boolean {
  // (A value beyond what a project file may hold is a slip of the keyboard:
  // applied, the scene could not be saved until it was undone.)
  if (!Object.values(input).every(value => Number.isFinite(value) && Math.abs(value) <= CHANNEL_LIMIT)) return false;
  const unique = [...new Set(targets)];
  // Ancestors carry their branches first; an explicitly selected child then
  // receives its own absolute channel value, rather than an extra parent delta.
  unique.sort((a, b) => depth(a, objects) - depth(b, objects));
  let changed = false;
  for (const object of unique) {
    const patch = ownPatch(object, input, proportional);
    if (!patch) continue;
    // Nor a size or proportional entry whose scale would pass that limit
    // (a size of 1e30 on half a unit is a scale of 2e30).
    if (Object.values(patch).some(value => !(Math.abs(value) <= CHANNEL_LIMIT))) continue;
    const before = channelValues(object);
    const values = { ...before, ...patch };
    if (Object.keys(patch).every(key => Math.abs(values[key as Channel] - before[key as Channel]) < 1e-10)) continue;
    const start = captureTransform(object);
    const position = new THREE.Vector3(values.px, values.py, values.pz);
    const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(
      THREE.MathUtils.degToRad(values.rx), THREE.MathUtils.degToRad(values.ry), THREE.MathUtils.degToRad(values.rz), 'XYZ',
    ));
    const newScale = new THREE.Vector3(values.sx, values.sy, values.sz);
    const positionChanged = axes.some(axis => patch[`p${axis}`] !== undefined);
    const rotationChanged = axes.some(axis => patch[`r${axis}`] !== undefined);
    const scaleChanged = axes.some(axis => patch[`s${axis}`] !== undefined);
    // Apply rotations to the affine matrix from the left and local scale from
    // the right. This retains existing shear instead of rebuilding a TRS matrix.
    const matrix = start.matrix.clone();
    if (scaleChanged && !isLocator(object)) {
      if (axes.every(axis => Math.abs(object.scale[axis]) > 1e-12)) {
        matrix.multiply(new THREE.Matrix4().makeScale(newScale.x / object.scale.x, newScale.y / object.scale.y, newScale.z / object.scale.z));
      } else {
        // A previously collapsed axis has no recoverable affine basis.
        matrix.compose(object.position, object.quaternion, newScale);
      }
    }
    if (rotationChanged) {
      const delta = new THREE.Matrix4().makeRotationFromQuaternion(rotation.clone().multiply(object.quaternion.clone().invert()));
      const linear = matrix.clone().setPosition(0, 0, 0);
      matrix.copy(delta.multiply(linear)).setPosition(object.position);
    }
    // Keep the edited pivot in place during rotation/scale, and interpret
    // position fields as its world position rather than the old mesh origin.
    if (positionChanged || rotationChanged || scaleChanged) {
      const offset = new THREE.Vector3().fromArray(pivotData(object).position)
        .applyMatrix3(new THREE.Matrix3().setFromMatrix4(matrix));
      matrix.setPosition(position.sub(offset));
    }
    if (Math.abs(start.matrix.determinant()) > 1e-12) {
      const delta = matrix.clone().multiply(start.matrix.clone().invert());
      const branch = scaleChanged && isLocator(object) && !positionChanged && !rotationChanged
        ? [] : withDescendants([object], objects);
      for (const state of branch.map(captureTransform)) {
        const previousRotation = state.mesh.quaternion.clone();
        applyTransform(state, delta);
        // Collapsing a scale channel to zero makes quaternion decomposition
        // ambiguous. Retain a finite orientation while keeping the exact matrix.
        if (!state.mesh.quaternion.toArray().every(Number.isFinite)) {
          state.mesh.quaternion.copy(state.mesh === object && rotationChanged ? rotation : previousRotation);
          state.mesh.matrixAutoUpdate = false;
        }
      }
      // A typed mirror stays on the axis it was typed on (-1 on Y reads as
      // -1 on Y, not as -1 on X and a half turn): the same matrix.
      if (scaleChanged && !isLocator(object) && keepScaleSigns(object, newScale) && object.matrixAutoUpdate) object.updateMatrix();
    } else {
      // Translation remains well-defined even if another scale axis is zero.
      const translation = matrix.elements.slice(12, 15).map((v, i) => v - start.matrix.elements[12 + i]);
      for (const state of withDescendants([object], objects).map(captureTransform)) {
        if (state.mesh === object) continue;
        const previousRotation = state.mesh.quaternion.clone();
        applyTransform(state, new THREE.Matrix4().makeTranslation(...translation as [number, number, number]));
        if (!state.mesh.quaternion.toArray().every(Number.isFinite)) {
          state.mesh.quaternion.copy(previousRotation); state.mesh.matrixAutoUpdate = false;
        }
      }
      object.position.setFromMatrixPosition(matrix);
      if (rotationChanged) object.quaternion.copy(rotation);
      if (scaleChanged && !isLocator(object)) object.scale.copy(newScale);
      object.matrix.copy(matrix); object.matrixAutoUpdate = false; object.matrixWorldNeedsUpdate = true;
    }
    // Absolute position entry (especially zeroing XYZ) should remain exact,
    // rather than retaining roundoff from delta * inverse matrix multiplication.
    if (positionChanged) {
      object.position.copy(position);
      if (object.matrixAutoUpdate) object.updateMatrix(); else object.matrix.setPosition(position);
      object.matrixWorldNeedsUpdate = true;
    }
    if (isLocator(object) && scaleChanged) setLocatorDisplayScale(object, newScale);
    changed = true;
  }
  return changed;
}

/** Sets each of `targets` to its own values (`patches[i]` for `targets[i]`),
 * ancestors first, as applyChannels orders them: a parent carries its branch,
 * then a child among the targets takes its own value. Set before its parent,
 * the child would be carried after it and moved twice. The caller works out
 * every patch before any is applied, for the same reason. */
export function applyEach(targets: THREE.Mesh[], objects: THREE.Mesh[], patches: ChannelPatch[], proportional = false): boolean {
  const depths = targets.map(target => depth(target, objects));
  let changed = false;
  for (const i of targets.map((_, index) => index).sort((a, b) => depths[a] - depths[b])) {
    changed = applyChannels([targets[i]], objects, patches[i], proportional) || changed;
  }
  return changed;
}

/** Scrubbing a channel (middle-drag in the channel box, channels.ts): how far
 * a CSS pixel of travel moves it (position and size in scene units,
 * rotation in degrees, scale in its factor), `fine` (Alt) twenty times slower. */
export function scrubRate(key: Channel, fine = false): number {
  const rate = key.startsWith('p') || key.startsWith('d') ? .25 : key.startsWith('r') ? .5 : .005;
  return fine ? rate / 20 : rate;
}
/** The whole steps a scrub with Ctrl keeps a channel to: 10 mm (a grid
 * square) of position or size, 15° of rotation, 0.1 of scale. */
export function scrubStep(key: Channel): number {
  return key.startsWith('p') || key.startsWith('d') ? 10 : key.startsWith('r') ? 15 : .1;
}
/** A scrubbed value: `start` moved by `travel` (already in the channel's
 * units), in whole steps when asked; a scale or size keeps away from zero,
 * which would flatten the object, on the side it started from: a mirrored
 * (negative) scale stays mirrored. */
export function scrubValue(key: Channel, start: number, travel: number, whole = false): number {
  let value = start + travel;
  if (whole) { const step = scrubStep(key); value = Math.round(value / step) * step; }
  if (key.startsWith('s') || key.startsWith('d')) value = start < 0 ? Math.min(-.001, value) : Math.max(.001, value);
  // Whole steps land exactly (no 15.000000000000002).
  return whole ? Number(value.toFixed(6)) : value;
}
