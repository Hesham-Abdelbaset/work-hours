(() => {"use strict";
const overlay=document.getElementById("workHoursActivity");if(!overlay)return;
const active=new Map();let sequence=0,bootActive=true,accountResolved=false,authenticated=false,routeReady=false,licenseReady=!document.documentElement.classList.contains("license-status-pending"),loginToken=0,hideTimer=0,startupTimer=0,cycleFailed=false;
const COMPLETION_HOLD_MS=420,DISMISS_HOLD_MS=180;
function reveal(){
  if(hideTimer){clearTimeout(hideTimer);hideTimer=0;}
  overlay.dataset.activityState="loading";
  overlay.hidden=false;overlay.setAttribute("aria-hidden","false");
  document.documentElement.classList.add("wh-activity-active");document.body?.classList.add("wh-activity-locked");
}
function conceal(){
  if(hideTimer||overlay.hidden)return;
  // All outstanding work is done. Keep the same overlay briefly to show the
  // check; dismiss without a check when the cycle reports an explicit failure.
  overlay.dataset.activityState=cycleFailed?"loading":"complete";
  hideTimer=window.setTimeout(()=>{
    hideTimer=0;if(bootActive||active.size)return;
    overlay.hidden=true;overlay.dataset.activityState="idle";overlay.setAttribute("aria-hidden","true");
    document.documentElement.classList.remove("wh-activity-active");document.body?.classList.remove("wh-activity-locked");
  },cycleFailed?DISMISS_HOLD_MS:COMPLETION_HOLD_MS);
}
function render(){if(active.size||bootActive)reveal();else conceal();}
function begin(type="sync",options={}){
  if(options.skipDuringBoot&&bootActive)return()=>{};
  if(!bootActive&&!active.size)cycleFailed=false;
  const token=++sequence;active.set(token,type);render();let released=false;
  return(success=true)=>{if(released)return;released=true;if(!active.delete(token))return;if(success===false)cycleFailed=true;render();};
}
async function run(task,type="sync"){
  const release=begin(type);
  try{return await(typeof task==="function"?task():task);}
  catch(error){release(false);throw error;}
  finally{release();}
}
function finishBoot(success=true){if(!bootActive)return;if(success===false)cycleFailed=true;bootActive=false;if(startupTimer){clearTimeout(startupTimer);startupTimer=0;}for(const[token,type]of active)if(type==="boot")active.delete(token);loginToken=0;render();}
function tryFinishBoot(){if(!accountResolved)return;if(!authenticated){finishBoot();return;}const isMainApp=!document.body?.hasAttribute("data-language-first-run")&&!document.body?.hasAttribute("data-intro-guest");if(licenseReady&&(!isMainApp||routeReady))finishBoot();}
window.WorkHoursActivity={begin,run,finishBoot,isBooting:()=>bootActive,show:begin};
window.addEventListener("workhours:account-ready",()=>{});
window.addEventListener("workhours:login-complete",()=>{if(bootActive)return;if(!active.size)cycleFailed=false;bootActive=true;accountResolved=true;authenticated=true;routeReady=false;licenseReady=false;loginToken=++sequence;active.set(loginToken,"boot");render();});
window.addEventListener("workhours:route-ready",()=>{routeReady=true;if(loginToken){active.delete(loginToken);loginToken=0;}tryFinishBoot();});
window.addEventListener("workhours:license-ready",()=>{licenseReady=true;tryFinishBoot();});
window.addEventListener("beforeunload",()=>{if(!Array.from(active.values()).includes("reload"))begin("reload");});
startupTimer=window.setTimeout(()=>{if(bootActive&&!accountResolved)finishBoot(false);},30000);
document.addEventListener("DOMContentLoaded",()=>{const ready=window.WorkHoursAccount?.ready;if(!ready||typeof ready.then!=="function"){window.setTimeout(()=>{if(!accountResolved)finishBoot(false);},12000);return;}Promise.resolve(ready).then(value=>{accountResolved=true;authenticated=value===true;if(!authenticated)finishBoot();else tryFinishBoot();}).catch(()=>{accountResolved=true;authenticated=false;finishBoot(false);});},{once:true});
window.addEventListener("load",()=>{if(!bootActive&&startupTimer)clearTimeout(startupTimer);},{once:true});
})();

