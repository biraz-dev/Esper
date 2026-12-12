// Select from the editable quad surface. The display projection and SDF
// contacts have no bearing on which edges are connected.
const Topology = (() => {
  function select(top, seed, acrossFaces) {
    if(seed?.ids?.length!==2)return [];
    const edgesByKey=new Map(), atVertex=new Map(), facesAtEdge=new Map();
    for(const edge of top.edges){
      edgesByKey.set(Cage.key(edge.ids),edge);
      facesAtEdge.set(edge,[]);
      for(const id of edge.ids){
        if(!atVertex.has(id))atVertex.set(id,[]);
        atVertex.get(id).push(edge);
      }
    }
    const start=edgesByKey.get(Cage.key(seed.ids));
    if(!start)return [];
    for(const face of top.surface){
      const border=face.ids.map((id,i)=>edgesByKey.get(Cage.key([id,face.ids[(i+1)%4]])));
      for(const edge of border)facesAtEdge.get(edge).push(border);
    }
    function nextEdges(edge) {
      const quads=facesAtEdge.get(edge);
      if(acrossFaces)return quads.map(border=>border[(border.indexOf(edge)+2)%4]);
      const next=[];
      for(const id of edge.ids){
        const fan=atVertex.get(id);
        if(fan.length!==4)continue;
        // The other two edges turn corners in the faces incident to this edge.
        const opposite=fan.find(other=>other!==edge && !quads.some(border=>border.includes(other)));
        if(opposite)next.push(opposite);
      }
      return next;
    }
    const visited=new Set([start]);
    function walk(edge){
      const path=[];
      while(edge && !visited.has(edge)){
        path.push(edge);visited.add(edge);
        edge=nextEdges(edge).find(next=>!visited.has(next));
      }
      return path;
    }
    const [forward,backward]=nextEdges(start);
    const after=walk(forward),before=walk(backward);
    return before.reverse().concat(start,after);
  }
  const loop=(top,edge)=>select(top,edge,false);
  const ring=(top,edge)=>select(top,edge,true);
  function components(top,mode){
    if(mode==='face')return top.surface;
    if(mode==='vertex')return [...new Set(top.surface.flatMap(f=>f.ids))].sort((a,b)=>a-b).map(id=>({ids:[id]}));
    return top.edges.slice().sort((a,b)=>Math.min(...a.ids)-Math.min(...b.ids)||Math.max(...a.ids)-Math.max(...b.ids));
  }
  function changeSelection(top,mode,current,action,wasm){
    const all=components(top,mode);
    if(action==='all')return all;
    if(action==='none')return [];
    const keys=new Set(current.map(c=>Cage.key(c.ids)));
    if(action==='invert')return all.filter(c=>!keys.has(Cage.key(c.ids)));
    const start=4*top.surface.length,length=start+all.length;
    const ptr=wasm.input_ptr(length);
    const data=new Float32Array(wasm.memory.buffer,ptr,length);
    top.surface.forEach((f,i)=>data.set(f.ids,4*i));
    all.forEach((c,i)=>{data[start+i]=Number(keys.has(Cage.key(c.ids)));});
    if(!wasm.resize_selection(top.surface.length,{vertex:0,edge:1,face:2}[mode],action==='grow'))return current;
    const result=new Float32Array(wasm.memory.buffer,ptr+4*start,all.length);
    return all.filter((_,i)=>result[i]);
  }
  return {loop,ring,changeSelection};
})();
