import { createProjectRecovery, decodeEsperFile, decodeProject, encodeProjectSnapshot, prepareProjectSnapshot, PROJECT_FILE_LIMIT, type ProjectScene, type ProjectExtras } from './project';
import type { CageFile } from './cage-record';

export function createProjectSession(options: {
  capture: () => { scene: ProjectScene; extras: ProjectExtras };
  restore: (document: ReturnType<typeof decodeProject>) => Promise<string | void>;
  /** A cage the cage lab saved, opened (`fileName`, its file's name): the document `restore` takes, a new
   * scene holding that Cage (cage-record.ts). */
  openCage: (file: CageFile, fileName: string) => ReturnType<typeof decodeProject>;
  isBusy: () => boolean; setBusy: (busy: boolean) => void;
  report: (message: string) => void; invalidate: () => void;
  /** A project being opened or a recovery restored: told as it starts, when its text is read, when it is
   * checked and decoded, and when its scene stands (or that it failed). */
  timing?: (step: 'start' | 'read' | 'decoded' | 'opened' | 'failed') => void;
  /** A frame for the page's own state alone (a recovery read or saved: the scene is as it was). Without one, `invalidate`. */
  refresh?: () => void;
}) {
  const refresh = () => (options.refresh ?? options.invalidate)();
  const recovery = createProjectRecovery();
  const save = document.querySelector<HTMLButtonElement>('#save-project')!;
  const open = document.querySelector<HTMLButtonElement>('#open-project')!;
  const file = document.querySelector<HTMLInputElement>('#project-file')!;
  const restore = document.querySelector<HTMLButtonElement>('#restore-project-recovery')!;
  // Earlier autosaved versions, newest first (optional element).
  const versions = document.querySelector<HTMLSelectElement>('#project-versions');
  let timer: number | undefined, version = 0, loading = 0, applying = false, disposed = false;
  let recoveryPending = false;
  // Whether the recovery kept is this session's scene: it has saved one, or opened a project, the recovery
  // or an earlier version (whose scene it then saves). Until then the recovery is the one an earlier visit
  // left, there for Restore (scheduleSettingRecovery). Never in a browser with no IndexedDB at all, where
  // none is kept.
  let ownRecovery = false;
  // The latest recovery: its text, or a Blob of it when it is long (read when restored).
  let recovered: string | Blob | null = null;
  save.disabled = open.disabled = false;
  restore.setAttribute('aria-busy', 'false');
  const ready = recovery.load().then(text => { if (!disposed) { recovered = text; restore.hidden = !text; refresh(); } })
    .catch(() => { /* File saving remains available without browser storage. */ });
  async function listVersions() {
    if (!versions) return;
    let times: number[] = [];
    try { times = await recovery.versions(); } catch { /* No browser storage: nothing to list. */ }
    if (disposed) return;
    const label = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    versions.replaceChildren(new Option('Earlier versions…', ''), ...times.map(time => new Option(`Restore ${label(time)}`, String(time))));
    versions.value = ''; versions.hidden = !times.length;
  }
  void ready.then(listVersions);
  const capture = () => { const snapshot = options.capture(); return encodeProjectSnapshot(snapshot.scene, snapshot.extras); };
  function recoveryBusy(pending: boolean) {
    recoveryPending = pending;
    restore.setAttribute('aria-busy', String(pending)); restore.disabled = pending || options.isBusy();
  }
  let flush: (() => void) | null = null, persistence = false;
  // A pause while a large sculpt's megabytes are written out ahead of its
  // snapshot (prepareProjectSnapshot): until the next timer, or until the
  // page is left, when the rest is written at once (`hidden`).
  let resume: (() => void) | null = null;
  const pause = () => new Promise<void>(resolve => {
    if (document.visibilityState === 'hidden') resolve(); else { resume = resolve; window.setTimeout(resolve); }
  });
  function scheduleRecovery() {
    if (applying || disposed) return;
    const scheduled = ++version;
    clearTimeout(timer); recoveryBusy(true);
    const run = async () => {
      flush = null;
      try {
        await ready;
        if (scheduled !== version || disposed) return;
        // Never capture a partial drag or an in-progress import/export.
        if (options.isBusy()) { scheduleRecovery(); return; }
        // A large sculpt's megabytes are written out ahead, a slice at a
        // time with frames in between, the first time it is saved. An edit
        // made meanwhile saves its own.
        const snapshot = options.capture();
        await prepareProjectSnapshot(snapshot.scene, pause);
        if (scheduled !== version || disposed) return;
        const text = encodeProjectSnapshot(snapshot.scene, snapshot.extras); await recovery.save(text);
        ownRecovery = true;
        if (scheduled === version && !disposed) { recovered = text; restore.hidden = false; void listVersions(); }
        // Ask once that the browser not evict saved work under storage pressure.
        if (!persistence) { persistence = true; void globalThis.navigator?.storage?.persist?.().catch(() => {}); }
      } catch (error) {
        if (scheduled === version && !disposed) options.report(`Recovery could not be saved. Use Save project: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        if (scheduled === version && !disposed) { recoveryBusy(false); refresh(); }
      }
    };
    flush = () => { clearTimeout(timer); void run(); };
    timer = window.setTimeout(run, 600);
  }
  // A change of a setting the project keeps that no edit records (main.ts: the mesh detail):
  // saved as an edit is once the recovery is this session's own, or while a save waits (it may have read the
  // scene before the change). Before then, after a reload with Restore offered, it would save the start-up
  // scene over the earlier visit's work.
  function scheduleSettingRecovery() { if (ownRecovery || recoveryPending) scheduleRecovery(); }
  // Leaving the page (closing the tab, switching away) saves a pending edit now
  // rather than after the usual delay, which a closing tab may not wait for.
  const hidden = () => { if (document.visibilityState === 'hidden') { resume?.(); flush?.(); } };
  document.addEventListener?.('visibilitychange', hidden);
  // A file's bytes as they are: the decoder takes them so, and a 31 MB file read as text first took 0.07 s to
  // become a string and 0.1 s to become bytes again. (A browser whose files have no arrayBuffer reads the text.)
  const bytesOf = (blob: Blob): Promise<string | Uint8Array> => typeof blob.arrayBuffer === 'function'
    ? blob.arrayBuffer().then(buffer => new Uint8Array(buffer)) : blob.text();
  // (`read`: the project's text, or its file's bytes; `fileName`, a file's name, for a cage the lab saved.)
  async function load(read: () => string | Uint8Array | Promise<string | Uint8Array>, description: string, fileName = '') {
    if (disposed || applying || options.isBusy()) return;
    const request = ++loading, current = () => !disposed && request === loading;
    const resumeRecovery = recoveryPending;
    let succeeded = false, restoreStarted = false;
    applying = true;
    ++version; clearTimeout(timer); recoveryBusy(false);
    options.setBusy(true);
    try {
      options.timing?.('start');
      const text = await read();
      if (!current()) return;
      options.timing?.('read');
      // Finish validation before touching the current scene. (A cage file is checked whole as well.)
      const file = decodeEsperFile(text), document = 'project' in file ? file.project : options.openCage(file.cageFile, fileName);
      options.timing?.('decoded');
      restoreStarted = true;
      const warning = await options.restore(document);
      if (!current()) return;
      succeeded = true;
      // (In a browser with no IndexedDB at all nothing can be saved: a change of settings alone would only say
      // so again. Where IndexedDB is there but will not open, as in Chrome with site data blocked, the recovery
      // is this session's own as before: an open that fails can succeed later, as one blocked by another
      // Esper window does.)
      if (recovery.available) ownRecovery = true;
      options.timing?.('opened');
      options.report(warning ? `${description} · ${warning}` : description);
    } catch (error) { if (current()) { options.timing?.('failed'); options.report(`Unable to open project: ${error instanceof Error ? error.message : String(error)}`); } }
    finally {
      if (current()) {
        applying = false; options.setBusy(false);
        // A failed file must not invent an autosave, but prior committed edits
        // still need their interrupted save if restoration never touched them.
        if (succeeded || resumeRecovery && !restoreStarted) scheduleRecovery();
        options.invalidate();
      }
    }
  }
  save.onclick = () => {
    if (disposed || options.isBusy()) return;
    try {
      const url = URL.createObjectURL(new Blob([capture()], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = 'esper.esper';
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      options.report('Saved editable project · esper.esper');
    } catch (error) { options.report(`Unable to save project: ${error instanceof Error ? error.message : String(error)}`); }
  };
  open.onclick = () => { if (!disposed && !options.isBusy()) file.click(); };
  file.onchange = async () => {
    const selected = file.files?.[0]; if (!selected) return;
    try {
      await load(() => {
        if (selected.size > PROJECT_FILE_LIMIT) throw new Error('Project exceeds the 256 MB file limit.');
        return bytesOf(selected);
      }, `Opened ${selected.name}`, selected.name);
    } finally { file.value = ''; }
  };
  restore.onclick = () => {
    const kept = recovered;
    // (The recovery as it is stored now: another tab may have saved its own work over the one read or saved
    // here. That one, if none can be read.)
    if (kept) void load(async () => {
      const latest = await recovery.load().catch(() => null) ?? kept;
      return typeof latest === 'string' ? latest : bytesOf(latest);
    }, 'Restored the latest browser recovery');
  };
  if (versions) versions.onchange = () => {
    const time = Number(versions.value), label = versions.selectedOptions[0]?.textContent?.replace(/^Restore /, '') ?? '';
    versions.value = '';
    if (!time) return;
    void load(async () => {
      const text = await recovery.version(time);
      if (text === null) throw new Error('That version is no longer in browser storage.');
      return text;
    }, `Restored the version from ${label}`);
  };
  return { scheduleRecovery, scheduleSettingRecovery,
    syncBusy() {
      save.disabled = open.disabled = options.isBusy(); restore.disabled = recoveryPending || options.isBusy();
      if (versions) versions.disabled = options.isBusy();
    },
    dispose() {
      if (disposed) return;
      disposed = true; ++loading; ++version; clearTimeout(timer); flush = null;
      document.removeEventListener?.('visibilitychange', hidden);
      if (applying) { applying = false; options.setBusy(false); }
      recovery.close();
    } };
}
