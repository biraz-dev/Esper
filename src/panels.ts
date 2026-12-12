import './panels.css';
import { boxHoldsPage } from './box-presses';

export type PanelId = 'outliner' | 'inspector' | 'settings';
type Side = 'left' | 'right';
type Placement = { side: Side; column: number; order: number; hidden: boolean; floating: boolean; x?: number; y?: number };
type Layout = Record<PanelId, Placement>;
const defaults = (): Layout => ({
  outliner: { side: 'right', column: 0, order: 0, hidden: false, floating: false },
  inspector: { side: 'right', column: 0, order: 1, hidden: false, floating: false },
  settings: { side: 'left', column: 0, order: 0, hidden: true, floating: true },
});
const storageKey = 'esper-panels-v2';
const panelIds: PanelId[] = ['outliner', 'inspector', 'settings'];

function placement(value: unknown): Placement | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Placement;
  if (!['left', 'right'].includes(row.side) || ![0, 1].includes(row.column) ||
    !Number.isFinite(row.order) || typeof row.hidden !== 'boolean' || typeof row.floating !== 'boolean') return null;
  return { side: row.side, column: row.column, order: row.order, hidden: row.hidden, floating: row.floating,
    ...(Number.isFinite(row.x) ? { x: row.x } : {}), ...(Number.isFinite(row.y) ? { y: row.y } : {}) };
}

// Merge old Channels/Options placement into Inspector. The new transient
// Settings surface starts closed; docked panel preferences remain persistent.
function loadLayout(): Layout {
  const layout = defaults();
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (saved) {
      for (const id of panelIds) layout[id] = placement(saved[id]) ?? layout[id];
      if (layout.settings.floating) layout.settings.hidden = true;
    } else {
      const previous = JSON.parse(localStorage.getItem('esper-panels-v1') ?? 'null');
      if (previous) {
        const old = (id: string) => placement({ ...previous[id], floating: false });
        layout.outliner = old('outliner') ?? layout.outliner;
        const options = old('options'), channels = old('channels'), inspector = options ?? channels;
        if (inspector) layout.inspector = { ...inspector, hidden: (options?.hidden ?? true) && (channels?.hidden ?? true) };
      }
    }
  } catch { /* Invalid or blocked storage uses the usable default layout. */ }
  return layout;
}

// Layout is editor state, independent of model history. Existing panel elements
// are moved intact, preserving their field handlers and selection behavior.
export function createPanels() {
  const workspace = document.querySelector<HTMLElement>('.workspace')!;
  const viewport = document.querySelector<HTMLElement>('#viewport')!;
  const panels = new Map<PanelId, HTMLElement>(panelIds.flatMap(id => {
    const element = document.getElementById(id); return element ? [[id, element] as const] : [];
  }));
  const docks = new Map<Side, HTMLElement>();
  for (const side of ['left', 'right'] as const) {
    const dock = document.createElement('div'); dock.className = 'panel-dock'; dock.dataset.side = side;
    dock.setAttribute('aria-label', `${side} panels`);
    if (side === 'left') workspace.insertBefore(dock, viewport); else workspace.append(dock);
    docks.set(side, dock);
  }
  let layout = loadLayout();
  const preview = document.createElement('div'); preview.className = 'panel-drop-preview'; preview.hidden = true;
  document.body.append(preview);
  const focusViewport = () => viewport.querySelector<HTMLCanvasElement>('canvas')?.focus({ preventScroll: true });
  const save = () => { try { localStorage.setItem(storageKey, JSON.stringify(layout)); } catch { /* Storage is optional. */ } };
  const floatingBounds = (id: PanelId, row: Placement) => {
    const top = Math.max(48, document.querySelector('header')?.getBoundingClientRect().bottom ?? 48) + 8;
    const width = Math.min(300, Math.max(240, innerWidth - 24));
    const height = Math.min(id === 'outliner' ? 350 : 560, Math.max(160, innerHeight - top - 36));
    return { x: Math.max(8, Math.min(row.x ?? innerWidth - width - 16, innerWidth - width - 8)),
      y: Math.max(top, Math.min(row.y ?? top, innerHeight - height - 28)), width, height };
  };
  function sync() {
    for (const [id, panel] of panels) {
      for (const control of Array.from(document.querySelectorAll<HTMLElement>(`[data-panel-toggle="${id}"]`))) {
        if (control instanceof HTMLInputElement) control.checked = !panel.hidden;
        else control.setAttribute('aria-pressed', String(!panel.hidden));
        control.setAttribute('aria-controls', id); control.setAttribute('aria-expanded', String(!panel.hidden));
      }
      const show = document.querySelector<HTMLButtonElement>(`#show-${id}`);
      if (show) {
        show.hidden = id !== 'settings'; show.setAttribute('aria-expanded', String(!panel.hidden));
        if (id === 'settings') show.setAttribute('aria-pressed', String(!panel.hidden));
      }
    }
  }
  // Each panel's scrolling list: the Scene list, the Inspector's and Settings'.
  const scrollAreas: Record<PanelId, string> = { outliner: 'object-list', inspector: 'inspector-scroll', settings: 'settings-content' };
  function render() {
    // Where each dock's panels go: a column at a time, each with its shown
    // panels in order, then the dock's hidden panels.
    const plans = new Map([...docks.keys()].map(side => {
      const entries = [...panels].filter(([id]) => !layout[id].floating && layout[id].side === side && !layout[id].hidden)
        .sort(([a], [b]) => layout[a].column - layout[b].column || layout[a].order - layout[b].order);
      const columns = [...new Set(entries.map(([id]) => layout[id].column))]
        .map(column => ({ column, shown: entries.filter(([id]) => layout[id].column === column).map(([, panel]) => panel) }));
      const hidden = [...panels].filter(([id]) => !layout[id].floating && layout[id].side === side && layout[id].hidden).map(([, panel]) => panel);
      return [side, { columns, hidden }] as const;
    }));
    // A panel taken out of the page and put back loses where its list was
    // scrolled, and a press under way on it (the browser sends no click for
    // it). So docks that already hold their panels as planned are left as they
    // are: showing or hiding the floating Settings, or a resize, moves no docked
    // panel, and a press on a row that closes Settings selects that row.
    const placed = [...docks].every(([side, dock]) => {
      const { columns, hidden } = plans.get(side)!, children = Array.from(dock.children) as HTMLElement[];
      return children.length === columns.length + hidden.length
        && columns.every(({ column, shown }, index) => children[index].className === 'panel-column' && children[index].dataset.column === String(column)
          && children[index].children.length === shown.length && shown.every((panel, at) => children[index].children[at] === panel))
        && hidden.every((panel, index) => children[columns.length + index] === panel);
    });
    // Otherwise every docked panel is taken out and put back: where each shown
    // one's list was scrolled is noted here and put back at the end.
    const scrolled = placed ? [] : [...panels].flatMap(([id, panel]) => {
      const area = document.getElementById(scrollAreas[id]);
      return area && !panel.hidden && panel.closest('.panel-dock') && (area.scrollTop || area.scrollLeft)
        ? [{ panel, area, top: area.scrollTop, left: area.scrollLeft }] : [];
    });
    if (!placed) for (const dock of docks.values()) dock.replaceChildren();
    for (const [id, panel] of panels) {
      panel.hidden = layout[id].hidden;
      panel.classList.toggle('panel-floating', layout[id].floating);
      if (layout[id].floating) {
        const rect = floatingBounds(id, layout[id]);
        panel.style.left = `${rect.x}px`; panel.style.top = `${rect.y}px`;
        panel.style.width = `${rect.width}px`; panel.style.height = `${rect.height}px`;
        if (panel.parentElement !== document.body) document.body.append(panel);
      } else {
        for (const property of ['left', 'top', 'width', 'height']) panel.style.removeProperty(property);
      }
    }
    for (const [side, dock] of docks) {
      const { columns, hidden } = plans.get(side)!;
      if (!placed) {
        for (const { column, shown } of columns) {
          const container = document.createElement('div'); container.className = 'panel-column'; container.dataset.column = String(column);
          container.append(...shown); dock.append(container);
        }
        dock.append(...hidden);
      }
      dock.hidden = !columns.length;
    }
    const settings = panels.get('settings');
    if (settings instanceof HTMLDialogElement) {
      if (!settings.hidden && layout.settings.floating) { if (!settings.open) settings.show(); }
      else if (settings.open) settings.close();
    }
    sync(); save();
    // (A panel hidden now is left alone: shown again later, it starts at its top, as before.)
    for (const { panel, area, top, left } of scrolled) if (!panel.hidden) { area.scrollTop = top; area.scrollLeft = left; }
  }
  function show(id: PanelId) {
    const panel = panels.get(id); if (!panel || !layout[id].hidden && !panel.hidden) return;
    layout[id].hidden = false; render();
  }
  function hide(id: PanelId) {
    const panel = panels.get(id); if (!panel || layout[id].hidden && panel.hidden) return;
    layout[id].hidden = true; render();
  }
  function toggle(id: PanelId) { if (panels.get(id)?.hidden) show(id); else hide(id); }
  function closeFloating(id: PanelId = 'settings') { if (layout[id].floating) hide(id); }
  for (const [id, panel] of panels) {
    panel.classList.add('dock-panel'); panel.hidden = layout[id].hidden;
    const hideButton = document.querySelector<HTMLButtonElement>(`#hide-${id}`);
    if (hideButton) hideButton.onclick = () => { hide(id); focusViewport(); };
    new MutationObserver(() => {
      if (layout[id].hidden === panel.hidden) return;
      layout[id].hidden = panel.hidden; render();
    }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  }
  const settingsButton = document.querySelector<HTMLButtonElement>('#show-settings');
  if (settingsButton) settingsButton.onclick = () => toggle('settings');
  for (const control of Array.from(document.querySelectorAll<HTMLElement>('[data-panel-toggle]'))) {
    const id = control.dataset.panelToggle as PanelId;
    if (!panels.has(id)) continue;
    if (control instanceof HTMLInputElement) control.onchange = () => { if (control.checked) show(id); else hide(id); };
    else control.onclick = () => toggle(id);
  }
  const reset = () => { layout = defaults(); render(); focusViewport(); };
  const resetButton = document.querySelector<HTMLButtonElement>('#reset-workspace');
  if (resetButton) resetButton.onclick = reset;

  type Dock = { kind: 'dock'; side: Side; column: number; target: PanelId | null; before: boolean; split: boolean };
  type Drop = Dock | { kind: 'float'; x: number; y: number };
  let press: { id: PanelId; pointer: number; x: number; y: number; left: number; top: number; heading: HTMLElement } | null = null;
  let drop: Drop | null = null, dragging = false;
  function indicate(event: PointerEvent) {
    if (!press) return;
    const bounds = workspace.getBoundingClientRect(), row = layout[press.id];
    const float = floatingBounds(press.id, { ...row, x: press.left + event.clientX - press.x, y: press.top + event.clientY - press.y });
    let rect = { left: float.x, top: float.y, width: float.width, height: float.height };
    drop = { kind: 'float', x: float.x, y: float.y };
    for (const [id, panel] of panels) {
      if (id === press.id || panel.hidden || layout[id].floating) continue;
      const p = panel.getBoundingClientRect();
      if (event.clientX < p.left || event.clientX > p.right || event.clientY < p.top || event.clientY > p.bottom) continue;
      const left = event.clientX < p.left + p.width * .25, right = event.clientX > p.right - p.width * .25;
      const before = event.clientY < p.top + p.height / 2;
      drop = { kind: 'dock', side: layout[id].side, column: left ? 0 : right ? 1 : layout[id].column, target: id, before, split: left || right };
      rect = left ? { left: p.left, top: p.top, width: p.width / 2, height: p.height }
        : right ? { left: p.left + p.width / 2, top: p.top, width: p.width / 2, height: p.height }
        : { left: p.left, top: before ? p.top : p.top + p.height / 2, width: p.width, height: p.height / 2 };
      break;
    }
    if (drop.kind === 'float' && event.clientY >= bounds.top && event.clientY <= bounds.bottom &&
      (event.clientX < bounds.left + 72 || event.clientX > bounds.right - 72)) {
      const side: Side = event.clientX < bounds.left + bounds.width / 2 ? 'left' : 'right';
      const width = Math.min(280, bounds.width / 3);
      drop = { kind: 'dock', side, column: 0, target: null, before: false, split: false };
      rect = { left: side === 'left' ? bounds.left + 56 : bounds.right - width, top: bounds.top, width, height: bounds.height };
    }
    preview.hidden = false; preview.style.left = `${rect.left}px`; preview.style.top = `${rect.top}px`;
    preview.style.width = `${rect.width}px`; preview.style.height = `${rect.height}px`;
    preview.textContent = drop.kind === 'float' ? 'Float panel' : drop.target ? drop.split ? 'Dock side by side' : drop.before ? 'Stack above' : 'Stack below' : `Dock ${drop.side}`;
  }
  function finish(commit: boolean) {
    if (!press) return;
    const current = press; press = null;
    if (dragging && commit && drop) {
      const row = layout[current.id];
      if (drop.kind === 'float') { row.floating = true; row.x = drop.x; row.y = drop.y; }
      else {
        const targetDrop = drop;
        row.floating = false; row.side = drop.side; row.column = drop.column;
        if (drop.target) {
          const target = layout[drop.target];
          if (drop.split) {
            const remaining = [...panels.keys()].filter(id => id !== current.id && !layout[id].floating && layout[id].side === targetDrop.side)
              .sort((a, b) => layout[a].column - layout[b].column || layout[a].order - layout[b].order);
            remaining.forEach((id, index) => { layout[id].column = targetDrop.column === 0 ? 1 : 0; layout[id].order = index; }); row.order = 0;
          } else {
            const stack = [...panels.keys()].filter(id => id !== current.id && !layout[id].floating && layout[id].side === row.side && layout[id].column === target.column)
              .sort((a, b) => layout[a].order - layout[b].order);
            stack.splice(stack.indexOf(drop.target) + (drop.before ? 0 : 1), 0, current.id);
            stack.forEach((id, order) => { layout[id].order = order; });
          }
        } else row.order = Math.max(-1, ...[...panels.keys()].filter(id => id !== current.id && !layout[id].floating && layout[id].side === row.side && layout[id].column === row.column)
          .map(id => layout[id].order)) + 1;
      }
      render();
    }
    if (current.heading.hasPointerCapture(current.pointer)) current.heading.releasePointerCapture(current.pointer);
    dragging = false; drop = null; preview.hidden = true; delete document.body.dataset.panelDrag;
  }
  for (const [id, panel] of panels) {
    const heading = panel.querySelector<HTMLElement>('.outliner-heading, .panel-heading');
    if (!heading) continue;
    heading.classList.add('panel-drag-handle'); heading.title = 'Drag to move · Drop at a workspace edge to dock, or on a panel to stack';
    heading.onpointerdown = event => {
      if (event.button !== 0 || (event.target as HTMLElement).closest('button, input, select')) return;
      // (While a panel is dragged, another pointer's press on a title is no one's: a second finger takes nothing over.)
      if (press && press.pointer !== event.pointerId && press.heading.hasPointerCapture(press.pointer)) return;
      event.preventDefault(); const rect = panel.getBoundingClientRect();
      press = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, heading };
      heading.setPointerCapture(event.pointerId);
    };
    // (The drag's own pointer taken away; another's, as a second finger lifts, leaves the drag alone.)
    heading.onlostpointercapture = event => { if (event.pointerId === press?.pointer) finish(false); };
  }
  window.addEventListener('pointermove', event => {
    if (!press || press.pointer !== event.pointerId) return;
    if (!dragging && Math.hypot(event.clientX - press.x, event.clientY - press.y) < 5) return;
    dragging = true; document.body.dataset.panelDrag = 'true'; event.preventDefault(); indicate(event);
  }, { passive: false });
  window.addEventListener('pointerup', event => { if (event.pointerId === press?.pointer) finish(true); });
  window.addEventListener('pointercancel', event => { if (event.pointerId === press?.pointer) finish(false); });
  window.addEventListener('blur', () => finish(false));
  window.addEventListener('keydown', event => {
    if (dragging) { event.preventDefault(); event.stopImmediatePropagation(); if (event.key === 'Escape') finish(false); return; }
    // (Not while a box that holds the page is open over it, Hotkeys or the cheatsheet opened from Settings: that Escape
    // is the box's, which closes it or ends the key it records, and Settings stays.)
    if (event.key === 'Escape' && !panels.get('settings')?.hidden && layout.settings.floating && !boxHoldsPage()) {
      event.preventDefault(); event.stopImmediatePropagation(); hide('settings'); focusViewport();
    }
  }, true);
  window.addEventListener('pointerdown', event => {
    const settings = panels.get('settings');
    if (!settings || settings.hidden || !layout.settings.floating || press ||
      (event.target as Element).closest('#settings, #show-settings, #panels-sheet')) return;
    hide('settings');
  }, true);
  window.addEventListener('resize', () => { if ([...panels.keys()].some(id => layout[id].floating && !layout[id].hidden)) render(); });
  render();
  return { reset, show, hide, toggle, sync, closeFloating, isFloating: (id: PanelId) => layout[id].floating };
}
