import * as THREE from 'three';
import { FIELD_STEPS, fieldShare, fieldSteps } from './field';
import { sdfDistanceScale } from './sdf-distance';
import type { SDFDeformation } from './sdf-job';

// Deformed shapes on the GPU (the 💀 display and the GPU drag preview). A
// lattice or Field bends space forward, from a shape's rest pose to where it
// is drawn (rust/src/deform.rs lattice, field). To draw it, the ray marcher
// needs the way back: for a point it samples, the rest point that lands
// there, where the shape's own distance is taken. That inverse has no closed
// form, so a warp pass solves it once per change of the deformers, per texel
// of a small 3D texture over the group's box (Newton's method, damped). The
// ray marcher reads the texture as a first guess and takes one exact Newton
// step from it with the forward map, so the result is as smooth as the bend
// itself (a texture alone would show its texels in the shading).

/** Deformer stacks one drawn group warps by at most (distinct sets of deformers). */
export const PREVIEW_WARPS = 2;
/** Deformers one drawn group holds at most, across its stacks. */
export const PREVIEW_DEFORMERS = 3;
/** Deformers one stack applies at most, in order. */
const STACK_DEPTH = 3;
/** And in the programs with room for more (MANY), in all the stacks and in one: only where the card has the uniforms
 * for them (sdf-raymarch.ts ROOMY_UNIFORMS), and only for a group of more than PREVIEW_DEFORMERS or with a Field that
 * flows. Every other group keeps the program it had. */
export const PREVIEW_DEFORMERS_MORE = 12;
/** Texels of a warp texture along each axis. */
export const WARP_RESOLUTION = 48;
/** Lattice points per row of the offsets texture. */
const OFFSETS_WIDTH = 256;

/** The deformers of one drawn group as the shaders take them: each one's
 * world-to-own and own-to-world transforms, a Field's transform, its kind
 * and sizes, and where a lattice's points start in the offsets texture;
 * each stack's deformers in the order they bend (-1 past its end); the
 * lattices' offsets, four floats a point. */
export type PreviewDeformers = {
  count: number; inverses: Float32Array; frames: Float32Array; transforms: Float32Array; lasts: Float32Array; data: Float32Array; starts: Float32Array;
  stacks: Float32Array; sizes: Float32Array; stackCount: number; offsets: Float32Array;
  /** One of them is a Field that flows, however short its move so far: drawn by the programs that hold FLOWS, from the
   * start of a pull, so that none is waited for in the middle of it. */
  flows: boolean;
  /** Drawn by the programs that hold MANY, with room for PREVIEW_DEFORMERS_MORE, each stack's order as long. */
  many: boolean;
};
/** Numbers a stack's order takes in `stacks`. */
export const stackRoom = (many: boolean) => many ? PREVIEW_DEFORMERS_MORE : 4;

/** How far a deformation moves any point, in world units: a lattice no
 * farther than its farthest moved point (its weights are positive and sum
 * to one), a Field no farther than its strength times its move and what its
 * turn and scale do where they do most. */
export function deformationReach(deformation: SDFDeformation): number {
  const e = deformation.matrix;
  const world = (x: number, y: number, z: number) => Math.hypot(e[0] * x + e[4] * y + e[8] * z, e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z);
  if (deformation.kind === 'lattice') {
    let reach = 0;
    for (let i = 0; i + 2 < deformation.offsets.length; i += 3) reach = Math.max(reach, world(deformation.offsets[i], deformation.offsets[i + 1], deformation.offsets[i + 2]));
    return reach;
  }
  // (One that flows goes so far in each of its steps: field.ts.)
  const { radius, strength } = deformation.data, { count, step } = fieldSteps(deformation.data), a = fieldTransform(deformation, step).elements;
  // w |A u + t - u| <= |t| + |A - I| w |u|, and w |u| is at most .274 of the radius (the falloff's weight at a
  // distance, times that distance: field.ts fieldWeight); the Frobenius norm bounds |A - I|.
  const away = Math.hypot(a[0] - 1, a[1], a[2], a[4], a[5] - 1, a[6], a[8], a[9], a[10] - 1);
  const frame = Math.hypot(e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]);
  return Math.max(0, strength) * count * (Math.hypot(a[12], a[13], a[14]) + away * .274 * Math.max(0, radius)) * frame;
}

/** Where a Field's ball lies at each of its steps (field.ts fieldGeometry): its frame there, the box about it, and the
 * share of the change that the step carries out. */
function fieldBalls({ data, matrix }: Extract<SDFDeformation, { kind: 'field' }>): { at: THREE.Matrix4; ball: THREE.Box3; share: number }[] {
  const { count, step, last } = fieldSteps(data), frame = new THREE.Matrix4().fromArray(matrix);
  // (A frame with no volume bends nothing, as in fieldGeometry.)
  if (!frame.elements.every(Number.isFinite) || Math.abs(frame.determinant()) < 1e-12) return [];
  return Array.from({ length: count }, (_, i) => {
    const [x, y, z] = data.translation.map(value => value * step * i * data.strength);
    const at = frame.clone().multiply(new THREE.Matrix4().makeTranslation(x, y, z)), e = at.elements, middle = new THREE.Vector3(e[12], e[13], e[14]);
    const half = new THREE.Vector3(Math.hypot(e[0], e[4], e[8]), Math.hypot(e[1], e[5], e[9]), Math.hypot(e[2], e[6], e[10])).multiplyScalar(data.radius);
    return { at, ball: new THREE.Box3(middle.clone().sub(half), middle.clone().add(half)), share: i === count - 1 ? last : step };
  });
}

/** The box that holds what `box` holds (both in the world) once `deformations` have bent it, one after another. A Field
 * carries what lies in its ball along a straight line towards where its whole change would put it, in each of its steps
 * (field.ts fieldGeometry), so the box about both places holds it; a lattice moves nothing farther than its farthest
 * moved point. Never too small, and for a pull close: what is drawn out is no wider than what the ball took hold of. */
export function bentBox(box: THREE.Box3, deformations: readonly SDFDeformation[]): THREE.Box3 {
  const bent = box.clone(), corner = new THREE.Vector3(), moved = new THREE.Vector3();
  if (bent.isEmpty()) return bent;
  for (const deformation of deformations) {
    if (deformation.kind === 'lattice') { bent.expandByScalar(deformationReach(deformation)); continue; }
    const { data } = deformation;
    for (const { at, ball, share } of fieldBalls(deformation)) {
      const held = ball.intersect(bent);
      if (held.isEmpty()) continue;
      const change = at.clone().multiply(fieldTransform(deformation, share)).multiply(at.clone().invert());
      for (let c = 0; c < 8; c++) {
        corner.set(c & 1 ? held.max.x : held.min.x, c & 2 ? held.max.y : held.min.y, c & 4 ? held.max.z : held.min.z);
        bent.expandByPoint(moved.copy(corner).applyMatrix4(change).lerp(corner, 1 - data.strength));
      }
    }
  }
  return bent;
}

/** The box that holds all that a deformation moves: a Field's ball on its way; for a lattice, which moves what is outside
 * it too, everything. */
const heldBy = (deformation: SDFDeformation) => deformation.kind === 'lattice' ? new THREE.Box3(new THREE.Vector3().setScalar(-1e9), new THREE.Vector3().setScalar(1e9))
  : fieldBalls(deformation).reduce((all, { ball }) => all.union(ball), new THREE.Box3());
/** Whether a deformation brings anything into `box`, or moves anything there. */
const reaches = (deformation: SDFDeformation, box: THREE.Box3) => deformation.kind === 'lattice' || bentBox(heldBy(deformation), [deformation]).intersectsBox(box);

/** The other way about: the box that held, before `deformations`, all that they leave in `box`. A Field moves nothing but
 * what its ball meets on its way, so what lies in the box now lay there before, or, where what the ball meets can come
 * there, on that way; a lattice moves nothing farther than its farthest moved point. Never too small. */
export function restBox(box: THREE.Box3, deformations: readonly SDFDeformation[]): THREE.Box3 {
  const rest = box.clone();
  if (rest.isEmpty()) return rest;
  for (const deformation of [...deformations].reverse()) {
    if (deformation.kind === 'lattice') rest.expandByScalar(deformationReach(deformation));
    else if (reaches(deformation, rest)) rest.union(heldBy(deformation));
  }
  return rest;
}

/** Those of `deformations` that have any part in what they leave in `box`, and where each takes hold: the box that held,
 * before them all, whatever it moves. */
export function bendsInto(box: THREE.Box3, deformations: readonly SDFDeformation[]): { deformation: SDFDeformation; held: THREE.Box3 }[] {
  const some = deformations.filter((deformation, i) => reaches(deformation, restBox(box, deformations.slice(i + 1))));
  return some.map((deformation, i) => ({ deformation, held: restBox(heldBy(deformation), some.slice(0, i)) }));
}

/** Whether any of `deformations` can move any of a solid's surface: `far` tells how far a point of the world lies from
 * that, or less. A Field whose ball meets none of it on its way leaves the solid just as it is. */
export function movesSurface(deformations: readonly SDFDeformation[], far: (point: THREE.Vector3) => number): boolean {
  return deformations.some(deformation => deformation.kind === 'lattice'
    || fieldBalls(deformation).some(({ at }) => far(new THREE.Vector3().setFromMatrixPosition(at)) < deformation.data.radius / sdfDistanceScale(at)));
}

/** A Field's transform in its own frame (rust/src/deform.rs compose):
 * translation, then XYZ rotation in degrees, then scale; `share` of it (field.ts fieldShare). */
function fieldTransform(deformation: Extract<SDFDeformation, { kind: 'field' }>, share = 1) {
  const { translation, rotation, scale } = fieldShare(deformation.data, share), radians = rotation.map(THREE.MathUtils.degToRad);
  return new THREE.Matrix4().compose(new THREE.Vector3(...translation),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(radians[0], radians[1], radians[2], 'XYZ')), new THREE.Vector3(...scale));
}

/** The group's deformers packed for the shaders, `stacks` each a list of
 * deformations in the order they bend; null when there are too many.
 * `roomy`: the card has room for the programs that take more. */
export function packDeformers(stacks: SDFDeformation[][], roomy = false): PreviewDeformers | null {
  const ids: string[] = [], found: SDFDeformation[] = [];
  for (const stack of stacks) for (const deformation of stack) if (!ids.includes(deformation.id)) { ids.push(deformation.id); found.push(deformation); }
  // (The roomier program from the first, wherever there is one: the general program that draws whatever is new
  // (sdf-raymarch.ts) is then one for every bent group, and a fourth pull waits for none.)
  const flows = found.some(deformation => deformation.kind === 'field' && deformation.data.flow === true);
  const many = found.length > PREVIEW_DEFORMERS || roomy, room = many ? PREVIEW_DEFORMERS_MORE : PREVIEW_DEFORMERS, order = stackRoom(many);
  if (!stacks.length || stacks.length > PREVIEW_WARPS || many && !roomy || found.length > room || stacks.some(stack => !stack.length || stack.length > (many ? room : STACK_DEPTH))) return null;
  // A long pull squeezes space too hard for the warp's texture, and is undone step by step instead (sdf-raymarch.ts
  // warpBack), which a lattice in the same stack cannot be: past two reaches such a stack is drawn from its mesh.
  if (stacks.some(stack => stack.some(({ kind }) => kind === 'lattice') && stack.some(deformation => deformation.kind === 'field' && fieldSteps(deformation.data).count > 8))) return null;
  const packed: PreviewDeformers = {
    count: found.length, inverses: new Float32Array(room * 16), frames: new Float32Array(room * 16),
    transforms: new Float32Array(room * 16), lasts: new Float32Array(room * 16), data: new Float32Array(room * 4), starts: new Float32Array(room * 4),
    many, stacks: new Float32Array(PREVIEW_WARPS * order).fill(-1), sizes: Float32Array.from({ length: PREVIEW_WARPS }, (_, s) => stacks[s]?.length ?? 0), stackCount: stacks.length, offsets: new Float32Array(0),
    flows,
  };
  const points: number[] = [];
  for (const [d, deformation] of found.entries()) {
    const frame = new THREE.Matrix4().fromArray(deformation.matrix);
    if (!frame.elements.every(Number.isFinite) || Math.abs(frame.determinant()) < 1e-15) return null;
    packed.frames.set(frame.elements, d * 16);
    packed.inverses.set(frame.clone().invert().elements, d * 16);
    // Values a 32-bit shader takes (an edited file could hold others).
    const usable = (values: readonly number[]) => values.every(value => Number.isFinite(value) && Math.abs(value) < 1e9);
    if (deformation.kind === 'lattice') {
      const [x, y, z] = deformation.divisions ?? [3, 3, 3];
      if (deformation.offsets.length !== x * y * z * 3 || !usable(deformation.offsets)) return null;
      packed.data.set([0, x, y, z], d * 4);
      packed.starts[d * 4] = points.length / 4;
      for (let i = 0; i < deformation.offsets.length; i += 3) points.push(deformation.offsets[i], deformation.offsets[i + 1], deformation.offsets[i + 2], 0);
    } else {
      const { radius, strength, translation, rotation, scale } = deformation.data;
      if (!usable([radius, strength, ...translation, ...rotation, ...scale])) return null;
      const { count, step, last } = fieldSteps(deformation.data);
      packed.data.set([1, deformation.data.radius, deformation.data.strength, count], d * 4);
      packed.transforms.set(fieldTransform(deformation, step).elements, d * 16);
      packed.lasts.set(fieldTransform(deformation, last).elements, d * 16);
    }
  }
  stacks.forEach((stack, s) => stack.forEach((deformation, k) => { packed.stacks[s * order + k] = ids.indexOf(deformation.id); }));
  // Whole rows of the offsets texture (one row when no lattice).
  const rows = Math.max(1, Math.ceil(points.length / 4 / OFFSETS_WIDTH));
  packed.offsets = new Float32Array(OFFSETS_WIDTH * rows * 4);
  packed.offsets.set(points);
  return packed;
}

/** The deformers' uniforms, for both shaders. */
export const deformerUniforms = /* glsl */ `
#ifdef MANY
  #define DEFORMERS ${PREVIEW_DEFORMERS_MORE}
#else
  #define DEFORMERS ${PREVIEW_DEFORMERS}
#endif
  #define WARPS ${PREVIEW_WARPS}
  uniform mat4 deformerInverse[DEFORMERS];
  uniform mat4 deformerFrame[DEFORMERS];
#ifdef FLOWS
  // A Field's change, each step of it, and its last step (field.ts fieldSteps: one step, both alike, unless it flows).
  uniform mat4 deformerTransform[DEFORMERS];
  uniform mat4 deformerLast[DEFORMERS];
  // A lattice: (0, its points along x, y, z); a Field: (1, radius, strength, its steps).
#else
  uniform mat4 deformerTransform[DEFORMERS];
  // A lattice: (0, its points along x, y, z); a Field: (1, radius, strength, 0).
#endif
  uniform vec4 deformerData[DEFORMERS];
  // A lattice's first point in latticeOffsets.
  uniform vec4 deformerStart[DEFORMERS];
  // Each stack's deformers in the order they bend; -1 past its end.
#ifdef MANY
  uniform vec4 stacks[WARPS * ${PREVIEW_DEFORMERS_MORE / 4}];
  // How many each stack holds: the loops end by it, so that a compiler does not write out all the room there is.
  uniform float stackSize[WARPS];
  float stackAt(int s, int k) { return stacks[s * ${PREVIEW_DEFORMERS_MORE / 4} + k / 4][k % 4]; }
#else
  uniform vec4 stacks[WARPS];
#endif
  uniform highp sampler2D latticeOffsets;
`;

/** The deformers' forward maps, as rust/src/deform.rs bends a mesh, with
 * their Jacobians, for both shaders. */
export const deformerFunctions = /* glsl */ `
  // rust/src/deform.rs lattice_axis: an axis of count points at t (0 to 1):
  // the first point with weight there, the weights from it, their slopes.
  void latticeAxis(float count, float t, out float first, out vec3 weights, out vec3 slopes) {
    first = 0.0;
    if (count < 1.5) { weights = vec3(1.0, 0.0, 0.0); slopes = vec3(0.0); return; }
    if (count < 2.5) { weights = vec3(1.0 - t, t, 0.0); slopes = vec3(-1.0, 1.0, 0.0); return; }
    if (count < 3.5) {
      weights = vec3((1.0 - t) * (1.0 - t), 2.0 * t * (1.0 - t), t * t);
      slopes = vec3(-2.0 * (1.0 - t), 2.0 - 4.0 * t, 2.0 * t);
      return;
    }
    // Knots 0, 0, 0, 1/m, ..., 1, 1, 1; the span holding t is first + 2.
    float m = count - 2.0;
    first = min(max(floor(t * m), 0.0), count - 3.0);
    float k1 = clamp((first - 1.0) / m, 0.0, 1.0), k2 = first / m, k3 = (first + 1.0) / m, k4 = clamp((first + 2.0) / m, 0.0, 1.0);
    float l1 = t - k2, r1 = k3 - t, l2 = t - k1, r2 = k4 - t;
    vec2 one = vec2(r1, l1) / (r1 + l1);
    float a = one.x / (r1 + l2), b = one.y / (r2 + l1);
    weights = vec3(r1 * a, l2 * a + r2 * b, l1 * b);
    float s1 = k3 - k1 > 0.0 ? 2.0 / (k3 - k1) : 0.0, s2 = k4 - k2 > 0.0 ? 2.0 / (k4 - k2) : 0.0;
    slopes = vec3(-one.x * s1, one.x * s1 - one.y * s2, one.y * s2);
  }

  // A lattice's point u in its cage's units, moved, and the Jacobian there.
  // Outside the cage a point moves as the nearest point on it.
  vec3 latticeMove(int d, vec3 u, out mat3 jacobian) {
    vec3 counts = deformerData[d].yzw;
    bool inside = max(max(abs(u.x), abs(u.y)), abs(u.z)) <= 0.500001;
    vec3 unclamped = u + 0.5, t = clamp(unclamped, 0.0, 1.0);
    float fx, fy, fz;
    vec3 wx, wy, wz, sx, sy, sz;
    latticeAxis(counts.x, t.x, fx, wx, sx); latticeAxis(counts.y, t.y, fy, wy, sy); latticeAxis(counts.z, t.z, fz, wz, sz);
    if (!inside && unclamped.x != t.x) sx = vec3(0.0);
    if (!inside && unclamped.y != t.y) sy = vec3(0.0);
    if (!inside && unclamped.z != t.z) sz = vec3(0.0);
    int nx = int(min(counts.x, 3.0) + 0.5), ny = int(min(counts.y, 3.0) + 0.5), nz = int(min(counts.z, 3.0) + 0.5);
    int cy = int(counts.y + 0.5), cz = int(counts.z + 0.5), start = int(deformerStart[d].x + 0.5);
    vec3 delta = vec3(0.0);
    mat3 slope = mat3(0.0);
    for (int x = 0; x < 3; x++) {
      if (x >= nx) break;
      for (int y = 0; y < 3; y++) {
        if (y >= ny) break;
        for (int z = 0; z < 3; z++) {
          if (z >= nz) break;
          int i = start + ((int(fx) + x) * cy + int(fy) + y) * cz + int(fz) + z;
          vec3 offset = texelFetch(latticeOffsets, ivec2(i % ${OFFSETS_WIDTH}, i / ${OFFSETS_WIDTH}), 0).xyz;
          delta += offset * (wx[x] * wy[y] * wz[z]);
          slope[0] += offset * (sx[x] * wy[y] * wz[z]);
          slope[1] += offset * (wx[x] * sy[y] * wz[z]);
          slope[2] += offset * (wx[x] * wy[y] * sz[z]);
        }
      }
    }
    jacobian = mat3(1.0) + slope;
    return u + delta;
  }

#ifdef FLOWS
  // A Field's point u in its own frame, moved, and the Jacobian there:
  // J = I + w (A - I) + (A u - u) outer grad(w). One step of it: each is taken about where those before it have
  // brought the Field's middle.
  vec3 fieldMove(int d, int part, vec3 u, out mat3 jacobian) {
    vec3 gone = deformerTransform[d][3].xyz * (deformerData[d].z * float(part));
    u -= gone;
    float radius = deformerData[d].y, strength = deformerData[d].z, distance = length(u);
    jacobian = mat3(1.0);
    if (!(radius > 0.0) || distance >= radius) return gone + u;
    float t = max(0.0, distance / radius);
    float weight = (1.0 - t * t * t * (10.0 + t * (-15.0 + 6.0 * t))) * strength;
    if (!(weight > 0.0)) return gone + u;
    mat4 transform = float(part) > deformerData[d].w - 1.5 ? deformerLast[d] : deformerTransform[d];
    vec3 offset = (transform * vec4(u, 1.0)).xyz - u;
    float slope = -30.0 * t * t * ((1.0 - t) * (1.0 - t)) / radius * strength;
    vec3 gradient = distance > 1e-12 ? u * (slope / distance) : vec3(0.0);
    jacobian = mat3(1.0) + weight * (mat3(transform) - mat3(1.0)) + outerProduct(offset, gradient);
    return gone + u + offset * weight;
  }

  // How many steps deformer d bends in: a lattice in one.
  int deformerSteps(int d) { return deformerData[d].x < 0.5 ? 1 : max(1, int(deformerData[d].w + 0.5)); }

  // Deformer d's forward map in world space, one step of it, and its Jacobian there.
  vec3 deformerMove(int d, int part, vec3 x, out mat3 jacobian) {
    vec3 u = (deformerInverse[d] * vec4(x, 1.0)).xyz, moved;
    mat3 local;
    if (deformerData[d].x < 0.5) moved = latticeMove(d, u, local); else moved = fieldMove(d, part, u, local);
    jacobian = mat3(deformerFrame[d]) * local * mat3(deformerInverse[d]);
    return (deformerFrame[d] * vec4(moved, 1.0)).xyz;
  }

  // Stack s's deformers in turn, from a rest point to where it is drawn.
  vec3 stackMove(int s, vec3 x, out mat3 jacobian) {
    jacobian = mat3(1.0);
#ifdef MANY
    int held = int(stackSize[s] + 0.5);
    for (int k = 0; k < held; k++) {
      int d = int(stackAt(s, k) + 0.5), steps = deformerSteps(d);
#else
    vec4 order = stacks[s];
    for (int k = 0; k < ${STACK_DEPTH}; k++) {
      if (order[k] < -0.5) break;
      int d = int(order[k] + 0.5), steps = deformerSteps(d);
#endif
#ifdef MANY
      for (int part = 0; part < steps; part++) {
#else
      for (int part = 0; part < ${FIELD_STEPS}; part++) {
        if (part >= steps) break;
#endif
        mat3 step;
        x = deformerMove(d, part, x, step);
        jacobian = step * jacobian;
      }
    }
    return x;
  }
#else
  // A Field's point u in its own frame, moved, and the Jacobian there:
  // J = I + w (A - I) + (A u - u) outer grad(w).
  vec3 fieldMove(int d, vec3 u, out mat3 jacobian) {
    float radius = deformerData[d].y, strength = deformerData[d].z, distance = length(u);
    jacobian = mat3(1.0);
    if (!(radius > 0.0) || distance >= radius) return u;
    float t = max(0.0, distance / radius);
    float weight = (1.0 - t * t * t * (10.0 + t * (-15.0 + 6.0 * t))) * strength;
    if (!(weight > 0.0)) return u;
    mat4 transform = deformerTransform[d];
    vec3 offset = (transform * vec4(u, 1.0)).xyz - u;
    float slope = -30.0 * t * t * ((1.0 - t) * (1.0 - t)) / radius * strength;
    vec3 gradient = distance > 1e-12 ? u * (slope / distance) : vec3(0.0);
    jacobian = mat3(1.0) + weight * (mat3(transform) - mat3(1.0)) + outerProduct(offset, gradient);
    return u + offset * weight;
  }

  // Deformer d's forward map in world space, and its Jacobian there.
  vec3 deformerMove(int d, vec3 x, out mat3 jacobian) {
    vec3 u = (deformerInverse[d] * vec4(x, 1.0)).xyz, moved;
    mat3 local;
    if (deformerData[d].x < 0.5) moved = latticeMove(d, u, local); else moved = fieldMove(d, u, local);
    jacobian = mat3(deformerFrame[d]) * local * mat3(deformerInverse[d]);
    return (deformerFrame[d] * vec4(moved, 1.0)).xyz;
  }

  // Stack s's deformers in turn, from a rest point to where it is drawn.
  vec3 stackMove(int s, vec3 x, out mat3 jacobian) {
    jacobian = mat3(1.0);
#ifdef MANY
    int held = int(stackSize[s] + 0.5);
    for (int k = 0; k < held; k++) {
      int d = int(stackAt(s, k) + 0.5);
      mat3 step;
      x = deformerMove(d, x, step);
#else
    vec4 order = stacks[s];
    for (int k = 0; k < ${STACK_DEPTH}; k++) {
      if (order[k] < -0.5) break;
      mat3 step;
      x = deformerMove(int(order[k] + 0.5), x, step);
#endif
      jacobian = step * jacobian;
    }
    return x;
  }
#endif

  // The smallest singular value of m: how much it shrinks a direction at
  // most. A bent shape's distance times this never exceeds its true distance.
  float leastStretch(mat3 m) {
    mat3 a = transpose(m) * m;
    float p1 = a[0][1] * a[0][1] + a[0][2] * a[0][2] + a[1][2] * a[1][2];
    float q = (a[0][0] + a[1][1] + a[2][2]) / 3.0;
    float p2 = (a[0][0] - q) * (a[0][0] - q) + (a[1][1] - q) * (a[1][1] - q) + (a[2][2] - q) * (a[2][2] - q) + 2.0 * p1;
    float p = sqrt(p2 / 6.0);
    if (p < 1e-9 * max(q, 1e-30)) return sqrt(max(q, 0.0));
    float r = clamp(determinant((a - q * mat3(1.0)) / p) / 2.0, -1.0, 1.0);
    return sqrt(max(q + 2.0 * p * cos(acos(r) / 3.0 + 2.0943951023931953), 0.0));
  }
#ifdef FLOWS
  // The largest: how much m stretches a direction at most.
  float mostStretch(mat3 m) {
    mat3 a = transpose(m) * m;
    float q = (a[0][0] + a[1][1] + a[2][2]) / 3.0;
    vec3 off = vec3(a[0][1], a[0][2], a[1][2]), on = vec3(a[0][0], a[1][1], a[2][2]) - q;
    float p = sqrt((dot(on, on) + 2.0 * dot(off, off)) / 6.0);
    if (p < 1e-9 * max(q, 1e-30)) return sqrt(max(q, 1e-30));
    float r = clamp(determinant((a - q * mat3(1.0)) / p) / 2.0, -1.0, 1.0);
    return sqrt(q + 2.0 * p * cos(acos(r) / 3.0));
  }
#endif
`;

const passVertex = /* glsl */ `
  void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
// One layer of a stack's warp: for each texel's world point, the rest point
// that lands there, less the point (rgb), and how much the bend shrinks
// space there at most (a: the Jacobian's smallest singular value).
// (`flows`: with a Field that flows among them, undone step by step; every other stack keeps the shorter program.)
const passFragment = (flows: boolean) => /* glsl */ `
  ${deformerUniforms}
  uniform int stack;
  uniform float layer;
  uniform vec3 warpMin;
  uniform vec3 warpMax;
  uniform float tolerance;
  ${deformerFunctions}

  // The rest point ${flows ? 'one step of ' : ''}deformer d moves onto target: Newton's method from the
  // target less its own displacement, each step halved until it lands nearer.
  vec3 unmove(int d, ${flows ? 'int part, ' : ''}vec3 target) {
    mat3 jacobian;
    vec3 y = 2.0 * target - deformerMove(d, ${flows ? 'part, ' : ''}target, jacobian);
    for (int k = 0; k < 24; k++) {
      vec3 miss = deformerMove(d, ${flows ? 'part, ' : ''}y, jacobian) - target;
      float error = dot(miss, miss);
      if (error < tolerance) break;
      vec3 step = abs(determinant(jacobian)) > 1e-12 ? inverse(jacobian) * miss : miss;
      vec3 next = y - step;
      for (int b = 0; b < 6; b++) {
        mat3 unused;
        vec3 again = deformerMove(d, ${flows ? 'part, ' : ''}next, unused) - target;
        if (dot(again, again) < error) break;
        step *= 0.5; next = y - step;
      }
      y = next;
    }
    return y;
  }

  void main() {
    vec3 cell = vec3(gl_FragCoord.xy / ${WARP_RESOLUTION}.0, (layer + 0.5) / ${WARP_RESOLUTION}.0);
    vec3 p = warpMin + cell * (warpMax - warpMin), x = p;
#ifdef MANY
    for (int k = int(stackSize[stack] + 0.5) - 1; k >= 0; k--) {
      int d = int(stackAt(stack, k) + 0.5);
      ${flows ? `int steps = deformerSteps(d);
      for (int part = steps - 1; part >= 0; part--) x = unmove(d, part, x);` : 'x = unmove(d, x);'}
    }
#else
    vec4 order = stacks[stack];
    // Undo the stack's deformers from the last to bend to the first.
    for (int k = ${STACK_DEPTH - 1}; k >= 0; k--) if (order[k] > -0.5) ${flows ? `{
      int d = int(order[k] + 0.5), steps = deformerSteps(d);
      for (int part = ${FIELD_STEPS - 1}; part >= 0; part--) if (part < steps) x = unmove(d, part, x);
    }` : 'x = unmove(int(order[k] + 0.5), x);'}
#endif
    mat3 jacobian;
    stackMove(stack, x, jacobian);
    gl_FragColor = vec4(x - p, leastStretch(jacobian));
  }
`;

/** Whether this renderer can draw into the warps' half-float textures. */
export function warpsSupported(renderer: THREE.WebGLRenderer) {
  return renderer.capabilities.isWebGL2 !== false
    && (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'));
}

/** The deformers' uniform values for a shader's uniforms, set in place
 * (typed arrays, which three.js uploads as they are). */
export function setDeformerUniforms(uniforms: Record<string, THREE.IUniform>, deformers: PreviewDeformers | null, offsets: THREE.DataTexture | null) {
  const set = (name: string, values: Float32Array) => (uniforms[name].value as Float32Array).set(values.subarray(0, (uniforms[name].value as Float32Array).length));
  if (!deformers) { (uniforms.stacks.value as Float32Array).fill(-1); return; }
  set('deformerInverse', deformers.inverses); set('deformerFrame', deformers.frames); set('deformerTransform', deformers.transforms); set('deformerLast', deformers.lasts);
  set('deformerData', deformers.data); set('deformerStart', deformers.starts); set('stacks', deformers.stacks);
  if (deformers.many) set('stackSize', deformers.sizes);
  uniforms.latticeOffsets.value = offsets;
}

/** Default values for the deformer uniforms. */
export function deformerUniformValues(many = false): Record<string, THREE.IUniform> {
  const room = many ? PREVIEW_DEFORMERS_MORE : PREVIEW_DEFORMERS;
  return {
    deformerInverse: { value: new Float32Array(room * 16) },
    deformerFrame: { value: new Float32Array(room * 16) },
    deformerTransform: { value: new Float32Array(room * 16) },
    deformerLast: { value: new Float32Array(room * 16) },
    deformerData: { value: new Float32Array(room * 4) },
    deformerStart: { value: new Float32Array(room * 4) },
    stacks: { value: new Float32Array(PREVIEW_WARPS * stackRoom(many)).fill(-1) },
    ...(many ? { stackSize: { value: new Float32Array(PREVIEW_WARPS) } } : {}), latticeOffsets: { value: null },
  };
}

/** The offsets texture for packed deformers, reusing `texture` when it fits. */
export function offsetsTexture(deformers: PreviewDeformers, texture?: THREE.DataTexture) {
  const rows = deformers.offsets.length / 4 / OFFSETS_WIDTH;
  const fresh = !texture || texture.image.height !== rows;
  if (!texture || texture.image.height !== rows) {
    texture?.dispose();
    texture = new THREE.DataTexture(new Float32Array(deformers.offsets.length), OFFSETS_WIDTH, rows, THREE.RGBAFormat, THREE.FloatType);
    texture.minFilter = texture.magFilter = THREE.NearestFilter;
  }
  // Uploaded again only when an offset changes (most frames none does).
  const data = texture.image.data as Float32Array;
  if (fresh || data.some((value, i) => value !== deformers.offsets[i])) { data.set(deformers.offsets); texture.needsUpdate = true; }
  return texture;
}

/** Defined in every shader of the 💀 display (the ray marcher and the warp
 * pass), so main.ts can tell their compile failures from others' (shader-errors.ts). */
export const SDF_DISPLAY_SHADER = 'ESPER_SDF_DISPLAY';

/** Warp textures, solved on the GPU as the deformers change. */
export function createWarpPass(renderer: THREE.WebGLRenderer) {
  const made = (flows: boolean, many: boolean) => {
    const uniforms = { ...deformerUniformValues(many), stack: { value: 0 }, layer: { value: 0 }, warpMin: { value: new THREE.Vector3() },
      warpMax: { value: new THREE.Vector3() }, tolerance: { value: 1e-12 } };
    return { uniforms, material: new THREE.ShaderMaterial({ uniforms, vertexShader: passVertex, fragmentShader: passFragment(flows), depthTest: false, depthWrite: false,
      defines: { [SDF_DISPLAY_SHADER]: '', ...(flows ? { FLOWS: '' } : {}), ...(many ? { MANY: '' } : {}) } }) };
  };
  // (Those for Fields that flow, and for many, are made only when first drawn with.)
  const programs = new Map<string, ReturnType<typeof made>>();
  const programFor = ({ flows, many }: Pick<PreviewDeformers, 'flows' | 'many'>) => {
    const name = `${flows} ${many}`; let program = programs.get(name);
    if (!program) programs.set(name, program = made(flows, many));
    return program;
  };
  // One triangle covering the target.
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const quad = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(geometry), camera = new THREE.Camera();
  quad.frustumCulled = false;
  const targets = new Map<string, { target: THREE.WebGL3DRenderTarget; signature: number[] }>();
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((value, i) => value === b[i]);
  // A warp's texture: how far each point of a box is moved back.
  const warpTarget = (size: number) => {
    const target = new THREE.WebGL3DRenderTarget(size, size, size,
      { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
    target.texture.wrapS = target.texture.wrapT = target.texture.wrapR = THREE.ClampToEdgeWrapping;
    return target;
  };
  let small: THREE.WebGL3DRenderTarget | null = null;
  return {
    /** What a soft pull's warp is solved with, to be built ahead of the first (program-queue.ts), and a target of its kind. */
    ahead(many: boolean) { return { material: programFor({ flows: true, many }).material, target: small ??= warpTarget(1) }; },
    /** Stack `stack` of `deformers` over `box`, solved again only when they
     * or the box changed since `key` last asked (one target per key). */
    warp(key: string, deformers: PreviewDeformers, offsets: THREE.DataTexture, stack: number, box: THREE.Box3): THREE.Data3DTexture {
      let entry = targets.get(key);
      if (!entry) targets.set(key, entry = { target: warpTarget(WARP_RESOLUTION), signature: [] });
      // What the warp depends on: the stack's deformers (with the lattices'
      // offsets) and the box.
      const room = stackRoom(deformers.many), order = Array.from(deformers.stacks.subarray(stack * room, stack * room + room));
      const signature = [...order, ...box.min.toArray(), ...box.max.toArray()];
      for (const d of order) if (d >= 0) {
        signature.push(...deformers.inverses.subarray(d * 16, d * 16 + 16), ...deformers.transforms.subarray(d * 16, d * 16 + 16), ...deformers.lasts.subarray(d * 16, d * 16 + 16), ...deformers.data.subarray(d * 4, d * 4 + 4));
        if (deformers.data[d * 4] < .5) {
          const [x, y, z] = deformers.data.subarray(d * 4 + 1, d * 4 + 4), start = deformers.starts[d * 4] * 4;
          signature.push(...deformers.offsets.subarray(start, start + x * y * z * 4));
        }
      }
      if (same(entry.signature, signature)) return entry.target.texture;
      entry.signature = signature;
      const { uniforms: u, material } = programFor(deformers);
      quad.material = material;
      setDeformerUniforms(u, deformers, offsets);
      u.stack.value = stack; u.warpMin.value.copy(box.min); u.warpMax.value.copy(box.max);
      // Lands within a millionth of the box.
      u.tolerance.value = (box.getSize(new THREE.Vector3()).length() * 1e-6) ** 2;
      const previous = renderer.getRenderTarget(), previousLayer = renderer.getActiveCubeFace(), autoClear = renderer.autoClear;
      renderer.autoClear = false;
      try {
        for (let layer = 0; layer < WARP_RESOLUTION; layer++) {
          u.layer.value = layer;
          renderer.setRenderTarget(entry.target, layer);
          renderer.render(quad, camera);
        }
      } finally {
        renderer.setRenderTarget(previous, previousLayer); renderer.autoClear = autoClear;
      }
      return entry.target.texture;
    },
    /** Frees the targets whose keys are not in `keep`. */
    retain(keep: Set<string>) {
      for (const [key, entry] of targets) if (!keep.has(key)) { entry.target.dispose(); targets.delete(key); }
    },
    dispose() { for (const entry of targets.values()) entry.target.dispose(); targets.clear(); small?.dispose(); for (const { material } of programs.values()) material.dispose(); programs.clear(); geometry.dispose(); },
  };
}
