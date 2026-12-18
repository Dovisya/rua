import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixture.js';

const uninitialized={init:0,state:-1,position:886};
const ready=(position,state=1)=>({init:1,state,position});
const amounts={init:null,open:1000,close:500};
const choice=(operation,position)=>({v:6,kind:'gripper',operation,amount:amounts[operation],position});

// The fake transport never executes unless the synchronous final check returns.
function rig(start=ready(886),hooks={}){
  const grip={...start},sent=[];
  const f=fixture({gripper:{
    read:async()=>({...grip}),
    execute:async(operation,beforeSend)=>{
      hooks.before?.(grip,f);
      beforeSend({...grip});
      sent.push(operation);
      const result=hooks.reply?await hooks.reply(operation):ready(operation==='close'?500:1000);
      Object.assign(grip,result);
      return result;
    }
  }});
  const armGrip=(op='close')=>f.jog.run('arm',choice(op,grip.position));
  return {...f,grip,sent,armGrip};
}

function noSend(f){
  assert.deepEqual(f.sent,[]);
  assert.deepEqual(f.moves,[]);
  assert.deepEqual(f.lines,[]);
  assert.equal(f.jog.locked(),false);
}

test('initialization, 50% close and full open report measured positions exactly once',async()=>{
  const f=rig(uninitialized);
  assert.deepEqual(await f.jog.gripperStatus(),uninitialized);
  noSend(f);
  const expected=[];
  for(const [op,position] of [['init',1000],['close',500],['open',1000]]){
    const grant=await f.armGrip(op);
    assert.ok(grant.token,JSON.stringify(grant));
    assert.deepEqual(f.sent,expected);
    const result=await f.commit(grant);
    assert.deepEqual(result,{ok:true,kind:'gripper',operation:op,gripper:ready(position)});
    assert.deepEqual(await f.jog.gripperStatus(),ready(position));
    assert.equal(f.jog.locked(),false);
    f.advance(2000);
    assert.ok((await f.commit(grant)).error);
    expected.push(op);
    assert.deepEqual(f.sent,expected);
  }
  assert.deepEqual([f.moves,f.lines],[[],[]]);
});

test('close starts above 505 only and accepts measured 495–505 or contact at 495',async()=>{
  for(const measured of [ready(495),ready(505),ready(495,2)]){
    const f=rig(ready(506),{reply:()=>measured});
    const grant=await f.armGrip();
    assert.ok(grant.token);
    assert.equal(grant.amount,500);
    assert.equal(grant.to,500);
    const result=await f.commit(grant);
    assert.ok(result.ok);
    assert.deepEqual(result.gripper,measured);
    assert.deepEqual(f.sent,['close']);
  }
  // One unit of drift is within the snapshot tolerance but makes closing invalid.
  const f=rig(ready(506),{before:g=>{g.position=505}});
  const grant=await f.armGrip();
  assert.ok(grant.token);
  assert.ok((await f.commit(grant)).error);
  noSend(f);
});

test('contact at 56% reports the object and its opening, and blocks another close',async()=>{
  const contact=ready(560,2);
  const f=rig(ready(1000),{reply:()=>contact});
  const result=await f.commit(await f.armGrip());
  assert.equal(result.ok,true);
  assert.deepEqual(result.gripper,contact);
  assert.equal(f.jog.locked(),false);
  f.advance(2000);
  assert.ok((await f.armGrip('close')).error);
  assert.ok((await f.armGrip('open')).token);
  assert.deepEqual(f.sent,['close']);
});

test('uninitialized, moving, dropped, repeated and wrong-direction requests cannot send',async()=>{
  for(const [state,operations] of [
    [uninitialized,['close','open']], [ready(886,0),['init','open','close']],
    [ready(886),['init']], [ready(560,3),['close']], [ready(400),['close']],
    [ready(495),['close']], [ready(499),['close']], [ready(500),['close']],
    [ready(505),['close']], [ready(250),['close']], [ready(1000),['open']],
    [ready(1001),['close']], [ready(886,-1),['close','open']]
  ]){
    const f=rig(state);
    for(const op of operations)assert.ok((await f.armGrip(op)).error,JSON.stringify({state,op}));
    noSend(f);
  }
  const absent=fixture();
  assert.ok((await absent.jog.run('arm',choice('close',886))).error);
});

test('only fixed operations, exact amounts and current numeric openings may be authorized',async()=>{
  const f=rig();
  for(const patch of [
    {v:4},{v:5},{kind:'joint'},{operation:'move',amount:null},{operation:'open'},
    {amount:0},{amount:400},{amount:499},{amount:501},{amount:'500'},{amount:null},{position:880},
    {position:'886'},{position:886.5},{position:NaN},{force:100},{speed:100},{target:0}
  ]){
    const invalid={...choice('close',886),...patch};
    const grant=await f.jog.run('arm',invalid);
    assert.ok(grant.error,JSON.stringify(invalid));
    assert.equal(grant.token,undefined);
  }
  const grant=await f.armGrip();
  assert.ok(grant.token);
  assert.ok((await f.jog.run('commit',{token:grant.token,operation:'open'})).error);
  assert.ok((await f.commit({token:'forged'})).error);
  noSend(f);
});

test('expired, canceled, disconnected or stale gripper grants do not move hardware',async()=>{
  for(const reason of ['expired','canceled','disconnected','joint','opening','moving','queue','safety']){
    const f=rig(),grant=await f.armGrip();
    assert.ok(grant.token);
    if(reason==='expired')f.advance(grant.ttlMs+1);
    if(reason==='canceled')await f.jog.run('cancel',{token:grant.token});
    if(reason==='joint'){f.s.target[1]+=.01;f.s.joints[1]=f.s.target[1]}
    if(reason==='opening')f.grip.position-=20;
    if(reason==='moving')f.grip.state=0;
    if(reason==='queue')f.s.queue=1;
    if(reason==='safety')f.s.safety='ProtectiveStop';
    const result=await f.jog.run('commit',{token:grant.token},()=>reason!=='disconnected');
    assert.ok(result.error,reason);
    noSend(f);
  }
});

test('last device check rejects drift, contact or expiry before sending without latching',async()=>{
  for(const before of [
    g=>{g.position-=20},g=>{g.state=2},(g,f)=>f.advance(2000)
  ]){
    const f=rig(ready(886),{before}),grant=await f.armGrip();
    assert.ok(grant.token);
    assert.ok((await f.commit(grant)).error);
    noSend(f);
  }
  const f=fixture({gripper:{read:async()=>ready(886),execute:async()=>ready(500)}});
  const grant=await f.jog.run('arm',choice('close',886));
  assert.ok(grant.token);
  assert.ok((await f.commit(grant)).error,'a reply without beforeSend must never count as completion');
  assert.equal(f.jog.locked(),false);
});

test('joint, TCP and gripper operations share one grant and exclude concurrent execution',async()=>{
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  const f=rig(ready(886),{reply:()=>{started.resolve();return finish.promise}});
  const joint=await f.arm();
  assert.ok(joint.token);
  assert.ok((await f.armGrip()).error);
  await f.jog.run('cancel',{token:joint.token});
  const grip=await f.armGrip();
  assert.ok(grip.token);
  assert.ok((await f.arm()).error);
  assert.ok((await f.armTcp()).error);
  noSend(f);
  const pending=f.commit(grip);
  try{
    await Promise.race([pending,started.promise]);
    assert.deepEqual(f.sent,['close']);
    assert.equal(f.jog.locked(),true);
    assert.ok((await f.commit(grip)).error);
    assert.ok((await f.arm()).error);
    assert.ok((await f.armTcp()).error);
    assert.ok((await f.armGrip()).error);
  }finally{finish.resolve(ready(500))}
  assert.ok((await pending).ok);
  assert.equal(f.jog.locked(),false);
  assert.deepEqual(f.sent,['close']);
  assert.deepEqual([f.moves,f.lines],[[],[]]);
});

test('missing, contradictory or incomplete feedback after dispatch locks all operations without retry',async()=>{
  for(const [operation,reply] of [
    ['close',()=>{throw Error('feedback timeout')}], ['close',()=>ready(560)],
    ['close',()=>ready(400)], ['close',()=>ready(494)], ['close',()=>ready(506)],
    ['close',()=>ready(500,0)], ['close',()=>ready(500,3)], ['close',()=>ready(494,2)],
    ['close',()=>ready(970,2)], ['open',()=>ready(650,2)], ['init',()=>ready(900)]
  ]){
    const f=rig(operation==='init'?uninitialized:ready(886),{reply});
    const grant=await f.armGrip(operation);
    assert.ok(grant.token);
    assert.ok((await f.commit(grant)).uncertain);
    f.advance(30000);
    assert.equal(f.jog.locked(),true);
    assert.ok((await f.commit(grant)).error);
    assert.ok((await f.arm()).error);
    assert.ok((await f.armTcp()).error);
    assert.ok((await f.armGrip('open')).error);
    assert.deepEqual(f.sent,[operation]);
    assert.deepEqual([f.moves,f.lines],[[],[]]);
  }
});
