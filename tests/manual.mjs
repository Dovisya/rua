import {chromium} from 'playwright';
import {createServer} from '../server.js';
import {fixture} from './fixture.js';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {controlServer} from '../ipc/robot.js';
import {request} from '../bridge.js';
import {mkdtempSync,rmdirSync} from 'node:fs';
import {Euler,Quaternion,Vector3} from 'three';
import {levels} from '../step.js';

const rad=Math.PI/180;
assert.deepEqual(levels.map(({mm,deg})=>[mm,deg]),[[2.5,.5],[5,2.5],[25,5],[50,10]]);
// An independent orientation reference avoids comparing Euler components at a wrap.
function checkLine(before,target,{axis,frame,sign,amount}){
  assert.equal(target.length,6);
  assert.ok(target.every(Number.isFinite));
  const orientation=q=>new Quaternion().setFromEuler(new Euler(q[3],q[4],q[5],'ZYX'));
  const xyz=new Vector3().fromArray(before);
  const rotation=orientation(before);
  const basis=new Vector3().setComponent((axis-1)%3,1);
  if(axis<=3){
    if(frame==='tool')basis.applyQuaternion(rotation);
    xyz.addScaledVector(basis,sign*amount/1000);
  }else{
    const increment=new Quaternion().setFromAxisAngle(basis,sign*amount*rad);
    if(frame==='tool')rotation.multiply(increment);
    else rotation.premultiply(increment);
  }
  assert.ok(xyz.distanceTo(new Vector3().fromArray(target))<1e-7,'TCP translation mismatch');
  assert.ok(rotation.angleTo(orientation(target))<1e-6,'TCP rotation mismatch');
}
// A separate loopback port and private Unix socket. No SSH or real controller.
const f=fixture({now:Date.now,sleep:ms=>new Promise(r=>setTimeout(r,ms))});
const dir=mkdtempSync('/tmp/rua-test-');
const control=controlServer(f.jog,async()=>({...f.s,ms:1}),true);
control.listen(dir+'/test');
await once(control,'listening');
const actions=[],arms=[],sessionHeaders=[];
const sessionId='isolated-manual-fixture';
let hold;
const server=createServer(async(path,body,signal)=>{
  if(path==='/api/force')return {code:200,headers:{},body:JSON.stringify({ageMs:0,values:[1,2,3,4,5,6]})};
  if(path.startsWith('/api/camera/'))return {code:503,headers:{'x-camera-error':'no-signal'}};
  if(path.startsWith('/api/jog/'))actions.push(path.split('/').pop());
  if(path==='/api/jog/arm')arms.push({...body});
  const reply=await request(dir+'/test',path,body,signal);
  if(path==='/api/jog/arm'&&hold){
    const gate=hold;
    gate.ready.resolve({signal,grant:JSON.parse(reply.body)});
    await gate.release.promise;
  }
  return reply;
},()=>false,{id:()=>sessionId},true);
server.listen(0,'127.0.0.1');
await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
server.prependListener('request',req=>{
  if(req.url.startsWith('/api/jog/'))sessionHeaders.push(req.headers['x-rua-session']);
  req.headers.host='127.0.0.1:8741';
  if(req.headers.origin===base)req.headers.origin='http://127.0.0.1:8741';
});
let browser;
try{
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1360,height:840}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',async d=>{errors.push('Unexpected browser dialog: '+d.message());await d.dismiss()});
  page.setDefaultTimeout(5000);
  await page.addInitScript(()=>{
    window.modalCount=0;
    const show=HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal=function(...args){
      window.modalCount++;
      return show.apply(this,args);
    };
  });
  const full=process.argv.includes('--full');
  await page.goto(base+(full?'/#full':'/'));
  await page.click('#manual');
  assert.equal(await page.isVisible('#simActions'),false);
  assert.equal(await page.isVisible('#realStep'),full);
  assert.match(await page.innerText('#realStepSize'),/\b30°\/s/);
  if(full)await page.waitForFunction(()=>document.querySelector('#force .force-cell:first-child .reading')?.innerText==='1.00');
  await page.waitForFunction(()=>document.querySelector('#camera1 .signal')?.innerText==='无信号');
  const joint=i=>page.locator('.joint:visible button:visible').nth(i);
  const setLevel=i=>page.click('#steps button[data-level="'+i+'"]');
  const totals=()=>[f.moves.length,f.lines.length];
  await joint(0).evaluate(button=>button.click());
  assert.equal(actions.length,0);
  async function singleStep(i,kind,frame,level,double=false){
    const [joints,lines]=totals(), start=actions.length, firstArm=arms.length;
    const before=[...(kind==='joint'?f.s.target:f.s.tcp)];
    const axis=Math.floor(i/2)+1, sign=i%2?1:-1;
    const amount=kind==='tcp'&&axis<=3?levels[level].mm:levels[level].deg;
    const choice={v:6,kind,axis,sign,frame,level,amount};
    if(!full){
      const name=['X','Y','Z','Rx','Ry','Rz'][axis-1];
      const text=(await joint(i).innerText()).replace(/\s/g,'').replace('-','−');
      assert.ok(text.includes(name+(sign>0?'+':'−')),text);
      const label=await joint(i).getAttribute('aria-label');
      assert.ok(label?.includes('基座')&&label.includes(name)&&label.includes(sign>0?'增大':'减小'),label);
      assert.ok(label.replace(/\s/g,'').includes(amount+(axis<=3?'mm':'°')),label);
    }
    const [response]=await Promise.all([
      page.waitForResponse(base+'/api/jog/commit'),
      double?joint(i).dblclick({delay:10}):joint(i).click()
    ]);
    const result=await response.json();
    assert.ok(result.ok,JSON.stringify(result));
    await page.waitForFunction(()=>['stepMessage','event'].every(id=>
      document.getElementById(id)?.innerText.includes('已到位')));
    if(full)assert.equal(await page.isVisible('#stepMessage'),true);
    assert.equal(await page.innerText('#stepPhase'),'已到位');
    if(kind==='tcp')assert.ok((await page.innerText('#stepMessage')).includes(
      (axis<=3?'实测位移 ':'实测转角 ')+amount.toFixed(2)+(axis<=3?' mm':'°')));
    assert.equal(await page.locator('dialog[open]').count(),0);
    await page.waitForTimeout(950);
    assert.deepEqual(actions.slice(start),['arm','commit']);
    assert.deepEqual(arms.slice(firstArm),[choice]);
    if(kind==='joint'){
      assert.deepEqual(totals(),[joints+1,lines]);
      before[axis-1]+=sign*amount*rad;
      assert.deepEqual(f.moves[joints],[before,8*rad,30*rad,0,0]);
    }else{
      assert.deepEqual(totals(),[joints,lines+1]);
      checkLine(before,f.lines[lines][0],choice);
      assert.deepEqual(f.lines[lines].slice(1),axis<=3?[.04,.075,0,0]:[8*rad,30*rad,0,0]);
    }
  }
  if(full){
    // Exercise defaults before touching either the mode or the level selector.
    for(let i=0;i<12;i++)await singleStep(i,'joint','base',0);
    await singleStep(5,'joint','base',0,true);
    for(const level of [0,1,2,3]){
      await setLevel(level);
      await singleStep(level,'joint','base',level);
    }
    await page.click('#tcpMode');
    assert.match(await page.innerText('#realStepSize'),/\b75\s*mm\/s.*\b30°\/s/);
    for(const id of ['#realStep','#stepTip','#manualNotice p'])
      assert.doesNotMatch(await page.innerText(id),/(?<![\d.])5°/);
    for(let i=0;i<12;i++)await singleStep(i,'tcp','base',0);
    await page.click('#toolFrame');
    for(const level of [1,2,3,0]){
      await setLevel(level);
      // One linear and one angular command per level in tool coordinates.
      await singleStep(level,'tcp','tool',level);
      await singleStep(6+level,'tcp','tool',level);
    }
    await page.click('#baseFrame');
    await singleStep(4,'tcp','base',0);
    await page.click('#jointMode');
    await setLevel(2);
    await singleStep(1,'joint','base',2);
  }else{
    // Each visible key must issue exactly its advertised base-frame TCP step.
    for(let i=0;i<12;i++)await singleStep(i,'tcp','base',2);
    await singleStep(5,'tcp','base',2,true);
    assert.deepEqual(totals(),[0,13]);
  }
  const completed=totals();

  // Delay the arm reply until after focus or manual mode was lost. Even if
  // the grant was issued before cancellation, it must never turn into motion.
  for(const event of ['blur','leave','escape','expired']){
    if(!await page.isVisible('#leaveManual'))await page.click('#manual');
    const start=actions.length;
    const gate=hold={ready:Promise.withResolvers(),release:Promise.withResolvers()};
    let timer;
    try{
      await joint(3).click();
      const {grant,signal}=await Promise.race([gate.ready.promise,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('No arm request for '+event)),3000);
      })]);
      assert.ok(grant.token,JSON.stringify(grant));
      if(!full)assert.deepEqual(arms.at(-1),{v:6,kind:'tcp',axis:2,sign:1,frame:'base',level:2,amount:25});
      if(event==='blur')await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
      else if(event==='leave')await page.click('#leaveManual');
      else if(event==='escape')await page.keyboard.press('Escape');
      else await page.waitForTimeout(1300); // New status polls cannot renew this click.
      gate.release.resolve();
      await page.waitForTimeout(950);
      assert.deepEqual(totals(),completed);
      assert.ok(!actions.slice(start).includes('commit'));
      if(signal.aborted){
        // An aborted response never disclosed its token. Dispose of the
        // isolated fixture's orphan grant before the next independent case.
        await f.jog.run('cancel',{token:grant.token});
      }else{
        assert.deepEqual(actions.slice(start),['arm','cancel']);
      }
    }finally{clearTimeout(timer);gate.release.resolve();hold=null}
  }
  assert.ok(await page.isVisible('#leaveManual'));
  await page.click('#leaveManual');
  assert.match(await page.innerText('#source'),/只读/);
  const count=actions.length;
  if(full){
    await joint(11).click();
    assert.match(await page.innerText('#source'),/模拟/);
  }else{
    assert.ok(await joint(11).isDisabled());
  }
  await page.waitForTimeout(300);
  assert.equal(actions.length,count);
  assert.deepEqual(totals(),completed);
  assert.equal(await page.evaluate(()=>window.modalCount),0);
  assert.deepEqual(sessionHeaders,actions.map(()=>sessionId),'all browser arm, commit and cancel requests must carry the issuing session');
  const response=await fetch(base+'/api/jog/arm',{method:'POST',body:'{}'});
  assert.equal(response.status,403);
  assert.deepEqual(errors,[]);
  console.log('Isolated manual controls passed');
}finally{await browser?.close();server.close();control.close();rmdirSync(dir)}
