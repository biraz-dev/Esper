import type { Mesh } from 'three';
import { normalizeField } from './field';
import { parentOf, withDescendants } from './hierarchy';
import { isCurve, latticeData, latticeDivisions } from './modifier-objects';
import type { SDFDeformation } from './sdf-job';
import { passMemo, passMemo2 } from './update-pass';

/** What a lattice or a Field is set to bend, each with all beneath it: its parent, or those it names among its
 * parent and its siblings. */
export function bendTargets(modifier: Mesh, objects: Mesh[]): Mesh[] {
  const bindings: string[] | null = modifier.userData.kind === 'lattice'
    ? latticeData(modifier).targets : modifier.userData.fieldTargets ?? null;
  const parent = parentOf(modifier, objects);
  return bindings === null ? parent ? [parent] : [] : objects.filter(object => bindings.includes(object.uuid)
    && (parent === object || parentOf(object, objects) === parent));
}

// Match the editable graph's child/sibling bindings. Render decorations are
// Object3D children, not modeling objects, and never enter this stack.
export function scopedModifiers(mesh: Mesh, objects: Mesh[]): Mesh[] {
  // The scene's lattices, Fields and curves, and what each lattice or Field
  // bends, worked out once per update pass (update-pass.ts).
  const candidates = passMemo('scoped-modifiers', objects, () => ({
    deformers: objects.filter(object => object.userData.kind === 'lattice' || object.userData.kind === 'field'),
    curves: objects.filter(isCurve),
  }));
  const stack: Mesh[] = [];
  for (const modifier of candidates.deformers) {
    const bent = passMemo2('modifier-targets', objects, modifier, () => new Set(withDescendants(bendTargets(modifier, objects), objects)));
    if (bent.has(mesh)) stack.push(modifier);
  }
  stack.push(...candidates.curves.filter(modifier => parentOf(modifier, objects) === mesh));
  const visited = new Set<Mesh>();
  for (let parent = parentOf(mesh, objects); parent && !visited.has(parent); parent = parentOf(parent, objects)) {
    visited.add(parent);
    if (parent.userData.kind === 'symmetry' || parent.userData.kind === 'radial') stack.push(parent);
  }
  return stack.filter(modifier => {
    modifier.updateWorldMatrix(true, false);
    return !(Math.abs(modifier.matrixWorld.determinant()) < 1e-12);
  });
}

/** The lattices and Fields bending an SDF, in order, whatever their current settings. */
export function deformers(mesh: Mesh, objects: Mesh[]): Mesh[] {
  return scopedModifiers(mesh, objects).filter(modifier => modifier.userData.kind === 'lattice' || modifier.userData.kind === 'field');
}

/** How far, in world units, a lattice moves any point: no farther than its
 * farthest moved cage point (its weights are positive and sum to one). */
export function latticeReach(lattice: Mesh): number {
  lattice.updateWorldMatrix(true, false);
  const e = lattice.matrixWorld.elements, offsets = latticeData(lattice).offsets;
  let reach = 0;
  for (let i = 0; i + 2 < offsets.length; i += 3) {
    const [x, y, z] = [offsets[i], offsets[i + 1], offsets[i + 2]];
    reach = Math.max(reach, Math.hypot(e[0] * x + e[4] * y + e[8] * z, e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z));
  }
  return reach;
}

export function deformationDescriptor(mesh: Mesh, objects: Mesh[]): SDFDeformation[] | undefined {
  return passMemo2('deformation-descriptor', objects, mesh, () => describeDeformation(mesh, objects));
}
function describeDeformation(mesh: Mesh, objects: Mesh[]): SDFDeformation[] | undefined {
  const result: SDFDeformation[] = [];
  for (const modifier of scopedModifiers(mesh, objects)) {
    const common = { id: modifier.uuid, matrix: modifier.matrixWorld.toArray() };
    if (modifier.userData.kind === 'field') {
      const data = normalizeField(modifier.userData.field);
      if (!data.strength || data.translation.every(value => value === 0) && data.rotation.every(value => value === 0)
        && data.scale.every(value => value === 1)) continue;
      result.push({ ...common, kind: 'field', data });
    } else if (modifier.userData.kind === 'lattice') {
      const offsets = [...latticeData(modifier).offsets];
      if (offsets.some(value => value !== 0)) result.push({ ...common, kind: 'lattice', offsets, divisions: [...latticeDivisions(modifier)] });
    }
  }
  return result.length ? result : undefined;
}
