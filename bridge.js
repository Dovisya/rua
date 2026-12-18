// All device traffic goes through OpenSSH stream-local forwards. No LAN web listener.
import {mkdtempSync,rmdirSync,unlinkSync,existsSync} from 'node:fs';
import {spawn} from 'node:child_process';
import http from 'node:http';
import {bridgeTimeoutMs} from './step.js';
import {wiredTarget,sharedTarget} from './wired.js';

export function tunnel(onExit=()=>{},auth){
  let wired;
  try{wired=wiredTarget()}catch(error){
    console.error(error.message);
    onExit(true);
    return null;
  }
  const target=sharedTarget(wired,'workbench');
  if(!target){
    console.error('等待工控机有线网口，未切换到无线网络。');
    onExit(false);
    return null;
  }
  const {args,account,device,base}=target;
  const dir=mkdtempSync('/tmp/rua-public-');
  console.log('rua 有线连接 · '+device+' → '+account);
  args.push('-o','ExitOnForwardFailure=yes');
  for(const key of ['control','sensors'])args.push('-L',dir+'/'+key+':'+base+'/'+key+'.sock');
  let fatal=false,child;
  const prompt=auth?auth.prepare(dir,target.promptAccount,()=>{
    fatal=true;child?.kill();
  }):null;
  if(prompt)args.push('-o','NumberOfPasswordPrompts=1','-o','PreferredAuthentications=publickey,password');
  args.push(account,'cd '+base+' && exec /usr/bin/python3 -u supervise.py');
  child=spawn('/usr/bin/ssh',args,{stdio:['pipe','inherit','pipe'],
    env:{...process.env,LC_ALL:'C',...prompt?.env}});
  let last='';
  child.stderr.on('data',chunk=>{
    process.stderr.write(chunk);
    last=(last+chunk).slice(-2048);
    if(/Permission denied \(|Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|Too many authentication failures/.test(last))fatal=true;
  });
  let wants=0,closed=false;
  const beat=()=>{
    if(closed||!child.stdin.writable)return;
    if(existsSync(dir+'/control'))prompt?.close();
    child.stdin.write(performance.now()<wants?'1':'0');
  };
  const timer=setInterval(beat,2500);
  const close=()=>{
    if(closed)return;
    closed=true;clearInterval(timer);
    process.removeListener('exit',close);
    prompt?.close();
    child.stdin.end();
    for(const key of ['control','sensors'])try{unlinkSync(dir+'/'+key)}catch{}
    try{rmdirSync(dir)}catch{}
  };
  child.stdin.on('error',()=>child.kill());
  child.once('exit',close);
  child.once('close',()=>{
    close();onExit(fatal);
  });
  child.once('error',()=>{fatal=true;close()});
  process.once('exit',close);
  function access(path,body,signal){
    if(closed)throw Error('SSH 连接中断，请重新启动工作台');
    const sensor=path==='/api/force'||path.startsWith('/api/camera/');
    if(sensor){
      const wake=performance.now()>=wants;
      wants=performance.now()+18000;
      if(wake)beat();
    }
    const socketPath=dir+'/'+(sensor?'sensors':'control');
    if(!existsSync(socketPath))throw Error('正在等待 SSH');
    return request(socketPath,path,body,signal);
  }
  return {access,close(){close();child.kill()}};
}

export function request(socketPath,path,body,signal){
  const timeout=path==='/api/jog/commit'?bridgeTimeoutMs:1650;
  const limit=AbortSignal.timeout(timeout);
  const data=body?JSON.stringify(body):undefined;
  return new Promise((resolve,reject)=>{
    const call=http.request({socketPath,path,method:data?'POST':'GET',agent:false,
      signal:signal?AbortSignal.any([signal,limit]):limit,
      headers:data?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}:{}},res=>{
      const chunks=[];let length=0;
      res.on('data',chunk=>{
        length+=chunk.length;
        if(length>1024*1024)res.destroy(Error('响应过大'));
        else chunks.push(chunk);
      });
      res.on('error',reject);
      res.on('end',()=>resolve({code:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));
    });
    call.on('error',reject);call.end(data);
  });
}
