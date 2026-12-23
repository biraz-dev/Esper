import * as THREE from 'three';
import { brushWeight, lassoIntersectsRect, pointInLasso, rectContains, rectIntersects, selectionRect, strokeDistance,
  type ScreenPoint, type ScreenRect, type SelectionOperation, type WeightedSelection } from './selection-math';
import { setAttribute, setProperty } from './dom-sync';

export type SelectionMode = 'click' | 'marquee' | 'lasso' | 'paint';
export type SelectionCandidate = { id: string; position: THREE.Vector3; bounds?: THREE.Box3 };
type Options = {
  getCandidates: () => SelectionCandidate[];
  onSelect: (hits: WeightedSelection[], operation: SelectionOperation) => void;
  canSelect: () => boolean;
  setNavigation: (enabled: boolean) => void;
  onChooseMode?: () => void;
};

// Screen-space region selection, shared by objects and editable control points.
// Gestures commit once on release; Escape or a canceled pointer changes nothing.
export function createSelectionModes(canvas: HTMLCanvasElement, getCamera: () => THREE.Camera, options: Options) {
  const viewport = canvas.parentElement!;
  const namespace = 'http://www.w3.org/2000/svg';
  const overlay = document.createElementNS(namespace, 'svg');
  overlay.setAttribute('aria-hidden', 'true');
  overlay.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:8;overflow:hidden';
  const region = document.createElementNS(namespace, 'path');
  region.setAttribute('fill', '#f0783e1c'); region.setAttribute('stroke', '#ffa36a'); region.setAttribute('stroke-width', '1');
  const brush = document.createElementNS(namespace, 'circle');
  brush.setAttribute('fill', '#f0783e12'); brush.setAttribute('stroke', '#ffa36a'); brush.setAttribute('stroke-width', '1');
  const inner = brush.cloneNode() as SVGCircleElement;
  inner.setAttribute('fill', 'none'); inner.setAttribute('stroke-opacity', '.4'); inner.setAttribute('stroke-dasharray', '3 3');
  overlay.append(region, brush, inner); viewport.append(overlay);
  const selectButton = document.querySelector<HTMLButtonElement>('[data-tool="select"]');
  const context = document.querySelector('#tool-context');
  const modes = document.createElement('div');
  modes.id = 'selection-mode-controls'; modes.className = 'selection-mode-controls';
  modes.setAttribute('role', 'group'); modes.setAttribute('aria-label', 'Selection mode');
  const modeButtons = new Map<SelectionMode, HTMLButtonElement>();
  for (const [value, label] of [['click', 'Click'], ['marquee', 'Box'], ['lasso', 'Lasso'], ['paint', 'Paint']] as const) {
    const button = document.createElement('button'); button.type = 'button';
    button.dataset.selectionMode = value; button.textContent = label;
    button.title = `${label} selection · Q cycles modes`;
    button.onclick = () => {
      if (drag || !active || !options.canSelect()) return;
      options.onChooseMode?.(); setMode(value);
      canvas.focus({ preventScroll: true });
    };
    modeButtons.set(value, button); modes.append(button);
  }
  const settings = document.createElement('div');
  settings.setAttribute('role', 'group'); settings.setAttribute('aria-label', 'Selection brush');
  settings.style.cssText = 'display:flex;align-items:center;gap:10px;font-size:12px';
  settings.hidden = true;
  const radiusInput = input('Brush radius', 12, 180, 48), falloffInput = input('Brush falloff', 0, 100, 75);
  function input(label: string, min: number, max: number, value: number) {
    const wrapper = document.createElement('label'); wrapper.textContent = `${label} `;
    const field = document.createElement('input'); field.type = 'range'; field.min = String(min); field.max = String(max); field.value = String(value);
    field.setAttribute('aria-label', label); field.style.width = '70px';
    field.oninput = () => { field.title = label.includes('falloff') ? `${field.value}%` : `${field.value}px`; };
    field.oninput(new Event('input')); wrapper.append(field); settings.append(wrapper); return field;
  }
  if (context) context.append(modes, settings);
  else selectButton?.parentElement?.after(modes, settings);
  let active = true, mode: SelectionMode = 'click';
  let hover: ScreenPoint | null = null;
  type Projected = { id: string; point: ScreenPoint; rect?: ScreenRect };
  let drag: { id: number; path: ScreenPoint[]; candidates: Projected[]; operation: SelectionOperation } | null = null;
  function local(event: PointerEvent): ScreenPoint {
    const bounds = viewport.getBoundingClientRect(); return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }
  function accepts(target: EventTarget | null) {
    return target === canvas || target instanceof Element && !!target.closest('.lattice-handles, .cage-handles, .curve-handles, .polygon-handles');
  }
  function project(): Projected[] {
    const camera = getCamera(); camera.updateMatrixWorld();
    const canvasBounds = canvas.getBoundingClientRect(), viewportBounds = viewport.getBoundingClientRect();
    const offset = { x: canvasBounds.left - viewportBounds.left, y: canvasBounds.top - viewportBounds.top };
    const screen = (point: THREE.Vector3) => ({ x: offset.x + (point.x + 1) / 2 * canvasBounds.width, y: offset.y + (1 - point.y) / 2 * canvasBounds.height });
    return options.getCandidates().flatMap(candidate => {
      const point = candidate.position.clone().project(camera);
      if (!Number.isFinite(point.x + point.y + point.z) || point.z < -1 || point.z > 1) return [];
      let rect: ScreenRect | undefined;
      if (candidate.bounds && !candidate.bounds.isEmpty()) {
        const projected: ScreenPoint[] = [];
        for (const x of [candidate.bounds.min.x, candidate.bounds.max.x]) for (const y of [candidate.bounds.min.y, candidate.bounds.max.y]) for (const z of [candidate.bounds.min.z, candidate.bounds.max.z]) {
          const corner = new THREE.Vector3(x, y, z).project(camera);
          if (Number.isFinite(corner.x + corner.y + corner.z) && corner.z >= -1 && corner.z <= 1) projected.push(screen(corner));
        }
        if (projected.length) rect = { left: Math.min(...projected.map(p => p.x)), top: Math.min(...projected.map(p => p.y)), right: Math.max(...projected.map(p => p.x)), bottom: Math.max(...projected.map(p => p.y)) };
      }
      return [{ id: candidate.id, point: screen(point), rect }];
    });
  }
  // Runs on every pointer move over the view: it writes only what changed
  // (dom-sync.ts), and the brush follows the pointer only while it shows.
  function draw() {
    const path = drag?.path ?? [];
    if (mode === 'marquee' && path.length) {
      const rect = selectionRect(path[0], path[path.length - 1]);
      setAttribute(region, 'd', `M${rect.left},${rect.top}H${rect.right}V${rect.bottom}H${rect.left}Z`);
    } else setAttribute(region, 'd', path.length ? path.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' ') + (mode === 'lasso' ? 'Z' : '') : '');
    setAttribute(region, 'fill', mode === 'paint' ? 'none' : '#f0783e1c');
    const visible = active && mode === 'paint' && !!hover;
    for (const circle of [brush, inner]) {
      setProperty(circle.style, 'display', visible ? '' : 'none');
      if (visible && hover) { setAttribute(circle, 'cx', String(hover.x)); setAttribute(circle, 'cy', String(hover.y)); }
    }
    setAttribute(brush, 'r', radiusInput.value);
    setAttribute(inner, 'r', String(Number(radiusInput.value) * (1 - Number(falloffInput.value) / 100)));
  }
  function finish(cancel: boolean) {
    if (!drag) return;
    const current = drag; drag = null;
    if (canvas.hasPointerCapture(current.id)) canvas.releasePointerCapture(current.id);
    options.setNavigation(true);
    if (!cancel) {
      const path = current.path, rect = selectionRect(path[0], path[path.length - 1]);
      const radius = Number(radiusInput.value), falloff = Number(falloffInput.value) / 100;
      const hits = current.candidates.flatMap(candidate => {
        const weight = mode === 'paint' ? brushWeight(strokeDistance(candidate.point, path, candidate.rect), radius, falloff)
          : mode === 'marquee' ? Number(candidate.rect ? rectIntersects(rect, candidate.rect) : rectContains(rect, candidate.point))
          : Number(candidate.rect ? lassoIntersectsRect(path, candidate.rect) : pointInLasso(candidate.point, path));
        return weight > .001 ? [{ id: candidate.id, weight }] : [];
      });
      options.onSelect(hits, current.operation);
    }
    draw();
  }
  viewport.addEventListener('pointerdown', event => {
    if (!active || mode === 'click' || event.button !== 0 || event.altKey || !event.isPrimary || !accepts(event.target) || !options.canSelect()) return;
    event.preventDefault(); event.stopImmediatePropagation(); canvas.focus({ preventScroll: true });
    options.setNavigation(false);
    hover = local(event);
    drag = { id: event.pointerId, path: [hover], candidates: project(), operation: event.ctrlKey || event.metaKey ? 'subtract' : event.shiftKey ? 'add' : 'replace' };
    canvas.setPointerCapture(event.pointerId); draw();
  }, true);
  window.addEventListener('pointermove', event => {
    if (drag && event.pointerId === drag.id) {
      event.preventDefault(); event.stopImmediatePropagation(); hover = local(event);
      const previous = drag.path[drag.path.length - 1];
      if (mode === 'marquee') drag.path = [drag.path[0], hover];
      else if (Math.hypot(previous.x - hover.x, previous.y - hover.y) >= 2) drag.path.push(hover);
      draw();
    } else if (accepts(event.target)) { hover = local(event); draw(); }
    else if (hover) { hover = null; draw(); }
  }, { capture: true, passive: false });
  window.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    event.preventDefault(); event.stopImmediatePropagation();
    drag.path.push(local(event)); finish(false);
  }, true);
  window.addEventListener('pointercancel', event => { if (drag?.id === event.pointerId) finish(true); }, true);
  // (The drag's own pointer taken away: another one's, a second finger's as it lifts, leaves the drag alone.)
  canvas.addEventListener('lostpointercapture', event => { if (drag?.id === event.pointerId) finish(true); });
  window.addEventListener('blur', () => finish(true));
  window.addEventListener('keydown', event => {
    if (drag && event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); finish(true); }
  }, true);
  const update = () => {
    if (selectButton) { selectButton.title = `Select · ${mode === 'marquee' ? 'Box' : mode[0].toUpperCase() + mode.slice(1)} mode · Q cycles Click / Box / Lasso / Paint`; }
    modes.hidden = !active;
    for (const [value, button] of modeButtons) button.setAttribute('aria-pressed', String(value === mode));
    settings.hidden = !(active && mode === 'paint'); draw();
  };
  function setMode(value: SelectionMode) {
    if (mode === value) return;
    finish(true); mode = value; update();
  }
  update();
  return {
    get mode() { return mode; },
    get interacting() { return !!drag; },
    setActive(value: boolean) { if (active === value) return; if (!value) finish(true); active = value; update(); },
    setMode,
    cycle() { finish(true); const modes: SelectionMode[] = ['click', 'marquee', 'lasso', 'paint']; mode = modes[(modes.indexOf(mode) + 1) % modes.length]; update(); },
  };
}
