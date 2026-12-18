import {randomUUID} from 'node:crypto';
import {tunnel} from './bridge.js';
import {sessionAuth} from './session-auth.js';

// Retry only SSH startup. Never enqueue, migrate or retry an HTTP request.
export function reconnect({open=tunnel,auth=sessionAuth(),schedule=setTimeout,unschedule=clearTimeout,log=console.error}={}){
  let active,timer,stopped=false,blocked=false,delay=1000;
  function start(){
    if(stopped||blocked)return;
    const attempt={id:randomUUID()};
    active=attempt;
    function exit(fatal){
      if(active!==attempt||stopped)return;
      active=null;
      if(fatal){
        auth.clear();blocked=true;
        log('登录或主机校验失败，已停止重试。请核查终端后重新打开「启动 rua.command」。');
        return;
      }
      log('SSH 断开，'+delay/1000+' 秒后重连。不会恢复单步或重发动作。');
      timer=schedule(start,delay);
      delay=Math.min(15000,delay*2);
    }
    try{attempt.link=open(exit,auth)}catch{exit(true)}
  }
  start();
  return {
    id:()=>active?.id,
    offline:()=>!active,
    blocked:()=>blocked,
    async access(...args){
      const current=active;
      if(!current?.link)throw Error('SSH 不可用');
      const result=await current.link.access(...args);
      if(current!==active)throw Error('SSH 会话已变更');
      if(!current.ready){
        current.ready=true;delay=1000;
        log('SSH 已连接，单步需在工作台手动启用。');
      }
      return result;
    },
    close(){
      stopped=true;unschedule(timer);
      const current=active;active=null;
      current?.link.close();auth.clear();
    }
  };
}
