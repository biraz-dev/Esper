// The project stores the control cage and its inherited surface charts. The
// optional frozen guide preserves the exact visible form after a fresh loop
// cut or inset, until the next control edit.
const CageProject=(()=>{
  const identifier='esper.cage',version=1,maxBytes=24*1024*1024;
  const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
  const scalar=v=>Number.isFinite(v)&&Number.isFinite(Math.fround(v));
  const vector=p=>Array.isArray(p)&&p.length===3&&p.every(scalar);
  const index=(v,n)=>Number.isInteger(v)&&v>=0&&v<n;
  function requireValue(ok,part){
    if(!ok)throw Error('Invalid '+part+' in cage project.');
  }
  function ids(v,count,limit){
    return Array.isArray(v)&&v.length===count&&v.every(i=>index(i,limit))&&new Set(v).size===count;
  }
  function keyedIds(k,count,n){
    const parts=k.split('/');
    if(parts.length!==count)return false;
    const values=parts.map(Number);
    return ids(values,count,n)&&Cage.key(values)===k;
  }
  function vertices(v,expected){
    return Array.isArray(v)&&v.length>=8&&v.length<=512&&
      (expected===undefined||v.length===expected)&&v.every(vector);
  }
  function creases(c,n){
    return record(c)&&Object.entries(c).every(([k,w])=>keyedIds(k,2,n)&&scalar(w)&&w>=0&&w<=1);
  }
  function chart(detail,n){
    if(detail===undefined)return;
    requireValue(record(detail),'surface chart');
    const metadata=new Set(['restVertices','controlOffsets','restCreases','panels']);
    for(const [key,data] of Object.entries(detail)){
      if(key==='tangents'){
        requireValue(record(data)&&Object.entries(data).every(([face,values])=>
          keyedIds(face,4,n)&&Array.isArray(values)&&[384,1536].includes(values.length)&&
          values.every(v=>Number.isInteger(v)&&v>=0&&v<16777216)),'inherited tangent planes');
        continue;
      }
      if(metadata.has(key))continue;
      requireValue(keyedIds(key,4,n)&&Array.isArray(data)&&[243,867].includes(data.length)&&data.every(scalar),'patch samples');
    }
    if([...metadata].some(k=>Object.hasOwn(detail,k))){
      requireValue(vertices(detail.restVertices,n)&&vertices(detail.controlOffsets,n)&&creases(detail.restCreases,n),'rest cage');
      requireValue(Array.isArray(detail.panels)&&detail.panels.length<=64,'inset panels');
      for(const p of detail.panels){
        requireValue(record(p)&&vector(p.rest)&&scalar(p.borderWeight),'inset panel');
        if(p.faces===undefined)requireValue(ids(p.cap,4,n)&&ids(p.border,4,n),'inset panel corners');
        else {
          requireValue(Array.isArray(p.faces)&&p.faces.length>=1&&p.faces.length<=384&&p.faces.every(f=>ids(f,4,n)),'region faces');
          const island=new Set(p.faces.flat());
          requireValue(ids(p.cap,island.size,n)&&p.cap.every(v=>island.has(v))&&
            Array.isArray(p.border)&&p.border.length>=3&&ids(p.border,p.border.length,n),'region corners');
        }
        if(p.frame!=null){
          requireValue(record(p.frame)&&vector(p.frame.center)&&Array.isArray(p.frame.axes)&&
            p.frame.axes.length===3&&p.frame.axes.every(vector)&&scalar(p.frame.radius)&&p.frame.radius>0,'inset frame');
        }
      }
    }
  }
  function closedFaces(faces){
    const edgeCounts=new Map();
    for(const face of faces){
      face.ids.forEach((from,i)=>{
        const to=face.ids[(i+1)%4],k=Cage.key([from,to]),direction=from<to?1:2;
        const old=edgeCounts.get(k)||0;
        requireValue(!(old&direction),'oriented boundary');
        edgeCounts.set(k,old|direction);
      });
    }
    requireValue(edgeCounts.size>0&&[...edgeCounts.values()].every(v=>v===3),'closed boundary');
  }
  function frozenGuide(p){
    if(p===undefined)return;
    requireValue(record(p)&&vertices(p.vertices)&&creases(p.creases,p.vertices.length),'frozen guide');
    requireValue(p.freeform===undefined||typeof p.freeform==='boolean','frozen guide deformation mode');
    const n=p.vertices.length;
    requireValue(Array.isArray(p.quads)&&p.quads.length>=6&&p.quads.length<=384&&p.quads.every(q=>
      record(q)&&index(q.owner,64)&&index(q.face,6)&&ids(q.ids,4,n)),'frozen faces');
    const owners=new Set(p.quads.map(q=>q.owner));
    requireValue(Array.isArray(p.contacts)&&p.contacts.length<=2016&&p.contacts.every(pair=>
      ids(pair,2,64)&&pair.every(v=>owners.has(v))),'frozen contact pairs');
    closedFaces(p.quads);chart(p.detail,n);
  }
  function read(text){
    if(typeof text!=='string'||text.length>maxBytes)throw Error('The cage project exceeds the 24 MB file limit.');
    let doc;
    try{doc=JSON.parse(text);}catch{throw Error('This file does not contain a JSON cage project.');}
    if(doc?.format!==identifier)throw Error('Choose a Esper cage project.');
    if(doc.version!==version)throw Error('Unsupported cage project version '+doc.version+'.');
    const m=doc.model;
    requireValue(record(m)&&vertices(m.verts),'control vertices');
    // A crossed pose must reopen even after the artist turns limits back on.
    // Only the saved model can allow crossings, never a workspace preference.
    requireValue(m.freeform===undefined||typeof m.freeform==='boolean','cage deformation mode');
    const n=m.verts.length;
    requireValue(m.pins===undefined||Array.isArray(m.pins)&&m.pins.length<=n&&
      m.pins.every(id=>index(id,n))&&new Set(m.pins).size===m.pins.length,'pinned controls');
    requireValue(Array.isArray(m.cells)&&m.cells.length>=1&&m.cells.length<=64&&m.cells.every(c=>ids(c,8,n)),'cage cells');
    requireValue(Cage.distinctCells(m.cells),'duplicate cage cell');
    requireValue(creases(m.creases,n)&&scalar(m.blend)&&m.blend>=0&&m.blend<=.65,'surface settings');
    chart(m.detail,n);frozenGuide(m.frozen);
    const top=Cage.topology(m),live=Cage.pack({...m,frozen:undefined},top);
    if(m.junctions!==undefined){
      const set=m.junctions,edges=new Set(top.edges.map(e=>Cage.key(e.ids)));
      requireValue(record(set)&&(set.widths===undefined||Array.isArray(set.widths)&&set.widths.length<=512&&set.widths.every(r=>record(r)&&ids(r.cells,2,m.cells.length)&&Array.isArray(r.uvw)&&r.uvw.length===2&&r.uvw.every(p=>vector(p)&&p.every(x=>Math.abs(x)<=8))&&scalar(r.width)&&r.width>=0&&r.width<=.65)),'local junction widths');
      requireValue(set.welds===undefined||Array.isArray(set.welds)&&set.welds.length<=192&&set.welds.every(r=>Array.isArray(r)&&r.length>0&&r.length<=768&&r.every(e=>ids(e,2,n)&&edges.has(Cage.key(e)))),'welded junction rims');
    }
    requireValue([...top.all.values()].every(f=>f.count<=2),'cell incidence');
    closedFaces(live.quads);
    const w=doc.workspace,c=w?.camera;
    requireValue(record(w)&&['curl','box','handle','horns'].includes(w.preset)&&typeof w.show==='boolean'&&
      typeof w.onSurface==='boolean'&&(w.orientation===undefined||['world','normal'].includes(w.orientation))&&index(w.material,4)&&(w.lightAngle===undefined||scalar(w.lightAngle)&&Math.abs(w.lightAngle)<=180)&&record(c)&&vector(c.target)&&
      scalar(c.yaw)&&scalar(c.pitch)&&scalar(c.span)&&c.span>0,'viewport');
    requireValue(w.autoBridge===undefined||typeof w.autoBridge==='boolean','Auto Bridge setting');
    requireValue(w.dragLimits===undefined||typeof w.dragLimits==='boolean','Drag Limits setting');
    requireValue(w.rotationPivot==null||vector(w.rotationPivot),'rotation pivot');
    requireValue((w.proportional===undefined||typeof w.proportional==='boolean')&&
      (w.preserveVolume===undefined||typeof w.preserveVolume==='boolean')&&
      (w.falloffMode===undefined||['surface','volume'].includes(w.falloffMode))&&
      (w.falloffRadius==null||Number.isFinite(w.falloffRadius)&&w.falloffRadius>0),'proportional editing settings');
    requireValue(w.symmetry==null||record(w.symmetry)&&index(w.symmetry.axis,3)&&scalar(w.symmetry.offset),'symmetry plane');
    const mode=doc.mode,expected={vertex:1,edge:2,face:4}[mode];
    requireValue(['vertex','edge','face'].includes(mode)&&Array.isArray(doc.selected)&&doc.selected.length<=1536,'selection');
    const available=mode==='face'?top.surface:mode==='edge'?top.edges:
      [...new Set(top.surface.flatMap(f=>f.ids))].map(id=>({ids:[id]}));
    const byId=new Map(available.map(item=>[Cage.key(item.ids),item]));
    const selectedItems=doc.selected.map(v=>{
      requireValue(ids(v,expected,n)&&byId.has(Cage.key(v)),'selected component');
      return byId.get(Cage.key(v));
    });
    requireValue(new Set(selectedItems).size===selectedItems.length,'selection membership');
    requireValue(selectedItems.length?index(doc.active,selectedItems.length):doc.active===-1,'active component');
    if(m.frozen&&m.detail)Subdivision.restoreTangents(m.frozen,live);
    return {model:m,workspace:w,mode,selectedItems,selection:selectedItems[doc.active]||null};
  }
  function header(workspace,mode,selectedItems,active){
    const count={vertex:1,edge:2,face:4}[mode];
    let selected=active?selectedItems.filter(item=>item.ids.length===count).map(item=>item.ids):[];
    if(active&&!selected.some(ids=>Cage.key(ids)===Cage.key(active.ids)))selected=[active.ids];
    const activeIndex=active?selected.findIndex(ids=>Cage.key(ids)===Cage.key(active.ids)):-1;
    return JSON.stringify({format:identifier,version,workspace,mode,selected,active:activeIndex});
  }
  function envelope(view,modelText){return view.slice(0,-1)+',"model":'+modelText+'}';}
  function write(model,...state){return envelope(header(...state),JSON.stringify(model));}
  // Edits replace the control positions while sharing immutable inherited
  // charts with undo. Retain only the current chart and frozen guide so the
  // text cache stays bounded independently of history length.
  function createWriter({immutableCharts=false}={}){
    let previous=null,modelText='',previousView='',revision=0;
    const charts=new Map();
    function serializeModel(model){
      if(!immutableCharts)return JSON.stringify(model);
      const fields=[];
      for(const name of ['detail','frozen'])if(!model[name])charts.delete(name);
      for(const [name,value] of Object.entries(model)){
        let json;
        if((name==='detail'||name==='frozen')&&value){
          const cached=charts.get(name);
          if(cached?.value===value)json=cached.json;
          else {json=JSON.stringify(value);charts.set(name,{value,json});}
        }else json=JSON.stringify(value);
        if(json!==undefined)fields.push(JSON.stringify(name)+':'+json);
      }
      return '{'+fields.join(',')+'}';
    }
    function prepare(model,...state){
      const view=header(...state);
      if(previous!==model||previousView!==view){
        if(previous!==model)modelText='';
        previous=model;previousView=view;revision++;
      }
      return revision;
    }
    function text(){
      if(!modelText)modelText=serializeModel(previous);
      return envelope(previousView,modelText);
    }
    return {
      prepare,text,
      invalidate(){previous=null;modelText='';},
      write(model,...state){prepare(model,...state);return text();}
    };
  }
  return {read,write,createWriter,maxBytes};
})();

// Each browser window owns a checkpoint. A new window can recover the most
// recent one without overwriting the document another window is working on.
const CageRecovery=(()=>{
  const sessionKey='esper.cage.tab',pendingKey='esper.cage.pending',reloadKey=sessionKey+'.reload';
  const pendingTimeKey=pendingKey+'.time';
  let tab,previousTab,writeVersion=0,protectedVersion=0;
  try{
    previousTab=sessionStorage.getItem(sessionKey);
    if(performance.getEntriesByType('navigation')[0]?.type==='reload')tab=sessionStorage.getItem(reloadKey);
    sessionStorage.removeItem(reloadKey);
  }catch{}
  tab||=globalThis.crypto?.randomUUID?.()||String(Date.now())+Math.random();
  // Session storage can be copied from a live window when a tab is
  // duplicated. Only a departing document hands its recovery slot over.
  globalThis.addEventListener?.('pagehide',e=>{
    if(e.isTrusted&&!e.persisted)try{sessionStorage.setItem(reloadKey,tab);}catch{}
  });
  const ready=new Promise(resolve=>{
    try{
      const r=indexedDB.open('esper-cage',1);
      r.onupgradeneeded=()=>r.result.createObjectStore('sessions',{keyPath:'id'}).createIndex('changed','changed');
      r.onsuccess=()=>resolve(r.result);
      r.onerror=r.onblocked=()=>resolve(null);
    }catch{resolve(null);}
  });
  function pending(){
    try{
      const text=sessionStorage.getItem(pendingKey);
      return text?{text,changed:Number(sessionStorage.getItem(pendingTimeKey))}:null;
    }catch{return null;}
  }
  async function available(){
    const db=await ready;
    if(db){
      const stored=await new Promise(resolve=>{
        const q=db.transaction('sessions').objectStore('sessions').count();
        q.onsuccess=()=>resolve(q.result>0);
        q.onerror=()=>resolve(false);
      }).catch(()=>false);
      if(stored)return true;
    }
    return !!pending();
  }
  async function get(previousOnly){
    const local=pending();
    if(previousOnly&&local)return local.text;
    const db=await ready;
    if(!db)return local?.text||null;
    if(previousOnly&&!previousTab)return null;
    return new Promise(resolve=>{
      const store=db.transaction('sessions').objectStore('sessions');
      const r=previousOnly?store.get(previousTab):store.index('changed').openCursor(null,'prev');
      r.onsuccess=()=>{
        const saved=previousOnly?r.result:r.result?.value;
        // Older journals have no timestamp. They still supersede the last
        // database record from this window when a later write failed.
        const useJournal=local&&(!saved||local.changed>=saved.changed||
          (!local.changed&&(saved.id===tab||saved.id===previousTab)));
        resolve((useJournal?local:saved)?.text||null);
      };
      r.onerror=()=>resolve(local?.text||null);
    }).catch(()=>local?.text||null);
  }
  async function storeCheckpoint(text,version,changed){
    const fallback=()=>version===writeVersion&&journal(text,changed);
    const db=await ready;if(!db)return fallback();
    return new Promise(resolve=>{
      const tx=db.transaction('sessions','readwrite'),store=tx.objectStore('sessions');
      store.put({id:tab,changed,text});
      const cursor=store.index('changed').openKeyCursor(null,'prev');let count=0;
      cursor.onsuccess=()=>{const row=cursor.result;if(!row)return;if(++count>12)store.delete(row.primaryKey);row.continue();};
      tx.oncomplete=()=>{
        try{
          sessionStorage.setItem(sessionKey,tab);
          if(version>=protectedVersion){
            sessionStorage.removeItem(pendingKey);sessionStorage.removeItem(pendingTimeKey);
          }
        }catch{}
        resolve(true);
      };
      tx.onabort=tx.onerror=()=>resolve(fallback());
    }).catch(fallback);
  }
  let writing=false,queued=null;
  async function drain(job){
    while(job){
      const saved=await storeCheckpoint(job.text,job.version,job.changed);
      job.resolve(saved);
      job=queued;queued=null;
    }
    writing=false;
  }
  function put(text,changed=Date.now()){
    const version=++writeVersion;
    // A stalled disk needs only this window's newest replacement. Keep the
    // edit time so another window can still own the newest recovery.
    if(queued){Object.assign(queued,{text,version,changed});return queued.result;}
    let resolve;
    const result=new Promise(r=>{resolve=r;});
    const job={text,version,changed,resolve,result};
    if(writing)queued=job;
    else {writing=true;drain(job);}
    return result;
  }
  // Navigation can tear down a page before an IndexedDB transaction commits.
  // Journal this window's latest committed edit synchronously on departure.
  function journal(text,changed=Date.now()){
    protectedVersion=writeVersion+1;
    try{sessionStorage.setItem(pendingKey,text);}catch{return false;}
    try{sessionStorage.setItem(pendingTimeKey,String(changed));}catch{}
    return true;
  }
  return {available,get,put,journal};
})();
