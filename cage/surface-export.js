// An export owns a snapshot and a separate Rust scene. The live kernel can
// keep drawing, picking and applying edits until the file is ready.
const SurfaceExport = (() => {
  async function prepare({kernelBytes, samples, triangles, pairs, blend, junctions}) {
    const wasm = (await WebAssembly.instantiate(kernelBytes, {})).instance.exports;
    const ptr = wasm.input_ptr(samples.length);
    new Float32Array(wasm.memory.buffer, ptr, samples.length).set(samples);
    if(junctions?.length){const out=wasm.junction_input(junctions.length/10);new Float32Array(wasm.memory.buffer,out,junctions.length).set(junctions);}
    wasm.prepare(triangles, pairs ?? (samples.length - triangles * 10) / 2, blend);
    return wasm;
  }
  async function bake(data) {
    const {format, fine, origin=[0,0,0]}=data;
    const wasm=await prepare(data);
    const volume = format==='nrrd';
    const length = wasm.export_in_frame(volume?2:format==='glb'?1:0, fine, ...origin);
    const faces = wasm.obj_faces();
    if (!length || (!volume && !faces)) throw Error('The field contains no exportable surface.');
    const file = new Uint8Array(wasm.memory.buffer, wasm.export_buffer_ptr(), length).slice();
    return {file, faces, dimensions:[0,1,2].map(i=>wasm.grid_size(i))};
  }

  function start(payload) {
    const source = 'const prepare = '+prepare.toString()+'; const bake = ' + bake.toString() + ';' + `
      self.onmessage = async ({data}) => {
        try {
          const result = await bake(data);
          self.postMessage(result, [result.file.buffer]);
        } catch (error) {
          self.postMessage({error: error.message});
        }
      };
    `;
    const url = URL.createObjectURL(new Blob([source], {type:'text/javascript'}));
    let worker, cancel;
    const finished = new Promise((resolve, reject) => {
      worker = new Worker(url);
      worker.onmessage = ({data}) => data.error ? reject(Error(data.error)) : resolve(data);
      worker.onerror = event => reject(Error(event.message || 'Could not start the export worker.'));
      cancel = () => reject(new DOMException('Export canceled.', 'AbortError'));
      worker.postMessage(payload, [payload.samples.buffer]);
    }).finally(() => {
      worker?.terminate();
      URL.revokeObjectURL(url);
    });
    return {finished, cancel: () => cancel?.()};
  }
  return {start,prepare};
})();
