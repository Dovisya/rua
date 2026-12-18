// Bundled for the IPC. No generic command interface is exposed to the Mac.
import {randomBytes} from 'crypto';
import {performance} from 'perf_hooks';
import {speedDegPerSec,accelerationDegPerSec2,minSpeedFraction,feedbackTimeoutMs,linearSpeedMmPerSec,
  linearAccelerationMmPerSec2,linear,amountFor,levels,samplesFor,protocolVersion} from './step.js';
import {rad as radians,six,samePose,tcpStep} from './tcp.js';
import {gripAllowed,gripAmount,gripPosition,gripCompleted} from './gripper.js';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const keys=(o,n)=>o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).length===n;
const close=(a,b,tolerance)=>six(a)&&six(b)&&a.every((x,i)=>Math.abs(x-b[i])<=tolerance*radians);
const check=(ok,msg)=>{if(!ok) throw new Error(msg)};
export const reads={
  model:'RobotConfig.getRobotType', mode:'RobotState.getRobotModeType',
  operational:'RobotManage.getOperationalMode', simulation:'RobotManage.isSimulationEnabled',
  linked:'RobotManage.isLinkModeEnabled', hand:'RobotManage.isHandguideEnabled',
  back:'RobotManage.isBackdriveEnabled', free:'RobotManage.isFreedriveEnabled',
  servo:'MotionControl.isServoModeEnabled',force:'ForceControl.isFcEnabled',
  speed:'MotionControl.getSpeedFraction',
  min:'RobotConfig.getLimitJointMinPositions', max:'RobotConfig.getLimitJointMaxPositions',
  runtime:'RuntimeMachine.getStatus',within:'RobotState.isWithinSafetyLimits',
  collision:'RobotState.isCollisionOccurred',safety:'RobotState.getSafetyModeType',
  queue:'MotionControl.getQueueSize',trajectory:'MotionControl.getTrajectoryQueueSize',
  exec:'MotionControl.getExecId',steady:'RobotState.isSteady',
  speeds:'RobotState.getJointSpeeds', target:'RobotState.getJointTargetPositions',
  joints:'RobotState.getJointPositions'
};
export const tcpReads={
  offset:'RobotState.getActualTcpOffset',configured:'RobotConfig.getTcpOffset',
  tcp:'RobotState.getTcpPose',
  tcpTarget:'RobotState.getTcpTargetPose', // Last commanded TCP, possibly [] on startup.
  waypoint:'RobotState.getTargetTcpPose'   // Planner waypoint, checked only while idle.
};
const emptyHistory=value=>Array.isArray(value)&&value.length===0;
const tcpArrivalMetres=.00012;
const agreesWithFK=(a,b)=>samePose(a,b,.00005,.015*radians);
const unchangedPose=(a,b)=>samePose(a,b,.00002,.005*radians);
function sameOrigin(a,b){
  return samePose(a.offset,b.offset,1e-7,1e-7)&&unchangedPose(a.from,b.from)&&
    unchangedPose(a.waypoint,b.waypoint)&&
    ((emptyHistory(a.tcpTarget)&&emptyHistory(b.tcpTarget))||unchangedPose(a.tcpTarget,b.tcpTarget));
}
function idle(s){
  return s.steady===true && s.queue===0 && s.trajectory===0 && s.exec===-1 &&
    six(s.speeds)&&s.speeds.every(v=>Math.abs(v)<.002);
}
function stateOK(s){
  return s.safety==='Normal'&&s.mode==='Running'&&s.within===true&&s.collision===false;
}
export async function preflight(read,peer,tcp=false){
  const start=performance.now(), s={};
  for(const [key,method] of Object.entries(tcp?{...reads,...tcpReads}:reads)){
    try{s[key]=await read(method)}
    catch{throw Error('无法核验 '+method)}
    if(key==='model')check(await peer(),'工控机有线接口或控制柜身份不符');
  }
  check(performance.now()-start<650,'状态读取太慢，已取消');
  check(s.model==='aubo_i5H' && s.simulation===false,'未连接指定 i5H 真机');
  check(['Disabled','Manual'].includes(s.operational),'自动或未知操作模式，禁止单步');
  check(stateOK(s),'机器人未就绪或安全状态异常');
  check(s.runtime==='Stopped'&&idle(s),'程序运行中、机械臂未静止或队列非空');
  check([s.linked,s.hand,s.back,s.free,s.servo,s.force].every(x=>x===false),'检测到其他控制方式或状态不明');
  check(Number.isFinite(s.speed)&&s.speed>=minSpeedFraction&&s.speed<=1,'速度倍率异常或过低');
  check(close(s.target,s.joints,.01),'关节反馈与控制目标不一致');
  check(six(s.min)&&six(s.max),'缺少关节限位');
  return s;
}
function validate(c){
  if(c?.kind==='gripper'){
    check(keys(c,5)&&c.v===protocolVersion&&['init','open','close'].includes(c.operation)&&
      c.amount===gripAmount(c.operation)&&gripPosition(c.position),'无效夹爪请求，请刷新页面');
    return;
  }
  check(keys(c,7)&&c.v===protocolVersion,'单步参数已更新，请刷新工作台');
  check((c.kind==='joint'||c.kind==='tcp')&&
    (c.frame==='base'||(c.kind==='tcp'&&c.frame==='tool'))&&
    Number.isInteger(c.axis)&&c.axis>=1&&c.axis<=6&&[1,-1].includes(c.sign),'轴、坐标系或方向无效');
  check(Number.isInteger(c.level)&&c.level>=0&&c.level<levels.length&&c.amount===amountFor(c),'步长不在预设档位内');
}
function limits(s,q){
  check(six(q),'关节数据无效');
  for(const [i,v] of q.entries()){
    const lo=Math.max(-Math.PI*2,s.min[i])+.1*radians;
    const hi=Math.min(Math.PI*2,s.max[i])-.1*radians;
    check(v>=lo&&v<=hi,'J'+(i+1)+' 接近关节限位');
  }
}
function jointPlan(s,c){
  const q=[...s.target];
  q[c.axis-1]+=c.sign*c.amount*radians;
  limits(s,q);
  return {q,from:s.target[c.axis-1]/radians,to:q[c.axis-1]/radians};
}
function solved(pair,error){
  check(Array.isArray(pair)&&pair.length===2&&pair[1]===0&&six(pair[0]),error);
  return pair[0];
}
function checkConfiguration(q){
  // Reject near-extended elbow or aligned wrist, including their periodic equivalents.
  for(const i of [2,4])check(Math.abs(Math.sin(q[i]))>Math.sin(3*radians),
    'J'+(i+1)+' 接近奇异位形，请先检查构型');
}
async function tcpOrigin(s,forward){
  check(samePose(s.offset,s.configured,1e-7,1e-7),'未能核对当前工具偏移');
  check(six(s.waypoint)&&six(s.tcp),'TCP 路点或实测位姿无效');
  // Anchor every relative step to the stationary joint target. The last command
  // can differ from that origin even after the controller has settled.
  const from=solved(await forward(s.target),'无法核对目标关节正解');
  const measured=solved(await forward(s.joints),'无法核对实测关节正解');
  check(agreesWithFK(from,s.waypoint),'TCP 路点与目标关节正解不符');
  check(agreesWithFK(measured,s.tcp),'TCP 反馈与实测关节正解不符');
  check(agreesWithFK(s.tcp,s.waypoint),'实测 TCP 与当前路点不符');
  check(agreesWithFK(from,s.tcp)&&agreesWithFK(from,measured)&&agreesWithFK(measured,s.waypoint),
    '当前 TCP 与关节状态不一致');
  if(!emptyHistory(s.tcpTarget)){
    check(six(s.tcpTarget),'上次 TCP 目标读数无效');
    check(samePose(s.tcpTarget,s.tcp,.00015,.025*radians)&&
      samePose(s.tcpTarget,from,tcpArrivalMetres,.015*radians),'上次 TCP 目标与当前位姿偏差过大');
  }
  return {from,offset:s.offset,waypoint:s.waypoint,tcpTarget:s.tcpTarget};
}
async function tcpPlan(s,c,forward,inverse){
  const origin=await tcpOrigin(s,forward);
  let q=s.target,to;
  checkConfiguration(q);
  // Discrete continuity checks, not collision detection. Never send intermediate points.
  const samples=samplesFor(c);
  for(let i=1;i<=samples;i++){
    to=tcpStep(origin.from,c,i/samples);
    check(six(to),'无效末端目标');
    const next=solved(await inverse(q,to),'末端路径不可达或逆解失败，请减小步长');
    limits(s,next);
    checkConfiguration(next);
    // Check continuity from the preceding sample, even when the total travel is large.
    const jump=next.findIndex((angle,j)=>Math.abs(angle-q[j])>1.5*radians);
    if(jump!==-1)throw Error('J'+(jump+1)+' 相邻采样点关节变化过大（超过 1.5°），请减小步长或调整构型');
    check(samePose(solved(await forward(next),'正解核对失败'),to,.00005,.015*radians),'末端路径正逆解不一致');
    q=next;
  }
  return {...origin,q,to};
}
async function waitForTarget(read,plan,now,sleep,fraction,c){
  const deadline=now()+feedbackTimeoutMs(fraction,c),tcp=c.kind==='tcp';
  let count=0;
  while(now()<deadline){
    await sleep(110);
    const s={};
    for(const k of ['mode','safety','within','collision','queue','trajectory','exec','steady','speeds','target','joints'])
      s[k]=await read(reads[k]);
    check(stateOK(s),'反馈期间状态异常');
    let reached=idle(s)&&close(s.joints,plan.q,tcp ? .12 : .025)&&close(s.target,plan.q,tcp ? .12 : .005);
    if(tcp&&reached){
      s.tcp=await read(tcpReads.tcp);
      check(samePose(await read(tcpReads.offset),plan.offset,1e-7,1e-7),'工具偏移已改变');
      reached=samePose(s.tcp,plan.to,tcpArrivalMetres,.03*radians)&&
        samePose(await read(tcpReads.tcpTarget),plan.to,.00005,.015*radians);
    }
    count=reached?count+1:0;
    if(count>=2&&now()<=deadline)return s;
  }
  throw Error('未收到稳定到位反馈');
}

function checkGrip(c,g,prior){
  check(gripAllowed(g,c.operation),'夹爪未就绪或目标方向不符，请检查开度和夹持状态');
  check(Math.abs(g.position-c.position)<=5&&(!prior||prior.init===g.init&&prior.state===g.state&&
    Math.abs(g.position-prior.position)<=5),'夹爪状态已改变，请重新选择');
}
export function makeJog({read,move,moveLine,forward,inverse,peer,lock,gripper,now=()=>performance.now(),sleep=delay}){
  let busy=false,permission=null,blocked=false,next=0;
  const locked=()=>blocked||lock.active();
  async function prepare(c){
    const start=now(),tcp=c.kind==='tcp';
    const s=await preflight(read,peer,tcp);
    limits(s,s.target);limits(s,s.joints);
    let plan;
    if(tcp){
      check([forward,inverse,moveLine].every(fn=>typeof fn==='function'),'末端接口未就绪');
      plan=await tcpPlan(s,c,forward,inverse);
      try{
        const latest=await preflight(read,peer,true);
        check(latest.operational===s.operational&&close(latest.target,s.target,.005)&&
          samePose(latest.configured,plan.offset,1e-7,1e-7)&&
          sameOrigin(await tcpOrigin(latest,forward),plan),'TCP 起点、工具或目标变化');
      }catch(error){
        throw Error('计算期间核验失败 · '+error.message);
      }
      check(samePose(await read(tcpReads.offset),plan.offset,1e-7,1e-7)&&
        samePose(await read(tcpReads.configured),plan.offset,1e-7,1e-7)&&
        close(await read(reads.target),s.target,.005)&&await read(reads.steady)===true&&
        await read(reads.queue)===0&&await read(reads.trajectory)===0&&await read(reads.exec)===-1&&
        await read(reads.safety)==='Normal','计算期间真机状态变化');
    }else if(c.kind==='gripper'){
      check(gripper,'夹爪接口未就绪');
      const grip=await gripper.read();
      checkGrip(c,grip);
      plan={q:s.target,from:grip.position,to:c.amount,grip};
    }else plan=jointPlan(s,c);
    check(now()-start<800,'规划耗时过长，已取消');
    return {s,plan};
  }
  async function run(action,data,connected=()=>true){
    if(action==='cancel'){
      if(permission&&permission.token===data?.token)permission=null;
      return {ok:true};
    }
    if(locked())return {error:'上次结果未确认，已锁定。请在现场核查控制柜。',uncertain:true};
    if(busy||now()<next)return {error:'正在处理或刚完成单步，请稍后再选'};
    busy=true;
    let sent=false;
    try{
      if(action==='arm'){
        validate(data);
        check(!permission||now()>=permission.expires,'已有待处理单步');
        permission=null;
        const c={...data};
        const {s,plan}=await prepare(c);
        check(connected(),'页面已关闭');
        const token=randomBytes(24).toString('hex'),ttlMs=1200;
        permission={c,token,expires:now()+ttlMs,angles:s.target,operational:s.operational,plan};
        return {...c,token,ttlMs,angles:s.target,from:plan.from,to:plan.to,offset:plan.offset};
      }
      const p=permission;
      check(action==='commit'&&keys(data,1)&&p&&p.token===data.token,'单步请求无效，请重新选择');
      permission=null;
      check(now()<p.expires,'单步已超时');
      const c=p.c,tcp=c.kind==='tcp';
      const {s,plan}=await prepare(c);
      check(close(s.target,p.angles,.005)&&s.operational===p.operational&&close(plan.q,p.plan.q,.015),'姿态或模式已变化，已取消');
      if(tcp)check(sameOrigin(plan,p.plan),'TCP 起点、工具、路点或历史目标已改变');
      check(now()<p.expires&&connected()&&!locked(),'请求过期、页面断开或锁定');
      if(c.kind==='gripper'){
        checkGrip(c,plan.grip,p.plan.grip);
        const result=await gripper.execute(c.operation,live=>{
          checkGrip(c,live,p.plan.grip);
          check(!sent&&now()<p.expires&&connected()&&!locked(),'请求已过期或已断开');
          lock.begin({choice:c,target:plan.q});
          sent=true;
        });
        check(sent&&gripCompleted(result,c.operation)&&
          (c.operation!=='close'||result.position<=plan.grip.position+2),'夹爪未返回预期的稳定状态');
        lock.end();
        next=now()+800;
        return {ok:true,kind:c.kind,operation:c.operation,gripper:result};
      }
      lock.begin({choice:c,target:plan.q,tcp:tcp?plan.to:undefined});
      sent=true;
      // A single non-blended command. For pure rotation, AUBO moveLine takes rad/s.
      const [a,v]=linear(c)?[linearAccelerationMmPerSec2/1000,linearSpeedMmPerSec/1000]:
        [accelerationDegPerSec2*radians,speedDegPerSec*radians];
      const code=tcp?await moveLine(plan.to,a,v,0,0):await move(plan.q,a,v,0,0);
      check(code===0,'控制柜返回 '+String(code));
      const actual=await waitForTarget(read,plan,now,sleep,s.speed,c);
      lock.end();
      next=now()+800;
      return {ok:true,kind:c.kind,axis:c.axis,angle:actual.joints[c.axis-1]/radians,tcp:actual.tcp};
    }catch(e){
      if(sent){
        blocked=true;
        return {uncertain:true,error:'结果未确认，已锁定。请在现场核查，禁止重试。'+e.message};
      }
      return {error:e.message};
    }finally{busy=false}
  }
  async function gripperStatus(){
    if(!gripper||busy)return {error:busy?'单步处理中':'夹爪接口未就绪'};
    try{return await gripper.read()}catch(e){return {error:e.message}}
  }
  return {run,locked,gripperStatus};
}
