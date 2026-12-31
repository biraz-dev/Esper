/** Tells whether a hand is on the page: a button held down, or a finger or pen on the glass. Held still in the middle of a
 * drag it moves nothing, and yet a wait then is felt: what can wait for a quiet moment (program-queue.ts) waits for it to
 * be let go. A press whose end the page is never told of (let go outside the window, a window put behind another) is
 * over by the pointer's next move with nothing held. */
export function createPointerHeld(target: Pick<Window, 'addEventListener'>): () => boolean {
  const down = new Set<number>();
  const listen = (type: string, heard: (event: PointerEvent) => void) => target.addEventListener(type, heard as EventListener, { capture: true, passive: true });
  listen('pointerdown', event => { down.add(event.pointerId); });
  for (const type of ['pointerup', 'pointercancel']) listen(type, event => { down.delete(event.pointerId); });
  listen('pointermove', event => { if (!event.buttons) down.delete(event.pointerId); });
  // (The window's own: caught on its way down, that of every button and box is heard too, and a press on the view takes
  // the focus from the one used last.)
  listen('blur', event => { if (event.target === target) down.clear(); });
  return () => down.size > 0;
}
