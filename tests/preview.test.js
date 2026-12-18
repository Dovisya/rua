import test from 'node:test';
import assert from 'node:assert/strict';
import {Euler,Quaternion,Vector3} from 'three';
import {deg,flange,initial} from '../src/kinematics.js';
import {preview,tcpPose,anchoredTool} from '../src/preview.js';

const offset=[.02,-.098,.125,.4,.09,-.7];
const pos=pose=>new Vector3(...pose.slice(0,3));
const rot=pose=>new Quaternion().setFromEuler(new Euler(...pose.slice(3).map(a=>a/deg),'ZYX'));

test('first simulated 2.5 mm step starts at measured TCP despite nominal model error',()=>{
  const actual=tcpPose(initial,offset).map((v,i)=>i<3?v*.001:v/deg);
  actual[0]+=.00045;actual[5]-=.001;
  const tool=anchoredTool(initial,actual);
  const result=preview(initial,{kind:'tcp',axis:1,sign:1,frame:'base',level:0},tool);
  assert.ok(Math.abs(result.pose[0]-actual[0]*1000-2.5)<1e-5);
  assert.ok(Math.abs(result.pose[1]-actual[1]*1000)<1e-5);
});

test('TCP preview composes a metre/radian tool offset onto the local flange',()=>{
  const base=flange(initial),tcp=tcpPose(initial,offset);
  assert.deepEqual(tcpPose(initial),base);
  const p=pos(offset).multiplyScalar(1000).applyQuaternion(rot(base)).add(pos(base));
  const q=rot(base).multiply(new Quaternion().setFromEuler(new Euler(...offset.slice(3),'ZYX')));
  assert.ok(p.distanceTo(pos(tcp))<1e-8);
  assert.ok(q.angleTo(rot(tcp))<1e-7);
});

for(const frame of ['base','tool']){
  test(frame+' TCP preview handles all signed axes and four levels about the active TCP',()=>{
    const start=tcpPose(initial,offset),q=rot(start);
    for(const [level,[mm,degStep]] of [[2.5,.5],[5,2.5],[25,5],[50,10]].entries()){
      for(let axis=1;axis<=6;axis++)for(const sign of [-1,1]){
        const result=preview(initial,{kind:'tcp',axis,sign,level,frame},offset);
        assert.ok(result,`axis ${axis}, sign ${sign}, level ${level}`);
        assert.ok(result.angles.every((a,i)=>Math.abs(a-initial[i])<=15));
        assert.deepEqual(tcpPose(result.angles,offset),result.pose);
        const dir=new Vector3().setComponent((axis-1)%3,1);
        const p=pos(start),orientation=q.clone();
        if(axis<=3){
          if(frame==='tool')dir.applyQuaternion(q);
          p.addScaledVector(dir,sign*mm);
        }else{
          const turn=new Quaternion().setFromAxisAngle(dir,sign*degStep/deg);
          if(frame==='tool')orientation.multiply(turn);
          else orientation.premultiply(turn);
        }
        assert.ok(p.distanceTo(pos(result.pose))<1e-4);
        assert.ok(orientation.angleTo(rot(result.pose))<1e-6);
        assert.ok(Math.abs(result.deltaMm-(axis<=3?mm:0))<1e-4);
      }
    }
  });
}

test('joint preview reports TCP displacement without mutating the supplied pose',()=>{
  const q=[...initial],choice={kind:'joint',axis:6,sign:1,level:2};
  const flangeStep=preview(q,choice);
  assert.ok(flangeStep.deltaMm<1e-9);
  const toolStep=preview(q,choice,[.1,0,0,0,0,0]);
  assert.deepEqual(q,initial);
  assert.deepEqual(toolStep.angles,[...q.slice(0,5),q[5]+5]);
  assert.ok(Math.abs(toolStep.deltaMm-200*Math.sin(2.5/deg))<1e-8);
});

test('preview declines a 50 mm step requiring a nonlocal joint change even if 25 mm is feasible',()=>{
  const q=[-65,-12,-94,-38,-20,20];
  const c={kind:'tcp',axis:1,sign:1,frame:'base'};
  const medium=preview(q,{...c,level:2},offset);
  assert.ok(Math.abs(medium.deltaMm-25)<1e-4);
  assert.equal(preview(q,{...c,level:3},offset),null);
});

test('preview declines malformed steps and unreachable poses without clamping',()=>{
  const choice={kind:'tcp',axis:3,sign:1,level:3,frame:'base'};
  assert.equal(preview(Array(6).fill(0),choice),null);
  assert.equal(preview(Array(6).fill(360),{...choice,kind:'joint'}),null);
  for(const invalid of [{level:4},{axis:0},{sign:2},{frame:'world'},{kind:'custom'}]){
    assert.equal(preview(initial,{...choice,...invalid}),null);
  }
  assert.equal(preview(initial,choice,[NaN]),null);
});
