import { configureAffineBounds } from './affine-bounds';
import * as THREE from 'three';
import { pinGeometry, geometryBytes, isRetiredGeometry } from './geometry-leases';
import { resolveInstanceSources, isInstance } from './instances';
import { sourceGeometry } from './modifiers';

/** `unmade`: the model has not been meshed, and this only stands in (its import, or nothing). */
export type CapturedSurface = { geometry: THREE.BufferGeometry; pose: THREE.Matrix4; frames: Map<THREE.Mesh, THREE.Matrix4>; unmade?: boolean };
export type DisplayGroup = { members: THREE.Mesh[]; dependencies?: THREE.Mesh[]; ready: boolean; captured?: Map<THREE.Mesh, CapturedSurface> };
type Snapshot = {
  proxy: THREE.Mesh; geometry: THREE.BufferGeometry; release: () => void;
  capture?: CapturedSurface;
  /** It was on the screen in the last frame, with nothing drawn in its place. */
  seen?: boolean;
  pose: THREE.Matrix4; frames: Map<THREE.Mesh, THREE.Matrix4>;
};
const equal = (a: THREE.Matrix4, b: THREE.Matrix4) => a.elements.every((n, i) => Math.abs(n - b.elements[i]) < 1e-9);

// Modeling geometry and poses remain authoritative and are never mutated for
// rendering. Proxies borrow one completed post-modifier revision, including its
// pose; instances continue borrowing only authoritative evaluated geometry.
export function createDisplaySnapshots(scene: THREE.Scene, objects: THREE.Mesh[], frames: (mesh: THREE.Mesh) => THREE.Mesh[] = () => []) {
  const records = new Map<THREE.Mesh, Snapshot>(), models = new WeakMap<THREE.Object3D, THREE.Mesh>();
  const rendered: THREE.Mesh[] = [];
  // The surfaces told of so far that only stand in for models not meshed yet.
  const standIns = new WeakSet<THREE.BufferGeometry>();
  let revision = 0;
  function remove(mesh: THREE.Mesh, record: Snapshot) {
    record.proxy.removeFromParent(); record.release(); records.delete(mesh);
  }
  /** Whether a surface was made of the model: it neither stands in nor is the model's own import. (Asked of the surface,
   * which can have come here without a capture.) */
  const made = (mesh: THREE.Mesh, record: Snapshot) => !standIns.has(record.geometry) && record.geometry !== sourceGeometry(mesh);
  const api = {
    surface: (mesh: THREE.Mesh) => records.get(mesh)?.proxy ?? mesh,
    /** Whether the model has a surface that was made of it, be it an empty one, where it lies buried in others. */
    made: (mesh: THREE.Mesh) => { const record = records.get(mesh); return !!record && made(mesh, record); },
    selectionCandidate(mesh: THREE.Mesh) {
      const displayed = api.surface(mesh);
      // Empty SDF owners can still expose a live operand cage on the model.
      const surface = !displayed.geometry.getAttribute('position')?.count && mesh.children.some(child => child.visible) ? mesh : displayed;
      surface.updateWorldMatrix(true, false);
      return { id: mesh.uuid, position: new THREE.Vector3().setFromMatrixPosition(surface.matrixWorld), bounds: new THREE.Box3().setFromObject(surface) };
    },
    model: (surface: THREE.Object3D) => models.get(surface) ?? surface as THREE.Mesh,
    get revision() { return revision; },
    get rendered() { return rendered; },
    get retainedBytes() { return geometryBytes([...records.values()].map(record => record.geometry)); },
    get retiredBytes() { return geometryBytes([...records.values()].map(record => record.geometry).filter(isRetiredGeometry)); },
    get snapshotCount() { return records.size; },
    /** `begun`: whether the mesher has taken the scene in since it let go of all (progressive-sdf.ts). */
    update(groups: DisplayGroup[], begun = true) {
      let changed = false;
      const readiness = new Map<THREE.Mesh, boolean>(), peers = new Map<THREE.Mesh, THREE.Mesh[]>(), dependencies = new Map<THREE.Mesh, THREE.Mesh[]>();
      for (const group of groups) {
        const members = new Set(group.members), operands = (group.dependencies ?? []).filter(frame => !members.has(frame));
        for (const mesh of group.members) { readiness.set(mesh, group.ready); peers.set(mesh, group.members); dependencies.set(mesh, operands); }
      }
      const captured = new Map(groups.flatMap(group => [...group.captured ?? []]));
      for (const { geometry, unmade } of captured.values()) if (unmade) standIns.add(geometry);
      const links = resolveInstanceSources(objects);
      const visit = (mesh: THREE.Mesh, seen = new Set<THREE.Mesh>()): boolean | undefined => {
        if (readiness.has(mesh)) return readiness.get(mesh);
        if (!isInstance(mesh) || seen.has(mesh)) return undefined;
        seen.add(mesh); const source = links.get(mesh), ready = source ? visit(source, seen) : undefined;
        if (ready !== undefined) { readiness.set(mesh, ready); peers.set(mesh, [mesh]); }
        return ready;
      };
      objects.forEach(mesh => visit(mesh));
      for (const [mesh, record] of records) if (!objects.includes(mesh) || begun && !readiness.has(mesh)) { remove(mesh, record); changed = true; }
      // Capture all complete members before deriving common transforms.
      for (const [mesh, ready] of readiness) {
        mesh.updateWorldMatrix(true, false);
        let record = records.get(mesh);
        if (!record) {
          const proxy = new THREE.Mesh(mesh.geometry, mesh.material); proxy.matrixAutoUpdate = false; configureAffineBounds(proxy);
          scene.add(proxy); models.set(proxy, mesh);
          record = { proxy, geometry: mesh.geometry, release: pinGeometry(mesh.geometry), pose: mesh.matrixWorld.clone(), frames: new Map() };
          records.set(mesh, record); changed = true;
        }
        const capture = captured.get(mesh);
        // (A made surface that is seen makes way for a made one only. After an Undo the page first hears from the display
        // what it can draw, and the mesher, asked before that, has left everything to it.)
        const stays = capture?.unmade && record.seen && made(mesh, record);
        if (capture && record.capture !== capture && !stays) {
          const release = pinGeometry(capture.geometry); record.release(); record.release = release;
          record.geometry = capture.geometry; record.pose.copy(capture.pose); record.frames = new Map(capture.frames); record.capture = capture;
        } else if (!capture && ready) {
          record.capture = undefined;
          if (record.geometry !== mesh.geometry) {
            const release = pinGeometry(mesh.geometry); record.release(); record.release = release; record.geometry = mesh.geometry;
          }
          record.pose.copy(mesh.matrixWorld);
          const operands = dependencies.get(mesh) ?? [];
          const currentFrames = new Set([...frames(mesh), ...operands, ...operands.flatMap(frames)]);
          for (const frame of record.frames.keys()) if (!currentFrames.has(frame)) record.frames.delete(frame);
          for (const frame of currentFrames) {
            frame.updateWorldMatrix(true, false);
            const pose = record.frames.get(frame) ?? new THREE.Matrix4(); pose.copy(frame.matrixWorld); record.frames.set(frame, pose);
          }
        }
      }
      const commonTransforms = new Map<THREE.Mesh[], boolean>();
      for (const [mesh, record] of records) {
        const delta = mesh.matrixWorld.clone().multiply(record.pose.clone().invert());
        const members = peers.get(mesh) ?? [mesh];
        let common = commonTransforms.get(members);
        if (common === undefined) {
          common = Math.abs(record.pose.determinant()) >= 1e-12;
          for (const member of members) {
            const previous = records.get(member);
            if (!previous || Math.abs(previous.pose.determinant()) < 1e-12 ||
              !equal(delta, member.matrixWorld.clone().multiply(previous.pose.clone().invert()))) common = false;
            for (const [frame, pose] of previous?.frames ?? []) {
              frame.updateWorldMatrix(true, false);
              if (!objects.includes(frame) || Math.abs(pose.determinant()) < 1e-12 || !equal(delta, frame.matrixWorld.clone().multiply(pose.clone().invert()))) common = false;
            }
          }
          commonTransforms.set(members, common);
        }
        const proxy = record.proxy;
        const oldMatrix = proxy.matrixWorld.clone();
        if (proxy.geometry !== record.geometry || proxy.visible !== mesh.visible) changed = true;
        proxy.geometry = record.geometry; proxy.material = mesh.material; proxy.userData = mesh.userData;
        proxy.visible = mesh.visible; proxy.layers.mask = mesh.layers.mask; proxy.renderOrder = mesh.renderOrder;
        // Scene is the display parent; never attach proxies to modeling parents.
        scene.updateWorldMatrix(true, false);
        proxy.matrix.copy(scene.matrixWorld).invert().multiply(common ? mesh.matrixWorld : record.pose);
        proxy.matrixWorldNeedsUpdate = true; proxy.updateWorldMatrix(false, true);
        if (!equal(oldMatrix, proxy.matrixWorld)) changed = true;
      }
      if (changed) revision++;
      rendered.splice(0, rendered.length, ...objects.map(api.surface));
    },
    /** The scene's objects have been made anew, each under the id it had (Undo, Redo: main.ts restoreScene). What shows of
     * them stays on show, as after any other change, until they are meshed again: a form of many Cages takes seconds. */
    renew() {
      const made = new Map(objects.map(mesh => [mesh.uuid, mesh])), shown = [...records]; records.clear();
      for (const [mesh, record] of shown) {
        const now = made.get(mesh.uuid);
        if (!now) { remove(mesh, record); continue; }
        records.set(now, record); models.set(record.proxy, now);
        record.frames = new Map([...record.frames].map(([frame, pose]) => [made.get(frame.uuid) ?? frame, pose]));
      }
    },
    // `hidden`: models another drawing stands in for this frame (the GPU
    // drag preview, sdf-raymarch.ts); their surfaces and outlines are left out.
    render(draw: () => void, hidden: readonly THREE.Mesh[] = []) {
      // Only suppress duplicate model surfaces during the synchronous draw.
      // Clipboard/history/input always see the authoritative layer mask.
      const elsewhere = new Set(hidden); for (const [mesh, record] of records) record.seen = mesh.visible && !elsewhere.has(mesh);
      const masks = new Map<THREE.Object3D, number>();
      const mask = (object: THREE.Object3D) => { if (!masks.has(object)) { masks.set(object, object.layers.mask); object.layers.mask = 0; } };
      try {
        for (const mesh of records.keys()) mask(mesh);
        // (One with no snapshot draws as the model itself: a shape just set to
        // cut, say, which no surface is kept for, still holds the piece it
        // was last meshed with until the mesher is done again. The model
        // alone: its guides, its children, still draw.)
        for (const mesh of hidden) { const record = records.get(mesh); if (record) record.proxy.traverse(mask); else mask(mesh); }
        draw();
      } finally { for (const [object, value] of masks) object.layers.mask = value; }
    },
    dispose() { for (const [mesh, record] of records) remove(mesh, record); rendered.length = 0; },
  };
  return api;
}
