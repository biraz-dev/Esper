import { commandKeys, type Command } from './command-search';
import { RING, childAngles, pick, position, topAngles, type MenuNode, type Pick } from './marking-menu-math';
import { keyName } from './hotkeys';
import './marking-menu.css';

type Options = {
  /** The menu to show, read each time it opens. */
  getTree: () => MenuNode[];
  /** The key held for a gesture ("X": one key, no modifiers; '' for none), read each time. */
  getKey: () => string;
  /** Whether a right-click on the viewport opens the menu. */
  rightClick?: () => boolean;
  /** The canvas a right-click opens the menu over. */
  canvas: HTMLElement;
  getCommands: () => Command[];
  canOpen: () => boolean;
  restoreFocus: () => void;
  onOpen?: () => void;
  /** Says why a chosen command cannot run now. */
  onUnavailable?: (text: string) => void;
};
type Entry = { node: MenuNode; element: HTMLButtonElement; top: number; child: number | null; spoke: SVGLineElement };

const SVG = 'http://www.w3.org/2000/svg';

// A marking menu: right-click the viewport (without dragging) to open it and
// click an item, or hold X, flick toward an item and let go. Categories sit on
// a ring around the press point; moving out through one grows its items in an
// arc beyond it. The menu only chooses an existing command: availability, undo
// and focus behave as in Search.
export function createMarkingMenu(options: Options) {
  const root = document.createElement('div');
  root.id = 'marking-menu'; root.hidden = true;
  root.setAttribute('role', 'menu'); root.setAttribute('aria-label', 'Marking menu');
  const spokes = document.createElementNS(SVG, 'svg'); spokes.classList.add('mm-spokes'); spokes.setAttribute('aria-hidden', 'true');
  // The stroke of a gesture, drawn from the centre as the pointer moves.
  const trail = document.createElementNS(SVG, 'polyline'); trail.classList.add('mm-trail');
  const centre = document.createElement('div'); centre.className = 'mm-centre';
  const hub = document.createElement('div'); hub.className = 'mm-hub'; hub.setAttribute('aria-hidden', 'true');
  hub.innerHTML = '<span class="mm-dot"></span><strong class="mm-title"></strong><small class="mm-hint"></small>';
  centre.append(hub); root.append(spokes, centre);
  let stroke: string[] = [];
  document.body.append(root);
  const title = hub.querySelector<HTMLElement>('.mm-title')!, hint = hub.querySelector<HTMLElement>('.mm-hint')!;

  let tree: MenuNode[] = [];
  let tops: number[] = [];
  const entries: Entry[] = [];
  spokes.append(trail);
  // The bubbles and spokes for the current menu.
  function rebuild() {
    for (const entry of entries) { entry.element.remove(); entry.spoke.remove(); }
    entries.length = 0;
    tree = options.getTree();
    tops = topAngles(tree.length);
    for (const [t, node] of tree.entries()) {
      const at = position(tops[t], RING.inner);
      entries.push(item(node, t, null, { x: 0, y: 0 }, at, t));
      const kids = node.children ?? [], angles = childAngles(tops[t], kids.length);
      for (const [c, child] of kids.entries()) entries.push(item(child, t, c, at, position(angles[c], RING.outer), c));
    }
  }
  function item(node: MenuNode, top: number, child: number | null, from: { x: number; y: number }, to: { x: number; y: number }, order: number): Entry {
    const element = document.createElement('button');
    element.type = 'button'; element.tabIndex = -1;
    element.className = child === null ? 'mm-item mm-top' : 'mm-item mm-child';
    element.dataset.menuId = node.id; element.setAttribute('role', 'menuitem'); element.setAttribute('aria-label', node.label);
    element.style.setProperty('--fx', `${from.x}px`); element.style.setProperty('--fy', `${from.y}px`);
    element.style.setProperty('--x', `${to.x}px`); element.style.setProperty('--y', `${to.y}px`);
    element.style.setProperty('--i', String(order));
    element.innerHTML = `<svg viewBox="0 0 36 36" aria-hidden="true">${node.icon}</svg><span class="mm-label"></span>`;
    element.querySelector<HTMLElement>('.mm-label')!.textContent = node.label;
    centre.append(element);
    const spoke = document.createElementNS(SVG, 'line'); spoke.classList.add(child === null ? 'mm-top' : 'mm-child');
    spokes.insertBefore(spoke, trail);
    return { node, element, top, child, spoke };
  }

  let mode: 'gesture' | 'sticky' | null = null;
  let held: 'key' | 'right' | null = null;
  let state: Pick = { top: null, child: null, expanded: null };
  // The menu is drawn around `middle`, moved in from an edge to fit; a
  // gesture goes by its direction from `origin`, where it began, so a flick
  // near an edge picks what the same flick picks anywhere.
  let middle = { x: 0, y: 0 }, origin = { x: 0, y: 0 }, moved = false;
  let pointer: { x: number; y: number } | null = null;
  let rightPress: { x: number; y: number; time: number } | null = null;
  let previousFocus: HTMLElement | null = null;
  const commandFor = (node: MenuNode) => node.command ? options.getCommands().find(command => command.id === node.command) : undefined;
  const enabled = (command: Command | undefined) => !!command && (command.enabled?.() ?? true);

  function layoutSpokes() {
    const line = (spoke: SVGLineElement, a: { x: number; y: number }, b: { x: number; y: number }) => {
      spoke.setAttribute('x1', String(middle.x + a.x)); spoke.setAttribute('y1', String(middle.y + a.y));
      spoke.setAttribute('x2', String(middle.x + b.x)); spoke.setAttribute('y2', String(middle.y + b.y));
      spoke.style.setProperty('--length', String(Math.hypot(b.x - a.x, b.y - a.y)));
    };
    const edge = RING.bubble / 2 + 3;
    for (const entry of entries) {
      const parent = tops[entry.top];
      if (entry.child === null) line(entry.spoke, position(parent, 22), position(parent, RING.inner - edge));
      else {
        const angle = childAngles(parent, tree[entry.top].children!.length)[entry.child];
        const from = position(parent, RING.inner), to = position(angle, RING.outer);
        const length = Math.hypot(to.x - from.x, to.y - from.y), ux = (to.x - from.x) / length, uy = (to.y - from.y) / length;
        line(entry.spoke, { x: from.x + ux * edge, y: from.y + uy * edge }, { x: to.x - ux * edge, y: to.y - uy * edge });
      }
    }
  }
  function refreshAvailability() {
    for (const entry of entries) {
      if (!entry.node.command) continue;
      const command = commandFor(entry.node), on = enabled(command), key = command && commandKeys(command)[0];
      entry.element.setAttribute('aria-disabled', String(!on));
      entry.element.title = on ? command!.label + (key ? ` · ${key}` : '')
        : command?.reason?.() ?? 'Not available here.';
    }
  }
  function show(next: Pick) {
    state = next;
    for (const entry of entries) {
      const grown = entry.child !== null && next.expanded === entry.top;
      const active = entry.top === next.top && (entry.child === null ? next.child === null : entry.child === next.child && grown);
      entry.element.classList.toggle('mm-grown', grown);
      entry.element.dataset.active = String(active && (entry.child !== null || next.child === null));
      entry.element.dataset.expanded = String(entry.child === null && next.expanded === entry.top);
      entry.spoke.classList.toggle('mm-shown', entry.child === null || grown);
      entry.spoke.classList.toggle('mm-active', active || (entry.child === null && entry.top === next.top));
    }
    const node = next.top === null ? null : next.child === null ? tree[next.top] : tree[next.top].children![next.child];
    const command = node ? commandFor(node) : undefined;
    if (!node) { title.textContent = 'Menu'; hint.textContent = mode === 'gesture' ? 'Release to cancel' : 'Click to cancel'; }
    else if (!node.command) { title.textContent = node.label; hint.textContent = `${node.children?.length ?? 0} items · keep going`; }
    else {
      title.textContent = command?.label ?? node.label;
      hint.textContent = enabled(command) ? commandKeys(command!)[0] ?? '' : command?.reason?.() ?? 'Not available here';
    }
  }
  function open(x: number, y: number, how: 'gesture' | 'sticky') {
    if (mode || !options.canOpen()) return false;
    options.onOpen?.();
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Keep the whole menu on screen; the centre moves in from an edge.
    const reach = RING.outer + RING.bubble / 2 + 28;
    const clamp = (value: number, size: number) => size > 2 * reach ? Math.max(reach, Math.min(size - reach, value)) : size / 2;
    middle = { x: clamp(x, window.innerWidth), y: clamp(y, window.innerHeight) }; origin = { x, y };
    centre.style.left = `${middle.x}px`; centre.style.top = `${middle.y}px`;
    root.style.setProperty('--cx', `${middle.x}px`); root.style.setProperty('--cy', `${middle.y}px`);
    rebuild();
    mode = how; moved = false;
    stroke = how === 'gesture' ? [`${origin.x},${origin.y}`] : [];
    trail.setAttribute('points', stroke.join(' '));
    layoutSpokes(); refreshAvailability();
    root.hidden = false; root.classList.remove('mm-open');
    show({ top: null, child: null, expanded: null });
    root.dataset.mode = how;
    // Next frame: the ring grows out from the centre.
    void root.offsetWidth; root.classList.add('mm-open');
    return true;
  }
  function close(executing = false) {
    if (!mode) return;
    mode = null; held = null;
    root.classList.remove('mm-open'); root.hidden = true;
    show({ top: null, child: null, expanded: null });
    if (!executing && previousFocus?.isConnected && !previousFocus.closest('[hidden]')) previousFocus.focus({ preventScroll: true });
    else options.restoreFocus();
  }
  function run(node: MenuNode) {
    const command = commandFor(node);
    if (!command) { close(); return; }
    if (!enabled(command)) { options.onUnavailable?.(`${command.label}: ${command.reason?.() ?? 'not available now'}`); close(); return; }
    if (!options.canOpen()) { close(); return; }
    // Run after closing, as Search does, so focus and pointer state are back.
    close(true); command.run();
  }
  function track(x: number, y: number) {
    if (mode === 'gesture') {
      stroke.push(`${x},${y}`);
      if (stroke.length > 160) stroke = stroke.slice(-160);
      trail.setAttribute('points', stroke.join(' '));
    }
    // Pointing at what is drawn (sticky), it goes by the drawn menu.
    const from = mode === 'gesture' ? origin : middle;
    const next = pick(tree, x - from.x, y - from.y, state.expanded);
    if (Math.hypot(x - from.x, y - from.y) >= RING.dead) moved = true;
    show(next);
  }
  // A gesture ends: run the item under it, or keep the menu open on a chosen
  // category (or after a tap without movement) for clicking.
  function release() {
    held = null;
    const top = state.top === null ? null : tree[state.top];
    const child = state.child === null || !top ? null : top.children![state.child];
    if (child) run(child);
    else if (top?.command) run(top);
    else if (top || !moved) { mode = 'sticky'; root.dataset.mode = 'sticky'; stroke = []; trail.setAttribute('points', ''); show(top ? { top: state.top, child: null, expanded: state.top } : state); }
    else close();
  }

  const blocked = (target: EventTarget | null) => target instanceof Element &&
    !!target.closest('input, select, textarea, dialog, [contenteditable]:not([contenteditable="false"]), [role="textbox"]');
  function keydown(event: KeyboardEvent) {
    if (mode) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); }
      else if (event.key === 'Enter' && !event.repeat) {
        event.preventDefault(); event.stopImmediatePropagation();
        const top = state.top === null ? null : tree[state.top];
        const child = state.child === null || !top ? null : top.children![state.child];
        if (child) run(child);
      } else if (keyName(event.key) === options.getKey()) { event.preventDefault(); event.stopImmediatePropagation(); }
      return;
    }
    if (keyName(event.key) !== options.getKey() || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
      event.shiftKey || event.defaultPrevented || blocked(event.target)) return;
    const at = pointer ?? (() => { const box = options.canvas.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })();
    if (open(at.x, at.y, 'gesture')) { held = 'key'; event.preventDefault(); event.stopImmediatePropagation(); }
  }
  function keyup(event: KeyboardEvent) {
    if (held === 'key' && keyName(event.key) === options.getKey()) { event.preventDefault(); event.stopImmediatePropagation(); release(); }
  }
  function move(event: PointerEvent) {
    pointer = { x: event.clientX, y: event.clientY };
    if (rightPress && Math.hypot(event.clientX - rightPress.x, event.clientY - rightPress.y) > 5) rightPress = null;
    if (mode) track(event.clientX, event.clientY);
  }
  function down(event: PointerEvent) {
    pointer = { x: event.clientX, y: event.clientY };
    if (mode) {
      event.preventDefault(); event.stopImmediatePropagation();
      // A click during a gesture chooses what the gesture points at.
      if (mode === 'gesture') { if (event.button === 0) release(); return; }
      if (event.button !== 0) { close(); return; }
      // Sticky: a click chooses by direction, like the gesture.
      const next = pick(tree, event.clientX - middle.x, event.clientY - middle.y, state.expanded);
      const hit = event.target instanceof Element ? event.target.closest<HTMLElement>('.mm-item') : null;
      const entry = hit ? entries.find(e => e.element === hit) : undefined;
      const choice = entry ? { top: entry.top, child: entry.child, expanded: entry.top } : next;
      const top = choice.top === null ? null : tree[choice.top];
      if (!top || Math.hypot(event.clientX - middle.x, event.clientY - middle.y) > RING.outer + RING.bubble + 40 && !entry) { close(); return; }
      if (choice.child !== null) run(top.children![choice.child]);
      else if (top.command) run(top);
      else show({ top: choice.top, child: null, expanded: choice.top });
      return;
    }
    if (event.button !== 2 || event.target !== options.canvas) return;
    if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Shift + right-drag: the mouse-only gesture, instead of panning.
      if (open(event.clientX, event.clientY, 'gesture')) { held = 'right'; event.preventDefault(); event.stopImmediatePropagation(); }
      return;
    }
    rightPress = event.ctrlKey || event.metaKey || event.altKey || options.rightClick?.() === false ? null
      : { x: event.clientX, y: event.clientY, time: performance.now() };
  }
  function up(event: PointerEvent) {
    if (held === 'right' && event.button === 2) { event.preventDefault(); event.stopImmediatePropagation(); release(); return; }
    const press = rightPress; rightPress = null;
    // A right-click without dragging (a drag pans the camera) opens the menu.
    if (event.button === 2 && press && !mode && performance.now() - press.time < 600) open(press.x, press.y, 'sticky');
  }
  function contextmenu(event: MouseEvent) { if (mode || event.target === options.canvas) event.preventDefault(); }
  function cancel() { rightPress = null; if (mode) close(); }
  window.addEventListener('keydown', keydown, true);
  window.addEventListener('keyup', keyup, true);
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerdown', down, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', cancel, true);
  window.addEventListener('contextmenu', contextmenu, true);
  window.addEventListener('blur', cancel);
  window.addEventListener('resize', cancel);
  return {
    open: (x: number, y: number) => open(x, y, 'sticky'),
    close: () => close(),
    get isOpen() { return mode !== null; },
    dispose() {
      close(); root.remove();
      window.removeEventListener('keydown', keydown, true);
      window.removeEventListener('keyup', keyup, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('contextmenu', contextmenu, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('resize', cancel);
    },
  };
}
