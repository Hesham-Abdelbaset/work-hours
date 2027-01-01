'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {checkRequest,checkAndroidSource,checkGeneratedConfig,maxVersion,makeRelease}=require('../scripts/production-release-guard.cjs');
const sha='a'.repeat(40);
const approved={RELEASE_MODE:'web-and-play',GITHUB_REF:'refs/heads/release',GITHUB_SHA:sha,APPROVED_SHA:sha,PRODUCTION_RELEASE_ENABLED:'true'};
test('only explicit approved release commits can publish',()=>{
  checkRequest(approved);
  for(const patch of [{GITHUB_REF:'refs/heads/preview'},{APPROVED_SHA:'b'.repeat(40)},{PRODUCTION_RELEASE_ENABLED:'false'},{RELEASE_MODE:'invalid'}])assert.throws(()=>checkRequest({...approved,...patch}));
});
test('reject Preview and unapproved native integration',()=>{
  const gradle='applicationId "com.itsheco.workhours"\nversionCode 27\nversionName "1.2.15"';
  const env={ANDROID_RELEASE_READY:'true',WORK_HOURS_API_MODE:'production',WORK_HOURS_API_ORIGIN:'https://workhours.itsheco.com'};
  assert.throws(()=>checkAndroidSource('server: {url: "https://work-hours-preview.itsheco3.workers.dev"}',gradle,env));
  assert.throws(()=>checkAndroidSource('server: {url: "https://example.com"}',gradle,env));
  assert.throws(()=>checkAndroidSource('webDir: "www"',gradle,{}));
  assert.throws(()=>checkAndroidSource('webDir: "www"',gradle,{...env,WORK_HOURS_API_MODE:'preview'}));
  assert.throws(()=>checkAndroidSource('webDir: "www"',gradle,{...env,WORK_HOURS_API_ORIGIN:'https://work-hours-preview.itsheco3.workers.dev'}));
  assert.deepEqual(checkAndroidSource('webDir: "www"',gradle,env),{code:27,name:'1.2.15'});
});
test('generated bundle must not point to any remote live-reload server',()=>{
  checkGeneratedConfig({appId:'com.itsheco.workhours',android:{allowMixedContent:false}});
  assert.throws(()=>checkGeneratedConfig({appId:'com.itsheco.workhours',server:{url:'https://example.com'}}));
  assert.throws(()=>checkGeneratedConfig({appId:'wrong'}));
  assert.throws(()=>checkGeneratedConfig({appId:'com.itsheco.workhours',android:{allowMixedContent:true}}));
});
test('monotonic Play release codes across all tracks and uploaded bundles',()=>{
  assert.equal(maxVersion([{releases:[{versionCodes:['32','40']}]}],[{versionCode:41}]),41);
});
test('production starts staged and retains last completed release; no replacement of active rollout',()=>{
  const existing={status:'completed',versionCodes:['27']};
  const r=makeRelease('production',28,'1.2.16',{releases:[existing]});
  assert.deepEqual(r.releases[0],existing);
  assert.equal(r.releases[1].userFraction,0.1);
  assert.equal(r.releases[1].status,'inProgress');
  assert.throws(()=>makeRelease('production',28,'1.2.16',{releases:[]}));
  assert.throws(()=>makeRelease('internal',28,'1.2.16',{releases:[{status:'draft'}]}));
  assert.throws(()=>makeRelease('production',28,'1.2.16',{releases:[existing,{status:'inProgress'}]}));
  assert.equal(makeRelease('internal',28,'1.2.16',{releases:[]}).releases[0].status,'completed');
});
