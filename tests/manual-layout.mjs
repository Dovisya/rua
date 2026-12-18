import assert from 'node:assert/strict';
import {readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

// The URL supplies an origin only. There is no server or device connection.
const origin='http://localhost:8741';
const files=new Map([['/','index.html'],['/app.js','app.js'],['/mark.svg','mark.svg']]);
for(const file of readdirSync(new URL('../public/',import.meta.url))){
  if(file.endsWith('.css'))files.set('/'+file,file);
}
const robot={v:6,motionEnabled:true,model:'aubo_i5H',speedDegPerSec:30,linearSpeedMmPerSec:75,
  accelerationDegPerSec2:8,linearAccelerationMmPerSec2:40,
  mode:'Running',safety:'Normal',joints:[.4,-.2,-1.35,-.45,-1.5,1.2],
  tcp:[-.318419,-.273758,.69345,2.791449,-.817409,-2.184939],offset:[0,0,0,0,0,0],tick:'fixture'};
const presets=[[2.5,.5],[5,2.5],[25,5],[50,10]];
const buttons='#joints .joint button';

async function installMocks(page,state){
  // Produce a decodable local JPEG so both video canvases and their guides are exercised.
  const jpeg=Buffer.from(await page.evaluate(()=>{
    const c=document.createElement('canvas');
    c.width=320;c.height=180;
    return c.toDataURL('image/jpeg').split(',')[1];
  }),'base64');
  let seq=0;
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    if(path.startsWith('/api/jog/')||req.method()!=='GET')state.actions.push(req.method()+' '+path);
    if(url.origin!==origin||url.search||req.method()!=='GET')return route.abort();
    if(files.has(path))return route.fulfill({path:fileURLToPath(new URL('../public/'+files.get(path),import.meta.url))});
    if(path==='/api/status')return state.online?
      route.fulfill({json:{...robot,locked:state.locked,time:Date.now()}}):
      route.fulfill({status:503,json:{error:'离线测试'}});
    if(path==='/api/gripper')return route.fulfill({json:{init:1,state:1,position:800}});
    if(path==='/api/force')return route.fulfill({json:{ageMs:0,values:[1,2,3,4,5,6]}});
    if(path==='/api/camera/0'&&state.d405Lost)return route.fulfill({status:503,body:'offline'});
    if(/^\/api\/camera\/[01]$/.test(path))return route.fulfill({contentType:'image/jpeg',body:jpeg,
      headers:{'X-Age-Ms':'0','X-Frame-Id':String(++seq)}});
    return route.abort();
  });
}

async function checkScreen(page){
  const {width,height}=page.viewportSize();
  const layout=await page.evaluate(()=>{
    const selector='#joints .joint button,#steps button,#gripper button,#leaveManual,#jointMode,#tcpMode,#frames button';
    const controls=[...document.querySelectorAll(selector)].filter(b=>b.getClientRects().length).map(b=>{
      const rect=b.getBoundingClientRect();
      return {id:b.id||b.innerText,x:rect.left+scrollX,y:rect.top+scrollY,
        right:rect.right+scrollX,bottom:rect.bottom+scrollY};
    });
    return {scrollWidth:document.documentElement.scrollWidth,controls};
  });
  assert.ok(layout.scrollWidth<=width,`page width ${layout.scrollWidth} exceeds ${width}`);
  for(const b of layout.controls){
    const message=`${width}×${height}: ${JSON.stringify(b)}`;
    assert.ok(b.x>=0&&b.right<=width,message);
    if(width>=1280)assert.ok(b.y>=0&&b.bottom<=height,message);
  }
}

async function checkLabels(page,frame,level=0){
  const axes=frame?['X','Y','Z','Rx','Ry','Rz']:['J1','J2','J3','J4','J5','J6'];
  const labels=await page.locator(buttons+':visible').evaluateAll(nodes=>nodes.map(b=>({
    text:b.innerText.replace(/\s/g,''),label:b.getAttribute('aria-label')
  })));
  assert.equal(labels.length,12);
  labels.forEach(({text,label},index)=>{
    const i=Math.floor(index/2),axis=axes[i],sign=index%2?'+':'−';
    assert.ok(text.includes(axis)&&text.includes(sign),`expected ${axis} ${sign}, got ${text}`);
    if(!frame)return;
    const linear=i<3,amount=presets[level][linear?0:1];
    assert.ok(label?.includes(frame)&&label.includes(axis),`expected ${frame} ${axis}, got ${label}`);
    const value=label.match(/(\d+(?:\.\d+)?)\s*(mm|°)/);
    assert.ok(value,label);
    assert.equal(Number(value[1]),amount,label);
    assert.equal(value[2],linear?'mm':'°',label);
  });
}

async function checkCameras(page,state){
  const layouts=page.locator('#cameraLayout button:visible');
  assert.deepEqual((await layouts.evaluateAll(bs=>bs.map(b=>b.dataset.camera))).sort(),['0','1','both']);
  const select=async name=>{
    await page.click('#cameraLayout [data-camera="'+name+'"]');
    assert.equal(await page.locator('#cameraLayout [aria-pressed=true]').getAttribute('data-camera'),String(name));
  };
  const anchor=()=>page.locator(buttons).first().evaluate(b=>{
    const r=b.getBoundingClientRect();
    return [r.left+scrollX,r.top+scrollY];
  });
  const area=async index=>{
    const box=await page.locator('#camera'+index+' .frame').boundingBox();
    assert.ok(box&&box.width>0&&box.height>0,'missing camera '+index);
    return box.width*box.height;
  };
  for(const id of [0,1])await page.locator('#camera'+id+' canvas:visible').waitFor();
  await select('both');
  const position=await anchor(),original=[await area(0),await area(1)];
  for(const id of [0,1]){
    await select(id);
    const size=await area(id);
    assert.ok(size>await area(1-id),'camera '+id+' should be the main view');
    assert.ok(size>original[id],'camera '+id+' did not grow');
    assert.deepEqual(await anchor(),position,'camera layout moved J1 −');
    await checkScreen(page);

    const panel=page.locator('#camera'+id),toggle=panel.locator('.aim-toggle');
    assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-pressed'),'true');
    await panel.locator('.aim-mark').waitFor({state:'visible'});
    if(id===0){
      state.d405Lost=true;
      await panel.locator('.signal').filter({hasText:'已断流'}).waitFor();
      assert.match(await panel.locator('.no-frame').innerText(),/最后收图 \d\d:\d\d:\d\d/);
      assert.ok(await panel.locator('canvas').isHidden());
      assert.ok(await panel.locator('.aim-mark').isHidden());
      assert.ok(await page.locator('#camera1 canvas').isVisible());
      assert.deepEqual(await anchor(),position);
      state.d405Lost=false;
      await panel.locator('.aim-mark').waitFor({state:'visible'});
      assert.equal(await panel.locator('.signal').innerText(),'实时');
    }
    assert.equal(await page.getAttribute('#camera'+(1-id)+' .aim-toggle','aria-pressed'),'false');
    await panel.locator('.enlarge').click();
    await page.locator('#cameraFocus[open] #camera'+id).waitFor();
    assert.ok(await area(id)>size);
    await panel.locator('.enlarge').click();
    await page.locator('.cameras #camera'+id).waitFor();
    assert.equal(await toggle.getAttribute('aria-pressed'),'true');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    assert.ok(await panel.locator('.aim-mark').isHidden());
    assert.deepEqual(await anchor(),position);
  }
  await select('both');
  assert.deepEqual(await anchor(),position);
}

async function run(browser,width,height){
  const context=await browser.newContext({viewport:{width,height},hasTouch:width<800,
    offline:true,serviceWorkers:'block',reducedMotion:'reduce'});
  try{
    await context.route('**/*',route=>route.abort());
    const page=await context.newPage(),state={online:true,locked:false,actions:[]},errors=[];
    page.setDefaultTimeout(6000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()});
    await installMocks(page,state);
    await page.goto(origin+'/#full');
    assert.equal(await page.isVisible('#cameraLayout'),false);
    await page.click('#manual');
    await page.locator('body.single-step #cameraLayout').waitFor();
    await page.locator('#gripClose:enabled').waitFor();
    assert.ok(await page.isEnabled('#gripOpen'));
    assert.ok(await page.isVisible('#stepPhase'));
    assert.equal(await page.innerText('#stepPhase'),'就绪');
    assert.equal(await page.locator(buttons+':enabled').count(),12);
    await checkLabels(page);
    await checkScreen(page);
    await checkCameras(page,state);

    await page.click('#tcpMode');
    await checkLabels(page,'基座');
    await page.click('#toolFrame');
    for(const level of [0,1,2,3]){
      await page.click('#steps button[data-level="'+level+'"]');
      await checkLabels(page,'工具',level);
      await checkScreen(page);
    }
    await page.click('#baseFrame');
    await checkLabels(page,'基座',3);
    assert.deepEqual(state.actions,[],'changing the view or step options must never command motion');

    state.locked=true;
    await page.locator('#stepPhase').filter({hasText:/锁定/}).waitFor();
    assert.equal(await page.locator(buttons+':visible').count(),12);
    assert.equal(await page.locator(buttons+':enabled,#gripper button:enabled').count(),0);
    if(await page.isEnabled('#jointMode')){
      await page.click('#jointMode');
      await checkLabels(page);
      assert.equal(await page.locator(buttons+':enabled,#gripper button:enabled').count(),0);
      assert.match(await page.innerText('#stepPhase'),/锁定/);
    }
    await checkScreen(page);
    await page.click('#leaveManual');
    assert.equal(await page.locator('body.single-step').count(),0);
    assert.equal(await page.isVisible('#cameraLayout'),false);
    assert.equal(await page.isVisible('#gripper'),false);
    assert.match(await page.innerText('#source'),/只读/);

    state.locked=false;
    state.online=false;
    await page.locator('#state').filter({hasText:/离线/}).waitFor();
    assert.ok(await page.isDisabled('#manual'));
    await page.click('#sim');
    await page.locator(buttons).first().click();
    assert.match(await page.innerText('#event'),/模拟/);
    assert.deepEqual(state.actions,[],'layout, lock and offline simulation must never send a jog request');
    assert.deepEqual(errors,[]);
    console.log(`Isolated manual layout passed at ${width}×${height}`);
  }finally{await context.close()}
}

const browser=await chromium.launch({channel:'chrome',headless:true,
  args:['--enable-unsafe-swiftshader','--disable-background-networking']});
try{
  for(const [width,height] of [[1440,900],[1280,720],[390,844]])await run(browser,width,height);
}finally{await browser.close()}
