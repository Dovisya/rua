// Only the layout is shared. The offline entry never imports the physical control handlers.
import {createIcons, Move3d, Rotate3d, RotateCcw, Maximize, GripHorizontal} from 'lucide';
import {levels} from '../step.js';
import {gripAmount} from '../gripper.js';

export const middle=2;
export const axisNames=['X','Y','Z','Rx','Ry','Rz'];
export const deskProfile=()=>({kind:'tcp',frame:'base',tcp:middle});
export const byId=id=>document.getElementById(id);

function group(id,label,icon,amount){
  const section=document.createElement('section');
  section.id=id;
  section.className='action-group';
  section.innerHTML='<h2><i data-lucide="'+icon+'"></i>'+label+'<small>'+amount+'</small></h2>';
  return section;
}

function gripButton(name,operation,path){
  const button=document.createElement('button');
  button.type='button';
  button.id=operation==='open'?'gripOpen':'gripClose';
  button.title=name+'至 '+gripAmount(operation)/10+'%';
  button.setAttribute('aria-label',name);
  button.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+path+'"/></svg>'+name;
  return button;
}

export function layout({demo=false,axes,rows,gripper,gripState,minimal=false}){
  const desk=byId('desk');
  desk.innerHTML=minimal?`
    <section id="views" aria-label="双路画面"><div id="response" role="status" aria-live="polite"></div></section>
    <section id="pad" aria-label="末端单步控制 · 基座系"></section>`:`
    <div class="desk-head">
      <div class="wordmark">
        <svg viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" fill="currentColor" rx="12"/>
        <path d="M10 30h13m-6-1-5-11a4.5 4.5 0 0 1 3-6l9-2a4 4 0 0 1 2 8l-7 1 4 10M28 18l1.5 4m-3 3 3-3 3 .5" fill="none" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>rua
      </div>
      <h1>${demo?'仿真控制平台':''}</h1>
      <span class="desk-frame">基座坐标系</span>
      <div id="session">${demo?'<button type="button" id="demoReset" title="重置机械臂和黑板擦"><i data-lucide="rotate-ccw"></i>复位</button>':''}</div>
    </div>
    <section id="views" aria-label="双路画面"><div id="response" role="status" aria-live="polite"></div></section>
    <section id="pad" aria-label="末端单步控制 · 基座系"></section>`;
  const preset=levels[middle];
  const translate=group('translations','平移','move-3d',preset.mm+' mm');
  const rotate=group('rotations','旋转','rotate-3d',preset.deg+'°');
  const fingers=group('fingers','夹爪','grip-horizontal','');
  fingers.querySelector('small').replaceWith(gripState);
  // Preserve the original elements and their event listeners on the physical desk.
  translate.append(...rows.slice(0,3));
  rotate.append(...rows.slice(3));
  axes.append(translate,rotate);
  fingers.append(gripper);
  byId('pad').append(axes,fingers);
  createIcons({icons:{Move3d,Rotate3d,RotateCcw,Maximize,GripHorizontal}});
  desk.hidden=false;
}

export function labelView(panel,index,name){
  const title=panel.querySelector('h2');
  const number=document.createElement('span');
  number.textContent='0'+index;
  title.replaceChildren(number,name);
}

export function demoPad(){
  const axes=document.createElement('div');
  axes.id='joints';
  const rows=axisNames.map((axis,i)=>{
    const row=document.createElement('div');
    row.className='joint';
    for(const sign of [-1,1]){
      const b=document.createElement('button');
      b.type='button';
      b.dataset.axis=axis;
      b.dataset.sign=sign>0?'plus':'minus';
      b.textContent=axis+(sign>0?' +':' −');
      const step=i<3?levels[middle].mm+' mm':levels[middle].deg+'°';
      b.setAttribute('aria-label','基座系 '+axis+(sign>0?' 增大 ':' 减小 ')+step);
      row.append(b);
    }
    axes.append(row);
    return row;
  });
  const gripper=document.createElement('div');
  gripper.className='grip-actions';
  gripper.append(
    gripButton('打开','open','M2 5v14M22 5v14M9 8l-4 4 4 4m6-8 4 4-4 4M5 12h14'),
    gripButton('闭合','close','M10 5v14M14 5v14M3 8l4 4-4 4m18-8-4 4 4 4'));
  const gripState=document.createElement('span');
  gripState.id='gripState';
  layout({demo:true,axes,rows,gripper,gripState});
}
