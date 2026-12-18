import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixture.js';
import {readState} from '../ipc/robot.js';
import {bridgeTimeoutMs,feedbackTimeoutMs} from '../step.js';
const rad=Math.PI/180;

for(let i=1;i<=6;i++)for(const sign of [-1,1]){
  test('J'+i+' sign '+sign+' sends one 0.5° step with an 8°/s² ramp and 30°/s cap',async()=>{
    const f=fixture(), before=[...f.s.target];
    const a=await f.arm(i,sign);
    assert.ok(a.token);assert.equal(f.moves.length,0);
    assert.equal(a.level,0);
    assert.ok(Math.abs(a.to-a.from-sign*.5)<1e-10);
    const [done,duplicate]=await Promise.all([f.commit(a),f.commit(a)]);
    assert.ok(done.ok);assert.ok(duplicate.error);
    f.advance(2000);
    assert.ok((await f.commit(a)).error);
    assert.equal(f.moves.length,1);
    const [q,acc,v,b,t]=f.moves[0];
    before[i-1]+=sign*.5*rad;
    assert.deepEqual(q,before);
    assert.deepEqual([acc,v,b,t],[8*rad,30*rad,0,0]);
  });
}
test('rejects v0.2 clients, including their previous default step',async()=>{
  const f=fixture(), choice={axis:1,sign:1,speedDegPerSec:2};
  for(const data of [choice,...[.1,0,-1,1.01,5,10,'1',null,true].map(stepDeg=>({...choice,stepDeg}))]){
    const result=await f.jog.run('arm',data);
    assert.ok(result.error,JSON.stringify(data));
    assert.equal(result.token,undefined);
  }
  assert.ok((await f.arm()).token);
  assert.equal(f.moves.length,0);
});
test('rejects v5 and older clients even with unchanged presets, and mismatched v6 amounts',async()=>{
  const f=fixture(), choice={v:6,kind:'joint',axis:1,frame:'base',sign:1,level:0,amount:.5};
  for(const stale of [{v:5},{v:4},{v:3},{v:3,level:2,amount:1},{level:2,amount:1},{amount:.1}]){
    const result=await f.jog.run('arm',{...choice,...stale});
    assert.ok(result.error);assert.equal(result.token,undefined);
  }
  assert.ok((await f.jog.run('arm',choice)).token);
  assert.equal(f.moves.length,0);
});
test('rejects client-supplied speeds and accelerations, even at the preset values',async()=>{
  const f=fixture(), choice={v:6,kind:'joint',axis:1,frame:'base',sign:1,level:2,amount:5};
  const invalid=[.5,0,-2,1,2.01,10,30,'2',null,true];
  for(const patch of [...invalid.map(speedDegPerSec=>({speedDegPerSec})),{accelerationDegPerSec2:8}]){
    const data={...choice,...patch};
    const result=await f.jog.run('arm',data);
    assert.ok(result.error,JSON.stringify(data));
    assert.equal(result.token,undefined);
  }
  assert.ok((await f.arm()).token);
  assert.equal(f.moves.length,0);
});
for(const sign of [-1,1]){
  test('J1 sign '+sign+' requires clearance for the full 10° step and a 0.1° margin',async()=>{
    for(const distance of [9.95,10.05,10.11]){
      const f=fixture();
      f.s[sign>0?'max':'min'][0]=f.s.target[0]+sign*distance*rad;
      const grant=await f.arm(1,sign,3);
      if(distance<10.1){
        assert.ok(grant.error);assert.equal(grant.token,undefined);
      }else assert.ok(grant.token);
      assert.equal(f.moves.length,0);
    }
  });
}
test('v6 preserves v5 feedback deadlines for every preset and the bridge margin',()=>{
  // Every v5 preset was below the speed cap, so its ramp took 2 * sqrt(distance / acceleration).
  for(const [kind,axis,distances,oldAcceleration] of [
    ['joint',1,[.5,2.5,5,10],2],['tcp',4,[.5,2.5,5,10],2],['tcp',1,[2.5,5,25,50],10]
  ]){
    for(const [level,distance] of distances.entries())for(const fraction of [.1,.5,1]){
      const expected=Math.max(7000,Math.ceil(2000*Math.sqrt(distance/oldAcceleration)/fraction)+4500);
      assert.equal(feedbackTimeoutMs(fraction,{kind,axis,level}),expected,
        JSON.stringify({kind,axis,level,fraction}));
    }
  }
  assert.equal(bridgeTimeoutMs,49222+4000);
});
test('10% speed permits a slow 2.5° step and still requires stable feedback',async()=>{
  let elapsed=0;
  const f=fixture({
    move:async q=>{
      f.moves.push([q]);f.s.target=[...q];f.s.steady=false;f.s.exec=1;
      return 0;
    },
    sleep:async ms=>{
      elapsed+=ms;f.advance(ms);
      if(elapsed>=22500){
        f.s.joints=[...f.s.target];f.s.steady=true;f.s.exec=-1;
      }
    }
  });
  f.s.speed=.1;
  const grant=await f.arm(1,1,1), result=await f.commit(grant);
  assert.ok(result.ok,JSON.stringify(result));
  assert.ok(elapsed>22500);
  assert.equal(f.moves.length,1);
  assert.equal(f.jog.locked(),false);
});
test('rejects arbitrary commands, invalid axes, forged body, and missing authorization',async()=>{
  assert.throws(()=>readState('MotionControl.moveJoint'));
  const f=fixture();
  for(const data of [{axis:1,sign:1,target:[0]},{axis:1,sign:5},{axis:0,sign:1},{axis:7,sign:1},{axis:'1',sign:1},{}])
    assert.ok((await f.jog.run('arm',{v:6,kind:'joint',frame:'base',level:2,amount:5,...data})).error);
  assert.ok((await f.commit({token:'bad'})).error);
  assert.ok((await fixture({peer:async()=>false}).arm()).error);
  assert.equal(f.moves.length,0);
});
test('changing state, command queues, timing or limits invalidates a permitted command',async()=>{
  for(const change of [s=>s.joints[3]+=.01,s=>s.target[2]+=.01,s=>s.steady=false,
    s=>s.queue=1,s=>s.trajectory=4,s=>s.safety='ProtectiveStop',s=>s.force=true,
    s=>s.operational='Automatic',s=>s.operational='Manual',s=>s.linked=true,s=>s.runtime='Running',
    s=>s.exec=4,s=>s.max[0]=.101,s=>s.joints=null,s=>s.speed=0,s=>s.simulation=true]){
    const f=fixture(),a=await f.arm();change(f.s);
    assert.ok((await f.commit(a)).error);assert.equal(f.moves.length,0);
    assert.equal(f.jog.locked(),false);
  }
  for(const cancel of ['cancel','timeout','disconnected']){
    const f=fixture(),a=await f.arm();
    if(cancel==='cancel')await f.jog.run('cancel',{token:a.token});
    if(cancel==='timeout')f.advance(8001);
    assert.ok((await f.jog.run('commit',{token:a.token},()=>cancel!=='disconnected')).error);
    assert.equal(f.moves.length,0);
    assert.equal(f.jog.locked(),false);
  }
});
test('timeout, RPC fault, or no arrival latches without retry',async()=>{
  for(const fail of [()=>{throw Error('timeout')},()=>-1,()=>0]){
    let n=0;
    const f=fixture({move:async()=>{n++;return fail()}});
    const a=await f.arm();
    const r=await f.commit(a);
    assert.ok(r.uncertain);assert.equal(f.jog.locked(),true);
    assert.ok((await f.arm()).error);assert.equal(n,1);
  }
});
test('four joint levels are discrete, joint-only, and paired with a fixed speed',async()=>{
  for(const [level,amount] of [.5,2.5,5,10].entries()){
    const f=fixture(),before=[...f.s.target];
    const grant=await f.arm(4,-1,level);
    assert.equal(grant.amount,amount);
    assert.ok((await f.commit(grant)).ok);
    before[3]-=amount*rad;
    assert.deepEqual(f.moves,[[before,8*rad,30*rad,0,0]]);
    assert.equal(f.lines.length,0);
  }
});
