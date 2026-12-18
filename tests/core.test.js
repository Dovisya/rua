import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from '../server.js';
import {valid} from '../ipc/robot.js';
import {deg,flange,blend,initial} from '../src/kinematics.js';

const sample={
  model:'aubo_i5H',mode:'Running',safety:'Normal',
  joints:[.4,-.2,-1.35,-.45,-1.5,1.2],
  tcp:[-.318419,-.273758,.69345,2.791449,-.817409,-2.184939]
};
test('State must contain six finite values and the expected model',()=>{
  assert.ok(valid(sample));
  for(const bad of [{joints:[0]},{tcp:Array(6).fill(NaN)},{mode:null},{model:'other'}])
    assert.equal(valid({...sample,...bad}),false);
});
test('Approximate flange matches the reference pose for the synthetic tool configuration',()=>{
  const pose=flange(sample.joints.map(n=>n*deg));
  const error=pose.map((n,i)=>n-sample.tcp[i]*(i<3?1000:deg));
  assert.ok(Math.hypot(...error.slice(0,3))<1);
  assert.ok(Math.hypot(...error.slice(3))<1);
});
test('Playback interpolates the six axes without changing stored points',()=>{
  const target=initial.map(n=>n+20);
  for(const t of [0,.5,1])assert.deepEqual(blend(initial,target,t),initial.map(n=>n+20*t));
});
test('Only exact GET /api/status can trigger a read',async()=>{
  let calls=0;
  const server=createServer(async path=>{
    assert.equal(path,'/api/status');calls++;return {code:200,body:JSON.stringify(sample)}
  });
  const request=async(method,url,code,extra={})=>{
    const res={once(){},writeHead:s=>assert.equal(s,code),end:data=>{if(code===200)assert.deepEqual({...JSON.parse(data),time:0},{...sample,locked:false,motionEnabled:false,time:0})}};
    await server.listeners('request')[0]({headers:{host:'127.0.0.1:8741',...extra},method,url},res);
  };
  await request('GET','/api/status',200);
  await request('POST','/api/status',405);
  await request('GET','/api/status?method=other',404);
  await request('GET','/api/status',403,{'sec-fetch-site':'cross-site'});
  await request('GET','/api/status',403,{host:'other.local'});
  assert.equal(calls,1);
});
