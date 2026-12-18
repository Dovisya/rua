import http from 'node:http';
import {readFileSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {readSite} from './site.js';
import {reconnect} from './reconnect.js';

const host='127.0.0.1', port=8741;
const previousLock=new URL('./.rua-pending-step',import.meta.url);
const files=new Map([['/','index.html'],['/app.js','app.js'],['/style.css','style.css'],['/mark.svg','mark.svg']]);
const types={html:'text/html',css:'text/css',js:'text/javascript',svg:'image/svg+xml'};

export function createServer(access,disconnected=()=>false,connection,allowMotion=false){
  const app=http.createServer(async(req,res)=>{
    const finish=(s,body='',type='text/plain',headers={})=>{
      if(res.destroyed)return;
      res.writeHead(s,{'Content-Type':type,'Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',
        'Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",...headers});
      res.end(body);
    };
    const json=(data,code=200)=>finish(code,JSON.stringify(data),'application/json; charset=utf-8');
    if(![host+':'+port,'localhost:'+port].includes(req.headers.host)||
       ['cross-site','same-site'].includes(req.headers['sec-fetch-site']))return finish(403);
    const path=req.url;
    // Only the local launcher can reclaim the port after SSH has actually exited.
    // A slow status request, an unreachable cabinet or an active SSH login must not trigger this.
    if(req.method==='POST'&&path==='/api/release-offline'){
      if(req.headers['x-rua']!=='local-launcher'||req.headers.origin!==undefined||
         req.headers['sec-fetch-site']!==undefined||req.headers['content-length']!=='0')return finish(403);
      if(!disconnected()||(connection&&!connection.blocked()))return finish(409);
      connection?.close();
      app.close();
      return finish(200,'rua-offline-released','text/plain',{Connection:'close'});
    }
    if(path.startsWith('/api/')&&disconnected()){
      const retrying=connection&&!connection.blocked();
      return json({offline:true,error:retrying?'SSH 正在自动重连，单步已退出。':'SSH 登录已停止，请检查终端并重新打开「启动 rua.command」。'},503);
    }
    const action=/^\/api\/jog\/(arm|commit|cancel)$/.exec(path)?.[1];
    const sessionId=connection?.id();
    const abort=new AbortController();
    res.once('close',()=>{if(!res.writableEnded)abort.abort()});
    if(req.method==='POST'&&action){
      if(allowMotion!==true)return json({error:'本地配置为只读'},403);
      if(req.headers.origin!=='http://'+req.headers.host||req.headers['sec-fetch-site']!=='same-origin'||
        req.headers['content-type']!=='application/json'||req.headers['x-rua']!=='manual-step')return finish(403);
      if(!Number.isInteger(+req.headers['content-length'])||+req.headers['content-length']>128)return finish(400);
      let data;
      try{
        let raw='';
        for await(const chunk of req){raw+=chunk;if(raw.length>128)return finish(400)}
        data=JSON.parse(raw);
      }catch{return finish(400)}
      // Pin each write to the same tunnel that issued its status sample.
      if(connection&&(!sessionId||req.headers['x-rua-session']!==sessionId||sessionId!==connection.id()))
        return json({error:'连接已更换，请刷新页面并重新启用单步。'},503);
      if(existsSync(previousLock))return json({error:'旧版单步结果尚未确认，需现场核查'});
      if(!data||typeof data!=='object'||Array.isArray(data))return finish(400);
      try{
        const response=await access(path,data,abort.signal);
        if(response.code!==200)throw Error('无反馈');
        return json(JSON.parse(response.body));
      }catch{
        return json({error:action==='commit'?'工控机通信中断，动作结果未知，请在现场核查，禁止重发。':'工控机通信中断，未提交动作'},503);
      }
    }
    if(req.method!=='GET')return finish(405);
    try{
      if(path==='/api/gripper'){
        const response=await access(path,undefined,abort.signal);
        if(response.code!==200)throw Error();
        return json(JSON.parse(response.body));
      }
      if(path==='/api/status'){
        const response=await access(path,undefined,abort.signal);
        if(response.code!==200)throw Error();
        const data=JSON.parse(response.body);
        return json({...data,motionEnabled:allowMotion===true&&data.motionEnabled===true,sessionId,time:Date.now(),locked:!!data.locked||existsSync(previousLock)});
      }
      if(['/api/force','/api/camera/0','/api/camera/1'].includes(path)){
        const {code,body,headers}=await access(path,undefined,abort.signal);
        if(code!==200)return finish(503,'{}','application/json',{'X-Camera-Error':headers['x-camera-error']||'offline'});
        if(path==='/api/force')return json(JSON.parse(body));
        if(headers['content-type']!=='image/jpeg'||!headers['x-age-ms'])return finish(502);
        return finish(200,body,'image/jpeg',{'X-Age-Ms':headers['x-age-ms'],'X-Frame-Id':(sessionId?sessionId+'-':'')+(headers['x-frame-id']||'')});
      }
      const file=files.get(path);
      if(!file)return finish(404);
      finish(200,readFileSync(new URL('./public/'+file,import.meta.url)),types[file.split('.').pop()]+'; charset=utf-8');
    }catch{
      return json({error:path==='/api/gripper'?'夹爪通信中断':'未连上工控机，请检查 SSH 会话'},503);
    }
  });
  return app;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {allowMotion}=readSite();
  let session;
  const app=createServer((...args)=>session.access(...args),()=>session.offline(),{
    id:()=>session.id(),blocked:()=>session.blocked(),close:()=>session.close()
  },allowMotion);
  app.listen(port,host,()=>{
    session=reconnect();
    console.log('rua http://'+host+':'+port);
  });
  function stop(){
    session?.close();app.close();app.closeAllConnections();
  }
  for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.once(signal,stop);
}
