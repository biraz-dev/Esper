import type { Command } from './command-search';
import { keysFor } from './hotkeys';
import { getInterfaceConfig, onInterfaceConfigChange, setInterfaceConfig, PIN_CELL, PIN_PAD, PIN_SIZE, type FloatingIcon, type PinAnchor } from './interface-config';
import { iconMarkup, iconNameFor } from './menu-icons';
import { shortLabel } from './marking-menu-items';
import './layout-editor.css';
import { boxHoldsPage } from './box-presses';

type Options = {
  /** Every command, with the selector of its button where it has one. */
  getCommands: () => (Command & { selector?: string })[];
  viewport: HTMLElement;
  report: (text: string) => void;
  /** Whether a shortcut may run now (not while dragging or placing). */
  canRun: () => boolean;
  /** Draw a pin's own face (a material's swatch); false keeps its icon. */
  decorate?: (command: string, face: HTMLElement) => boolean;
};
type Bar = { id: string; selector: string; axis: 'x' | 'y'; items: string };

// The bars whose buttons can be rearranged, and what counts as an item.
const BARS: Bar[] = [
  { id: 'project-bar', selector: '#project-bar', axis: 'x', items: ':scope > button, :scope > .history-actions' },
  { id: 'tool-rail', selector: '#tool-rail [role="group"]', axis: 'y', items: ':scope > button' },
  { id: 'tool-rail-extra', selector: '#tool-rail', axis: 'y', items: ':scope > button' },
];
const keyOf = (element: HTMLElement) => element.id || (element.dataset.tool && `tool:${element.dataset.tool}`) ||
  (element.dataset.shading && `shading:${element.dataset.shading}`) || element.className || element.textContent?.trim() || '';

// Layout edit mode: drag toolbar buttons to rearrange them within their bar,
// or onto the viewport to pin a floating shortcut; floating shortcuts move
// and come off the same way. Outside edit mode a shortcut runs its command.
export function createLayoutEditor(options: Options) {
  let editing = false;
  const layer = document.createElement('div'); layer.id = 'floating-shortcuts';
  options.viewport.append(layer);
  const banner = document.createElement('div'); banner.id = 'layout-banner'; banner.hidden = true; banner.setAttribute('role', 'status');
  banner.innerHTML = `<strong title="Drag to rearrange · onto the viewport to pin on its grid · a pin off it to remove">Editing layout</strong>
    <select id="layout-pin" aria-label="Pin a command as a shortcut"><option value="">Pin a command…</option></select><button type="button" id="layout-done">Done</button>`;
  document.body.append(banner);
  const pin = banner.querySelector<HTMLSelectElement>('#layout-pin')!;
  const listeners = new Set<(on: boolean) => void>();

  const barElement = (bar: Bar) => document.querySelector<HTMLElement>(bar.selector);
  const itemsOf = (bar: Bar) => { const element = barElement(bar); return element ? Array.from(element.querySelectorAll<HTMLElement>(bar.items)) : []; };
  const barOfItem = (element: Element) => BARS.find(bar => itemsOf(bar).includes(element as HTMLElement));
  const commandOfElement = (element: HTMLElement) => {
    if (element.dataset.sceneCommand) return element.dataset.sceneCommand;
    if (element.id === 'open-command-search') return 'command-search';
    return options.getCommands().find(command => command.selector && document.querySelector(command.selector) === element)?.id;
  };

  // Each bar's order as built, for a restore to the defaults.
  const original = new Map(BARS.map(bar => [bar.id, itemsOf(bar).map(keyOf)]));
  // Put a bar's items in the saved order: each item takes the next slot.
  function applyOrder() {
    const order = getInterfaceConfig().layout.order;
    for (const bar of BARS) {
      const saved = order[bar.id]?.length ? order[bar.id] : original.get(bar.id);
      if (!saved?.length) continue;
      const items = itemsOf(bar);
      const ranked = [...items].sort((a, b) => {
        const ia = saved.indexOf(keyOf(a)), ib = saved.indexOf(keyOf(b));
        return (ia < 0 ? saved.length + items.indexOf(a) : ia) - (ib < 0 ? saved.length + items.indexOf(b) : ib);
      });
      if (ranked.every((item, i) => item === items[i])) continue;
      const slots = items.map(item => { const mark = document.createComment('slot'); item.replaceWith(mark); return mark; });
      slots.forEach((mark, i) => mark.replaceWith(ranked[i]));
    }
  }
  function saveOrder(bar: Bar) {
    const layout = structuredClone(getInterfaceConfig().layout);
    layout.order[bar.id] = itemsOf(bar).map(keyOf);
    setInterfaceConfig({ layout });
  }

  // Floating shortcuts, on a grid measured from the viewport's nearest corner.
  const placement = (icon: Pick<FloatingIcon, 'anchor' | 'col' | 'row'>) => ({
    [icon.anchor[1] === 'l' ? 'left' : 'right']: `${PIN_PAD + icon.col * PIN_CELL}px`,
    [icon.anchor[0] === 't' ? 'top' : 'bottom']: `${PIN_PAD + icon.row * PIN_CELL}px`,
  });
  // A pin's box in viewport pixels.
  function pinBox(icon: Pick<FloatingIcon, 'anchor' | 'col' | 'row'>, width: number, height: number) {
    const x = PIN_PAD + icon.col * PIN_CELL, y = PIN_PAD + icon.row * PIN_CELL;
    return { left: icon.anchor[1] === 'l' ? x : width - x - PIN_SIZE, top: icon.anchor[0] === 't' ? y : height - y - PIN_SIZE };
  }
  // The cell under a point of the viewport (its pixels), from the nearest corner.
  function cellAt(x: number, y: number, width: number, height: number) {
    const anchor = `${y < height / 2 ? 't' : 'b'}${x < width / 2 ? 'l' : 'r'}` as PinAnchor;
    const cell = (from: number, size: number) => Math.min(Math.max(0, Math.floor((size - 2 * PIN_PAD - PIN_SIZE) / PIN_CELL)),
      Math.max(0, Math.round((from - PIN_PAD - PIN_SIZE / 2) / PIN_CELL)));
    return { anchor, col: cell(anchor[1] === 'l' ? x : width - x, width), row: cell(anchor[0] === 't' ? y : height - y, height) };
  }
  // The viewport's own controls (view cube, lens, tool bar), in viewport pixels.
  function obstacles(origin: DOMRect) {
    const elements = [...Array.from(options.viewport.children), ...Array.from(document.querySelectorAll('#tool-context > *'))]
      .filter(element => element !== layer && !['tool-context', 'viewport-appearance'].includes(element.id) && element.tagName !== 'CANVAS');
    return elements.map(element => element.getBoundingClientRect())
      // Full-viewport layers (point handles) are not obstacles.
      .filter(box => box.width * box.height > 0 && box.width * box.height < origin.width * origin.height / 4)
      .map(box => ({ left: box.left - origin.left, top: box.top - origin.top, right: box.right - origin.left, bottom: box.bottom - origin.top }));
  }
  type Cell = Pick<FloatingIcon, 'anchor' | 'col' | 'row'>;
  type Box = { left: number; top: number; right: number; bottom: number };
  const boxOf = (cell: Cell, width: number, height: number): Box => {
    const box = pinBox(cell, width, height); return { ...box, right: box.left + PIN_SIZE, bottom: box.top + PIN_SIZE };
  };
  const clearOf = (box: Box, others: Box[]) => others.every(other =>
    box.right <= other.left || box.left >= other.right || box.bottom <= other.top || box.top >= other.bottom);
  // The cell nearest this one, within six cells, that `free` allows.
  function nearest(cell: Cell, free: (candidate: Cell) => boolean) {
    const candidates: { candidate: Cell; distance: number }[] = [];
    for (let dc = -6; dc <= 6; dc++) for (let dr = -6; dr <= 6; dr++) {
      const candidate = { ...cell, col: cell.col + dc, row: cell.row + dr };
      if (candidate.col >= 0 && candidate.row >= 0) candidates.push({ candidate, distance: dc * dc + dr * dr });
    }
    candidates.sort((a, b) => a.distance - b.distance);
    return candidates.find(option => free(option.candidate))?.candidate;
  }
  // Where each pin is drawn in a view of this size: in its own cell where it
  // fits. One that would fall outside (placed in a larger window, or saved on
  // a larger screen) is held in the nearest free cell inside, clear of the
  // other pins and the view's own controls. Its own cell is kept, so it goes
  // back there when the view is large enough again.
  function heldInside(list: FloatingIcon[], origin: DOMRect, blocked?: Box[]): Cell[] {
    const { width, height } = origin;
    const inside = (box: Box) => box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= height;
    const fits = list.map(icon => inside(boxOf(icon, width, height)));
    // (A view not laid out yet has no size: its pins are drawn where they were placed.)
    if (!width || !height || fits.every(Boolean)) return list;
    const occupied = [...list.filter((_, i) => fits[i]).map(icon => boxOf(icon, width, height)), ...(blocked ?? obstacles(origin))];
    const last = (size: number) => Math.max(0, Math.floor((size - 2 * PIN_PAD - PIN_SIZE) / PIN_CELL));
    return list.map((icon, i) => {
      if (fits[i]) return icon;
      const held = { anchor: icon.anchor, col: Math.min(icon.col, last(width)), row: Math.min(icon.row, last(height)) };
      const cell = nearest(held, candidate => { const box = boxOf(candidate, width, height); return inside(box) && clearOf(box, occupied); }) ?? held;
      occupied.push(boxOf(cell, width, height));
      return cell;
    });
  }
  // That cell if nothing covers it, else the nearest free one.
  function freeCell(cell: Cell, except = -1) {
    const origin = options.viewport.getBoundingClientRect(), { width, height } = origin, blocked = obstacles(origin);
    // (The other pins as they are drawn: one held inside a smaller view is avoided where it shows.)
    const occupied = [...heldInside(getInterfaceConfig().layout.floating, origin, blocked).filter((_, i) => i !== except)
      .map(icon => boxOf(icon, width, height)), ...blocked];
    return nearest(cell, candidate => {
      const box = boxOf(candidate, width, height);
      return box.right <= width && box.bottom <= height && clearOf(box, occupied);
    }) ?? cell;
  }
  function sourceOf(command: string) {
    const selector = options.getCommands().find(entry => entry.id === command)?.selector;
    return selector ? document.querySelector<HTMLElement>(selector) : null;
  }
  // Pins show their command's state (the active material, a pressed tool).
  // Each pin's source is looked up as pins are laid out, not on every change:
  // a panel sync may set aria-pressed on many sources, each a mutation.
  const sources = new Map<HTMLButtonElement, HTMLElement | null>();
  const observer = new MutationObserver(() => sync());
  function sync() {
    for (const [button, source] of sources) {
      const pressed = source?.getAttribute('aria-pressed');
      if (pressed === null || pressed === undefined) button.removeAttribute('aria-pressed');
      else if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
    }
  }
  function renderFloating() {
    const commands = options.getCommands();
    layer.replaceChildren(); observer.disconnect(); sources.clear();
    const list = getInterfaceConfig().layout.floating, cells = heldInside(list, options.viewport.getBoundingClientRect());
    for (const [index, icon] of list.entries()) {
      const command = commands.find(entry => entry.id === icon.command);
      const label = command?.label ?? icon.command;
      const button = document.createElement('button');
      // Each pin on its own: one that cannot be drawn is left out (and said)
      // instead of stopping the pins after it and the rest of Esper's start.
      try {
        button.type = 'button'; button.className = 'floating-shortcut'; button.dataset.command = icon.command; button.dataset.index = String(index);
        Object.assign(button.style, placement(cells[index]));
        const keys = keysFor(icon.command);
        button.title = keys.length ? `${label} · ${keys.join(' / ')}` : label;
        button.setAttribute('aria-label', label);
        button.innerHTML = `<span class="floating-face"></span><span class="floating-label"></span><span class="floating-remove" aria-hidden="true">✕</span>`;
        const face = button.querySelector<HTMLElement>('.floating-face')!;
        if (options.decorate?.(icon.command, face)) button.classList.add('floating-swatch');
        else face.innerHTML = `<svg viewBox="0 0 36 36" aria-hidden="true">${iconMarkup(iconNameFor(icon.command), shortLabel(label))}</svg>`;
        button.querySelector<HTMLElement>('.floating-label')!.textContent = shortLabel(label);
        button.onclick = event => {
          if (editing) return;
          event.preventDefault();
          const current = options.getCommands().find(entry => entry.id === icon.command);
          if (!current) { options.report(`${label}: not available in this version`); return; }
          if (!options.canRun()) { options.report('Finish or cancel the current action first.'); return; }
          if (current.enabled && !current.enabled()) { options.report(`${current.label}: ${current.reason?.() ?? 'not available now'}`); return; }
          current.run();
        };
        layer.append(button);
        const source = sourceOf(icon.command);
        sources.set(button, source);
        if (source) observer.observe(source, { attributes: true, attributeFilter: ['aria-pressed'] });
      } catch (error) {
        button.remove(); sources.delete(button);
        console.error(error);
        options.report(`${label}: its pin could not be drawn, so it is left out`);
      }
    }
    sync();
  }
  // When the view changes size (the window resized, a panel docked beside
  // it), the pins are placed again; only those whose place changes are written.
  function placePins() {
    const cells = heldInside(getInterfaceConfig().layout.floating, options.viewport.getBoundingClientRect());
    for (const button of Array.from(layer.children) as HTMLElement[]) {
      const cell = cells[Number(button.dataset.index)];
      if (cell) for (const [side, value] of Object.entries(placement(cell))) if (button.style.getPropertyValue(side) !== value) button.style.setProperty(side, value);
    }
  }
  new ResizeObserver(placePins).observe(options.viewport);
  function setFloating(list: FloatingIcon[]) {
    const layout = structuredClone(getInterfaceConfig().layout);
    layout.floating = list;
    setInterfaceConfig({ layout });
  }
  function pinCommand(command: string, cell: { anchor: PinAnchor; col: number; row: number }) {
    const list = getInterfaceConfig().layout.floating;
    if (list.length >= 64) { options.report('At most 64 shortcuts can be pinned.'); return; }
    setFloating([...list, { command, ...freeCell(cell) }]);
  }

  // Dragging, in edit mode only. A drag is its own pointer's: another finger
  // takes nothing over, and its moves and its lift leave the drag alone.
  type Drag = { pointer: number } & ({ kind: 'item'; element: HTMLElement; bar: Bar } | { kind: 'floating'; index: number; element: HTMLElement });
  let drag: Drag | null = null;
  let ghost: HTMLElement | null = null, marker: HTMLElement | null = null;
  let start = { x: 0, y: 0 }, moved = false;
  const insideViewport = (x: number, y: number) => {
    const box = options.viewport.getBoundingClientRect();
    return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  };
  // The free cell a pin dropped at this point of the page takes.
  const dropCell = (x: number, y: number, except = -1) => {
    const box = options.viewport.getBoundingClientRect();
    return freeCell(cellAt(x - box.left, y - box.top, box.width, box.height), except);
  };
  // While a pin is over the viewport its ghost sits in the cell it will take.
  function snapGhost(x: number, y: number, except = -1) {
    if (!ghost) return;
    const box = options.viewport.getBoundingClientRect(), at = pinBox(dropCell(x, y, except), box.width, box.height);
    Object.assign(ghost.style, { left: `${box.left + at.left}px`, top: `${box.top + at.top}px`, width: `${PIN_SIZE}px`, height: `${PIN_SIZE}px` });
  }
  // Where in its bar an item would go, and the marker showing it.
  function insertion(bar: Bar, x: number, y: number) {
    const element = barElement(bar);
    if (!element) return null;
    const box = element.getBoundingClientRect();
    const pad = 24;
    if (x < box.left - pad || x > box.right + pad || y < box.top - pad || y > box.bottom + pad) return null;
    const items = itemsOf(bar).filter(item => item !== (drag?.kind === 'item' ? drag.element : null));
    let index = items.length;
    for (const [i, item] of items.entries()) {
      const r = item.getBoundingClientRect();
      if (bar.axis === 'x' ? x < r.left + r.width / 2 : y < r.top + r.height / 2) { index = i; break; }
    }
    return { index, items };
  }
  function placeMarker(bar: Bar, target: { index: number; items: HTMLElement[] } | null) {
    if (!marker) return;
    if (!target) { marker.hidden = true; return; }
    const { index, items } = target, element = barElement(bar)!;
    const box = (items[index] ?? items[items.length - 1] ?? element).getBoundingClientRect();
    const after = index >= items.length;
    marker.hidden = false;
    if (bar.axis === 'x') Object.assign(marker.style, { left: `${(after ? box.right : box.left) - 2}px`, top: `${box.top}px`, width: '3px', height: `${box.height}px` });
    else Object.assign(marker.style, { left: `${box.left}px`, top: `${(after ? box.bottom : box.top) - 2}px`, width: `${box.width}px`, height: '3px' });
  }
  // A drag that ends without its release (the browser took the finger to pan,
  // the window lost focus, edit mode ended): its ghost and marker go, and
  // nothing is pinned, moved or saved.
  function clearDrag() {
    const current = drag;
    drag = null; ghost?.remove(); marker?.remove(); ghost = marker = null;
    current?.element.classList.remove('layout-dragging');
    return current;
  }
  function down(event: PointerEvent) {
    // A drag still held when its own pointer, or a first finger, presses again
    // never had its release: it ends here, changing nothing.
    if (drag && (event.pointerId === drag.pointer || event.isPrimary)) clearDrag();
    if (!editing || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || banner.contains(target)) return;
    const floating = target.closest<HTMLElement>('.floating-shortcut');
    const item = floating ? null : BARS.flatMap(bar => itemsOf(bar)).find(element => element.contains(target));
    if (!floating && !item) return;
    event.preventDefault(); event.stopImmediatePropagation();
    // (A second finger, while the first drags, takes nothing over.)
    if (drag) return;
    start = { x: event.clientX, y: event.clientY }; moved = false;
    drag = floating ? { kind: 'floating', index: Number(floating.dataset.index), element: floating, pointer: event.pointerId }
      : { kind: 'item', element: item!, bar: barOfItem(item!)!, pointer: event.pointerId };
    ghost = drag.element.cloneNode(true) as HTMLElement;
    ghost.removeAttribute('id'); ghost.classList.add('layout-ghost');
    const box = drag.element.getBoundingClientRect();
    Object.assign(ghost.style, { width: `${box.width}px`, height: `${box.height}px`, left: `${box.left}px`, top: `${box.top}px` });
    ghost.dataset.width = `${box.width}px`; ghost.dataset.height = `${box.height}px`;
    ghost.dataset.dx = String(event.clientX - box.left); ghost.dataset.dy = String(event.clientY - box.top);
    marker = document.createElement('div'); marker.className = 'layout-marker'; marker.hidden = true;
    document.body.append(ghost, marker);
    drag.element.classList.add('layout-dragging');
  }
  function move(event: PointerEvent) {
    if (!drag || !ghost || event.pointerId !== drag.pointer) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) moved = true;
    ghost.style.left = `${event.clientX - Number(ghost.dataset.dx)}px`;
    ghost.style.top = `${event.clientY - Number(ghost.dataset.dy)}px`;
    ghost.style.width = ghost.dataset.width!; ghost.style.height = ghost.dataset.height!;
    const inside = insideViewport(event.clientX, event.clientY);
    if (drag.kind === 'item') {
      const target = insertion(drag.bar, event.clientX, event.clientY);
      placeMarker(drag.bar, target);
      ghost.classList.toggle('layout-pinning', !target && inside);
      if (!target && inside) snapGhost(event.clientX, event.clientY);
    } else {
      ghost.classList.toggle('layout-removing', !inside);
      if (inside) snapGhost(event.clientX, event.clientY, drag.index);
    }
  }
  function up(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointer) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const current = clearDrag()!;
    if (!moved) return;
    if (current.kind === 'floating') {
      const list = [...getInterfaceConfig().layout.floating];
      if (insideViewport(event.clientX, event.clientY)) list[current.index] = { ...list[current.index], ...dropCell(event.clientX, event.clientY, current.index) };
      else { list.splice(current.index, 1); options.report('Shortcut removed'); }
      setFloating(list);
      return;
    }
    const target = insertion(current.bar, event.clientX, event.clientY);
    if (target) {
      const { index, items } = target;
      const before = items[index];
      if (before) before.before(current.element); else items[items.length - 1]?.after(current.element) ?? barElement(current.bar)!.append(current.element);
      saveOrder(current.bar);
      return;
    }
    if (insideViewport(event.clientX, event.clientY)) {
      const command = commandOfElement(current.element);
      if (!command) { options.report('This button has no command to pin.'); return; }
      const box = options.viewport.getBoundingClientRect();
      pinCommand(command, cellAt(event.clientX - box.left, event.clientY - box.top, box.width, box.height));
      options.report(`Pinned ${options.getCommands().find(entry => entry.id === command)?.label ?? command}`);
    }
  }
  // In edit mode a click only arranges: it never runs a button.
  function click(event: MouseEvent) {
    if (!editing) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || banner.contains(target)) return;
    if (target.closest('.floating-shortcut') || BARS.some(bar => itemsOf(bar).some(item => item.contains(target)))) {
      event.preventDefault(); event.stopImmediatePropagation();
    }
  }
  window.addEventListener('pointerdown', down, true);
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', event => { if (event.pointerId === drag?.pointer) clearDrag(); }, true);
  window.addEventListener('blur', () => { clearDrag(); });
  window.addEventListener('click', click, true);
  // (Not while a box that holds the page is open, the cheatsheet or Hotkeys: that Escape is the box's, which closes it,
  // and the editing goes on.)
  window.addEventListener('keydown', event => {
    if (editing && event.key === 'Escape' && !drag && !boxHoldsPage()) { event.preventDefault(); setEditing(false); }
  }, true);

  function fillPinList() {
    const commands = options.getCommands().filter(command => !['command-search', 'marking-menu', 'cheatsheet'].includes(command.id) || command.id === 'command-search');
    pin.innerHTML = '<option value="">Pin a command…</option>' + commands.map(command =>
      `<option value="${command.id.replace(/"/g, '&quot;')}"></option>`).join('');
    for (const [i, command] of commands.entries()) pin.options[i + 1].textContent = command.label;
  }
  pin.onchange = () => {
    if (!pin.value) return;
    // The first free cell along the bottom-left rows.
    pinCommand(pin.value, { anchor: 'bl', col: 0, row: 0 });
    pin.value = '';
  };
  banner.querySelector<HTMLButtonElement>('#layout-done')!.onclick = () => setEditing(false);

  function setEditing(on: boolean) {
    if (editing === on) return;
    editing = on;
    if (!on) clearDrag();
    document.body.classList.toggle('layout-editing', on);
    banner.hidden = !on;
    if (on) fillPinList();
    for (const listener of listeners) listener(on);
    options.report(on ? 'Editing layout · drag buttons to rearrange, or onto the viewport to pin them on its grid · drag a pin off to remove · Escape or Done finishes' : 'Layout saved');
  }

  onInterfaceConfigChange(() => { applyOrder(); renderFloating(); });
  applyOrder(); renderFloating();
  return {
    setEditing, get editing() { return editing; },
    onEditingChange(listener: (on: boolean) => void) { listeners.add(listener); },
    /** Restore the bars' original order (before a defaults restore). */
    refresh() { applyOrder(); renderFloating(); },
    /** Redraw the pins, once what they show is ready (material swatches). */
    redraw() { renderFloating(); },
  };
}
