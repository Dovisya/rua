import {Matrix4,Vector3,Euler} from 'three';
// Fixed transforms of the AUBO i5H in mm, from AuboRobot/aubo_description/urdf/aubo_i5H.urdf.
const p=Math.PI, h=p/2;
const fixed=[
  [0,0,122,0,0,p], [0,121.5,0,-h,-h,0], [408,0,0,-p,0,0],
  [376,0,0,p,0,h], [0,102.5,0,-h,0,0], [0,-94,0,h,0,0]
].map(([x,y,z,r,b,a])=>new Matrix4().makeRotationFromEuler(new Euler(r,b,a,'ZYX')).setPosition(x,y,z));
export const deg=180/p;
export const initial=[-65,-12,-94,-38,-80,20];
export function frames(angles){
  let base=new Matrix4();
  return fixed.map((m,i)=>{
    base=base.clone().multiply(m).multiply(new Matrix4().makeRotationZ(angles[i]/deg));
    return base;
  });
}
export function flange(angles){
  const t=frames(angles)[5], r=new Euler().setFromRotationMatrix(t,'ZYX');
  return [...new Vector3().setFromMatrixPosition(t).toArray(),r.x*deg,r.y*deg,r.z*deg];
}
export function blend(a,b,t){
  const u=t*t*(3-2*t);
  return a.map((v,i)=>v+(b[i]-v)*u);
}
