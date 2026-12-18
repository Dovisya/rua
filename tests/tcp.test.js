import test from 'node:test';
import assert from 'node:assert/strict';
import {Euler,Quaternion,Vector3} from 'three';
import {fixture} from './fixture.js';
import {samePose,tcpStep} from '../tcp.js';

const rad=Math.PI/180;
const presets=[[2.5,.5],[5,2.5],[25,5],[50,10]];
const valid={v:6,kind:'tcp',frame:'base',level:0,axis:1,sign:1,amount:2.5};
const quat=p=>new Quaternion().setFromEuler(new Euler(...p.slice(3),'ZYX'));

// Use an independent Cartesian reference, including a rotated tool and Euler wrap.
function expectTarget(before,after,{axis,frame,amount,sign}){
  const position=new Vector3().fromArray(before),rotation=quat(before);
  const basis=new Vector3().setComponent((axis-1)%3,1);
  if(axis<=3){
    if(frame==='tool')basis.applyQuaternion(rotation);
    position.addScaledVector(basis,sign*amount/1000);
  }else{
    const delta=new Quaternion().setFromAxisAngle(basis,sign*amount*rad);
    if(frame==='tool')rotation.multiply(delta);
    else rotation.premultiply(delta);
  }
  assert.ok(position.distanceTo(new Vector3().fromArray(after))<1e-8);
  assert.ok(rotation.angleTo(quat(after))<1e-7);
}

function noCommands(f){
  assert.equal(f.moves.length,0);
  assert.equal(f.lines.length,0);
  assert.equal(f.jog.locked(),false);
}

test('base and tool transforms respect the rotated TCP and equivalent wrapped orientations',()=>{
  const start=[.2,-.4,.31,.6,-.45,Math.PI-.001];
  for(const frame of ['base','tool'])for(const sign of [-1,1])for(let axis=1;axis<=6;axis++){
    const c={...valid,frame,axis,sign,level:3,amount:axis<=3?50:10};
    const target=tcpStep(start,c);
    expectTarget(start,target,c);
    expectTarget(start,tcpStep(start,c,.25),{...c,amount:c.amount/4});
    const wrapped=[...target];wrapped[5]-=2*Math.PI;
    assert.ok(samePose(target,wrapped,1e-8,1e-8));
  }
});

for(const [level,[mm,deg]] of presets.entries()){
  for(const frame of ['base','tool']){
    test('TCP '+frame+' level '+level+' sends a single SI moveLine at the correct linear or angular rate',async()=>{
      for(let axis=1;axis<=6;axis++)for(const sign of [-1,1]){
        const f=fixture(),before=[...f.s.tcpTarget];
        const amount=axis<=3?mm:deg;
        const n=Math.max(4,Math.ceil(amount/(axis<=3?2.5:.5)));
        const grant=await f.armTcp(axis,sign,frame,level);
        assert.ok(grant.token,JSON.stringify(grant));
        assert.equal(grant.amount,amount);
        assert.equal(f.samples.length,n);
        f.samples.forEach((sample,i)=>expectTarget(before,sample,{axis,sign,frame,amount:amount*(i+1)/n}));
        noCommands(f);
        const done=await f.commit(grant);
        assert.ok(done.ok,JSON.stringify(done));
        assert.deepEqual(f.samples.slice(n),f.samples.slice(0,n));
        assert.equal(f.lines.length,1);
        assert.equal(f.moves.length,0);
        const [pose,a,v,blend,duration]=f.lines[0];
        assert.deepEqual([a,v,blend,duration],axis<=3?[.04,.075,0,0]:[8*rad,30*rad,0,0]);
        expectTarget(before,pose,{axis,sign,frame,amount});
        assert.ok(samePose(pose,done.tcp,1e-8,1e-8));
        assert.equal(f.jog.locked(),false);
      }
    });
  }
}

test('rejects forged versions, coordinates, units, levels, arbitrary targets and malformed readings',async()=>{
  for(const change of [
    {v:2},{v:3},{v:4},{v:5},{v:3,amount:.5},{kind:'pose'},{frame:'world'},{axis:0},{axis:7},{sign:0},{sign:'1'},
    {level:-1},{level:4},{level:.5},{level:'0'},{level:1},{amount:.0005},
    {amount:NaN},{amount:'2.5'},{axis:4,amount:2.5},{amount:0},{amount:.5},{target:[0]},
    {speed:100},{linearSpeedMmPerSec:75},{linearAccelerationMmPerSec2:40},
    {offset:[0]},{kind:'joint',frame:'tool',amount:.5}
  ]){
    const f=fixture();
    const result=await f.jog.run('arm',{...valid,...change});
    assert.ok(result.error,JSON.stringify(change));assert.equal(result.token,undefined);
    noCommands(f);
  }
  for(const field of ['tcp','tcpTarget','offset','configured']){
    const f=fixture();
    f.s[field]=[0,0,0,NaN,0,0];
    assert.ok((await f.armTcp()).error,field);
    noCommands(f);
  }
});

test('empty TCP history uses target-joint FK only after checking the live waypoint and feedback',async()=>{
  const f=fixture(),expected=[...f.s.tcpTarget];
  f.s.tcpTarget=[];
  // With the fixture's gain of four, actual-joint FK differs by 8 micrometres.
  f.s.joints[0]+=.000002;
  f.s.tcp[0]+=.000008;
  f.s.waypoint[0]+=.000008;
  const grant=await f.armTcp();
  assert.ok(grant.token,JSON.stringify(grant));
  assert.deepEqual(grant.from,expected);
  expectTarget(expected,grant.to,valid);
  noCommands(f);
  const result=await f.commit(grant);
  assert.ok(result.ok,JSON.stringify(result));
  assert.equal(f.lines.length,1);
  assert.equal(f.moves.length,0);
  assert.deepEqual(f.lines[0][0],grant.to);
  assert.equal(f.jog.locked(),false);
});

test('a valid TCP history corroborates the start but only target-joint FK sets the origin',async()=>{
  // The old check rejected this 0.054768 mm residual against the last TCP command.
  // The current waypoint is just 0.006204 mm from FK, and feedback agrees with FK.
  const f=fixture(),expected=[...f.s.tcp];
  f.s.tcpTarget[0]+=.000054768;
  f.s.waypoint[0]+=.000006204;
  const grant=await f.armTcp();
  assert.ok(grant.token,JSON.stringify(grant));
  assert.deepEqual(grant.from,expected);
  expectTarget(expected,grant.to,valid);
  noCommands(f);
  const result=await f.commit(grant);
  assert.ok(result.ok,JSON.stringify(result));
  assert.equal(f.lines.length,1);
  assert.deepEqual(f.lines[0][0],grant.to);
  assert.equal(f.moves.length,0);
  assert.equal(f.jog.locked(),false);
});

test('malformed or stale TCP history never falls back to a matching waypoint',async()=>{
  for(const bad of [null,undefined,'',{},[1],[0,0,0,NaN,0,0]]){
    const f=fixture();
    f.s.tcpTarget=bad;
    const grant=await f.armTcp();
    assert.ok(grant.error);
    assert.equal(grant.token,undefined);
    noCommands(f);
  }
  // Just outside the history-to-FK limits, still inside history-to-feedback limits.
  for(const [axis,error] of [[0,.000121],[5,.0151*rad],[0,.000151],[5,.026*rad]]){
    const f=fixture();
    f.s.tcpTarget[axis]+=error;
    const grant=await f.armTcp();
    assert.ok(grant.error);
    assert.equal(grant.token,undefined);
    noCommands(f);
  }
});

test('history must also agree with measured TCP within 0.15 mm and 0.025 degrees',async()=>{
  for(const [axis,history,inside,outside] of [
    [0,.000119,.000030,.000032],[5,.014*rad,.010*rad,.012*rad]
  ]){
    for(const delta of [inside,outside]){
      const f=fixture();
      f.s.tcpTarget[axis]+=history;
      f.s.tcp[axis]-=delta;
      f.s.joints[axis]-=delta/4; // Keep measured FK and TCP identical.
      const grant=await f.armTcp();
      if(delta===inside)assert.ok(grant.token,JSON.stringify(grant));
      else{
        assert.ok(grant.error);
        assert.equal(grant.token,undefined);
      }
      noCommands(f);
    }
  }
});

for(const empty of [false,true]){
  test((empty?'empty':'valid')+' history cannot replace the live waypoint or measured and target FK checks',async()=>{
    for(const field of ['waypoint','tcp','joints','target']){
      for(const [axis,error] of [[0,.000051],[5,.0151*rad]]){
        const f=fixture();
        if(empty)f.s.tcpTarget=[];
        // Gain four keeps both joint perturbations within the 0.01 degree joint check.
        f.s[field][axis]+=(field==='joints'||field==='target')?error/4:error;
        const grant=await f.armTcp();
        assert.ok(grant.error,field+' axis '+axis);
        assert.equal(grant.token,undefined);
        noCommands(f);
      }
    }
    for(const bad of [null,undefined,[],[0,0,0,NaN,0,0]]){
      const f=fixture();
      if(empty)f.s.tcpTarget=[];
      f.s.waypoint=bad;
      assert.ok((await f.armTcp()).error);
      noCommands(f);
    }
  });
}

test('opposite errors against the same FK cannot hide a live waypoint-to-feedback discrepancy',async()=>{
  for(const [axis,delta] of [[0,.000030],[5,.009*rad]]){
    const f=fixture();
    f.s.waypoint[axis]+=delta;
    f.s.tcp[axis]-=delta;
    assert.match((await f.armTcp()).error,/实测 TCP 与当前路点不符/);
    noCommands(f);
  }
});

test('a 0.03 mm change in history or waypoint invalidates a grant even with identical FK',async()=>{
  for(const field of ['tcpTarget','waypoint']){
    const f=fixture(),grant=await f.armTcp();
    assert.ok(grant.token,JSON.stringify(grant));
    f.s[field][0]+=.000030;
    assert.ok((await f.commit(grant)).error,field);
    assert.ok((await f.commit(grant)).error,field);
    noCommands(f);
  }
});

test('changing the TCP start source or waypoint consumes the grant without moving',async()=>{
  for(const change of ['history appears','history disappears','waypoint drifts']){
    const f=fixture(),history=[...f.s.tcpTarget];
    if(change!=='history disappears')f.s.tcpTarget=[];
    const grant=await f.armTcp();
    assert.ok(grant.token,JSON.stringify(grant));
    if(change==='history appears')f.s.tcpTarget=history;
    else if(change==='history disappears')f.s.tcpTarget=[];
    else{
      // Keep actual FK, feedback and waypoint coherent while the target FK stays fixed.
      f.s.joints[0]+=.0000075;
      f.s.tcp[0]+=.000030;
      f.s.waypoint[0]+=.000030;
    }
    assert.ok((await f.commit(grant)).error,change);
    assert.ok((await f.commit(grant)).error,change);
    noCommands(f);
  }
});

test('a change during planning is detected before granting a step with or without history',async()=>{
  for(const empty of [false,true]){
    const changes=[s=>s.waypoint[0]+=.00003,s=>s.tcpTarget=empty?[...s.tcp]:[],s=>s.trajectory=1,s=>s.exec=0];
    if(!empty)changes.push(s=>s.tcpTarget[0]+=.00003);
    for(const change of changes){
      let changed=false;
      const f=fixture({gain:1,inverse:async(q,pose)=>{
        if(!changed){change(f.s);changed=true}
        return [pose,0];
      }});
      if(empty)f.s.tcpTarget=[];
      const result=await f.armTcp();
      assert.match(result.error,/计算期间/);
      assert.equal(result.token,undefined);
      noCommands(f);
    }
  }
});

test('arrival still requires the last TCP command within 0.05 mm and 0.015 degrees of the requested end',async()=>{
  for(const [axis,error] of [[0,.000051],[5,.0151*rad]]){
    const f=fixture({sleep:async ms=>{
      f.advance(ms);
      // Keep the error constant throughout polling, with all other readings on target.
      f.s.tcpTarget[axis]=f.s.tcp[axis]+error;
    }});
    const grant=await f.armTcp();
    assert.ok(grant.token,JSON.stringify(grant));
    const result=await f.commit(grant);
    assert.ok(result.uncertain);
    assert.equal(f.jog.locked(),true);
    assert.ok((await f.armTcp()).error);
    assert.equal(f.lines.length,1);
    assert.equal(f.moves.length,0);
  }
});

test('missing target history after dispatch can never confirm arrival from FK or waypoint',async()=>{
  const f=fixture({sleep:async ms=>{
    f.advance(ms);
    f.s.tcpTarget=[];
    f.s.waypoint=[...f.s.tcp];
  }});
  f.s.tcpTarget=[];
  const grant=await f.armTcp();
  assert.ok(grant.token,JSON.stringify(grant));
  const result=await f.commit(grant);
  assert.ok(result.uncertain);
  assert.equal(f.jog.locked(),true);
  assert.ok((await f.armTcp()).error);
  assert.equal(f.lines.length,1);
  assert.equal(f.moves.length,0);
});

test('singular elbow or wrist, including periodic equivalents, blocks Cartesian steps',async()=>{
  for(const index of [2,4])for(const angle of [0,Math.PI-2*rad,-Math.PI+2*rad]){
    const f=fixture({forward:async()=>[f.s.tcpTarget,0]});
    f.s.joints[index]=f.s.target[index]=angle;
    assert.match((await f.armTcp()).error,/奇异/);
    noCommands(f);
  }
});

test('IK rejects failure codes, malformed solutions, branch jumps, singular targets and joint limits',async()=>{
  for(const [solve,reason] of [
    [q=>[q,1],/逆解/],
    [q=>[q,'0'],/逆解/],
    [()=>[[0,0,NaN,0,0,0],0],/逆解/],
    [q=>[[q[0]+1.51*rad,...q.slice(1)],0],/变化过大/],
    [q=>[q.map((v,i)=>i===4?0:v),0],/奇异/],
    [q=>[[2*Math.PI,...q.slice(1)],0],/限位/]
  ]){
    const f=fixture({inverse:async q=>solve(q)});
    assert.match((await f.armTcp()).error,reason);
    noCommands(f);
  }
});

for(const {axis,frame,amount,gain} of [
  {axis:4,frame:'tool',amount:10,gain:1},
  {axis:1,frame:'base',amount:50,gain:.25}
]){
  test('continuous '+amount+(axis===4?'° roll':' mm translation')+' may exceed 5° total joint travel',async()=>{
    for(const sign of [-1,1]){
      const f=fixture({gain});
      const q0=[...f.s.target],p0=[...f.s.tcpTarget];
      const grant=await f.armTcp(axis,sign,frame,3);
      assert.ok(grant.token,JSON.stringify(grant));
      assert.equal(f.samples.length,20);
      noCommands(f);
      let previous=q0;
      for(const [i,pose] of f.samples.entries()){
        expectTarget(p0,pose,{axis,sign,frame,amount:amount*(i+1)/20});
        const q=pose.map((v,j)=>q0[j]+(v-p0[j])/gain);
        assert.ok(q.every((v,j)=>Math.abs(v-previous[j])<=1.5*rad));
        previous=q;
      }
      assert.ok(Math.abs(previous[axis-1]-q0[axis-1])>5*rad);
      const done=await f.commit(grant);
      assert.ok(done.ok,JSON.stringify(done));
      assert.deepEqual(f.samples.slice(20),f.samples.slice(0,20));
      assert.deepEqual(f.s.joints,previous);
      assert.equal(f.lines.length,1);
      assert.equal(f.moves.length,0);
    }
  });
}

test('a late IK discontinuity above 1.5° cancels an otherwise continuous 10° roll',async()=>{
  for(const sign of [-1,1]){
    let samples=0;
    const f=fixture({gain:1,inverse:async(q,pose)=>{
      // The first 15 samples move the wrist 7.5°. Only sample 16 jumps.
      const solution=[...pose];
      if(++samples===16)solution[3]=q[3]+sign*1.501*rad;
      return [solution,0];
    }});
    const result=await f.armTcp(4,sign,'tool',3);
    assert.equal(samples,16);
    assert.match(result.error,/J4.*相邻.*1\.5°/);
    assert.equal(result.token,undefined);
    noCommands(f);
  }
});

test('wrong initial FK, failed FK or inconsistent intermediate FK rejects the step',async()=>{
  for(const [code,offset] of [[0,.001],[-1,0]]){
    const f=fixture({forward:async()=>[[f.s.tcpTarget[0]+offset,...f.s.tcpTarget.slice(1)],code]});
    assert.match((await f.armTcp()).error,/正解/);
    noCommands(f);
  }
  const f=fixture({forward:async()=>[f.s.tcpTarget,0],inverse:async q=>[q,0]});
  assert.match((await f.armTcp()).error,/正逆解/);
  noCommands(f);
});

test('TCP feedback or tool change between selection and commit invalidates the grant',async()=>{
  for(const field of ['offset','configured','both','tcp','tcpTarget']){
    const f=fixture(),grant=await f.armTcp();
    assert.ok(grant.token);
    for(const key of field==='both'?['offset','configured']:[field]){
      f.s[key]=[f.s[key][0]+.001,...f.s[key].slice(1)];
    }
    assert.ok((await f.commit(grant)).error);
    assert.ok((await f.commit(grant)).error);
    noCommands(f);
  }
});

test('after dispatch, incorrect TCP, target or offset latches the controller without retry',async()=>{
  for(const field of ['tcp','tcpTarget','offset']){
    const f=fixture({sleep:async ms=>{
      f.advance(ms);
      // Preserve apparently settled joint positions, but falsify a TCP reading.
      f.s[field]=[f.s[field][0]+.001,...f.s[field].slice(1)];
    }});
    const grant=await f.armTcp();
    assert.ok(grant.token);
    const result=await f.commit(grant);
    assert.ok(result.uncertain,field);
    assert.equal(f.jog.locked(),true);
    assert.ok((await f.armTcp()).error);
    assert.ok((await f.arm()).error);
    assert.equal(f.lines.length,1);
    assert.equal(f.moves.length,0);
  }
});
