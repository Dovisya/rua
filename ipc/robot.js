import {makeJog,reads,tcpReads} from '../jog.js';
import {gripper} from './gripper-bridge.js';
import {protocolVersion,speedDegPerSec,accelerationDegPerSec2,linearSpeedMmPerSec,linearAccelerationMmPerSec2} from '../step.js';
import {six} from '../tcp.js';
import http from 'http';
import {randomBytes} from 'crypto';
import {networkInterfaces} from 'os';
import {performance} from 'perf_hooks';
import {execFile} from 'child_process';
import {promisify} from 'util';
import {existsSync,openSync,writeFileSync,fsyncSync,closeSync,unlinkSync} from 'fs';

import {checkedRobot} from './settings.js';

const exec=promisify(execFile);
let source,robot,adapter,peerMac;
export function hardwareServer(site){
  const cfg=checkedRobot(site.robot);
  if(adapter)throw Error('Hardware is already configured');
  source=cfg.source;robot=cfg.peer;adapter=cfg.interface;peerMac=cfg.mac;
  return controlServer(jog,status,site.allowMotion===true);
}
const latch='.rua-pending-step';
const diskLock={
  active:()=>existsSync(latch),
  begin:step=>{
    const fd=openSync(latch,'wx',0o600);
    try{
      writeFileSync(fd,JSON.stringify({...step,time:new Date().toISOString()}));
      fsyncSync(fd);
    }finally{closeSync(fd)}
  },
  end:()=>unlinkSync(latch)
};
async function verifyPeer(){
  const {stdout}=await exec('/usr/sbin/ip',['neigh','show',robot,'dev',adapter],{timeout:300});
  const fields=stdout.trim().split(/\s+/);
  const i=fields.indexOf('lladdr');
  return fields[0]===robot&&i>0&&fields[i+1]===peerMac&&
    ['REACHABLE','STALE','DELAY','PROBE'].includes(fields[i+2]);
}
const queries = {
  model:'RobotConfig.getRobotType',
  mode:'RobotState.getRobotModeType',
  safety:'RobotState.getSafetyModeType',
  joints:'RobotState.getJointPositions',
  tcp:'RobotState.getTcpPose'
};
let serial=0;
function rpc(method,params=[]) {
  if(!networkInterfaces()[adapter]?.some(x=>x.address===source))throw Error('工控机网卡不可用');
  const id=++serial;
  return new Promise((resolve,reject)=>{
    const payload=JSON.stringify({jsonrpc:'2.0',id,method:method.startsWith('RuntimeMachine.')?method:'rob1.'+method,params});
    const req=http.request({host:robot,agent:false,port:9012,path:'/jsonrpc',method:'POST',localAddress:source,
      headers:{Connection:'close','Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)},
      timeout:750}, res=>{
      let data='';
      res.on('error',reject);
      res.on('data',buf=>{data+=buf;if(data.length>8192) res.destroy(new Error('oversize'))});
      res.on('end',()=>{
        try{
          const msg=JSON.parse(data);
          if(res.statusCode!==200 || msg.id!==id || msg.error || msg.jsonrpc!=='2.0') throw Error('RPC');
          resolve(msg.result);
        }catch(e){reject(e)}
      });
    });
    const timeout=setTimeout(()=>req.destroy(Error('控制柜响应超时')),750);
    req.on('close',()=>clearTimeout(timeout));req.on('error',reject);
    req.end(payload);
  });
}
export function valid(o){
  return o.model==='aubo_i5H' && [o.mode,o.safety].every(x=>typeof x==='string'&&x.length>0) &&
    [o.tcp,o.joints].every(x=>Array.isArray(x)&&x.length===6&&x.every(Number.isFinite));
}
const allow=new Set([...Object.values(reads),...Object.values(tcpReads)]);
export function readState(method){
  if(!allow.has(method))throw Error('不支持的查询');
  return rpc(method);
}
const jog=makeJog({read:readState,peer:verifyPeer,lock:diskLock,gripper,
  forward:q=>rpc('RobotAlgorithm.forwardKinematics',[q]),
  inverse:(q,pose)=>rpc('RobotAlgorithm.inverseKinematics',[q,pose]),
  moveLine:(...params)=>rpc('MotionControl.moveLine',params),
  move:(...params)=>rpc('MotionControl.moveJoint',params)});
async function sample(){
  const started=performance.now();
  if(!networkInterfaces()[adapter]?.some(x=>x.address===source)) return {error:'请检查 工控机网卡和静态 IP'};
  const o={};
  try{
    for(const [k,m] of Object.entries(queries))o[k]=await rpc(m);
    if(!valid(o))return {error:'机型或状态数据不匹配'};
    o.offset=null;
    try{
      const offset=await readState(tcpReads.offset);
      if(six(offset))o.offset=offset;
    }catch{} // Joint view remains available if TCP metadata cannot be read.
    return {...o,ms:Math.round(performance.now()-started)};
  }catch{return {error:'控制柜未响应或接口不可用'}}
}
// Coalesce multiple browser tabs. No polling when the dashboard is closed.
let cached, next=0, pending;
async function status(){
  if(pending)return pending;
  if(Date.now()<next)return cached;
  pending=sample().then(s=>{cached=s;next=Date.now()+(s.error?1000:120);return s}).finally(()=>{pending=null});
  return pending;
}

export function controlServer(control, get, allowMotion=false){
  // Challenge generated on the IPC's monotonic clock. A delayed Wi-Fi commit
  // cannot be replayed after the dashboard has lost its status heartbeat.
  const ticks=new Map();
  return http.createServer(async(req,res)=>{
    const send=(obj,code=200)=>{
      res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify(obj));
    };
    try{
      if(req.method==='GET'&&req.url==='/api/gripper'&&control.gripperStatus)
        return send(await control.gripperStatus());
      if(req.method==='GET'&&req.url==='/api/status'){
        const snapshot=await get(), tick=randomBytes(10).toString('hex'), now=performance.now();
        for(const [id,t] of ticks)if(now-t>1200)ticks.delete(id);
        if(valid(snapshot))ticks.set(tick,now);
        return send({...snapshot,locked:control.locked(),motionEnabled:allowMotion===true,v:protocolVersion,speedDegPerSec,accelerationDegPerSec2,
          linearSpeedMmPerSec,linearAccelerationMmPerSec2,tick});
      }
      const match=/^\/api\/jog\/(arm|commit|cancel)$/.exec(req.url);
      if(req.method!=='POST'||!match)return send({},404);
      if(allowMotion!==true)return send({error:'工控机配置为只读'},403);
      let text='';
      for await(const chunk of req){text+=chunk;if(text.length>128)return send({},400)}
      const data=JSON.parse(text), recent=ticks.get(data.tick);
      delete data.tick;
      const fresh=()=>Number.isFinite(recent)&&performance.now()-recent<1200;
      if(match[1]==='commit'&&!fresh()){
        await control.run('cancel',{token:data.token});
        return send({error:'状态过期或链路延迟过大，已取消，请重新选择'});
      }
      const result=await control.run(match[1],data,()=>!res.destroyed&&!!res.socket&&!res.socket.destroyed&&
        (match[1]!=='commit'||fresh()));
      next=0;
      return send(result);
    }catch{return send({error:'工控机请求未完成'},500)}
  });
}
