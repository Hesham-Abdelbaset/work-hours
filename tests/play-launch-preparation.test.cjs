'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const read=p=>fs.readFileSync(p,'utf8');
test('AdMob publisher authorization is an exact single public record',()=>{
  assert.equal(read('app-ads.txt'),'google.com, pub-9574674842807392, DIRECT, f08c47fec0942fa0\n');
  assert.match(read('scripts/prepare-preview.mjs'),/'app-ads\.txt'/);
});
test('account deletion web resource is packaged and gives both authenticated web and support pathways',()=>{
  const html=read('delete-account/index.html');
  assert.match(html,/Work Hours/);
  assert.match(html,/href="\/index\.html\?from-intro=1"/);
  assert.match(html,/mailto:itsheco3@gmail\.com/);
  assert.match(html,/id="en"/);
  assert.match(read('privacy/index.html'),/href="\/delete-account\/"/);
  for(const p of ['scripts/prepare-preview.mjs','scripts/prepare-capacitor.mjs'])assert.match(read(p),/'delete-account'/);
});
test('Play store listing meets text limits and uses the agreed official site',()=>{
  const listing=JSON.parse(read('docs/play-store-listing.json'));
  assert.equal(listing.packageName,'com.itsheco.workhours');
  assert.equal(listing.website,'https://workhours.itsheco.com');
  assert.equal(listing.containsAds,true);
  assert.equal(Object.keys(listing.localizations).length,3);
  for(const row of Object.values(listing.localizations)){
    assert([...row.title].length<=30);
    assert([...row.shortDescription].length<=80);
    assert([...row.fullDescription].length<=4000);
  }
});
test('release launch config is a non-deployable template and target SDK is explicit',()=>{
  assert.match(read('wrangler.production.toml.example'),/REPLACE_WITH_VERIFIED_PRODUCTION_BUCKET/);
  assert.match(read('wrangler.production.toml.example'),/workers_dev = false/);
  assert.match(read('android/app/build.gradle'),/targetSdkVersion rootProject\.ext\.targetSdkVersion/);
});
