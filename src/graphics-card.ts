// What the browser says it draws with.

type Context = Pick<WebGLRenderingContext, 'getExtension' | 'getParameter' | 'RENDERER'>;

/** The graphics card's name as the browser tells it, wrapped as it comes: "ANGLE (Intel, Mesa Intel(R) Iris(R) Xe Graphics …, OpenGL 4.6)". */
export function cardName(gl: Context): string {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
}

/** Whether the browser draws without a graphics card, on the processor: by the names of what does (Chrome's SwiftShader,
 * Mesa's llvmpipe, Windows' Basic Render Driver). One that does not say is taken to have a card. */
export function drawsInSoftware(gl: Context): boolean {
  try { return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(cardName(gl)); } catch { return false; }
}
