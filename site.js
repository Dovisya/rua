// Private installer settings, never imported by the browser or demo.
import {readFileSync} from 'node:fs';
import {isIPv6} from 'node:net';
import {pathToFileURL} from 'node:url';
import {checkedRobot,macAddress,requireField as check} from './ipc/settings.js';

function devicePath(value,key,kind){
  if(value==null)return null;
  const prefix='/dev/'+kind+'/by-id/';
  check(typeof value==='string'&&value.startsWith(prefix)&&/^[a-zA-Z0-9_+-][a-zA-Z0-9_.+-]*$/.test(value.slice(prefix.length)),'devices.'+key);
  return value;
}
export function validateSite(site){
  check(typeof site?.allowMotion==='boolean','allowMotion');
  const s=site.ssh;
  check(macAddress(s?.adapterMac),'ssh.adapterMac');
  check(typeof s.peer==='string'&&isIPv6(s.peer)&&/^fe[89ab][\da-f]:[\da-f:]+$/i.test(s.peer),'ssh.peer');
  check(typeof s.user==='string'&&/^[a-z_][a-z0-9_-]{0,31}$/.test(s.user),'ssh.user');
  check(typeof s.hostKeyAlias==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(s.hostKeyAlias),'ssh.hostKeyAlias');
  const ssh={user:s.user,adapterMac:s.adapterMac.toLowerCase(),peer:s.peer.toLowerCase(),hostKeyAlias:s.hostKeyAlias};
  const robot=checkedRobot(site.robot);
  const d=site.devices;
  check(d&&typeof d==='object'&&!Array.isArray(d),'devices');
  const devices={};
  for(const k of ['usbCamera','overviewCamera'])devices[k]=devicePath(d[k],k,'v4l');
  for(const k of ['gripper','force'])devices[k]=devicePath(d[k],k,'serial');
  check(!devices.usbCamera||devices.usbCamera!==devices.overviewCamera,'devices.overviewCamera');
  check(!devices.gripper||devices.gripper!==devices.force,'devices.force');
  const id=d.usbCameraId;
  if(devices.usbCamera||id!=null)check(Array.isArray(id)&&id.length===2&&id.every(v=>typeof v==='string'&&/^[0-9a-f]{4}$/i.test(v)),'devices.usbCameraId');
  devices.usbCameraId=id?.map(v=>v.toLowerCase())??null;
  return {ssh,robot,devices,allowMotion:site.allowMotion};
}

let cached;
export function readSite(){
  if(cached)return cached;
  let site;
  try{site=JSON.parse(readFileSync(new URL('./config/site.json',import.meta.url),'utf8'))}
  catch{throw Error('缺少有效的 config/site.json。请参考 config/site.example.json，离线演示用 npm start。')}
  const validated=validateSite(site);
  const {ssh,robot}=validated;
  check(ssh.adapterMac!=='02:00:00:00:00:01'&&ssh.peer!=='fe80::1234'&&ssh.hostKeyAlias!=='rua-ipc.example','ssh（请替换示例）');
  check(robot.mac!=='02:00:00:00:00:02'&&![robot.source,robot.peer].some(v=>v.startsWith('192.0.2.')),'robot（请替换示例）');
  cached=validated;
  return cached;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const {robot,devices,allowMotion}=readSite();
    if(process.argv[2]==='--ipc')console.log(JSON.stringify({robot,devices,allowMotion}));
    else console.log('本地配置格式通过。未联网，未校验硬件。'+(allowMotion?'允许申请实体单步。':'实体控制只读。'));
  }catch(e){console.error(e.message);process.exitCode=1}
}
