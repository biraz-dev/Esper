// The timeline stays in the editor's undo stack. Read it on opening so
// dragging and other per-frame operations spend no time building menu rows.
const EditHistoryMenu=(()=>{
  function create(trigger,panel,state,travel){
    const list=panel.querySelector('[role=list]');
    function close(focus=false){
      if(panel.hidden)return;
      panel.hidden=true;trigger.setAttribute('aria-expanded','false');
      if(focus)trigger.focus();
    }
    function refresh(){
      if(panel.hidden)return;
      const {labels,current}=state(),rows=document.createDocumentFragment();
      labels.forEach((label,i)=>{
        const li=document.createElement('div'),button=document.createElement('button');
        li.setAttribute('role','listitem');button.type='button';button.textContent=label;button.dataset.step=i;
        if(i===current)button.setAttribute('aria-current','step');
        if(i>current)button.classList.add('future');
        li.append(button);rows.append(li);
      });
      list.replaceChildren(rows);
    }
    function align(){
      if(panel.hidden)return;
      const r=trigger.getBoundingClientRect();
      panel.style.left=Math.max(8,Math.min(innerWidth-panel.offsetWidth-8,r.right-panel.offsetWidth))+'px';
      panel.style.top=Math.max(8,Math.min(innerHeight-panel.offsetHeight-8,r.bottom+5))+'px';
    }
    trigger.onclick=()=>{
      if(!panel.hidden){close();return;}
      panel.hidden=false;trigger.setAttribute('aria-expanded','true');refresh();align();
      list.querySelector('[aria-current]').focus({preventScroll:true});
      list.querySelector('[aria-current]').scrollIntoView({block:'nearest'});
    };
    list.addEventListener('click',e=>{
      const button=e.target.closest('[data-step]');if(!button)return;
      close(true);travel(Number(button.dataset.step));
    });
    panel.addEventListener('keydown',e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);return;}
      const buttons=[...list.querySelectorAll('button')],i=buttons.indexOf(document.activeElement);
      const next={ArrowUp:Math.max(0,i-1),ArrowDown:Math.min(buttons.length-1,i+1),Home:0,End:buttons.length-1}[e.key];
      if(next!==undefined){e.preventDefault();e.stopPropagation();buttons[next].focus();}
    });
    document.addEventListener('pointerdown',e=>{if(!panel.contains(e.target)&&!trigger.contains(e.target))close();},true);
    document.addEventListener('focusin',e=>{if(!panel.contains(e.target)&&!trigger.contains(e.target))close();});
    window.addEventListener('resize',align);
    return {refresh};
  }
  return {create};
})();
