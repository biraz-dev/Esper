import type * as THREE from 'three';

/**
 * Calls `failed` when a program whose shaders define `marker` fails to
 * compile or link, and reports every other failure to the console as
 * three.js does without a handler. (three.js checks a program the first time
 * it is used, and draws nothing with one that failed.)
 */
export function watchShaderErrors(renderer: THREE.WebGLRenderer, marker: string, failed: (log: string) => void) {
  renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
    const log = [gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment)]
      .map(text => text?.trim()).filter(Boolean).join('\n');
    if (definesMarker(gl.getShaderSource(fragment) ?? '', marker) || definesMarker(gl.getShaderSource(vertex) ?? '', marker)) failed(log);
    else console.error(`THREE.WebGLProgram: Shader Error ${gl.getError()}\n${log}`);
  };
}

/** Whether GLSL source defines `marker` (three.js writes a material's defines as `#define NAME value`). */
export function definesMarker(source: string, marker: string): boolean {
  return new RegExp(`^\\s*#define\\s+${marker}\\b`, 'm').test(source);
}
