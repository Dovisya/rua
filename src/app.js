import {initTelemetry} from './telemetry.js';
import {axisNames,deskProfile} from './panel.js';
import {mountDesk,renderDesk} from './desk.js';
import {manualUI,matchingStep,displayText} from './manual.js';
import {gripperUI} from './gripper-ui.js';
import {levels,speedDegPerSec,linearSpeedMmPerSec} from '../step.js';
import {createIcons,LayoutDashboard,ScrollText,ChevronDown,Scan,Grid3x3,Maximize,Minus,Plus,Axis3d,SlidersHorizontal,Box,MapPinPlus,RotateCcw,Play,Square,Info,Activity,ChevronRight,X,Columns2,GripHorizontal} from 'lucide';
import {sceneUI} from './scene.js';
import {blend,deg,initial} from './kinematics.js';
import {preview,tcpPose,anchoredTool} from './preview.js';

const $=id=>document.getElementById(id);
const simple=location.hash!=='#full';
document.body.classList.toggle('simple',simple);
const stamp=()=>new Date().toLocaleTimeString('zh-CN',{hour12:false});
const fmt=value=>(Math.abs(value)<.005?0:value).toFixed(2);
const six=v=>Array.isArray(v)&&v.length===6&&v.every(Number.isFinite);
const poseLabels=axisNames;
const poseUnits=v=>v.map((n,i)=>n*(i<3?1000:deg));
const profile=()=>({kind:'joint',frame:'base',joint:2,tcp:0});
const simulated=profile();
const newPhysical=()=>simple?deskProfile():{...profile(),joint:0};
let physical=newPhysical(),manual=false;
let sample=null,sim=true,angles=[...initial],baseline=[...initial],simOffset,simAnchor,started=false,busy=false,pointsOpen=false;
let timer,expiry,request=false,error='正在连接',animation=null,connected;
const config=()=>manual||simple?physical:simulated;
const installed=()=>six(sample?.offset)?sample.offset:undefined;
const offset=()=>sim?(simAnchor??simOffset):installed()?anchoredTool(angles,sample.tcp):undefined;
const load=(key,check)=>{try{const a=JSON.parse(localStorage.getItem(key));if(Array.isArray(a)&&a.every(check))return a}catch{}return []};
const persist=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value));return true}catch{return false}};
const entries=load('rua.log',i=>typeof i?.text==='string'&&typeof i.time==='string');
// Polling diagnostics stay out of the event strip and the operator's action history.
function gripDiagnostic(text){
  const records=load('rua.gripperLog',i=>typeof i?.text==='string'&&typeof i.time==='string');
  records.unshift({time:new Date().toISOString(),text});
  persist('rua.gripperLog',records.slice(0,50));
}
const points=load('rua.points',p=>six(p)&&p.every(n=>Math.abs(n)<=360));
function row(parent,...values){
  const el=document.createElement('div');el.className='item';
  for(const v of values){
    if(v instanceof Node){el.append(v);continue}
    const node=document.createElement(parent===$('info')&&el.childElementCount?'strong':'span');node.textContent=v;el.append(node);
  }
  parent.append(el);
}
function showLog(){
  $('entries').replaceChildren();
  for(const {text,time} of entries)row($('entries'),time,displayText(text));
}
function log(text){
  const time=stamp();
  $('event').textContent=displayText(text);$('time').textContent=time;
  entries.unshift({time,text});entries.splice(150);persist('rua.log',entries);
  if($('logs').open)showLog();
}
function select(btn,on){btn.classList.toggle('selected',on);btn.setAttribute('aria-pressed',on)}
function choice(axis,sign){
  const settings=config(),{kind}=settings;
  return {kind,axis,sign,level:settings[kind],frame:kind==='tcp'?settings.frame:'base'};
}
function label(c){
  const {kind,axis,sign,level,frame}=c;
  const tcp=kind==='tcp',linear=tcp&&axis<=3;
  const vector=tcp?(frame==='base'?'基座 ':'工具 ')+poseLabels[axis-1]:'J'+axis;
  return vector+(sign>0?' +':' −')+(linear?levels[level].mm+' mm':levels[level].deg+'°');
}
function toSimulation(){
  started=true;
  if(!sim){
    baseline=[...angles];
    simAnchor=offset();
    simOffset=installed()?.slice();
    sim=true;
  }
}

// Preview never calls either motion endpoint. A button click recomputes its own choice.
let hover=null;
function clearPreview(){
  if(!hover)return;
  hover=null;
  $('previewHint').hidden=true;
  $('view').classList.remove('previewing');
  draw.preview(null);
}
function updatePreview(){
  if(!hover)return;
  if(hover.button.disabled||busy||stepUI.busy()||pointsOpen||(!sim&&!sample)){
    clearPreview();
    return;
  }
  const c=choice(hover.axis,hover.sign);
  const result=preview(angles,c,offset());
  draw.preview(result?.angles??null,offset());
  let hint='本地模型无法预览该姿态';
  if(result){
    hint='预览 '+label(c);
    if(c.kind==='joint')hint+=' · TCP ≈ '+result.deltaMm.toFixed(2)+' mm';
    else{
      const changes=result.angles.map((angle,i)=>angle-angles[i]);
      const j=changes.reduce((largest,d,i)=>Math.abs(d)>Math.abs(changes[largest])?i:largest,0);
      hint+=' · J'+(j+1)+' 预计 '+(changes[j]>=0?'+':'')+fmt(changes[j])+'°';
    }
  }
  $('previewHint').classList.toggle('caution',!result);
  $('previewHint').textContent=hint;
  $('previewHint').hidden=false;
  $('view').classList.add('previewing');
}
function step(event,axis,sign){
  if(simple&&!manual)return;
  if(busy||stepUI.busy()||pointsOpen||event.currentTarget.disabled)return;
  const c=choice(axis,sign);
  clearPreview();
  if(manual){
    if(c.kind==='tcp'&&!installed())return;
    stepUI.choose(event,c);
    return;
  }
  const result=preview(angles,c,offset());
  if(!result){log('模拟 '+label(c)+' · 目标不可达或超出范围');return}
  toSimulation();
  angles=[...result.angles];
  log('模拟 '+label(c)+(c.kind==='joint'?' → '+fmt(angles[axis-1])+'°':''));
  render();
}

const jointRows=Array.from({length:6},(_,i)=>{
  const el=document.createElement('div');el.className='joint';
  el.innerHTML='<strong></strong><button><i data-lucide="minus"></i></button><div class="readout"><output></output><div class="track"><i></i><b></b></div><small class="direction" hidden></small></div><button><i data-lucide="plus"></i></button>';
  const buttons=[...el.querySelectorAll('button')];
  buttons.forEach((button,k)=>{
    const axis=i+1,sign=k?1:-1;
    const text=document.createElement('span');
    text.className='axis-action';
    button.append(text);
    const show=()=>{hover={button,axis,sign};updatePreview()};
    const hide=()=>{if(hover?.button===button)clearPreview()};
    if(!simple){
      button.onpointerenter=e=>{if(e.pointerType!=='touch')show()};
      button.onpointerleave=button.onblur=hide;
      button.onfocus=()=>{if(button.matches(':focus-visible'))show()};
    }
    button.onclick=event=>step(event,axis,sign);
  });
  $('joints').append(el);
  return {el,buttons,name:el.firstChild,num:el.querySelector('output'),track:el.querySelector('.track'),
    bar:el.querySelector('.track i'),knob:el.querySelector('.track b'),direction:el.querySelector('.direction')};
});
const coords=poseLabels.map(name=>{
  const el=document.createElement('div');el.className='coord';el.innerHTML='<span>'+name+'</span><b></b>';$('coords').append(el);return el.lastChild;
});
const steps=levels.map(({name},i)=>{
  const button=document.createElement('button');
  button.dataset.level=i;button.innerHTML='<b></b><span></span>';
  button.firstChild.textContent=name;
  button.onclick=()=>configure(config().kind,i);
  $('steps').append(button);
  return button;
});
createIcons({icons:{LayoutDashboard,ScrollText,ChevronDown,Scan,Grid3x3,Maximize,Minus,Plus,Axis3d,SlidersHorizontal,Box,MapPinPlus,RotateCcw,Play,Square,Info,Activity,ChevronRight,X,Columns2,GripHorizontal}});
if(simple)mountDesk();
const draw=simple?null:sceneUI();
const stepUI=manualUI({log,refresh:poll,render,current:()=>manual?sample:null});
const gripUI=gripperUI(stepUI,simple,gripDiagnostic);
const cameraOptions=[...$('cameraLayout').querySelectorAll('button')];
function showCameras(camera){
  document.querySelector('.left').dataset.camera=camera;
  for(const option of cameraOptions)select(option,option.dataset.camera===camera);
}
for(const option of cameraOptions)option.onclick=()=>showCameras(option.dataset.camera);
showCameras('both');
$('joints').addEventListener('keydown',event=>{
  if(manual&&event.repeat&&['Enter',' '].includes(event.key))event.preventDefault();
});
function settingsFrozen(){
  return (simple&&!manual)||busy||(!sim&&!sample)||(stepUI.busy()&&!(manual&&stepUI.preparing?.()));
}
function configure(property,value){
  if(simple||settingsFrozen()||pointsOpen)return;
  if(manual&&value==='tcp'&&!installed())return;
  if(config()[property]===value)return;
  clearPreview();
  stepUI.cancel();
  config()[property]=value;
  if(manual)stepUI.configure(physical);
  render();
}
$('jointMode').onclick=()=>configure('kind','joint');
$('tcpMode').onclick=()=>configure('kind','tcp');
$('baseFrame').onclick=()=>configure('frame','base');
$('toolFrame').onclick=()=>configure('frame','tool');

function showOffset(){
  const value=sim?simOffset:installed();
  const node=$('toolOffset');
  if(!value){
    node.textContent=sim?'模拟假设 TCP = 法兰中心，未计工具长度':'未读取 TCP 偏移 · 末端调节不可用';
    node.title='';
    return;
  }
  const values=poseUnits(value).map(fmt);
  const xyz=values.slice(0,3).join(' / '),rpy=values.slice(3).join(' / ');
  node.title='法兰至 TCP 偏移　XYZ '+xyz+' mm　Rx/Ry/Rz '+rpy+'°';
  node.textContent=value.every(n=>Math.abs(n)<1e-9)?'当前 TCP = 法兰中心，未计工具长度':
    '偏移 '+xyz+' mm'+(value.slice(3).some(n=>Math.abs(n)>1e-9)?' · '+rpy+'°':'');
}
function showSettings(frozen){
  const settings=config(),tcp=settings.kind==='tcp';
  const level=settings[settings.kind],{mm,deg:angle}=levels[level];
  $('frames').hidden=!tcp;$('jointLabel').hidden=tcp;
  $('baseReadout').hidden=!tcp;
  select($('tcpMode'),tcp);select($('jointMode'),!tcp);
  select($('baseFrame'),settings.frame==='base');select($('toolFrame'),settings.frame==='tool');
  for(const id of ['jointMode','baseFrame','toolFrame'])$(id).disabled=frozen;
  $('tcpMode').disabled=frozen||(manual&&!installed());
  $('stepTip').textContent=tcp?'平移 mm / 旋转 °':'仅调节三维模型';
  $('realStepSize').textContent=tcp?
    mm+' mm / '+angle+'° · 限速 '+linearSpeedMmPerSec+' mm/s / '+speedDegPerSec+'°/s':
    angle+'° · 限速 '+speedDegPerSec+'°/s';
  steps.forEach((button,i)=>{
    const level=levels[i];
    const text=(tcp?level.mm+'mm / ':'')+level.deg+'°';
    if(button.lastChild.textContent!==text)button.lastChild.textContent=text;
    select(button,i===settings[settings.kind]);
    button.disabled=frozen;
  });
}
function render(fit=false){
  const real=!sim&&sample;
  const frozen=(simple&&!manual)||busy||stepUI.busy()||(!real&&!sim);
  const settings=config(),tcp=settings.kind==='tcp';
  const missingOffset=manual&&!installed();
  document.body.classList.toggle('single-step',manual);
  document.querySelector('.controls').classList.toggle('manual',manual);
  $('controlTitle').textContent=manual?'实体单步':pointsOpen?'模拟点位':'模拟控制';
  for(const id of ['simActions','simStep','simTag'])$(id).hidden=manual;
  for(const id of ['manualNotice','realStep','manualTag','leaveManual','cameraLayout'])$(id).hidden=!manual;
  if(manual)stepUI.feedback();
  gripUI.show(manual);
  select($('manual'),manual);select($('jog'),!manual&&!pointsOpen);select($('saved'),pointsOpen);
  $('manual').disabled=busy||!sample||sample.motionEnabled!==true||sample.locked||stepUI.busy()||!matchingStep(sample);
  const reason=manual?(simple&&missingOffset?'未读取 TCP 偏移，末端操作不可用':''):sample&&!sample.locked&&sample.motionEnabled!==true?'只读连接 · 未启用实体控制':simple?
    (sample?.locked?'已锁定 · 上一步尚未确认完成，请勿重发':sample&&!matchingStep(sample)?'协议不一致，请刷新':
      connected===false?'控制连接中断':''):
    sample?.locked?'实体单步已锁定 · 上一步尚未确认完成，请核查现场和操作日志，勿重发。':
    sample&&!matchingStep(sample)?'实体单步不可用 · 控制协议不一致，请刷新工作台。':
    connected===false?'实体单步不可用 · 设备离线，请检查连接。':'';
  $('manualReason').hidden=!reason;
  if($('manualReasonText').textContent!==reason)$('manualReasonText').textContent=reason;
  if(simple)renderDesk({manual,reason,stepUI,offline:connected===false});
  $('adjust').hidden=pointsOpen;$('points').hidden=!pointsOpen;
  $('source').textContent=manual?'实体单步':sim?'模拟预览':real?'实时只读':'已断线 · 最后姿态';
  $('source').classList.toggle('real',!!real);
  $('source').classList.toggle('manual-source',manual);
  $('machine').textContent=sim?(busy?'正在回放':'本地模型'):real?sample.mode+' · '+sample.safety:'数据已失效';
  $('poseTitle').textContent=sim?'模拟 TCP':'末端位姿 TCP';
  $('hint').textContent=busy?'按 Esc 可停止模拟，不会中止已提交的动作。':pointsOpen?'仅回放模拟模型，不会下发点位。':
    sim?'模拟仅供参考，不检查现场碰撞。':real?'调节时自动切到模拟，设备保持只读。':displayText(error);
  if(manual)$('hint').textContent=!matchingStep(sample)?'协议不一致，请刷新工作台。':
    sample?.locked&&!stepUI.busy()?'单步已锁定，请现场核查。':
    missingOffset?'未读取 TCP 偏移，已禁用末端调节。':'网页无法急停，请使用实体急停。';
  select($('live'),!sim&&!manual);select($('sim'),sim);
  $('live').disabled=!sample||busy;$('sim').disabled=busy;
  showSettings(settingsFrozen());
  showOffset();
  const pose=sim?(simple?null:tcpPose(angles,offset())):real?poseUnits(sample.tcp):null;
  coords.forEach((el,i)=>el.textContent=pose?fmt(pose[i]):'—');
  jointRows.forEach(({el,buttons,name,num,track,bar,knob,direction},i)=>{
    const pos=angles[i]/7.2;
    const level=levels[settings[settings.kind]];
    const axis=tcp?poseLabels[i]:'J'+(i+1);
    const unit=tcp&&i<3?' mm':'°';
    name.textContent=axis;
    el.classList.toggle('tcp-axis',tcp);
    num.textContent=pose?fmt(tcp?pose[i]:angles[i])+unit:'—';
    track.hidden=tcp||!pose;direction.hidden=!tcp;
    if(tcp){
      const delta=i<3?level.mm:level.deg;
      const frame=settings.frame==='tool'?'工具':'基座';
      direction.textContent=(manual?frame+(i<3?'平移':'旋转'):settings.frame==='tool'?'基座读数 · 工具':'基座')+' ±'+delta+unit;
    }else{
      bar.style.width=Math.abs(pos)+'%';bar.style.left=(50+Math.min(pos,0))+'%';
      knob.style.left=(50+pos)+'%';
    }
    buttons.forEach((button,k)=>{
      const limit=!tcp&&Math.abs(angles[i]+(k?1:-1)*level.deg)>360+1e-8;
      button.disabled=frozen||(manual&&!stepUI.canStep())||(tcp&&missingOffset)||limit;
      const distance=tcp&&i<3?level.mm:level.deg;
      const frame=tcp?(settings.frame==='tool'?'工具系 ':'基座系 '):'';
      const action=axis+(k?' +':' −');
      const text=button.lastElementChild;
      if(text.textContent!==action)text.textContent=action;
      const description=frame+axis+(k?' 增大 ':' 减小 ')+distance+unit+(manual||simple?'（实体单步）':'（模拟）');
      if(button.getAttribute('aria-label')!==description){
        button.setAttribute('aria-label',description);
        button.dataset.axis=axis;
        button.dataset.sign=k?'plus':'minus';
        button.dataset.frame=tcp?settings.frame:'joint';
        button.dataset.amount=distance;
      }
    });
  });
  for(const id of ['save','play','reset','saved','jog'])$(id).disabled=frozen;
  $('stop').disabled=!busy;
  $('play').disabled=frozen||(pointsOpen&&!points.length);
  $('play').querySelector('span').textContent=pointsOpen?'回放点位':'运行演示';
  for(const b of $('points').querySelectorAll('button'))b.disabled=frozen;
  draw?.(angles,fit);
  updatePreview();
}

function pointList(){
  $('count').textContent=points.length;
  const list=$('points');list.replaceChildren();
  if(!points.length)list.innerHTML='<div class="empty">暂无模拟点位<br>调节模型后，点击「记录点位」</div>';
  points.forEach((p,i)=>{
    const name='P'+String(i+1).padStart(2,'0');
    const go=document.createElement('button'),remove=document.createElement('button');
    go.textContent='预览';go.setAttribute('aria-label','预览 '+name);
    go.onclick=()=>play([p],name);
    remove.textContent='移除';remove.setAttribute('aria-label','移除 '+name);
    remove.onclick=()=>{if(!manual&&!busy){points.splice(i,1);persist('rua.points',points);pointList();render();log('已移除模拟点位 '+name)}};
    row(list,name,tcpPose(p,offset()).slice(0,3).map(Math.round).join(', ')+' mm',go,remove);
  });
}
function tab(show){
  clearPreview();
  stepUI.cancel();
  manual=false;
  if(simple)physical=newPhysical();
  pointsOpen=show;
  if(show){toSimulation();pointList()}
  render();
}
$('manual').onclick=event=>{
  if(!event.isTrusted||!sample||sample.motionEnabled!==true||!matchingStep(sample)||sample.locked||busy||manual||stepUI.busy())return;
  clearPreview();
  // Always open a fresh physical session. The simulation's step size and frame never carry over.
  physical=newPhysical();
  manual=true;pointsOpen=false;started=true;sim=false;
  angles=sample.joints.map(a=>a*deg);baseline=[...angles];
  stepUI.configure(physical);
  render(true);
  const preset=levels[physical[physical.kind]];
  log('已进入实体单步 · '+(simple?'基座系末端 '+preset.mm+' mm / '+preset.deg+'°':'关节每次 '+preset.deg+'°'));
};
$('leaveManual').onclick=()=>{tab(false);log('已退出实体单步，已提交的动作不受影响')};
function disarm(reason=''){
  clearPreview();
  if(manual){tab(false);log(reason+'已退出实体单步，已提交的动作不受影响')}
}
window.addEventListener('blur',()=>disarm('窗口失焦，'));
window.addEventListener('pagehide',()=>disarm());
window.addEventListener('hashchange',()=>{
  if(location.hash!=='#sim'&&simple===(location.hash!=='#full'))return;
  if(stepUI.busy()){
    history.replaceState(null,'',simple?'/':'/#full');
    return;
  }
  disarm();
  location.reload();
});
document.addEventListener('visibilitychange',()=>{if(document.hidden)disarm()});
$('jog').onclick=()=>tab(false);$('saved').onclick=()=>tab(true);
$('save').onclick=()=>{
  if(manual||busy||stepUI.busy())return;
  if(points.length>=30){log('已存满 30 个模拟点位');return}
  points.push([...angles]);pointList();render();
  log('已记录模拟点位 P'+String(points.length).padStart(2,'0')+(persist('rua.points',points)?'':' · 仅本次有效'));
};
$('reset').onclick=()=>{
  if(manual||busy||stepUI.busy())return;
  toSimulation();angles=[...baseline];render(true);log('已恢复本次模拟的初始姿态');
};
$('sim').onclick=()=>{
  if(sim||busy)return;
  clearPreview();stepUI.cancel();manual=false;toSimulation();render();log('已切换到本地模拟');
};
$('live').onclick=()=>{
  if(!sample||busy||(!sim&&!manual))return;
  clearPreview();stepUI.cancel();manual=false;pointsOpen=false;
  sim=false;angles=sample.joints.map(v=>v*deg);render(true);log('正在跟随实时姿态 · 只读');
};
function stop(reason){
  if(!busy)return;
  busy=false;cancelAnimationFrame(animation);render();log(reason);
}
function play(path,label){
  if(manual||busy||stepUI.busy()||!path.length)return;
  clearPreview();
  toSimulation();busy=true;render();log('模拟开始 · '+label);
  let index=0,begin=performance.now(),a=[...angles];
  function tick(now){
    if(!busy)return;
    const t=Math.max(0,Math.min(1,(now-begin)/2000));
    angles=blend(a,path[index],t);render();
    if(t===1){
      a=[...angles];begin=now;index++;
      if(index===path.length){stop('模拟完成 · '+label);return}
    }
    animation=requestAnimationFrame(tick);
  }
  animation=requestAnimationFrame(tick);
}
$('play').onclick=()=>{
  if(pointsOpen)return play(points,'点位回放');
  const from=[...angles];
  const target=d=>from.map((a,i)=>Math.max(-360,Math.min(360,a+d[i])));
  play([target([20,-26,-12,-22,9,35]),target([-15,14,6,24,-18,-35]),from],'关节演示');
};
$('stop').onclick=()=>stop('模拟已停止 · 保留当前姿态');
$('expand').onclick=()=>$('view').classList.toggle('big');
document.addEventListener('keydown',e=>{if(e.key==='Escape'){disarm();stop('模拟已停止');$('view').classList.remove('big')}});
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop('页面已隐藏，模拟已停止');else poll()});
function info(){
  const panel=$('info');panel.replaceChildren();
  for(const [k,v] of [['运行模式',sample?.mode||'—'],['安全模式',sample?.safety||'—'],['整组读取',sample?sample.ms+' ms':displayText(error)],['最近反馈',sample?new Date(sample.time).toLocaleTimeString():'—']])row(panel,k,v);
}
$('connect').onclick=()=>{info();$('details').showModal()};
$('reasonLog').onclick=$('history').onclick=$('all').onclick=()=>{showLog();$('logs').showModal()};
$('home').onclick=()=>{$('view').classList.remove('big');window.scrollTo(0,0)};
document.querySelectorAll('.close').forEach(b=>b.onclick=()=>b.closest('dialog').close());
function update(data){
  // Even if a whole reconnect fits between two polls, never carry authority over.
  if(manual&&(sample?.sessionId!==data?.sessionId||data?.motionEnabled!==true))disarm('连接已更换，');
  sample=six(data?.joints)&&six(data?.tcp)?data:null;error=data?.error||'本地服务未响应，请检查「启动 rua.command」终端。';
  // Refresh the visible disabled state at the same deadline as the existing click check.
  clearTimeout(expiry);
  if(sample)expiry=setTimeout(()=>{if(manual)render()},Math.max(0,sample.time+1201-Date.now()));
  const up=!!sample,first=connected==null;
  $('state').textContent=up?'设备在线':'设备离线';$('connect').classList.toggle('online',up);
  if(connected!==up)log(up?'已连接 · 实时数据只读':error);
  connected=up;
  if(!up&&manual){manual=false;stepUI.cancel();clearPreview();if(simple)physical=newPhysical()}
  if(up&&manual)stepUI.observe(sample);
  if(up&&!started){sim=false;started=true}
  if(up&&!sim){angles=sample.joints.map(n=>n*deg);baseline=[...angles]}
  if(!busy)render(first);
  if($('details').open)info();
}
async function poll(){
  if(request)return;
  clearTimeout(timer);
  request=true;$('retry').disabled=true;
  let s;
  try{
    const res=await fetch('/api/status',{cache:'no-store',signal:AbortSignal.timeout(2200)});
    s=await res.json();
  }catch{}
  request=false;$('retry').disabled=false;
  update(s);
  timer=setTimeout(poll,document.hidden?5000:sample?(manual?240:450):2200);
}
$('retry').onclick=poll;
if(!simple)pointList();
render(true);poll();initTelemetry(simple);
