import type { Command } from './command-search';
import { bind, comboOf, DEFAULT_KEYMAP, getKeymap, HELD_COMMANDS, keysFor, matches, MAX_KEYS, onKeymapChange, type Keymap } from './hotkeys';
import {
  getInterfaceConfig, interfaceConfigText, isInterfaceConfig, normalizeInterfaceConfig, onInterfaceConfigChange,
  restoreDefaultInterface, setInterfaceConfig,
} from './interface-config';
import { DEFAULT_MARKING_CONFIG, MAX_CATEGORIES, MAX_ITEMS, shortLabel, type MarkingConfig } from './marking-menu-items';
import { COMMAND_ICONS, ICONS, iconMarkup, iconNameFor } from './menu-icons';
import { CONTEXT_ICONS } from './graphite-icons';
import './customize.css';
import { showBox } from './box-presses';

// The marking menu editor's icon choices (graphite-icons.ts): the glyphs of
// current commands and controls, by name.
const PICKER_ICONS = [...new Set([...Object.values(COMMAND_ICONS), ...Object.values(CONTEXT_ICONS)])].sort();

type Options = {
  getCommands: () => Command[];
  /** Where the Interface section goes in Settings. */
  settingsContent: HTMLElement;
  canOpen: () => boolean;
  restoreFocus: () => void;
  report: (text: string) => void;
  /** Turn the layout edit mode on or off (see layout-editor.ts). */
  setLayoutEditing: (on: boolean) => void;
  isLayoutEditing: () => boolean;
};

// Commands that are keys rather than buttons, for the editors and cheatsheet.
const KEY_ONLY: Command[] = [
  { id: 'command-search', label: 'Search commands', run: () => {} },
  { id: 'marking-menu', label: 'Marking menu (hold, flick, let go)', run: () => {} },
  { id: 'cheatsheet', label: 'Hotkey cheatsheet', run: () => {} },
];
// Keys the editor will not take: they close, move focus or navigate.
const RESERVED = new Set(['Escape', 'Tab', 'Shift+Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const DIRECTIONS = ['Up', 'Up-right', 'Right', 'Down-right', 'Down', 'Down-left', 'Left', 'Up-left'];
const GROUPS: [string, (id: string) => boolean][] = [
  ['Menus', id => ['command-search', 'marking-menu', 'cheatsheet'].includes(id)],
  ['Tools', id => id.startsWith('tool-')],
  ['Edit', id => ['undo', 'redo', 'copy-selection', 'paste', 'delete-selection', 'parent-selection', 'unparent-selection',
    'rename-selection', 'select-all', 'deselect-all'].includes(id)],
  ['View', id => id.startsWith('frame-') || id.startsWith('view-') || ['lens', 'wireframe', 'grid', 'ao', 'reset-view'].includes(id)],
  ['Create', id => id.startsWith('add-')],
  ['Other', () => true],
];
const MOUSE: [string, string][] = [
  ['Drag', 'Orbit the camera'], ['Right-drag', 'Pan'], ['Scroll', 'Zoom'], ['Right-click', 'Marking menu (when enabled)'],
  ['Shift + right-drag', 'Marking menu gesture'], ['Click', 'Select'], ['Shift-click', 'Add to the selection'],
  ['Shift-click in the Scene list', 'Select every row between'], ['Ctrl + click in the Scene list', 'Add or take out one row'],
  ['Shift + drag a handle', 'Duplicate while moving, rotating or scaling'], ['Alt + Shift + drag a handle', 'Instance while moving'],
  ['Shift + drag a chosen Cage face', 'Pull a new cell out of it, or inset it (Scale)'],
  ['Ctrl + drag an axis handle', 'Move or scale along the other two axes'],
  ['Escape', 'Cancel the current action'],
];

const escape = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export function createCustomize(options: Options) {
  const commands = () => {
    const list = [...KEY_ONLY, ...options.getCommands()];
    const seen = new Set<string>();
    return list.filter(command => !seen.has(command.id) && seen.add(command.id));
  };
  const labelOf = (id: string) => commands().find(command => command.id === id)?.label ?? id;

  // ---- Cheatsheet -------------------------------------------------------
  const sheet = document.createElement('dialog');
  sheet.id = 'cheatsheet'; sheet.className = 'customize-dialog'; sheet.setAttribute('aria-label', 'Hotkey cheatsheet');
  document.body.append(sheet);
  function renderSheet() {
    const map = getKeymap(), bound = commands().filter(command => (map[command.id] ?? []).length);
    const groups = GROUPS.map(([name, test]) => [name, [] as Command[], test] as const);
    for (const command of bound) groups.find(([, , test]) => test(command.id))![1].push(command);
    sheet.innerHTML = `<div class="panel-heading"><h2>Hotkeys</h2><button type="button" data-close>Close</button></div>
      <div class="cheatsheet-columns">${groups.filter(([, list]) => list.length).map(([name, list]) => `<section><h3>${name}</h3><dl>${
        list.map(command => `<dt>${(map[command.id] ?? []).map(key => `<kbd>${escape(key)}</kbd>`).join(' ')}</dt><dd>${escape(command.label)}</dd>`).join('')
      }</dl></section>`).join('')}<section><h3>Mouse</h3><dl>${MOUSE.map(([key, what]) => `<dt><kbd>${key}</kbd></dt><dd>${what}</dd>`).join('')}</dl></section></div>
      <p class="customize-hint">Change keys in Settings → Interface → Hotkeys. <kbd>${escape((map.cheatsheet ?? [])[0] ?? '')}</kbd> opens this sheet.</p>`;
    sheet.querySelector<HTMLButtonElement>('[data-close]')!.onclick = () => closeDialog(sheet);
  }
  function openSheet() { if (!options.canOpen() && !customize.open) return; renderSheet(); openDialog(sheet); }

  // ---- The customize dialog: marking menu and hotkeys ----------------------
  const customize = document.createElement('dialog');
  customize.id = 'customize'; customize.className = 'customize-dialog'; customize.setAttribute('aria-label', 'Customize');
  customize.innerHTML = `<div class="panel-heading"><h2>Customize</h2><button type="button" data-close>Close</button></div>
    <div class="customize-tabs" role="tablist"><button type="button" role="tab" data-tab="menu">Marking menu</button><button type="button" role="tab" data-tab="keys">Hotkeys</button></div>
    <div class="customize-body"></div><p class="customize-message" role="status"></p>`;
  document.body.append(customize);
  const body = customize.querySelector<HTMLElement>('.customize-body')!;
  const message = customize.querySelector<HTMLElement>('.customize-message')!;
  let tab: 'menu' | 'keys' = 'menu';
  let capturing: { id: string; button: HTMLButtonElement } | null = null;
  customize.querySelector<HTMLButtonElement>('[data-close]')!.onclick = () => closeDialog(customize);
  for (const button of Array.from(customize.querySelectorAll<HTMLButtonElement>('[data-tab]'))) {
    button.onclick = () => { tab = button.dataset.tab as typeof tab; message.textContent = ''; render(); };
  }
  function openCustomize(which: typeof tab) { tab = which; message.textContent = ''; render(); openDialog(customize); }
  function render() {
    capturing = null;
    for (const button of Array.from(customize.querySelectorAll<HTMLButtonElement>('[data-tab]'))) button.setAttribute('aria-selected', String(button.dataset.tab === tab));
    if (tab === 'menu') renderMenu(); else renderKeys();
  }

  // Marking menu editor: categories clockwise from straight up.
  function renderMenu() {
    const config = getInterfaceConfig().markingMenu;
    const all = commands().filter(command => !KEY_ONLY.includes(command));
    const commandOptions = (selected: string) => all.map(command =>
      `<option value="${escape(command.id)}"${command.id === selected ? ' selected' : ''}>${escape(command.label)}</option>`).join('');
    // Each glyph once, by its own name: the older names ICONS also answers
    // draw the same glyphs. A category saved with an older name keeps it,
    // offered beside the rest rather than rewritten.
    const iconOptions = (selected: string | undefined) => `<option value="">Initials</option>` + [...PICKER_ICONS,
      ...(selected && ICONS[selected] && !PICKER_ICONS.includes(selected) ? [selected] : [])].map(name =>
      `<option value="${name}"${name === selected ? ' selected' : ''}>${name}</option>`).join('');
    const held = keysFor('marking-menu')[0] ?? '';
    body.innerHTML = `<p class="customize-hint">Right-click the viewport, or hold <kbd>${escape(held || 'no key')}</kbd> and flick. Categories sit clockwise from straight up; moving out through one grows its items.</p>
      <div class="customize-row"><label class="check"><input type="checkbox" data-right-click${config.rightClick ? ' checked' : ''}> Right-click opens the menu</label>
        <button type="button" data-key="marking-menu">Hold key: ${escape(held || 'none')}</button></div>
      <ol class="menu-categories">${config.categories.map((category, c) => `<li data-category="${c}">
        <div class="category-head"><span class="category-icon"><svg viewBox="0 0 36 36" aria-hidden="true">${iconMarkup(category.icon, category.label)}</svg></span>
          <span class="direction">${DIRECTIONS[Math.round(c * 8 / config.categories.length) % 8]}</span>
          <input data-field="label" value="${escape(category.label)}" aria-label="Category name" maxlength="24">
          <select data-field="icon" aria-label="Category icon">${iconOptions(category.icon)}</select>
          <button type="button" data-action="up" aria-label="Move category earlier"${c === 0 ? ' disabled' : ''}>↑</button>
          <button type="button" data-action="down" aria-label="Move category later"${c === config.categories.length - 1 ? ' disabled' : ''}>↓</button>
          <button type="button" data-action="remove" aria-label="Remove category"${config.categories.length <= 1 ? ' disabled' : ''}>✕</button></div>
        <ol class="menu-items">${category.items.map((entry, i) => `<li data-item="${i}">
          <span class="category-icon small"><svg viewBox="0 0 36 36" aria-hidden="true">${iconMarkup(iconNameFor(entry.command), entry.label ?? labelOf(entry.command))}</svg></span>
          <select data-field="command" aria-label="Command">${commandOptions(entry.command)}</select>
          <input data-field="item-label" value="${escape(entry.label ?? '')}" placeholder="${escape(shortLabel(labelOf(entry.command)))}" aria-label="Short label" maxlength="24">
          <button type="button" data-action="item-up" aria-label="Move item earlier"${i === 0 ? ' disabled' : ''}>↑</button>
          <button type="button" data-action="item-down" aria-label="Move item later"${i === category.items.length - 1 ? ' disabled' : ''}>↓</button>
          <button type="button" data-action="item-remove" aria-label="Remove item">✕</button></li>`).join('')}</ol>
        <button type="button" data-action="item-add"${category.items.length >= MAX_ITEMS ? ' disabled' : ''}>＋ Item</button></li>`).join('')}</ol>
      <div class="customize-row"><button type="button" data-action="category-add"${config.categories.length >= MAX_CATEGORIES ? ' disabled' : ''}>＋ Category</button>
        <button type="button" data-action="menu-default">Restore default menu</button></div>`;
    const edit = (change: (menu: MarkingConfig & { rightClick: boolean }) => void, rerender = true) => {
      const menu = structuredClone(getInterfaceConfig().markingMenu);
      change(menu);
      setInterfaceConfig({ markingMenu: menu });
      if (rerender) renderMenu();
    };
    body.querySelector<HTMLInputElement>('[data-right-click]')!.onchange = event =>
      edit(menu => { menu.rightClick = (event.target as HTMLInputElement).checked; }, false);
    body.querySelector<HTMLButtonElement>('[data-key="marking-menu"]')!.onclick = event => startCapture('marking-menu', event.currentTarget as HTMLButtonElement);
    for (const row of Array.from(body.querySelectorAll<HTMLElement>('[data-category]'))) {
      const c = Number(row.dataset.category);
      const field = <T extends HTMLElement>(name: string) => row.querySelector<T>(`.category-head [data-field="${name}"]`)!;
      field<HTMLInputElement>('label').onchange = event => edit(menu => { menu.categories[c].label = (event.target as HTMLInputElement).value; });
      field<HTMLSelectElement>('icon').onchange = event => edit(menu => {
        const value = (event.target as HTMLSelectElement).value;
        if (value) menu.categories[c].icon = value; else delete menu.categories[c].icon;
      });
      const action = (name: string, run: () => void) => { const button = row.querySelector<HTMLButtonElement>(`.category-head [data-action="${name}"]`); if (button) button.onclick = run; };
      action('up', () => edit(menu => { const [moved] = menu.categories.splice(c, 1); menu.categories.splice(c - 1, 0, moved); }));
      action('down', () => edit(menu => { const [moved] = menu.categories.splice(c, 1); menu.categories.splice(c + 1, 0, moved); }));
      action('remove', () => edit(menu => { menu.categories.splice(c, 1); }));
      row.querySelector<HTMLButtonElement>(':scope > [data-action="item-add"]')!.onclick = () => edit(menu => {
        const used = new Set(menu.categories.flatMap(category => category.items.map(entry => entry.command)));
        const next = all.find(command => !used.has(command.id)) ?? all[0];
        if (next) menu.categories[c].items.push({ command: next.id });
      });
      for (const itemRow of Array.from(row.querySelectorAll<HTMLElement>('[data-item]'))) {
        const i = Number(itemRow.dataset.item);
        const itemField = <T extends HTMLElement>(name: string) => itemRow.querySelector<T>(`[data-field="${name}"]`)!;
        itemField<HTMLSelectElement>('command').onchange = event => edit(menu => {
          menu.categories[c].items[i] = { command: (event.target as HTMLSelectElement).value };
        });
        itemField<HTMLInputElement>('item-label').onchange = event => edit(menu => {
          const value = (event.target as HTMLInputElement).value.trim();
          if (value) menu.categories[c].items[i].label = value; else delete menu.categories[c].items[i].label;
        });
        const itemAction = (name: string, run: () => void) => { itemRow.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!.onclick = run; };
        itemAction('item-up', () => edit(menu => { const list = menu.categories[c].items; const [moved] = list.splice(i, 1); list.splice(i - 1, 0, moved); }));
        itemAction('item-down', () => edit(menu => { const list = menu.categories[c].items; const [moved] = list.splice(i, 1); list.splice(i + 1, 0, moved); }));
        itemAction('item-remove', () => edit(menu => { menu.categories[c].items.splice(i, 1); }));
      }
    }
    body.querySelector<HTMLButtonElement>('[data-action="category-add"]')!.onclick = () => edit(menu => {
      menu.categories.push({ label: `Menu ${menu.categories.length + 1}`, items: [] });
    });
    body.querySelector<HTMLButtonElement>('[data-action="menu-default"]')!.onclick = () => edit(menu => {
      menu.categories = structuredClone(DEFAULT_MARKING_CONFIG.categories);
    });
  }

  // Hotkey editor: every command, its keys, and a way to record a new one.
  function renderKeys(filter = '') {
    const map = getKeymap();
    // A word is found as typed, letter for letter, as before, or in the
    // command's name with its accents set aside, as Search finds it ("bezier"
    // finds Bézier). The word itself is never folded: an accented letter typed
    // is that letter (é finds what holds é, not every e), and a key that types
    // a mark of its own (Hindi's E key types ा) is found by typing it.
    const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    const list = commands().filter(command => {
      const name = `${command.label} ${command.id}`, text = `${name} ${(map[command.id] ?? []).join(' ')}`.toLowerCase(), bareName = fold(name);
      return words.every(word => text.includes(word) || bareName.includes(word));
    });
    body.innerHTML = `<div class="customize-row"><input type="search" data-filter placeholder="Filter commands or keys…" aria-label="Filter hotkeys" value="${escape(filter)}">
        <button type="button" data-action="keys-default">Restore default hotkeys</button></div>
      <table class="hotkey-table"><tbody>${list.map(command => `<tr data-command="${escape(command.id)}"><th scope="row">${escape(command.label)}</th>
        <td>${(map[command.id] ?? []).map(key => `<span class="key-chip"><kbd>${escape(key)}</kbd><button type="button" data-remove="${escape(key)}" aria-label="Remove ${escape(key)} from ${escape(command.label)}">✕</button></span>`).join('')}
        <button type="button" data-key="${escape(command.id)}"${!HELD_COMMANDS.has(command.id) && (map[command.id] ?? []).length >= MAX_KEYS ? ' disabled' : ''}>${HELD_COMMANDS.has(command.id) ? 'Set key' : '＋ Key'}</button></td></tr>`).join('')}</tbody></table>`;
    const input = body.querySelector<HTMLInputElement>('[data-filter]')!;
    input.oninput = () => { const position = input.selectionStart; renderKeys(input.value); const next = body.querySelector<HTMLInputElement>('[data-filter]')!; next.focus(); next.setSelectionRange(position, position); };
    body.querySelector<HTMLButtonElement>('[data-action="keys-default"]')!.onclick = () => {
      setInterfaceConfig({ hotkeys: structuredClone(DEFAULT_KEYMAP) as Keymap }); message.textContent = 'Hotkeys restored to the defaults.'; renderKeys(input.value);
    };
    for (const row of Array.from(body.querySelectorAll<HTMLElement>('[data-command]'))) {
      const id = row.dataset.command!;
      row.querySelector<HTMLButtonElement>('[data-key]')!.onclick = event => startCapture(id, event.currentTarget as HTMLButtonElement);
      for (const remove of Array.from(row.querySelectorAll<HTMLButtonElement>('[data-remove]'))) remove.onclick = () => {
        const next = structuredClone(getKeymap()); next[id] = (next[id] ?? []).filter(key => key !== remove.dataset.remove);
        setInterfaceConfig({ hotkeys: next }); message.textContent = `${remove.dataset.remove} no longer runs ${labelOf(id)}.`; renderKeys(input.value);
      };
    }
  }
  function startCapture(id: string, button: HTMLButtonElement) {
    capturing = { id, button };
    button.textContent = 'Press a key…'; button.classList.add('capturing');
    message.textContent = `Press the key${HELD_COMMANDS.has(id) ? ' (one key, no Ctrl, Alt or Shift)' : ' or combination'} for ${labelOf(id)} · Escape cancels`;
  }
  // Recording a key: capture phase, ahead of every shortcut.
  window.addEventListener('keydown', event => {
    if (!capturing || !customize.open) return;
    event.preventDefault(); event.stopImmediatePropagation();
    // (A repeat is not the new key: it is of a key held down from before recording began, as Enter held on ＋ Key, whose
    // press began it, or of one already answered, as an arrow that stays reserved. A key pressed while it records, Enter
    // too, is.)
    if (event.repeat) return;
    const combo = comboOf(event);
    if (!combo) return; // A modifier alone: wait for the key.
    const { id } = capturing;
    if (combo === 'Escape') { message.textContent = 'Unchanged.'; render(); return; }
    if (RESERVED.has(combo)) { message.textContent = `${combo} stays reserved (it closes, moves focus or navigates).`; return; }
    if (HELD_COMMANDS.has(id) && combo.includes('+')) { message.textContent = 'A held key must be one key without Ctrl, Alt or Shift.'; return; }
    const previous = Object.entries(getKeymap()).find(([other, keys]) => other !== id && keys.includes(combo))?.[0];
    setInterfaceConfig({ hotkeys: bind(getKeymap(), id, combo) });
    render();
    message.textContent = previous ? `${combo} now runs ${labelOf(id)} (it ran ${labelOf(previous)}).` : `${combo} now runs ${labelOf(id)}.`;
  }, true);

  // ---- Dialog plumbing ----------------------------------------------------
  let previousFocus: HTMLElement | null = null;
  function openDialog(dialog: HTMLDialogElement) {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) showBox(dialog);
  }
  function closeDialog(dialog: HTMLDialogElement) {
    capturing = null;
    if (dialog.open) dialog.close();
    if (previousFocus?.isConnected && !previousFocus.closest('[hidden]')) previousFocus.focus({ preventScroll: true }); else options.restoreFocus();
  }
  for (const dialog of [sheet, customize]) dialog.addEventListener('close', () => { capturing = null; });

  // The cheatsheet key, wherever focus is but in a text field.
  window.addEventListener('keydown', event => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.defaultPrevented || event.repeat || !matches(event, 'cheatsheet') ||
      target?.closest('input, select, textarea, [contenteditable]:not([contenteditable="false"])')) return;
    if (sheet.open) { event.preventDefault(); closeDialog(sheet); return; }
    if (customize.open || document.querySelector('dialog[open]:not(#settings)')) return;
    event.preventDefault(); openSheet();
  });

  // ---- The Interface section in Settings ------------------------------------
  const section = document.createElement('section');
  section.className = 'interface-settings';
  section.innerHTML = `<h3>Interface</h3>
    <div class="tools"><button type="button" id="customize-menu">Marking menu…</button><button type="button" id="customize-keys">Hotkeys…</button><button type="button" id="open-cheatsheet">Cheatsheet</button></div>
    <label class="check"><input type="checkbox" id="layout-edit"> Edit layout: drag icons to rearrange, or onto the viewport to pin a shortcut</label>
    <div class="tools"><button type="button" id="save-interface">Save config…</button><button type="button" id="load-interface">Load config…</button></div>
    <input type="file" id="interface-file" accept=".json,application/json" hidden>
    <button type="button" id="restore-interface">Restore default interface</button>
    <p id="interface-message" role="status"></p>`;
  options.settingsContent.append(section);
  const status = section.querySelector<HTMLElement>('#interface-message')!;
  const layoutToggle = section.querySelector<HTMLInputElement>('#layout-edit')!;
  section.querySelector<HTMLButtonElement>('#customize-menu')!.onclick = () => openCustomize('menu');
  section.querySelector<HTMLButtonElement>('#customize-keys')!.onclick = () => openCustomize('keys');
  section.querySelector<HTMLButtonElement>('#open-cheatsheet')!.onclick = () => { renderSheet(); openDialog(sheet); };
  layoutToggle.onchange = () => { options.setLayoutEditing(layoutToggle.checked); };
  section.querySelector<HTMLButtonElement>('#save-interface')!.onclick = () => {
    const url = URL.createObjectURL(new Blob([interfaceConfigText()], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'esper-interface.json';
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = 'Saved esper-interface.json: marking menu, hotkeys and layout.';
  };
  const file = section.querySelector<HTMLInputElement>('#interface-file')!;
  section.querySelector<HTMLButtonElement>('#load-interface')!.onclick = () => { file.value = ''; file.click(); };
  file.onchange = async () => {
    const chosen = file.files?.[0];
    if (!chosen) return;
    try {
      if (chosen.size > 1_000_000) throw new Error('That file is too large to be an interface config.');
      const parsed = JSON.parse(await chosen.text());
      if (!isInterfaceConfig(parsed)) throw new Error('That file is not a Esper interface config.');
      setInterfaceConfig(normalizeInterfaceConfig(parsed));
      status.textContent = `Loaded ${chosen.name}.`; options.report(`Interface config loaded from ${chosen.name}`);
    } catch (error) {
      status.textContent = error instanceof SyntaxError ? 'That file is not valid JSON.' : (error as Error).message;
    }
  };
  section.querySelector<HTMLButtonElement>('#restore-interface')!.onclick = () => {
    restoreDefaultInterface(); options.setLayoutEditing(false); layoutToggle.checked = false;
    status.textContent = 'Interface restored to the defaults: marking menu, hotkeys and layout.'; options.report('Interface restored to the defaults');
  };
  const syncToggle = () => { layoutToggle.checked = options.isLayoutEditing(); };

  // Tool buttons show their current keys.
  function syncKeyLabels() {
    for (const [id, tool] of [['tool-select', 'select'], ['tool-move', 'translate'], ['tool-scale', 'scale'], ['tool-rotate', 'rotate']] as const) {
      const button = document.querySelector<HTMLButtonElement>(`[data-tool="${tool}"]`);
      if (!button) continue;
      const key = keysFor(id)[0] ?? '';
      const name = { select: 'Select', translate: 'Move', scale: 'Scale', rotate: 'Rotate' }[tool];
      button.textContent = key ? `${key} ${name}` : name;
      if (key) button.setAttribute('aria-keyshortcuts', key); else button.removeAttribute('aria-keyshortcuts');
    }
    const search = document.querySelector<HTMLElement>('#open-command-search kbd');
    if (search) search.textContent = keysFor('command-search')[0] ?? '';
  }
  onKeymapChange(syncKeyLabels);
  onInterfaceConfigChange(() => { if (customize.open && !capturing) render(); });
  syncKeyLabels();

  return { openCheatsheet: openSheet, openCustomize, syncToggle,
    get isOpen() { return customize.open || sheet.open; } };
}
