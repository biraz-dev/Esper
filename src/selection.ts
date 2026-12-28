import * as THREE from 'three';
import { guidesShown, isGuideObject } from './guides-view';
import { colorLocator, isLocator } from './locator';
import { colorModifier, isModifier } from './modifier-objects';
import { colorSDFGuide, pickSDFGuide, sdfGuideCuts } from './sdf-guide';
import type { PreviewPick } from './sdf-raymarch';
import type { SurfaceHit } from './workplane-frame';
import { createOutlineGeometry } from './selection-outline';

export function createSelection(
  objects: THREE.Mesh[],
  canvas: HTMLCanvasElement,
  getCamera: () => THREE.Camera,
  onSelect: (selected: THREE.Mesh[]) => void,
  isManipulating: () => boolean,
  /** What a press is on, and the press itself: true where it is another tool's, so that nothing is selected by it. */
  onSurfacePick: (hit: THREE.Intersection | undefined, event: PointerEvent) => boolean,
  wantsSurfaceHover: () => boolean,
  onSurfaceHover: (hit: THREE.Intersection | undefined) => void,
  display: { surface: (mesh: THREE.Mesh) => THREE.Mesh; model: (mesh: THREE.Object3D) => THREE.Mesh; revision?: number } = { surface: mesh => mesh, model: mesh => mesh as THREE.Mesh },
  // Shapes drawn on the GPU (sdf-raymarch.ts): what is seen is not their
  // meshes, which may lag behind an edit, so the pixel itself is picked.
  gpu?: { available(): boolean; drawn(mesh: THREE.Mesh): boolean; pick(x: number, y: number, width: number, height: number): PreviewPick | null;
    /** The models the GPU display draws in place of their meshes, or will once it has what it needs (main.ts meshlessModels). */
    standsIn?(): ReadonlySet<THREE.Mesh> },
) {
  // The outline needs smooth extrusion directions at hard cube/cylinder edges.
  // Average coincident vertex normals without changing the visible mesh normals.
  type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  type Outline = { source: THREE.BufferGeometry; geometry: THREE.BufferGeometry; refs: number;
    positions: Attribute; normals: Attribute; index: THREE.BufferAttribute | null; revision: string };
  // Kept by the positions it outlines: geometries that share their buffers
  // (a model's mesh and the stand-in its group shows, sdf.ts standIn) share
  // the outline made of them.
  const outlines = new WeakMap<Attribute, Outline>();
  const version = (attribute: Attribute | null) => attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data.version : attribute?.version;
  function outlineGeometry(source: THREE.BufferGeometry): Outline {
    const positions = source.getAttribute('position'), normals = source.getAttribute('normal'), index = source.index;
    const revision = `${version(positions)},${version(normals)},${version(index)}`;
    const cached = outlines.get(positions);
    if (cached && cached.positions === positions && cached.normals === normals && cached.index === index && cached.revision === revision) return cached;
    const record = { source, geometry: createOutlineGeometry(source), refs: 0, positions, normals, index, revision };
    outlines.set(positions, record); return record;
  }
  function releaseOutline(record: Outline) {
    if (--record.refs > 0) return;
    // These attributes belong to the model. Three.js disposes every attached
    // GPU attribute with a geometry, so detach borrowed buffers before freeing
    // the outline's VAO/own smoothed normals. Other instances may still use them.
    record.geometry.deleteAttribute('position'); record.geometry.setIndex(null);
    if (record.geometry.getAttribute('normal') === record.normals) record.geometry.deleteAttribute('normal');
    record.geometry.dispose();
    if (outlines.get(record.positions) === record) outlines.delete(record.positions);
  }
  // An expanded back-face shell reveals only the contour, not triangle edges.
  // Expand in screen space so the faint outline stays about 1.5 CSS pixels wide.
  // The canvas's size as layout last measured it: reading clientWidth in the
  // frame would force a fresh layout after the panels' writes.
  const resolution = new THREE.Vector2(1, 1);
  let measured = false;
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(entries => { const box = entries[0].contentRect; resolution.set(box.width, box.height); measured = true; }).observe(canvas);
  }
  const material = new THREE.ShaderMaterial({
    // A selected object's outline: the Graphite accent (#f0783e, in linear values); the active one's stays golden.
    uniforms: { resolution: { value: resolution }, outlineColor: { value: new THREE.Vector4(0.871, 0.188, 0.048, 0.8) } },
    vertexShader: `
      uniform vec2 resolution;
      void main() {
        vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        vec2 direction = (projectionMatrix * vec4(normalMatrix * normal, 0.0)).xy * resolution;
        direction /= max(length(direction), 0.0001);
        clip.xy += direction * (3.0 / resolution) * clip.w;
        gl_Position = clip;
      }
    `,
    fragmentShader: `
      uniform vec4 outlineColor;
      void main() {
        gl_FragColor = outlineColor;
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    stencilWrite: true,
    stencilWriteMask: 0,
    stencilRef: 1,
    stencilFunc: THREE.NotEqualStencilFunc,
  });
  const activeMaterial = material.clone();
  activeMaterial.uniforms.resolution.value = resolution;
  activeMaterial.uniforms.outlineColor.value.set(1, 0.62, 0.18, 0.95);
  let selected: THREE.Mesh[] = [];
  const maskMaterial = new THREE.MeshBasicMaterial({
    colorWrite: false, depthWrite: false, depthTest: false,
    stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc,
    stencilZPass: THREE.ReplaceStencilOp,
  });
  const decorations = new WeakMap<THREE.Mesh, { outline: THREE.Mesh; mask: THREE.Mesh; cache: Outline }>();
  const decorated = new Set<THREE.Mesh>();
  function decorate(mesh: THREE.Mesh) {
    let pair = decorations.get(mesh);
    if (!pair) {
      const cache = outlineGeometry(display.surface(mesh).geometry); cache.refs++;
      const outline = new THREE.Mesh(cache.geometry, material);
      outline.renderOrder = 2;
      outline.frustumCulled = false;
      const mask = new THREE.Mesh(display.surface(mesh).geometry, maskMaterial);
      mask.renderOrder = -1;
      pair = { outline, mask, cache };
      decorations.set(mesh, pair);
      decorated.add(mesh);
    }
    return pair;
  }
  // A model the GPU display draws has its outline drawn there, its mesh and
  // this outline left out of the frame (display-snapshots.ts render). The
  // outline's geometry welds every vertex of the mesh on the page's thread
  // (a quarter of a second for a sculpt of 300,000 triangles, a second for
  // 1.3 million): it is made when the mesh itself is to be drawn (update),
  // not for a model the GPU display draws or is about to.
  function outlineWaits() {
    let expected: ReadonlySet<THREE.Mesh> | undefined;
    return (mesh: THREE.Mesh) => !decorations.has(mesh) && !!gpu && (gpu.drawn(mesh) || (expected ??= gpu.standsIn?.() ?? new Set()).has(mesh));
  }
  function release(mesh: THREE.Mesh) {
    const pair = decorations.get(mesh);
    if (!pair) return;
    pair.outline.removeFromParent(); pair.mask.removeFromParent();
    releaseOutline(pair.cache); decorations.delete(mesh); decorated.delete(mesh);
  }
  function releaseRemoved(live: THREE.Mesh[]) {
    const retained = new Set(live);
    for (const mesh of decorated) if (!retained.has(mesh)) release(mesh);
  }
  let hoverDirty = true;
  function select(value: THREE.Mesh | THREE.Mesh[] | null) {
    for (const mesh of selected) {
      colorSDFGuide(mesh, false);
      if (isModifier(mesh)) { colorModifier(mesh, false); continue; }
      if (isLocator(mesh)) { colorLocator(mesh, false); continue; }
      const pair = decorations.get(mesh);
      pair?.outline.removeFromParent();
      pair?.mask.removeFromParent();
    }
    selected = [...new Set(value ? Array.isArray(value) ? value : [value] : [])];
    const waits = outlineWaits();
    for (const mesh of selected) {
      colorSDFGuide(mesh, true, mesh === selected[selected.length - 1]);
      if (isModifier(mesh)) { colorModifier(mesh, true, mesh === selected[selected.length - 1]); continue; }
      if (isLocator(mesh)) { colorLocator(mesh, true, mesh === selected[selected.length - 1]); continue; }
      if (waits(mesh)) continue;
      const pair = decorate(mesh);
      pair.outline.material = mesh === selected[selected.length - 1] ? activeMaterial : material;
      display.surface(mesh).add(pair.outline, pair.mask);
    }
    canvas.dataset.activeObject = selected[selected.length - 1]?.uuid ?? '';
    canvas.setAttribute('aria-label', selected.length
      ? `3D viewport, ${selected.length} selected: ${selected.map(mesh => mesh.name).join(', ')}`
      : '3D viewport, no selection');
    hoverDirty = true;
    onSelect([...selected]);
  }

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let hoverPoint: { x: number; y: number } | null = null;
  let wasHovering = false;
  let lastCamera: THREE.Camera | null = null;
  const lastCameraMatrix = new THREE.Matrix4();
  const lastProjection = new THREE.Matrix4();
  let lastDisplayRevision = -1;
  let lastCanvasBounds = '';
  function surfaceAt(x: number, y: number, surfacesOnly = false) {
    const rect = canvas.getBoundingClientRect();
    pointer.set(2 * (x - rect.left) / rect.width - 1, 1 - 2 * (y - rect.top) / rect.height);
    const camera = getCamera();
    camera.updateMatrixWorld();
    for (const mesh of objects) mesh.updateWorldMatrix(true, false);
    raycaster.setFromCamera(pointer, camera);
    // Raycaster does not honor Object3D.visible. Main applies the logical
    // hierarchy's visibility before input and rendering, so exclude it here.
    // Shapes the GPU draws are picked where they are drawn, not by their meshes.
    const gpuPicks = !!gpu?.available();
    // (Guides the view does not show, guides-view.ts, are not picked either.)
    const guides = guidesShown();
    const visible = objects.filter(mesh => mesh.visible && (guides || !isGuideObject(mesh)) && !(gpuPicks && gpu!.drawn(mesh))).map(display.surface);
    const hits: SurfaceHit[] = raycaster.intersectObjects(surfacesOnly ? visible.filter(mesh => !isLocator(mesh) && !isModifier(mesh) && mesh.geometry.getAttribute('position')?.count) : visible, false);
    const picked = gpuPicks ? gpu!.pick(x - rect.left, y - rect.top, rect.width, rect.height) : null;
    if (picked) hits.push({ object: picked.mesh, point: picked.point, distance: raycaster.ray.origin.distanceTo(picked.point), worldNormal: picked.normal });
    if (!surfacesOnly) for (const mesh of objects) if (mesh.visible && display.surface(mesh) !== mesh) pickSDFGuide(mesh, raycaster, hits);
    hits.sort((a, b) => a.distance - b.distance);
    // Locator strokes render on top, so their visible strokes take pick priority.
    return surfacesOnly ? hits[0] : hits.find(hit => isLocator(hit.object) && !hit.drawn || isModifier(hit.object) ||
      hit.object instanceof THREE.Mesh && sdfGuideCuts(hit.object)) ?? hits[0];
  }
  function rememberPointer(event: PointerEvent) {
    hoverPoint = { x: event.clientX, y: event.clientY };
    hoverDirty = true;
  }
  function clearHover() {
    hoverPoint = null;
    if (wantsSurfaceHover()) onSurfaceHover(undefined);
  }
  canvas.addEventListener('pointerenter', rememberPointer);
  canvas.addEventListener('pointerleave', clearHover);

  let press: { id: number; x: number; y: number } | null = null;
  let dragged = false;
  let multitouch = false;
  const pointers = new Set<number>();

  canvas.addEventListener('pointerdown', event => {
    rememberPointer(event);
    if (isManipulating()) { press = null; return; }
    pointers.add(event.pointerId);
    if (pointers.size > 1) { multitouch = true; return; }
    multitouch = false;
    if (event.button !== 0) return;
    press = { id: event.pointerId, x: event.clientX, y: event.clientY };
    dragged = false;
  });
  canvas.addEventListener('pointermove', event => {
    rememberPointer(event);
    if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5) {
      dragged = true;
    }
  });
  canvas.addEventListener('pointerup', event => {
    pointers.delete(event.pointerId);
    if (press?.id !== event.pointerId) return;
    const distance = Math.hypot(event.clientX - press.x, event.clientY - press.y);
    press = null;
    if (dragged || multitouch || distance > 5) return;
    const intersection: SurfaceHit | undefined = surfaceAt(event.clientX, event.clientY, wantsSurfaceHover());
    // What decided the click (for tests): a shape the GPU draws, a mesh, or nothing.
    canvas.dataset.pick = !intersection ? 'none' : intersection.worldNormal ? 'gpu' : 'mesh';
    if (onSurfacePick(intersection, event)) return;
    const hit = intersection ? display.model(intersection.object) : undefined;
    if (event.shiftKey) {
      if (hit) select(selected.includes(hit) ? selected.filter(mesh => mesh !== hit) : [...selected, hit]);
    } else select(hit ?? null);
  });
  canvas.addEventListener('pointercancel', event => {
    clearHover();
    pointers.delete(event.pointerId);
    press = null;
  });
  return {
    select,
    release,
    releaseRemoved,
    invalidateSurfaceHover() { hoverDirty = true; },
    /** The surface drawn under a point of the page, or none (guides and nulls' strokes are not surfaces). */
    surfaceAt: (x: number, y: number) => surfaceAt(x, y, true),
    update() {
      const hovering = wantsSurfaceHover();
      if (hovering && hoverPoint) {
        const camera = getCamera();
        camera.updateMatrixWorld();
        const rect = canvas.getBoundingClientRect();
        const bounds = `${rect.left},${rect.top},${rect.width},${rect.height}`;
        // Recast after navigation, resize, or model edits; skip idle hover work.
        if (lastDisplayRevision !== (display.revision ?? -1) || hoverDirty || !wasHovering || bounds !== lastCanvasBounds || camera !== lastCamera ||
          !camera.matrixWorld.equals(lastCameraMatrix) || !camera.projectionMatrix.equals(lastProjection)) {
          const inside = hoverPoint.x >= rect.left && hoverPoint.x <= rect.right && hoverPoint.y >= rect.top && hoverPoint.y <= rect.bottom;
          onSurfaceHover(inside ? surfaceAt(hoverPoint.x, hoverPoint.y, true) : undefined);
          lastDisplayRevision = display.revision ?? -1;
          lastCanvasBounds = bounds;
          lastCamera = camera;
          lastCameraMatrix.copy(camera.matrixWorld);
          lastProjection.copy(camera.projectionMatrix);
          hoverDirty = false;
        }
      }
      wasHovering = hovering;
      const waits = outlineWaits();
      for (const mesh of selected) {
        if (isLocator(mesh) || isModifier(mesh) || waits(mesh)) continue;
        const fresh = !decorations.has(mesh), pair = decorate(mesh);
        if (fresh) pair.outline.material = mesh === selected[selected.length - 1] ? activeMaterial : material;
        const cache = outlineGeometry(display.surface(mesh).geometry);
        if (pair.cache !== cache) { cache.refs++; releaseOutline(pair.cache); pair.cache = cache; }
        pair.outline.geometry = cache.geometry;
        pair.mask.geometry = display.surface(mesh).geometry;
        display.surface(mesh).add(pair.outline, pair.mask);
      }
      // (The outlines made, of the models selected or once selected: for tests.)
      if (canvas.dataset.outlines !== String(decorated.size)) canvas.dataset.outlines = String(decorated.size);
      if (!measured) resolution.set(canvas.clientWidth, canvas.clientHeight);
    },
  };
}
