import {networkInterfaces} from 'node:os';
import {pathToFileURL} from 'node:url';
import {lstatSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {readSite} from './site.js';

// Validate the site before inspecting interfaces. Only a scoped link-local
// destination on the configured adapter is allowed, even after renumbering.
export function wiredTarget({getSite=readSite,interfaces=networkInterfaces}={}){
  const {adapterMac,peer,user,hostKeyAlias}=getSite().ssh;
  const devices=interfaces();
  const device=Object.keys(devices).find(name=>/^en\d+$/.test(name)&&
    devices[name]?.some(a=>a.mac?.toLowerCase()===adapterMac.toLowerCase()&&
      a.family==='IPv6'&&a.address.startsWith('fe80:')));
  if(!device)return null;
  const account=user+'@'+peer+'%'+device;
  const args=['-6','-T','-S','none','-o','ProxyCommand=none',
    '-o','HostKeyAlias='+hostKeyAlias,'-o','StrictHostKeyChecking=yes','-o','UpdateHostKeys=no',
    '-o','ForwardAgent=no','-o','ForwardX11=no',
    '-o','ServerAliveInterval=5','-o','ServerAliveCountMax=2','-o','ConnectTimeout=7'];
  // macOS OpenSSH labels password prompts with HostKeyAlias, not HostName.
  const base='/home/'+user+'/.local/share/rua-public';
  return {account,args,device,base,hostKeyAlias,promptAccount:user+'@'+hostKeyAlias};
}

// A socket has the authority of the SSH login. Only use our own private
// directory, and keep the live control connection independent of any old master.
export function sharedTarget(target,role,root='/tmp'){
  if(!target)return null;
  const owner=process.getuid();
  const dir=join(root,'rua-public-ssh-'+owner);
  const id=createHash('sha256').update(target.account+'|'+target.hostKeyAlias).digest('hex').slice(0,20);
  const socket=join(dir,id);
  const master=role==='workbench';
  try{
    if(master){
      try{mkdirSync(dir,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
    }
    const d=lstatSync(dir);
    if(!d.isDirectory()||d.uid!==owner||(d.mode&0o077))return target;
    if(!master){
      const entry=lstatSync(socket);
      if(!entry.isSocket()||entry.uid!==owner||(entry.mode&0o077))return target;
    }
  }catch{return target}
  const args=[...target.args];
  args[args.indexOf('-S')+1]=socket;
  args.push('-o','ControlPersist=no');
  if(master)args.push('-o','ControlMaster=yes');
  else{
    // Never fall through to a fresh login if the session ends during a handoff.
    args[args.indexOf('ProxyCommand=none')]='ProxyCommand=/usr/bin/false';
    args.push('-o','ControlMaster=no','-o','BatchMode=yes','-o','ClearAllForwardings=yes');
  }
  return {...target,args};
}

// Also used by the optional IPC deployment script. One argument per line.
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  let base;
  try{base=wiredTarget()}catch(error){console.error(error.message);process.exit(1)}
  const target=sharedTarget(base,'maintenance');
  if(!target){console.error('请连接工控机 USB 网卡并确认 IPv6 链路本地地址可用。');process.exit(1)}
  if(process.argv.includes('--reuse-only')&&target===base){
    console.error('当前没有可复用的 rua 有线会话，未发起新登录。');
    process.exit(1);
  }
  console.log([...target.args,target.account].join('\n'));
}
