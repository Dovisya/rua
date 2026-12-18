import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {performance} from 'node:perf_hooks';
import {controlServer} from '../ipc/robot.js';
import {createServer} from '../server.js';

test('SSH loss leaves the local dashboard available, blocks devices and permits only offline launcher handoff',async()=>{
  let down=false,closed=0,accesses=0;
  const server=createServer(async()=>{accesses++;throw Error('no device traffic expected')},()=>down);
  server.close=()=>{closed++};
  const launchHeaders={'content-length':'0','x-rua':'local-launcher'};
  async function invoke(method,url,headers={}){
    const req={method,url,headers:{host:'127.0.0.1:8741',...headers}};
    const res={once(){},writeHead(code){this.status=code},end(body){this.body=String(body)}};
    await server.listeners('request')[0](req,res);
    return res;
  }
  const release='/api/release-offline';
  assert.equal((await invoke('POST',release,launchHeaders)).status,409);
  assert.equal(closed,0);
  down=true;
  assert.match((await invoke('GET','/')).body,/<title>rua · 机械臂工作台<\/title>/);
  const status=await invoke('GET','/api/status');
  assert.equal(status.status,503);
  assert.equal(JSON.parse(status.body).offline,true);
  assert.match(JSON.parse(status.body).error,/启动 rua\.command/);
  for(const url of ['/api/force','/api/camera/0','/api/camera/1'])
    assert.equal((await invoke('GET',url)).status,503);
  for(const action of ['arm','commit','cancel'])
    assert.equal((await invoke('POST','/api/jog/'+action)).status,503);
  assert.equal(accesses,0);
  for(const extra of [{origin:'http://127.0.0.1:8741'},{'sec-fetch-site':'same-origin'},
                      {'x-rua':'manual-step'},{'content-length':'1'},{host:'example.org'}]){
    assert.equal((await invoke('POST',release,{...launchHeaders,...extra})).status,403);
  }
  assert.equal(closed,0);
  const handoff=await invoke('POST',release,launchHeaders);
  assert.equal(handoff.status,200);
  assert.equal(handoff.body,'rua-offline-released');
  assert.equal(closed,1);
});

// Exercise each request handler in process. No socket is opened, even on loopback.
async function request(server, url, data, headers = {}) {
  const body = data === undefined ? '' : JSON.stringify(data);
  const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
    method: body ? 'POST' : 'GET', url,
    headers: {host:'127.0.0.1:8741', origin:'http://127.0.0.1:8741',
      'content-type':'application/json', 'content-length':String(Buffer.byteLength(body)),
      'sec-fetch-site':'same-origin', 'x-rua':'manual-step', ...headers},
  });
  const res = Object.assign(new EventEmitter(), {
    socket: {destroyed:false}, destroyed:false,
    writeHead(status) { this.status = status; },
    end(value) { this.body = value ? JSON.parse(value) : null; this.writableEnded = true; },
  });
  await server.listeners('request')[0](req,res);
  assert.equal(res.writableEnded,true);
  return res;
}

function setup() {
  const snapshot = {model:'aubo_i5H', mode:'Running', safety:'Normal',
    tcp:Array(6).fill(0), joints:Array(6).fill(0)};
  const calls = [];
  const control = {
    locked:()=>false,
    async run(action, data, connected) {
      calls.push({action,data});
      return {ok:action==='commit' && connected()};
    },
  };
  const server = controlServer(control,async()=>snapshot,true);
  const status=async()=>(await request(server,'/api/status')).body;
  return {calls,snapshot,status,heartbeat:async()=>(await status()).tick,
    commit:async tick=>(await request(server,'/api/jog/commit',{token:'one-step',tick})).body};
}

test('IPC advertises the v6 acceleration settings and unchanged speed caps',async()=>{
  const {status,calls}=setup();
  const s=await status();
  assert.equal(s.v,6);
  assert.equal(s.linearAccelerationMmPerSec2,40);
  assert.equal(s.accelerationDegPerSec2,8);
  assert.equal(s.linearSpeedMmPerSec,75);
  assert.equal(s.speedDegPerSec,30);
  assert.deepEqual(calls,[]);
});

test('IPC cancels a missing, forged or invalid-sample heartbeat before commit',async()=>{
  const {calls,snapshot,heartbeat,commit} = setup();
  snapshot.joints = [];
  for(const tick of [undefined,'unrecognized',await heartbeat()]){
    assert.ok((await commit(tick)).error);
    assert.deepEqual(calls.splice(0),[{action:'cancel',data:{token:'one-step'}}]);
  }
});

test('IPC declines a once valid heartbeat past its 1200 ms window',async t=>{
  let now = 100;
  t.mock.method(performance,'now',()=>now);
  const {calls,heartbeat,commit} = setup();
  const tick = await heartbeat();
  now += 1201;
  assert.ok((await commit(tick)).error);
  assert.deepEqual(calls,[{action:'cancel',data:{token:'one-step'}}]);
});

test('IPC passes only the one-step token to the fake controller on a fresh heartbeat',async()=>{
  const {calls,heartbeat,commit} = setup();
  const tick = await heartbeat();
  assert.ok(tick);
  assert.deepEqual(await commit(tick),{ok:true});
  assert.deepEqual(calls,[{action:'commit',data:{token:'one-step'}}]);
});

test('Mac rejects cross-site action requests before consulting its bridge',async()=>{
  let forwards = 0;
  const mac = createServer(async()=>{forwards++; return {code:200,body:'{}'}},undefined,undefined,true);
  for(const action of ['arm','commit','cancel']){
    for(const headers of [{'sec-fetch-site':'cross-site'}, {'sec-fetch-site':'same-site'},
      {origin:'https://foreign.invalid'}, {origin:'null'}, {'x-rua':undefined}]){
      const response = await request(mac,'/api/jog/'+action,{token:'one-step'},headers);
      assert.equal(response.status,403);
    }
  }
  assert.equal(forwards,0);
});

test('Mac rejects old or missing session headers after reconnect, even for a delayed body',async()=>{
  let id='A',calls=[];
  const server=createServer(async path=>{
    calls.push(path);return {code:200,body:'{}'};
  },()=>!id,{id:()=>id,blocked:()=>false},true);
  const old=(await request(server,'/api/status')).body.sessionId;
  assert.equal(old,'A');
  const delayed=request(server,'/api/jog/arm',{}, {'x-rua-session':old});
  id='B';
  assert.equal((await delayed).status,503);
  for(const kind of ['arm','commit','cancel']){
    const path='/api/jog/'+kind;
    assert.equal((await request(server,path,{})).status,503);
    assert.equal((await request(server,path,{},{'x-rua-session':old})).status,503);
  }
  assert.deepEqual(calls,['/api/status']);
  assert.equal((await request(server,'/api/jog/arm',{},{'x-rua-session':'B'})).status,200);
  id=undefined;
  assert.equal((await request(server,'/api/jog/commit',{},{'x-rua-session':'B'})).status,503);
  assert.deepEqual(calls,['/api/status','/api/jog/arm']);
});

test('both servers default to read-only and reject all actions before dispatch',async()=>{
  let writes=0;
  const backend={run:()=>{writes++},locked:()=>false};
  const ipc=controlServer(backend,async()=>({}));
  const local=createServer(async path=>{
    if(path!=='/api/status')writes++;
    return {code:200,body:'{"motionEnabled":true}'};
  });
  for(const server of [local,ipc]){
    assert.equal((await request(server,'/api/status')).body.motionEnabled,false);
    for(const action of ['arm','commit','cancel'])
      assert.equal((await request(server,'/api/jog/'+action,{})).status,403);
  }
  assert.equal(writes,0);
});
