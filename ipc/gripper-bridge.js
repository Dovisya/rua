import {spawn} from 'child_process';
import {createInterface} from 'readline';
import {validGrip} from '../gripper.js';

// Python owns the serial port only during a read or a single step. It has no
// motion request until the final live check and durable lock both succeed.
function session(operation,beforeSend){
  return new Promise((resolve,reject)=>{
    const child=spawn('/usr/bin/python3',['-I','-B','./gripper.py',...(operation?['--step']:[])],
      {stdio:['pipe','pipe','ignore']});
    const lines=createInterface({input:child.stdout});
    let authorized=false,result,error;
    const timeout=setTimeout(()=>child.kill(),operation?14500:850);
    child.on('error',()=>{error=Error('无法启动夹爪驱动')});
    child.stdin.on('error',()=>{error=Error('夹爪驱动连接中断')});
    lines.on('line',line=>{
      if(error)return;
      try{
        const state=JSON.parse(line);
        if(!validGrip(state)||result)throw Error(state.error||'夹爪反馈异常');
        if(operation&&!authorized){
          beforeSend(state);
          authorized=true;
          child.stdin.end(operation+'\n');
        }else result=state;
      }catch(e){error=e;child.stdin.end()}
    });
    child.once('close',code=>{
      clearTimeout(timeout);
      if(error||code!==0||!result)reject(error||Error('夹爪驱动无响应'));
      else resolve(result);
    });
    if(!operation)child.stdin.end();
  });
}

let reading;
export const gripper={
  read(){
    if(!reading)reading=session().finally(()=>{reading=null});
    return reading;
  },
  execute(operation,beforeSend){
    if(!['init','open','close'].includes(operation))throw Error('夹爪操作无效');
    return session(operation,beforeSend);
  }
};
