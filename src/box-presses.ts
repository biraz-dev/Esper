// A key held down is one press: its first keydown, then the repeats the browser sends while it stays down (ChromeOS
// after about half a second). A press belongs to the box that held the page as it began (a dialog opened with
// showModal: the rename box, Hotkeys and the Marking menu editor, the cheatsheet, Contour, Emboss), or to the page when
// none was open. Once the box that holds the page is no longer that one, the rest of the press is spent: its repeats
// reach no other listener and do nothing, until the key is let go.
//
// That happens both ways. A press begun in a box often closes it (Escape; Enter on one of its buttons or in its Name
// field), and its repeats landed beneath as a fresh press there: the Hollower closed, a tool put away, a singled-out
// piece let go, or a click on the button the focus went back to. A press begun with no box open often opens one, and
// its repeats landed in it: Enter on floating Settings' Hotkeys… clicked the box's first button, Close, then Hotkeys…
// again, so that the box opened and shut at the repeat rate; Enter in the view, or on Rename Selection in Search,
// opened the rename box, and its first repeat renamed at once in the Name field.
//
// Nothing else changes. While the box a press began in stays open, the repeats are the box's, as before (arrows held in
// Hotkeys, a Backspace held in the Name field, Escape held while Hotkeys records a key). A press begun with no box open
// is the page's while none opens, its repeats stepping through Escape's order as they always have. Keyups pass
// untouched, for the listeners that follow held keys. A modifier held across a box opening or closing is spent like any
// other key: the cut tool's Shift snap, which also follows Shift's repeats, then comes with the next pointer move.

type Target = {
  addEventListener(type: string, listener: (event: Event) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: Event) => void, capture?: boolean): void;
};

/** Listens on `target` (the page's window) at capture, where its listeners must be the first added so that every key
 * meets them first. `openBoxes`: the boxes that hold the page open now, in the page's order (none when it is free).
 * Which are open tells which holds the page: one opened over another, one closed, or another in its place changes
 * them. Returns what takes the listeners off again. */
export function spendBoxPresses(target: Target, openBoxes: () => ArrayLike<unknown>): () => void {
  // Each key held down, by where it sits on the keyboard (its name where the browser does not say): the boxes open as
  // its press began, and whether the rest of it is spent.
  const presses = new Map<string, { boxes: unknown[]; spent: boolean }>();
  const which = (event: KeyboardEvent) => event.code || event.key;
  const same = (boxes: unknown[], now: ArrayLike<unknown>) => boxes.length === now.length && boxes.every((box, at) => box === now[at]);
  const keydown = (event: Event) => {
    const key = event as KeyboardEvent;
    // (A press's first keydown is its own, and starts afresh, whatever was left of the key's last press.)
    if (!key.repeat) { presses.set(which(key), { boxes: Array.from(openBoxes()), spent: false }); return; }
    const press = presses.get(which(key));
    // (A repeat of a press never heard, as of a key held down as the window came back: left alone, as before.)
    if (!press || !press.spent && same(press.boxes, openBoxes())) return;
    press.spent = true;
    // (Its default too: a repeated Enter must not click the button that has the focus now.)
    key.preventDefault(); key.stopImmediatePropagation();
  };
  const keyup = (event: Event) => { presses.delete(which(event as KeyboardEvent)); };
  // (Keys let go in another window are never heard to come up.)
  const blur = () => presses.clear();
  target.addEventListener('keydown', keydown, true);
  target.addEventListener('keyup', keyup, true);
  target.addEventListener('blur', blur);
  return () => {
    target.removeEventListener('keydown', keydown, true);
    target.removeEventListener('keyup', keyup, true);
    target.removeEventListener('blur', blur);
  };
}

// The page's boxes. Whether one holds the page is asked by every key listener, a held key's repeats included, so the
// answer must cost nothing: the boxes themselves are asked, not the page searched for one (a search for `dialog:modal`
// walks every element when none is open, the Scene list's every row among them). A box is opened only through
// `showBox`, which is how the page comes to know it: the rename box, Hotkeys and the Marking menu editor (one box),
// the cheatsheet, Contour and Emboss. Before the first is opened there is nothing to ask.
type Box = HTMLDialogElement;
const shown = new Set<Box>();
// (The page's own answer at this very moment, as its `dialog:modal` gave it: a box closed by an earlier listener of
// the same key is closed to the later ones.)
const holds = (box: Box) => box.isConnected && box.matches('dialog:modal');

/** Opens `dialog` as a box that holds the page (its `showModal`). Every such box is opened here and nowhere else. */
export function showBox(dialog: Box): void { shown.add(dialog); dialog.showModal(); }

/** Whether a box holds the page now: what `document.querySelector('dialog:modal')` answers, without the search. */
export function boxHoldsPage(): boolean {
  for (const box of shown) if (holds(box)) return true;
  return false;
}

/** The boxes that hold the page now, in the page's order: `document.querySelectorAll('dialog:modal')`, without the search. */
export function boxesHoldingPage(): Box[] {
  const open: Box[] = [];
  for (const box of shown) if (holds(box)) open.push(box);
  // (Two at once is the cheatsheet over Hotkeys. 4: the other follows this one in the page.)
  return open.length > 1 ? open.sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1) : open;
}

// On the page itself (not a test's stand-in window), as soon as this module runs: main.ts imports it before anything
// else, so that these listeners are the first of the page's.
if (typeof window !== 'undefined' && window === (globalThis as unknown)) spendBoxPresses(window, boxesHoldingPage);
