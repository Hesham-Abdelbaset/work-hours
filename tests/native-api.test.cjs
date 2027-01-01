"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const {createFetch,isPackagedAndroid}=require("../native-api.js");
const local=plugin=>({location:{origin:"https://localhost"},Capacitor:{getPlatform:()=>"android",isNativePlatform:()=>true,Plugins:{WorkHoursApi:plugin}}});
test("web transport preserves same-origin fetch and options",async()=>{
  const options={method:"POST",credentials:"same-origin",body:"{}"};
  const root={location:{origin:"https://example.com"},fetch:(path,actual)=>{assert.equal(path,"/api/account/sync");assert.equal(actual,options);return new Response("{}");}};
  assert.equal(isPackagedAndroid(root),false);
  assert.equal((await createFetch(root)("/api/account/sync",options)).ok,true);
});
test("bundled Android preserves HTTP status and JSON without forwarding credentials or headers",async()=>{
  const calls=[];
  const root=local({request:async data=>{calls.push(data);return {status:401,body:'{"authenticated":false}'};}});
  assert.equal(isPackagedAndroid(root),true);
  const response=await createFetch(root)("/api/account/me",{headers:{Cookie:"never forward",Authorization:"never forward"}});
  assert.equal(response.status,401);
  assert.deepEqual(await response.json(),{authenticated:false});
  assert.deepEqual(calls,[{path:"/api/account/me",method:"GET",body:null}]);
});
test("native sends JSON to scoped bridge",async()=>{
  const root=local({request:async data=>{assert.deepEqual(data,{path:"/api/account/sync",method:"POST",body:'{"backup":{}}'});return {status:200,body:'{"updatedAt":1}'};}});
  assert.deepEqual(await (await createFetch(root)("/api/account/sync",{method:"POST",body:'{"backup":{}}'})).json(),{updatedAt:1});
});
test("native transport fails closed: invalid targets or absent bridge",async()=>{
  const root=local({request:async()=>{throw new Error("must not call");}});
  for(const url of ["https://evil.test/api/account/me","//evil.test/api/account/me","/admin","/api/account/me#x"]){
    await assert.rejects(createFetch(root)(url),/Unsupported Android API route/);
  }
  await assert.rejects(createFetch(local(null))("/api/account/me"),/transport unavailable/);
});
test("native transport handles status and abort without duplicate requests",async()=>{
  let calls=0;
  const root=local({request:async()=>{calls++;return {status:503,body:'{"error":"temporarily unavailable"}'};}});
  const canceled=new AbortController();canceled.abort();
  await assert.rejects(createFetch(root)("/api/account/me",{signal:canceled.signal}),{name:"AbortError"});
  assert.equal(calls,0);
  assert.equal((await createFetch(root)("/api/account/me")).status,503);
  assert.equal(calls,1);
});
test("all account entry points load shared transport before account client",()=>{
  for(const name of ["index.html","welcome.html","settings.html"]){
    const code=fs.readFileSync(name,"utf8");
    assert.ok(code.indexOf('src="native-api.js')>=0 && code.indexOf('src="native-api.js')<code.indexOf('src="account-client.js'),name);
  }
  for(const name of ["scripts/prepare-capacitor.mjs","scripts/prepare-preview.mjs","sw.js"]){
    assert.match(fs.readFileSync(name,"utf8"),/native-api\.js/);
  }
});
test("account and license transport, secure native session, Paddle blocked and config separation",()=>{
  const account=fs.readFileSync("account-client.js","utf8"),license=fs.readFileSync("license-client.js","utf8");
  const config=fs.readFileSync("capacitor.config.ts","utf8"),gradle=fs.readFileSync("android/app/build.gradle","utf8");
  const plugin=fs.readFileSync("android/app/src/main/java/com/itsheco/workhours/WorkHoursApiPlugin.java","utf8");
  assert.ok(account.includes('window.WorkHoursApi.fetch(API + "/" + path'));
  assert.ok(license.includes('window.WorkHoursApi.fetch(API + "/status?deviceId="'));
  assert.ok(license.includes('if (purchaseButton && !isNativeAndroid())'));
  assert.ok(license.includes('Paddle is available on the web only'));
  assert.ok(!/server:\s*\{[^}]*\burl\s*:/.test(config));
  assert.ok(gradle.includes('WORK_HOURS_API_MODE') && gradle.includes('ANDROID_RELEASE_READY'));
  assert.ok(plugin.includes("setInstanceFollowRedirects(false)"));
  assert.ok(!plugin.includes('result.put("cookie"'));
  assert.ok(!plugin.includes('result.put("headers"'));
});

test("QA APK is isolated from stable package, production, live ads, and real Google OAuth",()=>{
  const gradle=fs.readFileSync("android/app/build.gradle","utf8"),account=fs.readFileSync("account-client.js","utf8");
  const workflow=fs.readFileSync(".github/workflows/store-readiness.yml","utf8");
  assert.ok(gradle.includes('applicationIdSuffix ".qa"'));
  assert.ok(gradle.includes('qaInstall && (apiMode != "preview" || admobMode != "test")'));
  assert.ok(gradle.includes('if (qaInstall) admobAppId = demoPublisher + "~3347511713"'));
  assert.ok(account.includes('if (nativeQaInstall) { setGoogleSignInVisible(false); return; }'));
  assert.ok(workflow.includes("Work-Hours-QA-Preview-APK"));
  assert.ok(workflow.includes("com.itsheco.workhours.qa"));
});
