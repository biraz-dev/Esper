// Matrix's tools on the view itself: a small bar beside the Select bar with Paint piece, Seam, Merge, Lock, Best pull, the
// brush's size, Shading and Detail, shown whenever Matrix is on. The tools themselves live in the View panel's Matrix section
// (index.html.in, matrix-preview.ts); each button here stands for one of those: a press presses it, and it shows
// that one's state (pressed, and greyed while that one is not offered, as before a piece is out). So there is one
// behaviour, reached from two places.
import { matrixLook } from './sdf-raymarch';
import type { MatrixDetail } from './matrix-job';
import { JOGGLE, type Joggle } from './matrix-seams';
import { buttonSizes, BUTTON_ACROSS_MM, BUTTON_DEEP_MM } from './matrix-backs';

const TOOLS: [id: string, label: string][] = [['matrix-paint', 'Paint piece'], ['matrix-seam', 'Seam'], ['matrix-merge', 'Merge'], ['matrix-lock', 'Lock'], ['matrix-best', 'Best pull']];

/** How fine Matrix's check and the grid of its colours are, as chosen on the bar (Detail): read by the preview
 * each time it asks for a fine check (main.ts hands it over). Normal until the bar says otherwise. It is this
 * browser's setting, as Shading is: not part of the project. */
export const matrixCheck: { detail: MatrixDetail; seams: boolean; joggle: Joggle; explode: number; wall: boolean; buttons: { across: number; deep: number }; mother: boolean } = {
  detail: 'normal', seams: false, joggle: { ...JOGGLE }, explode: 0, wall: false, buttons: { across: BUTTON_ACROSS_MM, deep: BUTTON_DEEP_MM }, mother: false };
const DETAIL_KEY = 'esper-matrix-detail', SEAMS_KEY = 'esper-matrix-seams', JOGGLE_KEY = 'esper-matrix-joggle', BUTTONS_KEY = 'esper-matrix-buttons';
/** The buttons' sizes as set beside the Wall tick (docs/matrix-blocks.md, step 4, pick 12), in millimetres: what
 * each is called, the least and most it may be, its step, and what it is for. */
const BUTTON_SIZES: [key: 'across' | 'deep', label: string, least: number, most: number, step: number, title: string][] = [
  ['across', 'Buttons', 10, 40, 1, 'The locating buttons on the backs of three pieces or more: two a piece, shallow round hollows in the plaster that the mother mould is raised to fit, so nothing stands proud of the plaster to break off. How wide each is across, in millimetres (20 to begin with). They go only where the back faces the mother mould\'s lift within 30 degrees, with room all round on the piece\'s own back.'],
  ['deep', 'deep', 1, 10, .5, 'How deep each button\'s hollow is at its middle, in millimetres (5 to begin with). Never more than a quarter of its width: deeper, its sides would stand too steep for the mother mould to lift out.']];
/** The joggle's sizes as set beside the Seams tick, in millimetres: what each is called, the least and most it
 * may be, its step, and what it is for. */
const SIZES: [key: keyof Joggle, label: string, least: number, most: number, step: number, title: string][] = [
  ['land', 'Land', 0, 20, .5, 'The bearing land: the flat band of each seam face at the cavity edge, where the two pieces bear on each other with no gap. Its width in millimetres (4 until the seam test kit says otherwise; 0 for none).'],
  ['pitch', 'Waves every', 10, 100, 1, 'The joggle: broad, low, rounded waves beyond the land that stop the pieces sliding on each other. From one ridge to the next along the seam, in millimetres (30 until the test kit says otherwise). Waves are laid only where the seam has draft to spare for them; elsewhere it stays plain. The land and a quarter of this must together be less than the 25 mm wall, or no seam has room for waves (the line says so).'],
  ['height', 'high', 0, 10, .5, 'How high the joggle\'s waves stand, from hollow to ridge, in millimetres (3 until the test kit says otherwise; 0 for plain seams). Higher or closer waves have steeper sides and need more draft, so fewer seams can carry them.'],
  ['relief', 'Relief', 0, 2, .05, 'How far the seam faces stand apart beyond the land, in millimetres, so that the pieces bear on the land alone (0.2 until the test kit says otherwise). Kept for the blocks: it is too small to see on the ribbons.']];

/** `recheck`: called after Detail is changed, for the check to be done again (matrix-preview.ts `detailChanged`).
 * `seams`: called after the Seams tick is changed (matrix-preview.ts `seamsChanged`). `joggle`: called after one
 * of the joggle's sizes is changed (`joggleChanged`). `explode`: called after the Explode slider is moved
 * (`explodeChanged`). `wall`: called after the Wall tick is changed (`wallChanged`). `buttons`: called after one of the
 * buttons' sizes is changed (`buttonsChanged`). `make`: called when Make blocks is pressed (main.ts makes the blocks;
 * matrix-preview.ts keeps the button offered only while they can be made, and names it Cancel while they are made). */
export function installMatrixBar(context: Element | null, focus: () => void, redraw: () => void, recheck: () => void = () => {}, seams: () => void = () => {}, joggle: () => void = () => {},
  explode: () => void = () => {}, wall: () => void = () => {}, buttons: () => void = () => {}, make: () => void = () => {}): void {
  const toggle = document.querySelector<HTMLButtonElement>('#matrix-toggle');
  if (!context || !toggle) return;
  const bar = document.createElement('div');
  bar.id = 'matrix-bar';
  bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'Matrix tools');
  bar.hidden = true;
  const pairs: [HTMLButtonElement, HTMLButtonElement][] = [];
  for (const [id, label] of TOOLS) {
    const real = document.querySelector<HTMLButtonElement>(`#${id}`);
    if (!real) continue;
    const button = document.createElement('button'); button.type = 'button';
    button.dataset.matrixTool = id; button.textContent = label;
    button.onclick = () => { if (!real.hidden && !real.disabled) real.click(); focus(); };
    pairs.push([button, real]); bar.append(button);
  }
  // The brush's size, while the brush is out.
  const row = document.querySelector<HTMLElement>('#matrix-brush-row'), size = document.querySelector<HTMLInputElement>('#matrix-brush');
  const brush = document.createElement('label');
  brush.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px';
  brush.hidden = true;
  const field = document.createElement('input');
  if (size) {
    field.type = 'range'; field.min = size.min; field.max = size.max; field.step = size.step; field.value = size.value;
    field.setAttribute('aria-label', 'Matrix brush size'); field.style.width = '70px';
    field.oninput = () => { size.value = field.value; size.dispatchEvent(new Event('input', { bubbles: true })); };
    size.addEventListener('input', () => { field.value = size.value; });
    brush.append('Brush ', field); bar.append(brush);
  }
  // How much of the form's shading shows under the colours: from flat colours to the most. Remembered here.
  const shade = document.createElement('label');
  shade.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px';
  const amount = document.createElement('input');
  amount.type = 'range'; amount.min = '0'; amount.max = '100'; amount.step = '5'; amount.id = 'matrix-shade';
  amount.setAttribute('aria-label', 'Matrix shading'); amount.style.width = '70px';
  amount.title = 'How much of the form\'s shading shows under the piece colours: left, flat colours; right, the most';
  let stored: string | null = null;
  try { stored = localStorage.getItem('esper-matrix-shade'); } catch { /* (No storage: the default.) */ }
  const kept = stored === null ? NaN : Number(stored);
  if (kept >= 0 && kept <= 100) matrixLook.shade = kept / 100;
  amount.value = String(Math.round(matrixLook.shade * 100));
  amount.oninput = () => {
    matrixLook.shade = amount.valueAsNumber / 100;
    try { localStorage.setItem('esper-matrix-shade', amount.value); } catch { /* (Not kept, then.) */ }
    redraw();
  };
  shade.append('Shading ', amount); bar.append(shade);
  // Detail: Normal, or Fine, where the check looks at four times as many points of the surface and the colours
  // lie on a grid twice as fine, so paint, borders and marks come in smaller steps. The check takes longer; the
  // picture is drawn no slower. Changing it checks the form again. Remembered here.
  const detail = document.createElement('label');
  detail.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px';
  const fineness = document.createElement('select');
  fineness.id = 'matrix-detail'; fineness.setAttribute('aria-label', 'Matrix detail');
  fineness.title = 'How fine Matrix\'s colours and marks are. Fine: four times the points and a grid twice as fine; the check takes longer, the view turns as smoothly';
  for (const [value, text] of [['normal', 'Normal'], ['fine', 'Fine']]) {
    const option = document.createElement('option'); option.value = value; option.textContent = text;
    fineness.append(option);
  }
  let chosen: string | null = null;
  try { chosen = localStorage.getItem(DETAIL_KEY); } catch { /* (No storage: Normal.) */ }
  matrixCheck.detail = chosen === 'fine' ? 'fine' : 'normal';
  fineness.value = matrixCheck.detail;
  fineness.onchange = () => {
    matrixCheck.detail = fineness.value === 'fine' ? 'fine' : 'normal';
    try { localStorage.setItem(DETAIL_KEY, matrixCheck.detail); } catch { /* (Not kept, then.) */ }
    recheck(); redraw(); focus();
  };
  detail.append('Detail ', fineness); bar.append(detail);
  // Heat: how the piece that is out shows its draft. Bands: its own colour, warming to amber and red, with the
  // check's stripes and dots (as it was). Thermal: one unbroken run of colour, cool blue where the surface faces the
  // pull to white-hot where it is held, the marks faint over it. Only the look changes: nothing is checked again. Remembered here.
  const heat = document.createElement('label');
  heat.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px';
  const look = document.createElement('select');
  look.id = 'matrix-heat'; look.setAttribute('aria-label', 'Matrix heat map look');
  look.title = 'How the piece that is out shows its draft. Bands: its own colour, amber where the draft is low, red where it does not release. Thermal: a smooth run from cool blue (lifts straight off) through green and yellow to red and white-hot (held)';
  for (const [value, text] of [['bands', 'Bands'], ['thermal', 'Thermal']]) {
    const option = document.createElement('option'); option.value = value; option.textContent = text;
    look.append(option);
  }
  let kind: string | null = null;
  try { kind = localStorage.getItem('esper-matrix-heat'); } catch { /* (No storage: Bands.) */ }
  matrixLook.thermal = kind === 'thermal';
  look.value = matrixLook.thermal ? 'thermal' : 'bands';
  look.onchange = () => {
    matrixLook.thermal = look.value === 'thermal';
    try { localStorage.setItem('esper-matrix-heat', matrixLook.thermal ? 'thermal' : 'bands'); } catch { /* (Not kept, then.) */ }
    redraw(); focus();
  };
  heat.append('Heat ', look); bar.append(heat);
  // Explode: the exploded view (docs/matrix-blocks.md, step 1). At rest, on the left, nothing of it is drawn or
  // worked out and the picture is as it always was. Moved, each piece's patch of the surface slides off along its
  // pull, one piece at a time in the order the check of the solid pieces found; what the check calls stuck stays
  // on the form, striped red, and what it could not be certain of is striped pale. Not remembered: it rests at
  // nothing each time the page is opened, and `matrixCheck.explode` runs from 0 to 1.
  const apart = document.createElement('label');
  apart.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px';
  const slide = document.createElement('input');
  slide.type = 'range'; slide.min = '0'; slide.max = '100'; slide.step = '1'; slide.id = 'matrix-explode'; slide.value = '0';
  slide.setAttribute('aria-label', 'Matrix exploded view'); slide.style.width = '90px';
  apart.title = 'The exploded view. Left: at rest, the form as it is. To the right, each piece slides off the form along its pull, one piece at a time in the order Matrix found for the solid pieces (all together where any order will do). A piece that is stuck stays on the form, striped red; a piece Matrix could not be certain of is striped pale, and the line says so. The pieces are shown as their patches of the surface, with their seams if Seams is ticked; tick Wall to see them as plaster';
  matrixCheck.explode = 0;
  slide.oninput = () => {
    const value = slide.valueAsNumber ?? Number(slide.value);
    matrixCheck.explode = value >= 0 && value <= 100 ? value / 100 : 0;
    explode(); redraw();
  };
  apart.append('Explode ', slide); bar.append(apart);
  // Wall: with this ticked, the pieces of the exploded view are drawn as shells of plaster, not skins: each gains
  // its back a wall's thickness off the form and its seam faces for sides (docs/matrix-blocks.md, step 2); two
  // pieces are chamfered blocks (step 3), three or more have backs with buttons for a mother mould (step 4). Only
  // while Explode is off its rest; at rest nothing of it is drawn or worked out. Off to begin with and not
  // remembered, like the slider: each time the page is opened it starts off.
  const shellLabel = document.createElement('label');
  shellLabel.style.cssText = 'display:flex;align-items:center;gap:4px;font-size:12px';
  const shellTick = document.createElement('input');
  shellTick.type = 'checkbox'; shellTick.id = 'matrix-wall'; shellTick.style.cssText = 'margin:0;width:auto';
  shellTick.setAttribute('aria-label', 'Matrix wall');
  shellLabel.title = 'With Explode moved to the right: each piece that slides off is drawn as a shell of plaster, its back 25 mm off the form and its seam faces for sides. Where two pieces meet in a narrow place their plaster is shared, and where a piece has less than 15 mm there it is marked red and the line names the pieces. Where a piece fills a narrow hole on both sides it is solid plaster right across. A piece Matrix is not sure of (not certain, a seam not sound, a thin wall) is striped pale; a piece that is stuck has no wall and stays on the form. With two pieces they are chamfered blocks instead: a box round the form and its wall, square to the pulls, its sides tapered 5 degrees and its edges chamfered 10 mm, each block on its own side of the seam; and the solid pieces are checked again as those blocks, so that a block passing over the other as it comes off is seen. With three pieces or more each has a back that follows the form a wall away, smoothed so that a mother mould in two parts can lift off all the backs together (5 degrees of draft, filling in where the form hollows inwards), with two buttons on each back where there is room (sizes beside the tick); and the solid pieces are checked again with their backs. Worked out when you let go, not while a pull is being turned';
  matrixCheck.wall = false;
  shellTick.checked = false;
  shellTick.onchange = () => { matrixCheck.wall = !!shellTick.checked; buttonBoxes.hidden = !matrixCheck.wall; motherLabel.hidden = !matrixCheck.wall; if (!matrixCheck.wall) { motherTick.checked = false; matrixCheck.mother = false; } wall(); redraw(); focus(); };
  shellLabel.append(shellTick, 'Wall'); bar.append(shellLabel);
  // The buttons' sizes, beside the Wall tick while it is on (docs/matrix-blocks.md, step 4, pick 12): across and
  // deep. Remembered here, together, as the joggle's are; a change asks for the backs again.
  const buttonBoxes = document.createElement('span');
  buttonBoxes.id = 'matrix-buttons'; buttonBoxes.setAttribute('role', 'group'); buttonBoxes.setAttribute('aria-label', 'Button sizes on the backs, in millimetres');
  buttonBoxes.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px';
  let keptButtons: Partial<Record<'across' | 'deep', unknown>> = {};
  try { keptButtons = JSON.parse(localStorage.getItem(BUTTONS_KEY) ?? '{}') ?? {}; } catch { /* (No storage, or not as it was written: the sizes to begin with.) */ }
  // (Always the sizes as they are made: a depth over a quarter of the width is shown as the quarter it is made.)
  const buttonInputs: HTMLInputElement[] = [];
  const madeSizes = () => {
    Object.assign(matrixCheck.buttons, buttonSizes(matrixCheck.buttons));
    BUTTON_SIZES.forEach(([key], n) => { if (buttonInputs[n]) buttonInputs[n].value = String(matrixCheck.buttons[key]); });
  };
  for (const [key, , least, most] of BUTTON_SIZES) {
    const was = keptButtons?.[key];
    if (typeof was === 'number' && was >= least && was <= most) matrixCheck.buttons[key] = was;
  }
  Object.assign(matrixCheck.buttons, buttonSizes(matrixCheck.buttons));
  for (const [key, label, least, most, step, title] of BUTTON_SIZES) {
    const holder = document.createElement('label'), input = document.createElement('input');
    holder.style.cssText = 'display:flex;align-items:center;gap:3px'; holder.title = title;
    input.type = 'number'; input.id = `matrix-button-${key}`; input.min = String(least); input.max = String(most); input.step = String(step); input.dataset.quantity = 'length'; input.dataset.step = String(step);
    input.value = String(matrixCheck.buttons[key]); input.style.cssText = 'width:52px;margin:0';
    input.setAttribute('aria-label', `Button ${key === 'across' ? 'width' : 'depth'} in millimetres`);
    input.onchange = () => {
      // (Out of range, or no number: back to what it was.)
      const value = Number(input.value);
      if (input.value.trim() === '' || !(value >= least && value <= most)) { input.value = String(matrixCheck.buttons[key]); return; }
      matrixCheck.buttons[key] = value;
      madeSizes();
      try { localStorage.setItem(BUTTONS_KEY, JSON.stringify(matrixCheck.buttons)); } catch { /* (Not kept, then.) */ }
      buttons(); redraw();
    };
    buttonInputs.push(input);
    holder.append(label, input); buttonBoxes.append(holder);
  }
  buttonBoxes.append('mm');
  buttonBoxes.hidden = !matrixCheck.wall;
  bar.append(buttonBoxes);
  // Mother: with this ticked as well as Wall, the mother mould's two printed halves over the backs of three pieces or
  // more, coming off first in the exploded view, with the line saying their size and whether each fits the printer
  // (docs/matrix-mother.md, step 1). Beside the Wall tick and shown only while it is ticked; off to begin with and not
  // remembered, like Wall. A change tells the preview as Wall's does.
  const motherLabel = document.createElement('label');
  motherLabel.style.cssText = 'display:flex;align-items:center;gap:4px;font-size:12px';
  const motherTick = document.createElement('input');
  motherTick.type = 'checkbox'; motherTick.id = 'matrix-mother'; motherTick.style.cssText = 'margin:0;width:auto';
  motherTick.setAttribute('aria-label', 'Matrix mother mould');
  motherLabel.title = 'With Wall ticked and Explode moved to the right, for three pieces or more: the mother mould that holds the pieces, in two printed halves lifting off along the backs\' lift, with a flange where they part and raised buttons that sit in the pieces\' hollows; three drafted keys on the lower flange that fit sockets in the upper, set unevenly so the halves close only one way; and clamp lugs standing 25 mm out from the flange in pairs across the mould, one at least every 120 mm of rim, where the flange leans under 15 degrees, each with a dimple for the clamp\'s pad. In the exploded view it comes off first, then the pieces in their order. The line says each half\'s size at the mould\'s size, lugs and all (allowing for the clay\'s shrinkage, as Stats says the model is sized), and whether it fits the printer\'s 300 × 300 × 350 mm. Each half is shown as it will print: an open grid of ribs (solid round the flange, the buttons and the pour hole), the flange chamfered underneath, standing cavity up on a flat foot, the ribs carried down to it where they would overhang; one too large for the printer is cut along the lift into sections that each fit, with a ridge along each cut for clamps; and the line says what, if anything, would want support. Two pieces need none: their blocks clamp on their own, and with this ticked they show their clamp lugs on the parting faces, which Make blocks then casts with them. With this ticked, the pour opening shows too: 25 mm across at the form\'s top, with a funnel-shaped spare 30 mm tall widening to 45 mm carved into the pieces it crosses (Make blocks carves it too), a hole over it through the mother mould, and a check that the mould fills and drains through it, naming any high point that would catch air or hold slip';
  matrixCheck.mother = false;
  motherTick.checked = false;
  motherTick.onchange = () => { matrixCheck.mother = !!motherTick.checked; wall(); redraw(); focus(); };
  motherLabel.append(motherTick, 'Mother');
  motherLabel.hidden = !matrixCheck.wall;
  bar.append(motherLabel);
  // Make blocks (docs/matrix-blocks.md, step 5): after the Mother tick, shown while Wall is ticked, offered once the blocks or
  // backs it shows are made and nothing stays on the form. A press makes each a solid in the Scene list, at the
  // mould's size; the form stays as it is.
  const makeButton = document.createElement('button');
  makeButton.type = 'button'; makeButton.id = 'matrix-make'; makeButton.textContent = 'Make blocks';
  makeButton.hidden = true; makeButton.disabled = true;
  makeButton.onclick = () => { make(); focus(); };
  bar.append(makeButton);
  // Seams: with this ticked, each border between two pieces grows a thin see-through ribbon where its seam face
  // would stand, out to the plaster wall: slate where the seam has its draft for both pieces, red where no lean
  // gives it (docs/matrix-seams.md, step 1). Off to begin with: the ribbons stand off the form and would clutter
  // painting. They are worked out by the fine check, and only while this is ticked. Remembered here.
  const ribbons = document.createElement('label');
  ribbons.style.cssText = 'display:flex;align-items:center;gap:4px;font-size:12px';
  const tick = document.createElement('input');
  tick.type = 'checkbox'; tick.id = 'matrix-seams'; tick.style.cssText = 'margin:0;width:auto';
  tick.setAttribute('aria-label', 'Matrix seams');
  ribbons.title = 'Shows where the seam between each two pieces would stand: a thin ribbon from the border out to the plaster wall (25 mm), leaning so both pieces lift off it. The seam is judged all the way out to the wall. Slate: it has its 5 degrees of draft. Red: no lean gives both pieces their draft there; or the seam loses its draft further out; or its ribbon runs back into the form; or the border is too ragged, or the seam too short, to be judged (the line says "not judged"). With a piece out, only its own seams. Worked out when you let go, not while a pull is being turned';
  let ticked: string | null = null;
  try { ticked = localStorage.getItem(SEAMS_KEY); } catch { /* (No storage: off.) */ }
  matrixCheck.seams = ticked === '1';
  tick.checked = matrixCheck.seams;
  tick.onchange = () => {
    matrixCheck.seams = !!tick.checked;
    try { localStorage.setItem(SEAMS_KEY, matrixCheck.seams ? '1' : '0'); } catch { /* (Not kept, then.) */ }
    sizes.hidden = !matrixCheck.seams;
    seams(); redraw(); focus();
  };
  ribbons.append(tick, 'Seams'); bar.append(ribbons);
  // The joggle's sizes, beside the tick while it is on: the land's width, the waves' pitch and height, and the
  // relief beyond the land (docs/matrix-seams.md, step 3). Guessed sizes until the seam test kit is cast.
  // Remembered here, together.
  const sizes = document.createElement('span');
  sizes.id = 'matrix-joggle'; sizes.setAttribute('role', 'group'); sizes.setAttribute('aria-label', 'Seam joggle sizes, in millimetres');
  sizes.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:12px';
  let keptSizes: Partial<Record<keyof Joggle, unknown>> = {};
  try { keptSizes = JSON.parse(localStorage.getItem(JOGGLE_KEY) ?? '{}') ?? {}; } catch { /* (No storage, or not as it was written: the guesses.) */ }
  for (const [key, label, least, most, step, title] of SIZES) {
    const was = keptSizes?.[key];
    if (typeof was === 'number' && was >= least && was <= most) matrixCheck.joggle[key] = was;
    const holder = document.createElement('label'), input = document.createElement('input');
    holder.style.cssText = 'display:flex;align-items:center;gap:3px'; holder.title = title;
    input.type = 'number'; input.id = `matrix-joggle-${key}`; input.min = String(least); input.max = String(most); input.step = String(step); input.dataset.quantity = 'length'; input.dataset.step = String(step);
    input.value = String(matrixCheck.joggle[key]); input.style.cssText = 'width:52px;margin:0';
    input.setAttribute('aria-label', `Seam ${key === 'land' ? 'land width' : key === 'pitch' ? 'wave pitch' : key === 'height' ? 'wave height' : 'relief'} in millimetres`);
    input.onchange = () => {
      // (Out of range, or no number: back to what it was.)
      const value = Number(input.value);
      if (input.value.trim() === '' || !(value >= least && value <= most)) { input.value = String(matrixCheck.joggle[key]); return; }
      matrixCheck.joggle[key] = value;
      try { localStorage.setItem(JOGGLE_KEY, JSON.stringify(matrixCheck.joggle)); } catch { /* (Not kept, then.) */ }
      joggle(); redraw();
    };
    holder.append(label, input); sizes.append(holder);
  }
  sizes.append('mm');
  sizes.hidden = !matrixCheck.seams;
  bar.append(sizes);
  // Whether the piece that is out has its blocked surface told at every pixel (the View panel's tick box). Remembered here.
  // Ticked unless unticked: the owner's Stats of 22 November 2026 (Adreno X1-85, Suzanne at Fine, a block out and
  // its pull being turned) held 60 fps with 11.5 ms of graphics work a frame.
  const blocked = document.querySelector<HTMLInputElement>('#matrix-blocked');
  if (blocked) {
    let chosen: string | null = null;
    try { chosen = localStorage.getItem('esper-matrix-blocked'); } catch { /* (No storage: the default.) */ }
    matrixLook.blocked = chosen !== '0';
    blocked.checked = matrixLook.blocked;
    blocked.onchange = () => {
      matrixLook.blocked = blocked.checked;
      try { localStorage.setItem('esper-matrix-blocked', blocked.checked ? '1' : '0'); } catch { /* (Not kept, then.) */ }
      redraw();
    };
  }
  // Why a tool is greyed, in words. Seam waits only for the pieces to be shown. With a piece out (Lock is offered for
  // any piece out), Merge wants more pieces than the two blocks, and Best pull a piece that is neither one of the two
  // blocks nor locked. Otherwise no piece is out.
  const realOf = (id: string) => pairs.find(([button]) => button.dataset.matrixTool === id)?.[1];
  const greyed = (id: string | undefined, label: string | null) => {
    const lock = realOf('matrix-lock'), out = !!lock && !lock.hidden && !lock.disabled;
    if (id === 'matrix-seam') return `${label}: once the pieces are shown`;
    if (out && id === 'matrix-merge') return `${label}: there are only the two blocks, which cannot be merged`;
    if (out && id === 'matrix-best') return `${label}: ${lock.getAttribute('aria-pressed') === 'true' ? 'not for a locked piece, which keeps its pull' : 'not for one of the two blocks'}`;
    return `${label}: single out a piece first (click its arrow)`;
  };
  const sync = () => {
    bar.hidden = toggle.getAttribute('aria-pressed') !== 'true';
    for (const [button, real] of pairs) {
      button.disabled = real.hidden || real.disabled;
      button.setAttribute('aria-pressed', real.getAttribute('aria-pressed') ?? 'false');
      button.title = button.disabled ? greyed(button.dataset.matrixTool, button.textContent) : real.title;
    }
    if (row && size) { brush.hidden = row.hidden; field.value = size.value; }
  };
  const observer = new MutationObserver(sync);
  for (const node of [toggle, ...pairs.map(pair => pair[1]), ...(row ? [row] : [])]) observer.observe(node, { attributes: true, attributeFilter: ['hidden', 'disabled', 'aria-pressed', 'title'] });
  context.append(bar);
  sync();
}
