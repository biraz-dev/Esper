const {setTimeout:delay}=require('node:timers/promises');

// The storage read itself is asynchronous. Check its resolved value on each
// attempt so an outstanding IndexedDB request cannot satisfy the assertion.
async function waitForStorage(page,read,expected){
  const deadline=Date.now()+10000;
  do{
    if(await page.evaluate(read,expected))return;
    await delay(40);
  }while(Date.now()<deadline);
  throw Error('The expected cage checkpoint did not reach storage.');
}

module.exports={waitForStorage};
