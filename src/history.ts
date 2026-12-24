export type HistoryMemory = { bytes: number; resources?: ReadonlyMap<object, number> };

// Count snapshot metadata and shared immutable buffers separately. Interleaved
// attributes and linked copies may reference the same ArrayBuffer many times.
export function estimateHistoryMemory(state: unknown): HistoryMemory {
  const resources = new Map<object, number>(), seen = new Set<object>();
  let bytes = 0;
  function visit(value: unknown) {
    if (typeof value === 'string') { bytes += value.length * 2; return; }
    if (typeof value === 'number') { bytes += 8; return; }
    if (typeof value === 'boolean') { bytes += 4; return; }
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (ArrayBuffer.isView(value)) {
      resources.set(value.buffer, value.buffer.byteLength); return;
    }
    if (value instanceof ArrayBuffer) { resources.set(value, value.byteLength); return; }
    bytes += 32;
    const object = value as Record<string, unknown>;
    if (object.isBufferGeometry) {
      // Renderer listeners are not document data and can reference a whole GPU
      // context. CPU attributes are enough to account for immutable geometry.
      visit(object.attributes); visit(object.index); visit(object.morphAttributes);
      return;
    }
    for (const key of Object.keys(object)) { bytes += key.length * 2; visit(object[key]); }
  }
  visit(state);
  return { bytes, resources };
}

// Store completed edits, not every pointer movement. Keep CPU source arrays for
// undo; resource disposal belongs to the live scene, not the history snapshots.
export function createHistory<T>(capture: () => T, restore: (state: T) => void, key: (state: T) => string,
  measure: (state: T) => HistoryMemory | number = estimateHistoryMemory) {
  type Entry = { state: T; key: string; bytes: number; resources: ReadonlyMap<object, number>; resourceBytes: number };
  const entry = (state: T): Entry => {
    const fingerprint = key(state), measured = measure(state);
    const memory = typeof measured === 'number' ? { bytes: measured } : measured;
    const resources = new Map<object, number>();
    for (const [resource, size] of memory.resources ?? []) {
      if (Number.isFinite(size) && size > 0) resources.set(resource, size);
    }
    return { state, key: fingerprint, bytes: (Number.isFinite(memory.bytes) ? Math.max(0, memory.bytes) : 0) + fingerprint.length * 2,
      resources, resourceBytes: [...resources.values()].reduce((sum, size) => sum + size, 0) };
  };
  let current = entry(capture()), before: Entry | undefined;
  // (Room for a deleted mesh of the most triangles an import takes: two
  // million, 137 MiB of positions and normals.)
  let editing = false, limit = 100, memoryLimit = 192 * 1024 * 1024;
  const undo: Entry[] = [], redo: Entry[] = [];
  // Undo entries trimmed from the oldest end, ever: a mark (below) counts from
  // the first edit, so it still finds its state after a trim.
  let trimmed = 0;
  const buffers = new Map<object, { count: number; bytes: number }>();
  let retainedBytes = 0;
  function retain(value: Entry) {
    retainedBytes += value.bytes;
    for (const [resource, size] of value.resources) {
      const existing = buffers.get(resource);
      if (existing) existing.count++;
      else { buffers.set(resource, { count: 1, bytes: size }); retainedBytes += size; }
    }
  }
  function release(value: Entry) {
    retainedBytes -= value.bytes;
    for (const resource of value.resources.keys()) {
      const existing = buffers.get(resource)!;
      if (--existing.count === 0) { retainedBytes -= existing.bytes; buffers.delete(resource); }
    }
  }
  retain(current);
  // Buffers required by the current scene are not extra undo memory. A large
  // imported mesh can therefore retain many inexpensive transform snapshots.
  const memoryBytes = () => Math.max(0, retainedBytes - current.bytes - current.resourceBytes);
  const discard = (states: Entry[]) => { for (const state of states) release(state); states.length = 0; };
  function trim() {
    while (undo.length > limit) { release(undo.shift()!); trimmed++; }
    while (redo.length > limit) release(redo.shift()!);
    while (memoryBytes() > memoryLimit && (undo.length || redo.length)) {
      if (undo.length) { release(undo.shift()!); trimmed++; } else release(redo.shift()!);
    }
  }
  return {
    get limit() { return limit; },
    get memoryBytes() { return memoryBytes(); },
    get memoryLimitBytes() { return memoryLimit; },
    get canUndo() { return undo.length > 0; },
    /** Whether an edit is open (`begin` without its `commit`): anything done now would join its undo step. */
    get editing() { return editing; },
    get canRedo() { return redo.length > 0; },
    setLimit(value: number) {
      if (!Number.isFinite(value)) return;
      limit = Math.max(0, Math.min(1000, Math.round(value))); trim();
    },
    setMemoryLimitMB(value: number) {
      if (!Number.isFinite(value)) return;
      memoryLimit = Math.max(0, Math.min(2048, value)) * 1024 * 1024; trim();
    },
    clear() {
      // Past every mark taken so far, so none can find a state after this.
      trimmed += undo.length + 1;
      discard(undo); discard(redo); release(current);
      current = entry(capture()); retain(current); before = undefined; editing = false;
    },
    begin() { if (!editing) { before = entry(capture()); editing = true; } },
    commit() {
      if (!editing) return;
      const next = entry(capture());
      if (before!.key !== next.key) {
        if (limit) { undo.push(before!); retain(before!); } else trimmed++;
        discard(redo);
      }
      release(current); current = next; retain(current);
      before = undefined; editing = false; trim();
    },
    /** Where history stands now, for rollback. */
    mark(): number { return trimmed + undo.length; },
    /**
     * Back to the state a mark was taken at, as if the edits since were never
     * made: they leave nothing to redo. False, changing nothing, while an edit
     * is open, after an undo past the mark, or once trimming has dropped it.
     * `back`: how the scene goes back to that state (the whole of it, as an undo does, unless given).
     */
    rollback(mark: number, back: (state: T) => void = restore): boolean {
      const index = mark - trimmed;
      if (editing || index < 0 || index > undo.length) return false;
      if (index === undo.length) return true;
      while (undo.length > index + 1) release(undo.pop()!);
      release(current); current = undo.pop()!;
      discard(redo); before = undefined; back(current.state); return true;
    },
    undo() {
      if (!undo.length) return;
      const previous = undo.pop()!; redo.push(current); current = previous;
      before = undefined; editing = false; trim(); restore(current.state);
    },
    redo() {
      if (!redo.length) return;
      const next = redo.pop()!; undo.push(current); current = next;
      before = undefined; editing = false; trim(); restore(current.state);
    },
  };
}
