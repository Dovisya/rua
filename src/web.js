// Load exactly one UI. The simulation must never start device polling or bind live actions.
if(location.hash==='#sim'){
  document.title='rua · 仿真控制平台';
  document.body.classList.add('demo');
  const focus=document.getElementById('cameraFocus');
  focus.setAttribute('aria-label','放大仿真视角');
  document.body.replaceChildren(document.getElementById('desk'),focus);
  window.addEventListener('hashchange',()=>location.reload());
  import('./demo.js');
}else{
  import('./app.js');
}
