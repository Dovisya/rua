import {makeJog,reads,tcpReads} from '../jog.js';
import {amountFor} from '../step.js';

export function fixture({gain=4,...overrides}={}){
  const six=x=>Array(6).fill(x);
  const s={model:'aubo_i5H',simulation:false,operational:'Disabled',mode:'Running',
    safety:'Normal',within:true,collision:false,steady:true,queue:0,trajectory:0,exec:-1,
    hand:false,free:false,servo:false,force:false,back:false,linked:false,runtime:'Stopped',
    min:six(-6.28),max:six(6.28),speed:1,speeds:six(0),target:[.1,.2,.3,.4,.5,.6],tcp:six(0)};
  s.joints=[...s.target];
  // An invertible mock around q0,p0. Gain 1 models a wrist that follows
  // every degree of TCP roll. Gain 4 lets us test larger admissible steps.
  s.tcp=[...s.target];s.tcpTarget=[...s.tcp];s.waypoint=[...s.tcp];s.offset=six(0);s.configured=six(0);
  const q0=[...s.target],p0=[...s.tcp];
  const fk=q=>q.map((v,i)=>p0[i]+(v-q0[i])*gain);
  const ik=p=>p.map((v,i)=>q0[i]+(v-p0[i])/gain);
  const names=new Map(Object.entries({...reads,...tcpReads}).map(([k,m])=>[m,k]));
  let pending=false,now=Date.now();
  const moves=[],lines=[],samples=[];
  const arrive=(q,p)=>{
    s.target=[...q];s.joints=[...q];s.tcpTarget=[...p];s.waypoint=[...p];s.tcp=[...p];
    return 0;
  };
  const jog=makeJog({
    read:async m=>{if(!names.has(m))throw Error('unknown method');return structuredClone(s[names.get(m)])},
    peer:async()=>true,
    forward:async q=>[fk(q),0],
    inverse:async(q,pose)=>{samples.push([...pose]);return [ik(pose),0]},
    move:async(q,...args)=>{moves.push([q,...args]);return arrive(q,fk(q))},
    moveLine:async(p,...args)=>{lines.push([p,...args]);return arrive(ik(p),p)},
    lock:{active:()=>pending,begin:()=>pending=true,end:()=>pending=false},
    now:()=>now,sleep:async t=>{now+=t},...overrides
  });
  const prepare=c=>jog.run('arm',{v:6,...c,amount:amountFor(c)});
  const arm=(axis=1,sign=1,level=0)=>prepare({kind:'joint',axis,sign,frame:'base',level});
  const armTcp=(axis=1,sign=1,frame='base',level=0)=>prepare({kind:'tcp',axis,sign,frame,level});
  const commit=({token})=>jog.run('commit',{token});
  return {s,moves,lines,samples,arm,armTcp,commit,jog,advance:n=>now+=n};
}
