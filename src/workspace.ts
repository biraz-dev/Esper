import { matches } from './hotkeys';
import './workspace.css';
import { boxHoldsPage } from './box-presses';

type Options = { canvas: HTMLCanvasElement; canOpen: () => boolean; onOpen?: () => void };

// These sheets only rehouse existing controls. Their real handlers still own
// selection, geometry, file IO and history; nothing here models an object.
export function createWorkspace(options: Options) {
  const sheets = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog.workspace-sheet'));
  let current: HTMLDialogElement | null = null;
  let anchor: HTMLElement | null = null;
  const triggers = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-sheet]'));
  const focusCanvas = () => options.canvas.focus({ preventScroll: true });
  // (Remembered in this browser, like the other choices of how the page is laid out.)
  const keepView = document.querySelector<HTMLInputElement>('#view-keep-open');
  if (keepView) {
    try { keepView.checked = localStorage.getItem('esper-view-keep-open') === '1'; } catch { /* No storage: it starts unticked. */ }
    keepView.addEventListener('change', () => { try { localStorage.setItem('esper-view-keep-open', keepView.checked ? '1' : '0'); } catch { /* Not kept. */ } });
  }

  function close(restoreFocus = true) {
    if (!current) return;
    current.close(); current.hidden = true; current = null;
    for (const trigger of triggers()) trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) focusCanvas();
  }
  function position() {
    if (!current) return;
    const bounds = current.getBoundingClientRect();
    const target = anchor?.getBoundingClientRect();
    const pin = !!target && !!anchor?.closest('.floating-shortcut');
    let left = target?.left ?? Math.max(12, window.innerWidth / 2 - bounds.width / 2);
    if (pin) {
      // A pin's sheet goes to the view's nearer side, leaving its middle
      // (where the work usually is) to be seen as the sheet changes it.
      const view = options.canvas.getBoundingClientRect();
      left = target!.left + target!.width / 2 < view.left + view.width / 2 ? view.left + 8 : view.right - bounds.width - 8;
    }
    // (A pin low in the view opens its sheet above it.)
    const low = pin && target!.top > window.innerHeight / 2;
    const top = anchor?.closest('#project-bar') ? 56 : low ? target!.top - bounds.height - 7 : target ? target.bottom + 7 : 56;
    current.style.left = `${Math.max(8, Math.min(left, window.innerWidth - bounds.width - 8))}px`;
    current.style.top = `${Math.max(8, Math.min(top, window.innerHeight - bounds.height - 8))}px`;
  }
  function open(id: string, source?: HTMLElement) {
    const sheet = document.getElementById(id.endsWith('-sheet') ? id : `${id}-sheet`);
    if (!(sheet instanceof HTMLDialogElement) || !sheets.includes(sheet)) return;
    if (current === sheet) { close(); return; }
    if (!options.canOpen()) return;
    options.onOpen?.();
    if (document.querySelector('dialog[open]:not(.workspace-sheet)')) return;
    close(false);
    anchor = source ?? document.querySelector<HTMLElement>(`[data-sheet="${sheet.id}"]`);
    current = sheet; sheet.hidden = false; sync(); sheet.show(); position();
    for (const trigger of triggers()) trigger.setAttribute('aria-expanded', String(trigger.dataset.sheet === sheet.id));
    const first = sheet.querySelector<HTMLElement>('button:not([disabled]):not([data-close-sheet]), input:not([disabled]):not(#view-keep-open), select:not([disabled])');
    (first ?? sheet).focus({ preventScroll: true });
  }

  function reason(button: HTMLButtonElement) {
    if (button.id === 'add-lattice') return 'Select a model to fit a lattice.';
    if (['repair-mesh', 'convert-volume'].includes(button.id)) return 'Select one ordinary mesh.';
    if (['hide-selection', 'isolate-selection'].includes(button.id)) return 'Select an object first.';
    if (button.id === 'show-selection') return 'Select a hidden object in the Scene list.';
    if (button.id === 'show-all') return 'Every object is already shown.';
    if (button.id === 'sdf-resolution-up') return 'The highest SDF preview resolution is selected.';
    if (button.id === 'sdf-resolution-down') return 'The lowest SDF preview resolution is selected.';
    if (button.id === 'wireframe') return 'Wireframes are for meshes: select one. SDFs are drawn from their shapes and have no edges.';
    if (button.id === 'analysis-toggle') return 'Surface analysis is not available during this operation.';
    if (button.id === 'analysis-reverse') return 'Enable surface analysis first.';
    return button.dataset.originalTitle || button.title || 'Finish the current operation before using this action.';
  }
  function sync() {
    const available = options.canOpen();
    for (const trigger of triggers()) {
      trigger.disabled = !available;
      if (!available) {
        trigger.setAttribute('aria-description', 'Finish or cancel the current action first.');
        trigger.title = 'Finish or cancel the current action first.';
      } else {
        trigger.removeAttribute('aria-description');
        trigger.title = trigger.id === 'selection-actions-menu' ? 'Object and selection actions' : '';
      }
    }
    for (const proxy of Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-action-proxy]'))) {
      const target = document.querySelector<HTMLButtonElement>(proxy.dataset.actionProxy!);
      proxy.disabled = !target || target.disabled;
      if (target) {
        const description = proxy.disabled ? reason(target) : target.title;
        proxy.title = description; proxy.setAttribute('aria-description', description);
      }
    }
    for (const sheet of sheets) for (const button of Array.from(sheet.querySelectorAll<HTMLButtonElement>('button'))) {
      // Shared scene actions and proxy buttons already receive live reasons.
      if (button.dataset.sceneCommand || button.dataset.actionProxy) continue;
      if (button.disabled) {
        if (button.dataset.originalTitle === undefined) button.dataset.originalTitle = button.title;
        const description = reason(button);
        button.setAttribute('aria-description', description); button.title = description;
      } else if (button.dataset.originalTitle !== undefined) {
        button.title = button.dataset.originalTitle; delete button.dataset.originalTitle;
        button.removeAttribute('aria-description');
      }
    }
    if (current) position();
  }

  // Close before the existing click handler, keeping native file-picker user
  // activation. View controls remain open so sliders and settings can be edited.
  function action(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null;
    if (!target || target.disabled) return;
    if (target.dataset.sheet) { open(target.dataset.sheet, target); return; }
    if (target.hasAttribute('data-close-sheet')) { close(); return; }
    const sheet = target.closest<HTMLDialogElement>('dialog.workspace-sheet');
    if (sheet) {
      const pin = document.querySelector<HTMLInputElement>('#create-keep-open')?.checked;
      const drawing = target.id === 'add-curve' || target.dataset.addSdf === 'polygon';
      if (sheet.id === 'project-sheet' || sheet.id === 'selection-actions-sheet' ||
        sheet.id === 'create-sheet' && (!pin || drawing) || target.id === 'reset') close();
    }
    if (target.dataset.actionProxy) {
      event.preventDefault();
      document.querySelector<HTMLButtonElement>(target.dataset.actionProxy)?.click();
    }
  }
  /** The View panel kept open (its own tick box): work in the view does not put it away. */
  const kept = () => current?.id === 'view-sheet' && !!keepView?.checked;
  function outside(event: PointerEvent) {
    if (!current || current.contains(event.target as Node)) return;
    if (kept()) return;
    const target = event.target instanceof Element ? event.target : null;
    // (Its trigger, or a pin that opens it, toggles it on its click.)
    if (target?.closest(`[data-sheet], [data-opens-sheet="${current.id}"]`)) return;
    close();
    if (!target?.closest('input, select, textarea, button, a[href], [tabindex], [contenteditable]')) event.preventDefault();
  }
  function keydown(event: KeyboardEvent) {
    // (A box that holds the page, open over a panel kept open, Contour or Emboss from Create: its keys are its own,
    // and its Escape closes it, not the panel. The page is asked for one only by a key that would close the panel:
    // every other key passes without.)
    if (!current || event.isComposing) return;
    const target = event.target instanceof Element ? event.target : null;
    // (Kept open, the View panel takes Escape only from inside it: in the view, Escape is the tool's.)
    if (event.key === 'Escape') { if (kept() && !current.contains(target) || boxHoldsPage()) return; event.preventDefault(); event.stopImmediatePropagation(); close(); }
    // A pinned creation tray must not block Space search from the viewport.
    else if (matches(event, 'command-search') && !event.repeat &&
      !target?.closest('input, select, textarea, dialog, button, [contenteditable]') && !boxHoldsPage()) close(false);
  }
  const blur = () => { if (!kept()) close(false); };
  window.addEventListener('click', action, true);
  window.addEventListener('pointerdown', outside, true);
  window.addEventListener('keydown', keydown, true);
  window.addEventListener('resize', position);
  window.addEventListener('blur', blur);
  sync();
  return { open, close, sync, get isOpen() { return !!current; }, dispose() {
    close(false);
    window.removeEventListener('click', action, true);
    window.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('keydown', keydown, true);
    window.removeEventListener('resize', position);
    window.removeEventListener('blur', blur);
  } };
}
