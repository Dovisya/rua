import * as T from 'three';
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js';
import {frames} from './kinematics.js';
import {tcpMatrix} from './preview.js';

const v=(...xyz)=>new T.Vector3(...xyz);
const pi=Math.PI;
const $=id=>document.getElementById(id);
export function build(scene){
  const mat=(color,metalness=.24,roughness=.34)=>new T.MeshStandardMaterial({color,metalness,roughness});
  const ceramic=mat(0xeff2f6,.16), dark=mat(0x293345,.43), silver=mat(0xb2bfce,.55),
    rubber=mat(0x101722,.15,.55), violet=mat(0x6055fb,.18), white=mat(0xffffff,.08);
  const layers=Array.from({length:7},()=>{const g=new T.Group();scene.add(g);return g});
  const [foot,base,upper,lower,w1,w2,tool]=layers;
  function solid(g,geo,m,x,y,z){
    const a=new T.Mesh(geo,m);a.position.set(x,y,z);a.castShadow=true;a.receiveShadow=true;g.add(a);return a;
  }
  function drum(g,x,y,z,r,h,m,axis='z',end=r){
    const a=solid(g,new T.CylinderGeometry(end,r,h,56),m,x,y,z);
    if(axis==='z')a.rotation.x=pi/2;
    if(axis==='x')a.rotation.z=-pi/2;
    return a;
  }
  function ball(g,x,y,z,r,m){return solid(g,new T.SphereGeometry(r,48,28),m,x,y,z)}
  function bolts(g,x,z,r,n,size,m){
    for(let i=0;i<n;i++){
      let a=i*2*pi/n;
      drum(g,x+r*Math.cos(a),r*Math.sin(a),z,size,1.7,m);
    }
  }
  function motor(g,x,z,r,side=1){
    drum(g,x,0,z,r,r*1.56,ceramic);
    const ring=(dist,rad,h,material)=>drum(g,x,0,z+side*dist*r,rad*r,h*r,material);
    ring(.777,.997,.063,silver);ring(.865,.975,.137,dark);
    ring(.94,.926,.05,rubber);ring(.976,.895,.058,dark);
    ring(1.01,.77,.022,violet);ring(1.03,.70,.032,rubber);ring(1.052,.6,.034,dark);
    ring(1.073,.29,.018,silver);ring(1.085,.23,.02,rubber);
    bolts(g,x,z+side*1.018*r,.84*r,8,r*.033,silver);
    drum(g,x,0,z-side*.80*r,r*.91,.073*r,dark);
  }
  function arm(g,len,z,r1,r2){
    motor(g,0,z,r1);motor(g,len,z,r2);
    const d=(x,w,r,m,t=r)=>drum(g,x,0,z,r,w,m,'x',t);
    d(len*.5,len-r1*.92-r2*.92,r1*.74,ceramic,r2*.79);
    for(const [end,r,sign] of [[0,r1,1],[len,r2,-1]]){
      d(end+sign*r*.84,r*.67,sign>0?r*.86:r*.755,ceramic,sign>0?r*.755:r*.86);
      d(end+sign*r*1.21,r*.09,r*.78,silver);
      d(end+sign*r*1.31,r*.115,r*.77,dark);
      d(end+sign*r*1.396,r*.055,r*.765,violet);
      d(end+sign*r*1.47,r*.07,r*.758,white);
    }
  }
  drum(foot,0,0,6,91,12,dark);drum(foot,0,0,15,89,7,silver);bolts(foot,0,19,79,8,4,rubber);
  drum(foot,0,0,31,72,26,ceramic,'z',66);
  drum(foot,0,0,49,67,11,dark);drum(foot,0,0,56,66,5,violet);
  drum(base,0,0,-31,65,62,ceramic,'z',59);ball(base,0,0,0,59,ceramic);
  drum(base,0,32,0,59,69,ceramic,'y',53);drum(base,0,64,0,54,9,rubber,'y');
  drum(base,0,-46,0,45,18,dark,'y');drum(base,0,-57,0,37,5,rubber,'y');
  drum(base,0,-60,0,30,4,dark,'y');
  arm(upper,408,0,64,56);
  arm(lower,376,100,54,44);
  drum(lower,0,0,50,46,16,dark);
  drum(w1,0,0,-50,37,26,rubber);drum(w1,0,0,-21,41,48,ceramic);
  ball(w1,0,0,0,41,ceramic);drum(w1,0,33,0,41,66,ceramic,'y');
  drum(w1,0,55,0,42,9,dark,'y');drum(w1,0,61,0,41,4,violet,'y');
  motor(w2,0,0,40);
  drum(w2,0,-30,0,36,60,ceramic,'y');drum(w2,0,-59,0,37,8,dark,'y');
  drum(tool,0,0,-26,36,12,silver);drum(tool,0,0,-17,37,8,rubber);
  drum(tool,0,0,-8,34,14,silver);drum(tool,0,0,-1,24,4,dark);bolts(tool,0,1,28,8,2.5,rubber);
  drum(tool,0,0,2,12,3,rubber);drum(tool,19,0,3,3,4,violet);
  for(let i=1;i<layers.length;i++) layers[i].matrixAutoUpdate=false;
  return layers;
}
// Project the real scale of the move. A fixed-size marker and orientation axes
// keep even sub-pixel jogs visible, without magnifying the robot's travel.
function targetOverlay(box){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.id='targetPreview';
  svg.setAttribute('aria-hidden','true');
  svg.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:none';
  box.append(svg);
  let target,offset;
  return {
    set(angles,tool){
      offset=tool;
      target=angles?tcpMatrix(angles,tool):null;
      if(!target){svg.replaceChildren();svg.style.display='none'}
    },
    draw(current,project){
      if(!target||!current.length)return;
      const w=box.clientWidth,h=box.clientHeight;
      const start=tcpMatrix(current,offset);
      const p=v().setFromMatrixPosition(start),q=v().setFromMatrixPosition(target);
      const [a,b]=project(p),[x,y]=project(q);
      if(x<0||y<0||x>w||y>h){svg.style.display='none';return}
      const dx=x+(x<w/2?47:-47);
      const dy=T.MathUtils.clamp(y+(y<h/2?30:-30),Math.min(92,h/2),Math.max(h-67,h/2));
      const tips=[0,1,2].map(i=>project(v().setFromMatrixColumn(target,i).add(q)));
      const scale=22/Math.max(.001,...tips.map(([u,g])=>Math.hypot(u-x,g-y)));
      const axes=['#d84753','#12956b','#416bd6'].map((color,i)=>{
        const [tx,ty]=tips[i],u=x+(tx-x)*scale,g=y+(ty-y)*scale;
        return `<path stroke="${color}" stroke-width="2" d="M${x} ${y}L${u} ${g}"/><circle cx="${u}" cy="${g}" r="2.5" fill="${color}"/>`;
      }).join('');
      svg.style.display='block';
      svg.innerHTML=`
        <path d="M${x} ${y}L${dx} ${dy}" stroke="#087a72" stroke-dasharray="3 3"/>
        <path d="M${a} ${b}L${x} ${y}" stroke="#087a72" stroke-width="2"/>
        <circle cx="${a}" cy="${b}" r="3" stroke="white" fill="#354662"/>
        <circle cx="${x}" cy="${y}" r="9" fill="#e8fffc" fill-opacity=".65" stroke="#087a72" stroke-width="1.5"/>
        ${axes}
        <circle cx="${x}" cy="${y}" r="3" fill="#087a72" stroke="white"/>
        <rect x="${dx-19}" y="${dy-10}" width="38" height="20" rx="6" fill="#086c65"/>
        <text x="${dx}" y="${dy+4}" font-weight="600" font-size="11" text-anchor="middle" fill="white">TCP</text>`;
    }
  };
}
export function sceneUI(){
  const box=$('scene'),scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,1,9000);
  camera.up.set(0,0,1);
  let renderer;
  try{renderer=new T.WebGLRenderer({antialias:true,alpha:true})}
  catch{ return fallback(box) }
  renderer.setPixelRatio(Math.min(2,devicePixelRatio));
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;
  box.append(renderer.domElement);
  const overlay=targetOverlay(box);
  function project(point){
    const clip=point.clone().project(camera);
    return [(1+clip.x)*box.clientWidth/2,(1-clip.y)*box.clientHeight/2];
  }
  const orbit=new OrbitControls(camera,renderer.domElement);
  orbit.minZoom=.45;orbit.maxZoom=3.5;orbit.maxPolarAngle=pi*.94;
  const layers=build(scene);
  scene.add(new T.HemisphereLight(0xf6f9ff,0xc6cde4,1.48));
  const key=new T.DirectionalLight(0xfff9f2,2.0);
  key.position.set(500,400,1500);key.castShadow=true;
  Object.assign(key.shadow.camera,{left:-1400,right:1400,top:1400,bottom:-1400,near:50,far:3500});
  key.shadow.mapSize.set(2048,2048);key.shadow.normalBias=1;key.shadow.bias=-.00015;scene.add(key);
  const rim=new T.DirectionalLight(0xe0ebff,1.15);rim.position.set(-600,-450,600);scene.add(rim);
  const ground=new T.Mesh(new T.PlaneGeometry(6000,6000),new T.ShadowMaterial({opacity:.13,color:0x334466}));
  ground.position.z=-.8;ground.receiveShadow=true;scene.add(ground);
  const grid=new T.GridHelper(6400,64,0xa7b5d2,0xc2cde0);
  grid.rotation.x=pi/2;grid.material.transparent=true;grid.material.opacity=.57;
  scene.add(grid);scene.fog=new T.Fog(0xf7f9fe,2480,3950);
  const tex=document.createElement('canvas');tex.width=tex.height=256;
  const ctx=tex.getContext('2d'), grad=ctx.createRadialGradient(128,128,30,128,128,127);
  grad.addColorStop(0,'#23335c54');grad.addColorStop(1,'#23335c00');ctx.fillStyle=grad;ctx.fillRect(0,0,256,256);
  const shadow=new T.Mesh(new T.PlaneGeometry(380,380),new T.MeshBasicMaterial({map:new T.CanvasTexture(tex),transparent:true,depthWrite:false}));
  shadow.position.z=.5;scene.add(shadow);
  let last=[];
  function draw(){
    renderer.render(scene,camera);
    overlay.draw(last,project);
    $('scale').textContent=Math.round(camera.zoom*100)+'%';
    $('axes').innerHTML=['X','Y','Z'].map((title,i)=>{
      const vec=v().setComponent(i,1).applyQuaternion(camera.quaternion.clone().invert());
      const color=['#e46c67','#18a379','#5278e9'][i],x=vec.x*30,y=-vec.y*30;
      return '<g transform="translate(46 49)" fill="'+color+'"><path stroke="'+color+'" stroke-width="2" d="M0 0 L'+x+' '+y+'"/><circle r="3" cx="'+x+'" cy="'+y+'"/><text text-anchor="middle" x="'+x*1.4+'" y="'+(y*1.4+4)+'">'+title+'</text></g>'
    }).join('')+'<circle cx="46" cy="49" r="3" fill="#8995ae"/>';
  }
  function resize(){
    const w=box.clientWidth,h=box.clientHeight,span=Math.max(1180,990*h/w);
    renderer.setSize(w,h,false);
    Object.assign(camera,{top:span/2,bottom:-span/2,right:span*w/h/2,left:-span*w/h/2});
    camera.updateProjectionMatrix();draw();
  }
  function fit(){
    const bounds=new T.Box3().setFromObject(layers[0]);
    for(const g of layers.slice(1))bounds.expandByObject(g);
    const center=bounds.getCenter(v()), size=bounds.getSize(v());center.z-=32;
    camera.position.copy(center).add(v(2260,-1300,960));orbit.target.copy(center);
    camera.zoom=Math.min(1,(camera.top*2)/Math.max(960,size.z*1.28,Math.hypot(size.x,size.y)*1.1));
    camera.updateProjectionMatrix();orbit.update();draw();
  }
  orbit.addEventListener('change',draw);
  new ResizeObserver(resize).observe(box);
  $('fit').onclick=fit;
  $('grid').onclick=()=>{grid.visible=!grid.visible;$('grid').setAttribute('aria-pressed',grid.visible);draw()};
  for(const id of ['in','out']) $(id).onclick=()=>{camera.zoom=T.MathUtils.clamp(camera.zoom*(id==='in'?1.15:1/1.15),.45,3.5);camera.updateProjectionMatrix();draw()};
  resize();
  function update(angles,recenter){
    if(!recenter&&angles.every((a,i)=>a===last[i]))return;
    frames(angles).forEach((m,i)=>{layers[i+1].matrix.copy(m);layers[i+1].matrixWorldNeedsUpdate=true});
    const shouldFit=recenter||!last.length;
    last=[...angles];
    if(shouldFit)fit();else draw();
  }
  update.preview=(angles,offset)=>{overlay.set(angles,offset);overlay.draw(last,project)};
  return update;
}
function fallback(box){
  // Project the same joint frames on machines with WebGL disabled.
  const c=document.createElement('canvas');box.append(c);
  const ctx=c.getContext('2d');let a=[],zoom=1;
  const overlay=targetOverlay(box);
  const xy=q=>[q.y*.86+q.x*.5-70,q.x*.3-q.y*.17-q.z];
  $('axes').style.display='none';$('grid').hidden=true;
  $('paused').hidden=false;$('paused').textContent='WebGL 不可用 · 二维示意';
  function draw(){
    if(!a.length)return;
    c.width=box.clientWidth*2;c.height=box.clientHeight*2;
    const scale=Math.min(c.width,c.height)/1340*zoom;
    ctx.translate(c.width/2,c.height*.78);ctx.scale(scale,scale);
    const pts=[v(),...frames(a).map(m=>v().setFromMatrixPosition(m))].map(xy);
    ctx.lineCap='round';
    for(let i=1;i<pts.length;i++){
      ctx.beginPath();ctx.moveTo(...pts[i-1]);ctx.lineTo(...pts[i]);ctx.strokeStyle='#56627a';ctx.lineWidth=74;ctx.stroke();
      ctx.strokeStyle='#c3ccda';ctx.lineWidth=59;ctx.stroke();
    }
    for(const xy of pts){ctx.beginPath();ctx.arc(...xy,44,0,pi*2);ctx.fillStyle='#344059';ctx.fill();ctx.strokeStyle='#7668f4';ctx.lineWidth=8;ctx.stroke()}
    overlay.draw(a,q=>{
      const [x,y]=xy(q);
      return [(c.width/2+x*scale)/2,(c.height*.78+y*scale)/2];
    });
    $('scale').textContent=Math.round(zoom*100)+'%';
  }
  for(const id of ['fit','in','out']) $(id).onclick=()=>{zoom=id==='fit'?1:Math.max(.4,Math.min(3,zoom*(id==='in'?1.15:.87)));draw()};
  new ResizeObserver(draw).observe(box);
  function update(angles){a=angles;draw()}
  update.preview=(angles,offset)=>{overlay.set(angles,offset);if(angles)draw()};
  return update;
}
