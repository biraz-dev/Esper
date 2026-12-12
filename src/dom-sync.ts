// Writes to the page that change it only when the value differs. Panels sync
// on every frame of a gesture; an unchanged write still costs: text replaces
// its node and invalidates layout, attributes queue mutation records and
// style checks. Reading back is cheap and never forces a layout here.

export function setText(node: Node, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

export function setValue(field: { value: string }, value: string) {
  if (field.value !== value) field.value = value;
}

export function setProperty<T extends object, K extends keyof T>(target: T, key: K, value: T[K]) {
  if (target[key] !== value) target[key] = value;
}

export function setAttribute(element: Element, name: string, value: string) {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/** Whole numbers as `Number.prototype.toLocaleString()` writes them, with
 * the formatter made once (making one per call is most of its cost). */
let wholeNumbers: Intl.NumberFormat | null = null;
export const formatCount = (value: number) => (wholeNumbers ??= new Intl.NumberFormat()).format(value);
