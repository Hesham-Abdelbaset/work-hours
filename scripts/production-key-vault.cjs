'use strict';
// Production-only core keys. No plaintext secrets in logs, files, or artifacts.
// The owner's random passphrase stays in their password manager and GitHub secret.
const fs = require('node:fs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const path = require('node:path');
const NAME = 'work-hours-production';
const SECRET_NAMES = [
  'ACCOUNT_SESSION_SECRET','ADMIN_SESSION_SECRET','BACKUP_ENCRYPTION_KEY',
  'LICENSE_KEY_ENCRYPTION_SECRET','LICENSE_ISSUANCE_SECRET',
  'LICENSE_PRIVATE_KEY_PKCS8','VAPID_PRIVATE_KEY','PLAY_BILLING_ACCOUNT_KEY',
];
const AAD = Buffer.from('Work Hours production key vault v1');
const KDF = {N:131072,r:8,p:1,maxmem:256*1024*1024};
const checked = (ok,message) => { if (!ok) throw new Error(message); };
function password(value) {
  checked(typeof value==='string' && value.length>=32 && value.length<=256 &&
    /^[\x21-\x7E]+$/.test(value) && new Set(value).size>=12,
    'Use an independently generated, random 32+ character password saved in your password manager.');
  return value;
}
function generate() {
  const random = () => crypto.randomBytes(32).toString('base64');
  const license = crypto.generateKeyPairSync('ed25519');
  const push = crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const jwk=push.publicKey.export({format:'jwk'});
  const keys={
    ACCOUNT_SESSION_SECRET:random(),ADMIN_SESSION_SECRET:random(),BACKUP_ENCRYPTION_KEY:random(),
    LICENSE_KEY_ENCRYPTION_SECRET:random(),LICENSE_ISSUANCE_SECRET:random(),
    LICENSE_PRIVATE_KEY_PKCS8:license.privateKey.export({format:'der',type:'pkcs8'}).toString('base64'),
    VAPID_PRIVATE_KEY:push.privateKey.export({format:'pem',type:'pkcs8'}).toString(),
    PLAY_BILLING_ACCOUNT_KEY:random(),
  };
  return {format:1,worker:NAME,keys,publicKeys:{
    licenseSpki:license.publicKey.export({format:'der',type:'spki'}).toString('base64'),
    vapid:Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x,'base64url'),Buffer.from(jwk.y,'base64url')]).toString('base64url'),
  }};
}
function checkVault(v) {
  checked(v?.format===1 && v.worker===NAME && v.keys && v.publicKeys, 'Invalid vault identity');
  checked(Object.keys(v.keys).sort().join('|')===SECRET_NAMES.slice().sort().join('|'),'Vault key names do not match exact allowlist');
  checked(new Set(Object.values(v.keys)).size===SECRET_NAMES.length,'Key duplication');
  for (const name of SECRET_NAMES.filter(n=>!['LICENSE_PRIVATE_KEY_PKCS8','VAPID_PRIVATE_KEY'].includes(n))) {
    const value=v.keys[name];
    checked(typeof value==='string' && Buffer.from(value,'base64').length===32 && Buffer.from(value,'base64').toString('base64')===value,'Invalid random key encoding');
  }
  const signing=crypto.createPrivateKey({key:Buffer.from(v.keys.LICENSE_PRIVATE_KEY_PKCS8,'base64'),format:'der',type:'pkcs8'});
  const signPublic=crypto.createPublicKey(signing);
  checked(signing.asymmetricKeyType==='ed25519' && signPublic.export({format:'der',type:'spki'}).toString('base64')===v.publicKeys.licenseSpki,'License signing key mismatch');
  const challenge=Buffer.from('Work Hours key verification');
  checked(crypto.verify(null,challenge,signPublic,crypto.sign(null,challenge,signing)),'License signing verification failed');
  const push=crypto.createPrivateKey(v.keys.VAPID_PRIVATE_KEY);
  const pub=crypto.createPublicKey(push), jwk=pub.export({format:'jwk'});
  checked(jwk.crv==='P-256' && Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x,'base64url'),Buffer.from(jwk.y,'base64url')]).toString('base64url')===v.publicKeys.vapid,'VAPID key mismatch');
  checked(crypto.verify('sha256',challenge,pub,crypto.sign('sha256',challenge,push)),'Push signing verification failed');
  return v;
}
function encrypt(v,pass) {
  checkVault(v);password(pass);
  const salt=crypto.randomBytes(32),iv=crypto.randomBytes(12);
  const key=crypto.scryptSync(pass,salt,32,KDF);
  const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(AAD);
  const clear=Buffer.from(JSON.stringify(v));
  try {
    const ciphertext=Buffer.concat([cipher.update(clear),cipher.final()]);
    return {format:1,kdf:'scrypt',cipher:'aes-256-gcm',salt:salt.toString('base64'),iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),ciphertext:ciphertext.toString('base64')};
  } finally {key.fill(0);clear.fill(0);}
}
function decrypt(e,pass) {
  password(pass);
  checked(e?.format===1 && e.kdf==='scrypt' && e.cipher==='aes-256-gcm','Unknown vault format');
  const salt=Buffer.from(e.salt,'base64'),iv=Buffer.from(e.iv,'base64'),tag=Buffer.from(e.tag,'base64');
  checked(salt.length===32 && iv.length===12 && tag.length===16,'Invalid vault metadata');
  const data=Buffer.from(e.ciphertext,'base64');checked(data.length>0 && data.length<100000,'Invalid ciphertext length');
  const key=crypto.scryptSync(pass,salt,32,KDF);
  const decipher=crypto.createDecipheriv('aes-256-gcm',key,iv);decipher.setAAD(AAD);decipher.setAuthTag(tag);
  let clear;
  try {clear=Buffer.concat([decipher.update(data),decipher.final()]);return checkVault(JSON.parse(clear.toString()));}
  finally {key.fill(0);clear?.fill(0);}
}
function guard(env) {
  checked(env.GITHUB_ACTIONS==='true' && env.GITHUB_REF==='refs/heads/release' && /^\d+$/.test(env.GITHUB_RUN_ID||''),
    'Require approved production GitHub release workflow');
  checked(env.PRODUCTION_ORIGIN==='https://workhours.itsheco.com' &&
    env.PRODUCTION_R2_BUCKET==='work-hours-backups-production',
    'Unexpected production targets');
  checked(env.PRODUCTION_RELEASE_ENABLED!=='true' && env.WEB_PRODUCTION_READY!=='true','Public release flags must remain disabled');
}
async function request(token,account,endpoint,method='GET',body) {
  checked(/^[a-f0-9]{32}$/i.test(account) && !!token,'Missing Cloudflare credential');
  checked(['secrets','secrets-bulk'].includes(endpoint),'Invalid API endpoint');
  let res;
  try{
    res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+'/workers/scripts/'+NAME+'/'+endpoint,{
      method,redirect:'error',signal:AbortSignal.timeout(45000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})
    });
  }catch(e){throw new Error('Cloudflare request interrupted; inspect state before retry.');}
  if (!res.ok) throw new Error('Cloudflare secret operation HTTP '+res.status+'; response withheld.');
  let data;try{data=await res.json();}catch(e){throw new Error('Cloudflare response invalid; inspect before retry.');}
  checked(data?.success===true,'Cloudflare did not confirm success. Inspect before retry.');
  return data.result;
}
async function install(v,env) {
  guard(env);checkVault(v);
  checked(v.run===env.GITHUB_RUN_ID && v.commit===env.GITHUB_SHA,'Vault not generated by this reviewed workflow run');
  const account=env.CLOUDFLARE_ACCOUNT_ID,read=env.CLOUDFLARE_AUDIT_TOKEN,write=env.CLOUDFLARE_API_TOKEN;
  checked(!!read && !!write && read!==write,'Separate Cloudflare credentials required');
  for(const token of [read,write]){
    const existing=await request(token,account,'secrets');
    checked(Array.isArray(existing) && existing.every(s=>typeof s.name==='string'),'Secret inventory invalid');
    checked(!existing.some(s=>SECRET_NAMES.includes(s.name)),'At least one target key already exists; refusing overwrite or rotation');
  }
  // No deletion, arbitrary name, or alternate target. One version with all secrets.
  const secrets=Object.fromEntries(SECRET_NAMES.map(name=>[name,{name,type:'secret_text',text:v.keys[name]}]));
  await request(write,account,'secrets-bulk','PATCH',{secrets});
  const after=await request(read,account,'secrets');
  checked(Array.isArray(after) && SECRET_NAMES.every(n=>after.some(s=>s.name===n && s.type==='secret_text')),
    'Cloudflare secret names not all confirmed. Do not rerun until reviewed.');
  console.log('Verified all '+SECRET_NAMES.length+' core secret bindings by names only.');
  console.log('PUBLIC_LICENSE_SPKI='+v.publicKeys.licenseSpki);
  console.log('PUBLIC_VAPID_KEY='+v.publicKeys.vapid);
}
async function main() {
  const [mode,file]=process.argv.slice(2);
  const pass=process.env.PRODUCTION_KEY_BACKUP_PASSWORD;
  if (mode==='self-test'){
    // Test credentials and data are entirely synthetic; no network used.
    const p=crypto.randomBytes(32).toString('base64url'),v=generate();
    checkVault(v);const e=encrypt(v,p);
    assert.deepEqual(decrypt(e,p),v);
    assert.throws(()=>decrypt(e,p+'X'));
    const forged={...e,tag:Buffer.alloc(16).toString('base64')};assert.throws(()=>decrypt(forged,p));
    assert.throws(()=>checkVault({...v,worker:'work-hours-preview'}));
    assert.throws(()=>guard({GITHUB_ACTIONS:'true',GITHUB_REF:'refs/heads/preview'}));
    console.log('Offline key generation, signing, encryption, recovery and fail-closed tests passed.');
    return;
  }
  checked(['generate','install','verify-backup','recover-local'].includes(mode)&&file,'Specify supported operation and vault file');
  if (mode==='verify-backup'||mode==='recover-local'){
    const v=decrypt(JSON.parse(fs.readFileSync(file,'utf8')),pass);
    if(mode==='recover-local'){
      checked(process.env.GITHUB_ACTIONS!=='true','Local recovery only');
      const dest=process.argv[4];checked(dest && path.resolve(dest)!==path.resolve(file),'Provide a new private output path');
      fs.writeFileSync(dest,JSON.stringify(v,null,2),{mode:0o600,flag:'wx'});
      console.log('Recovered into the explicitly requested new private file; protect it and remove after use.');
    }else console.log('Vault and both key pairs recovered and verified; no private keys printed.');
    return;
  }
  guard(process.env);password(pass);
  if(mode==='generate'){
    const v={...generate(),run:process.env.GITHUB_RUN_ID,commit:process.env.GITHUB_SHA};
    const e=encrypt(v,pass);assert.deepEqual(decrypt(e,pass),v);
    fs.writeFileSync(file,JSON.stringify(e,null,2),{mode:0o600,flag:'wx'});
    console.log('Encrypted backup created and recovery verified locally. No plaintext output.');
  }else await install(decrypt(JSON.parse(fs.readFileSync(file,'utf8')),pass),process.env);
}
main().catch(()=>{console.error('KEY VAULT STOPPED. The operation did not complete; check step status and existing bindings before any retry. No keys or error bodies are logged.');process.exitCode=1;});
