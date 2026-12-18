import * as T from 'three';
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {build} from './scene.js';
import {frames} from './kinematics.js';

// Millimetres in the virtual cell. No camera stream or robot connection.
const center=[497.2,-121.5,18];
const v=(...args)=>new T.Vector3(...args);
const material=(color,metalness=.12,roughness=.43)=>new T.MeshStandardMaterial({color,metalness,roughness});
function part(parent,shape,finish,x,y,z){
  const m=new T.Mesh(shape,finish);
  m.position.set(x,y,z);m.castShadow=m.receiveShadow=true;parent.add(m);
  return m;
}
function block(parent,finish,x,y,z,w,d,h,r=1){
  return part(parent,new RoundedBoxGeometry(w,d,h,2,r),finish,x,y,z);
}
function disc(parent,finish,x,y,z,r,h){
  const m=part(parent,new T.CylinderGeometry(r,r,h,40),finish,x,y,z);
  m.rotation.x=Math.PI/2;
  return m;
}
function endEffector(tool){
  const shell=material(0xf3f6fb),steel=material(0xadbed1,.52,.28),ink=material(0x24324b,.35);
  const rubber=material(0x151e2b,.04,.7),blue=material(0x5359e7);
  disc(tool,ink,0,0,7,34,10);
  disc(tool,steel,0,0,12,34,4);
  block(tool,shell,0,0,30,96,59,34,7);
  block(tool,ink,0,0,49,108,56,13,4);
  block(tool,steel,0,0,58,136,40,9,2);
  block(tool,ink,0,0,63,136,30,5);
  const jaws=[];
  for(const sign of [-1,1]){
    block(tool,blue,0,sign*29.5,31,44,1,5);
    for(const x of [-36,36])disc(tool,ink,x,sign*29.5,31,2.3,1).rotation.x=0;
    const g=new T.Group();
    tool.add(g);jaws.push(g);
    block(g,ink,sign*8,0,70,29,42,16,3);
    block(g,steel,sign*10,0,79,22,32,5);
    block(g,shell,sign*13,0,98,16,28,38,3);
    block(g,ink,sign*10,0,114,15,26,17,2).rotation.y=-sign*.37;
    block(g,steel,sign*9,0,135,11,25,38,2);
    block(g,rubber,sign*2,0,137,4,26,36,.8);
    for(let i=0;i<8;i++)block(g,ink,sign*2,0,122+i*4.2,3.9,26.4,1.5,.5);
    for(const y of [-1,1]){
      block(g,blue,sign*13,y*14,98,4,.7,15);
      for(const z of [127,145])disc(g,ink,sign*9,y*12.5,z,2.3,.5).rotation.x=0;
      disc(g,steel,sign*8,y*21,70,3,.8).rotation.x=0;
    }
  }
  return opening=>{jaws[0].position.x=-48*opening;jaws[1].position.x=48*opening};
}
function eraser(scene){
  const g=new T.Group();
  const felt=material(0x303946,.02,.94),trim=material(0x142833),teal=material(0x03adad);
  const grip=material(0x008a91,.05,.62),edge=material(0x51dcd0);
  block(g,felt,0,0,-11.5,114,47,13,3);
  block(g,trim,0,0,-5,114,47,2,1);
  block(g,teal,0,0,-1.5,115,48,6,2);
  block(g,teal,0,0,7,113,47,19,6);
  block(g,grip,0,0,16,94,31,3,1.5);
  for(const side of [-1,1]){
    for(let i=0;i<6;i++)block(g,teal,side*(18+i*4.4),0,17.4,2.4,22,1.2,.6);
    block(g,grip,0,side*23.35,7,82,1,6,.5);
  }
  for(const x of [-6,0,6])block(g,edge,x,0,17.7,3,12,.5,.25).rotation.z=-.4;
  scene.add(g);
  return g;
}
function texture(size,draw){
  const c=document.createElement('canvas');c.width=c.height=size;
  draw(c.getContext('2d'),size);
  const map=new T.CanvasTexture(c);
  map.colorSpace=T.SRGBColorSpace;
  return map;
}
function bench(scene){
  const map=texture(1024,(ctx,n)=>{
    ctx.fillStyle='#d8e4ef';ctx.fillRect(0,0,n,n);
    for(let i=0;i<16;i++){
      const p=i*64+32;
      ctx.fillStyle=i%4?'#b6c9da':'#9cb5ca';
      ctx.fillRect(0,p,n,2);ctx.fillRect(p,0,2,n);
    }
    for(let x=32;x<n;x+=512)for(let y=32;y<n;y+=512){
      for(const [radius,color] of [[13,'#eaf4ff'],[11,'#a8bdcf'],[8,'#728ca5'],[6,'#405a72']]){
        ctx.fillStyle=color;ctx.beginPath();ctx.arc(x,y,radius,0,Math.PI*2);ctx.fill();
      }
    }
  });
  map.wrapS=map.wrapT=T.RepeatWrapping;map.repeat.set(24,24);map.anisotropy=8;
  const table=new T.Mesh(new T.PlaneGeometry(9600,9600),new T.MeshStandardMaterial({map,roughness:.83}));
  table.receiveShadow=true;scene.add(table);
  const markings=material(0x768fb1);
  for(const i of [-1,1])for(const j of [-1,1]){
    block(scene,markings,center[0]+i*91,center[1]+j*80,.1,28,2,.18,0);
    block(scene,markings,center[0]+i*104,center[1]+j*67,.1,2,28,.18,0);
  }
  // Contact shadows supplement the directional light at small clearances.
  const shade=texture(256,(ctx,n)=>{
    const gradient=ctx.createRadialGradient(128,128,40,128,128,128);
    gradient.addColorStop(0,'#142839bd');gradient.addColorStop(.5,'#1428393d');
    gradient.addColorStop(1,'#14283900');ctx.fillStyle=gradient;ctx.fillRect(0,0,n,n);
  });
  function shadow(w,h){
    const p=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({map:shade,transparent:true,depthWrite:false}));
    p.position.z=.35;scene.add(p);return p;
  }
  shadow(345,345);
  const contact=shadow(197,95);
  return object=>{
    contact.position.set(object.position.x,object.position.y,.35);
    contact.rotation.z=object.rotation.z;
    contact.material.opacity=1/(1+Math.max(0,object.position.z-18)/24);
  };
}

// Grasp on closing only. Preserve the actual transform between the tips and
// eraser while held, then let the eraser settle flat on the table on release.
function interaction(object,paint){
  let held=null,previous=1,fall=0;
  function reset(){
    cancelAnimationFrame(fall);held=null;previous=1;fall=0;
    object.position.set(...center);object.rotation.set(0,0,0);object.updateMatrix();
  }
  function release(){
    held=null;
    const start=performance.now(),height=object.position.z;
    const yaw=Math.atan2(object.matrix.elements[1],object.matrix.elements[0]);
    const from=object.quaternion.clone(),to=new T.Quaternion().setFromAxisAngle(v(0,0,1),yaw);
    function settle(now){
      const distance=.004905*(now-start)**2;
      object.position.z=Math.max(18,height-distance);
      object.quaternion.slerpQuaternions(from,to,Math.min(1,distance/Math.max(.01,height-18)));
      fall=object.position.z>18?requestAnimationFrame(settle):0;
      if(!fall)object.quaternion.copy(to);
      paint();
    }
    fall=requestAnimationFrame(settle);
  }
  reset();
  function move(flange,opening){
    const tip=flange.clone().multiply(new T.Matrix4().makeTranslation(0,0,155));
    if(!held&&!fall&&previous>.5&&opening<=.5){
      object.updateMatrix();
      const local=tip.clone().invert().multiply(object.matrix);
      const e=local.elements,z=tip.elements[14];
      if(z>=0&&z<=21&&Math.abs(e[12])<=2.5&&Math.abs(e[13])<=35&&Math.abs(e[1])>.996&&e[10]<-.996)held=local;
    }
    if(held){
      object.matrix.multiplyMatrices(tip,held);
      object.matrix.decompose(object.position,object.quaternion,object.scale);
      // Lowering or tilting the grip past the tabletop cannot bury the pad.
      const e=object.matrix.elements;
      const clearance=57.5*Math.abs(e[2])+24*Math.abs(e[6])+18*Math.abs(e[10]);
      object.position.z=Math.max(clearance,object.position.z);
      if(opening>.5)release();
    }
    previous=opening;
    return !!held;
  }
  return {move,reset};
}

export function createDemoScene(wideBox,closeBox){
  const renderer=new T.WebGLRenderer({antialias:true});
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate=false;
  const scene=new T.Scene(),arm=build(scene);
  const grip=endEffector(arm[6]),shade=bench(scene),object=eraser(scene);
  scene.background=new T.Color(0xdbe7f4);
  scene.fog=new T.Fog(0xe2edf8,1650,2900);
  scene.add(new T.HemisphereLight(0xf6faff,0xc3d4ef,1.63));
  const key=new T.DirectionalLight(0xfffaf1,1.96);
  key.position.set(-420,-670,1510);key.target.position.set(250,-50,180);
  key.castShadow=true;
  Object.assign(key.shadow.camera,{left:-790,right:790,top:790,bottom:-790,near:100,far:2800});
  key.shadow.mapSize.set(2048,2048);key.shadow.normalBias=.7;key.shadow.bias=-.00012;
  scene.add(key,key.target);
  const rim=new T.DirectionalLight(0xe1eeff,.99);rim.position.set(580,680,320);scene.add(rim);

  // One WebGL context, one shadow pass, two independent responsive canvases.
  const views=[wideBox,closeBox].map((box,i)=>{
    const canvas=document.createElement('canvas');
    canvas.style.cssText='width:100%;height:100%;display:block';
    canvas.setAttribute('aria-label',i?'夹爪近景':'工作台全景');
    box.append(canvas);
    return {box,canvas,ctx:canvas.getContext('2d',{alpha:false}),camera:new T.PerspectiveCamera(30,1,1,7000)};
  });
  const wide=views[0].camera,close=views[1].camera;
  wide.up.set(0,0,1);wide.position.set(1000,-1220,898);wide.lookAt(244,-70,275);
  let ready=false;
  function paint(){
    if(!ready)return;
    shade(object);renderer.shadowMap.needsUpdate=true;
    for(const {canvas,ctx,camera} of views){
      if(!canvas.width||!canvas.height)continue;
      renderer.setViewport(0,0,canvas.width,canvas.height);
      renderer.render(scene,camera);
      ctx.drawImage(renderer.domElement,0,renderer.domElement.height-canvas.height,canvas.width,canvas.height,0,0,canvas.width,canvas.height);
    }
  }
  function resize(){
    const scale=Math.min(2,window.devicePixelRatio||1);
    let w=0,h=0;
    for(const {box,canvas,camera} of views){
      canvas.width=Math.round(box.clientWidth*scale);canvas.height=Math.round(box.clientHeight*scale);
      if(!canvas.width||!canvas.height)continue;
      w=Math.max(w,canvas.width);h=Math.max(h,canvas.height);
      camera.aspect=canvas.width/canvas.height;
      camera.fov=T.MathUtils.radToDeg(2*Math.atan(camera===wide?Math.max(.27,.29/camera.aspect):Math.max(.363,.414/camera.aspect)));
      camera.updateProjectionMatrix();
    }
    if(w&&h){renderer.setSize(w,h,false);paint()}
  }
  const observer=new ResizeObserver(resize);
  for(const {box} of views)observer.observe(box);
  resize();
  const motion=interaction(object,paint);
  function update(angles,opening){
    const joints=frames(angles),flange=joints[5];
    joints.forEach((m,i)=>{arm[i+1].matrix.copy(m);arm[i+1].matrixWorldNeedsUpdate=true});
    close.up.set(0,0,-1).transformDirection(flange);
    close.position.set(-165,195,-10).applyMatrix4(flange);
    close.lookAt(v(0,0,187).applyMatrix4(flange));
    grip(opening);
    const held=motion.move(flange,opening);
    ready=true;paint();return held;
  }
  update.reset=()=>{motion.reset();paint()};
  return update;
}
