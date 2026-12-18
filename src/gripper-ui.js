import {gripAllowed,validGrip} from '../gripper.js';

export function gripperUI(steps, simple=false, diagnostic=()=>{}){
  const panel=document.getElementById('gripper'),label=document.getElementById('gripState');
  const meter=document.getElementById('gripMeter');
  const buttons={init:document.getElementById('gripInit'),open:document.getElementById('gripOpen'),
    close:document.getElementById('gripClose')};
  let active=false,paused=false,status,timer,pollId=0,stamp=0,dropped=false,lastError;
  const fresh=()=>!!status&&performance.now()-stamp<1550;
  function unavailable(reason){
    status=null;
    if(reason!==lastError)diagnostic(reason);
    lastError=reason;
  }
  function enabled(action){
    return active&&!paused&&steps.canStep()&&fresh()&&gripAllowed(status,action);
  }
  function update(){
    if(!active)return;
    if(status&&!fresh())unavailable('开度反馈已过期');
    const s=status;
    buttons.init.hidden=s?.init!==0&&!buttons.init.hasAttribute('data-pending');
    for(const [action,button] of Object.entries(buttons))button.disabled=!enabled(action);
    meter.hidden=s?.init!==1;
    if(!meter.hidden)meter.firstElementChild.style.width=s.position/10+'%';
    const note=['运动中','已到位','检测到夹持','检测到掉落'];
    label.toggleAttribute('data-alert',dropped||s?.init!==1);
    if(simple)label.toggleAttribute('data-warning',dropped);
    const text=!s?(dropped?'检测到掉落':''):s.init===0?'未初始化':s.init===2?'正在初始化':
      simple&&s.state===1?'开度 '+s.position/10+'%':
      '开度 '+s.position/10+'% · '+note[s.state];
    if(label.textContent!==text)label.textContent=text;
  }
  function refresh(ms){
    clearTimeout(timer);
    const id=++pollId;
    if(active&&!paused)timer=setTimeout(()=>read(id),ms);
  }
  async function read(id){
    if(!active||id!==pollId)return;
    const start=performance.now();
    let data;
    try{
      const r=await fetch('/api/gripper',{cache:'no-store',signal:AbortSignal.timeout(950)});
      if(r.ok)data=await r.json();
    }catch{}
    if(!active||id!==pollId)return;
    if(validGrip(data)&&performance.now()-start<950){
      stamp=start;
      status=data;
      dropped=status.state===3;
      lastError=null;
    }else unavailable(data?.error||'未收到夹爪反馈');
    update();
    refresh(status?650:1800);
  }
  for(const [operation,button] of Object.entries(buttons)){
    button.onkeydown=e=>{if(e.repeat&&['Enter',' '].includes(e.key))e.preventDefault()};
    button.onclick=event=>{
      if(!event.isTrusted||event.detail>1||!enabled(operation))return;
      return steps.choose(event,{kind:'gripper',operation,position:status.position});
    };
  }
  return {show(visible){
    // Every step, including arm motion, owns the link through cooldown.
    // Invalidate outstanding reads on both edges. Only a new poll can re-enable a key.
    const busy=visible&&steps.busy();
    if(active!==visible||paused!==busy){
      paused=busy;
      active=visible;panel.hidden=!active&&!simple;
      status=null;
      if(!active){
        dropped=false;lastError=null;
        for(const button of Object.values(buttons))button.disabled=true;
        buttons.init.hidden=meter.hidden=true;
        label.textContent='';
      }
      refresh(0);
    }
    update();
  }};
}
