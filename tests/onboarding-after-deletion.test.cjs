const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const policy = require("../onboarding-policy.js");
const fresh = () => ({records:[],settings:{},onboarding:policy.normalize({})});
const complete = () => ({records:[{id:"keep-record"}],settings:{workerName:"Test User",normalHours:8,overtimeMultiplier:1,currency:"AED",weeklyRestDays:[0]},onboarding:{preferredLanguage:"ar",introCompletedAt:1,initialSetupCompletedAt:2,lastRoute:"home"}});
const flush = () => new Promise(resolve => setImmediate(resolve));

test("new or recreated account must complete language, introduction and required settings in order", () => {
  const data = fresh();
  assert.equal(policy.step(data),"language");
  data.onboarding.preferredLanguage = "ar";
  assert.equal(policy.step(data),"intro");
  data.onboarding.introCompletedAt = 1;
  assert.equal(policy.step(data),"setup");
  data.onboarding.initialSetupCompletedAt = 2;
  assert.equal(policy.step(data),"setup","completion marker cannot replace actual settings");
  data.settings = complete().settings;
  assert.equal(policy.step(data),"ready");
});
test("existing complete account retains records and can open home directly", () => {
  const data = complete();
  assert.equal(policy.step(data),"ready");
  assert.equal(policy.entryDestination(data,"settings.html",true),"index.html?from-intro=1");
  assert.equal(policy.entryDestination(data,"index.html",false),null);
  assert.equal(data.records[0].id,"keep-record");
});
test("invalid or incomplete settings cannot authorize entry even with existing records", () => {
  for (const [field,value] of Object.entries({workerName:" ",normalHours:"",overtimeMultiplier:null,currency:"",weeklyRestDays:[]})) {
    const data = complete(); data.settings[field] = value;
    assert.equal(policy.step(data),"setup",field);
    assert.equal(policy.entryDestination(data,"index.html",false),"settings.html");
  }
});
test("legacy migration cannot treat records, defaults or explicit incomplete onboarding as completion", () => {
  assert.equal(policy.legacyUpgrade({records:[{}],settings:{normalHours:8}},42),null);
  const explicit = complete(); explicit.onboarding = policy.normalize({});
  assert.equal(policy.legacyUpgrade(explicit,42),null);
  const old = complete(); delete old.onboarding;
  const upgraded = policy.legacyUpgrade(old,42);
  assert.equal(upgraded.preferredLanguage,null);
  assert.equal(upgraded.initialSetupCompletedAt,42);
  assert.equal(policy.step({...old,onboarding:upgraded}),"language");
});
test("an old browser session cannot skip initialization when the cloud belongs to a fresh account", () => {
  assert.equal(policy.entryDestination(fresh(),"index.html",false),"settings.html");
  assert.equal(policy.entryDestination(null,"index.html",false),"settings.html");
  assert.equal(policy.entryDestination(fresh(),"settings.html",true),"settings.html");
});
async function boot(snapshot) {
  const html = fs.readFileSync("index.html","utf8");
  const start = html.indexOf("let workHoursAppBootStarted");
  const script = html.slice(start,html.indexOf("</script>",start));
  const redirects = [], loaded = [];
  const document = {documentElement:{dataset:{},classList:{remove(){}}},body:{appendChild:s=>loaded.push(s.src)},createElement:()=>({})};
  const window = {WorkHoursAccount:{getData:()=>snapshot,ready:Promise.resolve(true)},WorkHoursOnboarding:policy,addEventListener(){}};
  vm.runInNewContext(script,{window,document,location:{replace:url=>redirects.push(url)}});
  await flush();
  return {redirects,loaded};
}
test("actual HTML bootstrap refuses calculator scripts for a new or incomplete account", async () => {
  const newAccount = await boot(fresh());
  assert.deepEqual(newAccount.redirects,["settings.html"]);
  assert.deepEqual(newAccount.loaded,[]);
  const incomplete = complete(); incomplete.settings = {};
  const missing = await boot(incomplete);
  assert.deepEqual(missing.redirects,["settings.html"]);
  assert.deepEqual(missing.loaded,[]);
  const existing = await boot(complete());
  assert.deepEqual(existing.redirects,[]);
  assert.equal(existing.loaded.length,1);
  assert.match(existing.loaded[0],/^app\.js\?/);
});
function storage(initial={}) {
  const items = new Map(Object.entries(initial));
  return {getItem:k=>items.get(k)??null,setItem:(k,v)=>items.set(k,String(v)),removeItem:k=>items.delete(k)};
}
async function restore(snapshot, page) {
  const events=[],redirects=[],writes=[],nodeHandlers={};
  const localStorage=storage({"work-hours-language-v1":"en","work-hours-license-device-v1":"persistent-device-id"});
  const sessionStorage=storage({"work-hours-intro-navigation-v1":"1","work-hours-app-session-v1":"1"});
  const nodes=Object.fromEntries(["accountGate","accountSignedEmail","accountDeleteButton","accountDeletePanel","accountDeleteCode","accountDeleteConfirm","accountDeleteMessage"].map(id=>[id,{hidden:true,textContent:"",dataset:{},value:"123456",focus(){},addEventListener(type,fn){nodeHandlers[id+":"+type]=fn;}}]));
  const document={body:{dataset:{workhoursPage:page}},cookie:"",documentElement:{classList:{toggle(){},add(){}}},getElementById:id=>nodes[id]||null,querySelector:()=>null,addEventListener:(type,fn)=>{if(type==="DOMContentLoaded")nodeHandlers.ready=fn;}};
  const fetch=async (url,opts={})=>{
    const endpoint=url.split("/").pop();
    let value;
    if(endpoint==="me")value={deviceStatus:"bound",user:{email:"test@example.test"}};
    else if(endpoint==="sync"&&opts.method==="GET")value=snapshot?{exists:true,backup:snapshot,updatedAt:1}:{exists:false};
    else if(endpoint==="sync"){writes.push(JSON.parse(opts.body).backup);value={saved:true,updatedAt:2};}
    else if(endpoint==="request-delete-code")value={challengeId:"synthetic-challenge"};
    else if(endpoint==="delete-account")value={deleted:true};
    else throw Error("Unexpected request "+endpoint);
    return {ok:true,json:async()=>value};
  };
  const window={WorkHoursOnboarding:policy,WorkHoursApi:{isPackagedAndroid:()=>false,fetch},addEventListener(){},dispatchEvent:ev=>events.push(ev.type),setInterval:()=>1,setTimeout:()=>1,clearInterval(){},clearTimeout(){}};
  vm.runInNewContext(fs.readFileSync("account-client.js","utf8"),{window,document,localStorage,sessionStorage,fetch,navigator:{onLine:true},location:{replace:url=>redirects.push(url)},CustomEvent:class {constructor(type){this.type=type;}},console});
  await nodeHandlers.ready();
  await flush();
  return {window,events,redirects,writes,localStorage,sessionStorage,nodeHandlers};
}
test("real account client seeds recreated accounts without inheriting cached onboarding",async()=>{
  const run=await restore(null,"index.html");
  assert.deepEqual(run.redirects,["settings.html"]);
  assert.equal(run.events.includes("workhours:account-ready"),false);
  assert.equal(run.writes.length,1);
  assert.equal(policy.step(run.writes[0]),"language");
  assert.equal(run.localStorage.getItem("work-hours-language-v1"),"en","prior language cache was present");
});
test("real account client allows an existing complete account, but requires setup for corrupted completion",async()=>{
  const existing=await restore(complete(),"index.html");
  assert.deepEqual(existing.redirects,[]);
  assert.equal(existing.events.includes("workhours:account-ready"),true);
  const invalid=complete(); invalid.settings={};
  const incomplete=await restore(invalid,"index.html");
  assert.deepEqual(incomplete.redirects,["settings.html"]);
  assert.equal(incomplete.events.includes("workhours:account-ready"),false);
});
test("successful account deletion clears stale routing and language but preserves device identifier",async()=>{
  const run=await restore(complete(),"index.html");
  await run.nodeHandlers["accountDeleteButton:click"]();
  await run.nodeHandlers["accountDeleteConfirm:click"]();
  assert.equal(run.window.WorkHoursAccount.getData(),null);
  assert.equal(run.sessionStorage.getItem("work-hours-intro-navigation-v1"),null);
  assert.equal(run.sessionStorage.getItem("work-hours-app-session-v1"),null);
  assert.equal(run.localStorage.getItem("work-hours-language-v1"),null);
  assert.equal(run.localStorage.getItem("work-hours-license-device-v1"),"persistent-device-id");
  assert.deepEqual(run.redirects,["settings.html"]);
});
