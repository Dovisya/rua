import {build} from 'esbuild';
import {readFile,writeFile} from 'node:fs/promises';

const root=new URL('../',import.meta.url);
const read=name=>readFile(new URL(name,root),'utf8');
const bundle=await build({
  entryPoints:['src/demo.js'],write:false,bundle:true,minify:true,
  legalComments:'inline',target:'es2020',metafile:true
});
// Fail the build if an accidental dependency ever connects the offline and live entries.
for(const input of Object.keys(bundle.metafile.inputs)){
  if(/^(ipc\/|src\/(app|desk|manual|telemetry|gripper-ui)\.js|(?:bridge|server|jog)\.js)/.test(input))
    throw Error('Unexpected hardware dependency in offline demo: '+input);
}
const css=await read('public/style.css');
const notices=(await read('LICENSE'))+'\n'+(await read('THIRD_PARTY.md'));
const html=`<!doctype html>
<!--
${notices.replaceAll('--','- -')}
-->
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>rua · 仿真控制平台</title>
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(await read('public/mark.svg'))}">
<style>${css}</style>
</head>
<body class="simple demo">
<main id="desk" hidden></main>
<dialog id="cameraFocus" aria-label="放大仿真视角"></dialog>
<noscript>需要启用 JavaScript 才能使用离线仿真。</noscript>
<script>${bundle.outputFiles[0].text}</script>
</body></html>`;
await writeFile(new URL('仿真控制平台.html',root),html);
