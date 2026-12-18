import {byId as $,layout,labelView} from './panel.js';
import {gripAmount} from '../gripper.js';
import {createElement,Pointer,LogOut,TriangleAlert} from 'lucide';

// Icon-only utility controls. Their accessible names and tooltips live in the
// DOM, never as visible captions, so the workbench stays images and buttons.
const enableTip='启用实体单步。启用后单击控制键会驱动机械臂或夹爪';

function iconButton(button,icon,label,title){
  const svg=createElement(icon);
  svg.setAttribute('aria-hidden','true');
  button.replaceChildren(svg);
  button.title=title;
  button.setAttribute('aria-label',label);
}

export function mountDesk(){
  document.body.classList.add('minimal-ui');
  const axes=$('joints');
  layout({axes,rows:[...axes.children],gripper:$('gripper'),gripState:$('gripState'),minimal:true});
  $('views').prepend($('camera1'),$('camera0'));
  for(const [index,name] of ['夹爪近景','工作区全景'].entries()){
    const panel=$('camera'+index);
    labelView(panel,2-index,name);
    panel.setAttribute('aria-label',name);
    panel.querySelector('.caption').setAttribute('aria-hidden','true');
  }
  const session=document.createElement('div');
  session.id='session';
  session.setAttribute('role','group');
  session.setAttribute('aria-label','实体单步控制');
  iconButton($('manual'),Pointer,'启用实体单步',enableTip);
  iconButton($('leaveManual'),LogOut,'退出实体单步','退出实体单步，已提交的动作不受影响');
  iconButton($('gripInit'),TriangleAlert,'清空后初始化 · 张开','初始化夹爪会向外张开，请先清空内外空间');
  session.append($('manual'),$('leaveManual'),$('gripInit'));
  $('views').append(session);
  // A press on a disabled motion key can only point to the separate manual gate.
  $('pad').addEventListener('pointerdown',event=>{
    const gate=$('manual');
    if(gate.hidden||gate.disabled||!event.target.closest('button:disabled'))return;
    gate.animate([{outline:'3px solid #d97c21',outlineOffset:'2px'},
      {outline:'3px solid transparent',outlineOffset:'8px'}],{duration:650,iterations:2});
  },true);
  $('response').append($('manualReason'),$('stepFeedback'),$('gripState'));
  $('gripper').hidden=false;
  $('gripState').textContent='';
  for(const [id,operation,name] of [['gripOpen','open','打开'],['gripClose','close','闭合']]){
    const button=$(id);
    button.replaceChildren(button.querySelector('svg'));
    button.title=name+'至 '+gripAmount(operation)/10+'%';
    button.setAttribute('aria-label',name);
  }
}

export function renderDesk({manual,reason,stepUI,offline}){
  const feedback=$('stepFeedback');
  const busy=stepUI.busy();
  const important=busy||feedback.dataset.phase==='unknown';
  $('pad').setAttribute('aria-busy',String(busy));
  const action=$('manual');
  action.hidden=manual;
  $('manualReason').classList.toggle('connection-lost',offline);
  if(!manual){
    const unavailable=busy&&!offline&&['check','moving'].includes(feedback.dataset.phase)?'上一步处理中':reason;
    action.title=unavailable||enableTip;
    action.setAttribute('aria-label',unavailable?'实体单步不可用：'+unavailable:'启用实体单步');
  }
  feedback.hidden=(!manual&&!important)||feedback.dataset.phase==='ready';
  $('manualReason').hidden=!reason||important;
}
