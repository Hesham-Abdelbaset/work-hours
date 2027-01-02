// Only Google can establish a paid entitlement. Never trust a client product, price or status.
export const ORIGIN = "https://workhours.itsheco.com";
export const PACKAGE = "com.itsheco.workhours";
export const PRODUCT = "work_hours_lifetime";
const BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/" + PACKAGE;
const enc = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,"0")).join("");
const sha = async s => hex(await crypto.subtle.digest("SHA-256",enc.encode(s)));
const url64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
export const enabled = (env,url=ORIGIN) => env.PLAY_BILLING_ENABLED === "true" && new URL(url).origin === ORIGIN && !!env.PLAY_SERVICE_ACCOUNT_JSON && typeof env.PLAY_BILLING_ACCOUNT_KEY === "string" && env.PLAY_BILLING_ACCOUNT_KEY.length >= 32;
export async function accountKey(env,email) {
  const key=await crypto.subtle.importKey("raw",enc.encode(env.PLAY_BILLING_ACCOUNT_KEY),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return hex(await crypto.subtle.sign("HMAC",key,enc.encode("work-hours-play-v1:"+email.trim().toLowerCase())));
}
export function validPurchase(p,key,allowTest=false) {
  const item=p?.productLineItem?.[0];
  const offer=item?.productOfferDetails;
  return p?.purchaseStateContext?.purchaseState === "PURCHASED" &&
    p.obfuscatedExternalAccountId === key && /^[a-f0-9]{64}$/.test(key) &&
    p.productLineItem?.length === 1 && item.productId === PRODUCT &&
    offer?.quantity === 1 && offer.refundableQuantity === 1 &&
    offer.consumptionState === "CONSUMPTION_STATE_YET_TO_BE_CONSUMED" &&
    !offer.rentOfferDetails && !offer.preorderOfferDetails &&
    (!p.testPurchaseContext || allowTest) &&
    ["ACKNOWLEDGEMENT_STATE_PENDING","ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED"].includes(p.acknowledgementState);
}
async function accessToken(env) {
  const sa=JSON.parse(env.PLAY_SERVICE_ACCOUNT_JSON);
  if (!sa.client_email || !sa.private_key) throw new Error("PLAY_CREDENTIALS");
  const time=Math.floor(Date.now()/1000);
  const header=url64(enc.encode(JSON.stringify({alg:"RS256",typ:"JWT"})));
  const claims=url64(enc.encode(JSON.stringify({iss:sa.client_email,scope:"https://www.googleapis.com/auth/androidpublisher",aud:"https://oauth2.googleapis.com/token",iat:time,exp:time+3600})));
  const sign=header+"."+claims;
  const pem=sa.private_key.replace(/-----[^-]+-----/g,"").replace(/\s/g,"");
  const key=await crypto.subtle.importKey("pkcs8",Uint8Array.from(atob(pem),x=>x.charCodeAt(0)),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
  const sig=url64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,enc.encode(sign)));
  const res=await fetch("https://oauth2.googleapis.com/token",{method:"POST",body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:sign+"."+sig}),redirect:"error"});
  if (!res.ok) throw new Error("PLAY_AUTH_FAILED");
  const data=await res.json();
  if (!data.access_token) throw new Error("PLAY_AUTH_FAILED");
  return data.access_token;
}
async function getGoogle(path,token,method="GET") {
  const result=await fetch(BASE+path,{method,headers:{authorization:"Bearer "+token,...(method==="POST"?{"content-type":"application/json"}:{})},...(method==="POST"?{body:"{}"}:{}),redirect:"error"});
  if (!result.ok) {const error=new Error("PLAY_REQUEST_FAILED"); error.status=result.status; throw error;}
  return method==="GET"?result.json():null;
}
export async function claim(env,session,token,recheck) {
  if (typeof token!=="string" || token.length<10 || token.length>4096 || !/^[A-Za-z0-9_.~:-]+$/.test(token)) return {error:"INVALID_PURCHASE",status:400};
  const key=await accountKey(env,session.email);
  const purchaseHash=await sha("play-purchase-v1:"+token);
  const licenseHash=await sha("play-license-v1:"+token);
  const auth=await accessToken(env);
  const purchase=await getGoogle("/purchases/productsv2/tokens/"+encodeURIComponent(token),auth);
  if (!validPurchase(purchase,key,env.PLAY_BILLING_ALLOW_TEST_PURCHASES==="true")) return {error:purchase?.purchaseStateContext?.purchaseState==="PENDING"?"PURCHASE_PENDING":"PURCHASE_NOT_VERIFIED",status:409};
  const live=await recheck();
  if (!live || live.userId!==session.userId || live.deviceHash!==session.deviceHash || live.sessionHash!==session.sessionHash) return {error:"SESSION_CHANGED",status:401};
  const db=env.DB, now=Date.now();
  // Every grant is guarded by the currently verified, bound session and by the
  // account ID recorded in the validated Google purchase. D1 batch is atomic.
  const guard="EXISTS (SELECT 1 FROM account_sessions s JOIN account_devices d ON d.user_id=s.user_id AND d.device_hash=s.device_hash JOIN account_users u ON u.user_id=s.user_id WHERE s.session_hash=? AND s.user_id=? AND s.device_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND d.binding_status='bound' AND u.account_status='active')";
  const guardArgs=[session.sessionHash,session.userId,session.deviceHash,now];
  const entitled="EXISTS (SELECT 1 FROM google_play_purchases p WHERE p.purchase_hash=? AND p.account_key=? AND p.status='active') AND NOT EXISTS (SELECT 1 FROM google_play_voided v WHERE v.purchase_hash=?)";
  const pa=[purchaseHash,key,purchaseHash];
  const recovery=hex(crypto.getRandomValues(new Uint8Array(32)));
  const recoveryHash=await sha(recovery);
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO google_play_purchases (purchase_hash,license_hash,account_key,product_id,order_id,status,created_at,updated_at) SELECT ?,?,?,?,?,'active',?,? WHERE "+guard+" AND NOT EXISTS (SELECT 1 FROM google_play_voided WHERE purchase_hash=?)").bind(purchaseHash,licenseHash,key,PRODUCT,purchase.orderId||null,now,now,...guardArgs,purchaseHash),
    db.prepare("INSERT OR IGNORE INTO licenses (license_hash,status,max_devices,created_at,source,note) SELECT ?,'active',1,?,'google_play','Verified Google Play purchase' WHERE "+entitled+" AND "+guard).bind(licenseHash,now,...pa,...guardArgs),
    db.prepare("INSERT OR IGNORE INTO account_licenses (license_hash,user_id,link_method,linked_at,linked_by) SELECT ?,?,'migration',?,'google_play_verified' WHERE "+entitled+" AND "+guard+" AND EXISTS (SELECT 1 FROM licenses WHERE license_hash=? AND status='active')").bind(licenseHash,session.userId,now,...pa,...guardArgs,licenseHash),
    db.prepare("INSERT OR IGNORE INTO license_recovery_codes (license_hash,recovery_hash,created_at) SELECT ?,?,? WHERE "+entitled+" AND "+guard+" AND EXISTS (SELECT 1 FROM account_licenses WHERE license_hash=? AND user_id=? AND unlinked_at IS NULL)").bind(licenseHash,recoveryHash,now,...pa,...guardArgs,licenseHash,session.userId),
    db.prepare("DELETE FROM activations WHERE license_hash=? AND device_hash<>? AND "+entitled+" AND "+guard+" AND EXISTS (SELECT 1 FROM account_licenses WHERE license_hash=? AND user_id=? AND unlinked_at IS NULL)").bind(licenseHash,session.deviceHash,...pa,...guardArgs,licenseHash,session.userId),
    db.prepare("UPDATE license_devices SET binding_status='transferred',updated_at=? WHERE license_hash=? AND device_hash<>? AND binding_status='bound' AND "+entitled+" AND "+guard+" AND EXISTS (SELECT 1 FROM account_licenses WHERE license_hash=? AND user_id=? AND unlinked_at IS NULL)").bind(now,licenseHash,session.deviceHash,...pa,...guardArgs,licenseHash,session.userId),
    db.prepare("INSERT INTO activations (license_hash,device_hash,activated_at,last_seen_at,recovery_hash) SELECT ?,?,?,?,r.recovery_hash FROM license_recovery_codes r JOIN account_licenses al ON al.license_hash=r.license_hash JOIN licenses l ON l.license_hash=r.license_hash WHERE r.license_hash=? AND al.user_id=? AND al.unlinked_at IS NULL AND l.status='active' AND "+entitled+" AND "+guard+" ON CONFLICT(license_hash,device_hash) DO UPDATE SET last_seen_at=excluded.last_seen_at").bind(licenseHash,session.deviceHash,now,now,licenseHash,session.userId,...pa,...guardArgs)
  ]);
  const granted=await db.prepare("SELECT 1 AS ok FROM activations a JOIN account_licenses al ON al.license_hash=a.license_hash JOIN licenses l ON l.license_hash=a.license_hash WHERE a.license_hash=? AND a.device_hash=? AND al.user_id=? AND al.unlinked_at IS NULL AND l.status='active' AND "+entitled+" AND "+guard).bind(licenseHash,session.deviceHash,session.userId,...pa,...guardArgs).first();
  if(!granted)return {error:"PURCHASE_NOT_GRANTED",status:409};
  // Acknowledge only after durable entitlement; retry safely on restore/resume.
  let acknowledged=purchase.acknowledgementState==="ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED";
  if(!acknowledged) {
    try {await getGoogle("/purchases/products/"+PRODUCT+"/tokens/"+encodeURIComponent(token)+":acknowledge",auth,"POST");acknowledged=true;}
    catch { /* leave it recoverable; native restore retries, voided purchase reconciliation revokes refunded purchases */ }
  }
  if(acknowledged) await db.prepare("UPDATE google_play_purchases SET acknowledged_at=COALESCE(acknowledged_at,?),updated_at=? WHERE purchase_hash=?").bind(now,now,purchaseHash).run();
  return {granted:true,acknowledged,status:200};
}
export async function reconcileVoids(env) {
  if(!enabled(env))return;
  const auth=await accessToken(env);
  let page="";
  // Google limits voided-purchase history to 30 days. Poll on an hourly schedule
  // with the full available history; each revoke is idempotent and leaves a tombstone.
  do {
    const query=new URLSearchParams({type:"0",maxResults:"1000"});
    if(page)query.set("token",page);
    const data=await getGoogle("/purchases/voidedpurchases?"+query,auth);
    for(const row of data.voidedPurchases||[]) {
      if(typeof row.purchaseToken!=="string"||!row.purchaseToken) continue;
      const hash=await sha("play-purchase-v1:"+row.purchaseToken);
      const now=Date.now();
      await env.DB.batch([
        env.DB.prepare("INSERT OR IGNORE INTO google_play_voided (purchase_hash,voided_at) VALUES (?,?)").bind(hash,Number(row.voidedTimeMillis)||now),
        env.DB.prepare("UPDATE google_play_purchases SET status='revoked',updated_at=? WHERE purchase_hash=?").bind(now,hash),
        env.DB.prepare("UPDATE licenses SET status='revoked' WHERE license_hash IN (SELECT license_hash FROM google_play_purchases WHERE purchase_hash=?)").bind(hash)
      ]);
    }
    page=data.tokenPagination?.nextPageToken||"";
  }while(page);
}
