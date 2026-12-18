import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateSite} from '../site.js';
const example=()=>JSON.parse(readFileSync(new URL('../config/site.example.json',import.meta.url)));
test('template is explicitly read-only, optional devices disabled',()=>{
  const cfg=validateSite(example());
  assert.equal(cfg.allowMotion,false);
  assert.ok(Object.values(cfg.devices).every(d=>d===null));
  assert.deepEqual(cfg,example());
});
test('reject malformed network settings and ambiguous motion flags',()=>{
  for(const [part,key,value] of [
    ['ssh','user','../usr'],['ssh','peer','fe80::1%en0'],['ssh','peer','::1'],
    ['ssh','adapterMac','00:00:00:00:00:00'],['ssh','hostKeyAlias','a\nb'],
    ['robot','interface','eth0 && ls'],['robot','source','127.0.0.1'],['robot','peer','localhost'],
    ['robot','mac','ff:ff:ff:ff:ff:ff']
  ]){
    const s=example();s[part][key]=value;
    assert.throws(()=>validateSite(s),/配置/);
  }
  for(const allowMotion of [undefined,'true',1,null])
    assert.throws(()=>validateSite({...example(),allowMotion}),/allowMotion/);
});
test('camera identity and unique by-id paths are required for enabled devices',()=>{
  const s=example();
  s.devices.usbCamera='/dev/v4l/by-id/usb-Test-video-index0';
  assert.throws(()=>validateSite(s),/usbCameraId/);
  s.devices.usbCameraId=['abcd','1234'];
  assert.deepEqual(validateSite(s),s);
  s.devices.overviewCamera=s.devices.usbCamera;
  assert.throws(()=>validateSite(s),/overviewCamera/);
  for(const gripper of ['/dev/ttyUSB0','/dev/serial/by-id/../test','/dev/serial/by-id/test;true']){
    assert.throws(()=>validateSite({...example(),devices:{gripper}}),/gripper/);
  }
});
