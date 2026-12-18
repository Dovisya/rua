import {Euler,Quaternion} from 'three';
import {protocolVersion,speedDegPerSec,linearSpeedMmPerSec,accelerationDegPerSec2,linearAccelerationMmPerSec2,
  bridgeTimeoutMs,amountFor,linear,levels} from '../step.js';
import {rad,six,tcpStep,samePose} from '../tcp.js';
import {gripAmount,gripCompleted} from '../gripper.js';
const message=document.getElementById('stepMessage');
const feedbackPanel=document.getElementById('stepFeedback');
const phaseName=document.getElementById('stepPhase');
const phases={ready:'就绪',check:'预检中',moving:'执行中',done:'已到位',contact:'检测到夹持',
  rejected:'未执行',unknown:'请核查',locked:'已锁定',waiting:'不可用'};
const focused=()=>!document.hidden&&document.hasFocus()&&!document.querySelector('dialog[open]');
export const matchingStep=s=>s?.v===protocolVersion&&s.speedDegPerSec===speedDegPerSec&&
  s.linearSpeedMmPerSec===linearSpeedMmPerSec&&s.accelerationDegPerSec2===accelerationDegPerSec2&&
  s.linearAccelerationMmPerSec2===linearAccelerationMmPerSec2;
const ready=s=>s?.motionEnabled===true&&s.mode==='Running'&&s.safety==='Normal'&&!s.locked&&matchingStep(s)&&s.tick&&
  Date.now()-s.time>=0&&Date.now()-s.time<1200;
// Measured displacement between two reported TCPs. Euler readouts may wrap.
function measuredDelta(from,to,choice){
  if(linear(choice)){
    const mm=Math.hypot(...to.slice(0,3).map((n,i)=>n-from[i]))*1000;
    return '实测位移 '+mm.toFixed(2)+' mm';
  }
  const orientation=p=>new Quaternion().setFromEuler(new Euler(p[3],p[4],p[5],'ZYX'));
  const angle=orientation(from).angleTo(orientation(to))/rad;
  return '实测转角 '+angle.toFixed(2)+'°';
}
async function post(action,body,sessionId){
  const response=await fetch('/api/jog/'+action,{
    method:'POST',headers:{'Content-Type':'application/json','X-Rua':'manual-step',...(sessionId?{'X-Rua-Session':sessionId}:{})},
    body:JSON.stringify(body),signal:AbortSignal.timeout(action==='commit'?bridgeTimeoutMs+2000:2500)
  });
  if(!response.ok&&response.status!==503)throw Error('请求失败');
  return await response.json();
}
function matches(grant,choice,state){
  if(!Object.keys(choice).every(key=>choice[key]===grant[key])||
     !six(grant.angles)||!grant.angles.every((a,i)=>Math.abs(a-state.joints[i])<=.015*rad))return false;
  if(choice.kind==='gripper')return true;
  if(choice.kind==='tcp')return samePose(grant.offset,state.offset,1e-7,1e-7)&&
    samePose(grant.from,state.tcp,.00015,.025*rad)&&
    samePose(grant.to,tcpStep(grant.from,choice),1e-7,1e-7);
  return Number.isFinite(grant.from)&&Number.isFinite(grant.to)&&
    Math.abs(grant.from-state.joints[choice.axis-1]/rad)<=.015&&
    Math.abs(grant.to-grant.from-choice.sign*choice.amount)<1e-6;
}

// Format older logs and hardware messages for display without editing saved records.
export function displayText(text){
  return String(text).replaceAll('AUBO-i5H · ','').replaceAll('指定 i5H 真机','指定设备')
    .replaceAll('真机','设备').replaceAll('工控机 SSH','控制连接')
    .replaceAll('未连上工控机，请检查 SSH 会话','控制连接不可用，请检查会话')
    .replaceAll('工控机','控制端');
}

export function manualUI({log,refresh,render,current}){
  let pending=null,cooling=false;
  let phaseKey='ready',detail='等待选择动作';
  const busy=()=>!!pending||cooling;
  const canStep=()=>!busy()&&!!ready(current());
  function feedback(){
    const sample=current();
    let phase=phaseKey,text=detail;
    if(!pending&&sample?.locked&&!(cooling&&['done','contact'].includes(phaseKey))){
      phase='locked';
      if(phaseKey!=='unknown')text='上一步尚未确认完成，请核查现场和操作日志，勿重发';
    }else if(!pending&&!sample?.locked&&!ready(sample)&&phaseKey!=='unknown'){
      phase='waiting';
      text=!matchingStep(sample)?'连接或协议异常，请检查工作台':
        sample.mode!=='Running'||sample.safety!=='Normal'?sample.mode+' · '+sample.safety+'，暂不可单步':
        '状态反馈已过期，等待刷新';
    }
    if(feedbackPanel.dataset.phase!==phase)feedbackPanel.dataset.phase=phase;
    if(phaseName.textContent!==phases[phase])phaseName.textContent=phases[phase];
    const visible=displayText(text);
    if(message.textContent!==visible)message.textContent=visible;
  }
  function display(phase,text){
    phaseKey=phase;detail=text;feedback();
  }
  function configure(settings){
    if(pending)display('check','参数已改变，正在取消预检');
    else{
      const preset=levels[settings[settings.kind]];
      const frame=settings.frame==='base'?'基座系':'工具系';
      display('ready',settings.kind==='joint'?'关节 · '+preset.name+' · 每步 '+preset.deg+'°':
        'TCP · '+frame+' · '+preset.name+' · 读数为基座系');
    }
  }
  function report(text,phase=pending?.sent?'unknown':'rejected'){
    display(phase,text);log(text);
  }
  function cancel(){
    if(pending&&!pending.sent){
      pending.cancelled=true;
      pending.button.removeAttribute('data-pending');
    }
  }
  function observe(s){
    if(!pending||pending.sent)return;
    if(!ready(s)||s.joints.some((x,i)=>Math.abs(x-pending.state.joints[i])>.015*rad)||
       (pending.tcp&&!samePose(s.offset,pending.state.offset,1e-7,1e-7)))cancel();
  }
  async function choose(event,config){
    if(!event.isTrusted||event.detail>1||!focused()||busy())return;
    const state=current();
    if(!ready(state)){report('设备状态不可用，请检查连接或锁定状态');return}
    const {kind,axis,sign,frame,level,operation,position}=config;
    const grip=kind==='gripper';
    const choice=grip?{v:protocolVersion,kind,operation,position,amount:gripAmount(operation)}:
      {v:protocolVersion,kind,axis,sign,frame,level,amount:amountFor(config)};
    const tcp=kind==='tcp';
    if(tcp&&!six(state.offset)){report('未读取到 TCP 偏移，已禁止末端动作');return}
    // Pin the heartbeat and full pose observed at click time, including the active tool.
    const step={state,tcp,start:performance.now(),sent:false,cancelled:false,button:event.currentTarget};
    pending=step;
    step.button.dataset.pending='check';
    const label=grip?{init:'夹爪向外回零',open:'夹爪打开至 100%',close:'夹爪闭合至 '+choice.amount/10+'%'}[operation]:
      (tcp?(frame==='base'?'基座 ':'工具 ')+['X','Y','Z','Rx','Ry','Rz'][axis-1]:'实体 J'+axis)+
      (sign>0?' +':' −')+choice.amount+(linear(choice)?' mm':'°');
    display('check',label+' · 正在预检');
    render();
    let grant;
    try{
      grant=await post('arm',choice,state.sessionId);
      if(grant.error||!grant.token){report(grant.error||'预检失败，未提交动作');return}
      observe(current());
      if(step.cancelled||!focused()||performance.now()-step.start>=1200||!matches(grant,choice,state)){
        report('姿态、参数或连接已变化，未提交动作');return;
      }
      step.sent=true;
      step.button.dataset.pending='moving';
      display('moving',label+' · 等待到位反馈');
      render();
      const result=await post('commit',{token:grant.token,tick:state.tick},state.sessionId);
      if(grip&&result.ok&&result.kind===kind&&result.operation===operation&&gripCompleted(result.gripper,operation)){
        const g=result.gripper;
        report((g.state===2?'夹爪检测到夹持':label+' 已到位')+' · 实测开度 '+g.position/10+'%',g.state===2?'contact':'done');
      }else if(!grip&&result.ok&&result.kind===kind&&result.axis===axis&&(tcp?six(result.tcp):Number.isFinite(result.angle)))
        report(label+' 已到位 · '+(tcp?measuredDelta(state.tcp,result.tcp,choice):
          '实测 '+result.angle.toFixed(3)+'°'),'done');
      else report(result.error||'结果未知，请现场核查，禁止重发');
    }catch{
      report(step.sent?'通信中断，动作结果未知。请现场核查，禁止重发。':'预检通信失败，未提交动作');
    }finally{
      if(!step.sent&&grant?.token)post('cancel',{token:grant.token},state.sessionId).catch(()=>{});
      step.button.removeAttribute('data-pending');
      pending=null;
      cooling=true;
      setTimeout(()=>{cooling=false;render()},step.sent?850:350);
      refresh();
      render();
    }
  }
  return {choose,observe,cancel,busy,canStep,configure,feedback,preparing:()=>!!pending&&!pending.sent};
}
