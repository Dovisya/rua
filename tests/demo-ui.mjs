// Exercise the single file offline. No dashboard, network bridge or devices.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

const file=new URL('../仿真控制平台.html',import.meta.url);
const capture=process.argv.includes('--screenshots');
const dir=capture?mkdtempSync(path.join(tmpdir(),'rua-sim-')):null;
if(dir)console.log(dir);
const browser=await chromium.launch({channel:'chrome',headless:true,
  args:['--enable-unsafe-swiftshader','--disable-background-networking']});
try{
  const context=await browser.newContext({offline:true,serviceWorkers:'block',viewport:{width:1440,height:900}});
  const page=await context.newPage(),errors=[],connections=[];
  page.setDefaultTimeout(7500);
  page.on('pageerror',error=>errors.push(String(error)));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  page.on('request',req=>{if(req.url()!==file.href)connections.push(req.url())});
  await page.goto(file.href);
  assert.deepEqual(errors,[]);
  assert.equal(await page.innerText('h1'),'仿真控制平台');
  assert.equal(await page.locator('.camera canvas:visible').count(),2);
  assert.equal(await page.locator('#joints button:visible').count(),12);
  assert.equal(await page.locator('#fingers button:visible').count(),2);
  assert.doesNotMatch(await page.innerText('body'),/关节|微调|精调|粗调|真机|工控机/);
  const shot=async name=>{
    if(capture)await page.screenshot({path:path.join(dir,name+'.png')});
  };
  const click=async selector=>{
    await page.click(selector);
    await page.waitForSelector('#pad[aria-busy="false"]');
    assert.equal(await page.locator('#response[data-error]').count(),0);
  };
  await shot('desktop');
  const axis=(name,sign)=>'[data-axis="'+name+'"][data-sign="'+sign+'"]';
  for(let i=0;i<4;i++)await click(axis('Z','minus'));
  await click('#gripClose');
  assert.equal(await page.innerText('#gripState'),'已夹持');
  await click(axis('Z','plus'));
  await click(axis('Z','plus'));
  assert.equal(await page.innerText('#gripState'),'已夹持');
  await shot('lift');
  await click('#gripOpen');
  assert.equal(await page.innerText('#gripState'),'已打开');
  await page.click('#demoReset');
  assert.equal(await page.innerText('#response'),'');
  await page.emulateMedia({reducedMotion:'reduce'});
  for(const name of ['X','Y','Z','Rx','Ry','Rz']){
    for(const sign of ['minus','plus']){
      await click(axis(name,sign));
      const expected=sign==='minus'?'−':'+';
      const amount=name.length===1?'25 mm':'5°';
      assert.ok((await page.innerText('#response')).includes(name+' '+expected+amount));
    }
  }
  await page.click('#demoReset');
  await page.locator('.enlarge').last().click();
  await page.waitForSelector('#cameraFocus[open] canvas');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#cameraFocus:not([open])',{state:'attached'});
  for(const [width,height] of [[1280,720],[1024,768],[768,1024],[390,844],[320,720]]){
    await page.setViewportSize({width,height});
    await page.waitForFunction(()=>[...document.querySelectorAll('canvas')].every(c=>c.width>0&&Math.abs(c.width-c.clientWidth)<1));
    const fits=await page.evaluate(()=>({
      width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight,
      clipped:[...document.querySelectorAll('#desk button')].filter(b=>b.scrollWidth>b.clientWidth+1).map(b=>b.innerText)
    }));
    await shot('size-'+width);
    assert.ok(fits.width<=width&&fits.height<=height,JSON.stringify({width,height,fits}));
    assert.deepEqual(fits.clipped,[]);
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(connections,[]);
  console.log('Offline HTML passed: 12 axes controls, grasp / lift / release, reset, enlarged views and layouts. No remote requests.',fileURLToPath(file));
}finally{await browser.close()}
