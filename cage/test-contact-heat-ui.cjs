// The curl enters its own shank at the first angle and exits at the second.
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');
const {contactCurl,bendContact}=require('./test-support/contact-curl.cjs');

async function main(){
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
  try{
    const page=await browser.newPage({viewport:{width:1320,height:840},deviceScaleFactor:1});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(pathToFileURL(path.resolve(process.argv[2]||path.join(__dirname,'index.html'))).href);
    await page.waitForSelector('#element:not(:empty)');
    const doc=await page.evaluate(contactCurl);
    async function bend(angle){
      await bendContact(page,doc,angle);
      return page.locator('#solid').evaluate(c=>{
        const image=c.getContext('2d').getImageData(0,0,c.width,c.height).data,scale=c.height/687;
        function red(left,top,right,bottom){
          let count=0;
          const x0=Math.round(c.width/2+(left-522.5)*scale),x1=Math.round(c.width/2+(right-522.5)*scale);
          for(let y=Math.round(top*scale);y<Math.round(bottom*scale);y++)for(let x=x0;x<x1;x++){
            const i=4*(y*c.width+x),r=image[i],g=image[i+1],b=image[i+2];
            if(image[i+3]>100&&r>2.9*g&&r>2.8*b)count++;
          }
          return count/(scale*scale);
        }
        return {entering:red(450,360,650,470),shank:red(455,477,600,510),exiting:red(390,510,650,640)};
      });
    }
    const inside=await bend(-77),through=await bend(-87);
    assert.ok(inside.entering>1000,'the entering tip shows strong influence');
    assert.ok(inside.shank<=2&&inside.exiting<=2,'a buried tip must leave the visible shank cool');
    assert.ok(through.shank<=2&&through.exiting>400,'only the tip emerging from the far side turns red');
    assert.deepEqual(errors,[]);
    console.log('Surface influence stays on the entering and emerging tip through a self-contact.');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
