import {createServer} from 'node:net';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Read from the launch terminal with echo off. Never put the password in argv,
// the environment, local files, browser responses or reconnect logs.
function terminalPrompt(signal){
  return new Promise((resolve,reject)=>{
    if(!process.stdin.isTTY)return reject(Error('请从「启动 rua.command」登录'));
    const reader=spawn('/bin/zsh',['-fc',
      'IFS= read -rs "reply?工控机 SSH 密码（仅本次会话使用）: " || exit 1; print -u2; print -rn -- "$reply"'],
      {stdio:['inherit','pipe','inherit'],signal});
    const chunks=[];
    reader.stdout.on('data',b=>chunks.push(b));
    reader.on('error',reject);
    reader.once('close',code=>{
      const value=Buffer.concat(chunks);
      for(const chunk of chunks)chunk.fill(0);
      if(code||!value.length||signal.aborted){value.fill(0);reject(Error('登录已取消'))}
      else resolve(value);
    });
  });
}

export function sessionAuth(prompt=terminalPrompt){
  let password;
  function clear(){password?.fill(0);password=null}
  function prepare(dir,account,onFailure){
    // A fresh, single-use rendezvous in the tunnel's random 0700 directory.
    const path=dir+'/prompt',nonce=randomBytes(32).toString('hex');
    const abort=new AbortController();
    let used=false;
    const server=createServer({allowHalfOpen:true},socket=>{
      socket.on('error',()=>socket.destroy());
      socket.setTimeout(3000,()=>socket.destroy());
      let token='';
      socket.on('data',b=>{token+=b;if(token.length>nonce.length)socket.destroy()});
      socket.on('end',async()=>{
        if(used||token!==nonce||abort.signal.aborted)return socket.destroy();
        used=true;server.close();socket.setTimeout(0);
        abort.signal.addEventListener('abort',()=>socket.destroy(),{once:true});
        try{
          const value=password??await prompt(abort.signal);
          if(abort.signal.aborted){value.fill(0);return socket.destroy()}
          password=value;
          socket.end(value);
        }catch{socket.destroy();if(!abort.signal.aborted)onFailure()}
      });
    });
    server.on('error',onFailure);
    server.listen(path);
    return {
      env:{SSH_ASKPASS:fileURLToPath(new URL('./askpass.js',import.meta.url)),SSH_ASKPASS_REQUIRE:'force',
        RUA_PROMPT_ACCOUNT:account,RUA_PROMPT_SOCKET:path,RUA_PROMPT_NONCE:nonce},
      close(){abort.abort();if(server.listening)server.close()}
    };
  }
  return {prepare,clear};
}
