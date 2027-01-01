import * as THREE from 'three';
import { pinGeometry, retireGeometry } from './geometry-leases';
import { parentOf } from './hierarchy';
import { bentBy, isCurve, isModifier, latticeData, latticeDivisions } from './modifier-objects';
import { latticeGeometry, symmetryGeometry } from './modifier-math';
import { curveGeometry, curveArrayCost, sampleCurve } from './curve-geometry';
import { radialGeometry, radialArrayCost } from './radial';
import type { ArrayCost } from './array-geometry';
import { fieldGeometry } from './field';
import { instanceMembers, isHierarchySource, isInstance, resolveInstanceSources } from './instances';
import { mergeMembers } from './instance-geometry';
import { wireDisplay } from './wire-display';
import { clearScatterStatus, normalizeScatter, pieceExtent, setScatterStatus, scatterPieces, scatterPlacements, scatterSurface, scatterTarget, type Placement } from './scatter';
import { copiesThatFit, transformedCopies } from './array-geometry';
import { isGridShape } from './grid-shape';

// Source buffers are immutable. Instances borrow their source's evaluated mesh;
// only buffers produced by this object's own modifiers belong to this object.
export type Evaluation = {
  release?: () => void;
  source: THREE.BufferGeometry; output: THREE.BufferGeometry; owned: boolean;
  applied: Set<string>; key: string;
  frames: THREE.Mesh[];
  arrays: { modifier: THREE.Mesh; cost: ArrayCost }[];
};
const evaluated = new WeakMap<THREE.Mesh, Evaluation>();
export const evaluatedGeometry = (object: THREE.Mesh) => evaluated.get(object);
export function sourceGeometry(object: THREE.Mesh) {
  const state = evaluated.get(object);
  return state && object.geometry === state.output ? state.source : object.geometry;
}
const materialsOf = (mesh: THREE.Mesh) => Array.isArray(mesh.material) ? mesh.material : [mesh.material];
const appearanceKey = (mesh: THREE.Mesh) => [mesh.userData.shading, ...materialsOf(mesh).map(material =>
  [material.uuid, material.version, wireDisplay(material)])];

// How far inside its plane a Symmetry cuts a form's own surface (symmetryGeometry), in the Symmetry's own units: this
// share of the step the form was sampled at, so the same for every shape of one form. 0 for any other surface. (It matters
// little: of 60 random forms that stand flush against a mirror or lean on it, 48 pass the print check at this share, and
// 42 to 49 at others from an eighth to a 128th.)
const MIRROR_SHARE = 1 / 32;
function mirrorNear(surface: THREE.BufferGeometry, symmetry: THREE.Mesh, grown: number) {
  const step = surface.userData.sdfStep as number | undefined;
  if (!step) return 0;
  const [x, , , , y, , , , z] = symmetry.matrixWorld.clone().invert().elements;
  return step * grown * MIRROR_SHARE * Math.hypot(x, y, z);
}

/** `letGo`: how an Instance's material is let go when it takes its source's new look (the page's way keeps a shader
 * program it is the last to hold: program-keeper.ts). Let go at once if not given. */
export function createModifiers(objects: THREE.Mesh[], report: (message: string) => void = () => {},
  generatedGeometry: (object: THREE.Mesh) => THREE.BufferGeometry | undefined = () => undefined,
  shared: (object: THREE.Mesh) => Evaluation | null | undefined = () => undefined,
  letGo: (material: THREE.Material) => unknown = material => material.dispose()) {
  const owned = new Set<THREE.Mesh>();
  const appearances = new WeakMap<THREE.Mesh, string>();
  const arrayCosts = new Map<THREE.Mesh, ArrayCost[]>();
  let previous = '', identities: THREE.Mesh[] = [], previousTargets: THREE.Mesh[] = [];
  // The last update's signature and its two parts (see `update`).
  const signed = { signature: '', matrices: '[]', rest: '', values: new Float64Array(0) };
  const parameters = (object: THREE.Mesh) => [object.userData.lattice, object.userData.field,
    object.userData.fieldTargets, object.userData.unbentBy, object.userData.curve, object.userData.radial, object.userData.instanceSourceId, object.userData.scatter];
  // Each Scatter object's layout, kept while nothing it depends on changes.
  const layouts = new WeakMap<THREE.Mesh, { key: string; placements: Placement[] }>();
  // This piece's copies: its share of the Scatter object's layout, each
  // expressed in the piece's own frame. No target keeps the piece as it is.
  function scatterGeometry(output: THREE.BufferGeometry, piece: THREE.Mesh, scatter: THREE.Mesh,
    context: { target: THREE.Mesh | null; pieces: THREE.Mesh[] }, pieceBase: (piece: THREE.Mesh) => THREE.BufferGeometry) {
    const { target, pieces } = context;
    if (!target) {
      setScatterStatus(scatter.uuid, 'Pick a surface to cover, or parent the Scatter object to a model.');
      return output;
    }
    const data = normalizeScatter(scatter.userData.scatter);
    scatter.updateWorldMatrix(true, false); target.updateWorldMatrix(true, false);
    for (const other of pieces) other.updateWorldMatrix(true, false);
    const extents = pieces.map(other => pieceExtent(other === piece ? output : pieceBase(other), other.matrixWorld, scatter.matrixWorld));
    const key = JSON.stringify([data, target.geometry.uuid, target.matrixWorld.elements, scatter.matrixWorld.elements, extents]);
    let layout = layouts.get(scatter);
    if (layout?.key !== key) {
      layout = { key, placements: scatterPlacements(data, target.geometry, target.matrixWorld, scatter.matrixWorld, extents) };
      layouts.set(scatter, layout);
    }
    setScatterStatus(scatter.uuid, `${layout.placements.length} of ${data.count} copies on ${target.name || target.userData.kind}`
      + `${layout.placements.length < data.count ? ' · No room for more: raise Overlap, shrink the pieces, or widen the area' : ''}`
      + ` · ${pieces.length} piece${pieces.length === 1 ? '' : 's'}`);
    let mine = layout.placements.filter(placement => pieces[placement.piece] === piece);
    const fit = copiesThatFit(output);
    if (mine.length > fit) {
      // (A piece with no surface, such as a cutter, has nothing to copy: no limit to name.)
      if (output.getAttribute('position')?.count) report(`${scatter.name || 'Scatter'}: ${piece.name || 'a piece'} shows ${fit} of ${mine.length} copies within the memory limit. Use fewer copies or a lighter piece.`);
      mine = mine.slice(0, fit);
    }
    const toPiece = piece.matrixWorld.clone().invert(), fromPiece = scatter.matrixWorld.clone().invert().multiply(piece.matrixWorld);
    return transformedCopies(output, mine.map(placement => toPiece.clone().multiply(placement.matrix).multiply(fromPiece)));
  }
  return {
    frames: (object: THREE.Mesh) => evaluated.get(object)?.frames ?? [],
    arrayCost(modifier: THREE.Mesh): ArrayCost | undefined {
      const costs = arrayCosts.get(modifier);
      if (!costs?.length) return undefined;
      return costs.reduce((total, cost) => ({
        requestedCopies: cost.requestedCopies, sourceVertices: total.sourceVertices + cost.sourceVertices,
        outputVertices: total.outputVertices + cost.outputVertices, outputIndices: total.outputIndices + cost.outputIndices,
        outputBytes: total.outputBytes + cost.outputBytes, maxCopies: Math.min(total.maxCopies, cost.maxCopies),
        exceeded: total.exceeded || cost.exceeded,
      }), { requestedCopies: costs[0].requestedCopies, sourceVertices: 0, outputVertices: 0, outputIndices: 0,
        outputBytes: 0, maxCopies: 64, exceeded: false });
    },
    dispose() {
      for (const object of owned) { const state = evaluated.get(object)!; if (state.owned) retireGeometry(state.output); state.release?.(); evaluated.delete(object); }
      owned.clear(); arrayCosts.clear(); previous = ''; identities = []; previousTargets = [];
    },
    /** The scene's objects have been made anew, each under the id it had (Undo, Redo: main.ts restoreScene). Those whose
     * surfaces the mesher supplies (`shared`) keep the one they had until it supplies the next, as after any other
     * change: a linked copy of a group is made of what the group's shapes have. */
    renew() {
      const made = new Map(objects.map(mesh => [mesh.uuid, mesh]));
      for (const object of [...owned]) {
        const state = evaluated.get(object)!, now = made.get(object.uuid);
        if (!state.release || !now || now === object) continue;
        evaluated.delete(object); owned.delete(object);
        evaluated.set(now, { ...state, source: now.geometry, frames: state.frames.flatMap(frame => made.get(frame.uuid) ?? []) }); now.geometry = state.output; owned.add(now);
      }
    },
    update(targets: THREE.Mesh[] = objects) {
      // The signature: every matrix written out (most of its length), then
      // the rest. The matrices are written again only when one differs from
      // the last update's as a number, and while neither part changes the
      // signature is the last update's own text.
      const rest = JSON.stringify(objects.map(object => {
        object.updateWorldMatrix(true, false);
        return [object.uuid, object.name, object.userData.parentId,
          sourceGeometry(object).uuid, generatedGeometry(object)?.uuid, shared(object)?.output.uuid, shared(object)?.key, parameters(object), appearanceKey(object)];
      }));
      let moved = signed.values.length !== objects.length * 16;
      if (moved) signed.values = new Float64Array(objects.length * 16);
      for (let i = 0, at = 0; i < objects.length; i++) {
        const matrix = objects[i].matrixWorld.elements;
        for (let j = 0; j < 16; j++, at++) if (signed.values[at] !== matrix[j]) { signed.values[at] = matrix[j]; moved = true; }
      }
      if (moved) signed.matrices = JSON.stringify(objects.map(object => object.matrixWorld.elements));
      if (moved || rest !== signed.rest) { signed.rest = rest; signed.signature = signed.matrices + rest; }
      const signature = signed.signature;
      if (targets.length === previousTargets.length && targets.every((target, i) => target === previousTargets[i]) && signature === previous && objects.length === identities.length && objects.every((object, i) => object === identities[i])) return;
      previous = signature; identities = [...objects]; previousTargets = [...targets];
      arrayCosts.clear();
      for (const object of owned) if (!objects.includes(object)) {
        const state = evaluated.get(object)!;
        if (state.owned) retireGeometry(state.output); state.release?.();
        evaluated.delete(object); owned.delete(object);
      }
      // A Scatter object's line is set as its pieces are laid out; with none left, its old count goes.
      for (const object of objects) if (object.userData.kind === 'scatter' && !scatterPieces(object, objects).length) clearScatterStatus(object.uuid);
      // (A soft Field moves its Cage's points and bends nothing: cage-fields.ts.)
      const scopes = objects.filter(object => object.userData.kind === 'lattice' || object.userData.kind === 'field' && !object.userData.field?.soft)
        .map(object => ({ object, targets: bentBy(object, objects) }));
      const links = resolveInstanceSources(objects), done = new Set<THREE.Mesh>();
      // How much larger a linked copy stands than what its surface was made for, the first of a chain of copies: so much
      // longer are the steps of that surface (`sdfStep`) on it. 1 for what is no copy.
      const grownBy = (object: THREE.Mesh) => {
        let first = object; while (isInstance(first) && links.get(first)) first = links.get(first)!;
        return first === object ? 1 : object.matrixWorld.getMaxScaleOnAxis() / (first.matrixWorld.getMaxScaleOnAxis() || 1);
      };
      function evaluate(object: THREE.Mesh) {
        if (done.has(object)) return;
        done.add(object); // Resolver has already rejected cycles.
        if (isModifier(object) || object.userData.kind === 'null') return;
        const linked = isInstance(object) ? links.get(object) ?? null : null;
        if (linked) evaluate(linked);
        // A picked group: the instance shows every model in its hierarchy.
        const hierarchy = !!linked && isHierarchySource(object, linked, objects);
        const members = linked ? instanceMembers(object, linked, objects) : [];
        if (hierarchy) members.forEach(evaluate);
        if (isInstance(object)) {
          const picked = typeof object.userData.instanceSourceId === 'string';
          const name = (mesh: THREE.Mesh) => mesh.name || mesh.userData.kind;
          object.userData.instanceStatus = !linked
            ? picked ? 'The picked source is gone or contains this instance: pick another, or clear it to use the outliner link'
              : 'No source: pick one, or use a model parent or first model sibling'
            : hierarchy ? `Linked to ${name(linked)} and its hierarchy (${members.length} model${members.length === 1 ? '' : 's'})`
            : `Linked to ${name(linked)}${picked ? ' (picked)' : ''}`;
          const look = members[0];
          if (look) {
            const key = JSON.stringify(appearanceKey(look));
            if (appearances.get(object) !== key) {
              const borrowed = new Set(materialsOf(look));
              for (const material of materialsOf(object)) if (!borrowed.has(material)) letGo(material);
              object.material = Array.isArray(look.material) ? look.material.map(material => material.clone()) : look.material.clone();
              object.userData.shading = look.userData.shading;
              appearances.set(object, key);
            }
          }
        }
        const supplied = shared(object);
        if (supplied !== undefined) {
          const old = evaluated.get(object);
          if (supplied) {
            if (old?.output !== supplied.output || !old.release) {
              const release = pinGeometry(supplied.output);
              evaluated.set(object, { ...supplied, source: sourceGeometry(object), owned: false, release });
              object.geometry = supplied.output; owned.add(object);
              if (old?.owned && old.output !== supplied.output) retireGeometry(old.output);
              old?.release?.();
            }
            else evaluated.set(object, { ...supplied, source: sourceGeometry(object), owned: false, release: old.release });
            for (const entry of supplied.arrays) {
              const costs = arrayCosts.get(entry.modifier) ?? []; costs.push(entry.cost); arrayCosts.set(entry.modifier, costs);
            }
          }
          return;
        }
        const source = sourceGeometry(object);
        let base = linked && !hierarchy ? linked.geometry : generatedGeometry(object) ?? source;
        // A picked hierarchy's merged surface already carries what every
        // member with a surface has applied (a Radial or Symmetry above them
        // all), as a single source's carries its own.
        const merged = hierarchy ? members.filter(member => member.geometry.getAttribute('position')?.count).map(member => evaluated.get(member)?.applied ?? new Set<string>()) : [];
        const inherited = hierarchy ? new Set<string>(merged.length ? [...merged[0]].filter(id => merged.every(applied => applied.has(id))) : [])
          : linked ? evaluated.get(linked)?.applied ?? new Set<string>() : new Set<string>(base.userData.appliedModifiers ?? []);
        // The merged hierarchy follows its members' surfaces and placements.
        const membership = hierarchy ? members.map(member => {
          member.updateWorldMatrix(true, false);
          return [member.geometry.uuid, member.matrixWorld.elements, linked!.matrixWorld.elements];
        }) : null;
        const stack = scopes.filter(scope => scope.targets.has(object)).map(scope => scope.object);
        stack.push(...objects.filter(modifier => isCurve(modifier) && parentOf(modifier, objects) === object));
        // A Scatter object copies its direct child models over its target.
        // It is their innermost parent, so it acts before the Symmetries and
        // Radials above it, which then mirror or repeat the whole layout.
        const scatterParent = parentOf(object, objects);
        const scatter = scatterParent?.userData.kind === 'scatter' && scatterPieces(scatterParent, objects).includes(object) ? scatterParent : null;
        // Its surface is judged as evaluated: one listed below the pieces, or
        // just opened (an SDF shape, an instance: an empty seed till then).
        const surface = scatter ? scatterSurface(scatter, objects) : null;
        if (surface) evaluate(surface);
        const scatterContext = scatter ? { target: scatterTarget(scatter, objects), pieces: scatterPieces(scatter, objects) } : null;
        if (scatter) stack.push(scatter);
        for (let parent = parentOf(object, objects); parent; parent = parentOf(parent, objects)) {
          if (parent.userData.kind === 'symmetry' || parent.userData.kind === 'radial') stack.push(parent);
        }
        // Volume Fields are evaluated before Boolean sampling in the CPU worker.
        // Unsupported volume stacks report an error and retain the last result;
        // never deform a completed cut a second time on the interface thread.
        const unique = isGridShape(object) ? [] : stack.filter(modifier => !inherited.has(modifier.uuid)
          && !(base.userData.preBooleanDeformation && String(object.userData.kind).startsWith('sdf-')
            && ['field', 'lattice'].includes(modifier.userData.kind)));
        const pieceBase = (piece: THREE.Mesh) => generatedGeometry(piece) ?? sourceGeometry(piece);
        const scatterKey = scatterContext ? [scatterContext.target?.uuid, scatterContext.target?.geometry.uuid,
          scatterContext.target?.matrixWorld.elements, scatterContext.pieces.map(piece => [piece.uuid, pieceBase(piece).uuid, piece.matrixWorld.elements])] : null;
        const key = JSON.stringify([hierarchy ? membership : base.uuid, linked?.uuid, [...inherited], object.matrixWorld.elements,
          unique.map(modifier => [modifier.uuid, modifier.matrixWorld.elements, parameters(modifier)]), scatterKey]);
        const old = evaluated.get(object);
        const recordCost = ({ modifier, cost }: { modifier: THREE.Mesh; cost: ArrayCost }) => {
          const costs = arrayCosts.get(modifier) ?? []; costs.push(cost); arrayCosts.set(modifier, costs);
        };
        if (old?.key === key && object.geometry === old.output) { old.arrays.forEach(recordCost); return; }
        if (hierarchy) base = mergeMembers(members, linked!, grownBy);
        let output = base, outputOwned = hierarchy;
        const grown = grownBy(object), arrays: Evaluation['arrays'] = [];
        const applied = new Set(inherited);
        for (const modifier of unique) {
          if (Math.abs(modifier.matrixWorld.determinant()) < 1e-12) continue;
          const frame = modifier.matrixWorld.clone().invert().multiply(object.matrixWorld);
          let cost = isCurve(modifier) ? curveArrayCost(output, modifier.userData.curve)
            : modifier.userData.kind === 'radial' ? radialArrayCost(output, modifier.userData.radial) : undefined;
          // A path with no length (one knot, or none yet) copies nothing, so it is over no limit.
          // (Its length is measured only when its copies would be over, so an ordinary path is not measured twice.)
          if (cost?.exceeded && isCurve(modifier) && !sampleCurve(modifier.userData.curve, 1).length) cost = undefined;
          if (cost) {
            const entry = { modifier, cost }; arrays.push(entry); recordCost(entry);
            if (cost.exceeded) {
              const minimum = modifier.userData.kind === 'radial' ? 2 : 1;
              const remedy = cost.maxCopies >= minimum ? `Use up to ${cost.maxCopies} copies at this detail, or a lighter source.`
                : 'Use a lighter source mesh or lower SDF primitive detail in View.';
              report(`${modifier.name || 'Array'} skipped: ${cost.requestedCopies} copies exceed the array memory limit. ${remedy}`);
            }
          }
          const next = modifier.userData.kind === 'scatter' ? scatterGeometry(output, object, modifier, scatterContext!, pieceBase)
            : modifier.userData.kind === 'field' ? fieldGeometry(output, frame, modifier.userData.field)
            : modifier.userData.kind === 'radial' ? radialGeometry(output, object.matrixWorld, modifier.matrixWorld, modifier.userData.radial)
            : isCurve(modifier) ? curveGeometry(output, object.matrixWorld, modifier.matrixWorld, modifier.userData.curve)
            : modifier.userData.kind === 'lattice' ? latticeGeometry(output, frame, latticeData(modifier).offsets, latticeDivisions(modifier)) : symmetryGeometry(output, frame, mirrorNear(output, modifier, grown));
          if (next !== output) {
            // Derived SDF surfaces still need Float32 seam cleanup on export.
            if (output.userData.sdfSmoothNormals) Object.assign(next.userData, { sdfSmoothNormals: true, sdfStep: output.userData.sdfStep, sdfCopied: true });
            if (outputOwned) retireGeometry(output);
            output = next; outputOwned = output !== base;
          }
          applied.add(modifier.uuid);
        }
        object.geometry = output;
        evaluated.set(object, { source, output, owned: outputOwned, applied, key, arrays, frames: stack }); owned.add(object);
        if (old?.owned && old.output !== output) retireGeometry(old.output);
        old?.release?.();
      }
      targets.forEach(evaluate);
    },
  };
}
