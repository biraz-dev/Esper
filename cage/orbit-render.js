// Hardware WebGL2 preview of the prepared SDF. The canvas stays offscreen.
// Its first readback row is deliberately the top row of the editor's image.
const OrbitRenderer=(()=>{
  const vertexSource=`#version 300 es
    void main(){
      vec2 corner=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
      gl_Position=vec4(corner*2.-1.,0.,1.);
    }`;
  const fragmentSource=`#version 300 es
    precision highp float;
    precision highp int;
    precision highp sampler2D;
    precision highp sampler3D;
    precision highp isampler3D;
    uniform sampler3D fieldTex;
    uniform isampler3D normalTex;
    uniform sampler2D rangeTex,lightTex;
    uniform ivec3 lastCell;
    uniform vec3 ray[4],viewAxis[3];
    uniform vec2 size,rotation;
    uniform float spacing,worldPixel,epsilon;
    uniform int tileSize;
    layout(location=0) out vec4 color;
    layout(location=1) out vec4 depth;

    // Hardware linear filtering can quantize the coordinate within a voxel.
    // Explicit interpolation keeps the SDF hit test at float32 precision.
    float xLine(ivec3 i,float t){
      float a=texelFetch(fieldTex,i,0).r;
      return a+(texelFetchOffset(fieldTex,i,0,ivec3(1,0,0)).r-a)*t;
    }
    float field(vec3 q){
      ivec3 i=clamp(ivec3(q),ivec3(0),lastCell);
      vec3 t=clamp(q-vec3(i),0.,1.);
      float a=xLine(i,t.x),b=xLine(i+ivec3(0,1,0),t.x);
      float c=xLine(i+ivec3(0,0,1),t.x),d=xLine(i+ivec3(0,1,1),t.x);
      a+=(b-a)*t.y; c+=(d-c)*t.y;
      return a+(c-a)*t.z;
    }
    vec4 normalAt(ivec3 i){
      ivec4 sampleN=texelFetch(normalTex,i,0);
      return vec4(sampleN.xyz,sampleN.w&4095);
    }
    vec4 lighting(vec3 q){
      ivec3 i=clamp(ivec3(q),ivec3(0),lastCell);
      vec3 t=clamp(q-vec3(i),0.,1.);
      vec4 sum=vec4(0.);
      for(int z=0;z<2;z++)for(int y=0;y<2;y++){
        ivec3 k=i+ivec3(0,y,z);
        vec4 a=normalAt(k),b=normalAt(k+ivec3(1,0,0));
        float weight=(z==0?1.-t.z:t.z)*(y==0?1.-t.y:t.y);
        sum+=(a+(b-a)*t.x)*weight;
      }
      return vec4(sum.xyz/max(length(sum.xyz),1e-9),sum.w/4095.);
    }
    vec3 material(vec3 normal){
      vec3 n=vec3(dot(normal,viewAxis[0]),dot(normal,viewAxis[1]),dot(normal,viewAxis[2]));
      vec2 rotated=vec2(dot(n.xy,rotation),dot(n.xy,vec2(-rotation.y,rotation.x)));
      int last=textureSize(lightTex,0).x-1;
      if(textureSize(lightTex,0).y==1){
        float q=(clamp(2.*rotated.x*max(n.z,0.),-1.,1.)+1.)*(.5*float(last));
        int i=min(int(q),last-1);
        vec3 a=texelFetch(lightTex,ivec2(i,0),0).rgb,b=texelFetch(lightTex,ivec2(i+1,0),0).rgb;
        return a+(b-a)*(q-float(i));
      }
      vec2 q=(rotated*inversesqrt(1.+max(0.,n.z))+1.)*(.5*float(last));
      ivec2 i=clamp(ivec2(q),ivec2(0),ivec2(last-1));
      vec2 t=q-vec2(i);
      vec3 a=texelFetch(lightTex,i,0).rgb,b=texelFetchOffset(lightTex,i,0,ivec2(1,0)).rgb;
      vec3 c=texelFetchOffset(lightTex,i,0,ivec2(0,1)).rgb,d=texelFetchOffset(lightTex,i,0,ivec2(1,1)).rgb;
      a+=(b-a)*t.x; c+=(d-c)*t.x;
      return a+(c-a)*t.y;
    }
    // Two guaranteed RGBA8 render targets also work without float framebuffer
    // extensions. The second carries the little-endian bytes of an f32.
    vec4 packedDepth(uint bits){
      return vec4(uvec4(bits,bits>>8,bits>>16,bits>>24)&255u)/255.;
    }
    const float noise[16]=float[](0.,.5,.125,.625,.75,.25,.875,.375,.1875,.6875,.0625,.5625,.9375,.4375,.8125,.3125);
    void main(){
      ivec2 pixel=ivec2(gl_FragCoord.xy);
      vec2 interval=texelFetch(rangeTex,pixel/tileSize,0).xy;
      color=vec4(0.);depth=packedDepth(0xff800000u);
      if(interval.x>interval.y)return;
      vec2 offset=gl_FragCoord.xy-size*.5;
      vec3 origin=ray[0]+ray[2]*offset.y+ray[1]*offset.x;
      float t=interval.x,closest=uintBitsToFloat(0x7f7fffffu);
      for(int step=0;step<128;step++){
        if(t>interval.y)break;
        vec3 q=origin+ray[3]*t;
        float d=field(q);
        if(d<epsilon){
          vec4 lit=lighting(q);
          vec3 rgb=material(lit.xyz)*(1.-.48*lit.w);
          color=vec4(floor(rgb+noise[(pixel.y%4)*4+pixel.x%4])/255.,1.);
          depth=packedDepth(floatBitsToUint(-t));
          return;
        }
        closest=min(closest,d);
        t+=d*(d<spacing*1.5?.88:.565);
      }
      if(closest<worldPixel*1.9){
        float miss=round(clamp((closest-epsilon)*128./worldPixel,0.,255.));
        color=vec4(miss,0.,0.,1.)/255.;
      }
    }`;

  function pipeline(gl,wasm){
    const program=gl.createProgram();
    for(const [type,source] of [[gl.VERTEX_SHADER,vertexSource],[gl.FRAGMENT_SHADER,fragmentSource]]){
      const shader=gl.createShader(type);
      gl.shaderSource(shader,source);gl.compileShader(shader);gl.attachShader(program,shader);gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);gl.disable(gl.DITHER);gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
    const uniforms=['fieldTex','normalTex','rangeTex','lightTex','lastCell','ray[0]','viewAxis[0]','size','rotation','spacing','worldPixel','epsilon','tileSize'];
    const location=Object.fromEntries(uniforms.map(k=>[k,gl.getUniformLocation(program,k)]));
    const tile=wasm.orbit_tile_size();
    gl.uniform1i(location.tileSize,tile);

    const fb=gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
    function texture(unit,target){
      const tex=gl.createTexture();
      gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(target,tex);
      gl.texParameteri(target,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(target,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.texParameteri(target,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(target,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      if(target===gl.TEXTURE_3D)gl.texParameteri(target,gl.TEXTURE_WRAP_R,gl.CLAMP_TO_EDGE);
      return tex;
    }
    for(const [i,name] of ['fieldTex','normalTex','rangeTex','lightTex'].entries()){
      texture(i,i<2?gl.TEXTURE_3D:gl.TEXTURE_2D);gl.uniform1i(location[name],i);
    }
    const outputs=[texture(4,gl.TEXTURE_2D),texture(5,gl.TEXTURE_2D)];
    for(const [i,tex] of outputs.entries())gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0+i,gl.TEXTURE_2D,tex,0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1]);
    const maxDimension=gl.getParameter(gl.MAX_3D_TEXTURE_SIZE);
    let fieldVersion=-1,material=-1,textureWidth=0,textureHeight=0,fieldDims=[];
    function uploadVolume(unit,dims,internal,format,type,data,reuse){
      gl.activeTexture(gl.TEXTURE0+unit);
      if(reuse)gl.texSubImage3D(gl.TEXTURE_3D,0,0,0,0,...dims,format,type,data);
      else gl.texImage3D(gl.TEXTURE_3D,0,internal,...dims,0,format,type,data);
    }
    return function render(view,w,h,version,materialId){
      if(version!==fieldVersion){
        const dims=[0,1,2].map(i=>wasm.grid_size(i));
        if(dims.some(d=>d<2||d>maxDimension))return 0;
        const count=dims[0]*dims[1]*dims[2];
        const reuse=dims.every((n,i)=>n===fieldDims[i]);
        const distances=new Float32Array(wasm.memory.buffer,wasm.orbit_distances(),count);
        const normals=new Int16Array(wasm.memory.buffer,wasm.orbit_normals(),4*count);
        uploadVolume(0,dims,gl.R32F,gl.RED,gl.FLOAT,distances,reuse);
        uploadVolume(1,dims,gl.RGBA16I,gl.RGBA_INTEGER,gl.SHORT,normals,reuse);
        fieldDims=dims;
        gl.uniform3iv(location.lastCell,dims.map(d=>d-2));
        fieldVersion=version;
      }
      if(material!==materialId){
        gl.activeTexture(gl.TEXTURE3);
        const width=wasm.orbit_lighting_size(),height=materialId===3?1:width;
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB32F,width,height,0,gl.RGB,gl.FLOAT,new Float32Array(wasm.memory.buffer,wasm.orbit_lighting(),width*height*3));
        material=materialId;
      }
      const cols=Math.ceil(w/tile),rows=Math.ceil(h/tile);
      // Interactive resolution drifts with frame time. Reuse the render
      // targets across nearby sizes while drawing and reading only the view.
      const tw=Math.ceil(w/64)*64,th=Math.ceil(h/64)*64;
      if(textureWidth!==tw||textureHeight!==th){
        gl.activeTexture(gl.TEXTURE2);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RG32F,Math.ceil(tw/tile),Math.ceil(th/tile),0,gl.RG,gl.FLOAT,null);
        for(let i=0;i<2;i++){
          gl.activeTexture(gl.TEXTURE0+4+i);
          gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,tw,th,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
        }
        if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw new Error('Incomplete orbit framebuffer');
        textureWidth=tw;textureHeight=th;
      }
      gl.viewport(0,0,w,h);gl.uniform2f(location.size,w,h);
      const ranges=wasm.orbit_ranges(w,h,view.yaw,view.pitch,view.span,...(view.fieldTarget||view.target));
      gl.activeTexture(gl.TEXTURE2);
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,cols,rows,gl.RG,gl.FLOAT,new Float32Array(wasm.memory.buffer,ranges,cols*rows*2));
      const params=new Float32Array(wasm.memory.buffer,wasm.orbit_parameters(),27);
      gl.uniform3fv(location['ray[0]'],params,0,12);gl.uniform3fv(location['viewAxis[0]'],params,12,9);
      gl.uniform2f(location.rotation,params[21],params[22]);gl.uniform1f(location.spacing,params[23]);
      gl.uniform1f(location.worldPixel,params[24]);gl.uniform1f(location.epsilon,params[25]);
      gl.drawArrays(gl.TRIANGLES,0,3);
      const ptr=wasm.orbit_pixels();
      for(const [i,address] of [ptr,wasm.depth_ptr()].entries()){
        gl.readBuffer(gl.COLOR_ATTACHMENT0+i);
        gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(wasm.memory.buffer,address,4*w*h));
      }
      if(gl.isContextLost())return 0;
      if(gl.getError()!==gl.NO_ERROR)throw new Error('Orbit readback failed');
      wasm.orbit_resolve(w,h);
      return ptr;
    };
  }
  function create(wasm){
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=1;
    let gl,render;
    function disable(){
      render=null;
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    }
    try{
      gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false,failIfMajorPerformanceCaveat:true});
      if(!gl)return null;
      const info=gl.getExtension('WEBGL_debug_renderer_info');
      const renderer=info&&gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
      if(!renderer||/swiftshader|llvmpipe|softpipe|software|basic render|lavapipe/i.test(renderer)){
        disable();return null;
      }
      render=pipeline(gl,wasm);
    }catch{disable();return null;}
    canvas.addEventListener('webglcontextlost',event=>{
      if(render)event.preventDefault();
      render=null;
    });
    canvas.addEventListener('webglcontextrestored',()=>{
      try{render=pipeline(gl,wasm);}catch{disable();}
    });
    return {render(view,w,h,version,material){
      if(!render||gl.isContextLost())return 0;
      try{return render(view,w,h,version,material);}catch{disable();return 0;}
    }};
  }
  return {create};
})();
