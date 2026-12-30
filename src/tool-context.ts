import type { Tool } from './tools';
import './tool-context.css';

type Options = {
  getTool: () => Tool;
  getTargetLabel: () => string;
  getPlacement?: () => 'workplane' | 'cut' | 'curve' | 'polygon' | null;
  isWorkplaneCustom?: () => boolean;
  canFinishTarget?: () => boolean;
  onFinishTarget?: () => void;
  onCancelTarget?: () => void;
  isBusy?: () => boolean;
};

// One stable viewport area for the active tool. Existing controls retain their
// handlers; only their location and contextual visibility change here.
export function createToolContext(options: Options) {
  const container = document.querySelector<HTMLElement>('#tool-context')!;
  container.setAttribute('aria-label', 'Current tool and settings');
  const label = document.createElement('span'); label.id = 'tool-target';
  label.className = 'tool-target'; label.setAttribute('aria-live', 'polite');
  const done = document.createElement('button'); done.id = 'tool-done'; done.type = 'button';
  const cancel = document.createElement('button'); cancel.id = 'tool-cancel'; cancel.type = 'button';
  cancel.textContent = 'Cancel';
  const focusCanvas = () => document.querySelector<HTMLCanvasElement>('#viewport > canvas')?.focus({ preventScroll: true });
  done.onclick = () => {
    options.onFinishTarget?.(); sync();
    focusCanvas();
  };
  cancel.onclick = () => { options.onCancelTarget?.(); sync(); focusCanvas(); };
  container.prepend(label, done, cancel);

  const orientation = document.querySelector<HTMLElement>('#transform-orientation');
  const snapping = document.querySelector<HTMLElement>('#snap-controls');
  const selection = document.querySelector<HTMLElement>('#selection-mode-controls');
  const brush = document.querySelector<HTMLElement>('[aria-label="Selection brush"]');
  const reset = document.querySelector<HTMLElement>('#reset-workplane');
  const workplane = document.querySelector<HTMLElement>('#workplane-context') ?? reset;
  for (const element of [orientation, snapping, selection, brush, workplane]) if (element) container.append(element);

  const names: Record<Tool, string> = { select: 'Select', translate: 'Move', scale: 'Scale', rotate: 'Rotate' };
  let previous = '';
  function sync() {
    const tool = options.getTool(), placement = options.getPlacement?.() ?? null;
    const drawing = placement === 'curve' || placement === 'polygon';
    const target = options.getTargetLabel(), customPlane = options.isWorkplaneCustom?.() ?? false;
    const finishing = !!options.canFinishTarget?.(), busy = !!options.isBusy?.();
    const key = JSON.stringify([tool, placement, target, customPlane, finishing, busy]);
    if (key === previous) return;
    previous = key;
    label.textContent = placement === 'workplane' ? 'Set Workplane · Click a surface'
      : placement === 'cut' ? 'Line Cut · Drag across the solid'
      : placement === 'curve' ? 'Draw Bézier · Click points or drag handles'
      : placement === 'polygon' ? 'Draw Polygon · Click points'
      // (With a part of a shape chosen the row has Done as well: without the tool's name, which the toolbar shows, it grows
      // by little, and does not come to stand over the very part that was clicked.)
      : finishing ? target[0].toUpperCase() + target.slice(1) : `${names[tool]} · ${target}`;
    done.hidden = !finishing;
    done.disabled = busy;
    done.textContent = drawing ? 'Finish' : placement ? 'Cancel' : 'Done';
    // Escape ends a Bézier's pen, keeping the curve (an open curve is whole);
    // a polygon's draft has no shape until it closes, so Escape drops it.
    done.title = placement === 'curve' ? 'Finish drawing · Enter or Escape' : drawing ? 'Finish drawing · Enter'
      : placement ? 'Cancel placement · Escape' : 'Return to the object · Escape';
    cancel.title = placement === 'curve' ? 'Cancel drawing · Takes the curve out' : 'Cancel drawing · Escape';
    cancel.hidden = !drawing || !options.onCancelTarget;
    cancel.disabled = busy;
    if (orientation) orientation.hidden = !!placement || tool === 'select';
    if (snapping) snapping.hidden = !!placement || tool !== 'translate';
    if (selection) selection.hidden = !!placement || tool !== 'select' || busy;
    // Paint activation is owned by selection-modes, so other tools only hide
    // it; returning to Select refreshes it through that module's setActive.
    if (brush && (placement || tool !== 'select')) brush.hidden = true;
    if (workplane) workplane.hidden = !(placement === 'workplane' || !placement && customPlane);
    container.dataset.contextTool = placement ?? tool;
  }
  sync();
  return { sync };
}
