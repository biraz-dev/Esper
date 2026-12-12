// Closed hexahedral strip. A half turn reverses the cut direction at the seam.
function tube(n,turn=0){
  const model={verts:[],cells:[],creases:{},blend:.24};
  for(let i=0;i<n;i++){
    const angle=2*Math.PI*i/n,twist=turn*Math.PI/2*i/n;
    for(let j=0;j<4;j++){
      const u=(j&1)?.42:-.42,v=(j&2)?.42:-.42;
      const r=4+u*Math.cos(twist)-v*Math.sin(twist),y=u*Math.sin(twist)+v*Math.cos(twist);
      model.verts.push([r*Math.cos(angle),y,r*Math.sin(angle)]);
    }
    model.cells.push(Array.from({length:8},(_,j)=>{
      if(i<n-1||j<4)return 4*i+j;
      const k=j-4;
      return turn===2?k^3:turn===1?(1-(k>>1))+2*(k&1):k;
    }));
  }
  return model;
}
module.exports={tube};
