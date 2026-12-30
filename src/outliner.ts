import type { Mesh } from 'three';
import { parentOf, parentForDrop, withDescendants } from './hierarchy';
import { rowPlacement, type RowPlacement } from './outliner-hit';
import './outliner.css';
import { renderIcon } from './graphite-icons';
import { objectKindIcon, type ObjectKindIcon } from './object-kind';
import { showBox } from './box-presses';

type Visibility = {
  onToggleVisibility: (object: Mesh) => void;
  isVisible: (object: Mesh) => boolean;
};

// Rows nest in their parent's row down to this depth, far deeper than real
// work goes. Deeper rows, which only a file made by hand has, sit in their
// ancestor's row at this depth (sync): a browser lays out boxes one inside
// another by recursion, and a thousand levels made the tab give way.
const NESTED = 32;

// Nested scene rows share the viewport selection, including its active (last) object.
export function createOutliner(
  objects: Mesh[],
  select: (objects: Mesh[]) => void,
  rename: (object: Mesh, name: string) => void,
  canvas: HTMLCanvasElement,
  reparent: (children: Mesh[], parent: Mesh | null) => void,
  isManipulating: () => boolean,
  reorder: (object: Mesh, target: Mesh | null, before: boolean) => void,
  visibility?: Visibility,
) {
  const panel = document.querySelector<HTMLElement>('#outliner')!;
  const list = document.querySelector<HTMLElement>('#object-list')!;
  const show = document.querySelector<HTMLButtonElement>('#show-outliner');
  const dialog = document.querySelector<HTMLDialogElement>('#rename-dialog')!;
  const input = document.querySelector<HTMLInputElement>('#object-name')!;
  // (`name` and `kind`: the name and the kind of object the row shows now, a kind as `kindKey` writes it.)
  type Row = { node: HTMLDivElement; button: HTMLButtonElement; eye: HTMLButtonElement;
    collapse: HTMLButtonElement; children: HTMLDivElement; name: string | null; kind: string };
  const rows = new Map<Mesh, Row>();
  // All a row's icon shows of a kind of object: the glyph, the two marks its colour goes by, and its words. (Its words
  // too: a shape given a wall of its own keeps its glyph, and its row went on saying it was solid.)
  const kindKey = (kind: ObjectKindIcon) => `${kind.icon}:${kind.type}:${kind.operation}:${kind.label}`;
  const collapsed = new Set<string>();
  let previousSelection = '';
  // Whether the last refresh (sync) greyed the rows' eyes and fold arrows: something was under way then (unlock).
  let locked = false;
  list.setAttribute('role', 'tree');
  list.setAttribute('aria-label', 'Scene objects');
  const heading = panel.querySelector('h2');
  if (heading) heading.textContent = 'Scene';
  const hint = panel.querySelector<HTMLElement>('.outliner-hint');
  if (hint) {
    hint.textContent = 'Shift-click a range · Ctrl-click adds · P parents';
    hint.title = 'Gold marks the active parent target · Shift-click selects every row from the last one chosen · Ctrl-click adds or takes out one · ↑/↓ selects visible rows · Enter renames';
  }
  let dragged: Mesh[] = [];
  const root = document.querySelector<HTMLElement>('#scene-root')!;
  // Internal pointer dragging avoids native HTML drag thresholds and dead gaps.
  const feedback = document.createElement('div');
  feedback.className = 'outliner-drag-feedback';
  feedback.hidden = true;
  feedback.setAttribute('aria-hidden', 'true');
  document.body.append(feedback);
  type Point = { x: number; y: number };
  type Intent = { element: HTMLElement; target: Mesh | null; placement: RowPlacement | 'end'; invalid: boolean };
  let press: { id: number; object: Mesh; x: number; y: number } | null = null;
  let point: Point = { x: 0, y: 0 };
  let intent: Intent | null = null;
  let scrolling = 0;
  let lastFrame = 0;
  // The part of a pixel the edge scroll still owes (autoScroll).
  let owed = 0;
  let suppressClick = false;

  const visibleButtons = () => Array.from(list.querySelectorAll<HTMLButtonElement>('button[data-object-id]'))
    .filter(button => !button.closest('[hidden]'));
  // Rows deeper than NESTED levels (sync), each after its parent, and those of
  // them with rows of their own: they all sit in one row's container, so a
  // collapsed one hides the rows below it itself (`folded`: the rows hidden so).
  let flat: Mesh[] = [];
  const flatParents = new Set<Mesh>(), folded = new Set<Mesh>();
  // A row's fold arrow: there while the row holds others, and whether they are folded away.
  function showFold(object: Mesh, row: Row) {
    const hasChildren = row.children.childElementCount > 0 || flatParents.has(object);
    const expanded = !collapsed.has(object.uuid);
    row.collapse.hidden = !hasChildren;
    row.collapse.setAttribute('aria-expanded', String(expanded));
    row.collapse.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} ${object.name}`);
    row.collapse.title = `${expanded ? 'Collapse' : 'Expand'} ${object.name}`;
    row.collapse.textContent = expanded ? '▾' : '▸';
    row.children.hidden = hasChildren && !expanded;
    if (hasChildren) row.node.setAttribute('aria-expanded', String(expanded));
    else row.node.removeAttribute('aria-expanded');
  }
  function applyCollapse() {
    for (const [object, row] of rows) showFold(object, row);
    const hide = new Set<Mesh>();
    for (const object of flat) {
      const parent = parentOf(object, objects);
      if (parent && (hide.has(parent) || (flatParents.has(parent) && collapsed.has(parent.uuid)))) hide.add(object);
    }
    for (const object of folded) if (!hide.has(object)) { const row = rows.get(object); if (row) row.node.hidden = false; }
    for (const object of hide) rows.get(object)!.node.hidden = true;
    folded.clear();
    for (const object of hide) folded.add(object);
  }

  function clearTarget() {
    if (intent) {
      intent.element.classList.remove('drop-target');
      delete intent.element.dataset.dropAction;
      delete intent.element.dataset.dropPlacement;
    }
    intent = null;
  }
  function updateDrop() {
    const bounds = list.getBoundingClientRect();
    const rootBounds = root.getBoundingClientRect();
    const inside = (rect: DOMRect) => point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
    let element: HTMLElement | null = null;
    let target: Mesh | null = null;
    let placement: RowPlacement | 'end' = '';
    if (inside(rootBounds)) element = root;
    else if (inside(bounds)) {
      // Ignore indentation, padding, and inter-row gaps: the whole width hits.
      for (const button of visibleButtons()) {
        const rect = button.getBoundingClientRect();
        if (point.y >= rect.top && point.y < rect.bottom) {
          element = button;
          target = objects.find(mesh => mesh.uuid === button.dataset.objectId)!;
          placement = rowPlacement(point.y - rect.top, rect.height,
            intent?.element === button && intent.placement !== 'end' ? intent.placement : undefined);
          break;
        }
      }
      if (!element) { element = list; placement = 'end'; }
    }
    if (!element) {
      clearTarget();
      document.body.dataset.outlinerDrag = 'invalid';
      feedback.textContent = 'Release to cancel';
    } else {
      const parent = placement ? (target ? parentOf(target, objects) : null) : parentForDrop(dragged[0], target, objects);
      const branch = withDescendants(dragged, objects);
      const invalid = placement ? !!target && branch.includes(target)
        : !!(parent && branch.includes(parent)) || parentOf(dragged[0], objects) === parent;
      const lifting = !target || parent !== target;
      const action = invalid ? 'invalid' : placement && target ? 'reorder' : lifting ? 'lift' : 'parent';
      if (intent?.element !== element) clearTarget();
      intent = { element, target, placement, invalid };
      element.dataset.dropPlacement = placement;
      element.dataset.dropAction = action;
      element.classList.add('drop-target');
      document.body.dataset.outlinerDrag = action;
      feedback.textContent = invalid ? '⊘ Cannot drop here' : placement && target ? `→ Insert ${placement} ${target.name}`
        : !target ? '← Move to scene root' : lifting ? `← Move beside ${target.name}` : `↓ Make child of ${target.name}`;
    }
    feedback.hidden = false;
    feedback.style.left = `${Math.max(8, Math.min(point.x + 18, window.innerWidth - feedback.offsetWidth - 8))}px`;
    feedback.style.top = `${Math.max(8, Math.min(point.y + 18, window.innerHeight - feedback.offsetHeight - 8))}px`;
  }
  function autoScroll(time: number) {
    if (!dragged.length) return;
    const rect = list.getBoundingClientRect();
    const elapsed = Math.min(time - (lastFrame || time), 40);
    lastFrame = time;
    if (point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom) {
      // Keep the center of visible rows stable in a compact Scene panel.
      const edge = Math.min(28, rect.height * .15);
      const speed = point.y < rect.top + edge ? -Math.min(1, (rect.top + edge - point.y) / edge)
        : point.y > rect.bottom - edge ? Math.min(1, (point.y - rect.bottom + edge) / edge) : 0;
      // The list scrolls by whole pixels, so each frame's part of one is
      // carried to the next: as fast at 165 frames a second as at 60. Out of
      // the edge zone or the other way, nothing is owed.
      if (Math.sign(speed) !== Math.sign(owed)) owed = 0;
      owed += speed * elapsed * 0.5;
      const step = Math.trunc(owed);
      const before = list.scrollTop;
      list.scrollTop += step;
      if (list.scrollTop !== before) { owed -= step; updateDrop(); } else if (step) owed = 0; // (The list's end.)
    } else owed = 0;
    scrolling = requestAnimationFrame(autoScroll);
  }
  function finishDrag() {
    const id = press?.id;
    press = null;
    dragged = [];
    cancelAnimationFrame(scrolling);
    scrolling = lastFrame = owed = 0;
    clearTarget();
    feedback.hidden = true;
    panel.classList.remove('outliner-dragging');
    delete document.body.dataset.outlinerDrag;
    if (id !== undefined && list.hasPointerCapture(id)) list.releasePointerCapture(id);
    // Suppress the click synthesized from this gesture, preserving normal clicks.
    setTimeout(() => { suppressClick = false; }, 0);
  }
  window.addEventListener('pointermove', event => {
    if (!press || event.pointerId !== press.id) return;
    if (!objects.includes(press.object)) { finishDrag(); return; }
    point = { x: event.clientX, y: event.clientY };
    if (!dragged.length) {
      if (Math.hypot(point.x - press.x, point.y - press.y) < 5) return;
      select([press.object]);
      dragged = [press.object];
      suppressClick = true;
      panel.classList.add('outliner-dragging');
      list.setPointerCapture(event.pointerId);
      scrolling = requestAnimationFrame(autoScroll);
    }
    event.preventDefault();
    updateDrop();
  }, { passive: false });
  window.addEventListener('pointerup', event => {
    if (!press || event.pointerId !== press.id) return;
    if (!objects.includes(press.object)) { finishDrag(); return; }
    if (dragged.length) {
      point = { x: event.clientX, y: event.clientY };
      updateDrop(); // Commit the operation actually previewed under the release.
      if (intent && !intent.invalid) {
        if (intent.placement) reorder(dragged[0], intent.target, intent.placement === 'before');
        else {
          const parent = parentForDrop(dragged[0], intent.target, objects);
          if (parent) collapsed.delete(parent.uuid);
          reparent(dragged, parent);
          applyCollapse();
        }
      }
      canvas.focus({ preventScroll: true });
    }
    finishDrag();
  });
  window.addEventListener('pointercancel', event => { if (event.pointerId === press?.id) finishDrag(); });
  list.addEventListener('lostpointercapture', event => {
    // Touch starts with implicit capture on the row; transferring it to the
    // list also bubbles a lost-capture event from that row. Keep dragging.
    if (event.target === list && event.pointerId === press?.id) finishDrag();
  });
  window.addEventListener('blur', finishDrag);
  for (const type of ['click', 'dblclick']) window.addEventListener(type, event => {
    if (suppressClick) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  window.addEventListener('keydown', event => {
    if (!dragged.length) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.key === 'Escape') finishDrag();
  }, true);
  let selected: Mesh[] = [];
  // Where a Shift-click's range begins: the row last pressed without Shift, while it is still selected; else the
  // active object, however it was chosen (in the view, or by a command).
  let rangeFrom: Mesh | null = null;
  /** Every row on show from there to `object`, in the list's order, the pressed one last: it is the active one.
   * A folded branch is taken as its one row. `adding`: beside what is selected already. */
  function rangeTo(object: Mesh, adding: boolean): Mesh[] {
    const shown = visibleButtons().map(button => button.dataset.objectId), byId = new Map(objects.map(mesh => [mesh.uuid, mesh]));
    let from: Mesh | null | undefined = rangeFrom && selected.includes(rangeFrom) ? rangeFrom : selected[selected.length - 1];
    // (One in a folded branch begins at the branch's row.)
    while (from && !shown.includes(from.uuid)) from = parentOf(from, objects);
    if (!from) { rangeFrom = object; return [object]; }
    rangeFrom = from;
    const a = shown.indexOf(from.uuid), b = shown.indexOf(object.uuid), step = a <= b ? 1 : -1, range: Mesh[] = [];
    for (let i = a; i !== b + step; i += step) range.push(byId.get(shown[i]!)!);
    return adding ? [...selected.filter(mesh => !range.includes(mesh)), ...range] : range;
  }
  let renaming: Mesh | null = null;

  window.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const target = event.target as HTMLElement;
    if (panel.hidden || dragged.length || isManipulating() || event.ctrlKey || event.metaKey ||
      event.altKey || event.shiftKey || target.isContentEditable ||
      target.closest('input, select, textarea, dialog') ||
      (target !== canvas && !list.contains(target))) return;
    // Read DOM order so children follow their parent, including after reparenting.
    const buttons = visibleButtons();
    if (!buttons.length) return;
    event.preventDefault();
    let active = selected[selected.length - 1];
    // A collapsed branch may retain a selected descendant. Navigate from its
    // nearest visible ancestor instead of unexpectedly jumping to the top.
    const visible = new Set(buttons.map(button => button.dataset.objectId));
    while (active && !visible.has(active.uuid)) active = parentOf(active, objects)!;
    const index = buttons.findIndex(button => button.dataset.objectId === active?.uuid);
    const next = index < 0 ? (event.key === 'ArrowDown' ? 0 : buttons.length - 1)
      : Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
    const button = buttons[next];
    const object = objects.find(mesh => mesh.uuid === button.dataset.objectId)!;
    select([object]);
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  function setVisible(visible: boolean) {
    panel.hidden = !visible;
    if (show) {
      show.hidden = visible;
      show.setAttribute('aria-expanded', String(visible));
      if (!visible) show.focus();
    } else if (!visible) canvas.focus({ preventScroll: true });
  }
  document.querySelector<HTMLButtonElement>('#hide-outliner')!.onclick = () => setVisible(false);
  if (show) show.onclick = () => { setVisible(true); document.querySelector<HTMLButtonElement>('#hide-outliner')!.focus(); };

  function beginRename(object: Mesh) {
    renaming = object;
    input.setCustomValidity('');
    input.value = object.name;
    showBox(dialog);
    input.focus();
    input.select();
  }
  function finishRename() {
    const name = input.value.trim();
    if (!name) { input.setCustomValidity('Enter an object name.'); input.reportValidity(); return; }
    if (renaming && objects.includes(renaming)) rename(renaming, name);
    dialog.close();
  }
  document.querySelector<HTMLButtonElement>('#confirm-rename')!.onclick = finishRename;
  input.onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); finishRename(); }
  };
  input.oninput = () => input.setCustomValidity('');
  document.querySelector<HTMLButtonElement>('#cancel-rename')!.onclick = () => dialog.close();
  dialog.addEventListener('close', () => { renaming = null; canvas.focus({ preventScroll: true }); });

  // What a row says of its own object: its kind (`kind`, where the caller has worked it out) and name, whether it is
  // selected and shown, and whether it is a group that cuts. Not whether its eye and fold arrow answer: sync greys
  // them, and unlock gives them back.
  function showRow(object: Mesh, row: Row, kind = objectKindIcon(object, objects)) {
    const active = object === selected[selected.length - 1];
    const visible = visibility?.isVisible(object) ?? true;
    // A null set to Subtract or Intersect: its SDFs cut as one (sdf-scope.ts).
    const operation = object.userData.kind === 'null' ? object.userData.sdf?.operation : undefined;
    const cutting = operation === 'subtract' || operation === 'intersect' ? operation : '';
    // What kind of object it is, at a glance (objectKindIcon), before its name.
    const key = kindKey(kind);
    if (row.name !== object.name || row.kind !== key) {
      const icon = document.createElement('span');
      icon.className = 'object-kind'; icon.dataset.type = kind.type; icon.title = kind.label;
      if (kind.operation) icon.dataset.operation = kind.operation;
      icon.innerHTML = renderIcon(kind.icon, { size: 16 });
      row.button.replaceChildren(icon, document.createTextNode(object.name));
      row.name = object.name; row.kind = key;
    }
    row.button.dataset.kind = kind.type;
    row.button.setAttribute('aria-label', object.name);
    row.button.setAttribute('aria-description', [active ? 'Active object; parenting target' : selected.includes(object) ? 'Selected object' : '',
      visible ? '' : 'Hidden in viewport', cutting === 'subtract' ? 'Its SDFs subtract' : cutting ? 'Its SDFs intersect' : ''].filter(Boolean).join('. '));
    if (cutting) row.button.dataset.cutting = cutting; else delete row.button.dataset.cutting;
    row.button.setAttribute('aria-pressed', String(selected.includes(object)));
    row.button.dataset.active = String(active);
    row.button.dataset.parentId = parentOf(object, objects)?.uuid ?? '';
    row.button.dataset.visible = String(visible);
    row.node.setAttribute('aria-label', object.name);
    row.node.setAttribute('aria-selected', String(selected.includes(object)));
    row.eye.setAttribute('aria-label', `${visible ? 'Hide' : 'Show'} ${object.name}`);
    row.eye.setAttribute('aria-pressed', String(visible));
    row.eye.title = `${visible ? 'Hide' : 'Show'} ${object.name} in viewport`;
    row.button.title = `${object.name}${active ? ' · Active (parent target)' : ''} · Shift-click selects every row to here · Ctrl-click adds or takes it out · Drop in middle to parent or lift; drop at top/bottom edge to reorder`;
    row.children.setAttribute('aria-label', `${object.name} children`);
  }

  return {
    renameSelection() { if (selected.length === 1) beginRename(selected[0]); },
    /** Rows that no longer say what their objects are (their kind, as the icon and its words say it, or their name)
     * are written again, and no other row: nothing is made, moved or greyed, and a list whose rows are all right is
     * not written at all. Asked for as each edit is committed (main.ts commitEdit). The whole list is refreshed (sync)
     * when the selection, the hierarchy or what is shown changes, and an edit can change what an object is with none
     * of those: To SDF makes a mesh an SDF object, and the Inspector sets a shape to Subtract or gives it a wall of
     * its own. Such a row went on showing what its object had been, until something else refreshed the list. */
    refresh() {
      // (Whether a null holds anything decides its icon: found for every null at once, when the first is met.)
      let parents: Set<unknown> | undefined;
      for (const [object, row] of rows) {
        const holds = object.userData.kind === 'null' && (parents ??= new Set(objects.map(other => other.userData.parentId))).has(object.uuid);
        const kind = objectKindIcon(object, objects, holds), renamed = row.name !== object.name;
        if (!renamed && row.kind === kindKey(kind)) continue;
        showRow(object, row, kind);
        if (renamed) showFold(object, row);
      }
    },
    /** Eyes and fold arrows greyed by a refresh made while something was under way (sync) answer again, once
     * nothing is. Asked for whenever the panels are refreshed (main.ts syncPalette), as they are when the scene stops
     * being busy and when a dragged handle is let go: the list's own next refresh may be long in coming (after a
     * project opened, not until a row was pressed). Nothing else of the list is touched, and no row at all unless
     * they are greyed. */
    unlock() {
      if (!locked || isManipulating()) return;
      locked = false;
      for (const row of rows.values()) row.eye.disabled = row.collapse.disabled = false;
    },
    sync(value: Mesh[], reveal = false) {
      const nextSelection = value.map(object => object.uuid).join(',');
      const revealPath = reveal || nextSelection !== previousSelection;
      previousSelection = nextSelection;
      selected = [...value];
      for (const [object, row] of rows) {
        if (!objects.includes(object)) { row.node.remove(); rows.delete(object); }
      }
      if (revealPath) for (const object of selected) {
        const visited = new Set<Mesh>();
        for (let parent = parentOf(object, objects); parent && !visited.has(parent); parent = parentOf(parent, objects)) {
          visited.add(parent); collapsed.delete(parent.uuid);
        }
      }
      list.querySelector('p')?.remove();
      if (!objects.length) {
        const empty = document.createElement('p');
        empty.textContent = 'No objects';
        list.append(empty);
      }
      for (const object of objects) {
        if (!rows.has(object)) {
          const node = document.createElement('div');
          node.className = 'object-node';
          node.setAttribute('role', 'treeitem');
          node.classList.toggle('object-has-visibility', !!visibility);
          const button = document.createElement('button');
          button.type = 'button';
          button.draggable = false;
          button.dataset.objectId = object.uuid;
          button.onclick = event => {
            const adding = event.ctrlKey || event.metaKey;
            if (event.shiftKey) select(rangeTo(object, adding));
            else { rangeFrom = object; select(!adding ? [object] : selected.includes(object) ? selected.filter(mesh => mesh !== object) : [...selected, object]); }
            canvas.focus({ preventScroll: true });
          };
          button.ondblclick = () => beginRename(object);
          button.onpointerdown = event => {
            if (event.button !== 0 || !event.isPrimary || isManipulating()) return;
            press = { id: event.pointerId, object, x: event.clientX, y: event.clientY };
          };
          // A sibling button keeps visibility separate from row selection,
          // renaming, and the full-width hierarchy drag target.
          const eye = document.createElement('button');
          eye.type = 'button'; eye.className = 'object-visibility'; eye.hidden = !visibility;
          eye.dataset.objectVisibility = object.uuid;
          eye.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="eye-hidden-mark" d="m3 3 18 18"/></svg>';
          eye.onpointerdown = event => event.stopPropagation();
          eye.ondblclick = event => { event.preventDefault(); event.stopPropagation(); };
          eye.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); };
          eye.onclick = event => {
            event.preventDefault(); event.stopPropagation();
            if (!isManipulating()) visibility?.onToggleVisibility(object);
          };
          const children = document.createElement('div');
          children.className = 'object-children';
          children.id = `outliner-children-${object.uuid}`;
          children.setAttribute('role', 'group');
          const collapse = document.createElement('button');
          collapse.type = 'button'; collapse.className = 'object-collapse';
          collapse.dataset.collapseId = object.uuid;
          collapse.setAttribute('aria-controls', children.id);
          collapse.onpointerdown = event => event.stopPropagation();
          collapse.ondblclick = event => { event.preventDefault(); event.stopPropagation(); };
          collapse.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); };
          collapse.onclick = event => {
            event.preventDefault(); event.stopPropagation();
            if (isManipulating()) return;
            if (collapsed.has(object.uuid)) collapsed.delete(object.uuid); else collapsed.add(object.uuid);
            applyCollapse();
          };
          node.append(button, collapse, eye, children);
          rows.set(object, { node, button, eye, collapse, children, name: null, kind: '' });
        }
        const row = rows.get(object)!;
        showRow(object, row);
        row.eye.disabled = isManipulating();
        row.collapse.disabled = isManipulating();
      }
      locked = isManipulating();
      // Calculate hierarchy depth iteratively; deep saved hierarchies do not
      // require recursive DOM walking or a parent-chain scan for every row.
      const children = new Map<Mesh | null, Mesh[]>();
      for (const object of objects) {
        const parent = parentOf(object, objects);
        const group = children.get(parent) ?? []; group.push(object); children.set(parent, group);
      }
      const pending = (children.get(null) ?? []).map(object => ({ object, depth: 0 }));
      const visited = new Set<Mesh>(), deep = new Set<Mesh>(), anchors: Mesh[] = [];
      for (let i = 0; i < pending.length; i++) {
        const { object, depth } = pending[i];
        if (visited.has(object)) continue; visited.add(object);
        const row = rows.get(object)!;
        row.node.setAttribute('aria-level', String(depth + 1));
        const indent = Math.min(depth, 8);
        row.node.style.setProperty('--outliner-depth', String(indent));
        // Past the branch toggle (outliner.css), a step further in at each level.
        row.button.style.paddingLeft = `calc(var(--sj-inline-target) + 10px + ${indent * 16}px)`;
        if (depth === NESTED) anchors.push(object); else if (depth > NESTED) deep.add(object);
        for (const child of children.get(object) ?? []) pending.push({ object: child, depth: depth + 1 });
      }
      // Match sibling order to the saved object order without rebuilding rows.
      const indices = new Map<HTMLElement, number>();
      const place = (object: Mesh, container: HTMLElement) => {
        const node = rows.get(object)!.node;
        const index = indices.get(container) ?? 0;
        if (container.children[index] !== node) container.insertBefore(node, container.children[index] ?? null);
        indices.set(container, index + 1);
      };
      for (const object of objects) {
        if (deep.has(object)) continue;
        const parent = parentOf(object, objects);
        place(object, parent ? rows.get(parent)!.children : list);
      }
      // Rows deeper than NESTED go in their ancestor's row at that depth, each
      // after its parent, indented as before (eight steps at most).
      flat = []; flatParents.clear();
      for (const anchor of anchors) {
        const container = rows.get(anchor)!.children, stack = [...(children.get(anchor) ?? [])].reverse();
        for (let object = stack.pop(); object; object = stack.pop()) {
          place(object, container); flat.push(object);
          const below = children.get(object) ?? [];
          if (below.length) flatParents.add(object);
          for (let i = below.length - 1; i >= 0; i--) stack.push(below[i]);
        }
      }
      applyCollapse();
      if (revealPath && !panel.hidden) rows.get(selected[selected.length - 1])?.button
        .scrollIntoView({ block: 'nearest', inline: 'nearest' });
    },
  };
}
