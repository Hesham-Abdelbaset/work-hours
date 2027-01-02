// Exercise the actual static assets router using the project-pinned Wrangler,
// entirely local and without Cloudflare credentials.
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
const base='http://127.0.0.1:18788';
const child=spawn('node_modules/.bin/wrangler',['dev','--config','paddle-review/wrangler.toml','--local','--ip','127.0.0.1','--port','18788'],{env:{...process.env,WRANGLER_SEND_METRICS:'false',CI:'true'},stdio:['ignore','pipe','pipe']});
let logs=''; for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{logs=(logs+chunk.toString()).slice(-8000)});
try {
  let ready=false;
  for(let i=0;i<60;i++){
    if(child.exitCode!==null)break;
    try{const r=await fetch(base+'/',{signal:AbortSignal.timeout(2000)});if(r.status===200){ready=true;break;}}catch{}
    await delay(1000);
  }
  assert(ready,'Local Wrangler review server did not become ready');
  for(const [route,match] of [['/','Know your hours'],['/ar/','وقتك يستحق'],['/privacy/','Privacy policy'],['/terms/','Terms of use'],['/refund/','Refund policy'],['/contact/','Contact developer'],['/delete-account/','Account deletion'],['/style.css','--ink'],['/icon.svg','<svg']]){
    const r=await fetch(base+route,{redirect:'manual'});assert.equal(r.status,200,route);assert.match(r.headers.get('content-security-policy'),/connect-src 'none'/);assert((await r.text()).includes(match),route);
  }
  for(const route of ['/api/account','/api/paddle/webhook','/admin/','/app.js','/index.html','/welcome.html','/config/production-paddle-catalog.json'])
    assert.equal((await fetch(base+route,{redirect:'manual'})).status,404,route);
  assert.equal((await fetch(base+'/',{method:'POST'})).status,405);
  const r=await fetch(base+'/privacy',{redirect:'manual'});assert.equal(r.status,308);assert.equal(r.headers.get('location'),'/privacy/');
  assert.equal((await fetch(base+'/',{method:'HEAD'})).status,200);
  console.log('Real local Wrangler: nine approved routes served, protected routes blocked, no API, method and headers verified.');
}catch(e){console.error(logs);throw e}
finally{child.kill('SIGTERM');}
