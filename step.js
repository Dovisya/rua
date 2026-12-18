// Fixed presets shared by both builds. Never accept a free-form distance or velocity.
export const protocolVersion=6;
export const levels=[
  {name:'微调',mm:2.5,deg:.5},
  {name:'精调',mm:5,deg:2.5},
  {name:'中调',mm:25,deg:5},
  {name:'粗调',mm:50,deg:10}
];
export const speedDegPerSec=30;
export const accelerationDegPerSec2=8;
export const linearSpeedMmPerSec=75;
export const linearAccelerationMmPerSec2=40;
export const minSpeedFraction=.1;
export const linear=c=>c.kind==='tcp'&&c.axis<=3;
export const amountFor=c=>levels[c.level][linear(c)?'mm':'deg'];
// Keep each planning interval at most 2.5 mm or 0.5°, even for large presets.
export const samplesFor=c=>Math.max(4,Math.ceil(amountFor(c)/(linear(c)?2.5:.5)));
export function feedbackTimeoutMs(fraction,choice){
  const translation=linear(choice);
  const speed=translation?linearSpeedMmPerSec:speedDegPerSec;
  // Keep the original feedback budget even when the controller ramps up
  // more slowly than requested. This does not change the motion command.
  const acc=translation?Math.min(linearAccelerationMmPerSec2,10):Math.min(accelerationDegPerSec2,2);
  const distance=amountFor(choice);
  const peak=Math.min(speed,Math.sqrt(distance*acc));
  const seconds=distance/peak+peak/acc;
  return Math.max(7000,Math.ceil(1000*seconds/fraction)+4500);
}
export const bridgeTimeoutMs=4000+Math.max(...[1,4].map(axis=>
  feedbackTimeoutMs(minSpeedFraction,{kind:'tcp',axis,level:3})));
