// Local fixture only. No SSH connection, hardware or user credentials.
import assert from 'node:assert/strict';
import {sessionAuth} from '../session-auth.js';
import {mkdtempSync,rmdirSync,chmodSync,unlinkSync,writeFileSync,symlinkSync} from 'node:fs';
import {dirname} from 'node:path';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {sharedTarget,wiredTarget} from '../wired.js';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
let reads=0;
const auth=sessionAuth(async()=>{reads++;return Buffer.from('local test only')});
const fakeTarget=hostKeyAlias=>wiredTarget({
  getSite:()=>({ssh:{adapterMac:'02:00:00:00:00:ab',peer:'fe80::2',user:'fixture',hostKeyAlias}}),
  interfaces:()=>({en5:[{mac:'02:00:00:00:00:ab',family:'IPv6',address:'fe80::1'}]})
});
const target=fakeTarget('ipc.invalid');
const account=target.promptAccount;
const prompt=account+"'s password: ";
for(const i of [1,2,3]){
  const dir=mkdtempSync('/tmp/rua-auth-test-');
  const helper=auth.prepare(dir,account,()=>assert.fail('helper failed'));
  const env={...process.env,...helper.env};
  const ask=(question,options=env)=>run(env.SSH_ASKPASS,[question],{env:options,timeout:3500});
  try{
    await assert.rejects(ask('unrelated prompt'));
    await assert.rejects(ask(target.account+"'s password: "));
    assert.equal((await ask(prompt,{...env,RUA_PROMPT_NONCE:'wrong'})).stdout,'');
    assert.equal((await ask(prompt)).stdout,'local test only');
    await assert.rejects(ask(prompt));
    assert.equal(reads,i===3?2:1);
    if(i===2)auth.clear();
  }finally{helper.close();rmdirSync(dir)}
}
auth.clear();
console.log('Single-use prompt and session-only reuse passed');

// Simulate only the presence and permissions of a local multiplex socket.
const root=mkdtempSync('/tmp/rua-mux-test-');
const pathOf=t=>t.args[t.args.indexOf('-S')+1];
const primary=sharedTarget(target,'workbench',root);
const socket=pathOf(primary);
const maintenance=()=>sharedTarget(target,'maintenance',root);
const local=createServer();
try{
  assert.notEqual(socket,'none');
  assert.equal(pathOf(maintenance()),'none');
  assert.ok(primary.args.includes('ControlMaster=yes'));
  assert.ok(primary.args.includes('ControlPersist=no'));
  assert.ok(primary.args.includes('StrictHostKeyChecking=yes'));
  assert.equal(pathOf(target),'none');
  local.listen(socket);
  await once(local,'listening');
  chmodSync(socket,0o600);
  assert.equal(pathOf(maintenance()),socket);
  assert.ok(maintenance().args.includes('BatchMode=yes'));
  assert.ok(maintenance().args.includes('ProxyCommand=/usr/bin/false'));
  assert.ok(maintenance().args.includes('StrictHostKeyChecking=yes'));
  assert.equal(pathOf(sharedTarget({...target,account:target.account+'8'},'maintenance',root)),'none');
  assert.equal(pathOf(sharedTarget(fakeTarget('other.invalid'),'maintenance',root)),'none');
  chmodSync(socket,0o660);
  assert.equal(pathOf(maintenance()),'none');
  chmodSync(socket,0o600);
  chmodSync(dirname(socket),0o755);
  assert.equal(pathOf(maintenance()),'none');
  chmodSync(dirname(socket),0o700);
  local.close();
  await once(local,'close');
  assert.equal(pathOf(maintenance()),'none');
  writeFileSync(socket,'',{mode:0o600});
  assert.equal(pathOf(maintenance()),'none');
  unlinkSync(socket);
  symlinkSync('/dev/null',socket);
  assert.equal(pathOf(maintenance()),'none');
  unlinkSync(socket);
  console.log('Private maintenance socket scope and permissions passed');
}finally{
  if(local.listening)local.close();
  if(socket!=='none')rmdirSync(dirname(socket));
  rmdirSync(root);
}
