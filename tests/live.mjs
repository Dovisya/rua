// Read-only live lab check. No recording, robot write endpoints or camera screenshots.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
try{
  const page=await browser.newPage({viewport:{width:1360,height:860}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/jog/**',r=>r.abort());
  const frames=[new Set(),new Set()];
  const samples=new Set();
  page.on('response',async res=>{
    if(!res.ok())return;
    if(res.url().endsWith('/api/force')){
      const r=await res.json().catch(()=>null);if(r?.seq)samples.add(r.seq);
    }
    const idx=res.url().match(/camera\/(\d)$/)?.[1];
    if(idx!=null)frames[idx].add(res.headers()['x-frame-id']);
  });
  await page.goto('http://127.0.0.1:8741/#full');
  await page.waitForTimeout(11000);
  const state=await page.evaluate(()=>({
    robot:document.querySelector('#state').textContent,
    mode:document.querySelector('#source').textContent,
    cameras:[...document.querySelectorAll('.camera')].map(p=>[p.dataset.feed,p.querySelector('.dimensions').innerText,p.querySelector('.no-frame span').innerText]),
    wrench:document.querySelector('#force').dataset.feed,
    channels:document.querySelectorAll('#force .reading').length,
    scroll:document.documentElement.scrollWidth,
    height:document.documentElement.scrollHeight
  }));
  console.log(state,'unique preview frames:',frames.map(s=>s.size),'wrench samples:',samples.size,'errors:',errors);
  assert.equal(state.mode,'实时只读');
  assert.equal(state.channels,6);assert.ok(samples.size>3);
  assert.equal(state.wrench,'live');assert.ok(frames[0].size>3);
  assert.deepEqual(errors,[]);
  await page.click('#camera0 .enlarge');
  assert.ok(await page.isVisible('dialog#cameraFocus canvas'));
  await page.keyboard.press('Escape');
  await page.click('#connect');
  await page.click('#pauseFeeds');
  assert.equal(await page.innerText('#force .signal'),'已暂停');
  console.log('Expanded camera, pause and read-only mode passed');
}finally{await browser.close()}
