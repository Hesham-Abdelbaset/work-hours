'use strict';
// Official Android Publisher API only. This script is called exclusively by
// the protected, manually triggered release workflow. Tokens stay in memory.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const crypto=require('node:crypto');
const {PACKAGE,maxVersion,makeRelease,checkRequest}=require('./production-release-guard.cjs');
async function main(){
  checkRequest(process.env);
  assert.equal(process.env.ANDROID_RELEASE_READY,'true');
  assert.equal(process.env.PLAY_RELEASE_ENABLED,'true');
  const track=process.env.RELEASE_MODE==='play-internal'?'internal':process.env.RELEASE_MODE==='web-and-play'?'production':null;
  assert.ok(track,'No Play release requested');
  const code=Number(process.env.PLAY_VERSION_CODE);
  assert.ok(Number.isSafeInteger(code)&&code>0);
  const name=process.env.PLAY_VERSION_NAME;
  assert.ok(name);
  const token=process.env.PLAY_ACCESS_TOKEN;
  assert.ok(token,'Missing short-lived Play API token');
  const bundle=await fs.readFile('release/Work-Hours-release.aab');
  const base='https://androidpublisher.googleapis.com/androidpublisher/v3/applications/'+PACKAGE;
  async function api(url,method='GET',body,contentType='application/json'){
    const res=await fetch(url,{method,headers:{Authorization:'Bearer '+token,...(body!==undefined?{'Content-Type':contentType}:{})},body:body===undefined?undefined:contentType==='application/json'?JSON.stringify(body):body,redirect:'error',signal:AbortSignal.timeout(180000)});
    if(!res.ok)throw new Error('Play API '+method+' failed (HTTP '+res.status+'): '+(await res.text()).slice(0,1500));
    return res.status===204?{}:await res.json();
  }
  const edit=await api(base+'/edits','POST',{});
  assert.ok(edit.id);
  const url=base+'/edits/'+encodeURIComponent(edit.id);
  let committed=false;
  try{
    const [tracks,bundles,current]=await Promise.all([api(url+'/tracks'),api(url+'/bundles'),api(url+'/tracks/'+track)]);
    assert.ok(code>maxVersion(tracks.tracks||[],bundles.bundles||[]),'versionCode must exceed every existing version');
    const release=makeRelease(track,code,name,current);
    const upload=await api('https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/'+PACKAGE+'/edits/'+encodeURIComponent(edit.id)+'/bundles?uploadType=media','POST',bundle,'application/octet-stream');
    assert.equal(Number(upload.versionCode),code,'Uploaded bundle version mismatch');
    assert.equal(String(upload.sha256||'').toLowerCase(),crypto.createHash('sha256').update(bundle).digest('hex'),'Uploaded bundle checksum mismatch');
    await api(url+'/tracks/'+track,'PUT',release);
    await api(url+':validate','POST');
    await api(url+':commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW','POST');
    committed=true;
    console.log('Play edit submitted:',track,'versionCode',code,'(store review/distribution may still be pending)');
  }finally{
    if(!committed)try{await api(url,'DELETE');}catch{console.warn('Could not discard the failed Play edit; check Play Console before retrying.');}
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
