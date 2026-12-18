import test from 'node:test';
import assert from 'node:assert/strict';
import {reconnect} from '../reconnect.js';
import {wiredTarget} from '../wired.js';

// Synthetic site and interfaces. Never read the user's settings or inspect real devices.
const ssh={adapterMac:'02:00:00:00:00:ab',peer:'fe80::2',user:'fixture',hostKeyAlias:'ipc.invalid'};
const resolveTarget=devices=>wiredTarget({getSite:()=>({ssh}),interfaces:()=>devices});

test('missing site configuration stops resolution before probing adapters',()=>{
  assert.throws(()=>wiredTarget({
    getSite:()=>{throw Error('missing test configuration')},
    interfaces:()=>assert.fail('unexpected adapter lookup')
  }),/missing test configuration/);
});

test('only the configured wired adapter may reach the IPC, even after interface renumbering',()=>{
  const addr={family:'IPv6',address:'fe80::1',mac:'02:00:00:00:00:AB'};
  const wireless={en0:[{...addr,mac:'02:00:00:00:00:01'}]};
  assert.equal(resolveTarget(wireless),null);
  assert.equal(resolveTarget({en5:[{...addr,family:'IPv4',address:'192.0.2.10'}]}),null);
  assert.equal(resolveTarget({en5:[{...addr,address:'2001:db8::1'}]}),null);
  for(const name of ['en5','en8']){
    const {account,args,promptAccount,base}=resolveTarget({...wireless,[name]:[addr]});
    assert.equal(account,'fixture@fe80::2%'+name);
    assert.equal(base,'/home/fixture/.local/share/rua-public');
    assert.ok(args.includes('StrictHostKeyChecking=yes'));
    assert.ok(args.includes('HostKeyAlias=ipc.invalid'));
    assert.ok(args.includes('ProxyCommand=none'));
    assert.equal(promptAccount,'fixture@ipc.invalid');
    assert.equal(args[args.indexOf('-S')+1],'none');
  }
});

function fixture(){
  const calls=[],links=[],scheduled=[];
  let cleanups=0;
  const manager=reconnect({
    auth:{clear:()=>++cleanups},log:()=>{},
    schedule(fn,ms){const entry={fn,ms};scheduled.push(entry);return entry},
    unschedule(entry){if(entry)entry.cancelled=true},
    open(exit){
      const link={exit,access:path=>{calls.push(path);return {code:200}},close(){link.closed=true;exit()}};
      links.push(link);return link;
    }
  });
  return {manager,calls,links,scheduled,cleanups:()=>cleanups};
}

test('backoff is bounded, single and resets on a working tunnel; no replay',async()=>{
  const {manager,links,calls,scheduled}=fixture();
  const old=manager.id();
  for(const [i,ms] of [1000,2000,4000,8000,15000,15000].entries()){
    links[i].exit();links[i].exit();
    assert.equal(scheduled.length,i+1);
    assert.equal(scheduled[i].ms,ms);
    assert.ok(manager.offline());
    await assert.rejects(manager.access('/api/jog/commit'));
    scheduled[i].fn();
  }
  assert.notEqual(manager.id(),old);
  assert.deepEqual(calls,[]);
  for(const key of ['status','camera/0','camera/1'])await manager.access('/api/'+key);
  links.at(-1).exit();
  assert.equal(scheduled.at(-1).ms,1000);
  manager.close();
  assert.ok(scheduled.at(-1).cancelled);
  scheduled.at(-1).fn();
  assert.equal(links.length,7);
  assert.deepEqual(calls,['/api/status','/api/camera/0','/api/camera/1']);
});

test('a late response from a dead session is discarded, never retried',async()=>{
  const {manager,links,scheduled,calls}=fixture();
  const hold=Promise.withResolvers();
  links[0].access=path=>{calls.push(path);return hold.promise};
  const pending=manager.access('/api/jog/commit');
  links[0].exit();scheduled[0].fn();
  hold.resolve({code:200});
  await assert.rejects(pending,/变更/);
  assert.deepEqual(calls,['/api/jog/commit']);
  manager.close();
  assert.ok(links[1].closed);
  assert.equal(scheduled.length,1);
});

test('login failures clear session credentials and never retry on their own',()=>{
  const {manager,links,scheduled,cleanups}=fixture();
  links[0].exit(true);
  assert.ok(manager.blocked()&&manager.offline());
  assert.equal(cleanups(),1);
  assert.equal(scheduled.length,0);
});
