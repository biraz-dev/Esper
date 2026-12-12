// Memos for one synchronous pass over a scene that cannot change meanwhile,
// such as one evaluator update: scene-wide facts (modifier lists, id lookups,
// shape bounds) are worked out once per pass instead of once per group, which
// made a drag update's bookkeeping grow with the square of the scene. Outside
// a pass nothing is kept, so an edit between passes is always seen.

let tables: Map<string, WeakMap<object, unknown>> | null = null;

/** Run a synchronous `pass` with memos; a nested call joins the pass already running. */
export function inUpdatePass<T>(pass: () => T): T {
  if (tables) return pass();
  tables = new Map();
  try { return pass(); } finally { tables = null; }
}

/** `compute()` once per pass for `key` under `name`; outside a pass, every time. */
export function passMemo<V>(name: string, key: object, compute: () => V): V {
  if (!tables) return compute();
  let table = tables.get(name);
  if (!table) tables.set(name, table = new WeakMap());
  if (table.has(key)) return table.get(key) as V;
  const value = compute();
  table.set(key, value);
  return value;
}

/** passMemo for a pair of keys, such as a scene's object list and one of its objects. */
export function passMemo2<V>(name: string, first: object, second: object, compute: () => V): V {
  if (!tables) return compute();
  const inner = passMemo(name, first, () => new WeakMap<object, V>());
  if (inner.has(second)) return inner.get(second)!;
  const value = compute();
  inner.set(second, value);
  return value;
}
