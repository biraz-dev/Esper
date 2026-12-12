// Intersection curves come from the same evaluated triangle sheets as the SDF.
// A width is bound in both material frames so a moving junction keeps its edit.
const JunctionBlend=(()=>{
  const svgNS='http://www.w3.org/2000/svg';
  function materialPoint(corners,uvw){
    const p=corners[0].slice();
    for(let i=1;i<8;i++){
      let w=1;for(let k=0;k<3;k++)w*=i&(1<<k)?uvw[k]:1-uvw[k];
      for(let k=0;k<3;k++)p[k]+=(corners[i][k]-corners[0][k])*w;
    }
    return p;
  }
  function resolved(model,origin){
    const data=[];
    for(const rule of model.junctions?.widths||[]){
      const cells=rule.cells.map(c=>model.cells[c].map(id=>model.verts[id]));
      const anchors=cells.map((cell,i)=>Cage.add(materialPoint(cell,rule.uvw[i]),origin,-1));
      const reach=.55*Math.min(...cells.map(cell=>Math.max(...cell.flatMap((p,i)=>cell.slice(i+1).map(q=>Cage.length(Cage.add(p,q,-1)))))));
      data.push(...rule.cells,...anchors[0],...anchors[1],model.frozen?-reach:reach,rule.width);
    }
    return new Float32Array(data);
  }
  function configure(wasm,bindings){
    const ptr=wasm.junction_input(bindings.length/10);
    if(!ptr&&bindings.length)throw Error('The cage has reached its limit of 512 local contact widths.');
    if(bindings.length)new Float32Array(wasm.memory.buffer,ptr,bindings.length).set(bindings);
  }
  function curves(model,sampled,wasm){
    if(!sampled.pairs)return [];
    configure(wasm,resolved(model,sampled.origin));
    const ptr=wasm.input_ptr(sampled.data.length);
    new Float32Array(wasm.memory.buffer,ptr,sampled.data.length).set(sampled.data);
    const count=wasm.inspect_junctions(sampled.triangles,sampled.pairs);
    const rows=new Float32Array(wasm.memory.buffer,wasm.junction_segments_ptr(),count*10),groups=[];
    for(let k=0;k<rows.length;k+=10){
      const [g,rule,a,b]=rows.subarray(k,k+4);
      const group=groups[g]??={kind:'contact',id:'contact-'+g,rule,segments:[]};
      group.segments.push({pair:[a,b],p:Cage.add(sampled.origin,rows.subarray(k+4,k+7)),q:Cage.add(sampled.origin,rows.subarray(k+7,k+10))});
    }
    return groups;
  }
  function binding(wasm,model,pair,p){
    const excess=uv=>Math.max(0,...uv.map(v=>Math.max(-v,v-1)));
    const invert=(cell,point)=>{
      const ptr=wasm.junction_cell_input(),buffer=new Float64Array(wasm.memory.buffer,ptr,27);
      cell.forEach((q,i)=>buffer.set(q,i*3));buffer.set(point,24);
      return wasm.junction_bind_point()?Array.from(buffer.slice(0,3)):null;
    };
    const coords=pair.map(owner=>{
      const corners=i=>model.cells[i]?.map(id=>model.verts[id]);
      let best=null;
      if(corners(owner)){
        const uv=invert(corners(owner),p);
        if(uv){best={owner,uv,score:excess(uv)};if(!model.frozen||best.score<1e-6)return best;}
      }
      // A shape-preserving cut still displays its original owner's chart.
      // Locate the child in that owner's material coordinates.
      if(model.frozen){
        const parent=Array(8).fill(null),frozen=model.frozen;
        for(const q of frozen.quads)if(q.owner===owner)Cage.faces[q.face].forEach((slot,i)=>{parent[slot]=frozen.vertices[q.ids[i]];});
        if(parent.every(Boolean))for(let i=0;i<model.cells.length;i++){
          if(i===owner)continue;const cell=corners(i),uv=invert(cell,p);if(!uv||best&&excess(uv)>=best.score)continue;
          if(cell.every(c=>{const q=invert(parent,c);return q&&excess(q)<1e-4;}))best={owner:i,uv,score:excess(uv)};
        }
      }
      if(!best)throw Error('The displayed junction could not be matched to this cage.');
      return best;
    });
    if(coords[0].owner===coords[1].owner)throw Error('The two sides of this contact have the same cage cell.');
    return {cells:coords.map(c=>c.owner),uvw:coords.map(c=>c.uv)};
  }
  function nearest(segment,p){
    const dir=Cage.add(segment.q,segment.p,-1),delta=Cage.add(p,segment.p,-1);
    const t=Math.max(0,Math.min(1,Cage.dot(dir,delta)/Math.max(1e-30,Cage.dot(dir,dir))));
    const point=Cage.add(segment.p,dir,t),off=Cage.add(p,point,-1);
    return {point,distance:Cage.dot(off,off)};
  }
  function mirrored(wasm,model,plane,item,contacts){
    const reflection=Symmetry.plan(wasm,model,plane).partners;
    if(item.kind==='weld'){
      const key=r=>r.map(Cage.key).sort().join(' '),lookup=key(item.rim.map(e=>e.map(id=>reflection[id])));
      const i=model.junctions.welds.findIndex(r=>key(r)===lookup);
      if(i<0)throw Error('This welded rim has no matching weld across the symmetry plane.');
      return i===Number(item.id.slice(5))?null:{kind:'weld',id:'weld-'+i,rim:model.junctions.welds[i]};
    }
    const arc=item.best.segment,mid=Cage.mean([arc.p,arc.q]),other=mid.slice();
    other[plane.axis]=2*plane.offset-other[plane.axis];
    const owners=model.frozen?binding(wasm,model,arc.pair,mid).cells:arc.pair;
    const ids=new Map(model.cells.map((c,i)=>[Cage.key(c),i]));
    const pair=Cage.key(owners.map(i=>ids.get(Cage.key(model.cells[i].map(v=>reflection[v])))));
    const tolerance=Math.max(...[0,1,2].map(k=>{
      const values=model.verts.map(v=>v[k]);return 0.004*(Math.max(...values)-Math.min(...values));
    }));
    const hits=[];
    for(const curve of contacts){
      let best=null;
      for(const segment of curve.segments){
        if(!model.frozen&&Cage.key(segment.pair)!==pair)continue;
        const found=nearest(segment,other);
        if(found.distance<=tolerance**2&&(!best||found.distance<best.distance))best={...found,segment};
      }
      if(best){
        const mate=binding(wasm,model,best.segment.pair,best.point);
        if(Cage.key(mate.cells)===pair)hits.push({curve,binding:mate});
      }
    }
    if(hits.length!==1)throw Error('This contact has no unique matching junction across the symmetry plane.');
    const mate=hits[0];return mate.curve.id===item.id?null:{...mate.curve,binding:mate.binding};
  }
  function create(view,host){
    const query=id=>document.querySelector(id),button=query('#junction-tool'),panel=query('#junction-editor');
    const amount=query('#junction-width'),reset=query('#junction-reset'),title=query('#junction-label'),reader=query('#junction-value');
    const svg=query('#junction-overlay'),nodes=new Map();
    let enabled=false,selected=null,drag=null,lastSamples=null,lastModel=null,contacts=[],targets=new Map(),lastFrame=null;
    const make=(tag,attrs)=>{const el=document.createElementNS(svgNS,tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);return el;};
    function handleNode(t){
      let node=nodes.get(t.id);
      if(node)return node;
      const group=make('g',{'data-junction':t.id,'data-kind':t.kind}),paths=['junction-keyline','junction-curve','junction-hit'].map(name=>make('path',{class:name}));
      const knob=make('g',{class:'junction-knob',role:'button',tabindex:0,'aria-label':t.kind==='contact'?'Adjust contact width':'Adjust weld softness'});
      knob.append(make('rect',{class:'junction-touch',x:-17,y:-15,width:34,height:30}),make('rect',{x:-11,y:-8,width:22,height:16,rx:6}),make('path',{d:'m-3 -3 -3 3 3 3 M3 -3 l3 3 -3 3'}));
      group.append(...paths,knob);svg.append(group);node={group,paths,knob,path:'',transform:''};nodes.set(t.id,node);return node;
    }
    function sync(){
      const doc=host.read()?.model,target=targets.get(selected);
      button.setAttribute('aria-pressed',String(enabled));svg.toggleAttribute('hidden',!enabled);panel.hidden=!enabled;
      reader.hidden=!target;reset.hidden=!target||target.kind!=='contact'||target.rule<0;
      if(!target){title.textContent=targets.size?'Choose a highlighted junction.':'Bring two surfaces into contact or weld a pair of face patches.';return;}
      title.textContent=target.kind==='contact'?'Contact width':'Weld softness (%)';
      const v=drag?.value??value(doc,target);
      amount.max=target.kind==='contact'?.65:100;amount.step=target.kind==='contact'?'any':1;
      if(document.activeElement!==amount||drag)amount.value=Number(v.toFixed(3));
    }
    function value(m,t){return t.kind==='contact'?(m.junctions?.widths?.[t.rule]?.width??m.blend):100*(1-t.rim.reduce((sum,e)=>sum+(m.creases[Cage.key(e)]||0),0)/t.rim.length);}
    function render(){
      if(!enabled||drag)return;
      const s=host.read();if(!s){svg.dataset.ready='false';lastFrame=null;return;}
      if(lastFrame===s.frame&&lastModel===s.model)return;
      if(lastSamples!==s.sampled||lastModel?.junctions!==s.model.junctions){contacts=curves(s.model,s.sampled,host.wasm);lastSamples=s.sampled;}
      lastModel=s.model;lastFrame=s.frame;
      const items=[...contacts],geometry=s.geometry;
      for(const [i,rim] of (s.model.junctions?.welds||[]).entries()){
        const t={kind:'weld',id:'weld-'+i,rim,segments:[]};
        for(const edge of rim){const curve=geometry?.edges.get(Cage.key(edge));const line=curve?curve.map(j=>geometry.points[j]):edge.map(j=>s.model.verts[j]);
          for(let j=1;j<line.length;j++)if(line[j-1]&&line[j])t.segments.push({p:line[j-1],q:line[j]});}
        if(t.segments.length)items.push(t);
      }
      targets=new Map();
      for(const t of items){
        let path='',best=null,score=-Infinity;
        for(const segment of t.segments){
          const a=host.project(segment.p),b=host.project(segment.q),x=(a[0]+b[0])/2,y=(a[1]+b[1])/2,z=(a[2]+b[2])/2;
          if(x<4||y<4||x>view.clientWidth-4||y>view.clientHeight-4)continue;
          const depth=host.depth(x,y);if(depth===null)continue;
          const allowance=t.kind==='contact'?s.span*.022+Math.max(s.model.blend,s.model.junctions?.widths?.[t.rule]?.width||0)*.45:s.span*.025;
          if(depth-z>allowance)continue;
          path+='M'+a[0].toFixed(1)+' '+a[1].toFixed(1)+'L'+b[0].toFixed(1)+' '+b[1].toFixed(1);
          if(z>score){score=z;best={segment,x,y};}
        }
        if(!best)continue;
        t.best=best;targets.set(t.id,t);
        const node=handleNode(t),transform='translate('+best.x+' '+best.y+')';
        if(node.path!==path){for(const line of node.paths)line.setAttribute('d',path);node.path=path;}
        if(node.transform!==transform){node.knob.setAttribute('transform',transform);node.transform=transform;}
        node.group.dataset.selected=String(selected===t.id);
      }
      for(const [id,node] of nodes)if(!targets.has(id)){node.group.remove();nodes.delete(id);}
      svg.dataset.ready='true';if(!targets.has(selected))selected=null;sync();
    }
    function changed(session,v){
      const {base,target:t}=session;
      if(v===session.from)return base;
      if(t.kind==='weld'){
        const next={...base,creases:{...base.creases}};delete next.frozen;
        for(const target of session.targets)for(const e of target.rim){const k=Cage.key(e),w=1-v/100;if(w>0)next.creases[k]=w;else delete next.creases[k];}
        return next;
      }
      const widths=(base.junctions?.widths||[]).slice();
      for(const target of session.targets){
        if(target.rule>=0)widths[target.rule]={...widths[target.rule],width:v};else widths.push({...target.binding,width:v});
      }
      if(widths.length>512)throw Error('The cage has reached its limit of 512 local contact widths.');
      return {...base,junctions:{...base.junctions,widths}};
    }
    function start(t){
      const s=host.read();if(!s)return null;
      const from=value(s.model,t),session={base:s.model,packed:s.packed,before:host.snapshot(),target:t,targets:[t],from,value:from};
      if(t.kind==='contact'&&t.rule<0){const {p,q,pair}=t.best.segment;session.targets=[{...t,binding:binding(host.wasm,s.model,pair,Cage.mean([p,q]))}];}
      if(s.symmetry){const mate=mirrored(host.wasm,s.model,s.symmetry,t,contacts);if(mate)session.targets.push(mate);}
      return session;
    }
    function preview(session,v){
      const next=changed(session,v);host.preview(next,session.target.kind==='contact'||next===session.base?session.packed:null);
      session.value=v;amount.value=Number(v.toFixed(3));
      host.message(session.target.kind==='contact'?'Contact width · '+v.toFixed(2):'Weld softness · '+Math.round(v)+'%');
    }
    function finish(keep){
      if(!drag)return false;const d=drag;drag=null;
      if(!keep&&d.value!==d.from)host.preview(d.base,d.packed);
      else if(keep&&d.value!==d.from)host.commit(d.before,d.target.kind==='contact'?'Set local contact width':'Shape welded rim');
      if(d.pointer!==undefined&&svg.hasPointerCapture(d.pointer))svg.releasePointerCapture(d.pointer);
      lastFrame=null;host.settle();render();return true;
    }
    function close(){if(!enabled)return false;finish(false);enabled=false;selected=null;targets.clear();nodes.clear();delete svg.dataset.ready;lastFrame=null;svg.replaceChildren();sync();return true;}
    button.onclick=()=>{if(enabled){close();return;}host.cancel();enabled=true;selected=null;lastFrame=null;sync();render();host.message('Drag a junction handle sideways to shape the join.');};
    svg.addEventListener('pointerdown',e=>{if(e.button!==0)return;const group=e.target.closest('[data-junction]'),t=group&&targets.get(group.dataset.junction);if(!t)return;
      e.preventDefault();e.stopPropagation();try{selected=t.id;drag=start(t);if(!drag)return;drag.x=e.clientX;drag.pointer=e.pointerId;svg.setPointerCapture(e.pointerId);svg.querySelectorAll('[data-junction]').forEach(g=>g.dataset.selected=String(drag.targets.some(t=>t.id===g.dataset.junction)));sync();}catch(error){drag=null;host.message(error.message);}});
    function updatePointer(e){
      if(drag?.pointer!==e.pointerId)return;
      e.stopPropagation();
      const contact=drag.target.kind==='contact',step=contact?.0025:.5;
      const v=Math.max(0,Math.min(contact?.65:100,Math.round((drag.from+(e.clientX-drag.x)*step)*(contact?1000:1))/(contact?1000:1)));
      if(v!==drag.value){try{preview(drag,v);}catch(error){host.message(error.message);}}
      if(ViewNavigation.releasedButton(e))finish(true);
    }
    svg.addEventListener('pointermove',updatePointer);
    svg.addEventListener('pointerup',updatePointer);
    for(const type of ['lostpointercapture','pointercancel'])svg.addEventListener(type,e=>{if(drag?.pointer===e.pointerId){e.stopPropagation();finish(false);}});
    svg.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){const t=e.target.closest('[data-junction]');if(t){e.preventDefault();e.stopPropagation();selected=t.dataset.junction;lastFrame=null;render();amount.focus();amount.select();}}});
    amount.onchange=()=>{const t=targets.get(selected),v=amount.valueAsNumber;if(!t)return;
      if(!amount.validity.valid||!Number.isFinite(v)){
        amount.value=Number(value(host.read().model,t).toFixed(3));
        host.message(t.kind==='contact'?'Contact width must be between 0 and 0.65 model units.':'Weld softness must be a whole percentage between 0 and 100.');
        return;
      }
      try{const session=start(t);if(session&&v!==session.from){preview(session,v);host.commit(session.before,t.kind==='contact'?'Set local contact width':'Shape welded rim');host.settle();}}catch(error){host.message(error.message);}};
    amount.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();amount.blur();}if(e.key==='Escape'){e.stopPropagation();amount.value=value(host.read().model,targets.get(selected));amount.blur();}};
    reset.onclick=()=>{const t=targets.get(selected),s=host.read();if(!s||!t||t.rule<0)return;
      try{const session=start(t),rules=new Set(session.targets.map(t=>t.rule)),widths=s.model.junctions.widths.filter((_,i)=>!rules.has(i));
        const next={...s.model,junctions:{...s.model.junctions,widths}};
        if(!widths.length){delete next.junctions.widths;if(!next.junctions.welds?.length)delete next.junctions;}
        host.preview(next,s.packed);host.commit(session.before,'Use global junction blend');host.settle();
      }catch(error){host.message(error.message);}};
    window.addEventListener('keydown',e=>{if(enabled&&e.key==='Escape'&&e.target!==amount){e.preventDefault();e.stopImmediatePropagation();if(!finish(false))close();}else if(drag&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();e.stopImmediatePropagation();finish(false);}},{capture:true});
    window.addEventListener('blur',()=>finish(false));
    return {render,close,cancelDrag:()=>finish(false),before:()=>drag?.before,active:()=>enabled};
  }
  return {resolved,configure,curves,binding,create};
})();
