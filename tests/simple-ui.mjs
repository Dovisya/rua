import assert from 'node:assert/strict';
import {readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

// The URL supplies an origin only. Routes and an offline context isolate this
// test from the running dashboard, SSH, cameras and controller.
const origin='http://localhost:8741';
const assets=new Map([['/','index.html'],['/app.js','app.js'],['/mark.svg','mark.svg']]);
for(const file of readdirSync(new URL('../public/',import.meta.url))){
  if(file.endsWith('.css'))assets.set('/'+file,file);
}
const robot={v:6,motionEnabled:true,model:'aubo_i5H',speedDegPerSec:30,linearSpeedMmPerSec:75,
  accelerationDegPerSec2:8,linearAccelerationMmPerSec2:40,
  mode:'Running',safety:'Normal',joints:[.4,-.2,-1.35,-.45,-1.5,1.2],
  tcp:[-.318419,-.273758,.69345,2.791449,-.817409,-2.184939],offset:[0,0,0,0,0,0],tick:'fixture'};
const axes='#joints .joint button';
const cameras=['#camera0 canvas','#camera1 canvas'];
const controls=['#leaveManual','#gripOpen','#gripClose'];
const settings=['#jointMode','#tcpMode','#baseFrame','#toolFrame','#steps button'];

async function mock(page,state){
  const jpeg=Buffer.from(await page.evaluate(()=>{
    const c=document.createElement('canvas');
    c.width=320;c.height=180;
    return c.toDataURL('image/jpeg').split(',')[1];
  }),'base64');
  let seq=0;
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    if(path.startsWith('/api/jog/')||req.method()!=='GET'){
      state.actions.push(req.method()+' '+path);
      return route.abort();
    }
    if(url.origin!==origin||url.search)return route.abort();
    if(assets.has(path))return route.fulfill({path:fileURLToPath(new URL('../public/'+assets.get(path),import.meta.url))});
    if(!state.online&&path.startsWith('/api/'))return route.fulfill({status:503,json:{offline:true,error:'离线测试'}});
    if(path==='/api/status')return route.fulfill({json:{...robot,sessionId:state.sessionId,
      offset:state.offset,locked:state.locked,time:Date.now()}});
    if(path==='/api/gripper')return route.fulfill({json:{init:1,state:state.dropped?3:1,position:800}});
    if(path==='/api/force')return route.fulfill({json:{ageMs:0,values:[1,2,3,4,5,6]}});
    if(/^\/api\/camera\/[01]$/.test(path))return route.fulfill({contentType:'image/jpeg',body:jpeg,
      headers:{'X-Age-Ms':'0','X-Frame-Id':state.sessionId+'-'+(++seq)}});
    return route.abort();
  });
}

// Disarmed controls may be absent, hidden or disabled. Never click them.
function noActions(){
  return [...document.querySelectorAll('#joints button,#gripper button,#gripInit')].every(b=>
    b.matches(':disabled')||b.closest('[inert]')||!b.getClientRects().length||getComputedStyle(b).visibility==='hidden');
}
async function disarmed(page){
  await page.locator('body:not(.single-step)').waitFor();
  assert.ok(await page.evaluate(noActions),'motion controls remained available while disarmed');
}
async function checkScreen(page,active){
  const {width,height}=page.viewportSize();
  const required=active?[...cameras,...controls]:[...cameras,'#manual'];
  for(const selector of required)await page.locator(selector).waitFor({state:'visible'});
  assert.doesNotMatch(await page.innerText('body'),
    /真机|工控机|AUBO|GoPro|D405|Elgato|三维|日志|示教点位|(?:\d{1,3}\.){3}\d{1,3}|\bIP\b|仅限现场|核对路径|实体急停|网页无法急停/);
  assert.deepEqual(await page.locator('#views h2').allTextContents(),['01工作区全景','02夹爪近景']);
  assert.equal(await page.locator('#scene canvas:visible').count(),0);
  for(const selector of settings)assert.equal(await page.locator(selector+':visible').count(),0,selector);
  assert.equal(await page.isVisible('#gripInit'),false);
  // The stripped page keeps only these control labels visible. Headings,
  // camera names, connection status and step feedback stay out of sight.
  const visible=await page.evaluate(()=>{
    const words=[];
    for(const el of document.querySelectorAll('#desk *')){
      const style=getComputedStyle(el),box=el.getBoundingClientRect();
      if(style.display==='none'||style.visibility==='hidden'||style.clipPath==='inset(50%)'||!box.width||!box.height)continue;
      const own=[...el.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent.trim()).filter(Boolean).join(' ');
      if(own)words.push(own);
    }
    return [...new Set(words)].sort();
  });
  assert.deepEqual(visible,['X −','X +','Y −','Y +','Z −','Z +','Rx −','Rx +','Ry −','Ry +','Rz −','Rz +'].sort());
  for(const id of ['#gripOpen','#gripClose']){
    assert.ok(await page.isVisible(id+' svg'));
    assert.equal(await page.innerText(id),'');
  }
  assert.match(await page.getAttribute('#manual','aria-label'),/实体单步/);
  assert.equal(await page.locator('#manual svg[aria-hidden="true"]').count(),1);
  assert.equal(await page.locator('#manual svg rect').count(),0,'the old padlock is still visible');
  assert.equal(await page.getAttribute('#pad','aria-busy'),'false');
  assert.match(await page.getAttribute('#leaveManual','aria-label'),/退出实体单步/);
  assert.equal(await page.locator('#desk h1,#desk .desk-frame,#desk #manualTag,#desk #openDemo').count(),0);
  if(active){
    assert.equal(await page.locator(axes+':visible:enabled').count(),12);
    for(const id of ['#gripOpen','#gripClose'])assert.ok(await page.isEnabled(id),id);
    assert.match(await page.locator('#gripState').textContent(),/80\s*%/);
  }
  const open=await page.locator('#gripOpen').boundingBox(),close=await page.locator('#gripClose').boundingBox();
  assert.ok(Math.max(close.x-open.x-open.width,close.y-open.y-open.height)>=6,'grip controls too close');
  const layout=await page.evaluate(selectors=>({
    width:document.documentElement.scrollWidth,
    boxes:[...document.querySelectorAll(selectors)].map(el=>{
      const r=el.getBoundingClientRect();
      return {id:el.id||el.innerText||el.closest('article')?.id,
        left:r.left+scrollX,right:r.right+scrollX,top:r.top+scrollY,bottom:r.bottom+scrollY};
    })
  }),[...required,...(active?[axes]:[])].join(','));
  assert.ok(layout.width<=width,`page width ${layout.width} exceeds ${width}`);
  for(const b of layout.boxes){
    const note=`${width}×${height} ${JSON.stringify(b)}`;
    assert.ok(b.left>=-.5&&b.right<=width+.5&&b.right>b.left,note);
    if(width>=1280)assert.ok(b.top>=-.5&&b.bottom<=height+.5,note);
  }
}
async function labels(page){
  const names=['X','Y','Z','Rx','Ry','Rz'];
  const rows=await page.locator('#joints .joint:visible').evaluateAll(nodes=>nodes.map(row=>
    [...row.querySelectorAll('button')].map(b=>({
      text:b.innerText.replace(/\s/g,'').replace('-','−'),label:b.getAttribute('aria-label')
    }))));
  assert.equal(rows.length,6);
  for(const [i,buttons] of rows.entries()){
    assert.equal(buttons.length,2);
    for(const [sign,direction] of [['−','减小'],['+','增大']]){
      const name=names[i],linear=i<3;
      const button=buttons.find(b=>b.text.includes(name+sign));
      assert.ok(button,`missing ${name} ${sign}`);
      const label=button.label;
      assert.ok(label?.includes(name)&&label.includes(direction)&&label.includes('基座'),label);
      const amount=label.match(/(\d+(?:\.\d+)?)\s*(mm|°)/);
      assert.ok(amount,label);
      assert.equal(Number(amount[1]),linear?25:5,label);
      assert.equal(amount[2],linear?'mm':'°',label);
    }
  }
}

async function simulation(browser){
  const context=await browser.newContext({offline:true,serviceWorkers:'block',reducedMotion:'reduce'});
  try{
    const page=await context.newPage(),unexpected=[];
    page.setDefaultTimeout(7500);
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin===origin&&assets.has(url.pathname))
        return route.fulfill({path:fileURLToPath(new URL('../public/'+assets.get(url.pathname),import.meta.url))});
      unexpected.push(url.pathname);
      return route.abort();
    });
    await page.goto(origin+'/#sim');
    await page.waitForSelector('#demoReset:enabled');
    assert.equal(await page.innerText('h1'),'仿真控制平台');
    assert.equal(await page.locator('#manual,#connect').count(),0);
    assert.equal(await page.locator('.camera canvas:visible').count(),2);
    for(let i=0;i<4;i++)await page.click('[data-axis="Z"][data-sign="minus"]');
    await page.click('#gripClose');
    await page.waitForSelector('#pad[aria-busy="false"]');
    assert.equal(await page.innerText('#gripState'),'已夹持');
    assert.deepEqual(unexpected,[]);
    console.log('Web simulation passed without device requests');
  }finally{await context.close()}
}

async function run(browser,width,height){
  const context=await browser.newContext({viewport:{width,height},hasTouch:width<800,
    offline:true,serviceWorkers:'block',reducedMotion:'reduce'});
  try{
    await context.route('**/*',route=>route.abort());
    const page=await context.newPage(),state={online:true,sessionId:'initial',locked:false,offset:robot.offset,actions:[]},errors=[];
    page.setDefaultTimeout(6500);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',async dialog=>{errors.push(dialog.message());await dialog.dismiss()});
    await mock(page,state);
    const activate=async()=>{
      await page.locator('#manual:enabled').waitFor();
      if(width<800)await page.tap('#manual');
      else await page.click('#manual');
      await page.locator('body.single-step').waitFor();
      await page.locator('#gripClose:enabled').waitFor();
      await labels(page);
    };
    await page.goto(origin+'/');
    await page.locator('#manual:enabled').waitFor();
    await disarmed(page);
    await checkScreen(page,false);

    for(const panel of ['#camera0','#camera1']){
      await page.click(panel+' .enlarge');
      await page.locator('#cameraFocus[open] '+panel+' canvas').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#views '+panel).waitFor();
    }
    state.locked=true;
    await page.locator('#manual:disabled').waitFor();
    await page.locator('#manualReason').waitFor({state:'visible'});
    assert.match(await page.innerText('#manualReasonText'),/已锁定.*尚未确认完成.*请勿重发/);
    assert.equal(await page.getAttribute('#pad','aria-busy'),'false');
    assert.ok((await page.locator('#manualReason').boundingBox()).width>80);
    await disarmed(page);
    state.locked=false;
    await activate();
    await checkScreen(page,true);
    state.dropped=true;
    await page.locator('#gripState[data-warning]').filter({hasText:'掉落'}).waitFor();
    assert.ok((await page.locator('#gripState').boundingBox()).width>80);
    state.dropped=false;
    await page.locator('#gripClose:enabled').waitFor();
    // A missing offset disables TCP. Do not silently fall back to joint motion.
    state.offset=null;
    await page.locator(axes+':disabled').nth(11).waitFor();
    assert.equal(await page.locator(axes+':enabled').count(),0);
    await labels(page);
    state.offset=robot.offset;
    await page.locator(axes+':enabled').nth(11).waitFor();
    await labels(page);
    await checkScreen(page,true);
    assert.deepEqual(state.actions,[]);
    await page.click('#leaveManual');
    await disarmed(page);

    await activate();
    state.locked=true;
    await page.waitForFunction(noActions);
    await page.locator('#stepFeedback[data-phase="locked"]').waitFor();
    assert.match(await page.innerText('#stepMessage'),/尚未确认完成.*勿重发/);
    if(await page.isVisible('body.single-step'))await page.click('#leaveManual');
    await disarmed(page);
    state.locked=false;
    await activate();
    await page.keyboard.press('Escape');
    await disarmed(page);
    await activate();
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    await disarmed(page);

    // A new tunnel can replace the previous one entirely between status polls.
    await activate();
    state.sessionId='replacement';
    await disarmed(page);
    assert.ok(await page.isEnabled('#manual'));
    assert.deepEqual(state.actions,[]);

    await activate();
    state.online=false;
    await disarmed(page);
    assert.ok(await page.isDisabled('#manual'));
    for(const camera of cameras){
      await page.locator(camera).waitFor({state:'hidden'});
      assert.equal(await page.getAttribute(camera,'data-frame-id'),null);
    }
    state.sessionId='restored';
    state.online=true;
    for(const camera of cameras)await page.locator(camera+'[data-frame-id^="restored-"]:visible').waitFor();
    await page.locator('#manual:enabled').waitFor();
    await page.waitForResponse(origin+'/api/status');
    await disarmed(page);
    await checkScreen(page,false);
    assert.deepEqual(state.actions,[],'restoring both feeds must not issue any actions');
    await activate();
    await checkScreen(page,true);
    await page.click('#leaveManual');
    await disarmed(page);
    assert.deepEqual(state.actions,[],'session and connection changes must not send actions');
    assert.deepEqual(errors,[]);
    console.log(`Offline simple UI passed at ${width}×${height}`);
  }finally{await context.close()}
}

const browser=await chromium.launch({channel:'chrome',headless:true,
  args:['--enable-unsafe-swiftshader','--disable-background-networking']});
try{
  await simulation(browser);
  for(const [width,height] of [[1440,900],[1280,720],[390,844]])await run(browser,width,height);
}finally{await browser.close()}
