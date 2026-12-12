// CHROME_BIN selects Chromium. REQUIRE_ORBIT_GPU=1 requires a physical GPU.
// SOFTWARE_ORBIT=1 exercises the software-renderer fallback with SwiftShader.
// PORTABLE_ORBIT=1 exercises the non-SIMD WebAssembly build.
const assert=require('node:assert/strict');
const {join}=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');

(async()=>{
  const software=process.env.SOFTWARE_ORBIT==='1';
  const browser=await chromium.launch({
    executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true,
    args:software?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:['--enable-gpu'],
  });
  try{
    const page=await browser.newPage({viewport:{width:1000,height:700}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(join(__dirname,'index.html')).href);
    await page.waitForFunction(()=>document.querySelector('#cells').textContent==='9 cells');
    const result=await page.evaluate(async ({software,portable})=>{
      // Independent instance keeps the editor and its ongoing refinements intact.
      const source=document.querySelector(portable?'#kernel-portable':'#kernel');
      const bytes=Uint8Array.from(atob(source.textContent),c=>c.charCodeAt(0));
      const wasm=(await WebAssembly.instantiate(bytes)).instance.exports;
      const getContext=HTMLCanvasElement.prototype.getContext;
      let gl;
      HTMLCanvasElement.prototype.getContext=function(type,...params){
        const ctx=getContext.call(this,type,...params);if(type==='webgl2')gl=ctx;return ctx;
      };
      let gpu;
      try{gpu=OrbitRenderer.create(wasm);}finally{HTMLCanvasElement.prototype.getContext=getContext;}
      const supported=!!gpu;
      const info=gl&&!gl.isContextLost()&&gl.getExtension('WEBGL_debug_renderer_info');
      const device=info?gl.getParameter(info.UNMASKED_RENDERER_WEBGL):'CPU fallback';
      let version=0;
      function prepare(model){
        const packed=Cage.pack(model),sampled=Subdivision.samples(packed);
        const ptr=wasm.input_ptr(sampled.data.length);
        new Float32Array(wasm.memory.buffer,ptr,sampled.data.length).set(sampled.data);
        wasm.prepare(sampled.triangles,packed.contacts.length,model.blend);
        version++;
      }
      const defaultView={yaw:.37,pitch:.24,span:3.6,target:[-.1,.2,0]};
      prepare(Cage.curl());
      function cpu(view,w,h){
        return wasm.render_preview(w,h,view.yaw,view.pitch,view.span,...view.target);
      }
      if(!supported||software){
        const ptr=cpu(defaultView,137,91);
        const alpha=new Uint8Array(wasm.memory.buffer,ptr,137*91*4).filter((v,i)=>i%4===3&&v===255).length;
        return {supported,device,alpha};
      }
      const observations=[];let volumeUpdates=0,targetAllocations=0;
      const allocate=gl.texImage2D.bind(gl);
      gl.texImage2D=(...args)=>{if(args[8]===null)targetAllocations++;return allocate(...args);};
      const update=gl.texSubImage3D.bind(gl);
      gl.texSubImage3D=(...args)=>{volumeUpdates++;return update(...args);};
      function compare(view,w,h,material,angle){
        wasm.set_material(material);wasm.set_light_angle(angle);
        const length=w*h,ptr=cpu(view,w,h);
        const colors=new Uint8Array(wasm.memory.buffer,ptr,4*length).slice();
        const depths=new Float32Array(wasm.memory.buffer,wasm.depth_ptr(),length).slice();
        const rendered=gpu.render(view,w,h,version,material);
        if(!rendered)throw Error('GPU preview failed');
        const result=new Uint8Array(wasm.memory.buffer,rendered,4*length);
        const gpuDepth=new Float32Array(wasm.memory.buffer,wasm.depth_ptr(),length);
        let visible=0,hitMismatch=0,alphaError=0,rgbError=0,depthError=0;
        for(let i=0;i<length;i++){
          const a=colors[4*i+3],b=result[4*i+3];
          alphaError+=Math.abs(a-b);
          if(Number.isFinite(depths[i])!==Number.isFinite(gpuDepth[i]))hitMismatch++;
          if(!a&&!b)continue;
          visible++;
          if(Number.isFinite(depths[i])&&Number.isFinite(gpuDepth[i])){
            depthError=Math.max(depthError,Math.abs(depths[i]-gpuDepth[i]));
            for(let c=0;c<3;c++)rgbError+=Math.abs(colors[i*4+c]-result[i*4+c]);
          }
        }
        observations.push({visible,hitMismatch,alpha:alphaError/visible,rgb:rgbError/(3*visible),depthPixels:depthError*h/view.span});
      }
      for(const [material,angle] of [[0,0],[1,15],[2,72],[3,35],[3,-20]]){
        compare(defaultView,349,217,material,angle);
      }
      compare(defaultView,305,210,1,0);
      const allocated=targetAllocations;
      for(const [w,h] of [[310,214],[318,219],[305,210]])compare(defaultView,w,h,1,0);
      if(targetAllocations!==allocated)throw Error('Nearby preview sizes reallocated the GPU targets');
      compare({yaw:1.47,pitch:-.41,span:1.55,target:[.25,.33,0]},267,319,3,20);
      const box=Cage.box(),face=Cage.topology(box).surface.find(f=>f.fi===5);
      face.ids.forEach((a,i)=>box.creases[Cage.key([a,face.ids[(i+1)%4]])]=1);
      prepare(box);
      compare({yaw:1.13,pitch:.42,span:2.1,target:[0,0,0]},393,211,2,-23);
      const crossing=Cage.curl(),tip=Cage.topology(crossing).surface.find(f=>f.ci===8&&f.fi===5);
      const n=Cage.normal(tip.ids.map(i=>crossing.verts[i]));
      for(const i of tip.ids)crossing.verts[i]=Cage.add(crossing.verts[i],n,1.35);
      crossing.blend=0;prepare(crossing);compare(defaultView,287,209,1,18);
      const updatesBefore=volumeUpdates;
      crossing.blend=.4;prepare(crossing);compare(defaultView,287,209,1,18);
      if(volumeUpdates!==updatesBefore+2)throw Error('An edit on the same lattice should reuse both volume textures.');
      const loss=gl.getExtension('WEBGL_lose_context');
      if(!loss)throw Error('Cannot exercise context loss');
      const lost=new Promise(resolve=>gl.canvas.addEventListener('webglcontextlost',resolve,{once:true}));
      loss.loseContext();await lost;
      const lostReturnsZero=gpu.render(defaultView,201,143,version,0)===0;
      const fallback=cpu(defaultView,201,143)>0;
      const restored=new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(Error('Timed out restoring WebGL')),7000);
        gl.canvas.addEventListener('webglcontextrestored',()=>{clearTimeout(timeout);resolve();},{once:true});
      });
      // Chrome evaluates the loss event's preventDefault after its handlers
      // finish. Request restoration in a subsequent task.
      await new Promise(resolve=>setTimeout(resolve,0));
      loss.restoreContext();await restored;
      compare(defaultView,201,143,0,0);
      return {supported,device,observations,lostReturnsZero,fallback};
    },{software,portable:process.env.PORTABLE_ORBIT==='1'});
    assert.deepEqual(errors,[]);
    if(!result.supported||software){
      assert.equal(result.supported,false,'software renderer must use the CPU');
      assert.ok(result.alpha>500,'CPU fallback must render a visible solid');
      assert.notEqual(process.env.REQUIRE_ORBIT_GPU,'1','hardware parity needs an accelerated WebGL2 device');
      console.log('CPU orbit fallback passed. Hardware parity skipped.');return;
    }
    assert.ok(result.lostReturnsZero&&result.fallback,'CPU preview stays available through context loss');
    for(const shot of result.observations){
      assert.ok(shot.visible>1000,'visible comparison fixture');
      assert.ok(shot.hitMismatch<=1,'center-ray hits agree');
      assert.ok(shot.alpha<.05&&shot.rgb<.05,'color and silhouette track the CPU preview');
      assert.ok(shot.depthPixels<.3,'GPU center depths land within a fraction of a projected pixel');
    }
    console.log('WebGL orbit, material, depth, context loss and recovery passed on '+result.device);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
