// Shared by the deployment check and the IPC bundle. No fallback address.
import {isIPv4} from 'net';
export function requireField(ok,key){
  if(!ok)throw Error('请检查配置项 '+key);
}
export function macAddress(v){
  return typeof v==='string'&&/^[0-9a-f][02468ace](:[0-9a-f]{2}){5}$/i.test(v)&&v!=='00:00:00:00:00:00';
}
export function checkedRobot(r){
  requireField(r&&typeof r.interface==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}$/.test(r.interface)&&r.interface!=='lo','robot.interface');
  for(const k of ['source','peer']){
    requireField(typeof r[k]==='string'&&isIPv4(r[k])&&!/^(0|127|2(?:2[4-9]|[3-5][0-9]))\./.test(r[k]),'robot.'+k);
  }
  requireField(r.source!==r.peer,'robot.peer');
  requireField(macAddress(r.mac),'robot.mac');
  return {interface:r.interface,source:r.source,peer:r.peer,mac:r.mac.toLowerCase()};
}
