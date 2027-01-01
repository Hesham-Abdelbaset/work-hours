'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const PACKAGE = 'com.itsheco.workhours';
const modes = ['web-only','play-internal','web-and-play'];
function checkRequest(env) {
  assert.ok(modes.includes(env.RELEASE_MODE), 'Unknown release mode');
  assert.equal(env.GITHUB_REF, 'refs/heads/release', 'Official releases require the release branch, never Preview');
  assert.match(env.GITHUB_SHA || '', /^[a-f0-9]{40}$/);
  assert.equal(env.APPROVED_SHA, env.GITHUB_SHA, 'Approval must name the exact release commit');
  assert.equal(env.PRODUCTION_RELEASE_ENABLED, 'true', 'Official publishing is not enabled');
}
function checkAndroidSource(config, gradle, env) {
  assert.equal(env.ANDROID_RELEASE_READY, 'true', 'Native API/session, billing and device testing must be approved first');
  assert.equal(env.WORK_HOURS_API_MODE, 'production', 'Official builds require production API mode');
  assert.equal(env.WORK_HOURS_API_ORIGIN, 'https://workhours.itsheco.com', 'Official builds require the approved production origin');
  const clean = config.replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/work-hours-preview|hours-preview/i.test(clean), 'Preview origin is prohibited');
  assert.ok(!/\bserver\s*:\s*\{[\s\S]*?\burl\s*:/.test(clean), 'Do not use Capacitor live-reload server.url in the store bundle');
  assert.match(gradle, /applicationId\s*(?:=\s*)?["']com\.itsheco\.workhours["']/);
  const version = gradle.match(/\bversionCode\s*(?:=\s*)?(\d+)\b/);
  const name = gradle.match(/\bversionName\s*(?:=\s*)?["']([^"']+)["']/);
  assert.ok(version && Number(version[1]) > 0 && name, 'Explicit versionCode/versionName required');
  return {code:Number(version[1]),name:name[1]};
}
function checkGeneratedConfig(config) {
  assert.equal(config.appId, PACKAGE);
  assert.ok(!config.server?.url, 'Generated Capacitor config must use bundled assets');
  assert.notEqual(config.server?.cleartext, true);
  assert.notEqual(config.android?.allowMixedContent, true);
}
function maxVersion(tracks, bundles) {
  return Math.max(0, ...tracks.flatMap(t=>(t.releases||[]).flatMap(r=>(r.versionCodes||[]).map(Number))), ...bundles.map(b=>Number(b.versionCode)));
}
function makeRelease(track, versionCode, versionName, current) {
  assert.ok(['internal','production'].includes(track));
  const releases = current.releases || [];
  assert.ok(!releases.some(r=>['draft','inProgress','halted'].includes(r.status)), 'Resolve the existing draft or rollout before replacing it');
  const release={name:versionName,versionCodes:[String(versionCode)],status:'completed'};
  if(track==='production'){
    assert.ok(releases.some(r=>r.status==='completed'), 'First production release must be approved in Play Console');
    release.status='inProgress';
    release.userFraction=0.1;
    // Retain the prior completed release while the new one rolls out.
    return {track,releases:[...releases.filter(r=>r.status==='completed'),release]};
  }
  return {track,releases:[release]};
}
module.exports={PACKAGE,checkRequest,checkAndroidSource,checkGeneratedConfig,maxVersion,makeRelease};
if(require.main===module){
  const mode=process.argv[2];
  if(mode==='request')checkRequest(process.env);
  else if(mode==='android'){
    const v=checkAndroidSource(fs.readFileSync('capacitor.config.ts','utf8'),fs.readFileSync('android/app/build.gradle','utf8'),process.env);
    console.log('Official Android candidate:',PACKAGE,v.name,v.code);
    fs.appendFileSync(process.env.GITHUB_ENV,'PLAY_VERSION_CODE='+v.code+'\nPLAY_VERSION_NAME='+v.name+'\n');
  }else if(mode==='generated')checkGeneratedConfig(JSON.parse(fs.readFileSync('android/app/src/main/assets/capacitor.config.json','utf8')));
  else throw new Error('Unknown guard command');
}
