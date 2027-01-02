'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const expected='269333989603-7p88surcpele0sddioi0b66m2aj3enck.apps.googleusercontent.com';
const old='269333989603-hkh46ercpbv9uefcj8egsfqhurkr5pcl.apps.googleusercontent.com';
const oldAndroid='269333989603-56as67m10uk60br6bhhh404o0g3n1ck3.apps.googleusercontent.com';
const front=fs.readFileSync('account-client.js','utf8'),server=fs.readFileSync('functions/api/account/[[path]].js','utf8');
const extractId=(source,name)=>source.match(new RegExp('const '+name+' = "([^"]*)";'))?.[1];
test('official client ID is identical in frontend and backend; no Preview OAuth IDs',()=>{
  for(const source of [front,server]){
    assert.equal(extractId(source,'GOOGLE_WEB_CLIENT_ID'),expected);
    assert.equal(extractId(source,'GOOGLE_ANDROID_CLIENT_ID'),'');
    assert.ok(!source.includes(old));
    assert.ok(!source.includes(oldAndroid));
  }
  assert.match(front,/clientId: GOOGLE_WEB_CLIENT_ID/);
  assert.match(front,/client_id:GOOGLE_WEB_CLIENT_ID/);
  assert.match(server,/if \(data\?\.idToken && !GOOGLE_ANDROID_CLIENT_ID\) return json\(\{error:"GOOGLE_ANDROID_NOT_CONFIGURED"\},503\)/);
});
test('production accepts only correct Google web audience; rejects unverified emails',async()=>{
  const section=server.slice(server.indexOf('const GOOGLE_WEB_CLIENT_ID'),server.indexOf('async function googleLogin'));
  let audience=expected,verified=true,requests=0;
  const api=vm.runInNewContext(section+'\n({verifyGoogleIdToken,verifyGoogleAccessToken})',{
    fetch:async url=>{requests++;if(url.startsWith('https://oauth2.googleapis.com/tokeninfo?access_token=')){
      return {ok:true,json:async()=>({issued_to:audience,expires_in:300,scope:'openid email'})};
    }
    assert.equal(url,'https://openidconnect.googleapis.com/v1/userinfo');
    return {ok:true,json:async()=>({email:'owner@example.com',email_verified:verified})};
    },
    normalizeEmail:v=>String(v||'').trim().toLowerCase(),
    validEmail:v=>/^.+@.+\..+$/.test(v),
    encodeURIComponent,Date
  });
  assert.equal(await api.verifyGoogleAccessToken('test-token-not-a-real-secret'),'owner@example.com');
  audience=old;await assert.rejects(api.verifyGoogleAccessToken('test-token-not-a-real-secret'),/different application client/);
  audience=expected;verified=false;await assert.rejects(api.verifyGoogleAccessToken('test-token-not-a-real-secret'),/verified email/);
  const before=requests;await assert.rejects(api.verifyGoogleIdToken('test-token-not-a-real-secret'),/not configured/);assert.equal(requests,before);
});
test('native OAuth is hidden while official Android client is pending; web and email forms are unchanged',()=>{
  const s=front.slice(front.indexOf('  function setGoogleSignInVisible(visible)'),front.indexOf('  let noticeTimer'));
  const section={hidden:false},divider={hidden:false},button={hidden:false,closest:()=>section};
  let native=true;
  const fn=vm.runInNewContext(s+'\nsetGoogleSignInVisible',{
    isNativeAndroid:()=>native,GOOGLE_ANDROID_CLIENT_ID:'',
    el:()=>button,document:{querySelector:()=>divider}
  });
  fn(true);assert.equal(button.hidden,true);assert.equal(section.hidden,true);assert.equal(divider.hidden,true);
  native=false;fn(true);assert.equal(button.hidden,false);assert.equal(section.hidden,false);assert.equal(divider.hidden,false);
  fn(false);assert.equal(button.hidden,true);
  assert.match(front,/api\("request-code",\{method:"POST",body:\{email\}\}\)/);
});
