'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),crypto=require('node:crypto');
const read=p=>fs.readFileSync(p,'utf8');
test('official release uses the independently generated production keys only',()=>{
 const k=JSON.parse(read('config/production-public-keys.json'));
 assert.equal(k.sourceRun,53274575784);
 assert.equal(crypto.createPublicKey({key:Buffer.from(k.licenseSpki,'base64'),type:'spki',format:'der'}).asymmetricKeyType,'ed25519');
 const pub=Buffer.from(k.vapid,'base64url');assert.equal(pub.length,65);assert.equal(pub[0],4);
 assert.equal(read('license-client.js').match(/const PUBLIC_KEY_SPKI_BASE64 = "([^"]+)"/)?.[1],k.licenseSpki);
 assert.notEqual(k.licenseSpki,'MCowBQYDK2VwAyEA2Ttl2IiRfd9sPQN6FQzbQG6Kx+sXMX+aawcOlGUQAFw=');
 assert.ok(read('wrangler.production.toml.example').includes('VAPID_PUBLIC_KEY = "'+k.vapid+'"'));
 assert.ok(Number(read('sw.js').match(/work-hours-cache-v(\d+)/)?.[1])>=270);
});
