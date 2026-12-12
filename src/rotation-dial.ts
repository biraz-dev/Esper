import * as THREE from 'three';
import { rotationSnapForRatio } from './transform-math';

// Project the actual rotation plane, so an oblique ring remains an ellipse.
// Pointer distance is measured by ray/plane intersection, not screen radius.
export function createRotationDial(canvas: HTMLCanvasElement, getCamera: () => THREE.Camera) {
  const ns = 'http://www.w3.org/2000/svg';
  const overlay = document.createElementNS(ns, 'svg');
  overlay.setAttribute('aria-hidden', 'true');
  overlay.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:3;overflow:hidden;display:none';
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('fill', 'none'); path.setAttribute('stroke', '#d6bd8a'); path.setAttribute('stroke-opacity', '.65');
  path.setAttribute('stroke-width', '1');
  const label = document.createElementNS(ns, 'text');
  label.setAttribute('fill', '#ffe0a7'); label.setAttribute('font-size', '12'); label.setAttribute('text-anchor', 'middle');
  overlay.append(path, label); canvas.parentElement!.append(overlay);
  const raycaster = new THREE.Raycaster();
  let state: { center: THREE.Vector3; u: THREE.Vector3; v: THREE.Vector3; plane: THREE.Plane; radius: number } | null = null;
  let degrees: 1 | 15 | null = null;
  let pathKey = '', labelKey = '';
  function project(point: THREE.Vector3) {
    const p = point.clone().project(getCamera());
    return [(p.x + 1) * canvas.clientWidth / 2, (1 - p.y) * canvas.clientHeight / 2];
  }
  return {
    begin(center: THREE.Vector3, orientation: THREE.Quaternion, axis: string, size: number) {
      if (!['X', 'Y', 'Z'].includes(axis)) { state = null; return; }
      const axes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
      const index = ['X', 'Y', 'Z'].indexOf(axis), camera = getCamera();
      const normal = axes[index].clone().applyQuaternion(orientation);
      const factor = camera instanceof THREE.OrthographicCamera ? (camera.top - camera.bottom) / camera.zoom
        : camera instanceof THREE.PerspectiveCamera ? center.distanceTo(camera.position) * Math.min(1.9 * Math.tan(Math.PI * camera.fov / 360) / camera.zoom, 7) : 1;
      state = { center: center.clone(), u: axes[(index + 1) % 3].clone().applyQuaternion(orientation),
        v: axes[(index + 2) % 3].clone().applyQuaternion(orientation),
        plane: new THREE.Plane().setFromNormalAndCoplanarPoint(normal, center), radius: factor * size / 8 };
      overlay.style.display = ''; degrees = null;
      pathKey = ''; labelKey = '';
    },
    pointer(event: PointerEvent): number | null {
      if (!state) return null;
      const rect = canvas.getBoundingClientRect();
      raycaster.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2), getCamera());
      const hit = raycaster.ray.intersectPlane(state.plane, new THREE.Vector3());
      const ratio = hit ? hit.distanceTo(state.center) / state.radius : Infinity;
      const snap = rotationSnapForRatio(ratio);
      degrees = snap === null ? null : snap < .1 ? 1 : 15;
      overlay.dataset.snap = degrees === null ? 'fractional' : String(degrees);
      return snap;
    },
    update() {
      if (!state) return;
      const { center, u, v, radius } = state;
      const camera = getCamera();
      const key = `${camera.matrixWorld.elements}:${camera.projectionMatrix.elements}:${canvas.clientWidth},${canvas.clientHeight}`;
      if (key !== pathKey) {
        pathKey = key;
        const projectAt = (angle: number, r: number) => project(center.clone().addScaledVector(u, Math.cos(angle) * r).addScaledVector(v, Math.sin(angle) * r));
        let d = '';
        for (let i = 0; i < 360; i++) {
          const angle = i * Math.PI / 180;
          const inner = projectAt(angle, radius * (i % 15 === 0 ? .82 : i % 5 === 0 ? .89 : .94));
          const outer = projectAt(angle, radius);
          d += `M${inner[0]},${inner[1]}L${outer[0]},${outer[1]}`;
          if (i % 15 === 0) {
            const a = projectAt(angle, radius * 1.18), b = projectAt(angle, radius * 1.3);
            d += `M${a[0]},${a[1]}L${b[0]},${b[1]}`;
          }
        }
        path.setAttribute('d', d);
        const [x, y] = project(center);
        label.setAttribute('x', String(x)); label.setAttribute('y', String(y + 24));
      }
      const text = degrees === null ? 'Fractional · move inward for 1° / 15°' : `${degrees}° snap · inner 1° · outer 15° · far fractional`;
      if (text !== labelKey) { labelKey = text; label.textContent = text; }
    },
    end() { state = null; overlay.style.display = 'none'; },
  };
}
