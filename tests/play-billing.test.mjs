import test from "node:test";
import assert from "node:assert/strict";
import {enabled,validPurchase,accountKey,PRODUCT,ORIGIN} from "../functions/api/play/billing.mjs";
const key="a".repeat(64);
const good={purchaseStateContext:{purchaseState:"PURCHASED"},obfuscatedExternalAccountId:key,productLineItem:[{productId:PRODUCT,productOfferDetails:{quantity:1,refundableQuantity:1,consumptionState:"CONSUMPTION_STATE_YET_TO_BE_CONSUMED"}}],acknowledgementState:"ACKNOWLEDGEMENT_STATE_PENDING"};
test("Play requires genuine purchased non-consumed matching account and product",()=>{
  assert.equal(validPurchase(good,key),true);
  for(const p of [{...good,purchaseStateContext:{purchaseState:"PENDING"}},{...good,purchaseStateContext:{purchaseState:"CANCELLED"}},{...good,obfuscatedExternalAccountId:"b".repeat(64)},{...good,productLineItem:[{productId:"wrong"}]},{...good,testPurchaseContext:{}},{...good,productLineItem:[]},{...good,productLineItem:[{...good.productLineItem[0],productOfferDetails:{...good.productLineItem[0].productOfferDetails,refundableQuantity:0}}]}])assert.equal(validPurchase(p,key),false);
  assert.equal(validPurchase({...good,testPurchaseContext:{}},key,true),true);
});
test("production domain and explicit server enable flag",()=>{
 const env={PLAY_BILLING_ENABLED:"true",PLAY_SERVICE_ACCOUNT_JSON:"{}",PLAY_BILLING_ACCOUNT_KEY:"x".repeat(32)};
 assert.equal(enabled(env,ORIGIN),true);
 assert.equal(enabled(env,"https://work-hours-preview.itsheco3.workers.dev"),false);
 assert.equal(enabled({...env,PLAY_BILLING_ENABLED:"false"},ORIGIN),false);
});
test("account pseudonym stable and never plain email",async()=>{
 const env={PLAY_BILLING_ACCOUNT_KEY:"x".repeat(32)};
 const k=await accountKey(env," TEST@example.com ");
 assert.match(k,/^[a-f0-9]{64}$/);
 assert.equal(k,await accountKey(env,"test@example.com"));
 assert.notEqual(k,await accountKey(env,"different@example.com"));
});

import { DatabaseSync } from "node:sqlite";
import { claim, reconcileVoids } from "../functions/api/play/billing.mjs";
test("a verified purchase grants once, can restore after deletion and cannot be replayed after refund", async()=>{
  const db=new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE accounts_dummy (ok INTEGER);
    CREATE TABLE account_sessions (session_hash TEXT, user_id TEXT, device_hash TEXT, revoked_at INTEGER, expires_at INTEGER);
    CREATE TABLE account_devices (user_id TEXT, device_hash TEXT, binding_status TEXT);
    CREATE TABLE account_users (user_id TEXT, account_status TEXT);
    CREATE TABLE licenses (license_hash TEXT PRIMARY KEY,status TEXT,max_devices INTEGER,created_at INTEGER,source TEXT,note TEXT);
    CREATE TABLE account_licenses (license_hash TEXT PRIMARY KEY,user_id TEXT,link_method TEXT,linked_at INTEGER,linked_by TEXT,unlinked_at INTEGER);
    CREATE TABLE activations (license_hash TEXT, device_hash TEXT, activated_at INTEGER,last_seen_at INTEGER,recovery_hash TEXT,PRIMARY KEY(license_hash,device_hash));
    CREATE TABLE license_recovery_codes (license_hash TEXT PRIMARY KEY,recovery_hash TEXT,created_at INTEGER);
    CREATE TABLE license_devices (license_hash TEXT,device_hash TEXT,binding_status TEXT,updated_at INTEGER);
    INSERT INTO account_users VALUES('u1','active');
    INSERT INTO account_devices VALUES('u1','d1','bound');
    INSERT INTO account_sessions VALUES('s1','u1','d1',NULL,${Date.now()+1000000});
  `);
  db.exec(await (await import("node:fs/promises")).readFile("migrations/0016_google_play_purchases.sql","utf8"));
  const wrap={prepare(sql){return {bind(...args){return {run:async()=>db.prepare(sql).run(...args),first:async()=>db.prepare(sql).get(...args)}}}},async batch(stmts){db.exec("BEGIN");try{for(const stmt of stmts)await stmt.run();db.exec("COMMIT")}catch(e){db.exec("ROLLBACK");throw e;}}};
  const pair=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
  const pkcs8=Buffer.from(await crypto.subtle.exportKey("pkcs8",pair.privateKey)).toString("base64");
  const env={DB:wrap,PLAY_BILLING_ENABLED:"true",PLAY_BILLING_ACCOUNT_KEY:"x".repeat(32),PLAY_SERVICE_ACCOUNT_JSON:JSON.stringify({client_email:"test@example.invalid",private_key:"-----BEGIN PRIVATE KEY-----\n"+pkcs8+"\n-----END PRIVATE KEY-----"})};
  const user={userId:"u1",deviceHash:"d1",sessionHash:"s1",email:"test@example.com"};
  const k=await accountKey(env,user.email),purchase={...good,obfuscatedExternalAccountId:k,orderId:"DEMO-ORDER"};
  const token="test-example-token-12345";
  let ack=0,voided=false;
  const original=globalThis.fetch;
  globalThis.fetch=async(url,init)=>{
    const u=String(url);
    if(u.includes("oauth2.googleapis.com"))return Response.json({access_token:"test"});
    if(u.includes("productsv2"))return Response.json(purchase);
    if(u.includes(":acknowledge")){ack++;purchase.acknowledgementState="ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED";return new Response(null,{status:204});}
    if(u.includes("voidedpurchases"))return Response.json({voidedPurchases:voided?[{purchaseToken:token,voidedTimeMillis:String(Date.now())}]:[]});
    throw new Error("Unexpected fetch");
  };
  try{
    assert.equal((await claim(env,user,token,async()=>user)).granted,true);
    assert.equal((await claim(env,user,token,async()=>user)).granted,true);
    assert.equal(ack,1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM licenses").get().n,1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activations").get().n,1);
    assert.equal((await claim(env,{...user,email:"other@example.com"},token,async()=>user)).status,409);
    // A fresh account with the same verified email may restore after deletion.
    db.exec("DELETE FROM account_sessions; DELETE FROM account_devices; DELETE FROM account_users; DELETE FROM account_licenses; INSERT INTO account_users VALUES('u2','active'); INSERT INTO account_devices VALUES('u2','d2','bound'); INSERT INTO account_sessions VALUES('s2','u2','d2',NULL,"+(Date.now()+1000000)+")");
    const restored={...user,userId:"u2",deviceHash:"d2",sessionHash:"s2"};
    assert.equal((await claim(env,restored,token,async()=>restored)).granted,true);
    assert.equal(db.prepare("SELECT device_hash FROM activations").get().device_hash,"d2");
    voided=true;await reconcileVoids(env);
    assert.equal(db.prepare("SELECT status FROM licenses").get().status,"revoked");
    assert.equal((await claim(env,restored,token,async()=>restored)).status,409);
  }finally{globalThis.fetch=original;db.close();}
});
