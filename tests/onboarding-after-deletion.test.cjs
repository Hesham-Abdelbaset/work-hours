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
test("existing complete account replays the welcome tour at each launch without changing onboarding", () => {
  const data = complete(), before = JSON.stringify(data);
  assert.equal(policy.step(data),"ready");
  assert.equal(policy.entryDestination(data,"settings.html",true),"welcome.html");
  assert.equal(policy.entryDestination(data,"index.html",false),"welcome.html");
  assert.equal(policy.entryDestination(data,"welcome.html",false),null);
  assert.equal(policy.canShowIntro(data),true);
  assert.equal(policy.introExitDestination(data),"index.html?from-intro=1");
  assert.equal(policy.entryDestination(data,"index.html",false,"?from-intro=1"),null);
  assert.equal(policy.entryDestination(data,"index.html",false),"welcome.html","a genuinely new window without a session marker sees the tour");
  assert.equal(policy.entryDestination(data,"index.html",false,"",{seen:true}),null,"already running window stays in the calculator");
  assert.equal(policy.entryDestination(data,"index.html",false,"",{navigationType:"reload"}),null,"reload stays in the calculator even before a marker exists");
  assert.equal(policy.entryDestination(data,"index.html",false,"",{navigationType:"back_forward"}),null);
  assert.equal(policy.entryDestination(data,"welcome.html",false,"",{seen:true}),"index.html");
  assert.equal(policy.entryDestination(data,"settings.html",true,"",{seen:true}),"index.html?from-intro=1");
  assert.equal(policy.entryDestination(data,"index.html",false,"?weekly-review=1",{seen:true}),null);
  assert.equal(policy.entryDestination(fresh(),"index.html",false,"?from-intro=1",{seen:true}),"settings.html");
  assert.equal(policy.entryDestination(data,"index.html",false,"?weekly-review=1"),"welcome.html?weekly-review=1");
  assert.equal(policy.introExitDestination(data,"?weekly-review=1"),"index.html?from-intro=1&weekly-review=1");
  assert.equal(JSON.stringify(data),before);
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
async function restore(snapshot, page, search = "", launch = {}) {
  const events=[],redirects=[],writes=[],nodeHandlers={};
  const localStorage=storage({"work-hours-language-v1":"en","work-hours-license-device-v1":"persistent-device-id"});
  const sessionStorage=launch.storage || storage({"work-hours-intro-navigation-v1":"1","work-hours-app-session-v1":"1"});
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
  const window={WorkHoursOnboarding:policy,WorkHoursApi:{isPackagedAndroid:()=>false,fetch},performance:{getEntriesByType:()=>[{type:launch.navigationType||"navigate"}]},WorkHoursNativeMigration:launch.nativeId?{getLaunchId:()=>launch.nativeId}:undefined,addEventListener(){},dispatchEvent:ev=>events.push(ev.type),setInterval:()=>1,setTimeout:()=>1,clearInterval(){},clearTimeout(){}};
  vm.runInNewContext(fs.readFileSync("account-client.js","utf8"),{window,document,localStorage,sessionStorage,fetch,navigator:{onLine:true},location:{search,replace:url=>redirects.push(url)},CustomEvent:class {constructor(type){this.type=type;}},console});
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
test("real account client shows the startup tour, allows one-time continuation, and requires actual settings",async()=>{
  const opening=await restore(complete(),"index.html");
  assert.deepEqual(opening.redirects,["welcome.html"]);
  assert.equal(opening.events.includes("workhours:account-ready"),false);
  const tour=await restore(complete(),"welcome.html");
  assert.deepEqual(tour.redirects,[]);
  assert.equal(tour.events.includes("workhours:account-ready"),true);
  assert.equal(tour.writes.length,0);
  const existing=await restore(complete(),"index.html","?from-intro=1");
  assert.deepEqual(existing.redirects,[]);
  assert.equal(existing.events.includes("workhours:account-ready"),true);
  const invalid=complete(); invalid.settings={};
  const incomplete=await restore(invalid,"index.html");
  assert.deepEqual(incomplete.redirects,["settings.html"]);
  assert.equal(incomplete.events.includes("workhours:account-ready"),false);
});
test("successful account deletion clears stale routing and language but preserves device identifier",async()=>{
  const run=await restore(complete(),"index.html","?from-intro=1");
  await run.nodeHandlers["accountDeleteButton:click"]();
  await run.nodeHandlers["accountDeleteConfirm:click"]();
  assert.equal(run.window.WorkHoursAccount.getData(),null);
  assert.equal(run.sessionStorage.getItem("work-hours-intro-navigation-v1"),null);
  assert.equal(run.sessionStorage.getItem("work-hours-app-session-v1"),null);
  assert.equal(run.localStorage.getItem("work-hours-language-v1"),null);
  assert.equal(run.localStorage.getItem("work-hours-license-device-v1"),"persistent-device-id");
  assert.deepEqual(run.redirects,["settings.html"]);
});

async function welcomeTour(snapshot, search = "") {
  const html=fs.readFileSync("welcome.html","utf8");
  const start=html.indexOf("    (() => {\n      const start = async () => {");
  assert(start>=0,"actual welcome controller exists");
  const script=html.slice(start,html.indexOf("</script>",start));
  const redirects=[],writes=[];
  const makeNode=()=>({hidden:false,dataset:{},style:{},attrs:{},handlers:{},
    classList:{remove(){},add(){},toggle(){}},setAttribute(k,v){this.attrs[k]=v;},
    getAttribute(k){return this.attrs[k]||null;},removeAttribute(k){delete this.attrs[k];},
    addEventListener(k,v){this.handlers[k]=v;}});
  const slides=Array.from({length:5},makeNode),dots=Array.from({length:5},makeNode);
  const nodes=Object.fromEntries(["previousSlide","nextSlide","skipIntro","introNavigation","startAppButton"].map(k=>[k,makeNode()]));
  const document={querySelectorAll:s=>s===".slide"?slides:dots,getElementById:id=>nodes[id],addEventListener(){}};
  const window={WorkHoursOnboarding:policy,WorkHoursAccount:{ready:Promise.resolve(true),getData:()=>snapshot,
    async updateOnboarding(patch){writes.push(patch);Object.assign(snapshot.onboarding,patch);}},scrollTo(){},alert(){throw Error("Unexpected alert");}};
  vm.runInNewContext(script,{window,document,location:{search,replace:url=>redirects.push(url)},console});
  await flush();
  return {nodes,slides,redirects,writes};
}
test("actual welcome controller repeats five slides, skip shows developer, and ready account starts without a cloud write",async()=>{
  const data=complete(),before=JSON.stringify(data);
  const run=await welcomeTour(data,"?weekly-review=1");
  assert.deepEqual(run.redirects,[]);
  assert.equal(run.slides[0].attrs["aria-hidden"],"false");
  run.nodes.nextSlide.handlers.click();
  assert.equal(run.slides[1].attrs["aria-hidden"],"false");
  run.nodes.skipIntro.handlers.click();
  assert.equal(run.slides[4].attrs["aria-hidden"],"false");
  assert.equal(run.nodes.skipIntro.hidden,true);
  const start=run.nodes.startAppButton.handlers.click;
  await start({preventDefault(){}});
  await start({preventDefault(){}});
  assert.deepEqual(run.redirects,["index.html?from-intro=1&weekly-review=1"]);
  assert.deepEqual(run.writes,[]);
  assert.equal(JSON.stringify(data),before);
});
test("actual first-run welcome still writes completion and proceeds to required settings",async()=>{
  const data=fresh();data.onboarding.preferredLanguage="ar";
  const run=await welcomeTour(data);
  run.nodes.skipIntro.handlers.click();
  await run.nodes.startAppButton.handlers.click({preventDefault(){}});
  assert.equal(run.writes.length,1);
  assert.equal(policy.step(data),"setup");
  assert.deepEqual(run.redirects,["settings.html"]);
});

test("a running app reloads and navigates internally without re-opening its tour; a closed window opens it again",async()=>{
  const data=complete();
  const first=await restore(data,"index.html","?from-intro=1");
  assert.deepEqual(first.redirects,[]);
  const sameWindow=first.sessionStorage;
  assert.equal(sameWindow.getItem("work-hours-launch-tour-session-v1"),"window");
  assert.equal(first.localStorage.getItem("work-hours-launch-tour-session-v1"),null);
  const refresh=await restore(data,"index.html","",{storage:sameWindow,navigationType:"reload"});
  assert.deepEqual(refresh.redirects,[]);
  assert.equal(refresh.events.includes("workhours:account-ready"),true);
  assert.deepEqual(refresh.writes,[]);
  const internal=await restore(data,"index.html","?weekly-review=1",{storage:sameWindow});
  assert.deepEqual(internal.redirects,[]);
  const existingWelcome=await restore(data,"welcome.html","",{storage:sameWindow});
  assert.deepEqual(existingWelcome.redirects,["index.html"]);
  const reopened=await restore(data,"index.html");
  assert.deepEqual(reopened.redirects,["welcome.html"]);
  const reloadBeforeMarker=await restore(data,"index.html","",{navigationType:"reload"});
  assert.deepEqual(reloadBeforeMarker.redirects,[]);
  const newAccount=await restore(fresh(),"index.html","",{storage:sameWindow,navigationType:"reload"});
  assert.deepEqual(newAccount.redirects,["settings.html"]);
});
test("a recreated native activity cannot reuse a former launch tour marker",async()=>{
  const first=await restore(complete(),"index.html","?from-intro=1",{nativeId:"first-activity"});
  assert.equal(first.sessionStorage.getItem("work-hours-launch-tour-session-v1"),"android:first-activity");
  const refresh=await restore(complete(),"index.html","",{storage:first.sessionStorage,nativeId:"first-activity",navigationType:"reload"});
  assert.deepEqual(refresh.redirects,[]);
  const reopened=await restore(complete(),"index.html","",{storage:first.sessionStorage,nativeId:"second-activity"});
  assert.deepEqual(reopened.redirects,["welcome.html"]);
});
