'use strict';
// Isolated in-memory service for native QA. It cannot contact the real backend
// or send an email, collect a payment, or delete a real account.
const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const root=path.resolve('www');
const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
const publicSpki=publicKey.export({type:'spki',format:'der'}).toString('base64');
const today=new Date(), month=today.toISOString().slice(0,7), days=new Date(today.getFullYear(),today.getMonth()+1,0).getDate();
const emails=['qa-a@example.invalid','qa-b@example.invalid'];
const initial={records:[],settings:{workerName:'QA Alpha',normalHours:8,overtimeMultiplier:2,currency:'AED',weeklyRestDays:[],rateMode:'monthly',monthlyRates:{[month]:{salary:days*8*20,days,dailyHours:8,hourlyRate:20}},monthlyOvertimeSettlements:{},appearanceTheme:'classic'},onboarding:{preferredLanguage:'ar',introCompletedAt:Date.now(),initialSetupCompletedAt:Date.now(),lastRoute:'home'}};
function createFixture(){
  const accounts=new Map([[emails[0],{backup:structuredClone(initial),updatedAt:Date.now()}]]);
  const sessions=new Map(), requests=[];
  const state={accounts,requests,failNextSync:false};
  const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2','.webmanifest':'application/manifest+json'};
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost:8765'),p=url.pathname;
    const token=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('qa_session='))?.slice(11);
    const user=sessions.get(token);
    function send(code,obj,headers={}){res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store',...headers});res.end(JSON.stringify(obj));}
    try{
      if(p.startsWith('/api/')){
        const chunks=[];for await(const c of req)chunks.push(c);
        const raw=Buffer.concat(chunks).toString('utf8'),body=raw?JSON.parse(raw):{};
        requests.push({path:p,method:req.method,user:user||null});
        if(p==='/api/account/request-code'){
          if(!emails.includes(body.email))return send(400,{error:'QA addresses only'});
          return send(200,{challengeId:'fixture-login-'+body.email});
        }
        if(p==='/api/account/verify-code'){
          if(!emails.includes(body.email)||body.challengeId!=='fixture-login-'+body.email||body.code!=='123456')return send(400,{error:'Invalid QA code'});
          if(!accounts.has(body.email))accounts.set(body.email,{backup:null,updatedAt:0});
          const session=crypto.randomUUID();sessions.set(session,body.email);
          return send(200,{user:{email:body.email},deviceStatus:'bound'},{'Set-Cookie':'qa_session='+session+'; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600'});
        }
        if(p==='/api/account/me')return user?send(200,{user:{email:user},deviceStatus:'bound'}):send(401,{error:'No QA session'});
        if(p==='/api/account/logout'){
          sessions.delete(token);return send(200,{ok:true},{'Set-Cookie':'qa_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax'});
        }
        if(p==='/api/account/sync'){
          if(!user||!accounts.has(user))return send(401,{error:'No QA session'});
          const entry=accounts.get(user);
          if(req.method==='GET')return send(200,entry.backup?{exists:true,backup:entry.backup,updatedAt:entry.updatedAt}:{exists:false});
          if(state.failNextSync){state.failNextSync=false;return send(503,{error:'Simulated network failure'});}
          if(!body.backup||!Array.isArray(body.backup.records))return send(400,{error:'Bad snapshot'});
          entry.backup=structuredClone(body.backup);entry.updatedAt=Math.max(Date.now(),entry.updatedAt+1);
          return send(200,{saved:true,updatedAt:entry.updatedAt});
        }
        if(p==='/api/account/request-delete-code')return user?send(200,{challengeId:'fixture-delete-'+user}):send(401,{error:'No QA session'});
        if(p==='/api/account/delete-account'){
          if(!user||body.challengeId!=='fixture-delete-'+user||body.code!=='654321')return send(400,{error:'Invalid QA delete code'});
          accounts.delete(user);sessions.delete(token);
          return send(200,{ok:true},{'Set-Cookie':'qa_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax'});
        }
        if(p==='/api/license/status'||p==='/api/license/trial'){
          if(!user)return send(401,{error:'No QA session'});
          const deviceId=url.searchParams.get('deviceId')||body.deviceId;
          if(!deviceId)return send(400,{error:'No device'});
          const payload={kind:'trial',deviceHash:crypto.createHash('sha256').update('work-hours-device-v1:'+deviceId).digest('hex'),issuedAt:Date.now(),expiresAt:Date.now()+7*86400000};
          const signature=crypto.sign(null,Buffer.from(JSON.stringify(payload)),privateKey).toString('base64');
          return send(200,{status:'trial',entitlement:{payload,signature}});
        }
        if(p==='/api/reminders/config')return send(200,{enabled:false});
        if(p==='/api/paddle/config')return send(503,{error:'No payment service in isolated QA'});
        return send(404,{error:'Unimplemented isolated QA endpoint'});
      }
      const rel=decodeURIComponent(p).replace(/^\/+/,'')||'index.html';
      const file=path.resolve(root,rel),ext=path.extname(file);
      if(!file.startsWith(root+path.sep)||!types[ext]){res.writeHead(404);return res.end();}
      let data=await fs.readFile(file);
      if(rel==='license-client.js'){
        const raw=data.toString('utf8'),changed=raw.replace(/const PUBLIC_KEY_SPKI_BASE64 = "[^"]+";/,'const PUBLIC_KEY_SPKI_BASE64 = "'+publicSpki+'";');
        assert.notEqual(changed,raw,'Fixture public key must replace the test response only');
        data=Buffer.from(changed);
      }
      res.writeHead(200,{'Content-Type':types[ext],'Cache-Control':'no-store','Content-Security-Policy':"default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://localhost:8765; img-src 'self' data: blob:; frame-src 'none'; font-src 'self' data:"});res.end(data);
    }catch(error){console.error('Fixture:',p,error.message);if(!res.headersSent)send(500,{error:'Fixture failure'});else res.end();}
  });
  return {server,state,emails,month};
}
module.exports={createFixture};
