// DH positions are absolute in thousandths of the full opening.
const closeTarget=500, tolerance=5;
export const gripAmount=operation=>operation==='open'?1000:operation==='close'?closeTarget:null;
export const gripPosition=n=>Number.isInteger(n)&&n>=0&&n<=1000;
export function validGrip(s){
  return !!s&&gripPosition(s.position)&&[0,1,2].includes(s.init)&&
    ([0,1,2,3].includes(s.state)||(s.init!==1&&s.state===-1));
}
export function gripAllowed(s,operation){
  if(!validGrip(s))return false;
  if(operation==='init')return s.init===0&&s.state===-1;
  if(s.init!==1||s.state===0)return false;
  if(operation==='open')return s.position<1000-tolerance||s.state===2&&s.position<1000;
  // Do not open an already narrower gap, or squeeze a detected object again.
  return operation==='close'&&s.position>closeTarget+tolerance&&s.state===1;
}
export function gripCompleted(s,operation){
  if(!validGrip(s)||s.init!==1)return false;
  if(operation==='init')return s.state===1&&s.position>=985;
  if(s.state===2)return operation==='close'&&s.position>=closeTarget-tolerance;
  return s.state===1&&Math.abs(s.position-gripAmount(operation))<=tolerance;
}
