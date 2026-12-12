type Scheduler = {
  request: (callback: FrameRequestCallback) => number;
  cancel: (handle: number) => void;
};

// Coalesce input, camera and worker notifications into one frame. Returning true
// keeps camera damping or an active gesture moving; idle views schedule nothing.
export function createRenderLoop(frame: (time: number) => boolean, scheduler: Scheduler = {
  request: callback => requestAnimationFrame(callback), cancel: handle => cancelAnimationFrame(handle),
}, contextEvents?: EventTarget) {
  let pending: number | null = null, drawing = false, again = false, disposed = false;
  function invalidate() {
    if (disposed) return;
    if (drawing) { again = true; return; }
    if (pending !== null) return;
    pending = scheduler.request(time => {
      pending = null; drawing = true; again = false;
      let continuous = false;
      try { continuous = frame(time); }
      finally { drawing = false; if (continuous || again) invalidate(); }
    });
  }
  // Three rebuilds renderer state on restoration, but does not wake an idle view.
  contextEvents?.addEventListener('webglcontextrestored', invalidate);
  invalidate();
  return {
    invalidate,
    dispose() {
      disposed = true;
      contextEvents?.removeEventListener('webglcontextrestored', invalidate);
      if (pending !== null) scheduler.cancel(pending);
      pending = null;
    },
  };
}
