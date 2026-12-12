// Renderer construction precedes scene creation, event handlers and recovery I/O.
// Keep this failure boundary here: disabling DOM controls is not sufficient to
// stop commands after the application has started.
export function createStartupRenderer<T>(document: Document, create: () => T): T | null {
  try {
    return create();
  } catch (error) {
    console.error(error);
    const message = 'Unable to start the 3D viewport. WebGL 2 may be unavailable in this browser. Try a browser with WebGL 2 support, then reload. Technical details are in the console.';
    document.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('button, input, select, textarea').forEach(control => {
      control.disabled = true;
    });
    document.querySelector('#status')!.textContent = message;
    document.querySelector('#object-count')!.textContent = 'Scene unavailable';
    document.querySelector('#transform-info')!.textContent = '';
    const notice = document.createElement('p');
    notice.className = 'startup-failure';
    notice.setAttribute('role', 'alert');
    notice.textContent = message;
    document.querySelector('#viewport')!.append(notice);
    return null;
  }
}
