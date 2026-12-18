// Only the standalone document. No API routes, site config, SSH or control code.
import http from 'node:http';
import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../仿真控制平台.html',import.meta.url));
const host='127.0.0.1',port=8740;
const server=http.createServer((req,res)=>{
  if(![host+':'+port,'localhost:'+port].includes(req.headers.host)||req.method!=='GET'||req.url!=='/'){
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
    'Content-Security-Policy':"default-src 'none'; connect-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
  res.end(html);
});
server.listen(port,host,()=>console.log('rua · 离线演示 http://'+host+':'+port+'/'));
