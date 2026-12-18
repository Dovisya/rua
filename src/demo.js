// Self-contained demonstration. No remote host, authentication or API in this entry.
import {createIcons,Maximize} from 'lucide';
import {byId as $,demoPad,labelView,middle,axisNames} from './panel.js';
import {bindFocus} from './focus.js';
import {preview} from './preview.js';
import {blend} from './kinematics.js';
import {createDemoScene} from './demo-scene.js';
import {amountFor} from '../step.js';
import {gripAmount} from '../gripper.js';

const home=[0,-8,108,26,90,0],tool=[0,0,.155,0,0,0];
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
demoPad();
const cameras=['工作区全景','夹爪近景'].map((name,i)=>{
  const panel=document.createElement('article');
  panel.className='camera panel';
  panel.innerHTML='<div class="feed-bar"><h2></h2><button type="button" class="enlarge" title="放大画面" aria-label="放大'+name+'"><i data-lucide="maximize"></i></button></div><div class="frame"></div>';
  labelView(panel,i+1,name);
  $('response').before(panel);
  return panel;
});
createIcons({icons:{Maximize}});
cameras.forEach(bindFocus);
const pad=$('pad'),feedback=$('response');
const keys=[...pad.querySelectorAll('button')];
function report(message,error=false){
  feedback.toggleAttribute('data-error',error);
  feedback.textContent=message;
}

function start(draw){
  let angles,opening,animating=false;
  function ready(held){
    animating=false;
    pad.setAttribute('aria-busy','false');
    for(const b of keys){
      b.removeAttribute('data-pending');
      b.disabled=false;
    }
    $('gripState').textContent=held?'已夹持':opening===1?'已打开':'已闭合';
    $('gripOpen').disabled=opening===1;
    $('gripClose').disabled=opening!==1;
    $('demoReset').disabled=false;
  }
  function reset(){
    angles=home.slice();
    opening=1;
    draw.reset();
    ready(draw(angles,opening));
    report('');
  }
  $('demoReset').onclick=reset;
  pad.addEventListener('click',event=>{
    const key=event.target.closest('button');
    if(!key||key.disabled||animating)return;
    const {axis,sign}=key.dataset;
    let next=angles,target=opening,caption;
    if(axis){
      const choice={kind:'tcp',frame:'base',axis:axisNames.indexOf(axis)+1,level:middle,sign:sign==='plus'?1:-1};
      const step=preview(angles,choice,tool);
      if(!step||step.pose[2]<0){
        report(step?'已到桌面边界':'超出仿真范围',true);
        return;
      }
      next=step.angles;
      caption=axis+' '+(choice.sign===1?'+':'−')+amountFor(choice)+(choice.axis<=3?' mm':'°');
    }else{
      const operation=key.id==='gripOpen'?'open':'close';
      target=gripAmount(operation)/1000;
      caption=operation==='open'?'夹爪打开':'夹爪闭合';
    }
    animating=true;
    pad.setAttribute('aria-busy','true');
    keys.forEach(b=>b.disabled=true);
    key.dataset.pending='moving';
    $('demoReset').disabled=true;
    const begin=performance.now(),duration=reduced.matches?0:320;
    function paint(now){
      const t=duration?Math.max(0,Math.min(1,(now-begin)/duration)):1;
      const held=draw(blend(angles,next,t),opening+(target-opening)*t*t*(3-2*t));
      if(t<1){requestAnimationFrame(paint);return}
      angles=next;opening=target;
      ready(held);
      report(held&&!axis?'已夹持黑板擦':caption+'　✓');
    }
    requestAnimationFrame(paint);
  });
  reset();
}
try{
  start(createDemoScene(...cameras.map(cam=>cam.querySelector('.frame'))));
}catch(error){
  console.error(error);
  keys.forEach(button=>button.disabled=true);
  $('demoReset').disabled=true;
  report('无法加载三维场景，请使用支持 WebGL 2 的浏览器并启用硬件加速。',true);
}
