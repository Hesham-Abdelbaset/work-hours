'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createFixture}=require('./android-native-fixture.cjs');
const PKG='com.itsheco.workhours';
const out=process.env.NATIVE_QA_REPORT || 'native-qa-report';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const adb=(...args)=>execFileSync('adb',args,{timeout:20000,encoding:'utf8'}).trim();
async function until(fn,label,ms=30000){
  const deadline=Date.now()+ms;let last;
  while(Date.now()<deadline){try{const value=await fn();if(value)return value;}catch(e){last=e.message;}await delay(250);}
  throw Error('Timed out: '+label+(last?' ('+last+')':''));
}
async function attach(){
  const data=await until(async()=>{
    const pid=adb('shell','pidof',PKG).split(/\s+/)[0];
    if(!pid)return null;
    adb('forward','tcp:9222','localabstract:webview_devtools_remote_'+pid);
    const res=await fetch('http://127.0.0.1:9222/json',{signal:AbortSignal.timeout(3000)});
    if(!res.ok)return null;
    return (await res.json()).find(x=>x.type==='page'&&x.webSocketDebuggerUrl);
  },'Android WebView debugging target',60000);
  const url=new URL(data.webSocketDebuggerUrl);url.hostname='127.0.0.1';url.port='9222';
  const ws=new WebSocket(url);
  await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  let id=0;const pending=new Map();
  ws.addEventListener('message',event=>{
    const m=JSON.parse(event.data);
    if(m.id&&pending.has(m.id)){
      const {resolve,reject,timer}=pending.get(m.id);clearTimeout(timer);pending.delete(m.id);
      if(m.error)reject(Error(m.error.message));else resolve(m.result);
    }
    if(m.method==='Page.javascriptDialogOpening')send('Page.handleJavaScriptDialog',{accept:true}).catch(()=>{});
  });
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const n=++id;const timer=setTimeout(()=>{pending.delete(n);reject(Error('CDP timeout '+method));},20000);
    pending.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}));
  });
  await send('Page.enable');await send('Runtime.enable');
  async function evaluate(expression){
    const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  }
  const wait=(expression,label,ms)=>until(()=>evaluate(expression),label,ms);
  async function visible(selector) {
    return evaluate('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');return Boolean(e&&e.getClientRects().length&&getComputedStyle(e).visibility!=="hidden"&&!e.hidden)})()');
  }
  async function click(selector) {
    await until(()=>visible(selector),selector+' visible');
    await evaluate('document.querySelector('+JSON.stringify(selector)+').scrollIntoView({block:"center",behavior:"instant"})');
    await delay(350);
    const point=await until(()=>evaluate('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');if(!e||e.disabled)return null;const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,t=document.elementFromPoint(x,y);return t&&(t===e||e.contains(t))?{x,y}:null;})()'),selector+' unobstructed');
    await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
    await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await delay(250);
  }
  async function set(selector,value) {
    await wait('!!document.querySelector('+JSON.stringify(selector)+')',selector+' exists');
    await evaluate('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');e.value='+JSON.stringify(value)+';e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));e.blur()})()');
  }
  async function text(selector){return evaluate('document.querySelector('+JSON.stringify(selector)+')?.textContent.trim()');}
  const nav=async tab=>{await click('.tab[data-tab="'+tab+'"]');await wait('document.querySelector(".page.active")?.id==='+JSON.stringify(tab),'active '+tab);};
  return {ws,send,evaluate,wait,visible,click,set,text,nav};
}
async function screen(name) {
  const png=execFileSync('adb',['exec-out','screencap','-p'],{timeout:20000,maxBuffer:12*1024*1024});
  await fs.writeFile(path.join(out,name.replace(/[^a-z0-9-]/gi,'-')+'.png'),png);
}
const results=[];
async function check(name,fn){
  try{await fn();results.push({name,result:'pass'});console.log('PASS',name);await screen(name);return true;}
  catch(error){results.push({name,result:'fail',error:error.message});console.error('FAIL',name,error.message);await screen('fail-'+name).catch(()=>{});return false;}
}
async function main(){
  await fs.mkdir(out,{recursive:true});
  if(process.argv.includes('--live')){
    const c=await attach();
    try{await check('installed-preview-native-boot',async()=>{
      await c.wait('location.origin==="https://work-hours-preview.itsheco3.workers.dev" && document.readyState==="complete" && window.Capacitor?.isNativePlatform?.() && window.Capacitor.getPlatform()==="android"','Preview native bridge',90000);
      assert.ok(await c.evaluate('!!document.querySelector("#introSlides, #firstSettingsForm, #accountGate, #home")'));
    });}finally{c.ws.close();await fs.writeFile(path.join(out,'preview-live-results.json'),JSON.stringify(results,null,2));}
    if(results.some(r=>r.result==='fail'))process.exitCode=1;
    return;
  }
  const fixture=createFixture();
  await new Promise(resolve=>fixture.server.listen(8765,'127.0.0.1',resolve));
  let c;
  try{
    adb('reverse','tcp:8765','tcp:8765');
    adb('shell','am','force-stop',PKG);
    adb('shell','am','start','-n',PKG+'/.MainActivity');
    c=await attach();
    const f=fixture.state;
    const alpha=()=>f.accounts.get(fixture.emails[0])?.backup;
    const beta=()=>f.accounts.get(fixture.emails[1])?.backup;
    const waitAccount=()=>c.wait('!!window.WorkHoursAccount?.getData?.() && window.WorkHoursLicense?.canWrite?.() && document.querySelector("#home.active")!==null','signed in calculator and verified trial',60000);
    async function login(email,invalid=false){
      await c.set('#accountEmail',email);
      await c.click('#accountLoginForm button[type="submit"]');
      await until(()=>c.visible('#accountCodeForm'),'OTP form');
      if(invalid){
        await c.set('#accountOtp','000000');
        await c.click('#accountCodeForm button[type="submit"]');
        await c.wait('document.querySelector("#accountNotice")?.classList.contains("account-notice-error")','rejected invalid OTP');
      }
      await c.set('#accountOtp','123456');
      await c.click('#accountCodeForm button[type="submit"]');
    }
    if(!await check('native-bridge-local-fixture-and-welcome',async()=>{
      await c.wait('location.origin==="http://localhost:8765" && window.Capacitor?.isNativePlatform?.() && window.Capacitor.getPlatform()==="android"','native local test',60000);
      assert.equal(await c.evaluate('typeof window.WorkHoursNativeMigration?.getLaunchId'),'function');
      await c.wait('document.readyState==="complete" && !!window.WorkHoursI18n','welcome loaded');
      if(await c.visible('#whLanguageContinue'))await c.click('#whLanguageContinue');
      await c.click('#skipIntro');
      await until(()=>c.visible('#accountLoginForm'),'first sign-in page',60000);
    }))throw Error('Native startup failed; dependent results not run');
    await check('native-google-sign-in-presentation-and-plugin',async()=>{
      assert.ok(await c.visible('#googleSignInButton'));
      await c.wait('typeof window.capacitorGoogleSignIn?.GoogleSignIn?.initialize==="function" && typeof window.capacitorGoogleSignIn.GoogleSignIn.signIn==="function"','plugin registration');
      await c.wait('!document.querySelector("#googleSignInButton").disabled','native Google button enabled',20000);
    });
    if(!await check('email-login-invalid-and-valid-otp-existing-account',async()=>{
      await login(fixture.emails[0],true);await waitAccount();
      assert.equal(await c.evaluate('window.WorkHoursI18n.getLanguage()'),'ar');
      assert.equal(await c.evaluate('window.WorkHoursLicense.getState()'),'trial');
    }))throw Error('Account A login failed; dependent results not run');
    if(!await check('calculate-regular-and-overtime-signed-trial',async()=>{
      await c.set('#startTime','08:00');await c.set('#endTime','18:00');await c.set('#breakMinutes','60');
      await c.click('#calculateBtn');
      await c.wait('!document.querySelector("#result").classList.contains("hidden")','calculation result');
      for(const [sel,value] of Object.entries({'#netHours':'9:00','#regularHours':'8:00','#overtimeHours':'1:00','#dailyPay':'200.00'}))assert.equal(await c.text(sel),value);
    }))throw Error('Calculation failed; dependent save not run');
    await check('save-and-history-monthly-totals',async()=>{
      await c.click('#saveBtn');await until(()=>alpha()?.records.length===1,'snapshot save');
      assert.equal(alpha().records[0].pay,200);assert.equal(alpha().records[0].netMinutes,540);
      await c.wait('!document.querySelector("#saveBtn").disabled','save finished');
      await c.nav('history');assert.equal(await c.text('#totalPay'),'200.00');assert.equal(await c.text('#totalHours'),'9:00');
    });
    await check('history-range-and-month-filter',async()=>{
      await c.click('[data-history-mode="range"]');
      const date=alpha().records[0].date;
      await c.set('#historyStartDate',date);await c.set('#historyEndDate',date);
      assert.equal(await c.text('#totalPay'),'200.00');
      await c.click('[data-history-mode="month"]');assert.equal(await c.text('#totalPay'),'200.00');
    });
    await check('settings-theme-and-navigation',async()=>{
      await c.nav('settings');await c.click('[data-app-theme-choice="premium"]');
      await until(()=>alpha()?.settings.appearanceTheme==='premium','theme persisted');
      assert.equal(await c.evaluate('document.documentElement.dataset.appTheme'),'premium');
      await c.nav('contact');assert.ok(await c.visible('#contact'));
      await c.nav('account');assert.ok(await c.visible('#accountLogoutButton'));assert.ok(await c.visible('#accountDeleteButton'));
      await c.nav('home');
      const dock=await c.evaluate('(()=>{const b=document.querySelector(".tab[data-tab=home]").getBoundingClientRect();return {top:b.top,bottom:b.bottom,h:innerHeight,w:document.documentElement.scrollWidth,v:innerWidth}})()');
      assert.ok(dock.bottom<=dock.h+2&&dock.w<=dock.v+2,'Native navigation overflows viewport');
    });
    await check('app-process-restart-restores-cloud-account',async()=>{
      c.ws.close();adb('shell','am','force-stop',PKG);adb('shell','am','start','-n',PKG+'/.MainActivity');c=await attach();
      // App launches through welcome; existing account routes automatically.
      await c.wait('window.WorkHoursAccount?.getData?.()?.settings?.workerName==="QA Alpha"','restored QA account',60000);
      await c.wait('document.querySelector(".page.active")!==null && window.WorkHoursLicense?.canWrite?.()','restored application',60000);
      await c.nav('history');assert.equal(await c.text('#totalPay'),'200.00');
      assert.equal(await c.evaluate('document.documentElement.dataset.appTheme'),'premium');
    });
    await check('logout-existing-account-and-login-new-account-mandatory-onboarding',async()=>{
      await c.nav('account');await c.click('#accountLogoutButton');
      await until(()=>c.visible('#accountLoginForm'),'logout shows login',60000);
      await login(fixture.emails[1]);
      await until(()=>beta()!==null&&beta()!==undefined,'new isolated account created');
      await c.wait('location.pathname.endsWith("settings.html") || location.pathname.endsWith("welcome.html")','new user first-run route',25000);
      assert.equal(beta().records.length,0);
      assert.equal(await c.evaluate('!!document.querySelector("#home.active")'),false,'calculator must not paint before setup');
    });
    // If the first-run route failed, explicitly navigate to onboarding to test
    // the remaining screens. The failed automatic route is never hidden.
    if(!await c.evaluate('location.pathname.endsWith("settings.html") || location.pathname.endsWith("welcome.html")')){
      await c.send('Page.navigate',{url:'http://localhost:8765/settings.html'});
    }
    await check('new-account-language-intro-and-mandatory-settings',async()=>{
      await c.wait('document.readyState==="complete" && !!window.WorkHoursI18n','onboarding document');
      if(await c.visible('#whLanguageContinue')){await c.click('#whLanguageContinue');await delay(1000);}
      if(await c.visible('#skipIntro'))await c.click('#skipIntro');
      await until(()=>c.visible('#firstSettingsForm'),'mandatory setup form',45000);
      await c.set('#setupWorkerName','QA Beta');
      await c.set('#setupNormalHours','8');await c.set('#setupOvertimeMultiplier','1');
      await c.set('#setupCurrency','AED');
      await c.click('#saveAndStart');
      await waitAccount();
      assert.equal(beta().settings.workerName,'QA Beta');assert.equal(beta().records.length,0);
      assert.ok(beta().onboarding.initialSetupCompletedAt);
      assert.equal(alpha().records.length,1);
      assert.equal(await c.evaluate('document.documentElement.dataset.appTheme'),'classic');
    });
    await check('isolated-account-deletion-confirmation-code',async()=>{
      await c.nav('account');await c.click('#accountDeleteButton');
      await until(()=>c.visible('#accountDeletePanel'),'delete OTP visible');
      await c.set('#accountDeleteCode','000000');await c.click('#accountDeleteConfirm');
      await c.wait('document.querySelector("#accountDeleteMessage")?.dataset.state==="error"','invalid delete OTP rejected');
      assert.ok(f.accounts.has(fixture.emails[1]));
      await c.set('#accountDeleteCode','654321');await c.click('#accountDeleteConfirm');
      await until(()=>!f.accounts.has(fixture.emails[1]),'fixture account deleted');
      assert.equal(alpha().records.length,1);
      await until(()=>c.visible('#accountLoginForm'),'login after simulated deletion',45000);
    });
  }catch(error){console.error('Native QA stopped:',error.message);results.push({name:'dependent-scenarios',result:'blocked',error:error.message});}
  finally{
    c?.ws.close();
    fixture.server.closeAllConnections();fixture.server.close();
    await fs.writeFile(path.join(out,'native-results.json'),JSON.stringify({results,requests:fixture.state.requests},null,2));
  }
  console.log('NATIVE QA RESULTS',JSON.stringify(results));
  if(results.some(r=>r.result!=='pass'))process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=1;});
