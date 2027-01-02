import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import worker from '../paddle-review/worker.mjs';
const root=path.join(path.dirname(fileURLToPath(import.meta.url)),'..');
const pub=path.join(root,'paddle-review/public');
const files=['index.html','ar/index.html','privacy/index.html','terms/index.html','refund/index.html','contact/index.html','delete-account/index.html','style.css','icon.svg'];
const catalog=JSON.parse(await readFile(path.join(root,'config/production-paddle-catalog.json'),'utf8'));
test('owner-confirmed Live catalog preparation is one-time, tax-inclusive, single-license and disabled',()=>{
  assert.equal(catalog.environment,'production');
  assert.match(catalog.productId,/^pro_[a-z0-9]{26}$/);
  assert.match(catalog.priceId,/^pri_[a-z0-9]{26}$/);
  assert.deepEqual([catalog.currency,catalog.unitAmountMinor,catalog.taxMode,catalog.billingCycle,catalog.appTrialDays,catalog.checkoutEnabled,catalog.catalogVerifiedViaApi],['USD',599,'internal',null,7,false,false]);
  assert.deepEqual(catalog.quantity,{minimum:1,maximum:1});
});
test('review folder contains only explicitly listed informational assets',async()=>{
  const walk=async(dir='')=>{
    const out=[];
    for(const f of await readdir(path.join(pub,dir),{withFileTypes:true})){
      const rel=path.posix.join(dir,f.name);
      if(f.isDirectory())out.push(...await walk(rel));
      else {assert(f.isFile());out.push(rel);}
    }
    return out;
  };
  assert.deepEqual((await walk()).sort(),files.toSorted());
  for(const f of files.filter(s=>s.endsWith('.html'))){
    const body=await readFile(path.join(pub,f),'utf8');
    assert.doesNotMatch(body,/<(?:script|iframe|form)\b|\/api\/|paddle\.js|<link[^>]*href="https?:/i);
    for(const route of ['/privacy/','/terms/','/refund/','/contact/','/delete-account/'])assert(body.includes('href="'+route+'"'),f+': '+route);
    assert(body.includes('itsheco3@gmail.com'),f);
  }
});
test('marketing price and launch status are accurate and bilingual',async()=>{
  for(const filename of ['index.html','ar/index.html']){
    const body=await readFile(path.join(pub,filename),'utf8');
    assert(body.includes('$5.99'));
    assert.match(body,/Official release in preparation|الإصدار الرسمي قيد التجهيز/);
    assert.match(body,/Advertising remains|تظل الإعلانات/);
    assert.match(body,/Seven-day|7 أيام/);
  }
});
test('worker serves exact static allowlist, blocks methods, API, app and private data',async()=>{
  const seen=[];
  const env={ASSETS:{fetch:async r=>{seen.push(new URL(r.url).pathname);assert.equal(new URL(r.url).search,'');return new Response('static',{headers:{'set-cookie':'a=b'}})}}};
  for(const f of files){
    const url='https://workhours.itsheco.com/'+f.replace(/index\.html$/,'');
    const res=await worker.fetch(new Request(url+'?untrusted=1'),env);
    assert.equal(res.status,200);assert.equal(res.headers.get('set-cookie'),null);
    assert.match(res.headers.get('content-security-policy'),/connect-src 'none'/);
  }
  const count=seen.length;
  for(const route of ['/api/account','/api/paddle/webhook','/admin/','/index.html','/welcome.html','/settings.html','/app.js','/worker.mjs','/config/production-paddle-catalog.json','/backups/','/privacy//','/privacy%2f']){
    assert.equal((await worker.fetch(new Request('https://workhours.itsheco.com'+route),env)).status,404,route);
  }
  assert.equal((await worker.fetch(new Request('https://workhours.itsheco.com/',{method:'POST'}),env)).status,405);
  assert.equal(seen.length,count);
  assert.equal((await worker.fetch(new Request('https://workhours.itsheco.com/privacy'),env)).headers.get('location'),'/privacy/');
  assert.equal(await (await worker.fetch(new Request('https://workhours.itsheco.com/',{method:'HEAD'}),env)).text(),'');
});
test('review worker configuration has no public endpoint or data binding',async()=>{
  const config=await readFile(path.join(root,'paddle-review/wrangler.toml'),'utf8');
  assert.match(config,/^name = "work-hours-review"$/m);
  assert.match(config,/^workers_dev = false$/m);
  assert.match(config,/^preview_urls = false$/m);
  assert.match(config,/^routes = \[\]$/m);
  assert.match(config,/^binding = "ASSETS"$/m);
  assert.doesNotMatch(config,/\[\[d1_databases\]\]|\[\[r2_buckets\]\]|durable_objects|\[vars\]|\[secrets\]/);
});
test('non-deployable template agrees with the reviewed catalog and still needs live token',async()=>{
  const config=await readFile(path.join(root,'wrangler.production.toml.example'),'utf8');
  assert(config.includes('PADDLE_PRODUCT_ID = "'+catalog.productId+'"'));
  assert(config.includes('PADDLE_PRICE_ID = "'+catalog.priceId+'"'));
  assert.match(config,/^PADDLE_CLIENT_TOKEN = "REPLACE_WITH_LIVE_PUBLIC_CLIENT_TOKEN"$/m);
  assert.match(config,/^database_id = "REPLACE_WITH_VERIFIED_PRODUCTION_D1_ID"$/m);
  const rootIcon=await readFile(path.join(root,'icon.svg'));
  assert(rootIcon.equals(await readFile(path.join(pub,'icon.svg'))));
});
