// A small stand-in for the graphics card, for tests that draw with three.js's
// own renderer in Node (image-boards.test.mjs, undo-programs.test.mjs,
// matrix-preview.test.mjs): a WebGL 2 context that answers every call as a
// card that works would, draws nothing, and counts what is on it. So what
// three.js keeps on the card, compiles and lets go is its own doing, as in
// the page. A program whose shaders use a picture (`map`) or shade by a
// matcap (`matcap`) reports that sampler, so three.js puts each such texture
// on the card when it is drawn; no other uniform is reported, and none is set.
//
//   const card = standInCard(), renderer = new THREE.WebGLRenderer({ canvas: card.canvas, context: card.gl });

export function standInCard() {
  // (Each constant asked for by name gets a number of its own, with room after it: TEXTURE0 + 5 is no other's.)
  const numbers = new Map(), names = new Map(), sources = new WeakMap(), shaders = new WeakMap();
  const live = { programs: 0, textures: 0, buffers: 0, vertexArrays: 0 }, linked = [];
  const made = kind => () => { live[kind]++; return {}; }, gone = kind => thing => { if (thing) live[kind]--; };
  const defines = (program, name) => (shaders.get(program) ?? []).some(shader => new RegExp(`^#define ${name}\\b`, 'm').test(sources.get(shader) ?? ''));
  const usesPicture = program => defines(program, 'USE_MAP');
  // (The samplers a program reports: its picture's, its matcap's.)
  const samplers = program => [...(usesPicture(program) ? ['map'] : []), ...(defines(program, 'USE_MATCAP') ? ['matcap'] : [])];
  // (The kind of material a program draws, as three.js writes it into both shaders; whether it shades flat; and
  // whether it blends with what is behind it, which three.js says by leaving OPAQUE out.)
  const kindOf = program => `${(shaders.get(program) ?? []).map(shader => /^#define SHADER_TYPE (\S+)/m.exec(sources.get(shader) ?? '')?.[1]).find(Boolean) ?? 'unnamed'}${
    defines(program, 'FLAT_SHADED') ? ', flat' : ''}${defines(program, 'OPAQUE') ? '' : ', blended'}`;
  const linkedKinds = [];
  const answers = {
    getContextAttributes: () => ({ alpha: true, depth: true, stencil: true, antialias: false, premultipliedAlpha: true, preserveDrawingBuffer: false }),
    getExtension: () => null, getSupportedExtensions: () => [], getError: () => 0, isContextLost: () => false,
    getShaderPrecisionFormat: () => ({ rangeMin: 127, rangeMax: 127, precision: 23 }),
    getParameter: number => {
      const name = names.get(number) ?? '';
      if (name === 'VERSION') return 'WebGL 2.0 (a stand-in)';
      if (name === 'SHADING_LANGUAGE_VERSION') return 'WebGL GLSL ES 3.00 (a stand-in)';
      if (name === 'SCISSOR_BOX' || name === 'VIEWPORT') return new Int32Array([0, 0, 300, 150]);
      return name === 'MAX_TEXTURE_SIZE' || name === 'MAX_CUBE_MAP_TEXTURE_SIZE' ? 4096 : name.startsWith('MAX_') ? 16 : 0;
    },
    createProgram: made('programs'), deleteProgram: gone('programs'), createTexture: made('textures'), deleteTexture: gone('textures'),
    createBuffer: made('buffers'), deleteBuffer: gone('buffers'), createVertexArray: made('vertexArrays'), deleteVertexArray: gone('vertexArrays'),
    shaderSource: (shader, source) => { sources.set(shader, source); },
    attachShader: (program, shader) => { shaders.set(program, [...shaders.get(program) ?? [], shader]); },
    linkProgram: program => { linked.push(usesPicture(program) ? 'picture' : 'plain'); linkedKinds.push(kindOf(program)); },
    getShaderParameter: () => true, getShaderInfoLog: () => '', getProgramInfoLog: () => '',
    getProgramParameter: (program, number) => names.get(number) === 'ACTIVE_UNIFORMS' ? samplers(program).length : names.get(number) === 'ACTIVE_ATTRIBUTES' ? 0 : true,
    // (A sampler2D, by its WebGL number: three.js chooses how a uniform is set by it.)
    getActiveUniform: (program, index) => ({ name: samplers(program)[index], type: 0x8b5e, size: 1 }), getUniformLocation: () => ({}), getAttribLocation: () => -1,
  };
  const gl = new Proxy({}, { get(_, name) {
    if (typeof name !== 'string' || name === 'canvas') return undefined;
    if (/^[A-Z][A-Z0-9_]*$/.test(name)) {
      if (!numbers.has(name)) { const number = 0x10000 + numbers.size * 64; numbers.set(name, number); names.set(number, name); }
      return numbers.get(name);
    }
    return answers[name] ?? (name.startsWith('create') ? () => ({}) : () => undefined);
  } });
  const canvas = { width: 300, height: 150, style: {}, addEventListener() {}, removeEventListener() {}, setAttribute() {}, getContext: () => gl };
  return {
    canvas, gl,
    /** What is on the card now: its programs, textures, buffers and vertex arrays (three.js keeps four small textures of its own). */
    live,
    /** Each shader program linked so far, in turn: `picture` where its shaders draw a picture, else `plain`. */
    linked,
    /** The same programs by the kind of material each draws: "MeshMatcapMaterial"; "MeshMatcapMaterial, flat" where it
     * shades flat; "LineBasicMaterial, blended" where it blends with what is behind it. */
    linkedKinds,
  };
}
