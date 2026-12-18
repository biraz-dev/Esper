import type * as THREE from 'three';
import { isCage } from './grid-shape';

// What kind of object a Scene-list row is, as its icon says it: a mesh, an
// SDF primitive (its shape), a Cage (a form its points shape, the cage
// lab's), an SDF object made from a mesh (To SDF, or the Hollower's Bake
// SDF), a group (a null, by what it does to the SDFs inside it), a deformer,
// a path, an array, an instance. `type` groups them for colour; `operation`
// marks what cuts.

export type ObjectKindIcon = {
  /** A glyph of graphite-icons.ts. */
  icon: string;
  type: 'mesh' | 'primitive' | 'volume' | 'group' | 'modifier' | 'instance';
  /** What it does to the SDFs it meets, when it cuts. */
  operation: '' | 'subtract' | 'intersect';
  /** In words, for a tooltip. */
  label: string;
};

const PRIMITIVES: Record<string, string> = { sphere: 'sphere', cube: 'cube', cone: 'cone', cylinder: 'cylinder', torus: 'torus', polygon: 'polygon' };
const MODIFIERS: Record<string, [string, string]> = {
  lattice: ['lattice', 'Lattice deformer'], field: ['field', 'Field deformer'], symmetry: ['symmetry', 'Symmetry'],
  radial: ['radial', 'Radial array'], scatter: ['scatter', 'Scatter'], curve: ['bezier', 'Path'], circle: ['circle', 'Circle path'],
};

/** `holds`: whether anything is parented to it, where the caller knows already (the Scene list, asking of every row
 * at once); otherwise it is looked for in `objects`. Only a plain null's icon depends on it. */
export function objectKindIcon(object: THREE.Object3D, objects: readonly THREE.Object3D[] = [], holds?: boolean): ObjectKindIcon {
  const kind = String(object.userData.kind ?? ''), sdf = object.userData.sdf as { operation?: string; wall?: number } | undefined;
  const cuts = sdf?.operation === 'subtract' || sdf?.operation === 'intersect' ? sdf.operation : '';
  const how = cuts === 'subtract' ? ' · subtracts' : cuts === 'intersect' ? ' · intersects' : '';
  if (isCage(object)) {
    return { icon: 'cage', type: 'primitive', operation: cuts, label: `Cage${sdf?.wall ? ' · hollow, its own wall' : ''}${how}` };
  }
  if (kind === 'sdf-volume') {
    return { icon: 'convert-sdf', type: 'volume', operation: cuts, label: `SDF object (To SDF)${sdf?.wall ? ' · hollow, its own wall' : ''}${how}` };
  }
  if (kind.startsWith('sdf-')) {
    return { icon: PRIMITIVES[kind.slice(4)] ?? 'generic-command', type: 'primitive', operation: cuts, label: `SDF primitive${sdf?.wall ? ' · hollow, its own wall' : ''}${how}` };
  }
  if (kind === 'null') {
    if (sdf?.operation === 'shell') return { icon: 'shell', type: 'group', operation: '', label: 'Shell group · hollows the SDFs inside it' };
    if (sdf?.operation === 'panel') return { icon: 'panel-cut', type: 'group', operation: '', label: 'Panel cut' };
    if (cuts) return { icon: cuts, type: 'group', operation: cuts, label: `Cutting group · its SDFs ${cuts === 'subtract' ? 'subtract' : 'intersect'} as one` };
    const group = holds ?? objects.some(other => other.userData.parentId === object.uuid);
    return { icon: group ? 'group' : 'locator', type: 'group', operation: '', label: group ? 'Group' : 'Null' };
  }
  if (kind === 'instance') return { icon: 'instance', type: 'instance', operation: '', label: 'Linked instance' };
  const modifier = MODIFIERS[kind];
  if (modifier) return { icon: modifier[0], type: 'modifier', operation: '', label: modifier[1] };
  return { icon: 'wireframe', type: 'mesh', operation: '', label: kind === 'stl' ? 'Mesh (imported or baked)' : 'Mesh' };
}
