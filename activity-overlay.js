(() => {"use strict";
const overlay=document.getElementById("workHoursActivity");if(!overlay)return;
const active=new Map();let sequence=0,bootActive=true,accountResolved=false,authenticated=false,routeReady=false,licenseReady=!document.documentElement.classList.contains("license-status-pending"),loginToken=0,hideTimer=0,startupTimer=0;
function reveal(){if(hideTimer){clearTimeout(hideTimer);hideTimer=0;}overlay.hidden=false;overlay.setAttribute("aria-hidden","false");document.documentElement.classList.add("wh-activity-active");document.body?.classList.add("wh-activity-locked");}
function conceal(){if(hideTimer)clearTimeout(hideTimer);hideTimer=window.setTimeout(()=>{if(bootActive||active.size)return;overlay.hidden=true;overlay.setAttribute("aria-hidden","true");document.documentElement.classList.remove("wh-activity-active");document.body?.classList.remove("wh-activity-locked");hideTimer=0;},180);}
function render(){if(active.size||bootActive)reveal();else conceal();}
function begin(type="sync",options={}){if(options.skipDuringBoot&&bootActive)return()=>{};const token=++sequence;active.set(token,type);render();let released=false;return()=>{if(released)return;released=true;active.delete(token);render();};}
async function run(task,type="sync"){const release=begin(type);try{return await(typeof task==="function"?task():task);}finally{release();}}
function finishBoot(){if(!bootActive)return;bootActive=false;if(startupTimer){clearTimeout(startupTimer);startupTimer=0;}for(const[token,type]of active)if(type==="boot")active.delete(token);loginToken=0;render();}
function tryFinishBoot(){if(!accountResolved)return;if(!authenticated){finishBoot();return;}const isMainApp=!document.body?.hasAttribute("data-language-first-run")&&!document.body?.hasAttribute("data-intro-guest");if(licenseReady&&(!isMainApp||routeReady))finishBoot();}
window.WorkHoursActivity={begin,run,finishBoot,isBooting:()=>bootActive,show:begin};
window.addEventListener("workhours:account-ready",()=>{});
window.addEventListener("workhours:login-complete",()=>{if(bootActive)return;bootActive=true;accountResolved=true;authenticated=true;routeReady=false;licenseReady=false;loginToken=++sequence;active.set(loginToken,"boot");render();});
window.addEventListener("workhours:route-ready",()=>{routeReady=true;if(loginToken){active.delete(loginToken);loginToken=0;}tryFinishBoot();});
window.addEventListener("workhours:license-ready",()=>{licenseReady=true;tryFinishBoot();});
window.addEventListener("beforeunload",()=>{if(!Array.from(active.values()).includes("reload"))begin("reload");});
startupTimer=window.setTimeout(()=>{if(bootActive&&!accountResolved)finishBoot();},30000);
document.addEventListener("DOMContentLoaded",()=>{const ready=window.WorkHoursAccount?.ready;if(!ready||typeof ready.then!=="function"){window.setTimeout(()=>{if(!accountResolved)finishBoot();},12000);return;}Promise.resolve(ready).then(value=>{accountResolved=true;authenticated=value===true;if(!authenticated)finishBoot();else tryFinishBoot();}).catch(()=>{accountResolved=true;authenticated=false;finishBoot();});},{once:true});
window.addEventListener("load",()=>{if(!bootActive&&startupTimer)clearTimeout(startupTimer);},{once:true});
})();

