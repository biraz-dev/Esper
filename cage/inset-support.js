// Carry a local inset's subdivision of its parent cell through a Move. Recover
// the parent from shared quad IDs so saved cages need no extra edit history.
const InsetSupport=(()=>{
  function weights(model,ids,pins,initial){
    if(model.cells.length<2)return null;
    const {cells,verts}=model,selected=new Set(ids),locked=new Set(pins);
    const w=initial?Array.from(initial):verts.map((_,i)=>Number(selected.has(i))),faces=Cage.faces;
    const sides=new Map(),insetCells=new Set();
    for(const [ci,c] of cells.entries())for(const [fi,slots] of faces.entries()){
      const key=Cage.key(slots.map(s=>c[s]));
      if(!sides.has(key))sides.set(key,[]);
      sides.get(key).push([ci,fi]);
    }
    const links=cells.map((c,ci)=>faces.map(slots=>sides.get(Cage.key(slots.map(s=>c[s]))).find(([other])=>other!==ci)));
    function opposite(link,id){
      const [ci,fi]=link,cell=cells[ci];return cell[cell.indexOf(id)^(1<<(fi>>1))];
    }
    function set(id,value){if(!locked.has(id)&&!selected.has(id))w[id]=Math.max(w[id],value);}
    const perimeter=q=>q.reduce((sum,id,i)=>sum+Cage.length(Cage.add(verts[id],verts[q[(i+1)%4]],-1)),0);
    const shells=[];
    for(const [ci,core] of cells.entries()){
      if(links[ci].filter(Boolean).length<5)continue;
      for(let face=0;face<6;face++){
        const rim=faces[face],axis=1<<(face>>1),outer=[];
        // Five collar cells must agree on the eight corners of one parent.
        // Neighbors in a regular grid lead to different outer corners.
        for(let s=0;s<8;s++){
          const incident=[0,1,2].map(k=>2*k+((s>>k)&1)).filter(fi=>fi!==face);
          const across=incident.map(fi=>links[ci][fi]&&opposite(links[ci][fi],core[s]));
          if(across[0]==null||!across.every(id=>id===across[0]))break;
          outer.push(across[0]);
        }
        if(new Set(outer).size!==8||outer.some(id=>core.includes(id)))continue;
        const cap=rim.map(s=>core[s]),border=rim.map(s=>outer[s]);
        const panel=model.detail?.panels?.find(p=>Cage.key(p.cap)===Cage.key(cap));
        const ratio=panel?Math.sqrt(panel.borderWeight):perimeter(cap)/perimeter(border);
        // A completely collapsed parent has no measurable perimeter.
        const t=Number.isNaN(ratio)?0:(1-Math.max(0,Math.min(1,ratio)))/2;
        shells.push({cap,border,back:rim.map(s=>outer[s^axis]),inside:rim.map(s=>core[s^axis]),t});
        insetCells.add(ci);
        links[ci].forEach((link,fi)=>{if(link&&fi!==face)insetCells.add(link[0]);});
        break;
      }
    }
    const layers=[];
    for(const [ci,c] of cells.entries()){
      if(insetCells.has(ci))continue;
      const attached=links[ci].flatMap((v,fi)=>v?[fi]:[]);
      if(attached.length!==1)continue;
      const f=attached[0],mask=1<<(f>>1),root=faces[f].map(s=>c[s]),tip=faces[f].map(s=>c[s^mask]);
      // An attached shallow terminal layer has four new tip controls. A
      // through-bridge, neighboring solid, or long limb stays independent.
      if(Math.min(...tip)<=Math.max(...root))continue;
      const depth=root.reduce((sum,id,i)=>sum+Cage.length(Cage.add(verts[id],verts[tip[i]],-1)),0);
      if(depth<.5*perimeter(root))layers.push({root,tip});
    }
    const mix=(a,i,t)=>w[a[i]]*(1-t)**2+(w[a[(i+1)%4]]+w[a[(i+3)%4]])*t*(1-t)+w[a[(i+2)%4]]*t*t;
    for(const {cap,border,back,inside,t} of shells){
      cap.forEach((id,i)=>set(id,mix(border,i,t)));
      inside.forEach((id,i)=>set(id,.5*(w[cap[i]]+mix(back,i,t))));
    }
    for(const {root,tip} of layers)tip.forEach((id,i)=>set(id,w[root[i]]));
    return w.some((v,i)=>v>(initial?.[i]??Number(selected.has(i))))?w:null;
  }
  return {weights};
})();
