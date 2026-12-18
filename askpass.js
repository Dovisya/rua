#!/usr/bin/env node
// Local OpenSSH helper. Only answer a password prompt for the configured IPC.
import {connect} from 'node:net';

const {RUA_PROMPT_SOCKET:path,RUA_PROMPT_NONCE:nonce,RUA_PROMPT_ACCOUNT:account}=process.env;
if(!path||!nonce||!account||process.argv[2]?.trim()!==account+"'s password:")process.exit(1);
const client=connect(path,()=>client.end(nonce));
client.on('error',()=>{process.exitCode=1});
client.pipe(process.stdout);
