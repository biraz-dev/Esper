const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const path=require('node:path');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    for(const [width,height,dpr] of [[1130,770,1.1],[2560,1440,1],[1520,950,2],[2560,1440,2]]){
      const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:dpr}),errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      // Exercise offline startup on browsers that still use atob.
      if(width===1520)await page.addInitScript(()=>Object.defineProperty(Uint8Array,'fromBase64',{value:undefined}));
      await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
      await page.waitForSelector('#element:not(:empty)');
      const expected=await page.evaluate(()=>{
        const {clientWidth:w,clientHeight:h}=document.querySelector('#viewport');
        const scale=Math.min(devicePixelRatio,2,4096/Math.max(w,h),Math.sqrt(4194304/(w*h)));
        return {cols:Math.floor(w*scale),rows:Math.floor(h*scale)};
      });
      const start=Date.now();
      const state=await page.evaluate(async()=>{
        const solid=document.querySelector('#solid'),v=document.querySelector('#viewport');
        const changes=[];
        const observer=new MutationObserver(()=>changes.push([solid.width,solid.height]));
        observer.observe(solid,{attributes:true,attributeFilter:['width','height']});
        const change=document.querySelector('#preset');
        change.value='box';change.dispatchEvent(new Event('change'));
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const preview=[solid.width,solid.height];
        document.querySelector('[aria-label="Front view"]').click();
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const rect=v.getBoundingClientRect(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
        observer.disconnect();return {preview,x,y,changes};
      });
      assert.ok(state.preview[0]<=600&&state.preview[1]<=600,'large edits give immediate feedback');
      await page.mouse.click(state.x,state.y);
      await page.waitForFunction(({cols,rows})=>{
        const c=document.querySelector('#solid');
        return c.width===cols&&c.height===rows;
      },expected);
      assert.equal(await page.textContent('#view-name'),'Front orthographic');
      assert.match(await page.textContent('#element'),/^Face ·/);
      const signature=await page.locator('#solid').evaluate(c=>{
        const ctx=c.getContext('2d'),middle=ctx.getImageData(c.width>>1,c.height>>1,1,1).data;
        return [middle[3],ctx.getImageData(0,0,1,1).data[3]];
      });
      assert.deepEqual(signature,[255,0],'settled frame has an opaque middle and clear background');
      if(dpr===1.1){
        const reset=await page.evaluate(()=>{
          const stems=document.querySelector('#view-stems'),observer=new MutationObserver(()=>{});
          observer.observe(stems,{attributes:true,attributeFilter:['width','height']});
          document.querySelector('#grid').click();document.querySelector('#grid').click();
          const count=observer.takeRecords().length;observer.disconnect();
          return [stems.width,stems.height,count];
        });
        assert.deepEqual(reset,[84,84,0],'toggling the grid preserves the fractional-scale orientation canvas');
        // A graphics-process restart can clear any combination of 2D layers.
        // Recreate the cleared buffers with an otherwise stationary scene.
        const layers=['solid','overlay','workplane','view-stems'];
        const pixels=()=>page.evaluate(async ids=>Promise.all(ids.map(async id=>{
          const c=document.getElementById(id),rgba=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
          return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',rgba)));
        })),layers);
        const before=await pixels();
        await page.evaluate(ids=>{
          for(const id of ids){
            const c=document.getElementById(id);
            c.getContext('2d').reset();
            c.dispatchEvent(new Event('contextrestored'));
          }
        },layers);
        await page.waitForFunction(({cols,rows})=>{
          const c=document.querySelector('#solid');
          return c.width===cols&&c.height===rows&&c.getContext('2d').getImageData(cols>>1,rows>>1,1,1).data[3]===255;
        },expected);
        assert.deepEqual(await pixels(),before,'settled surface and every overlay recover without moving the camera');
        // A trusted tap may arrive between Undo and its next animation frame.
        // Put both in one input turn so the resolution check is deterministic.
        await page.selectOption('#preset','box');await page.click('#inset');
        await page.waitForFunction(()=>document.querySelector('#cells').textContent==='6 cells');
        await page.evaluate(()=>document.addEventListener('pointerdown',()=>document.querySelector('#undo').click(),{capture:true,once:true}));
        const box=await page.locator('#viewport').boundingBox();
        await page.mouse.click(box.x+box.width*.78,box.y+box.height*.78);
        assert.equal(await page.textContent('#cells'),'1 cell');
        await page.waitForFunction(({cols,rows})=>{
          const c=document.querySelector('#solid');return c.width===cols&&c.height===rows;
        },expected);
        // The camera can also change before the old depth buffer gets replaced.
        for(const [view,face] of [['Right','2 / 4 / 8 / 6'],['Front','5 / 6 / 8 / 7']]){
          await page.evaluate(view=>document.addEventListener('pointerdown',()=>{
            document.querySelector('[aria-label="'+view+' view"]').click();
          },{capture:true,once:true}),view);
          await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
          assert.equal(await page.textContent('#element'),'Face · '+face,'first pick after '+view+' view');
        }
        // Moving between displays can leave the entire CSS layout unchanged.
        const cdp=await page.context().newCDPSession(page);
        for(const scale of [2,1.25,1]){
          await page.mouse.move(5,5);
          await cdp.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:scale,mobile:false});
          await page.mouse.move(box.x+box.width*.8,box.y+box.height*.8);
          await page.waitForFunction(scale=>{
            const v=document.querySelector('#viewport'),w=v.clientWidth*scale,h=v.clientHeight*scale;
            const solid=document.querySelector('#solid');
            return solid.width===Math.floor(w)&&solid.height===Math.floor(h)&&
              ['overlay','workplane'].every(id=>{
                const layer=document.getElementById(id);
                return layer.width===Math.round(w)&&layer.height===Math.round(h);
              })&&document.querySelector('#view-stems').width===Math.round(76*scale);
          },scale,{timeout:5000});
          assert.equal(await page.textContent('#cells'),'1 cell');
        }
      }
      assert.deepEqual(errors,[]);
      console.log(width+'×'+height+' @ '+dpr+'x settles to '+expected.cols+'×'+expected.rows+' in '+(Date.now()-start)+' ms including view switch and picking');
      await page.close();
    }
    // At 1x, a narrow viewport displays both the moving and settled image
    // at exactly the same dimensions. The silhouettes still need final AA.
    {
      const page=await browser.newPage({viewport:{width:320,height:620},deviceScaleFactor:1,isMobile:true,hasTouch:true});
      await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
      await page.waitForFunction(()=>document.querySelector('#cells').textContent==='9 cells'&&document.querySelector('#solid').width===320);
      await page.evaluate(()=>{
        const ctx=document.querySelector('#solid').getContext('2d'),put=ctx.putImageData.bind(ctx);
        window.zooms=[];
        ctx.putImageData=(image,...args)=>{
          window.zooms.push({width:image.width,height:image.height,pixels:image.data.slice()});
          put(image,...args);
        };
      });
      const r=await page.locator('#viewport').boundingBox();
      await page.mouse.move(r.x+r.width*.48,r.y+r.height*.52);await page.mouse.wheel(0,70);
      await page.waitForFunction(()=>window.zooms.length>=2);
      const settled=await page.evaluate(()=>{
        const first=window.zooms[0],last=window.zooms.at(-1);
        return first.width===last.width&&first.height===last.height&&first.pixels.some((v,i)=>v!==last.pixels[i]);
      });
      assert.ok(settled,'wheel zoom presents the antialiased silhouette even at full preview dimensions');
      await page.close();
    }
    for(const [width,height] of [[820,1030],[600,1100],[1024,1500],[390,844]]){
      const page=await browser.newPage({viewport:{width,height},hasTouch:true});
      await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
      await page.waitForFunction(()=>{
        const c=document.querySelector('#solid');
        return document.querySelector('#cells').textContent==='9 cells'
          &&c.width===document.querySelector('#viewport').clientWidth;
      });
      const result=await page.evaluate(()=>{
        const c=document.querySelector('#solid'),v=document.querySelector('#viewport');
        const rgba=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        let left=c.width,right=-1,top=c.height,bottom=-1;
        for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++){
          if(rgba[(y*c.width+x)*4+3]<128)continue;
          left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
        }
        return {margin:Math.min(left,c.width-right-1,top,c.height-bottom-1),
          coverage:(right-left)/c.width,
          below:document.querySelector('aside').getBoundingClientRect().top>=v.getBoundingClientRect().bottom};
      });
      assert.ok(result.margin>=6,'curl has a visible margin on every side at '+width+'×'+height);
      assert.ok(result.coverage>.25,'curl remains large enough to edit');
      if(width<=980)assert.ok(result.below,'portrait inspector leaves the full width for the work');
      await page.close();
    }
    for(const [width,height,dpr] of [[320,568,2],[390,844,3],[568,320,2],[667,375,2],[844,390,3]]){
      const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:dpr,isMobile:true,hasTouch:true});
      await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
      await page.waitForSelector('#element:not(:empty)');
      const metrics=await page.evaluate(()=>{
        const bounds=q=>document.querySelector(q).getBoundingClientRect();
        const view=bounds('#viewport'),footer=bounds('footer'),tools=bounds('#component-tools');
        const targets=Array.from(document.querySelectorAll('#component-tools button'),button=>{
          const box=button.getBoundingClientRect(),label=button.querySelector('span').getBoundingClientRect();
          const top=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
          return box.width>=44&&box.height>=44&&label.width>12&&label.height>=12&&button.contains(top);
        });
        return {width:view.width,height:view.height,paletteBottom:tools.bottom,viewTop:view.top,
          viewBottom:view.bottom,footerBottom:footer.bottom,targets};
      });
      const tools=['Move','Rotate','Scale','Select','Grab','Brushes','Loop cut'];
      assert.ok(metrics.targets.length===tools.length&&metrics.targets.every(Boolean),'each modeling tool has a labeled 44px touch target at '+width);
      assert.ok(metrics.paletteBottom<=metrics.viewTop+.5,'tool strip leaves the work area clear: '+width);
      assert.ok(metrics.height>=Math.min(160,height*.45)&&metrics.viewBottom<metrics.footerBottom&&metrics.footerBottom<=height+.5,
        'canvas and status fit the screen: '+JSON.stringify(metrics));
      for(const name of tools){
        const button=page.locator('#component-tools').getByRole('button',{name,exact:true});
        await button.tap();
        assert.equal(await button.getAttribute('aria-pressed'),'true');
      }
      await page.locator('#loop-cut-tool').tap();
      assert.equal(await page.locator('#loop-cut-tool').getAttribute('aria-pressed'),'false');
      await page.locator('#file-menu summary').tap();
      const menu=await page.locator('.file-actions').evaluate(el=>{
        const r=el.getBoundingClientRect(),doc=document.documentElement;
        return r.left>=0&&r.right<=doc.clientWidth&&doc.scrollWidth===doc.clientWidth;
      });
      assert.ok(menu,'File menu fits without horizontal scrolling: '+width);
      await page.locator('#mesh-density').selectOption('fine');
      await page.locator('#file-menu summary').tap();
      await page.locator('.viewport-help summary').tap();
      const touchHint=page.locator('.viewport-help .touch-help').last();
      await touchHint.scrollIntoViewIfNeeded();
      assert.equal(await touchHint.innerText(),'Two fingers');
      assert.ok(await touchHint.isVisible());
      console.log(width+'×'+height+' @ '+dpr+'x: '+metrics.width+'×'+metrics.height+
        ' canvas, footer at '+metrics.footerBottom+', tool taps, File menu and gesture help passed');
      await page.close();
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
