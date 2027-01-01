const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const app=path.join(__dirname,'..','android','app','src','main');
const read=(name)=>fs.readFileSync(path.join(app,name),'utf8');
test('Android manifest resolves both Work Hours launcher icons',()=>{
  const manifest=read('AndroidManifest.xml');
  assert.match(manifest,/android:icon="@mipmap\/ic_launcher"/);
  assert.match(manifest,/android:roundIcon="@mipmap\/ic_launcher_round"/);
  for(const qualifier of ['v26','v33'])for(const icon of ['ic_launcher','ic_launcher_round']){
    const adaptive=read('res/mipmap-anydpi-'+qualifier+'/'+icon+'.xml');
    assert.match(adaptive,/@drawable\/wh_launcher_foreground/);
    assert.match(adaptive,/@drawable\/wh_launcher_background/);
    if(qualifier==='v33')assert.match(adaptive,/@drawable\/wh_launcher_monochrome/);
  }
  for(const type of ['background','foreground','monochrome']){
    const vector=read('res/drawable/wh_launcher_'+type+'.xml');
    assert.match(vector,/<vector\b/);
    assert.match(vector,/android:viewportWidth="108"/);
    assert.match(vector,/android:viewportHeight="108"/);
  }
});
test('Legacy launcher and round icons are provided at every Android density',()=>{
  for(const [density,normal,foreground] of [['mdpi',48,108],['hdpi',72,162],['xhdpi',96,216],['xxhdpi',144,324],['xxxhdpi',192,432]]){
    for(const [name,size] of [['ic_launcher',normal],['ic_launcher_round',normal],['ic_launcher_foreground',foreground]]){
      const png=fs.readFileSync(path.join(app,'res','mipmap-'+density,name+'.png'));
      assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
      assert.equal(png.readUInt32BE(16),size);
      assert.equal(png.readUInt32BE(20),size);
      assert(png.length>800,'launcher PNG must contain real artwork');
    }
  }
});
test('Ads are reserved only in History, never the calculator',()=>{
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const home=html.slice(html.indexOf('<section id="home"'),html.indexOf('<section id="history"'));
  const history=html.slice(html.indexOf('<section id="history"'),html.indexOf('<section id="account"'));
  assert.doesNotMatch(home,/data-ad-placement=/);
  assert.deepEqual([...history.matchAll(/data-ad-placement="([^"]+)" data-ad-state="reserved"/g)].map(x=>x[1]),['history-summary','history-weekly','history-records']);
  assert.equal((html.match(/data-ad-placement=/g)||[]).length,3);
  assert.match(html,/@media print\{#history > \.wh-ad-banner\{display:none!important\}\}/);
});
