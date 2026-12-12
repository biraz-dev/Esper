import * as THREE from 'three';
import { withDescendants } from './hierarchy';
import { snapToWorkplaneGrid, worldSurfaceNormal, type SnapWorkplane } from './snap-math';

type Options = {
  canvas: HTMLCanvasElement;
  getCamera: () => THREE.Camera;
  getObjects: () => THREE.Mesh[];
  // Supply [] during pivot editing to permit snapping onto the owner's mesh.
  getMoving: () => THREE.Mesh[];
  getWorkplane: () => SnapWorkplane;
  getGridSpacing?: () => number;
  displaySurface?: (mesh: THREE.Mesh) => THREE.Mesh;
};
type State = { grid: boolean; point: boolean; surface: boolean; align: boolean };
type Result = { position: THREE.Vector3; normal?: THREE.Vector3 };
const helpers = new Set(['null', 'lattice', 'symmetry', 'curve', 'circle', 'radial']);
const tolerance = 12;

// Vertex projections are cached for the stationary geometry and camera. A drag
// therefore searches a few screen cells rather than every vertex on each move.
export function createSnapping(options: Options) {
  const { canvas } = options;
  const state: State = { grid: false, point: false, surface: false, align: false };
  const group = document.createElement('div');
  group.id = 'snap-controls';
  group.className = 'snap-controls'; group.setAttribute('role', 'group'); group.setAttribute('aria-label', 'Snapping');
  group.style.cssText = 'display:flex;gap:4px;align-items:center;flex-wrap:wrap';
  const buttons = new Map<keyof State, HTMLButtonElement>();
  for (const [key, label, title] of [
    ['grid', 'Grid snap', 'Snap the transform pivot to workplane grid coordinates; spacing is set in Settings'],
    ['point', 'Point snap', 'Snap to mesh vertices within 12 screen pixels'],
    ['surface', 'Surface snap', 'Drag the transform pivot along mesh surfaces'],
    ['align', 'Align normal', 'Align local +Y to the snapped surface normal'],
  ] as const) {
    const button = document.createElement('button'); button.type = 'button'; button.id = `snap-${key}`;
    button.textContent = label; button.title = title;
    button.onclick = () => { state[key] = !state[key]; sync(); };
    group.append(button); buttons.set(key, button);
  }
  const context = document.querySelector('#tool-context');
  if (context) context.append(group);
  else document.querySelector('[aria-label="Transform tools"]')?.after(group);
  const marker = document.createElement('div'); marker.setAttribute('aria-hidden', 'true');
  marker.style.cssText = 'position:absolute;width:9px;height:9px;border:1px solid #ffc675;border-radius:50%;box-shadow:0 0 0 2px #181a1e;transform:translate(-50%,-50%);pointer-events:none;z-index:6';
  marker.hidden = true; canvas.parentElement!.append(marker);
  function sync() {
    for (const [key, button] of buttons) button.setAttribute('aria-pressed', String(state[key]));
    buttons.get('align')!.disabled = !state.surface;
    buttons.get('align')!.hidden = !state.surface;
    marker.hidden = true;
  }
  sync();
  type Projection = { key: string; screen: Float32Array; cells: Map<number, number[]>; columns: number };
  const cache = new WeakMap<THREE.Mesh, Projection>();
  const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
  const point = new THREE.Vector3();
  const cellSize = tolerance * 2;

  function surfaces() {
    const objects = options.getObjects();
    const excluded = new Set(withDescendants(options.getMoving(), objects));
    return objects.filter(object => {
      object.updateWorldMatrix(true, false);
      return !excluded.has(object) && object.visible && !helpers.has(object.userData.kind) &&
        (options.displaySurface?.(object) ?? object).geometry.getAttribute('position')?.count > 0;
    }).map(object => options.displaySurface?.(object) ?? object).filter(object => Math.abs(object.matrixWorld.determinant()) > 1e-12);
  }
  function projection(object: THREE.Mesh, camera: THREE.Camera, width: number, height: number) {
    const positions = object.geometry.getAttribute('position');
    const version = positions instanceof THREE.InterleavedBufferAttribute ? positions.data.version : positions.version;
    const key = `${object.geometry.uuid}:${version}:${width},${height}:${object.matrixWorld.elements}:${camera.matrixWorld.elements}:${camera.projectionMatrix.elements}`;
    const previous = cache.get(object);
    if (previous?.key === key) return previous;
    const screen = new Float32Array(positions.count * 3), cells = new Map<number, number[]>();
    const columns = Math.ceil(width / cellSize) + 3;
    for (let i = 0; i < positions.count; i++) {
      point.fromBufferAttribute(positions, i).applyMatrix4(object.matrixWorld).project(camera);
      const x = (point.x + 1) / 2 * width, y = (1 - point.y) / 2 * height;
      screen[i * 3] = x; screen[i * 3 + 1] = y; screen[i * 3 + 2] = point.z;
      if (!Number.isFinite(x + y + point.z) || point.z < -1 || point.z > 1 || x < -tolerance || y < -tolerance || x > width + tolerance || y > height + tolerance) continue;
      const cell = (Math.floor(y / cellSize) + 1) * columns + Math.floor(x / cellSize) + 1;
      const entries = cells.get(cell) ?? []; entries.push(i); cells.set(cell, entries);
    }
    const result = { key, screen, cells, columns }; cache.set(object, result); return result;
  }
  function show(position: THREE.Vector3) {
    const p = position.clone().project(options.getCamera()), rect = canvas.getBoundingClientRect(), viewport = canvas.parentElement!.getBoundingClientRect();
    marker.style.left = `${rect.left - viewport.left + (p.x + 1) / 2 * rect.width}px`;
    marker.style.top = `${rect.top - viewport.top + (1 - p.y) / 2 * rect.height}px`;
    marker.hidden = p.z < -1 || p.z > 1;
  }
  return {
    get grid() { return state.grid; }, get point() { return state.point; },
    get surface() { return state.surface; }, get align() { return state.align; },
    setEnabled(key: keyof State, enabled: boolean) { state[key] = enabled; sync(); },
    sync,
    clear() { marker.hidden = true; },
    snap(position: THREE.Vector3, client: { x: number; y: number }): Result {
      marker.hidden = true;
      if (!state.grid && !state.point && !state.surface) return { position: position.clone() };
      const camera = options.getCamera(); camera.updateMatrixWorld();
      const rect = canvas.getBoundingClientRect(), x = client.x - rect.left, y = client.y - rect.top;
      const models = state.point || state.surface ? surfaces() : [];
      if (state.point) {
        let bestDistance = tolerance ** 2, bestDepth = Infinity;
        let nearest: { object: THREE.Mesh; index: number } | null = null;
        for (const object of models) {
          const { screen, cells, columns } = projection(object, camera, rect.width, rect.height);
          const cx = Math.floor(x / cellSize) + 1, cy = Math.floor(y / cellSize) + 1;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            for (const index of cells.get((cy + dy) * columns + cx + dx) ?? []) {
              const distance = (screen[index * 3] - x) ** 2 + (screen[index * 3 + 1] - y) ** 2;
              const depth = screen[index * 3 + 2];
              if (distance > bestDistance + 1e-6 || distance > tolerance ** 2 || Math.abs(distance - bestDistance) <= 1e-6 && depth >= bestDepth) continue;
              bestDistance = distance; bestDepth = depth; nearest = { object, index };
            }
          }
        }
        if (nearest) {
          const result: Result = { position: new THREE.Vector3().fromBufferAttribute(nearest.object.geometry.getAttribute('position'), nearest.index).applyMatrix4(nearest.object.matrixWorld) };
          const normals = nearest.object.geometry.getAttribute('normal');
          if (state.surface && state.align && normals) result.normal = new THREE.Vector3().fromBufferAttribute(normals, nearest.index)
            .applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(nearest.object.matrixWorld));
          show(result.position); return result;
        }
      }
      if (state.surface) {
        pointer.set(x / rect.width * 2 - 1, 1 - y / rect.height * 2);
        raycaster.setFromCamera(pointer, camera);
        const hit = raycaster.intersectObjects(models, false)[0];
        if (hit) {
          const result: Result = { position: hit.point.clone() };
          const normal = state.align && worldSurfaceNormal(hit);
          if (normal) result.normal = normal;
          show(result.position); return result;
        }
      }
      if (state.grid) {
        const result = { position: snapToWorkplaneGrid(position, options.getWorkplane(), options.getGridSpacing?.() ?? .5) }; show(result.position); return result;
      }
      return { position: position.clone() };
    },
  };
}
