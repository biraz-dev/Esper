import type { SceneUnits } from './settings-math';

// Number fields that accept arithmetic and units. "3 + 4" sets 7; "2 in" in a
// millimetre scene sets 50.8; "+10 cm" adds 100 mm to the current value, as do
// "+=", "-=", "*=" and "/=". A plain leading minus stays an ordinary negative
// number. Lengths take mm, cm, m, in (or "), ft (or '); angles take deg (or °),
// rad and turn. Without real scene units, a length suffix is refused rather
// than guessed.

export type Quantity = 'length' | 'angle' | 'plain';
export type Parsed =
  | { ok: true; relative: boolean; apply: (current: number) => number }
  | { ok: false; error: string };

const MILLIMETRES: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, '"': 25.4, ft: 304.8, "'": 304.8 };
const DEGREES: Record<string, number> = { deg: 1, '°': 1, rad: 180 / Math.PI, turn: 360 };
const SCENE_MM: Record<Exclude<SceneUnits, 'units'>, number> = { mm: 1, cm: 10, m: 1000, in: 25.4 };

type Token = { kind: 'number'; value: number } | { kind: 'unit'; unit: string } | { kind: 'op'; op: string };

function tokenize(text: string): Token[] | string {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { i++; continue; }
    const number = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(text.slice(i));
    if (number) { tokens.push({ kind: 'number', value: Number(number[0]) }); i += number[0].length; continue; }
    if ('+-*/^()×÷'.includes(c)) { tokens.push({ kind: 'op', op: c === '×' ? '*' : c === '÷' ? '/' : c }); i++; continue; }
    if (c === '"' || c === "'" || c === '°') { tokens.push({ kind: 'unit', unit: c }); i++; continue; }
    const word = /^[a-z]+/i.exec(text.slice(i));
    if (word) {
      const name = word[0].toLowerCase();
      if (name === 'pi') tokens.push({ kind: 'number', value: Math.PI });
      else tokens.push({ kind: 'unit', unit: { inch: 'in', inches: 'in', feet: 'ft', foot: 'ft', degrees: 'deg', degree: 'deg', radians: 'rad', turns: 'turn' }[name] ?? name });
      i += word[0].length; continue;
    }
    return `Unexpected “${c}”`;
  }
  return tokens;
}

/** Parse `text` for a field of `quantity` in a scene measured in `units`. */
export function parseExpression(text: string, quantity: Quantity, units: SceneUnits): Parsed {
  let source = text.trim();
  if (!source) return { ok: false, error: 'Enter a value' };
  // Relative forms: "+=x", "-=x", "*=x", "/=x", and a bare leading "+x".
  let combine: ((current: number, value: number) => number) | null = null;
  const assign = /^([+\-*/])=/.exec(source);
  if (assign) {
    combine = { '+': (a: number, b: number) => a + b, '-': (a: number, b: number) => a - b, '*': (a: number, b: number) => a * b, '/': (a: number, b: number) => a / b }[assign[1]]!;
    source = source.slice(2);
  } else if (source.startsWith('+')) {
    combine = (a, b) => a + b;
    source = source.slice(1);
  }
  const tokenized = tokenize(source);
  if (typeof tokenized === 'string') return { ok: false, error: tokenized };
  const tokens: Token[] = tokenized;
  let at = 0;
  const peek = () => tokens[at];
  const scaleFor = (unit: string): number | string => {
    if (quantity === 'length' && unit in MILLIMETRES) {
      if (units === 'units') return 'Choose real scene units in Settings to type lengths with units';
      return MILLIMETRES[unit] / SCENE_MM[units];
    }
    if (quantity === 'angle' && unit in DEGREES) return DEGREES[unit];
    return quantity === 'plain' ? 'This value takes no units' : `Unknown unit “${unit}”`;
  };
  // Each quantity with a unit converts to the field's own units at once, so
  // sums such as "1 ft 3 in" or "2 in + 5 mm" simply add.
  function primary(): number | string {
    const token = peek();
    if (!token) return 'Incomplete expression';
    let value: number | string;
    if (token.kind === 'number') { at++; value = token.value; }
    else if (token.kind === 'op' && token.op === '(') {
      at++;
      value = sum();
      if (typeof value === 'string') return value;
      const close = peek();
      if (!close || close.kind !== 'op' || close.op !== ')') return 'Missing “)”';
      at++;
    } else return token.kind === 'unit' ? `A number must come before “${token.unit}”` : `Unexpected “${token.op}”`;
    const unit = peek();
    if (unit?.kind === 'unit') {
      at++;
      const scale = scaleFor(unit.unit);
      if (typeof scale === 'string') return scale;
      value *= scale;
    }
    return value;
  }
  function power(): number | string {
    const base = primary();
    if (typeof base === 'string') return base;
    const token = peek();
    if (token?.kind === 'op' && token.op === '^') {
      at++;
      const exponent = unary();
      return typeof exponent === 'string' ? exponent : base ** exponent;
    }
    return base;
  }
  function unary(): number | string {
    const token = peek();
    if (token?.kind === 'op' && (token.op === '-' || token.op === '+')) {
      at++;
      const value = unary();
      return typeof value === 'string' ? value : token.op === '-' ? -value : value;
    }
    return power();
  }
  function product(): number | string {
    const from = at;
    let value = unary();
    while (typeof value === 'number') {
      const token = peek();
      if (token?.kind !== 'op' || (token.op !== '*' && token.op !== '/')) break;
      at++;
      // "1/2 in", "3/4"", "1/4 turn": a unit after the number divided by
      // measures the fraction (half an inch), not that number alone: a plain
      // number over a length is no length. Where the left already has a unit
      // ("10 in / 2 in"), or a power follows, it reads as before.
      const divisor = tokens[at], unit = tokens[at + 1], after = tokens[at + 2];
      if (token.op === '/' && divisor?.kind === 'number' && unit?.kind === 'unit' && !(after?.kind === 'op' && after.op === '^')
        && !tokens.slice(from, at).some(earlier => earlier.kind === 'unit')) {
        at += 2;
        const scale = scaleFor(unit.unit);
        if (typeof scale === 'string') return scale;
        value = value / divisor.value * scale;
        continue;
      }
      const next = unary();
      if (typeof next === 'string') return next;
      value = token.op === '*' ? value * next : value / next;
    }
    return value;
  }
  function sum(): number | string {
    let value = product();
    while (typeof value === 'number') {
      const token = peek();
      // "1 ft 3 in": a number straight after a unit adds.
      const implicit = token?.kind === 'number' && tokens[at - 1]?.kind === 'unit';
      if (!implicit && (token?.kind !== 'op' || (token.op !== '+' && token.op !== '-'))) break;
      if (!implicit) at++;
      const next = product();
      if (typeof next === 'string') return next;
      value = implicit || (token as { op: string }).op === '+' ? value + next : value - next;
    }
    return value;
  }
  const value = sum();
  if (typeof value === 'string') return { ok: false, error: value };
  if (at < tokens.length) return { ok: false, error: 'Unexpected text at the end' };
  if (!Number.isFinite(value)) return { ok: false, error: 'The result is not a finite number' };
  const rule = combine;
  return rule
    ? { ok: true, relative: true, apply: current => rule(current, value) }
    : { ok: true, relative: false, apply: () => value };
}

/** Plain numbers need no evaluation (and keep their exact typed text). */
export function isPlainNumber(text: string): boolean {
  return /^\s*-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i.test(text);
}

/** Round a result for display without losing meaningful digits. */
export function formatNumber(value: number): string {
  return String(Math.round(value * 1e6) / 1e6);
}

// What a field measures, from its id. Unknown fields take arithmetic only.
export function quantityOf(input: HTMLInputElement): Quantity {
  const explicit = input.dataset.quantity as Quantity | undefined;
  if (explicit) return explicit;
  const id = input.id;
  if (/^channel-[pd][xyz]$/.test(id) || id === 'channel-value') return 'length';
  if (/^channel-r[xyz]$/.test(id)) return 'angle';
  if (/^sdf-sweep$|^cylinder-sweep$|^field-r[xyz]$|^analysis-angle$|^scatter-(spin|tilt)$/.test(id)) return 'angle';
  if (/^scatter-(radius|lift)$|^contour-(height|wall|offset)$|^relief-(depth|base|margin)$/.test(id)) return 'length';
  if (/^sdf-(radius|width|height|depth|bottomRadius|topRadius|majorRadius|tubeRadius|bevel|blend)$/.test(id)) return 'length';
  if (/^field-(radius|t[xyz])$|^radial-radius$|^cylinder-(top-radius|bottom-radius|height|top-bevel|bottom-bevel)$/.test(id)) return 'length';
  if (/^volume-(voxel-size|preview-voxel-size|export-voxel-size)$/.test(id)) return 'length';
  return 'plain';
}

type Options = {
  /** The field applies relative edits itself (per selected object). */
  handlesRelative?: boolean;
};

/**
 * Turn a number input into an expression field. The page's own handlers keep
 * working: `valueAsNumber` and `validity.valid` read the evaluated number,
 * which replaces the typed text before any other change handler runs.
 */
export function upgradeNumberInput(input: HTMLInputElement, units: () => SceneUnits, options: Options = {}) {
  if (input.dataset.expression) return;
  input.dataset.expression = 'true';
  const step = Number(input.step);
  input.type = 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.classList.add('expression-input');
  const quantity = quantityOf(input);
  const hint = quantity === 'length' ? 'Math and units work: 3 + 4, 2 in, +10 cm' : quantity === 'angle'
    ? 'Math works: 90 / 4, +15, 1 rad' : 'Math works: 3 + 4, *= 2';
  input.title = input.title ? `${input.title} · ${hint}` : hint;
  Object.defineProperty(input, 'valueAsNumber', {
    configurable: true,
    get() { const text = input.value.trim(); return text && isPlainNumber(text) ? Number(text) : NaN; },
  });
  Object.defineProperty(input, 'validity', {
    configurable: true,
    get() {
      const value = input.valueAsNumber;
      const min = input.min !== '' ? Number(input.min) : -Infinity, max = input.max !== '' ? Number(input.max) : Infinity;
      const valid = Number.isFinite(value) && value >= min && value <= max && !input.validationMessage;
      return { valid, badInput: !Number.isFinite(value), rangeUnderflow: value < min, rangeOverflow: value > max };
    },
  });
  let before = '';
  input.addEventListener('focus', () => { before = input.value; });
  input.addEventListener('input', () => { input.setCustomValidity(''); });
  input.addEventListener('change', () => {
    const text = input.value;
    if (!text.trim() || isPlainNumber(text)) return;
    const parsed = parseExpression(text, quantity, units());
    if (parsed.ok && parsed.relative && options.handlesRelative) return;
    const current = Number(before);
    if (parsed.ok && (!parsed.relative || (before.trim() && Number.isFinite(current)))) {
      input.value = formatNumber(parsed.apply(current));
      return;
    }
    // An empty box has nothing a relative change could start from: its
    // objects differ (it says Mixed), or it has no value yet (a solid
    // shape's Wall box, which says Solid).
    const error = !parsed.ok ? parsed.error : input.placeholder === 'Mixed'
      ? 'Objects differ here; set one value instead of a relative change'
      : 'No value here to change; type one instead of a relative change';
    input.value = before;
    input.setCustomValidity(error);
    input.reportValidity();
    setTimeout(() => input.setCustomValidity(''), 2500);
  }, { capture: true });
  // Arrow keys still step the value, ten times as far with Shift.
  input.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const value = Number(input.value);
    if (!input.value.trim() || !Number.isFinite(value)) return;
    event.preventDefault();
    const amount = (Number.isFinite(step) && step > 0 ? step : 1) * (event.shiftKey ? 10 : 1);
    before = input.value;
    input.value = formatNumber(value + (event.key === 'ArrowUp' ? amount : -amount));
    // A step is an entry of its own: a refusal still showing from a moment
    // ago is not about it (and the page would take it as refused, typedText).
    input.setCustomValidity('');
    input.dispatchEvent(new Event('change'));
  });
}

/** The text a field's own change handler takes as typed: null where the
 * field is empty, or has just refused an entry. A refusal puts back the text
 * the field held before and says why (upgradeNumberInput): that text is no
 * entry, and a field that shows its value rounded (the channel box) would
 * round the value itself by applying it. */
export function typedText(input: HTMLInputElement): string | null {
  if (input.validationMessage) return null;
  return input.value.trim() ? input.value : null;
}

/** Upgrade every number input under `root`, now and as panels add more. */
export function upgradeNumberInputs(root: HTMLElement | Document, units: () => SceneUnits) {
  const scan = (node: ParentNode) => {
    for (const input of Array.from(node.querySelectorAll<HTMLInputElement>('input[type="number"]'))) {
      upgradeNumberInput(input, units);
    }
  };
  scan(root);
  new MutationObserver(records => {
    for (const record of records) for (const node of Array.from(record.addedNodes)) {
      if (node instanceof HTMLInputElement && node.type === 'number') scan(node.parentElement ?? node);
      else if (node instanceof HTMLElement) scan(node);
    }
  }).observe(root instanceof Document ? root.body : root, { childList: true, subtree: true });
}
