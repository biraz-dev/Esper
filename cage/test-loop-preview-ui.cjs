// Exercise the viewport tool in Chromium. An optional directory receives review images.
const assert=require('node:assert/strict');
const {chordedDrag}=require('./test-support/chorded-drag.cjs');
const fs=require('node:fs/promises'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {chromium}=require('playwright'),{tube}=require('./test-loop-fixtures.cjs');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({viewport:{width:1100,height:760},deviceScaleFactor:2,hasTouch:true}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const cdp=await page.context().newCDPSession(page),view=page.locator('#viewport');
    const key=k=>page.keyboard.press(k),status=()=>page.locator('#status').innerText();
    const output=process.argv[2];if(output)await fs.mkdir(output,{recursive:true});
    await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
    await page.waitForSelector('#element:not(:empty)');
    await page.evaluate(()=>{
      const build=projectSurfaceCage,place=Cage.positionLoop,open=URL.createObjectURL;
      window.transfers=0;window.moves=[];
      projectSurfaceCage=(geo,top,project,frame)=>{
        const chart=build(geo,top,project,frame);window.ref={geo,top,project,frame,chart};return chart;
      };
      Cage.positionLoop=(...args)=>{window.transfers++;return place(...args);};
      URL.createObjectURL=blob=>{window.savedBlob=blob;return open.call(URL,blob);};
      const original=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=function(){if(!this.download)original.call(this);};
      const el=document.querySelector('#viewport'),listen=el.addEventListener;
      el.addEventListener=function(type,fn,options){
        if(type!=='pointermove'||!options?.signal)return listen.call(this,type,fn,options);
        return listen.call(this,type,function(e){
          const start=performance.now();fn.call(this,e);window.moves.push(performance.now()-start);
        },options);
      };
    });
    async function save(){
      await key('Control+s');
      return JSON.parse(await page.evaluate(()=>window.savedBlob.text()));
    }
    let serial=0;
    async function open(doc,name){
      name=name||'Cut study '+(++serial);
      await page.evaluate(()=>window.ref=null);
      await page.locator('#project-input').setInputFiles({name:name+'.esper',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))});
      await page.waitForFunction(name=>document.querySelector('#document-name').textContent===name&&window.ref,name);
      await view.focus();
    }
    async function arm(shortcut='Control+r'){
      await view.focus();await key(shortcut);
      assert.equal(await page.locator('#loop-cut-tool').getAttribute('aria-pressed'),'true');
    }
    // Pick an exposed chart edge with a runway on both sides of its midpoint.
    // Restricted fixtures choose known cell axes, independent of the tool's picker.
    async function seed(requirement='any'){
      const result=await page.evaluate(requirement=>{
        const {geo,top,project,frame,chart}=window.ref;
        const rect=document.querySelector('#viewport').getBoundingClientRect();
        const choices=[];
        for(const edge of top.edges){
          const [a,b]=edge.ids,k=Cage.key(edge.ids),indices=geo.edges.get(k),n=geo.n;
          if(requirement==='long'&&Math.floor(a/4)!==Math.floor(b/4))continue;
          if(requirement==='front'&&(a<8||b<8))continue;
          if(requirement==='inset'&&(a<8||b<8))continue;
          for(let j=2;j<=n-2;j++){
            const p=geo.points[indices[j]];if(!p)continue;
            const [x,y,z]=project(p);
            if(!chart.visible(x,y,z)||Cage.key(chart.pick('edge',x,y)?.item.ids||[])!==k)continue;
            const hit=chart.pick('face',x,y)?.item;
            if(hit&&!edge.ids.every(id=>hit.ids.includes(id)))continue;
            const px=Math.floor(x*frame.cols/frame.width),py=Math.floor(y*frame.rows/frame.height);
            const d=frame.depth[py*frame.cols+px];
            if(!Number.isFinite(d)||Math.abs(z-d)>frame.span*.006)continue;
            const other=[...chart.curves.values()].filter(c=>c.edge!==edge).flatMap(c=>c.segments).reduce((best,s)=>{
              const dx=s.ex-s.x,dy=s.ey-s.y,t=Math.max(0,Math.min(1,((x-s.x)*dx+(y-s.y)*dy)/(dx*dx+dy*dy||1)));
              return Math.min(best,Math.hypot(x-s.x-t*dx,y-s.y-t*dy));
            },1e3);
            if(other<5)continue;
            choices.push({x:x+rect.x,y:y+rect.y,key:k,ids:edge.ids,score:other-.5*Math.abs(j-n/2)});
          }
        }
        return choices.sort((a,b)=>b.score-a.score)[0];
      },requirement);
      assert.ok(result,'exposed '+requirement+' seed');return result;
    }
    const move=s=>page.mouse.move(s.x,s.y),click=s=>page.mouse.click(s.x,s.y);
    const pen=(type,s,down)=>cdp.send('Input.dispatchMouseEvent',{type,x:s.x,y:s.y,pointerType:'pen',
      button:type==='mouseMoved'?'none':'left',buttons:down?1:0,clickCount:type==='mouseMoved'?0:1});
    async function captureGold(){
      return page.evaluate(()=>{
        const c=document.querySelector('#overlay'),d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        const gold=new Uint8Array(c.width*c.height);let total=0;
        for(let i=0;i<gold.length;i++)if(d[4*i]>220&&d[4*i+1]>164&&d[4*i+2]<155&&d[4*i+3]>145){gold[i]=1;total++;}
        const mask=document.createElement('canvas');mask.width=c.width;mask.height=c.height;
        const ctx=mask.getContext('2d');ctx.drawImage(document.querySelector('#solid'),0,0,c.width,c.height);
        const alpha=ctx.getImageData(0,0,c.width,c.height).data;
        let outside=0,worst=0;
        for(let i=0;i<gold.length;i++)if(gold[i]&&alpha[i*4+3]<32){
          outside++;
          let nearest=Infinity;
          for(let j=-8;j<=8;j++)for(let k=-8;k<=8;k++){
            const a=i+j*c.width+k;
            if(alpha[a*4+3]>127)nearest=Math.min(nearest,Math.hypot(k,j));
          }
          worst=Math.max(worst,nearest/(c.width/c.clientWidth));
        }
        window.outlines=(window.outlines||[]).concat({outside,worst});
        window.gold={gold,w:c.width,h:c.height,sx:c.width/c.clientWidth,sy:c.height/c.clientHeight};return total;
      });
    }
    // Compare the rendered preview against all visible segments of the actual
    // inserted edges. A straight chord or an outer-cage overlay fails this.
    async function compareCut(first){
      const result=await page.evaluate(first=>{
        const {chart}=window.ref,{gold,w,h,sx,sy}=window.gold;
        const check=document.createElement('canvas');check.width=w;check.height=h;
        const ctx=check.getContext('2d');ctx.scale(sx,sy);ctx.lineCap='round';ctx.lineWidth=6;ctx.beginPath();
        let count=0,matched=0;
        for(const {edge,segments} of chart.curves.values()){
          if(!edge.ids.every(id=>id>=first))continue;
          for(const {x,y,ex,ey} of segments){
            ctx.moveTo(x,y);ctx.lineTo(ex,ey);
            const steps=Math.max(1,Math.floor(Math.hypot(ex-x,ey-y)/3));
            for(let i=0;i<steps;i++){
              const t=(i+.5)/steps,px=Math.round((x+(ex-x)*t)*sx),py=Math.round((y+(ey-y)*t)*sy);
              if(px<2||py<2||px>w-3||py>h-3)continue;
              let hit=false;
              for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)hit||=gold[(py+dy)*w+px+dx]===1;
              count++;if(hit)matched++;
            }
          }
        }
        ctx.stroke();
        const mask=ctx.getImageData(0,0,w,h).data;
        let all=0,extra=0;
        for(let i=0;i<gold.length;i++)if(gold[i]){all++;if(mask[i*4+3]===0)extra++;}
        return {count,matched,fraction:matched/count,excess:extra/all};
      },first);
      assert.ok(result.count>10&&result.fraction>.91&&result.excess<.025,'preview follows the committed surface '+JSON.stringify(result));
      return result;
    }
    await page.selectOption('#preset','box');
    await page.waitForFunction(()=>window.ref?.geo.vertices.size===8);
    const original=await save(),box=original.model,point=await seed(),cuts=await page.evaluate(()=>window.transfers);
    await move(point);await arm();assert.match(await status(),/1 cell · midpoint cut/);
    assert.ok(await captureGold()>90);assert.equal(await page.evaluate(()=>window.transfers),cuts);
    await chordedDrag(cdp,[point],async()=>assert.equal(await page.locator('#cells').innerText(),'2 cells',
      'the cut commits when the pen tip lifts'));
    const quality=[await compareCut(8)];
    assert.equal(await page.inputValue('#loop-position'),'50');
    await page.locator('#loop-position').fill('36.5');await page.locator('#loop-position').press('Enter');
    const placed=await save();await key('Control+z');const before=await save();
    assert.deepEqual(before.model,original.model);assert.deepEqual(before.selected,original.selected);
    assert.ok(await page.locator('#redo').isEnabled());
    await page.click('[data-tool="g"]');await page.click('#on-surface');await page.click('#cage');
    const hidden=await save();
    await move(point);await arm();
    for(const k of ['g','r','s']){await key(k);assert.ok(await page.locator('#transform-hud').isHidden());}
    await page.click('#view-menu summary');assert.ok(await page.locator('#view-menu').getAttribute('open')!==null);
    await key('Escape');assert.equal(await page.locator('#view-menu').getAttribute('open'),null);
    assert.equal(await page.locator('#loop-cut-tool').getAttribute('aria-pressed'),'true');
    await key('Control+z');assert.deepEqual(await save(),hidden);assert.ok(await page.locator('#redo').isEnabled());
    // A menu that already had keyboard focus also relinquishes it when the tool is armed.
    await page.click('#file-menu summary');await key('Control+r');assert.equal(await page.locator('#file-menu').getAttribute('open'),null);
    await key('Escape');assert.deepEqual(await save(),hidden);
    await move(point);await arm();await page.keyboard.down('Alt');await page.mouse.down();
    await page.mouse.move(point.x+36,point.y+10,{steps:3});await key('Escape');await page.mouse.up();await page.keyboard.up('Alt');
    assert.deepEqual(await save(),hidden,'cancel a temporary orbit and tool together');
    for(const reason of ['esc','blur','lost','right','undo']){
      await move(point);await arm(reason==='esc'?'Meta+r':'Control+r');
      assert.ok(await captureGold()>90,'preview on true surface with cage hidden');
      await page.mouse.down();
      if(reason==='esc')await key('Escape');
      if(reason==='blur')await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
      if(reason==='right')await page.mouse.click(point.x,point.y,{button:'right'});
      if(reason==='lost'){await view.evaluate(el=>el.releasePointerCapture(1));await page.mouse.move(point.x+1,point.y);}
      if(reason==='undo')await key('Control+z');
      await page.mouse.up();
      assert.equal(await page.locator('#loop-cut-tool').getAttribute('aria-pressed'),'false',reason);
      assert.equal(await page.locator('[data-tool="g"]').getAttribute('aria-pressed'),'true',reason);
      assert.deepEqual(await save(),hidden,reason);assert.ok(await page.locator('#redo').isEnabled(),reason);
    }
    await page.click('#redo');assert.deepEqual((await save()).model,placed.model);
    const camera={yaw:0,pitch:0,span:3.4,target:[0,0,0]};
    const layers=[-1.35,1.35].flatMap(z=>box.verts.map(([x,y,p])=>[x,y,p+z]));
    const overlap={...original,workspace:{...original.workspace,camera},model:{...box,verts:layers,cells:[box.cells[0],box.cells[0].map(i=>i+8)]}};
    await open(overlap);const front=await seed('front');
    await pen('mouseMoved',front,false);await arm();
    await pen('mousePressed',front,true);await pen('mouseReleased',front,false);
    const placedFront=await save();
    assert.equal(placedFront.model.cells.length,3);assert.deepEqual(placedFront.model.cells[0],box.cells[0]);
    assert.ok(placedFront.model.verts.slice(16).every(v=>v[2]>.5),'near-side sheet on overlapping cages');
    await page.selectOption('#preset','curl');
    await page.waitForFunction(()=>window.ref?.geo.vertices.size===40);
    const curl=await save(),long=await seed('long');
    await move(long);await arm();assert.match(await status(),/9 cells/);
    const transfers=await page.evaluate(()=>window.transfers);
    const tour=await page.evaluate(()=>{
      const {chart}=window.ref,b=document.querySelector('#viewport').getBoundingClientRect();
      return [...chart.curves.values()].map(c=>c.segments[Math.floor(c.segments.length/2)]).filter(Boolean)
        .map(s=>({x:b.x+(s.x+s.ex)/2,y:b.y+(s.y+s.ey)/2}));
    });
    for(let pass=0;pass<2;pass++)for(const point of tour)await move(point);
    for(let i=0;i<35;i++)await page.mouse.move(long.x+Math.sin(i)*3,long.y+Math.cos(i)*3);
    assert.equal(await page.evaluate(()=>window.transfers),transfers);
    await move(long);assert.ok(await captureGold()>300);
    if(output)await page.screenshot({path:path.join(output,'loop-cut-preview.png'),scale:'css'});
    await click(long);assert.equal(await page.locator('#cells').innerText(),'18 cells');
    quality.push(await compareCut(40));await key('Control+z');assert.deepEqual((await save()).model,curl.model);
    await view.focus();await key('Numpad3');
    await page.waitForFunction(()=>Math.abs(window.ref.frame.yaw-Math.PI/2)<1e-6&&Math.abs(window.ref.frame.pitch)<1e-6);
    const endOn=await seed('long');await move(endOn);await arm();assert.match(await status(),/9 cells/);
    assert.ok(await captureGold()>50);
    await click(endOn);quality.push(await compareCut(40));await key('Control+z');
    await open(original);await page.click('#inset');
    const inset=(await save()).model,nearPole=await seed('inset');
    await move(nearPole);await arm();assert.ok(await captureGold()>120);
    const count=inset.cells.length;await click(nearPole);
    assert.ok(Number.parseInt(await page.locator('#cells').innerText())>count);
    quality.push(await compareCut(inset.verts.length));await key('Control+z');assert.deepEqual((await save()).model,inset);
    const fixture=(m)=>({...original,model:m,mode:'edge',selected:[[0,1]],active:0,
      workspace:{...original.workspace,camera:{yaw:.20,pitch:.70,span:10.8,target:[0,0,0]}}});
    for(const [turn,expect] of [[2,/Twisted loop/],[1,/crosses itself/]]){
      const doc=fixture(tube(12,turn));await open(doc);const p=await seed('long');await move(p);await arm();
      assert.match(await status(),expect);await click(p);
      if(turn===2){assert.equal(await page.locator('#cells').innerText(),'24 cells');assert.ok(await page.locator('#loop-position').isDisabled());}
      else {await key('Escape');assert.deepEqual((await save()).model,doc.model);}
    }
    // Bring a cuttable surface underneath the floating palette. Pointer
    // capture keeps a touch drag targeted at the viewport through release.
    await open(original);
    const covered=await seed(),palette=await page.locator('#loop-cut-tool').boundingBox();
    const buttonCenter={x:Math.round(palette.x+palette.width/2),y:Math.round(palette.y+palette.height/2)};
    await move(covered);await page.keyboard.down('Shift');await page.mouse.down({button:'middle'});
    await move(buttonCenter);await page.mouse.up({button:'middle'});await page.keyboard.up('Shift');
    await page.waitForFunction(p=>{
      const rect=document.querySelector('#viewport').getBoundingClientRect(),x=p.x-rect.x,y=p.y-rect.y;
      return document.elementFromPoint(p.x,p.y).closest('#loop-cut-tool')&&window.ref.chart.pick('edge',x,y);
    },buttonCenter);
    const panned=await save(),tap=(type,pt)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:pt?[{x:pt.x,y:pt.y,id:2}]:[]});
    await page.locator('#loop-cut-tool').tap();
    await tap('touchStart',{x:buttonCenter.x+80,y:buttonCenter.y});
    await tap('touchMove',buttonCenter);assert.match(await status(),/Release to cancel/);
    await tap('touchEnd');assert.equal(await page.locator('#loop-cut-tool').getAttribute('aria-pressed'),'false');
    assert.deepEqual(await save(),panned,'release over the palette discards the preview above the underlying model');
    await page.setViewportSize({width:390,height:760});await open(original);
    const touch=await seed();await page.click('#loop-cut-tool');
    await tap('touchStart',touch);assert.match(await status(),/Lift to cut/);
    if(output)await page.screenshot({path:path.join(output,'loop-cut-touch.png'),scale:'css'});
    await tap('touchCancel');assert.deepEqual((await save()).model,original.model);
    await page.click('#loop-cut-tool');await tap('touchStart',touch);await tap('touchEnd');
    assert.equal(await page.locator('#cells').innerText(),'2 cells');
    const elapsed=await page.evaluate(()=>window.moves.slice().sort((a,b)=>a-b)),outlines=await page.evaluate(()=>window.outlines);
    assert.ok(outlines.every(s=>s.outside===0),'preview silhouette at 2× DPI '+JSON.stringify(outlines));
    assert.deepEqual(errors,[]);
    console.log('Loop-cut shortcut, depth overlap, visible arc, history, pen, touch, twist and rejected crossing passed.',
      JSON.stringify({quality,outlines,moves:elapsed.length,p95HoverMs:elapsed[Math.floor(elapsed.length*.95)]}));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
