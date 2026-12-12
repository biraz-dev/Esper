const {once}=require('node:events');

// Playwright enables filechooser interception asynchronously for a one-shot
// listener. Acknowledge the interception in Chromium before pressing Ctrl+O.
async function openProjectWithShortcut(page,cdp,filename){
  await cdp.send('Page.enable');
  await cdp.send('Page.setInterceptFileChooserDialog',{enabled:true,cancel:!filename});
  try{
    if(!filename){
      await page.locator('#project-input').evaluate(input=>{
        delete input.dataset.trustedCancel;
        input.addEventListener('cancel',event=>{input.dataset.trustedCancel=String(event.isTrusted);},{once:true});
      });
    }
    const [[chooser]]=await Promise.all([
      once(cdp,'Page.fileChooserOpened',{signal:AbortSignal.timeout(30000)}),
      page.keyboard.press('Control+o'),
    ]);
    if(filename){
      await cdp.send('DOM.setFileInputFiles',{backendNodeId:chooser.backendNodeId,files:[filename]});
    }else{
      await page.locator('#project-input[data-trusted-cancel="true"]').waitFor({state:'attached'});
    }
  }finally{
    await cdp.send('Page.setInterceptFileChooserDialog',{enabled:false});
  }
}

module.exports={openProjectWithShortcut};
