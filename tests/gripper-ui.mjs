import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

// No listener, SSH session or hardware. The origin is only used for the page's
// same-origin checks. Both the page and context reject unhandled requests.
const origin='http://localhost:8741';
const files=new Map([['/','index.html'],['/app.js','app.js'],['/style.css','style.css'],['/mark.svg','mark.svg']]);
const robot={v:6,motionEnabled:true,model:'aubo_i5H',locked:false,speedDegPerSec:30,linearSpeedMmPerSec:75,
  accelerationDegPerSec2:8,linearAccelerationMmPerSec2:40,
  mode:'Running',safety:'Normal',joints:[.4,-.2,-1.35,-.45,-1.5,1.2],
  tcp:[-.318419,-.273758,.69345,2.791449,-.817409,-2.184939],offset:[0,0,0,0,0,0],tick:'fixture'};
let gripper={init:0,state:-1,position:886};
const operations={
  init:{button:'#gripInit',amount:null,measured:1000},
  close:{button:'#gripClose',amount:500,measured:500},
  open:{button:'#gripOpen',amount:1000,measured:1000}
};
const calls=[],errors=[],grants=new Map();
let hold;
async function mock(route){
  const req=route.request(),url=new URL(req.url()),path=url.pathname;
  if(url.origin!==origin||url.search)return route.abort();
  if(req.method()==='GET'){
    if(files.has(path))return route.fulfill({path:fileURLToPath(new URL('../public/'+files.get(path),import.meta.url))});
    if(path==='/api/status')return route.fulfill({json:{...robot,time:Date.now()}});
    if(path==='/api/gripper'){
      if(hold?.action==='gripper')await hold.gate.promise;
      return route.fulfill({json:gripper});
    }
    if(path==='/api/force')return route.fulfill({json:{ageMs:0,values:[0,0,0,0,0,0]}});
    if(/^\/api\/camera\/[01]$/.test(path))return route.fulfill({status:503,json:{}});
    return route.abort();
  }
  const action=/^\/api\/jog\/(arm|commit|cancel)$/.exec(path)?.[1];
  if(req.method()!=='POST'||!action){
    errors.push(req.method()+' '+path);
    return route.abort();
  }
  const body=req.postDataJSON();
  calls.push({action,body});
  let reply;
  if(action==='arm'){
    const token='fixture-'+calls.length;
    grants.set(token,body);
    reply={...body,token,ttlMs:1200,angles:robot.joints};
    if(body.kind==='joint'){
      reply.from=robot.joints[body.axis-1]*180/Math.PI;
      reply.to=reply.from+body.sign*body.amount;
    }else if(body.kind==='tcp'){
      // The tests use only the first key, base X minus.
      reply.offset=robot.offset;
      reply.from=robot.tcp;
      reply.to=[...robot.tcp];
      reply.to[0]-=.025;
    }
  }else{
    const choice=grants.get(body.token);
    grants.delete(body.token);
    if(!choice)reply={error:'Unknown or reused grant'};
    else if(action==='cancel')reply={ok:true};
    else if(choice.kind==='gripper'&&operations[choice.operation]){
      reply={ok:true,kind:'gripper',operation:choice.operation,
        gripper:{init:1,state:1,position:operations[choice.operation].measured}};
    }else if(choice.kind==='joint'){
      reply={ok:true,kind:'joint',axis:choice.axis,angle:robot.joints[0]*180/Math.PI-choice.amount};
    }else if(choice.kind==='tcp'){
      reply={ok:true,kind:'tcp',axis:choice.axis,tcp:[...robot.tcp]};
      reply.tcp[0]-=.025;
    }else reply={error:'Unexpected commit'};
  }
  if(hold?.action===action)await hold.gate.promise;
  if(reply.gripper)gripper=reply.gripper;
  return route.fulfill({json:reply});
}

const browser=await chromium.launch({channel:'chrome',headless:true,
  args:['--enable-unsafe-swiftshader','--disable-background-networking']});
try{
  const context=await browser.newContext({viewport:{width:1360,height:840},hasTouch:true,
    serviceWorkers:'block',offline:true});
  await context.route('**/*',route=>route.abort());
  const page=await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()});
  await page.route('**/*',mock);
  const api=action=>origin+'/api/jog/'+action;
  const enabled=selector=>page.locator(selector+':visible:enabled').first().waitFor();
  const full=process.argv.includes('--full');
  const checkDisarmed=async()=>{
    if(full)assert.equal(await page.isVisible('#gripper'),false);
    else for(const b of Object.values(operations))assert.ok(await page.isDisabled(b.button));
    assert.equal(await page.isVisible('#gripInit'),false);
  };
  const choice=operation=>({v:6,kind:'gripper',operation,amount:operations[operation].amount,position:gripper.position});

  await page.goto(origin+(full?'/#full':'/'));
  await enabled('#manual');
  // Record even brief polling notices overwritten by the next render.
  await page.evaluate(()=>{
    window.pollNotices=[];
    const observer=new MutationObserver(records=>{
      for(const {target,addedNodes} of records){
        for(const node of [target,...addedNodes]){
          if(/开度反馈已过期|正在读取开度|等待反馈|未收到夹爪反馈/.test(node.textContent))
            window.pollNotices.push(node.textContent);
        }
      }
    });
    for(const id of ['gripState','event'])
      observer.observe(document.getElementById(id),{childList:true,characterData:true,subtree:true});
  });
  await checkDisarmed();
  const reason=page.locator('#manualReason');
  assert.equal(await reason.isVisible(),false);
  robot.motionEnabled=false;
  await page.locator('#manual:disabled').waitFor();
  assert.match(await reason.textContent(),/只读/);
  robot.motionEnabled=true;
  await enabled('#manual');
  for(const [field,bad] of [['v',5],['linearAccelerationMmPerSec2',10],['accelerationDegPerSec2',2]]){
    const value=robot[field];
    robot[field]=bad;
    await page.locator('#manual:disabled').waitFor();
    assert.match(await reason.textContent(),/协议/);
    robot[field]=value;
    await enabled('#manual');
  }
  robot.locked=true;
  await page.waitForFunction(()=>!document.querySelector('#manualReason').hidden);
  assert.match(await reason.textContent(),/锁定/);
  if(full)assert.ok(await reason.isVisible());
  assert.ok(await page.isDisabled('#manual'));
  if(full){
    await page.click('#reasonLog');
    assert.ok(await page.isVisible('#logs'));
    await page.keyboard.press('Escape');
  }
  robot.locked=false;
  await enabled('#manual');
  assert.equal(await reason.isVisible(),false);
  assert.deepEqual(calls,[],'inspecting a lock must not issue any action');
  if(full)await page.click('#sim');
  await checkDisarmed();
  await page.click('#manual');
  await enabled('#gripInit');
  await page.waitForResponse(origin+'/api/status');
  assert.ok(await page.isVisible('#gripper'));
  if(full)assert.match(await page.innerText('#gripClose'),/闭合.*50\s*%/);
  else for(const [operation,name] of [['open','打开'],['close','闭合']]){
    const {button,amount}=operations[operation];
    assert.equal(await page.innerText(button),'');
    assert.ok(await page.isVisible(button+' svg'));
    assert.equal(await page.getAttribute(button,'aria-label'),name);
    const target=(await page.getAttribute(button,'title'))?.match(/(\d+)\s*%/);
    assert.equal(Number(target?.[1]),amount/10,button);
  }
  assert.ok(await page.isDisabled('#gripOpen'));
  assert.ok(await page.isDisabled('#gripClose'));
  assert.deepEqual(calls,[],'reading an uninitialized device must not start calibration');

  for(const operation of ['init','close','open']){
    const start=calls.length,expected=choice(operation);
    const {button,measured}=operations[operation];
    await enabled(button);
    await enabled('#joints .joint button');
    hold={action:'commit',gate:Promise.withResolvers()};
    try{
      await Promise.all([page.waitForRequest(api('commit')),
        operation==='close'?page.dblclick(button,{delay:10}):page.click(button)]);
      assert.equal(await page.locator('#joints .joint button:enabled').count(),0);
      assert.equal(await page.locator('#gripper button:visible:enabled,#gripInit:visible:enabled').count(),0);
      assert.equal(await page.innerText('#stepPhase'),'执行中');
      assert.equal(await page.getAttribute(button,'data-pending'),'moving');
      if(!full){
        assert.equal(await page.getAttribute('#pad','aria-busy'),'true');
        assert.equal(await page.isVisible('#manualReason'),false);
        assert.equal(await page.locator(button).evaluate(b=>getComputedStyle(b,'::after').borderRadius),'50%');
      }
    }finally{hold.gate.resolve();hold=null}
    await enabled('#joints .joint button');
    await enabled(operation==='close'?'#gripOpen':'#gripClose');
    if(!full)assert.equal(await page.getAttribute('#pad','aria-busy'),'false');
    assert.deepEqual(calls.slice(start),[
      {action:'arm',body:expected},
      {action:'commit',body:{token:'fixture-'+(start+1),tick:robot.tick}}
    ]);
    assert.equal(gripper.position,measured);
    assert.equal(await page.isVisible('#gripInit'),false);
    if(operation==='close'){
      assert.ok(await page.isDisabled('#gripClose'));
      assert.match(await page.innerText('#stepMessage'),/闭合.*50\s*%.*已到位/);
    }else if(operation==='open')assert.match(await page.innerText('#stepMessage'),/打开.*100\s*%.*已到位/);
    if(operation!=='init')assert.match(await page.locator('#gripState').textContent(),new RegExp(measured/10+'(?:\\.0+)?\\s*%'));
  }

  // While a slow arm step owns the connection, the last reading ages past 1550 ms.
  const beforeStep=calls.length;
  hold={action:'commit',gate:Promise.withResolvers()};
  try{
    await Promise.all([page.waitForRequest(api('commit')),page.locator('#joints .joint button').first().click()]);
    await page.waitForTimeout(1650);
    await page.waitForResponse(origin+'/api/status');
    assert.equal(await page.innerText('#stepPhase'),'执行中');
    assert.ok(await page.isDisabled('#gripClose'));
    assert.ok(await page.isDisabled('#gripOpen'));
  }finally{hold.gate.resolve();hold=null}

  // The arm recovers first. Only a fresh gripper response may re-enable the fingers.
  hold={action:'gripper',gate:Promise.withResolvers()};
  try{
    await Promise.all([page.waitForRequest(origin+'/api/gripper'),enabled('#joints .joint button')]);
    assert.equal(await page.innerText('#stepPhase'),'已到位');
    assert.ok(await page.isDisabled('#gripClose'));
    assert.ok(await page.isDisabled('#gripOpen'));
    gripper={init:1,state:1,position:800};
  }finally{hold.gate.resolve();hold=null}
  await enabled('#gripClose');
  await enabled('#gripOpen');
  assert.match(await page.textContent('#gripState'),/80\s*%/);

  // Missing polls must disable both buttons. A real drop must still be visible.
  gripper={};
  await page.waitForFunction(()=>document.querySelector('#gripOpen').disabled&&document.querySelector('#gripClose').disabled);
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('rua.gripperLog'))?.[0]?.text),'未收到夹爪反馈');
  assert.equal(await page.textContent('#gripState'),'');
  gripper={init:1,state:3,position:800};
  await page.locator('#gripState').filter({hasText:'掉落'}).waitFor({state:'visible'});
  // The compact view clips routine status to one pixel for screen readers.
  assert.ok((await page.locator('#gripState').boundingBox()).height>1);
  assert.ok(await page.isDisabled('#gripClose'));
  gripper={init:1,state:1,position:1000};
  await enabled('#gripClose');
  assert.deepEqual(calls.slice(beforeStep).map(c=>c.action),['arm','commit']);
  assert.equal(calls[beforeStep].body.kind,full?'joint':'tcp');
  assert.deepEqual(await page.evaluate(()=>window.pollNotices),[]);

  // A narrower measured gap must never cause "close" to reopen the fingers.
  const completed=calls.length;
  gripper={init:1,state:1,position:490};
  await page.waitForFunction(()=>/49\s*%/.test(document.querySelector('#gripState').textContent));
  assert.ok(await page.isDisabled('#gripClose'));
  assert.ok(await page.isEnabled('#gripOpen'));
  gripper={init:1,state:1,position:1000};
  await enabled('#gripClose');
  assert.equal(calls.length,completed);

  // A pending arm precheck must block the gripper, and vice versa. Neither
  // grant may turn into a commit when focus is lost before the reply arrives.
  for(const kind of [full?'joint':'tcp','gripper']){
    if(kind==='gripper'){
      await page.setViewportSize({width:390,height:844});
      await page.tap('#manual');
      await enabled('#gripClose');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    const start=calls.length;
    await enabled('#gripClose');
    await enabled('#joints .joint button');
    hold={action:'arm',gate:Promise.withResolvers()};
    try{
      await Promise.all([page.waitForRequest(api('arm')),
        kind==='gripper'?page.tap('#gripClose'):page.locator('#joints .joint button').first().click()]);
      assert.equal(await page.locator('#joints .joint button:enabled').count(),0);
      assert.ok(await page.isDisabled('#gripClose'));
      assert.equal(await page.innerText('#stepPhase'),'预检中');
      assert.equal(await page.locator('[data-pending="check"]').count(),1);
      await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
      await checkDisarmed();
    }finally{hold.gate.resolve();hold=null}
    await enabled('#manual');
    assert.deepEqual(calls.slice(start).map(c=>c.action),['arm','cancel']);
    assert.equal(calls[start].body.kind,kind);
    if(kind==='gripper')assert.deepEqual(calls[start].body,choice('close'));
    if(kind==='tcp')assert.deepEqual(calls[start].body,{v:6,kind,axis:1,sign:-1,frame:'base',level:2,amount:25});
    assert.equal(calls[start+1].body.token,'fixture-'+(start+1));
  }
  assert.equal(grants.size,0);
  assert.deepEqual(errors,[]);
  console.log('Isolated gripper controls passed');
}finally{await browser.close()}
