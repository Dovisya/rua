// Browser-only, approximate URDF geometry. No joint solution from this module
// is ever submitted to the controller.
import {Euler, Matrix4, Quaternion, Vector3} from 'three';
import {deg, frames} from './kinematics.js';
import {levels} from '../step.js';

const zero=[0,0,0,0,0,0];
const six=a=>Array.isArray(a)&&a.length===6&&a.every(Number.isFinite);
const position=m=>new Vector3().setFromMatrixPosition(m);
const rotation=m=>new Quaternion().setFromRotationMatrix(m).normalize();

// The controller's flange-to-TCP transform is in metres and ZYX roll/pitch/yaw
// radians. Our model and the displayed poses use millimetres and degrees.
function toolTransform(offset){
  const [x,y,z,r,p,w]=offset??zero;
  return new Matrix4().makeRotationFromEuler(new Euler(r,p,w,'ZYX')).setPosition(1000*x,1000*y,1000*z);
}
function pose(m){
  const e=new Euler().setFromRotationMatrix(m,'ZYX');
  return [...position(m).toArray(),e.x*deg,e.y*deg,e.z*deg];
}
export function tcpMatrix(angles,offset){
  return frames(angles)[5].multiply(toolTransform(offset));
}
export function tcpPose(angles,offset){
  return pose(tcpMatrix(angles,offset));
}

// The URDF is nominal. Anchor a simulated session to its measured starting pose
// so a submillimetre step doesn't include a spurious model-to-controller jump.
// This local transform must never replace the controller's configured TCP.
export function anchoredTool(angles,measured){
  if(!six(angles)||!six(measured))return undefined;
  const relative=frames(angles)[5].invert().multiply(toolTransform(measured));
  const r=new Euler().setFromRotationMatrix(relative,'ZYX');
  return [...position(relative).multiplyScalar(.001).toArray(),r.x,r.y,r.z];
}

// Damped least squares (JᵀJ + λ²I) dq = Jᵀ error, using partial pivoting.
function correction(columns,error){
  const dot=(a,b)=>a.reduce((sum,x,i)=>sum+x*b[i],0);
  const rows=columns.map((c,i)=>[
    ...columns.map((d,j)=>dot(c,d)+(i===j ? .25 : 0)),dot(c,error)
  ]);
  for(let i=0;i<6;i++){
    let pivot=i;
    for(let j=i+1;j<6;j++)if(Math.abs(rows[j][i])>Math.abs(rows[pivot][i]))pivot=j;
    [rows[i],rows[pivot]]=[rows[pivot],rows[i]];
    const scale=rows[i][i];
    for(let k=i;k<=6;k++)rows[i][k]/=scale;
    for(let j=0;j<6;j++)if(j!==i){
      const factor=rows[j][i];
      for(let k=i;k<=6;k++)rows[j][k]-=factor*rows[i][k];
    }
  }
  return rows.map(row=>row[6]*deg);
}
function solve(start,target,tool){
  const goal=position(target),desired=rotation(target);
  const radius=150; // Relative weight of orientation in mm/radian.
  let angles=[...start];
  for(let n=0;n<24;n++){
    const chain=frames(angles),tip=chain[5].clone().multiply(tool);
    const p=position(tip),delta=goal.clone().sub(p);
    const q=desired.clone().multiply(rotation(tip).invert());
    const spin=new Vector3(q.x,q.y,q.z);
    if(q.w<0)spin.negate();
    spin.setLength(2*Math.atan2(spin.length(),Math.abs(q.w)));
    if(delta.length()<1e-5&&spin.length()<1e-7)return angles;
    const columns=chain.map(joint=>{
      const axis=new Vector3().setFromMatrixColumn(joint,2);
      const linear=axis.clone().cross(p.clone().sub(position(joint)));
      return [...linear.toArray(),...axis.multiplyScalar(radius).toArray()];
    });
    const dq=correction(columns,[...delta.toArray(),...spin.multiplyScalar(radius).toArray()]);
    // Local solutions only. Do not jump to an alternative arm configuration.
    const scale=2/Math.max(2,...dq.map(Math.abs));
    angles=angles.map((a,i)=>a+scale*dq[i]);
    if(!six(angles)||angles.some((a,i)=>Math.abs(a)>360||Math.abs(a-start[i])>15))return null;
  }
  return null;
}
export function preview(angles,choice,offset){
  if(!six(angles)||!six(offset??zero)||!choice)return null;
  const {kind,axis,sign,level,frame}=choice;
  if(!Number.isInteger(axis)||axis<1||axis>6||![-1,1].includes(sign)||
     !Number.isInteger(level)||!levels[level])return null;
  const tool=toolTransform(offset),target=frames(angles)[5].multiply(tool);
  const from=position(target),step=levels[level];
  let next;
  if(kind==='joint'){
    next=[...angles];
    next[axis-1]+=sign*step.deg;
    if(next.some(a=>Math.abs(a)>360))return null;
  }else if(kind==='tcp'&&(frame==='tool'||frame==='base')){
    const direction=new Vector3().setComponent((axis-1)%3,1);
    if(frame==='tool')direction.transformDirection(target);
    if(axis<=3)target.setPosition(from.clone().addScaledVector(direction,sign*step.mm));
    else{
      // Rotate about the TCP itself, never about the origin of the base.
      target.premultiply(new Matrix4().makeRotationAxis(direction,sign*step.deg/deg)).setPosition(from);
    }
    next=solve(angles,target,tool);
    if(!next)return null;
  }else return null;
  const tip=frames(next)[5].multiply(tool);
  return {angles:next,pose:pose(tip),deltaMm:from.distanceTo(position(tip))};
}
