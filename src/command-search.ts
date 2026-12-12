import { matchCommands } from './command-match';
import { getKeymap, keysFor, matches } from './hotkeys';
import './command-search.css';

export type Command = {
  id: string; label: string; keywords?: string; shortcut?: string;
  /** The toolbar button that runs it, where there is one. */
  selector?: string;
  enabled?: () => boolean; reason?: () => string; run: () => void;
};

/** The keys that run a command now (Settings → Interface → Hotkeys), none
 * once they are taken away; its own `shortcut` where the keymap has no say. */
export function commandKeys(command: Pick<Command, 'id' | 'shortcut'>): string[] {
  return Object.hasOwn(getKeymap(), command.id) ? keysFor(command.id) : command.shortcut ? [command.shortcut] : [];
}
type Options = { getCommands: () => Command[]; canOpen: () => boolean; restoreFocus: () => void; onOpen?: () => void };

// The palette only chooses an existing action. Modeling state and command
// availability stay with the caller, including its normal history behavior.
export function createCommandSearch(options: Options) {
  const panel = document.createElement('dialog'); panel.id = 'command-search'; panel.hidden = true;
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Command search');
  panel.innerHTML = `<label class="command-search-label" for="command-search-input">Search commands</label>
    <input id="command-search-input" type="text" role="combobox" aria-autocomplete="list"
      aria-controls="command-search-results" aria-expanded="false" autocomplete="off" spellcheck="false" placeholder="Type a command…" />
    <div id="command-search-results" role="listbox" aria-label="Matching commands"></div>
    <p id="command-search-empty" role="status" hidden>No matching commands</p>
    <small class="command-search-help">↑↓ Navigate · Enter Run · Esc Close</small>`;
  document.body.append(panel);
  const input = panel.querySelector<HTMLInputElement>('#command-search-input')!;
  const results = panel.querySelector<HTMLElement>('#command-search-results')!;
  const empty = panel.querySelector<HTMLElement>('#command-search-empty')!;
  let commands: Command[] = [], active = -1;
  let pointer: { x: number; y: number } | null = null;
  let anchor = { x: 0, y: 0 }, pointerDown = false;
  let previousFocus: HTMLElement | null = null;
  const enabled = (command: Command) => command.enabled?.() ?? true;

  function position() {
    const bounds = panel.getBoundingClientRect();
    panel.style.left = `${Math.max(8, Math.min(anchor.x + 8, window.innerWidth - bounds.width - 8))}px`;
    panel.style.top = `${Math.max(8, Math.min(anchor.y + 8, window.innerHeight - bounds.height - 8))}px`;
  }
  function select(index: number) {
    active = index;
    for (const [i, row] of Array.from(results.children).entries()) row.setAttribute('aria-selected', String(i === active));
    const row = results.children[active] as HTMLElement | undefined;
    if (row) {
      input.setAttribute('aria-activedescendant', row.id);
      row.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }
  function render() {
    commands = matchCommands(options.getCommands(), input.value);
    results.replaceChildren();
    for (const [index, command] of commands.entries()) {
      const row = document.createElement('div'); row.id = `command-result-${index}`;
      row.dataset.commandId = command.id; row.setAttribute('role', 'option');
      row.setAttribute('aria-label', command.label); row.setAttribute('aria-disabled', String(!enabled(command)));
      const label = document.createElement('span'); label.textContent = command.label; row.append(label);
      if (!enabled(command) && command.reason) {
        const reason = command.reason(); row.title = reason; row.setAttribute('aria-description', reason);
        const detail = document.createElement('small'); detail.className = 'command-reason'; detail.textContent = reason; label.append(detail);
      }
      const shortcut = commandKeys(command).join(' · ');
      if (shortcut) { const hint = document.createElement('kbd'); hint.textContent = shortcut; row.append(hint); }
      row.onpointerdown = event => event.preventDefault(); // Keep the query focused.
      row.onpointermove = () => { if (enabled(command)) select(index); };
      row.onclick = () => execute(index);
      results.append(row);
    }
    empty.hidden = commands.length !== 0;
    select(commands.findIndex(enabled));
  }
  function open() {
    if (!panel.hidden || !options.canOpen()) return;
    options.onOpen?.();
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    anchor = pointer ?? { x: window.innerWidth / 2 - 180, y: window.innerHeight / 3 };
    input.value = ''; panel.hidden = false; input.setAttribute('aria-expanded', 'true'); panel.show();
    render(); position(); input.focus({ preventScroll: true });
  }
  function close(executing = false) {
    if (panel.hidden) return;
    panel.close(); panel.hidden = true; input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    if (!executing && previousFocus?.isConnected && !previousFocus.closest('[hidden]')) previousFocus.focus({ preventScroll: true });
    else options.restoreFocus();
  }
  function execute(index: number) {
    const command = commands[index];
    if (!command || !enabled(command)) { render(); return; }
    if (!options.canOpen()) { close(); return; }
    // Preserve the keyboard/click's user activation for native file choosers.
    close(true); command.run();
  }
  function keydown(event: KeyboardEvent) {
    const target = event.target instanceof Element ? event.target : null;
    if (!panel.hidden && target && panel.contains(target)) {
      event.stopImmediatePropagation();
      if (event.isComposing) return;
      if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); close(); }
      else if (event.key === 'Enter') { event.preventDefault(); if (!event.repeat) execute(active); }
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        const start = active < 0 ? (direction === 1 ? -1 : 0) : active;
        for (let i = 1; i <= commands.length; i++) {
          const next = (start + direction * i + commands.length) % commands.length;
          if (enabled(commands[next])) { select(next); break; }
        }
      }
      return;
    }
    if (!matches(event, 'command-search') || event.defaultPrevented || event.repeat || event.isComposing || pointerDown || !target ||
      target.closest('input, select, textarea, dialog, button, a[href], [contenteditable]:not([contenteditable="false"]), [role="textbox"]') ||
      !options.canOpen()) return;
    event.preventDefault(); event.stopImmediatePropagation(); open();
  }
  function move(event: PointerEvent) { pointer = { x: event.clientX, y: event.clientY }; pointerDown = event.buttons !== 0; }
  function down(event: PointerEvent) {
    move(event);
    if (!panel.hidden && !panel.contains(event.target as Node)) {
      close();
      // A click on empty UI would otherwise blur the restored viewport. Keep
      // native focus when the user clicks a field, button, or another control.
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest('input, select, textarea, button, a[href], [tabindex], [contenteditable]')) event.preventDefault();
    }
  }
  function up(event: PointerEvent) { move(event); pointerDown = false; }
  function blur() { pointerDown = false; close(); }
  function resize() { if (!panel.hidden) position(); }
  input.oninput = render;
  window.addEventListener('keydown', keydown, true);
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerdown', down, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
  window.addEventListener('blur', blur);
  window.addEventListener('resize', resize);
  return { open, close, get isOpen() { return !panel.hidden; }, dispose() {
    close(); panel.remove();
    window.removeEventListener('keydown', keydown, true);
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerdown', down, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', up, true);
    window.removeEventListener('blur', blur);
    window.removeEventListener('resize', resize);
  } };
}
