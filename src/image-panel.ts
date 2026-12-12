import * as THREE from 'three';
import { keysFor } from './hotkeys';
import { readImage, REFERENCE_VIEWS, VIEW_LABELS, viewOfDirection, type createImageBoards, type ReferenceView } from './image-boards';

// The Images panel (image-boards.ts holds the pictures): the mood board's
// buttons, each orthographic view's reference image and its opacity, size and
// place, pictures chosen from files or dropped into the view, and what the
// viewport says of them (for tests). main.ts makes the boards and tells this
// when to sync.
export function createImagePanel(options: {
  boards: ReturnType<typeof createImageBoards>;
  viewport: HTMLElement;
  camera: () => THREE.Camera;
  /** Where the view looks (its orbit target). */
  target: () => THREE.Vector3;
  /** The orthographic direction the view is snapped to, if any. */
  snapped: () => THREE.Vector3 | null;
  report: (message: string) => void;
}) {
  const { boards, viewport, camera, target, snapped, report } = options;
  const imageFile = document.querySelector<HTMLInputElement>('#image-file')!, referenceView = document.querySelector<HTMLSelectElement>('#reference-view')!;
  const referenceOpacity = document.querySelector<HTMLInputElement>('#reference-opacity')!, referenceSize = document.querySelector<HTMLInputElement>('#reference-size')!;
  const referenceX = document.querySelector<HTMLInputElement>('#reference-x')!, referenceY = document.querySelector<HTMLInputElement>('#reference-y')!;
  const boardToggle = document.querySelector<HTMLButtonElement>('#board-toggle')!, boardRemove = document.querySelector<HTMLButtonElement>('#board-remove')!;
  // The height the view shows (a reference image's first size: most of it): an orthographic view's, or a free view's
  // where it turns about, which a snap to a view keeps (view.ts).
  const viewHeight = () => {
    const now = camera();
    if (now instanceof THREE.OrthographicCamera) return (now.top - now.bottom) / now.zoom;
    const height = now instanceof THREE.PerspectiveCamera ? 2 * now.position.distanceTo(target()) * Math.tan(THREE.MathUtils.degToRad(now.fov / 2)) / now.zoom : 0;
    return height > 0 && Number.isFinite(height) ? height : 4;
  };
  function syncImagePanel() {
    const count = boards.board?.images.length ?? 0, onBoard = boards.present;
    boardToggle.textContent = `Board: ${boards.shown ? 'shown' : 'hidden'}`; boardToggle.setAttribute('aria-pressed', String(boards.shown));
    boardToggle.disabled = !onBoard; boardRemove.disabled = !onBoard || !count;
    const reference = boards.references[referenceView.value as ReferenceView];
    for (const field of [referenceOpacity, referenceSize, referenceX, referenceY]) field.disabled = !reference;
    document.querySelector<HTMLButtonElement>('#reference-clear')!.disabled = !reference;
    if (reference) {
      referenceOpacity.value = String(Math.round(reference.opacity * 100));
      document.querySelector('#reference-opacity-value')!.textContent = `${referenceOpacity.value}%`;
      if (document.activeElement !== referenceSize) referenceSize.value = String(+reference.size.toFixed(3));
      if (document.activeElement !== referenceX) referenceX.value = String(+reference.offset[0].toFixed(3));
      if (document.activeElement !== referenceY) referenceY.value = String(+reference.offset[1].toFixed(3));
    }
    const shownView = viewOfDirection(snapped()) ?? '';
    viewport.dataset.boardImages = String(onBoard ? count : 0); viewport.dataset.boardShown = String(boards.shown);
    viewport.dataset.references = REFERENCE_VIEWS.filter(name => boards.references[name]).join(' ');
    viewport.dataset.referenceShown = shownView && boards.references[shownView] ? shownView : '';
  }
  // Pictures in: onto the board, or as the view's reference image.
  async function takeImages(files: readonly File[], where: 'board' | 'reference') {
    const pictures = files.filter(file => file.type.startsWith('image/'));
    if (!pictures.length) return;
    try {
      if (where === 'reference') {
        const name = (viewOfDirection(snapped()) ?? referenceView.value) as ReferenceView;
        boards.setReference(name, await readImage(pictures[0]), boards.references[name]?.size ?? viewHeight() * 0.8);
        referenceView.value = name; syncImagePanel();
        report(`${VIEW_LABELS[name]} reference image · shown while the view is snapped to ${VIEW_LABELS[name]}${pictures.length > 1 ? ' (the first picture of those dropped)' : ''}`);
      } else {
        const count = await boards.addImages(pictures);
        report(`Mood board · ${count} picture${count === 1 ? '' : 's'} added · ${keysFor('toggle-board')[0] ?? 'B'} shows or hides it`);
      }
    } catch (error) { report(`Images: ${error instanceof Error ? error.message : String(error)}`); }
  }
  let imageTarget: 'board' | 'reference' = 'board';
  function pickImages(where: 'board' | 'reference') { imageTarget = where; imageFile.multiple = where === 'board'; imageFile.value = ''; imageFile.click(); }
  imageFile.onchange = () => { void takeImages(Array.from(imageFile.files ?? []), imageTarget); };
  document.querySelector<HTMLButtonElement>('#board-add')!.onclick = () => pickImages('board');
  boardToggle.onclick = () => boards.toggle();
  boardRemove.onclick = () => boards.removeLast();
  document.querySelector<HTMLButtonElement>('#reference-load')!.onclick = () => pickImages('reference');
  document.querySelector<HTMLButtonElement>('#reference-clear')!.onclick = () => boards.setReference(referenceView.value as ReferenceView, null);
  referenceView.onchange = syncImagePanel;
  referenceOpacity.oninput = () => boards.updateReference(referenceView.value as ReferenceView, { opacity: Number(referenceOpacity.value) / 100 });
  referenceSize.onchange = () => { const size = Number(referenceSize.value); if (size > 0) boards.updateReference(referenceView.value as ReferenceView, { size }); };
  const setOffset = () => boards.updateReference(referenceView.value as ReferenceView, { offset: [Number(referenceX.value) || 0, Number(referenceY.value) || 0] });
  referenceX.onchange = setOffset; referenceY.onchange = setOffset;
  // Dropped into the view: as its reference image while snapped to one, else onto the board.
  viewport.addEventListener('dragover', event => {
    if (Array.from(event.dataTransfer?.items ?? []).some(item => item.kind === 'file' && item.type.startsWith('image/'))) { event.preventDefault(); event.dataTransfer!.dropEffect = 'copy'; }
  });
  viewport.addEventListener('drop', event => {
    const files = Array.from(event.dataTransfer?.files ?? []).filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    void takeImages(files, viewOfDirection(snapped()) ? 'reference' : 'board');
  });
  syncImagePanel();
  return {
    /** The panel's controls and the viewport's notes, from the boards as they are. */
    sync: syncImagePanel,
    /** Opens the file chooser for the board's pictures or the view's reference image. */
    pick: pickImages,
  };
}
