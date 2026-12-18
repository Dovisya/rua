// AUBO poses are [metres, metres, metres, roll, pitch, yaw] with R = Rz Ry Rx.
// All pose computations here are in SI, with angles in radians.
import {amountFor,linear} from './step.js';
export const rad=Math.PI/180;
export const six=a=>Array.isArray(a)&&a.length===6&&a.every(Number.isFinite);

function rotation([,,,r,p,y]){
  const [a,b,c]=[r,p,y].map(Math.cos),[u,v,w]=[r,p,y].map(Math.sin);
  return [
    c*b,c*v*u-w*a,c*v*a+w*u,
    w*b,w*v*u+c*a,w*v*a-c*u,
    -v,b*u,b*a
  ];
}
function multiply(a,b){
  return a.map((_,n)=>{
    const i=n-n%3,j=n%3;
    return a[i]*b[j]+a[i+1]*b[j+3]+a[i+2]*b[j+6];
  });
}
function rpy(m,near){
  const h=Math.hypot(m[0],m[3]);
  const v=h<1e-10?[0,Math.atan2(-m[6],h),Math.atan2(-m[1],m[4])]:
    [Math.atan2(m[7],m[8]),Math.atan2(-m[6],h),Math.atan2(m[3],m[0])];
  return v.map((a,i)=>a+2*Math.PI*Math.round((near[3+i]-a)/(2*Math.PI)));
}
export function samePose(a,b,metres,radians){
  if(!six(a)||!six(b)||Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2])>metres)return false;
  const other=rotation(b);
  // Frobenius distance is independent of wraparound at ±π.
  return Math.hypot(...rotation(a).map((x,i)=>x-other[i]))<=2*Math.SQRT2*Math.sin(radians/2);
}
export function tcpStep(start,choice,fraction=1){
  const axis=(choice.axis-1)%3,tool=choice.frame==='tool';
  const distance=choice.sign*amountFor(choice)*fraction;
  const m=rotation(start),result=[...start];
  if(linear(choice)){
    for(let i=0;i<3;i++)result[i]+=distance/1000*(tool?m[3*i+axis]:Number(i===axis));
    return result;
  }
  // Rotate around the TCP itself, not around the base origin.
  const vector=[0,0,0,0,0,0];vector[axis+3]=distance*rad;
  const delta=rotation(vector);
  return [...start.slice(0,3),...rpy(tool?multiply(m,delta):multiply(delta,m),start)];
}
