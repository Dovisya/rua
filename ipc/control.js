import {hardwareServer} from './robot.js';
import {existsSync,readFileSync,lstatSync,unlinkSync,chmodSync} from 'fs';
process.umask(0o077);
const server=hardwareServer(JSON.parse(readFileSync('./site.json','utf8')));
const socket='./control.sock';
if(existsSync(socket)&&lstatSync(socket).isSocket())unlinkSync(socket);
server.listen(socket,()=>{chmodSync(socket,0o600);console.error('rua control ready')});
