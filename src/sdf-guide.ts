import * as THREE from 'three';
import { guidesShown } from './guides-view';
import { sourceGeometry } from './modifiers';
import { isCage, isGridShape, isGridShapeKind } from './grid-shape';
import { cageBounds, cageShown } from './cage-volumes';
import { primitiveShape, primitiveParameters, sampledContour } from './sdf-primitives';

type Guide = {
  canvas: HTMLCanvasElement; raycast: THREE.Mesh['raycast'];
  display?: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  selected: boolean; active: boolean; source?: string; pick?: THREE.Mesh['raycast'];
  // How the assembly holding it cuts (sdf-scope.ts): it then only cuts too.
  cutting?: 'subtract' | 'intersect';
};
const guides = new WeakMap<THREE.Mesh, Guide>();
const operator = (mesh: THREE.Mesh) => ['subtract', 'intersect'].includes(mesh.userData.sdf?.operation);
// How a frame's material is let go when the frame goes: at once, unless the page gives its own way, which keeps a
// shader program the material is the last to hold (program-keeper.ts). Each frame has a material of its own, made
// again at every undo: let go at once, the lines' program was compiled again in the frame after each undo and redo
// wherever a frame showed, and each time a lone cutter was set to add and back.
const atOnce = (material: THREE.Material) => { material.dispose(); };
let letGo: (material: THREE.Material) => unknown = atOnce;
/** Sets how the frames' materials are let go from now on (at once, if nothing is given). */
export function setSDFGuideRelease(release: (material: THREE.Material) => unknown = atOnce) { letGo = release; }

function geometry(mesh: THREE.Mesh) {
  const kind = mesh.userData.kind;
  if (isGridShapeKind(kind)) {
    // (A Cage's box: the surface it shows, cage-volumes.ts; nothing while it waits for its grid.)
    const cage = isCage(mesh) ? cageBounds(mesh) : undefined;
    if (cage?.isEmpty()) return new THREE.BufferGeometry();
    const source = cage ? undefined : sourceGeometry(mesh); source?.computeBoundingBox();
    const box = cage ?? source!.boundingBox!, size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
    const cube = new THREE.BoxGeometry(size.x, size.y, size.z);
    const edges = new THREE.EdgesGeometry(cube); cube.dispose(); edges.translate(center.x, center.y, center.z);
    return edges;
  }
  const p = primitiveParameters(kind, mesh.userData.sdf), vertices: number[] = [];
  const line = (a: number[], b: number[]) => vertices.push(...a, ...b);
  if (kind === 'sdf-cube') {
    const extent = [p.width / 2, p.height / 2, p.depth / 2];
    for (let axis = 0; axis < 3; axis++) for (const u of [-1, 1]) for (const v of [-1, 1]) {
      const a = [0, 0, 0], b = [0, 0, 0]; a[axis] = -extent[axis]; b[axis] = extent[axis];
      a[(axis + 1) % 3] = b[(axis + 1) % 3] = u * extent[(axis + 1) % 3];
      a[(axis + 2) % 3] = b[(axis + 2) % 3] = v * extent[(axis + 2) % 3];
      line(a, b);
    }
  } else if (kind === 'sdf-cone' || kind === 'sdf-cylinder') {
    const start = -p.sweep * Math.PI / 360, arc = p.sweep * Math.PI / 180;
    const point = (angle: number, radius: number, y: number) => [radius * Math.cos(angle), y, radius * Math.sin(angle)];
    for (const [radius, y] of [[p.bottomRadius, -p.height / 2], [p.topRadius, p.height / 2]]) {
      for (let i = 0; i < 48; i++) line(point(start + arc * i / 48, radius, y), point(start + arc * (i + 1) / 48, radius, y));
      if (p.sweep < 360) for (const angle of [start, start + arc]) line([0, y, 0], point(angle, radius, y));
    }
    for (let i = 0; i <= 4; i++) {
      const angle = start + arc * i / 4;
      line(point(angle, p.bottomRadius, -p.height / 2), point(angle, p.topRadius, p.height / 2));
    }
  } else if (kind === 'sdf-torus') {
    const start = -p.sweep * Math.PI / 360, arc = p.sweep * Math.PI / 180;
    const point = (angle: number, tube: number) => [(p.majorRadius + p.tubeRadius * Math.cos(tube)) * Math.cos(angle),
      p.tubeRadius * Math.sin(tube), (p.majorRadius + p.tubeRadius * Math.cos(tube)) * Math.sin(angle)];
    for (let tube = 0; tube < 4; tube++) for (let i = 0; i < 48; i++)
      line(point(start + arc * i / 48, tube * Math.PI / 2), point(start + arc * (i + 1) / 48, tube * Math.PI / 2));
    for (const angle of [start, start + arc]) for (let i = 0; i < 24; i++) line(point(angle, i * Math.PI / 12), point(angle, (i + 1) * Math.PI / 12));
  } else if (kind === 'sdf-polygon') {
    const contour = sampledContour(p.contour);
    for (const y of [-p.height / 2, p.height / 2]) for (let i = 0; i < contour.length; i++) {
      const a = contour[i], b = contour[(i + 1) % contour.length]; line([a[0], y, a[1]], [b[0], y, b[1]]);
    }
    for (const { position: [x, z] } of p.contour) line([x, -p.height / 2, z], [x, p.height / 2, z]);
  } else {
    for (let axis = 0; axis < 3; axis++) for (let i = 0; i < 48; i++) {
      const point = (angle: number) => { const q = [0, 0, 0]; q[(axis + 1) % 3] = p.radius * Math.cos(angle); q[(axis + 2) % 3] = p.radius * Math.sin(angle); return q; };
      line(point(i * Math.PI / 24), point((i + 1) * Math.PI / 24));
    }
  }
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
}
const sourceKey = (mesh: THREE.Mesh) => isCage(mesh) ? cageShown(mesh)?.key ?? '' : isGridShape(mesh) ? sourceGeometry(mesh).uuid : JSON.stringify([mesh.userData.kind, mesh.userData.sdf]);

/** Shows or hides the SDF guides of `meshes` (the scene's) as the view's Guides switch stands now (guides-view.ts);
 * later ones follow it as they are made or coloured. Hidden, they are not picked either. */
export function syncSDFGuidesShown(meshes: readonly THREE.Mesh[]) {
  for (const mesh of meshes) { const guide = guides.get(mesh); if (guide?.display) guide.display.visible = guideShows(mesh, guide.selected); }
}
// A hard cutter (a Line cut's box, far larger than what it cuts) shows its
// guide only while it is selected: it is shown, so that it cuts, without
// its frame across the view.
const guideShows = (mesh: THREE.Mesh, selected: boolean) => guidesShown() && (selected || !(operator(mesh) && mesh.userData.sdf?.hardCut === true));

export function colorSDFGuide(mesh: THREE.Mesh, selected: boolean, active = false) {
  const guide = guides.get(mesh);
  if (!guide) return;
  guide.selected = selected; guide.active = active;
  if (guide.display) {
    guide.display.visible = guideShows(mesh, selected);
    guide.display.material.color.setHex(active ? 0xffc675 : selected ? 0xf0783e : (guide.cutting ?? mesh.userData.sdf.operation) === 'subtract' ? 0xd58b83 : 0x82abc9);
    guide.display.material.opacity = selected ? .9 : .45;
  }
}

/** `cutting`: how the assembly holding it cuts, null for none; left out, as
 * before. `surfaced`: it shows without a mesh of its own (the GPU draws it),
 * so it needs no frame whatever its mesh. */
export function updateSDFGuide(mesh: THREE.Mesh, cutting?: 'subtract' | 'intersect' | null, surfaced = false) {
  const guide = guides.get(mesh);
  if (!guide) return;
  if (cutting !== undefined) guide.cutting = cutting ?? undefined;
  // Additive operands can be entirely buried in a union. Keep their frame
  // visible and pickable even when they own no exterior triangles.
  if (!operator(mesh) && !guide.cutting && (surfaced || mesh.geometry.getAttribute('position')?.count)) {
    guide.display?.removeFromParent(); guide.display?.geometry.dispose(); if (guide.display) letGo(guide.display.material);
    guide.display = undefined; mesh.raycast = guide.raycast; return;
  }
  if (guide.display && guide.source !== sourceKey(mesh)) {
    guide.display.geometry.dispose(); guide.display.geometry = geometry(mesh); guide.source = sourceKey(mesh);
  }
  if (!guide.display) {
    const material = new THREE.LineBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
    guide.display = new THREE.LineSegments(geometry(mesh), material);
    guide.source = sourceKey(mesh);
    guide.display.name = 'SDF operand guide'; guide.display.renderOrder = 3; mesh.add(guide.display);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), onRay = new THREE.Vector3(), onLine = new THREE.Vector3(), cameraPoint = new THREE.Vector3();
    guide.pick = (raycaster, hits) => {
      const camera = raycaster.camera, display = guide.display;
      if (!camera || !display || !display.visible) return;
      // (A Cage with no form yet has a frame with no lines at all, geometry(): nothing of it to pick.)
      const positions = display.geometry.getAttribute('position');
      if (!positions) return;
      display.updateWorldMatrix(true, false);
      for (let i = 0; i < positions.count; i += 2) {
        a.fromBufferAttribute(positions, i).applyMatrix4(display.matrixWorld);
        b.fromBufferAttribute(positions, i + 1).applyMatrix4(display.matrixWorld);
        const separation = raycaster.ray.distanceSqToSegment(a, b, onRay, onLine);
        const z = cameraPoint.copy(onLine).applyMatrix4(camera.matrixWorldInverse).z;
        if (z >= 0) continue;
        const projected = cameraPoint.copy(onLine).project(camera).z;
        if (projected < -1 || projected > 1) continue;
        const height = 2 / camera.projectionMatrix.elements[5] * (camera instanceof THREE.PerspectiveCamera ? -z : 1);
        const tolerance = height * 6 / Math.max(guide.canvas.clientHeight, 1);
        const distance = raycaster.ray.origin.distanceTo(onRay);
        if (separation <= tolerance ** 2 && distance >= raycaster.near && distance <= raycaster.far) hits.push({ distance, point: onLine.clone(), object: mesh });
      }
    };
    mesh.raycast = (raycaster, hits) => { guide.raycast.call(mesh, raycaster, hits); guide.pick?.call(mesh, raycaster, hits); };
  }
  colorSDFGuide(mesh, guide.selected, guide.active);
}

/** Whether the shape only cuts (a cutter, or a shape in an assembly): its guide draws on top and picks first. */
export function sdfGuideCuts(mesh: THREE.Mesh): boolean {
  return operator(mesh) || !!guides.get(mesh)?.cutting;
}

// Query the intentional operand cage separately from the completed surface.
export function pickSDFGuide(mesh: THREE.Mesh, raycaster: THREE.Raycaster, hits: THREE.Intersection[]) {
  const guide = guides.get(mesh);
  if (guide?.display && mesh.visible) guide.pick?.call(mesh, raycaster, hits);
}

export function setupSDFGuide(mesh: THREE.Mesh, canvas: HTMLCanvasElement) {
  if (!isGridShape(mesh) && !primitiveShape(mesh.userData.kind)) return;
  if (!guides.has(mesh)) guides.set(mesh, { canvas, raycast: mesh.raycast, selected: false, active: false });
  updateSDFGuide(mesh);
}

export function disposeSDFGuide(mesh: THREE.Mesh) {
  const guide = guides.get(mesh);
  if (!guide) return;
  guide.display?.removeFromParent(); guide.display?.geometry.dispose(); if (guide.display) letGo(guide.display.material);
  mesh.raycast = guide.raycast; guides.delete(mesh);
}
