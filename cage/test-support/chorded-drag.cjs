// Chrome delivers the primary lift as pointermove while the middle button
// remains down. The last pointerup is deliberately at a different location.
async function chordedDrag(cdp,points,checkLift=()=>{}){
  const packet=(type,p,button,buttons)=>cdp.send('Input.dispatchMouseEvent',{
    type,pointerType:'pen',x:p.x,y:p.y,button,buttons,clickCount:type==='mouseMoved'?0:1,
  });
  const start=points[0],end=points.at(-1),tail={x:end.x+24,y:end.y+9};
  await packet('mousePressed',start,'left',1);
  await packet('mousePressed',start,'middle',5);
  for(const p of points.slice(1,-1))await packet('mouseMoved',p,'none',5);
  await packet('mouseReleased',end,'left',4);
  try{await checkLift();}finally{
    await packet('mouseMoved',tail,'none',4);
    await packet('mouseReleased',tail,'middle',0);
  }
}
module.exports={chordedDrag};
