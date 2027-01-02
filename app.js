const $ = id => document.getElementById(id);
const tr = (key, fallback) => window.WorkHoursI18n?.translate?.(key, fallback) ?? fallback;
const trFormat = (key, fallback, values) => Object.entries(values).reduce((value,[name,item]) => value.replaceAll('{'+name+'}',String(item)),tr(key,fallback));
const DEFAULT_SETTINGS = {normalHours:8, overtimeMultiplier:1, rateMode:"monthly", currency:"AED", weeklyRestDays:[], monthlyRates:{}, monthlyOvertimeSettlements:{}};
const cloudBootstrap = window.WorkHoursAccount?.getData?.();
if (!cloudBootstrap || window.WorkHoursOnboarding?.step(cloudBootstrap) !== "ready") throw new Error("لم تكتمل الإعدادات الأولية للحساب.");
let records = Array.isArray(cloudBootstrap.records) ? cloudBootstrap.records : [];
const savedSettings = cloudBootstrap.settings && typeof cloudBootstrap.settings === "object" ? cloudBootstrap.settings : {};
let settings = {...DEFAULT_SETTINGS, ...savedSettings};
window.WorkHoursActivity?.setStage?.("calculator");
// Replace the former untouched default (1.5) with 1, while preserving custom values.
if (savedSettings.overtimeMultiplier === undefined || savedSettings.overtimeMultiplier === 1.5) settings.overtimeMultiplier = 1;
// New calculations use monthly salary; existing records retain their saved hourly rate.
settings.rateMode = "monthly";
settings.monthlyRates = settings.monthlyRates || {};
settings.monthlyOvertimeSettlements = settings.monthlyOvertimeSettlements || {};
let currentCalc = null;
let isEditingRecord = false;
let editingOriginalRate = null;
let editingOriginalMultiplier = null;
// One action at a time, including keyboard submits and synthetic repeated events.
let calculatorAction="idle";
let calculatorLockedControls=[];
function setSaveButtonState(state){
  const button=$("saveBtn"),label=$("saveBtnLabel");
  const key=state==="saving"?"calc.save.saving":state==="saved"?"calc.save.success":isEditingRecord?"calc.save.edit":"calc.save";
  const fallback=state==="saving"?"جارٍ الحفظ...":state==="saved"?"تم حفظ اليوم بنجاح":isEditingRecord?"حفظ التعديلات":"حفظ سجل اليوم";
  button.dataset.saveState=state;
  label.dataset.i18n=key;
  label.textContent=tr(key,fallback);
  if(state==="saving")button.setAttribute("aria-busy","true");else button.removeAttribute("aria-busy");
}
function beginCalculatorAction(action){
  if(calculatorAction!=="idle")return false;
  calculatorAction=action;
  calculatorLockedControls=[...$("workForm").querySelectorAll("input,select,textarea,button")].filter(control=>!control.disabled);
  calculatorLockedControls.forEach(control=>{control.disabled=true;});
  if(action==="calculating")$("calculateBtn").setAttribute("aria-busy","true");
  if(action==="saving")setSaveButtonState("saving");
  return true;
}
function finishCalculatorAction(){
  calculatorLockedControls.forEach(control=>{control.disabled=false;});
  calculatorLockedControls=[];
  calculatorAction="idle";
  $("calculateBtn").removeAttribute("aria-busy");
  setSaveButtonState("idle");
}
function notifySaveSuccess(){
  // Only the native Android app receives haptic feedback. A missing plugin or
  // disabled system haptics does not block or change the successful save.
  try{
    if(window.Capacitor?.isNativePlatform?.()!==true||window.Capacitor?.getPlatform?.()!=="android")return;
    const feedback=window.Capacitor.Plugins?.WorkHoursFeedback;
    if(typeof feedback?.saved==="function")Promise.resolve(feedback.saved()).catch(()=>{});
  }catch(_){}
}
// Native advertising is optional: web and older APKs keep their existing workflow.
function getNativeAds(){
  try{
    if(window.Capacitor?.isNativePlatform?.()===true&&window.Capacitor?.getPlatform?.()==="android")
      return window.Capacitor.Plugins?.WorkHoursAds;
  }catch(_){}
  return null;
}
// Android uses native AdViews, not HTML ad iframes. Only a completely visible
// History slot may renew its short native geometry lease. A moving, clipped or
// covered slot never exposes an ad, and leaving History revokes the lease.
let bannerRevision=Date.now(), bannerSent=false, bannerQuietUntil=0, bannerSignature="";
let bannerTouching=false, bannerPrinting=false, bannerTimer=null;
const bannerRev=()=>bannerRevision=Math.max(Date.now(),bannerRevision+1);
function hideHistoryBanner(force=false){
  if(!bannerSent&&!force)return;
  bannerSent=false;
  try{
    const ads=getNativeAds();
    if(typeof ads?.hideHistoryBanner==="function")Promise.resolve(ads.hideHistoryBanner({revision:bannerRev()})).catch(()=>{});
  }catch(_){}
}
function bannerLayoutChanged(){
  bannerQuietUntil=performance.now()+180;
  bannerSignature="";
  hideHistoryBanner();
}
function visibleHistoryBanner(){
  if(document.visibilityState!=="visible"||bannerTouching||bannerPrinting||window.matchMedia("print").matches)return null;
  const history=$("history"),scroll=$("appScrollRegion");
  if(!history?.classList.contains("active")||!scroll||!$("accountGate")?.hidden)return null;
  if($("monthPickerDialog")&&!$("monthPickerDialog").hidden)return null;
  if(scroll.dataset.scrollLocked==="true")return null;
  const vv=window.visualViewport;
  if(vv&&(Math.abs(vv.scale-1)>.01||Math.abs(vv.offsetLeft)>.5||Math.abs(vv.offsetTop)>.5||Math.abs(vv.height-innerHeight)>8))return null;
  const clip=scroll.getBoundingClientRect();
  const bounds={left:Math.max(0,clip.left)+2,top:Math.max(0,clip.top)+2,right:Math.min(innerWidth,clip.right)-2,bottom:Math.min(innerHeight,clip.bottom)-2};
  const back=$("historyBackToTop");
  const backRect=back?.classList.contains("is-visible")?back.getBoundingClientRect():null;
  const candidates=[];
  for(const slot of history.querySelectorAll(":scope > .wh-ad-banner")){
    const mount=slot.querySelector("[data-ad-mount]");
    if(!mount)continue;
    const r=mount.getBoundingClientRect();
    // Leave a small inset and require the full creative area within the scroll viewport.
    const x=Math.ceil(r.left)+2,y=Math.ceil(r.top)+2,right=Math.floor(r.right)-2,bottom=Math.floor(r.bottom)-2;
    if(x<bounds.left||y<bounds.top||right>bounds.right||bottom>bounds.bottom||right-x<120||bottom-y<32)continue;
    if(backRect&&x<backRect.right&&right>backRect.left&&y<backRect.bottom&&bottom>backRect.top)continue;
    // Native content must not cover a dialog, header, floating control, toast or other web element.
    const points=[[x+1,y+1],[right-1,y+1],[x+1,bottom-1],[right-1,bottom-1],[(x+right)/2,(y+bottom)/2]];
    if(points.some(([px,py])=>!mount.contains(document.elementFromPoint(px,py))))continue;
    candidates.push({placement:slot.dataset.adPlacement,x,y,width:right-x,height:bottom-y,viewportWidth:innerWidth,viewportHeight:innerHeight});
  }
  // At most one creative in the viewport: choose the slot nearest its centre.
  candidates.sort((a,b)=>Math.abs(a.y+a.height/2-(bounds.top+bounds.bottom)/2)-Math.abs(b.y+b.height/2-(bounds.top+bounds.bottom)/2));
  return candidates[0]||null;
}
function refreshHistoryBanner(){
  const ads=getNativeAds();
  if(typeof ads?.syncHistoryBanner!=="function")return;
  const candidate=visibleHistoryBanner();
  if(!candidate){hideHistoryBanner();bannerSignature="";return;}
  const signature=[candidate.placement,candidate.x,candidate.y,candidate.width,candidate.height,candidate.viewportWidth,candidate.viewportHeight].join(":");
  if(signature!==bannerSignature){
    bannerSignature=signature;
    bannerQuietUntil=performance.now()+180;
    hideHistoryBanner();return;
  }
  if(performance.now()<bannerQuietUntil)return;
  bannerSent=true;
  try{Promise.resolve(ads.syncHistoryBanner({...candidate,revision:bannerRev()})).catch(()=>{});}
  catch(_){hideHistoryBanner();}
}
function startHistoryBanners(){
  const ads=getNativeAds();
  if(bannerTimer!==null||typeof ads?.syncHistoryBanner!=="function")return;
  const scroll=$("appScrollRegion");
  scroll?.addEventListener("scroll",bannerLayoutChanged,{passive:true});
  window.addEventListener("resize",bannerLayoutChanged,{passive:true});
  window.visualViewport?.addEventListener("resize",bannerLayoutChanged,{passive:true});
  window.visualViewport?.addEventListener("scroll",bannerLayoutChanged,{passive:true});
  document.addEventListener("pointerdown",()=>{bannerTouching=true;hideHistoryBanner();},{passive:true,capture:true});
  for(const event of ["pointerup","pointercancel"])window.addEventListener(event,()=>{bannerTouching=false;bannerLayoutChanged();},{passive:true,capture:true});
  window.addEventListener("blur",()=>{bannerTouching=false;bannerLayoutChanged();});
  window.addEventListener("focus",bannerLayoutChanged);
  document.addEventListener("visibilitychange",bannerLayoutChanged);
  window.addEventListener("pagehide",()=>{hideHistoryBanner(true);});
  window.addEventListener("beforeprint",()=>{bannerPrinting=true;hideHistoryBanner(true);});
  window.addEventListener("afterprint",()=>{bannerPrinting=false;bannerLayoutChanged();});
  bannerTimer=setInterval(refreshHistoryBanner,250);
}
function applyAdsPrivacyStatus(status){
  const entry=$("adsPrivacyEntry");
  if(entry)entry.hidden=status?.required!==true;
}
function refreshAdsPrivacyStatus(){
  try{const ads=getNativeAds();if(ads?.getPrivacyStatus)Promise.resolve(ads.getPrivacyStatus()).then(applyAdsPrivacyStatus).catch(()=>{});}catch(_){}
}
function prepareNativeAds(){
  try{
    const ads=getNativeAds();
    if(!ads)return;
    if(ads.addListener)Promise.resolve(ads.addListener("privacyStatusChanged",applyAdsPrivacyStatus)).catch(()=>{});
    if(ads.prepare)Promise.resolve(ads.prepare()).then(applyAdsPrivacyStatus).catch(()=>{});
    startHistoryBanners();
  }catch(_){}
}
function notifyCompletedSaveAd(){
  // No ad before confirmation, no ad if the user has already left the calculator.
  if(document.visibilityState!=="visible"||!$("home")?.classList.contains("active"))return;
  try{const ads=getNativeAds();if(ads?.afterSave)Promise.resolve(ads.afterSave()).catch(()=>{});}catch(_){}
}
$("adsPrivacyButton")?.addEventListener("click",async()=>{
  try{const ads=getNativeAds();if(ads?.showPrivacyOptions)applyAdsPrivacyStatus(await ads.showPrivacyOptions());}
  catch(_){}
});
function updateCalculatorSettlement(result){
  const hasOvertime=result.overtimeMinutes>0;
  const hasCarry=result.carryOvertimeMinutes>0;
  const settlement=$("overtimeSettlement");
  const hasNotes=Boolean($("settlementNotes").value.trim());
  settlement.hidden=!hasOvertime&&!hasNotes;
  $("settlementControls").hidden=!hasOvertime;
  $("carryOvertimeRow").hidden=!hasCarry;
  if(hasCarry)settlement.open=true;
  if(settlement.hidden)settlement.open=false;
}


function licenseCanWrite(){
  return Boolean(window.WorkHoursLicense && window.WorkHoursLicense.canWrite());
}

function showToast(message,type){
  const region=$("toastRegion");
  if(!region){console.warn(message);return;}
  const text=String(message||"");
  const kind=["success","error","warning"].includes(type)?type:"warning";
  const item=document.createElement("div");
  item.className="app-toast app-toast-"+kind;
  item.setAttribute("role",kind==="error"?"alert":"status");
  const icon=document.createElement("span");
  icon.className="app-toast-icon";
  icon.setAttribute("aria-hidden","true");
  icon.innerHTML=kind==="success"?'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.5 4.5L19 7"/></svg>':kind==="error"?'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5m0 3h.01"/><circle cx="12" cy="12" r="9"/></svg>':'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></svg>';
  const copy=document.createElement("span");
  copy.className="app-toast-message";
  copy.textContent=text;
  const close=document.createElement("button");
  close.type="button";close.className="app-toast-close";close.setAttribute("aria-label","إغلاق الإشعار");close.textContent=String.fromCharCode(0x00D7);
  close.addEventListener("click",()=>dismissToast(item));
  item.append(icon,copy,close);region.appendChild(item);
  requestAnimationFrame(()=>item.classList.add("is-visible"));
  const duration=kind==="error"?6000:4800;
  item._toastTimer=setTimeout(()=>dismissToast(item),duration);
}
function dismissToast(item){
  if(!item||item.classList.contains("is-leaving"))return;
  clearTimeout(item._toastTimer);item.classList.remove("is-visible");item.classList.add("is-leaving");
  setTimeout(()=>item.remove(),240);
}
function watchValidationMessages(){
  const node=$("validation");if(!node)return;
  let last="";
  const observer=new MutationObserver(()=>{
    const message=node.textContent.trim();
    if(!message){last="";return;}
    if(message===last)return;
    last=message;node.textContent="";
    const kind="warning";
    showToast(message,kind);
  });
  observer.observe(node,{childList:true,subtree:true,characterData:true});
}
watchValidationMessages();

function requireWriteAccess(){
  if (licenseCanWrite()) return true;
  const state = window.WorkHoursLicense?.getState?.();
  $("validation").textContent = state === "pending"
    ? "جارٍ التحقق من الترخيص. حاول مرة أخرى بعد لحظات."
    : state === "verification_required"
      ? "انتهت مهلة التحقق الأسبوعي. اتصل بالإنترنت للتحقق من الترخيص قبل إضافة السجلات أو تعديلها. سجلاتك الحالية تظل متاحة."
      : state === "error"
        ? "تعذر التحقق من الترخيص. اتصل بالإنترنت ثم أعد المحاولة. سجلاتك الحالية تظل متاحة."
        : "انتهت التجربة المجانية. يمكنك عرض سجلاتك وتصديرها، لكن الإضافة والتعديل والحذف تتطلب ترخيصًا.";
  $("validation").style.color = "#b45309";
  return false;
}
function persist(options={},targetRecords=records){ return window.WorkHoursAccount.saveData({records:targetRecords,settings},options); }
function saveSettings(){ return window.WorkHoursAccount.saveData({records,settings}); }
window.WorkHoursBackup = {
  // Account snapshots are saved immediately through WorkHoursAccount.saveData.
  // The legacy lifetime-only backup endpoint is no longer used for app data.
  async sync(){ return false; },
  async offerRestore(){ return false; }
};
function todayISO(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`}
function minutesToTime(mins){const h=Math.floor(mins/60),m=mins%60;return `${h}:${String(m).padStart(2,"0")}`}
function recordClockLabel(value){
  const match=String(value||"").match(/^(\d{1,2}):(\d{2})$/);
  if(!match)return escapeHtml(value);
  const hour=Number(match[1]),minute=Number(match[2]);
  if(hour>23||minute>59)return escapeHtml(value);
  const period=tr(hour<12?"runtime.time.am":"runtime.time.pm",hour<12?"صباحًا":"مساءً");
  const twelve=hour%12||12;
  return String(twelve).padStart(2,"0")+":"+String(minute).padStart(2,"0")+" "+period;
}
function recordHoursLabel(minutes){
  const hours=Math.max(0,Number(minutes)||0)/60;
  const value=Number.isInteger(hours)?String(hours):String(Number(hours.toFixed(2)));
  return '<strong>'+value+'</strong><span>ساعات العمل</span>';
}
function money(n){try{return new Intl.NumberFormat("en-US",{style:"currency",currency:settings.currency||"AED"}).format(Number(n||0))}catch{return Number(n||0).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}}
function moneyAmount(n){return Number(n||0).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}
function recordOvertimeMultiplier(record){
  const minutes=Number(record.overtimeMinutes)||0;
  if(minutes<=0)return 0;
  const saved=Number(record.overtimeMultiplier);
  if(Number.isFinite(saved)&&saved>=1)return saved;
  const rate=Number(record.rate)||0,pay=Number(record.overtimePay)||0;
  if(rate>0&&pay>=0){const inferred=pay/((minutes/60)*rate);if(Number.isFinite(inferred)&&inferred>=1)return inferred;}
  return Number(settings.overtimeMultiplier)||1;
}
function overtimeMultiplierLabel(value){
  const n=Number(value)||0;
  if(n<=0)return tr("runtime.overtime.none","0× (لا توجد ساعات إضافية)");
  const formatted=Number.isInteger(n)?String(n):String(Number(n.toFixed(2)));
  const meaning=Math.abs(n-1)<0.000001?tr("runtime.rate.hour","سعر ساعة"):Math.abs(n-1.5)<0.000001?tr("runtime.rate.half","بسعر ساعة ونصف"):Math.abs(n-2)<0.000001?tr("runtime.rate.double","بسعر ساعتين"):trFormat("runtime.overtime.multiplier","مضاعف {value} من سعر الساعة",{value:formatted});
  return `${formatted}× (${meaning})`;
}
function getWeeklyRestDays(){
  return Array.isArray(settings.weeklyRestDays)
    ? [...new Set(settings.weeklyRestDays.map(Number).filter(day=>Number.isInteger(day)&&day>=0&&day<=6))]
    : [];
}
function isWeeklyRestDate(value){
  const date=normalizeRecordDate(value);
  if(!date)return false;
  return getWeeklyRestDays().includes(new Date(date+"T00:00:00Z").getUTCDay());
}
function getWeeklyRestDates(start,end){
  const restDays=getWeeklyRestDays(),today=todayISO();
  const effectiveEnd=end&&end>today?today:end;
  if(!start||!effectiveEnd||start>effectiveEnd||!restDays.length)return [];
  const dates=[],cursor=new Date(start+"T00:00:00Z"),last=new Date(effectiveEnd+"T00:00:00Z");
  while(cursor<=last){
    if(restDays.includes(cursor.getUTCDay()))dates.push(cursor.toISOString().slice(0,10));
    cursor.setUTCDate(cursor.getUTCDate()+1);
  }
  return dates;
}
function getWeeklyRestRate(date){
  const key=monthKey(date),saved=settings.monthlyRates[key]||{};
  const normalHours=Math.max(0,Number(settings.normalHours)||0);
  const salary=Number(saved.salary),monthDays=daysInMonth(key);
  let rate=Number.isFinite(salary)&&salary>=0&&monthDays>0&&normalHours>0
    ? salary/(monthDays*normalHours)
    : Number(saved.hourlyRate);
  if(!Number.isFinite(rate)){
    const monthRecord=records.find(record=>monthKey(normalizeRecordDate(record.date))===key&&Number.isFinite(Number(record.rate)));
    rate=monthRecord?Number(monthRecord.rate):0;
  }
  return Number.isFinite(rate)?rate:0;
}
function getWeeklyRestSummary(start,end,selectedRecords=records){
  const normalHours=Math.max(0,Number(settings.normalHours)||0);
  const dates=getWeeklyRestDates(start,end);
  const minutes=dates.length*Math.round(normalHours*60);
  const amount=dates.reduce((sum,date)=>sum+normalHours*getWeeklyRestRate(date),0);
  return {days:dates.length,minutes,amount};
}
function updateCurrencyLabels(){document.querySelectorAll("[data-currency-code]").forEach(el=>el.textContent=settings.currency||"AED")}
function populateCurrencyOptions(){
  const select=$("currency");if(!select)return;
  try{Intl.supportedValuesOf("currency").forEach(code=>{if(![...select.options].some(option=>option.value===code)){const option=document.createElement("option");option.value=code;option.textContent=code;select.appendChild(option);}})}catch{}
  const saved=settings.currency||"AED";if(saved&&! [...select.options].some(option=>option.value===saved)){const option=document.createElement("option");option.value=saved;option.textContent=saved;select.appendChild(option);}
}
function timeToMinutes(v){return window.WorkHoursCore.timeToMinutes(v)}
function monthKey(date){return String(date).slice(0,7)}
function normalizeRecordDate(value){
  const raw=String(value??"").trim();
  if(!raw)return "";
  let match=raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  let year,month,day;
  if(match){
    year=Number(match[1]);month=Number(match[2]);day=Number(match[3]);
  }else{
    match=raw.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
    if(!match)return "";
    day=Number(match[1]);month=Number(match[2]);year=Number(match[3]);
  }
  const date=new Date(Date.UTC(year,month-1,day));
  if(date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return "";
  return `${year}-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")}`;
}
function daysInMonth(key){const [year,month]=key.split("-").map(Number);return new Date(year,month,0).getDate()}
function monthLabel(key){const [year,month]=key.split("-").map(Number);return new Intl.DateTimeFormat(window.WorkHoursI18n?.getLanguage?.() || "ar",{month:"long",year:"numeric"}).format(new Date(year,month-1,1))}
function addMonthKey(key,offset){
  const [year,month]=String(key).split("-").map(Number);
  const date=new Date(Date.UTC(year,month-1+offset,1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth()+1).padStart(2,"0")}`;
}
function workCycleKey(value){
  const normalized=normalizeRecordDate(value);
  if(!normalized)return "";
  const [year,month,day]=normalized.split("-").map(Number);
  const calendarKey=`${year}-${String(month).padStart(2,"0")}`;
  return day>=21?calendarKey:addMonthKey(calendarKey,-1);
}
function workCycleBounds(key){
  return {start:`${key}-21`,end:`${addMonthKey(key,1)}-20`};
}
function formatReportDate(value){
  return new Intl.DateTimeFormat(window.WorkHoursI18n?.getLanguage?.() || "ar",{day:"numeric",month:"long",year:"numeric"}).format(new Date(value+"T12:00:00"));
}
function getCycleCarryIn(targetKey){
  const sourceKey=addMonthKey(targetKey,-1);
  const sourceRecords=records.filter(record=>workCycleKey(record.date)===sourceKey);
  const entries=sourceRecords.map(record=>{
    const minutes=Math.max(0,Number(record.carryOvertimeMinutes)||0);
    const amount=minutes/60*(Number(record.rate)||0)*recordOvertimeMultiplier(record);
    return {date:normalizeRecordDate(record.date),minutes,amount};
  }).filter(entry=>entry.minutes>0);
  return {sourceKey,entries,minutes:entries.reduce((sum,entry)=>sum+entry.minutes,0),amount:entries.reduce((sum,entry)=>sum+entry.amount,0)};
}


const REMINDER_TOKEN_KEY = "work-hours-reminder-device-token-v1";
const WEEKDAY_NAMES = ["الأحد","الإثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت"];
function validReminderTime(value){
  return typeof value==="string"&&/^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}
function validWeeklyReminderTime(value){return validReminderTime(value)&&value>="09:00";}
function getReminderSettings(){
  const saved=settings.reminder||{};
  const isLegacyWeekly=!settings.weeklyReview;
  const candidate=validReminderTime(saved.time)?saved.time:"10:00";
  const days=Array.isArray(saved.days)?[...new Set(saved.days.map(Number).filter(day=>Number.isInteger(day)&&day>=0&&day<=6))]:[];
  return {enabled:isLegacyWeekly?false:Boolean(saved.enabled)&&days.length>0,time:candidate,days:isLegacyWeekly?[]:days};
}
function getWeeklyReviewSettings(){
  const saved=settings.weeklyReview||(settings.reminder||{});
  const candidate=validWeeklyReminderTime(saved.time)?saved.time:"10:00";
  const days=getWeeklyRestDays();
  return {enabled:true,time:candidate,days};
}
function fillReminderSettings(){
  const reminder=getReminderSettings();
  $("reminderEnabled").checked=reminder.enabled;
  $("reminderTime").value=reminder.time;
  document.querySelectorAll("[data-reminder-day]").forEach(input=>{input.checked=reminder.days.includes(Number(input.dataset.reminderDay));});
  $("reminderOptions").classList.toggle("is-disabled",!reminder.enabled);
  updateReminderPermissionStatus();
}
function reminderTimezone(){try{return Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC";}catch{return "UTC";}}
function getReminderToken(){
  let token=localStorage.getItem(REMINDER_TOKEN_KEY);
  if(!token){const bytes=crypto.getRandomValues(new Uint8Array(32));token=Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");localStorage.setItem(REMINDER_TOKEN_KEY,token);}
  return token;
}
function reminderPayload(){
  const reminder=getReminderSettings(),weekly=getWeeklyReviewSettings();
  return {enabled:reminder.enabled,time:reminder.time,days:reminder.days,weeklyReviewEnabled:weekly.enabled,weeklyReviewTime:weekly.time,weeklyRestDays:weekly.days,timezone:reminderTimezone(),language:window.WorkHoursI18n?.getLanguage?.()||"ar"};
}
async function reminderApi(action,body,token){
  const response=await fetch("/api/reminders/"+action,{
    method:action==="config"?"GET":"POST",
    headers:action==="config"?{}:{"Content-Type":"application/json","Authorization":"Bearer "+(token||getReminderToken())},
    body:action==="config"?undefined:JSON.stringify(body||{}),
    cache:"no-store"
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error||"تعذر الاتصال بخدمة الإشعارات.");
  return result;
}
function base64UrlToBytes(value){
  const normalized=value.replace(/-/g,"+").replace(/_/g,"/");
  const raw=atob(normalized+"=".repeat((4-normalized.length%4)%4));
  return Uint8Array.from(raw,char=>char.charCodeAt(0));
}
async function getPushRegistration(){
  if(!("serviceWorker" in navigator)||!("PushManager" in window))throw new Error("هذا المتصفح لا يدعم إشعارات الويب في الخلفية.");
  await navigator.serviceWorker.register("./sw.js");
  return navigator.serviceWorker.ready;
}
async function syncPushSubscription(subscription){
  const token=getReminderToken();
  const payload=reminderPayload();
  const result=await reminderApi("subscribe",{
    token,subscription:subscription.toJSON(),...payload,
  },token);
  return result;
}
document.addEventListener("workhours:language-changed",async()=>{
  try {
    if(!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window)||Notification.permission!=="granted") return;
    const registration=await getPushRegistration();
    const subscription=await registration.pushManager.getSubscription();
    if(subscription) await syncPushSubscription(subscription);
  } catch(error) { console.warn("Unable to sync reminder language preference",error); }
});
async function updateReminderPermissionStatus(){
  const status=$("reminderPermissionStatus"),button=$("enableReminderNotifications");
  if(!status||!button)return;
  if(!("Notification" in window)){status.textContent="هذا المتصفح لا يدعم إشعارات الهاتف.";button.disabled=true;button.textContent="غير مدعوم";return;}
  if(Notification.permission==="denied"){status.textContent="الإشعارات محظورة. اسمح بها من إعدادات الموقع في المتصفح.";button.disabled=true;button.textContent="الإشعارات محظورة";return;}
  if(Notification.permission!=="granted"){status.textContent="اسمح بالإشعارات لربط هاتفك بخدمة إشعارات الهاتف.";button.disabled=false;button.textContent="السماح بالإشعارات";return;}
  try{
    const registration=await getPushRegistration();
    const subscription=await registration.pushManager.getSubscription();
    if(subscription){
      status.textContent="إشعارات الهاتف مرتبطة بهذا الجهاز وجاهزة للاستقبال.";
      button.disabled=false;button.textContent="تحديث ربط الإشعارات";
    }else{
      status.textContent="تم السماح بالإشعارات، لكن هذا الجهاز غير مرتبط بخدمة إشعارات الهاتف.";
      button.disabled=false;button.textContent="تفعيل إشعارات الهاتف";
    }
  }catch(error){
    status.textContent=error.message||"تعذر التحقق من دعم الإشعارات.";
    button.disabled=true;button.textContent="غير متاح";
  }
}
$("reminderEnabled").addEventListener("change",()=>{$("reminderOptions").classList.toggle("is-disabled",!$("reminderEnabled").checked);});

$("testReminderNotification").addEventListener("click",async()=>{
  const button=$("testReminderNotification");
  if(button.disabled)return;
  button.disabled=true;
  const originalText=button.textContent;
  button.textContent="جارٍ إرسال الاختبار...";
  try{
    if(!("Notification" in window)||Notification.permission!=="granted")throw new Error("اسمح بإشعارات المتصفح واربط الهاتف أولًا.");
    const registration=await getPushRegistration();
    const subscription=await registration.pushManager.getSubscription();
    if(!subscription)throw new Error("اربط إشعارات الهاتف أولًا من الزر الموجود أعلاه.");
    const token=getReminderToken();
    await syncPushSubscription(subscription);
    await reminderApi("test",{},token);
    showToast("تم قبول الإشعار التجريبي للإرسال. تحقق من ظهور التنبيه على جهازك.","success");
  }catch(error){
    showToast(error.message||"تعذر إرسال الإشعار التجريبي.","error");
  }finally{
    button.disabled=false;
    button.textContent=originalText;
  }
});

$("enableReminderNotifications").addEventListener("click",async()=>{
  const button=$("enableReminderNotifications");
  if(button.disabled)return;
  button.disabled=true;
  const originalText=button.textContent;
  button.textContent="جارٍ التنفيذ...";
  try{
    const registration=await getPushRegistration();
    let subscription=await registration.pushManager.getSubscription();
    if(subscription){
      await syncPushSubscription(subscription);
      showToast("تم تحديث ربط إشعارات الهاتف بنجاح.","success");
    }else{
      if(!("Notification" in window))throw new Error("هذا المتصفح لا يدعم إشعارات الهاتف.");
      let permission=Notification.permission;
      if(permission!=="granted")permission=await Notification.requestPermission();
      if(permission!=="granted")throw new Error(permission==="denied"?"تم حظر الإشعارات. اسمح بها من إعدادات الموقع في المتصفح.":"لم يتم السماح بالإشعارات.");
      const config=await reminderApi("config");
      if(!config.configured||!config.publicKey)throw new Error("خدمة الإشعارات غير مهيأة على الخادم حاليًا.");
      subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:base64UrlToBytes(config.publicKey)});
      await syncPushSubscription(subscription);
      showToast("تم تفعيل إشعارات الهاتف وربط الجهاز بنجاح.","success");
    }
  }catch(error){
    showToast(error.message||"تعذر تحديث حالة إشعارات الهاتف.","error");
  }finally{
    button.disabled=false;
    button.textContent=originalText;
    await updateReminderPermissionStatus();
  }
});
async function saveReminderSchedules(){
  if(!requireWriteAccess())return;
  const normal={enabled:$("reminderEnabled").checked,time:$("reminderTime").value||"10:00",days:[...document.querySelectorAll("[data-reminder-day]:checked")].map(input=>Number(input.dataset.reminderDay))};
  if(normal.enabled&&!normal.days.length){
    showToast("اختر يومًا واحدًا على الأقل للتنبيه العادي.","error");return;
  }
  settings={...settings,reminder:normal};
  $("reminderOptions").classList.toggle("is-disabled",!normal.enabled);
  try{
    await saveSettings();
    const token=localStorage.getItem(REMINDER_TOKEN_KEY);
    if(token&&"serviceWorker" in navigator){
      const registration=await getPushRegistration(),subscription=await registration.pushManager.getSubscription();
      if(subscription)await reminderApi("settings",reminderPayload(),token);
      else if(normal.enabled)throw new Error("تم حفظ الإعدادات على هذا الجهاز، لكن يجب ربط الهاتف مرة واحدة عبر قسم إشعارات الهاتف.");
    }else if(normal.enabled)throw new Error("تم حفظ الإعدادات محليًا، لكن يجب ربط الهاتف مرة واحدة عبر قسم إشعارات الهاتف.");
    showToast("تم حفظ إعدادات التنبيهات العادية.","success");
  }catch(error){showToast(error.message||"تعذر حفظ إعدادات الحساب أو تحديث خدمة الإشعارات.","warning");}
}
$("saveReminderSettings").addEventListener("click",saveReminderSchedules);
let reminderTimezoneLastSynced="";
let reminderTimezoneSyncInProgress=false;
async function initializeReminderPush(){
  if(!("Notification" in window)||Notification.permission!=="granted"||reminderTimezoneSyncInProgress)return;
  const currentTimezone=reminderTimezone();
  if(reminderTimezoneLastSynced===currentTimezone)return;
  reminderTimezoneSyncInProgress=true;
  try{
    const registration=await getPushRegistration();
    const subscription=await registration.pushManager.getSubscription();
    if(subscription){
      const token=localStorage.getItem(REMINDER_TOKEN_KEY);
      if(token){
        await reminderApi("settings",reminderPayload(),token);

      }else{
        await syncPushSubscription(subscription);
      }
      reminderTimezoneLastSynced=currentTimezone;
    }
  }catch(error){console.warn("Reminder timezone sync:",error);}
  finally{reminderTimezoneSyncInProgress=false;}
  updateReminderPermissionStatus();
}
if("Notification" in window)initializeReminderPush();
window.addEventListener("focus",initializeReminderPush);
document.addEventListener("visibilitychange",()=>{
  if(document.visibilityState==="visible")initializeReminderPush();
});

const VALID_TABS=new Set(["home","history","account","settings","contact"]);
function showTab(tab){
  if(calculatorAction!=="idle")return;
  const previousTab=document.querySelector(".page.active")?.id;
  if(!VALID_TABS.has(tab))tab="home";
  if(previousTab!==tab){hideHistoryBanner(true);bannerLayoutChanged();}
  const navTab=tab==="contact"?"account":tab;
  document.querySelectorAll(".tab").forEach(b=>{
    const isActive=b.dataset.tab===navTab;
    b.classList.toggle("active",isActive);
    if(isActive)b.setAttribute("aria-current","page");
    else b.removeAttribute("aria-current");
  });
  document.querySelectorAll(".page").forEach(p=>{
    const isActive=p.id===tab;
    p.classList.toggle("active",isActive);
    p.classList.remove("page-entering");
    if(isActive){
      requestAnimationFrame(()=>{
        if(p.classList.contains("active")){
          p.classList.add("page-entering");
        }
      });
    }
  });
  const account = window.WorkHoursAccount;
  if (account?.getOnboarding && account?.updateOnboarding) {
    const currentRoute = account.getOnboarding().lastRoute;
    if (currentRoute !== navTab) account.updateOnboarding({lastRoute:navTab}).catch(error => console.warn("Could not save current page to cloud:",error));
  }
  if(tab==="history"){
    renderHistory();
    // The successful-save shortcut is one-use: visiting History through
    // either the shortcut or the dock consumes it until the next saved day.
    const savedRecordShortcut=document.getElementById("showHistoryBtn");
    if(savedRecordShortcut)savedRecordShortcut.style.display="none";
  }
  if(tab==="settings"){fillSettings();refreshAdsPrivacyStatus();}
  if(previousTab!==tab){const region=document.getElementById("appScrollRegion");if(region)region.scrollTop=0;}
  // Wait for two paint frames after the destination and its content are ready.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    window.dispatchEvent(new CustomEvent("workhours:route-ready"));
  }));
}
function updateHistoryBackToTop(){
  const button=$("historyBackToTop");
  if(!button)return;
  const inHistory=$("history")?.classList.contains("active");
  button.classList.toggle("is-visible",Boolean(inHistory&&(document.getElementById("appScrollRegion")?.scrollTop||0)>320));
}
document.getElementById("appScrollRegion")?.addEventListener("scroll",updateHistoryBackToTop,{passive:true});
window.addEventListener("resize",updateHistoryBackToTop);
$("historyBackToTop")?.addEventListener("click",()=>document.getElementById("appScrollRegion")?.scrollTo({top:0,behavior:"smooth"}));
$("historyReturnButton")?.addEventListener("click",()=>showTab("home"));
$("accountContactButton")?.addEventListener("click",event=>{if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();showTab("contact");});
$("contactReturnButton")?.addEventListener("click",()=>showTab("account"));
if("serviceWorker" in navigator)navigator.serviceWorker.addEventListener("message",event=>{if(event.data?.type==="OPEN_WORK_HOURS_HOME")showTab("home");});
// A fresh successful sign-in always starts at the calculator; reload restoration keeps its saved tab.
window.addEventListener("workhours:login-complete",()=>showTab("home"));
document.querySelectorAll(".tab").forEach(b=>b.addEventListener("click",()=>showTab(b.dataset.tab)));
function updateMonthFilterLabel(){const input=$("monthFilter"),label=$("monthFilterLabel");if(!input||!label)return;label.textContent=input.value?monthLabel(input.value):"";}
function populateMonthPickerOptions(){const language=window.WorkHoursI18n?.getLanguage?.()||"ar",monthSelect=$("monthPickerMonth"),yearSelect=$("monthPickerYear");if(!monthSelect||!yearSelect)return;const selected=String($("monthFilter").value||monthKey(todayISO())).split("-");const selectedYear=Number(selected[0]),selectedMonth=Number(selected[1]);monthSelect.innerHTML=Array.from({length:12},(_,i)=>{const name=new Intl.DateTimeFormat(language,{month:"long"}).format(new Date(2020,i,1));return '<option value="'+String(i+1).padStart(2,"0")+'">'+name+'</option>';}).join("");const currentYear=new Date().getFullYear(),first=Math.min(currentYear-15,selectedYear),last=Math.max(currentYear+5,selectedYear);yearSelect.innerHTML=Array.from({length:last-first+1},(_,i)=>{const year=first+i;return '<option value="'+year+'">'+new Intl.NumberFormat(language,{useGrouping:false}).format(year)+'</option>';}).join("");monthSelect.value=String(selectedMonth).padStart(2,"0");yearSelect.value=String(selectedYear);}
function openMonthPicker(){const dialog=$("monthPickerDialog");if(dialog.parentElement!==document.body)document.body.appendChild(dialog);populateMonthPickerOptions();dialog.hidden=false;$("monthFilterTrigger").setAttribute("aria-expanded","true");}
function closeMonthPicker(){$("monthPickerDialog").hidden=true;$("monthFilterTrigger").setAttribute("aria-expanded","false");}
function applyMonthPicker(){const month=$("monthPickerMonth").value,year=$("monthPickerYear").value;$("monthFilter").value=year+"-"+month;closeMonthPicker();updateMonthFilterLabel();$("monthFilter").dispatchEvent(new Event("change",{bubbles:true}));}

function populateSalaryMonths(selectedKey){
  const select=$("salaryMonth");
  const current=new Date();
  const keys=[];
  for(let i=0;i<48;i++){
    const d=new Date(current.getFullYear(),current.getMonth()-i,1);
    keys.push(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`);
  }
  if(selectedKey && !keys.includes(selectedKey)) keys.unshift(selectedKey);
  select.innerHTML=keys.map(key=>`<option value="${key}">${monthLabel(key)}</option>`).join("");
  select.value=selectedKey || monthKey(todayISO());
  updateSalaryMonthInfo();
}
function updateSalaryMonthInfo(){
  const key=$("salaryMonth").value;
  if(!key)return;
  $("salaryMonthDays").textContent=daysInMonth(key);
  const saved=settings.monthlyRates[key];
  if(saved && !$("monthlySalary").dataset.dirty) $("monthlySalary").value=saved.salary;
  updateCalculatedRate();
}
function updateCalculatedRate(){
  const salary=Number($("monthlySalary").value);
  const days=daysInMonth($("salaryMonth").value);
  const hours=Number(settings.normalHours);
  const valid=$("monthlySalary").value!=="" && Number.isFinite(salary) && salary>=0 && days>0 && hours>0;
  const rate=valid ? salary/(days*hours) : NaN;
  $("calculatedRate").value=Number.isFinite(rate)?money(rate):"—";
  updateRateSettingsSummary();
  return rate;
}
async function storeMonthlySalary(){
  if(!requireWriteAccess())return;
  const key=$("salaryMonth").value;
  const raw=$("monthlySalary").value;
  if(!key || raw==="" || !Number.isFinite(Number(raw)) || Number(raw)<0)return;
  const rate=updateCalculatedRate();
  settings.monthlyRates[key]={salary:Number(raw),days:daysInMonth(key),dailyHours:Number(settings.normalHours),hourlyRate:rate};
  try{await window.WorkHoursAccount.saveData({records,settings},{silent:true});}catch(error){showToast(error?.message||"تعذر حفظ الراتب في السحابة.","error");}
}
function syncSalaryMonthToWorkDate(){
  const key=monthKey($("workDate").value || todayISO());
  if(!$("salaryMonth").querySelector(`option[value="${key}"]`))populateSalaryMonths(key);
  $("salaryMonth").value=key;
  $("monthlySalary").dataset.dirty="";
  const saved=settings.monthlyRates[key];
  $("monthlySalary").value=saved ? saved.salary : "";
  updateSalaryMonthInfo();
}
function getEffectiveRate(){
  // Keep calculation pure. Persisting the monthly rate here opened the global
  // sync cover on every Calculate click; the change handler owns persistence.
  return updateCalculatedRate();
}
$("salaryMonth").addEventListener("change",()=>{
  $("monthlySalary").dataset.dirty="";
  const key=$("salaryMonth").value, saved=settings.monthlyRates[key];
  $("monthlySalary").value=saved?saved.salary:"";
  updateSalaryMonthInfo();
});
$("monthlySalary").addEventListener("input",()=>{
  $("monthlySalary").dataset.dirty="1";
  updateCalculatedRate();
});
$("monthlySalary").addEventListener("change",storeMonthlySalary);
function updateWorkDateDisplay(){
  const value=$("workDate").value;
  const display=$("workDateDisplay");
  if(!display)return;
  if(!value){display.textContent=tr("calc.date","تاريخ العمل");return;}
  const [year,month,day]=value.split("-");
  display.textContent=`${day}/${month}/${year}`;
}
$("workDate").addEventListener("change",()=>{updateWorkDateDisplay();if(!isEditingRecord)syncSalaryMonthToWorkDate();});
$("workDate").value=todayISO();
updateWorkDateDisplay();
$("monthFilter").value=monthKey(todayISO());
updateMonthFilterLabel();
$("historyStartDate").value=todayISO().slice(0,8)+"01";
$("historyEndDate").value=todayISO();
populateSalaryMonths(monthKey(todayISO()));

function setRateSettingsOpen(open){
  const toggle=$("rateSettingsToggle"),panel=$("monthlyRateGroup");
  if(!toggle||!panel)return;
  toggle.setAttribute("aria-expanded",String(Boolean(open)));
  panel.hidden=!open;
}
function updateRateSettingsSummary(){
  const summary=$("rateSettingsSummary");
  if(!summary)return;
  const raw=$("monthlySalary").value;
  const rateText=$("calculatedRate").value;
  const hasRate=raw!==""&&rateText!=="—";
  summary.dataset.rateMissing=String(!hasRate);
  if(hasRate)summary.removeAttribute("data-i18n");else summary.dataset.i18n="runtime.rate.notSet";
  summary.textContent=hasRate?rateText:tr("runtime.rate.notSet","غير محدد");
}
$("rateSettingsToggle").addEventListener("click",()=>{
  setRateSettingsOpen($("rateSettingsToggle").getAttribute("aria-expanded")!=="true");
});
// Keep the hourly-rate panel collapsed on every app launch and reload.
setRateSettingsOpen(false);
updateRateSettingsSummary();

// Restore the requested page only after all report filters have valid values.
const launchParams = new URLSearchParams(location.search);
const launchRoute = launchParams.has("weekly-review") ? "history" : launchParams.get("from-intro") === "1" || window.__workHoursJustLoggedIn === true ? "home" : null;
if(launchParams.has("from-intro")){
  const cleanURL=new URL(location.href);cleanURL.searchParams.delete("from-intro");
  window.history.replaceState({},document.title,cleanURL.pathname+cleanURL.search+cleanURL.hash);
}
queueMicrotask(() => {
  if (launchRoute) showTab(launchRoute);
  else if (window.WorkHoursAccount?.ready) {
    window.WorkHoursAccount.ready.then(() => {
      const cloudRoute = window.WorkHoursAccount.getOnboarding?.().lastRoute;
      showTab(cloudRoute==="contact"?"account":VALID_TABS.has(cloudRoute)?cloudRoute:"home");
    }).catch(() => showTab("home"));
  } else showTab("home");
});

function populateCarryOvertimeOptions(maxMinutes){
  const select=$("carryOvertimeHours");
  if(!select)return;
  const parsedMax=Number(maxMinutes);
  const max=Number.isFinite(parsedMax)?Math.max(0,Math.floor(parsedMax)):0;
  const previous=Math.max(0,Number(select.value)||0);
  const selected=Math.min(previous,max);
  const values=[0];
  for(let minutes=15;minutes<=max;minutes+=15)values.push(minutes);
  if(max>0&&values[values.length-1]!==max)values.push(max);
  const options=values.map(minutes=>
    '<option value="'+minutes+'">'+minutesToTime(minutes)+'</option>'
  ).join("");
  if(select.dataset.maxMinutes!==String(max)||select.innerHTML!==options){
    select.innerHTML=options;
    select.dataset.maxMinutes=String(max);
  }
  select.value=String(selected);
  if(select.value==="")select.value="0";
}
function breakDurationLabel(minutes){
  const value=Math.max(0,Number(minutes)||0);
  const hours=Math.floor(value/60),mins=value%60;
  const hourLabel=hours===1?tr("runtime.unit.hour.one","ساعة واحدة"):hours===2?tr("runtime.unit.hour.two","ساعتان"):hours>2?hours+" "+tr("runtime.unit.hour.plural","ساعات"):"";
  if(!hours)return mins+" "+tr("runtime.unit.minute","دقيقة");
  return mins?hourLabel+" "+tr("runtime.unit.and","و")+" "+mins+" دقيقة":hourLabel;
}
function setBreakDurationValue(minutes){
  const select=$("breakMinutes"),value=String(Number(minutes)||0);
  if(!select)return;
  let option=Array.from(select.options).find(item=>item.value===value);
  if(!option){
    option=document.createElement("option");
    option.value=value;
    option.textContent=breakDurationLabel(value)+" (تسجيل سابق)";
    select.appendChild(option);
  }
  select.value=value;
}


// Display 12-hour cards with a localized AM/PM caption; the stored 24-hour input and calculations are unchanged.
function updateClockCards(){
  for(const id of ["startTime","endTime"]){
    const input=$(id),digits=$(id+"Digits"),period=$(id+"Period");
    if(!input||!digits||!period)continue;
    const parts=input.value.split(":");
    if(!/^\d{2}$/.test(parts[0]||"")||!/^\d{2}$/.test(parts[1]||"")){digits.textContent="—";period.textContent="";period.removeAttribute("data-i18n");continue;}
    const hour=Number(parts[0]),pm=hour>=12;
    digits.textContent=String(hour%12||12).padStart(2,"0")+":"+parts[1];
    period.dataset.i18n=pm?"runtime.time.pm":"runtime.time.am";
    period.textContent=tr(period.dataset.i18n,pm?"PM":"AM");
  }
}
for(const id of ["startTime","endTime"]){
  $(id).addEventListener("input",updateClockCards);
  $(id).addEventListener("change",updateClockCards);
}
document.addEventListener("workhours:language-changed",updateClockCards);
updateClockCards();
/* 12-hour scroll-wheel time picker with Arabic AM/PM labels. */
(function initScrollTimePicker(){
  const fields=[$("startTime"),$("endTime")].filter(Boolean);
  if(!fields.length)return;
  const rowHeight=44;
  const overlay=document.createElement("div");
  overlay.className="time-wheel-overlay";overlay.hidden=true;
  const timeLabel=(key,fallback)=>escapeHtml(tr(key,fallback));
  const wheelTitle=timeLabel("runtime.time.title","Select time");
  const wheelHelp=timeLabel("runtime.time.help","Scroll to choose the time");
  overlay.innerHTML='<section class="time-wheel-dialog" role="dialog" aria-modal="true" aria-labelledby="timeWheelTitle">'+
    '<header class="time-wheel-header"><div><h2 id="timeWheelTitle">'+wheelTitle+'</h2><p>'+wheelHelp+'</p></div><button type="button" class="time-wheel-close" aria-label="'+timeLabel("runtime.timepicker.close","Close")+'"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></header>'+
    '<div class="time-wheel-labels"><span>'+timeLabel("runtime.time.hour","Hour")+'</span><span aria-hidden="true"></span><span>'+timeLabel("runtime.time.minute","Minutes")+'</span><span>'+timeLabel("runtime.time.period","Period")+'</span></div>'+
    '<div class="time-wheel-columns"><div class="time-wheel-column" data-wheel="hour" aria-label="'+timeLabel("runtime.time.selectHour","Select hour")+'" tabindex="0"></div><div class="time-wheel-separator" aria-hidden="true">:</div><div class="time-wheel-column" data-wheel="minute" aria-label="'+timeLabel("runtime.time.selectMinute","Select minutes")+'" tabindex="0"></div><div class="time-wheel-column time-wheel-period" data-wheel="period" aria-label="'+timeLabel("runtime.time.selectPeriod","AM or PM")+'"></div></div>'+
    '<footer class="time-wheel-actions"><button type="button" class="time-wheel-cancel">'+timeLabel("runtime.cancel","Cancel")+'</button><button type="button" class="time-wheel-confirm">'+timeLabel("runtime.confirmTime","Confirm time")+'</button></footer></section>'
  document.body.appendChild(overlay);
  const hourWheel=overlay.querySelector('[data-wheel="hour"]');
  const minuteWheel=overlay.querySelector('[data-wheel="minute"]');
  const periodWheel=overlay.querySelector('[data-wheel="period"]');
  const closeButton=overlay.querySelector(".time-wheel-close");
  let activeInput=null,selectedHour=8,selectedMinute=0,selectedPeriod="AM",previousFocus=null,lockedScrollY=0,lockedRegion=null;
  function updateWheelScale(wheel){
    const center=wheel.scrollTop/rowHeight;
    wheel.querySelectorAll(".time-wheel-item").forEach((item,i)=>{
      const distance=i-center,absolute=Math.abs(distance);
      const scale=Math.max(.34,1.28-absolute*.25),opacity=Math.max(.08,1-absolute*.29);
      const rotate=Math.max(-48,Math.min(48,distance*11));
      item.style.transform="perspective(420px) rotateX("+rotate.toFixed(2)+"deg) scale("+scale.toFixed(3)+")";
      item.style.opacity=opacity.toFixed(3);
      item.style.filter="blur("+Math.max(0,absolute-1.2)*.45+"px)";
    });
  }
  function highlightWheel(wheel,values){
    const items=wheel.querySelectorAll(".time-wheel-item"),rawIndex=Math.round(wheel.scrollTop/rowHeight);
    const index=((rawIndex%values.length)+values.length)%values.length;
    items.forEach((item,i)=>{const selected=i===rawIndex;item.classList.toggle("is-selected",selected);item.setAttribute("aria-pressed",String(selected));});
    updateWheelScale(wheel);
    const value=values[index];
    if(wheel===hourWheel)selectedHour=value;else if(wheel===minuteWheel)selectedMinute=value;else selectedPeriod=value;
  }
  function makeWheel(wheel,values,formatter){
    const count=values.length,repeated=Array.from({length:5},()=>values).flat();
    wheel.innerHTML='<div class="time-wheel-spacer"></div>'+repeated.map((value,index)=>
      '<button type="button" class="time-wheel-item" data-value="'+(index%count)+'" tabindex="-1">'+formatter(value)+'</button>'
    ).join("")+'<div class="time-wheel-spacer"></div>';
    wheel.addEventListener("click",event=>{
      const item=event.target.closest(".time-wheel-item");if(!item)return;
      const base=Number(item.dataset.value),center=wheel.scrollTop/rowHeight;
      let target=0,distance=Infinity;
      wheel.querySelectorAll(".time-wheel-item").forEach((candidate,i)=>{if(Number(candidate.dataset.value)!==base)return;const d=Math.abs(i-center);if(d<distance){distance=d;target=i;}});
      if(wheel===hourWheel)selectedHour=values[base];else if(wheel===minuteWheel)selectedMinute=values[base];else selectedPeriod=values[base];
      wheel.scrollTo({top:target*rowHeight,behavior:"smooth"});
    });
    let recentering=false;
    wheel.addEventListener("scroll",()=>{
      if(!recentering){const center=wheel.scrollTop/rowHeight;
        if(center<count){recentering=true;wheel.scrollTop+=count*2*rowHeight;recentering=false;}
        else if(center>=count*4){recentering=true;wheel.scrollTop-=count*2*rowHeight;recentering=false;}
      }
      requestAnimationFrame(()=>highlightWheel(wheel,values));
    },{passive:true});
    wheel.addEventListener("keydown",event=>{
      if(event.key!=="ArrowUp"&&event.key!=="ArrowDown")return;
      event.preventDefault();const current=Math.round(wheel.scrollTop/rowHeight);
      wheel.scrollTo({top:(current+(event.key==="ArrowDown"?1:-1))*rowHeight,behavior:"smooth"});
    });
  }
  const hourValues=Array.from({length:12},(_,i)=>i+1),minuteValues=Array.from({length:60},(_,i)=>i),periodValues=["AM","PM"];
  const timeDigits=new Intl.NumberFormat("en-US",{useGrouping:false,minimumIntegerDigits:2});
  makeWheel(hourWheel,hourValues,value=>timeDigits.format(value));
  makeWheel(minuteWheel,minuteValues,value=>timeDigits.format(value));
  periodWheel.innerHTML=periodValues.map(value=>'<button type="button" class="time-period-option" data-period="'+value+'" aria-pressed="false">'+(value==="AM"?timeLabel("runtime.time.am","AM"):timeLabel("runtime.time.pm","PM"))+'</button>').join("");
  function setPeriodOption(value){
    selectedPeriod=value;
    periodWheel.querySelectorAll(".time-period-option").forEach(option=>{
      const selected=option.dataset.period===value;
      option.classList.toggle("is-selected",selected);
      option.setAttribute("aria-pressed",String(selected));
    });
  }
  periodWheel.addEventListener("click",event=>{
    const option=event.target.closest(".time-period-option");
    if(option)setPeriodOption(option.dataset.period);
  });
  function setWheel(wheel,index,values){wheel.scrollTop=(values.length*2+index)*rowHeight;highlightWheel(wheel,values);}
  function unlockPageScroll(){
    if(!lockedRegion)return;
    const region=lockedRegion;
    lockedRegion=null;
    delete region.dataset.scrollLocked;
    region.scrollTop=lockedScrollY;
  }
  function lockPageScroll(){
    if(lockedRegion)return;
    const region=document.getElementById("appScrollRegion");
    if(!region)return;
    lockedRegion=region;
    lockedScrollY=region.scrollTop;
    region.dataset.scrollLocked="true";
  }
  function closePicker(){
    if(overlay.hidden)return;
    overlay.hidden=true;
    unlockPageScroll();
    if(previousFocus&&previousFocus.isConnected)previousFocus.focus({preventScroll:true});
    activeInput=null;
  }
  function refreshPickerLabels(){
    overlay.querySelector("#timeWheelTitle").textContent=tr("runtime.time.title","Select time");
    overlay.querySelector(".time-wheel-header p").textContent=tr("runtime.time.help","Scroll to choose the time");
    const labels=overlay.querySelectorAll(".time-wheel-labels>span");
    if(labels[0])labels[0].textContent=tr("runtime.time.hour","Hour");
    if(labels[2])labels[2].textContent=tr("runtime.time.minute","Minutes");
    if(labels[3])labels[3].textContent=tr("runtime.time.period","Period");
    closeButton.setAttribute("aria-label",tr("runtime.timepicker.close","Close"));
    hourWheel.setAttribute("aria-label",tr("runtime.time.selectHour","Select hour"));
    minuteWheel.setAttribute("aria-label",tr("runtime.time.selectMinute","Select minutes"));
    periodWheel.setAttribute("aria-label",tr("runtime.time.selectPeriod","AM or PM"));
    overlay.querySelector(".time-wheel-cancel").textContent=tr("runtime.cancel","Cancel");
    overlay.querySelector(".time-wheel-confirm").textContent=tr("runtime.confirmTime","Confirm time");
    periodWheel.querySelectorAll(".time-period-option").forEach(option=>{
      option.textContent=tr(option.dataset.period==="AM"?"runtime.time.am":"runtime.time.pm",option.dataset.period);
    });
  }
  function openPicker(input){
    refreshPickerLabels();
    activeInput=input;previousFocus=document.activeElement;
    lockPageScroll();
    const parts=(input.value||"08:00").split(":").map(Number);
    const hour24=Number.isFinite(parts[0])?Math.max(0,Math.min(23,parts[0])):8;
    const hour12=(hour24%12)||12;
    selectedMinute=Number.isFinite(parts[1])?Math.max(0,Math.min(59,parts[1])):0;
    selectedHour=hour12;selectedPeriod=hour24>=12?"PM":"AM";
    overlay.hidden=false;
    setWheel(hourWheel,hour12-1,hourValues);
    setWheel(minuteWheel,selectedMinute,minuteValues);
    setPeriodOption(selectedPeriod);
    closeButton.focus();
  }
  fields.forEach(input=>{
    input.readOnly=true;input.setAttribute("aria-haspopup","dialog");
    input.setAttribute("aria-label",input.id==="startTime"?timeLabel("runtime.time.startLabel","Choose clock-in time"):timeLabel("runtime.time.endLabel","Choose clock-out time"));
    input.addEventListener("click",event=>{event.preventDefault();openPicker(input);});
    input.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();openPicker(input);}});
  });
  closeButton.addEventListener("click",closePicker);
  overlay.querySelector(".time-wheel-cancel").addEventListener("click",closePicker);
  overlay.addEventListener("click",event=>{if(event.target===overlay)closePicker();});
  overlay.addEventListener("touchmove",event=>{if(!event.target.closest(".time-wheel-column"))event.preventDefault();},{passive:false});
  overlay.querySelector(".time-wheel-confirm").addEventListener("click",()=>{
    if(!activeInput)return;
    let hour24=selectedHour%12;
    if(selectedPeriod==="PM")hour24+=12;
    activeInput.value=String(hour24).padStart(2,"0")+":"+String(selectedMinute).padStart(2,"0");
    activeInput.dispatchEvent(new Event("input",{bubbles:true}));
    activeInput.dispatchEvent(new Event("change",{bubbles:true}));
    closePicker();
  });
  document.addEventListener("keydown",event=>{if(!overlay.hidden&&event.key==="Escape")closePicker();});
})();

function calculate(){
  $("validation").textContent="";$("validation").style.color="";
  const rate=isEditingRecord && editingOriginalRate!==null ? editingOriginalRate : getEffectiveRate();
  const breakM=Number($("breakMinutes").value||0);
  const overtimeMultiplier=Number(isEditingRecord&&Number(editingOriginalMultiplier)>=1?editingOriginalMultiplier:(Number(settings.overtimeMultiplier)||1));
  const carryInput=$("carryOvertimeHours");
  const preliminary=window.WorkHoursCore.calculateWorkday({
    start:$("startTime").value,end:$("endTime").value,breakMinutes:breakM,
    normalHours:Number(settings.normalHours),rate,overtimeMultiplier,
    restDay:isWeeklyRestDate($("workDate").value),carryOvertimeMinutes:0
  });
  if(preliminary.error==="invalid-time"){$("validation").textContent="يرجى إدخال وقت حضور وانصراف صحيح.";return null;}
  if(preliminary.error==="invalid-break"){$("validation").textContent="مدة الاستراحة يجب أن تكون أقل من مدة الدوام.";return null;}
  if(preliminary.error==="invalid-rate-or-hours"){$("validation").textContent="أدخل الراتب الشهري لهذا الشهر وتأكد من عدد ساعات العمل اليومية في الإعدادات.";return null;}
  populateCarryOvertimeOptions(preliminary.overtimeMinutes);
  const carryOvertimeMinutes=Number(carryInput?.value)||0;
  const result=window.WorkHoursCore.calculateWorkday({
    start:$("startTime").value,end:$("endTime").value,breakMinutes:breakM,
    normalHours:Number(settings.normalHours),rate,overtimeMultiplier,
    restDay:isWeeklyRestDate($("workDate").value),carryOvertimeMinutes
  });
  if(result.error==="invalid-carry"){$("validation").textContent="الساعات المرحلة لا يمكن أن تتجاوز الساعات الإضافية المسجلة.";return null;}
  if(result.error){$("validation").textContent="تحقق من بيانات الحساب ومعامل الساعات الإضافية.";return null;}
  currentCalc={...result,date:$("workDate").value,start:$("startTime").value,end:$("endTime").value,
    breakMinutes:breakM,rate,rateMode:"monthly",rateMonth:$("salaryMonth").value,
    monthlySalary:Number($("monthlySalary").value),notes:$("notes").value.trim(),
    settlementNotes:$("settlementNotes").value.trim()};
  $("netHours").textContent=minutesToTime(result.netMinutes);$("dailyPay").textContent=moneyAmount(result.pay);
  $("regularHours").textContent=minutesToTime(result.regularMinutes);$("overtimeHours").textContent=minutesToTime(result.overtimeMinutes);$("overtimeHours").closest(".calc-overtime-card").dataset.overtimeState=result.overtimeMinutes>0?"positive":"empty";$("overtimePay").textContent=moneyAmount(result.overtimePay);
  $("carryOvertimeDisplay").textContent=minutesToTime(result.carryOvertimeMinutes);
  $("payableOvertimeDisplay").textContent=minutesToTime(result.payableOvertimeMinutes);
  updateCalculatorSettlement(result);
  $("result").classList.remove("hidden");return currentCalc;
}
$("calculateBtn").addEventListener("click",()=>{
  if($("calculateBtn").disabled||!beginCalculatorAction("calculating"))return;
  updateClockCards();
  const startedAt=Date.now();
  requestAnimationFrame(()=>{
    try{if(calculate()) $("result").scrollIntoView({behavior:window.matchMedia?.("(prefers-reduced-motion: reduce)").matches?"auto":"smooth",block:"start"});}
    finally{setTimeout(finishCalculatorAction,Math.max(0,650-(Date.now()-startedAt)));}
  });
});
$("carryOvertimeHours").addEventListener("change",()=>{
  if(calculatorAction!=="idle"||$("result").classList.contains("hidden"))return;
  calculate();
});
$("carryOvertimeHours").addEventListener("click",()=>{
  if($("result").classList.contains("hidden"))return;
  if(Number($("carryOvertimeHours").dataset.maxMinutes||0)<=0){
    showToast("لا توجد ساعات إضافية لترحيلها في هذا اليوم. ستظهر خيارات الترحيل عند تسجيل ساعات إضافية.","warning");
  }
});
$("workForm").addEventListener("submit",async e=>{
  e.preventDefault();
  if(calculatorAction!=="idle"||!requireWriteAccess())return;
  const existingId=$("recordId").value;
  const selectedDate=$("workDate").value;
  const duplicate=records.find(r=>r.date===selectedDate&&String(r.id)!==String(existingId));
  if(duplicate){
    $("validation").textContent="هذا اليوم مسجل بالفعل. يمكنك تعديل بياناته من سجل الأيام في التقارير.";
    $("validation").style.color="#b45309";
    return;
  }
  const c=calculate();if(!c)return;
  if(!beginCalculatorAction("saving"))return;
  // Build a candidate snapshot; do not change the visible/account record list
  // until the cloud confirms the write. On failure the full form remains intact.
  const nextRecords=records.slice();
  const id=existingId||crypto.randomUUID?.()||String(Date.now());
  const oldIndex=nextRecords.findIndex(r=>String(r.id)===String(id));
  const item={...c,id};
  if(oldIndex>=0)nextRecords[oldIndex]=item;else nextRecords.push(item);
  nextRecords.sort((a,b)=>b.date.localeCompare(a.date));
  const saveStartedAt=Date.now();
  const keepSaveIndicatorVisible=()=>new Promise(resolve=>setTimeout(resolve,Math.max(0,650-(Date.now()-saveStartedAt))));
  let confirmed=false;
  try{
    // Paint the local waiting state before starting the cloud write.
    await new Promise(resolve=>requestAnimationFrame(resolve));
    if(await persist({silent:true},nextRecords)!==true)throw new Error(tr("calc.save.notConfirmed","لم يؤكد الخادم الحفظ. حاول مرة أخرى."));
    confirmed=true;
  }catch(error){
    await keepSaveIndicatorVisible();
    finishCalculatorAction();
    showToast(error?.message||tr("calc.save.notConfirmed","لم يؤكد الخادم الحفظ. حاول مرة أخرى."),"error");
    return;
  }
  await keepSaveIndicatorVisible();
  if(confirmed){
    records=nextRecords;
    calculatorAction="saved";
    setSaveButtonState("saved");
    notifySaveSuccess();
    // Keep the check visible before the existing reset and history action.
    await new Promise(resolve=>setTimeout(resolve,1200));
    try{
      resetForm();
      renderMiniSummary();
      showToast(tr("runtime.record.saved","تم حفظ سجل اليوم بنجاح."),"success");
      const historyBtn=$("showHistoryBtn");
      if(historyBtn)historyBtn.style.display="block";
    }finally{finishCalculatorAction();}
    notifyCompletedSaveAd();
  }
});
function resetForm(){
  isEditingRecord=false;editingOriginalRate=null;editingOriginalMultiplier=null;$("recordId").value="";$("notes").value="";$("dayNotesDetails").open=false;$("settlementNotes").value="";$("workDate").value=todayISO();updateWorkDateDisplay();
  $("carryOvertimeHours").value="0";
  $("result").classList.add("hidden");$("calculationDetails").open=false;$("overtimeSettlement").open=false;$("overtimeSettlement").hidden=true;$("carryOvertimeRow").hidden=true;setSaveButtonState("idle");
  $("monthlySalary").dataset.dirty="";syncSalaryMonthToWorkDate();currentCalc=null;
}
function fillSettings(){
  $("workerName").value=settings.workerName||"";
  window.dispatchEvent(new CustomEvent("workhours:settings-filled"));
  $("normalHours").value=settings.normalHours;$("overtimeMultiplier").value=settings.overtimeMultiplier;
  const restDays=getWeeklyRestDays();document.querySelectorAll("[data-weekly-rest-day]").forEach(input=>input.checked=restDays.includes(Number(input.value)));
  populateCurrencyOptions();$("currency").value=settings.currency||"AED";updateCurrencyLabels();
  fillReminderSettings();
}
$("settingsForm").addEventListener("submit",async e=>{
  e.preventDefault();if(!requireWriteAccess())return;
  const nextCurrency=$("currency").value||"AED";
  if(records.length&&nextCurrency!==(settings.currency||"AED")&&!confirm("تغيير العملة سيغيّر رمز العملة المعروض لجميع سجلاتك السابقة أيضًا، دون تحويل قيمها. هل تريد المتابعة؟")){$("currency").value=settings.currency||"AED";return;}
  const weeklyRestDays=[...document.querySelectorAll("[data-weekly-rest-day]:checked")].map(input=>Number(input.value));
  const candidate={...settings,workerName:$("workerName").value.trim(),normalHours:Number($("normalHours").value),overtimeMultiplier:Number($("overtimeMultiplier").value),currency:nextCurrency,weeklyRestDays};
  if(!window.WorkHoursOnboarding.validRequiredSettings(candidate)){
    showToast("يرجى إكمال الإعدادات المطلوبة قبل الحفظ.","warning");return;
  }
  const previousSettings=settings;
  settings=candidate;
  try{await saveSettings();}catch(error){settings=previousSettings;showToast(error?.message||"تعذر حفظ الإعدادات في السحابة.","error");return;}
  updateCurrencyLabels();
  reminderTimezoneLastSynced="";
  initializeReminderPush();
  fillReminderSettings();
  updateCalculatedRate();
  if(currentCalc&&!$("result").classList.contains("hidden")){$("dailyPay").textContent=moneyAmount(currentCalc.pay);$("overtimePay").textContent=moneyAmount(currentCalc.overtimePay);}
  renderHistory();renderMiniSummary();
  showToast("تم حفظ الإعدادات.");
});
function monthRecords(){
  if($("historyFilterMode").value==="range"){
    const start=$("historyStartDate").value,end=$("historyEndDate").value;
    if(!start||!end||start>end)return [];
    return records.filter(r=>{
      const recordDate=normalizeRecordDate(r.date);
      return recordDate!==""&&recordDate>=start&&recordDate<=end;
    });
  }
  const month=$("monthFilter").value;
  return records.filter(r=>!month||monthKey(normalizeRecordDate(r.date))===month);
}
function renderWeeklyReview(start,end,selectedRecords){
  const review=$("weeklyReviewTable"),totals=$("weeklyTotalsTable");
  if(!review||!totals)return;
  const today=todayISO(),effectiveEnd=end&&end>today?today:end;
  if(!start||!effectiveEnd||start>effectiveEnd){review.innerHTML="";totals.innerHTML="";return;}
  const loggedDates=new Set(selectedRecords.map(record=>normalizeRecordDate(record.date)).filter(Boolean));
  const dates=[],cursor=new Date(start+"T00:00:00Z"),last=new Date(effectiveEnd+"T00:00:00Z");
  while(cursor<=last){dates.push(cursor.toISOString().slice(0,10));cursor.setUTCDate(cursor.getUTCDate()+1);}
  const weeklyRestDays=new Set(getWeeklyRestDays().map(Number));
  const dayCards=dates.map(date=>{
    const logged=loggedDates.has(date);
    const dayIndex=new Date(date+"T00:00:00Z").getUTCDay();
    const isRest=weeklyRestDays.has(dayIndex);
    const dayName=new Intl.DateTimeFormat(window.WorkHoursI18n?.getLanguage?.() || "ar",{weekday:"long"}).format(new Date(date+"T12:00:00"));
    return '<div class="weekly-review-day"><div class="weekly-review-day-date"><strong>'+dayName+'</strong><small>'+escapeHtml(date)+'</small></div><div class="weekly-review-status-wrap"><span class="weekly-review-status '+(logged?"is-logged":"is-missing")+'">'+(logged?"تم التسجيل":"لم يتم التسجيل")+'</span>'+(isRest?'<span class="weekly-review-holiday">عطلة</span>':'')+'</div></div>';
  });
  const pageSize=6,pageCount=Math.ceil(dayCards.length/pageSize);
  review.innerHTML='<div class="weekly-review-pager"><button type="button" class="weekly-review-nav is-prev" aria-label="الأيام السابقة"><span>‹</span></button><span class="weekly-review-page-label"></span><button type="button" class="weekly-review-nav is-next" aria-label="الأيام التالية"><span>›</span></button></div><div class="weekly-review-box"></div>';
  const pageBox=review.querySelector(".weekly-review-box"),pageLabel=review.querySelector(".weekly-review-page-label");
  const prevButton=review.querySelector(".weekly-review-nav.is-prev"),nextButton=review.querySelector(".weekly-review-nav.is-next");
  let currentPage=0;
  const formatDayNumber=value=>String(new Date(value+"T00:00:00Z").getUTCDate());
  const formatMonthName=value=>new Intl.DateTimeFormat(window.WorkHoursI18n?.getLanguage?.() || "ar",{month:"long",timeZone:"UTC"}).format(new Date(value+"T00:00:00Z"));
  const showPage=(direction=null)=>{
    const first=currentPage*pageSize,last=Math.min(first+pageSize,dayCards.length);
    pageBox.innerHTML=dayCards.slice(first,last).join("");
    const firstDate=dates[first],lastDate=dates[last-1];
    const firstMonth=formatMonthName(firstDate),lastMonth=formatMonthName(lastDate);
    pageLabel.textContent=firstMonth===lastMonth
      ?trFormat("runtime.history.pageRange.sameMonth","Days {start} to {end} ({month})",{start:formatDayNumber(firstDate),end:formatDayNumber(lastDate),month:firstMonth})
      :trFormat("runtime.history.pageRange.differentMonth","Days {start} {startMonth} to {end} {endMonth}",{start:formatDayNumber(firstDate),startMonth:firstMonth,end:formatDayNumber(lastDate),endMonth:lastMonth});
    if(direction&&typeof pageBox.animate==="function"&&!window.matchMedia("(prefers-reduced-motion: reduce)").matches){
      const cards=[...pageBox.children];
      cards.forEach((card,index)=>{
        card.animate(
          [{opacity:0.55},{opacity:1}],
          {duration:180,delay:index*16,easing:"ease-out"}
        );
      });
    }
    prevButton.disabled=currentPage===0;
    nextButton.disabled=currentPage>=pageCount-1;
    prevButton.setAttribute("aria-disabled",String(prevButton.disabled));
    nextButton.setAttribute("aria-disabled",String(nextButton.disabled));
  };
  [prevButton,nextButton].forEach(button=>{
    button.addEventListener("pointerdown",event=>{if(event.pointerType!=="mouse"||event.button===0)event.preventDefault();});
    button.addEventListener("click",event=>{event.preventDefault();event.stopPropagation();});
  });
  prevButton.addEventListener("click",()=>{if(currentPage>0){currentPage--;showPage("backward");}});
  nextButton.addEventListener("click",()=>{if(currentPage<pageCount-1){currentPage++;showPage("forward");}});
  showPage();
  // Split totals into fixed monthly periods beginning on day 1: 1–7, 8–14, etc.
  const periods=new Map();
  dates.forEach(date=>{
    const day=Number(date.slice(8,10));
    const periodStart=Math.floor((day-1)/7)*7+1;
    const key=date.slice(0,7)+"-"+String(periodStart).padStart(2,"0");
    if(!periods.has(key))periods.set(key,[]);
    periods.get(key).push(date);
  });
  const groups=[...periods.entries()].sort((a,b)=>b[0].localeCompare(a[0])),weekRows=[];
  groups.forEach(([periodKey,periodDates])=>{
    let regular=0,overtime=0,pay=0,logged=0,restCount=0;
    const month=periodKey.slice(0,7),periodStart=Number(periodKey.slice(8,10));
    const periodEnd=Math.min(periodStart+6,daysInMonth(month));
    const periodStartDate=month+"-"+String(periodStart).padStart(2,"0");
    const periodEndDate=month+"-"+String(periodEnd).padStart(2,"0");
    const label=formatReportDate(periodStartDate)+" – "+formatReportDate(periodEndDate);
    periodDates.forEach(date=>{
      const rows=selectedRecords.filter(record=>normalizeRecordDate(record.date)===date);
      const isRest=getWeeklyRestDays().includes(new Date(date+"T00:00:00Z").getUTCDay());
      const base=isRest?Math.round(Math.max(0,Number(settings.normalHours)||0)*60):0;
      const reg=rows.reduce((sum,record)=>sum+(Number(record.regularMinutes)||0),0)+base;
      const ot=rows.reduce((sum,record)=>sum+(Number(record.overtimeMinutes)||0),0);
      const amount=rows.reduce((sum,record)=>sum+Number(record.pay||0),0)+(isRest?Math.max(0,Number(settings.normalHours)||0)*getWeeklyRestRate(date):0);
      regular+=reg;overtime+=ot;pay+=amount;if(rows.length)logged++;if(isRest)restCount++;
    });
    weekRows.push('<tr><td><strong>'+escapeHtml(label)+'</strong><small class="weekly-totals-meta"><span class="weekly-count-logged">'+logged+' أيام مسجلة</span><span class="weekly-count-rest">'+restCount+' عطلات</span></small></td><td>'+minutesToTime(regular)+'</td><td>'+minutesToTime(overtime)+'</td><td><strong>'+minutesToTime(regular+overtime)+'</strong></td><td><strong><svg class="weekly-pay-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><ellipse cx="9" cy="6" rx="6" ry="3"/><path d="M3 6v4c0 1.7 2.7 3 6 3m-6-3v4c0 1.7 2.7 3 6 3m-6-3v4c0 1.7 2.7 3 6 3"/><ellipse cx="17" cy="12" rx="4" ry="2.5"/><path d="M13 12v4c0 1.4 1.8 2.5 4 2.5s4-1.1 4-2.5v-4m-8 4v3c0 1.4 1.8 2.5 4 2.5s4-1.1 4-2.5v-3"/></svg> '+moneyAmount(pay)+' '+escapeHtml(settings.currency||"AED")+'</strong></td></tr>');
  });
  totals.innerHTML='<div class="weekly-totals-table-wrap"><table class="weekly-totals-table"><thead><tr><th>الفترة</th><th>ساعات عادية</th><th>ساعات إضافية</th><th>إجمالي الساعات</th><th>إجمالي الأجر</th></tr></thead><tbody>'+weekRows.join("")+'</tbody></table></div>';
}
function renderHistoryPayBreakdown(carryIn, recordsPay, isRange, validRange){
  const breakdown=$("historyPayBreakdown");
  if(!breakdown)return;
  const periodLabel=$("historyPeriodPayLabel");
  const periodKey=isRange?"history.summary.currentRangePay":"history.summary.currentMonthPay";
  periodLabel.dataset.i18n=periodKey;
  periodLabel.textContent=tr(periodKey,isRange?"أجر الفترة":"أجر الشهر الحالي");
  $("historyCarryPay").textContent=moneyAmount(carryIn.amount);
  $("historyPeriodPay").textContent=moneyAmount(recordsPay);
  breakdown.hidden=!validRange;
}
// Display only: credit the same regular/overtime/carry components used for earnings.
// Overtime deferred out of the period is excluded before the incoming carry is added.
// This also avoids counting a carried entry twice if its date lies in the selected calendar period.
function getHistoryCreditedHours(regularMinutes, selectedRecords, carryIn){
  const regular=Math.max(0,Number(regularMinutes)||0);
  const overtime=selectedRecords.reduce((sum,record)=>{
    const worked=Math.max(0,Number(record.overtimeMinutes)||0);
    const deferred=Math.max(0,Number(record.carryOvertimeMinutes)||0);
    return sum+Math.max(0,worked-deferred);
  },0);
  const carried=Math.max(0,Number(carryIn?.minutes)||0);
  return {regular,overtime,carried,total:regular+overtime+carried};
}
function renderHistoryCreditedHours(regularMinutes, selectedRecords, carryIn, validRange){
  const hours=getHistoryCreditedHours(validRange?regularMinutes:0,validRange?selectedRecords:[],validRange?carryIn:null);
  $("totalHours").textContent=minutesToTime(hours.total);
  $("historyHoursBreakdown").textContent=trFormat("history.summary.creditedBreakdown","({regular} regular + {overtime} payable OT + {carry} carried)",{regular:minutesToTime(hours.regular),overtime:minutesToTime(hours.overtime),carry:minutesToTime(hours.carried)});
}
// Daily-record presentation only. Saved amounts, carry settlement and edit actions remain unchanged.
function dailyRecordIcon(name){
  const shapes={
    date:'<rect x="3.5" y="5" width="17" height="16" rx="2.5"/><path d="M7 3v4m10-4v4M4 10h16m-13 4h.01m5 0h.01m5 0h.01m-10 3h.01m5 0h.01"/>',
    clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6.5V12l3.5 2.5"/>',
    summary:'<path d="M7 3h7l5 5v13H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM14 3v6h5M9 13h6m-6 4h6"/>',
    coins:'<ellipse cx="9" cy="6" rx="6" ry="3"/><path d="M3 6v4c0 1.7 2.7 3 6 3m-6-3v4c0 1.7 2.7 3 6 3"/><ellipse cx="17" cy="12" rx="4" ry="2.5"/><path d="M13 12v7c0 1.4 1.8 2.5 4 2.5s4-1.1 4-2.5v-7m-8 3.5c0 1.4 1.8 2.5 4 2.5s4-1.1 4-2.5"/>',
    overtime:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2M18.5 3.5l2 2"/>',
    edit:'<path d="m16.5 3.5 4 4M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20H4z"/>',
    calculator:'<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8m-8 5h.01m4 0h.01m4 0h.01M8 16h.01m4 0h.01m4 0h.01"/>',
    delete:'<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>',
    rest:'<path d="M12 21c-1-4 0-9 2-13M3 9c3-4 7-5 11-1-5-1-7 1-8 4m8-4c0-4 3-6 7-5-2 1-3 3-3 6m-4-1c4-2 8 0 8 4-3-2-6-2-8-4M8 21h9"/>',
    arrow:'<path d="M4 12h15m-6-6 6 6-6 6"/>',
    chevron:'<path d="m6 9 6 6 6-6"/>'
  };
  return '<svg class="dr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true">'+(shapes[name]||'')+'</svg>';
}
function dailyRecordLabel(key,fallback){
  return escapeHtml(tr("runtime.dailyCard."+key,fallback));
}
function dailyRecordHours(minutes){
  const mins=Math.max(0,Math.round(Number(minutes)||0)),hours=mins/60;
  const number=Number.isInteger(hours)?String(hours):minutesToTime(mins);
  const language=window.WorkHoursI18n?.getLanguage?.()||"ar";
  const plural=language==="ar"?Number.isInteger(hours)&&hours>=3&&hours<=10:hours!==1;
  const unit=plural?tr("runtime.unit.hour.plural","ساعات"):tr("runtime.unit.hour","ساعة");
  return '<bdi dir="ltr">'+escapeHtml(number)+'</bdi> '+escapeHtml(unit);
}
function dailyRecordMoney(value){
  return '<bdi dir="ltr">'+escapeHtml(moneyAmount(value))+' <small>'+escapeHtml(settings.currency||"AED")+'</small></bdi>';
}
function dailyRecordHeader(date,weekday,rest=false){
  return '<header class="dr-header"><span class="dr-date">'+dailyRecordIcon("date")+'<span>'+escapeHtml(weekday)+'، <bdi dir="ltr">'+escapeHtml(date)+'</bdi></span></span>'+
    (rest?'<span class="dr-badge">'+dailyRecordIcon("rest")+dailyRecordLabel("weeklyRest","عطلة أسبوعية")+'</span>':'')+'</header>';
}
function dailyRecordPay(value,formula){
  return '<div class="dr-pay"><span class="dr-pay-label">'+escapeHtml(tr("runtime.record.dailyPay","الأجر اليومي"))+'</span><strong class="dr-pay-amount">'+dailyRecordMoney(value)+'</strong>'+(formula?'<div class="dr-pay-formula">'+formula+'</div>':'')+'</div>';
}
function dailyRecordSection(icon,label){
  return '<div class="dr-section-title">'+dailyRecordIcon(icon)+'<span>'+label+'</span></div>';
}
function dailyRecordActions(record){
  const id=escapeHtml(record.id);
  return '<div class="dr-actions"><button type="button" class="dr-action dr-edit" data-edit="'+id+'">'+dailyRecordIcon("edit")+'<span>'+escapeHtml(tr("runtime.record.edit","تعديل السجل"))+'</span></button><button type="button" class="dr-action dr-rate" data-edit-multiplier="'+id+'">'+dailyRecordIcon("calculator")+'<span>'+dailyRecordLabel("editOvertime","تعديل السعر الإضافي")+'</span></button><button type="button" class="dr-action dr-delete" data-delete="'+id+'">'+dailyRecordIcon("delete")+'<span>'+escapeHtml(tr("runtime.record.delete","حذف السجل"))+'</span></button></div>';
}
function dailyRecordFormula(record){
  const worked=Math.max(0,Number(record.overtimeMinutes)||0),carried=Math.max(0,Number(record.carryOvertimeMinutes)||0),payable=Math.max(0,worked-carried);
  const regular=Math.max(0,Number(record.regularMinutes??(Number(record.netMinutes)||0)-worked)||0),rate=Number(record.rate)||0,multiplier=recordOvertimeMultiplier(record);
  // Show the components only when they actually explain the saved pay.
  const expected=regular/60*rate+payable/60*rate*multiplier;
  if(Math.abs(expected-Number(record.pay||0))>0.015)return "";
  const term=(minutes,mult=1)=>'<span class="dr-formula-term">'+dailyRecordHours(minutes)+' <span aria-hidden="true">×</span> '+dailyRecordMoney(rate)+' / '+escapeHtml(tr("runtime.unit.hour","ساعة"))+(mult!==1?' <bdi dir="ltr">× '+escapeHtml(String(mult))+'</bdi>':'')+'</span>';
  const terms=[];
  if(regular||!payable)terms.push(term(regular));
  if(payable)terms.push(term(payable,multiplier));
  // The stored hourly rate may have more precision than the two displayed decimals.
  const visibleRate=Number(rate.toFixed(2)),visiblePay=regular/60*visibleRate+payable/60*visibleRate*multiplier;
  const approximate=Math.abs(visiblePay-Number(record.pay||0))>=0.005?'<span aria-label="'+dailyRecordLabel("approximate","تقريبًا")+'">≈</span> ':'';
  return approximate+terms.join('<span class="dr-formula-plus" aria-hidden="true">+</span>');
}
// Present the actual paid hours and rates in a compact, unboxed statement.
function dailyRecordSummaryLine(minutes,suffix,rate,rateLabel,cls){
  return '<div class="dr-summary-line '+cls+'"><span class="dr-line-hours">'+dailyRecordHours(minutes)+' '+suffix+'</span><span class="dr-line-op" aria-hidden="true">×</span><span class="dr-line-rate"><strong>'+dailyRecordMoney(rate)+'</strong><span class="dr-line-caption">'+rateLabel+'</span></span></div>';
}
function dailyRecordFactorMeaning(value){
  const n=Number(value)||0,formatted=String(Number(n.toFixed(4)));
  if(Math.abs(n-1)<0.000001)return dailyRecordLabel("factorOne","سعر ساعة الإضافي");
  if(Math.abs(n-1.5)<0.000001)return escapeHtml(tr("runtime.rate.half","بسعر ساعة ونصف"));
  if(Math.abs(n-2)<0.000001)return escapeHtml(tr("runtime.rate.double","بسعر ساعتين"));
  return escapeHtml(tr("runtime.overtime.multiplier","مضاعف {value} من سعر الساعة")).replace("{value}",escapeHtml(formatted));
}
function dailyRecordSummary({totalMinutes,regularMinutes,rate,overtimeMinutes,overtimePay=0,multiplier=null,overtimeHourlyRate=null,carried=0,payable=null}){
  const worked=Math.max(0,Number(overtimeMinutes)||0),deferred=Math.max(0,Number(carried)||0);
  const paid=payable===null?Math.max(0,worked-deferred):Math.max(0,Number(payable)||0);
  const header='<div class="dr-summary-heading">'+dailyRecordSection("summary",dailyRecordLabel("hoursPay","ملخص الساعات والأجر"))+'<strong class="dr-summary-total">'+dailyRecordHours(totalMinutes)+'</strong></div>';
  const regular=dailyRecordSummaryLine(regularMinutes,dailyRecordLabel("regularSuffix","أساسية"),rate,dailyRecordLabel("baseRateShort","سعر الساعة"),"dr-line-regular");
  let overtime="",factor="",carry="";
  if(!worked){
    overtime='<div class="dr-summary-line dr-line-empty"><span class="dr-line-hours">'+dailyRecordHours(0)+' '+dailyRecordLabel("overtimeSuffix","إضافية")+'</span><span class="dr-line-caption">'+dailyRecordLabel("noOvertime","لا توجد ساعات إضافية")+'</span></div>';
  }else{
    const knownRate=overtimeHourlyRate!==null&&Number.isFinite(Number(overtimeHourlyRate))&&multiplier!==null&&Number.isFinite(Number(multiplier));
    if(knownRate){
      const suffix=deferred>0?dailyRecordLabel("paidOvertimeSuffix","إضافية محتسبة"):dailyRecordLabel("overtimeSuffix","إضافية");
      overtime=dailyRecordSummaryLine(paid,suffix,Number(overtimeHourlyRate),dailyRecordLabel("overtimeRate","سعر الساعة الإضافية"),"dr-line-overtime");
      factor='<div class="dr-summary-line dr-line-factor"><span class="dr-line-hours">'+dailyRecordLabel("overtimeFactor","المعامل")+' <bdi dir="ltr">×'+escapeHtml(String(Number(Number(multiplier).toFixed(4))))+'</bdi></span><span class="dr-line-op" aria-hidden="true">=</span><span class="dr-line-caption">'+dailyRecordFactorMeaning(multiplier)+'</span></div>';
    }else{
      // Rest-day aggregates can contain several work records with different rates.
      // Never invent a combined hourly price or multiplier for the aggregate.
      overtime='<div class="dr-summary-line dr-line-aggregate"><span class="dr-line-hours">'+dailyRecordHours(worked)+' '+dailyRecordLabel("overtimeSuffix","إضافية")+'</span><span class="dr-line-rate"><strong>'+dailyRecordMoney(overtimePay)+'</strong><span class="dr-line-caption">'+dailyRecordLabel("overtimeEarned","أجر الإضافي المستحق")+'</span></span></div>';
    }
    if(deferred>0)carry='<div class="dr-summary-carry"><span>'+dailyRecordLabel("totalOvertime","إجمالي الإضافي")+': <strong>'+dailyRecordHours(worked)+'</strong></span><span>'+dailyRecordLabel("carried","الساعات المرحّلة")+': <strong>'+dailyRecordHours(deferred)+'</strong></span></div>';
  }
  return header+'<div class="dr-summary-lines">'+regular+overtime+factor+carry+'</div>';
}
function dailyRecordWorkDetails(record){
  const overtime=Math.max(0,Number(record.overtimeMinutes)||0),carried=Math.max(0,Number(record.carryOvertimeMinutes)||0);
  const payable=Math.max(0,overtime-carried),multiplier=recordOvertimeMultiplier(record);
  const rate=Number(record.rate)||0;
  const regular=Math.max(0,Number(record.regularMinutes??(Number(record.netMinutes)||0)-overtime)||0);
  const notes=record.notes?'<div class="dr-extra dr-note"><span>'+dailyRecordLabel("notes","ملاحظات اليوم")+'</span><div>'+escapeHtml(record.notes)+'</div></div>':'';
  const settlementNotes=record.settlementNotes?'<div class="dr-extra dr-note"><span>'+dailyRecordLabel("settlementNotes","ملاحظات الترحيل")+'</span><div>'+escapeHtml(record.settlementNotes)+'</div></div>':'';
  return '<section class="dr-section dr-period">'+dailyRecordSection("clock",dailyRecordLabel("workPeriod","فترة العمل"))+
    '<div class="dr-time"><bdi>'+recordClockLabel(record.start)+'</bdi><span class="dr-time-arrow" aria-hidden="true">'+dailyRecordIcon("arrow")+'</span><bdi>'+recordClockLabel(record.end)+'</bdi></div></section>'+
    '<section class="dr-section dr-summary">'+dailyRecordSummary({totalMinutes:record.netMinutes,regularMinutes:regular,rate,overtimeMinutes:overtime,overtimePay:record.overtimePay,multiplier,overtimeHourlyRate:rate*multiplier,carried,payable})+notes+settlementNotes+'</section>'+dailyRecordActions(record);
}
function renderDailyRecordCard(record,weekday){
  return '<article class="record daily-record-card">'+dailyRecordHeader(record.date,weekday)+dailyRecordPay(record.pay,dailyRecordFormula(record))+dailyRecordWorkDetails(record)+'</article>';
}
function renderDailyRestCard(date,weekday,dayRecords,normalMinutes,baseAmount,overtimeMinutes,overtimePay){
  const total=baseAmount+dayRecords.reduce((sum,r)=>sum+Number(r.pay||0),0);
  const workPay=dayRecords.reduce((sum,r)=>sum+Number(r.pay||0),0);
  const formula='<span class="dr-formula-term">'+dailyRecordLabel("restPay","أجر العطلة الأساسية")+' '+dailyRecordMoney(baseAmount)+'</span>'+
    (dayRecords.length?'<span class="dr-formula-plus" aria-hidden="true">+</span><span class="dr-formula-term">'+dailyRecordLabel("loggedPay","أجر العمل المسجل")+' '+dailyRecordMoney(workPay)+'</span>':'');
  const detailRows=dayRecords.length?dayRecords.map(r=>'<div class="dr-rest-entry">'+dailyRecordPay(r.pay,dailyRecordFormula(r))+dailyRecordWorkDetails(r)+'</div>').join(""):'<div class="dr-no-work">'+dailyRecordLabel("noWork","لا يوجد تسجيل دوام في هذا اليوم. تمت إضافة الساعات الأساسية تلقائيًا.")+'</div>';
  return '<article class="record daily-record-card dr-rest-card">'+dailyRecordHeader(date,weekday,true)+dailyRecordPay(total,formula)+
    '<section class="dr-section dr-summary">'+dailyRecordSummary({totalMinutes:normalMinutes+overtimeMinutes,regularMinutes:normalMinutes,rate:getWeeklyRestRate(date),overtimeMinutes,overtimePay,carried:dayRecords.reduce((sum,r)=>sum+Math.max(0,Number(r.carryOvertimeMinutes)||0),0),payable:dayRecords.reduce((sum,r)=>sum+Math.max(0,(Number(r.overtimeMinutes)||0)-(Number(r.carryOvertimeMinutes)||0)),0)})+'</section>'+
    '<button class="dr-rest-toggle" type="button" data-rest-details="'+escapeHtml(date)+'" aria-expanded="false"><span>'+dailyRecordLabel("viewDetails","عرض تفاصيل هذا اليوم")+'</span>'+dailyRecordIcon("chevron")+'</button><div class="dr-rest-details hidden" data-rest-details-panel="'+escapeHtml(date)+'">'+detailRows+'</div></article>';
}
function renderHistory(){
  const isRange=$("historyFilterMode").value==="range";
  document.querySelectorAll("[data-history-mode]").forEach(button=>{
    const active=button.dataset.historyMode===(isRange?"range":"month");
    button.classList.toggle("is-active",active);
    button.setAttribute("aria-pressed",String(active));
  });
  const list=monthRecords();
  const restRange=isRange?[$("historyStartDate").value,$("historyEndDate").value]:[$("monthFilter").value+"-01",$("monthFilter").value+"-"+String(daysInMonth($("monthFilter").value)).padStart(2,"0")];
  const weeklyRest=getWeeklyRestSummary(restRange[0],restRange[1],list);
  $("monthFilterGroup").classList.toggle("hidden",isRange);
  $("dateRangeFilter").classList.toggle("hidden",!isRange);
  $("historyFilterError").textContent=isRange&&$("historyStartDate").value&&$("historyEndDate").value&&$("historyStartDate").value>$("historyEndDate").value
    ?"تاريخ البداية يجب أن يكون قبل تاريخ النهاية أو مساويًا له.":"";
  $("historyFilterError").classList.toggle("hidden",!$("historyFilterError").textContent);
  $("emptyState").textContent=isRange?"لا توجد سجلات ضمن الفترة المحددة.":"لا توجد سجلات لهذا الشهر بعد.";
  const regularMinutes=list.reduce((sum,record)=>sum+Math.max(0,Number(record.regularMinutes)||0),0)+weeklyRest.minutes;
  const overtimeMinutes=list.reduce((sum,record)=>sum+Math.max(0,Number(record.overtimeMinutes)||0),0);
  $("historyRegularHours").textContent=minutesToTime(regularMinutes);
  $("historyOvertimeHours").textContent=minutesToTime(overtimeMinutes);$("recordsCount").textContent=trFormat("runtime.history.recordCount","{records} records ، {holidays} holidays",{records:list.length,holidays:weeklyRest.days});
  const recordsPay=list.reduce((sum,r)=>sum+Number(r.pay||0),0)+weeklyRest.amount;
  const carryIn=isRange
    ? {sourceKey:"",entries:list.map(record=>({date:normalizeRecordDate(record.date),minutes:Math.max(0,Number(record.carryOvertimeMinutes)||0),amount:Math.max(0,Number(record.carryOvertimeMinutes)||0)/60*(Number(record.rate)||0)*recordOvertimeMultiplier(record)})).filter(entry=>entry.minutes>0),minutes:0,amount:0}
    : ($("monthFilter").value?getCycleCarryIn($("monthFilter").value):{sourceKey:"",entries:[],minutes:0,amount:0});
  carryIn.minutes=carryIn.entries.reduce((sum,entry)=>sum+entry.minutes,0);
  carryIn.amount=carryIn.entries.reduce((sum,entry)=>sum+entry.amount,0);
  const finalPay=recordsPay+carryIn.amount;
  $("totalPay").textContent=moneyAmount(finalPay);
  const validRange=!isRange||(restRange[0]&&restRange[1]&&restRange[0]<=restRange[1]);
  renderHistoryPayBreakdown(carryIn,recordsPay,isRange,validRange);
  renderHistoryCreditedHours(regularMinutes,list,carryIn,validRange);
  const carryPanel=$("carrySettlementPanel");
  if(carryPanel){
    carryPanel.classList.toggle("hidden",!validRange);
    if(validRange){
      const entryRows=carryIn.entries.map(entry=>'<tr><td>'+escapeHtml(entry.date)+'</td><td>'+minutesToTime(entry.minutes)+'</td><td>'+moneyAmount(entry.amount)+'</td></tr>').join("");
      const carryTitle=isRange?"إجمالي الساعات المرحلة ضمن الفترة":"إجمالي المرحل من الشهر السابق";
      const carryEmpty=isRange?"لا توجد ساعات أوفر تايم مرحلة ضمن الفترة المحددة.":"لا توجد ساعات مرحلة من الشهر السابق.";
      $("carrySettlementContent").innerHTML=
        '<div class="carry-table-wrap"><table class="carry-settlement-table"><thead><tr><th>تاريخ الترحيل</th><th>الساعات المرحلة</th><th>المبلغ</th></tr></thead><tbody>'+
        (entryRows||'<tr><td colspan="3" class="carry-empty">'+carryEmpty+'</td></tr>')+
        '<tr class="carry-subtotal"><th>'+carryTitle+'</th><td>'+minutesToTime(carryIn.minutes)+'</td><td><span class="carry-money-total"><svg class="carry-money-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><ellipse cx="9" cy="6" rx="6" ry="3"/><path d="M3 6v4c0 1.7 2.7 3 6 3m-6-3v4c0 1.7 2.7 3 6 3m-6-3v4c0 1.7 2.7 3 6 3"/><ellipse cx="17" cy="12" rx="4" ry="2.5"/><path d="M13 12v4c0 1.4 1.8 2.5 4 2.5s4-1.1 4-2.5v-4m-8 4v3c0 1.4 1.8 2.5 4 2.5s4-1.1 4-2.5v-3"/></svg>'+moneyAmount(carryIn.amount)+'</span></td></tr>'+
        '<tr class="carry-current-total"><th>'+(isRange?"إجمالي الفترة المحددة":"إجمالي الشهر الحالي")+'</th><td>—</td><td><span class="carry-money-total"><svg class="carry-money-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><ellipse cx="9" cy="6" rx="6" ry="3"/><path d="M3 6v4c0 1.7 2.7 3 6 3m-6-3v4c0 1.7 2.7 3 6 3m-6-3v4c0 1.7 2.7 3 6 3"/><ellipse cx="17" cy="12" rx="4" ry="2.5"/><path d="M13 12v4c0 1.4 1.8 2.5 4 2.5s4-1.1 4-2.5v-4m-8 4v3c0 1.4 1.8 2.5 4 2.5s4-1.1 4-2.5v-3"/></svg>'+moneyAmount(recordsPay)+'</span></td></tr>'+
        '<tr class="carry-grand-total"><th>الإجمالي بعد إضافة الترحيل</th><td>—</td><td><span class="carry-money-total"><svg class="carry-money-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><ellipse cx="9" cy="6" rx="6" ry="3"/><path d="M3 6v4c0 1.7 2.7 3 6 3m-6-3v4c0 1.7 2.7 3 6 3m-6-3v4c0 1.7 2.7 3 6 3"/><ellipse cx="17" cy="12" rx="4" ry="2.5"/><path d="M13 12v4c0 1.4 1.8 2.5 4 2.5s4-1.1 4-2.5v-4m-8 4v3c0 1.4 1.8 2.5 4 2.5s4-1.1 4-2.5v-3"/></svg>'+moneyAmount(finalPay)+'</span></td></tr>'+
        '</tbody></table></div>';
    }
  }
  const restDates=getWeeklyRestDates(restRange[0],restRange[1]);
  const restDateSet=new Set(restDates);
  const recordsByDate=new Map();
  list.forEach(record=>{
    const date=normalizeRecordDate(record.date);
    if(!recordsByDate.has(date))recordsByDate.set(date,[]);
    recordsByDate.get(date).push(record);
  });
  const allDates=[...new Set([...list.map(record=>normalizeRecordDate(record.date)),...restDates])].filter(Boolean).sort((a,b)=>b.localeCompare(a));
  $("totalDays").textContent=allDates.length;
  const progressStart=restRange[0],progressEnd=restRange[1];
  const progressDays=progressStart&&progressEnd&&progressStart<=progressEnd?Math.max(1,Math.round((Date.parse(progressEnd+"T00:00:00Z")-Date.parse(progressStart+"T00:00:00Z"))/86400000)+1):0;
  const daysProgress=progressDays?Math.min(100,Math.round(allDates.length/progressDays*100)):0;
  $("historyPeriodDays").textContent=progressDays;
  $("historyDaysCaption").textContent=trFormat(isRange?"history.summary.daysCaption":"history.summary.monthCaption","{done} of {total} days completed",{done:allDates.length,total:progressDays});
  const daysProgressTrack=$("historyDaysProgressFill")?.parentElement;
  if(daysProgressTrack){$("historyDaysProgressFill").style.width=daysProgress+"%";daysProgressTrack.setAttribute("aria-valuenow",String(daysProgress));daysProgressTrack.setAttribute("aria-valuetext",allDates.length+" / "+progressDays);}
  $("recordsList").innerHTML=allDates.map(date=>{
    const dayRecords=recordsByDate.get(date)||[];
    const weekday=new Intl.DateTimeFormat(window.WorkHoursI18n?.getLanguage?.() || "ar",{weekday:"long"}).format(new Date(date+"T12:00:00"));
    if(restDateSet.has(date)){
      const normalMinutes=Math.round(Math.max(0,Number(settings.normalHours)||0)*60);
      const overtimeMinutes=dayRecords.reduce((sum,r)=>sum+(Number(r.overtimeMinutes)||0),0);
      const overtimePay=dayRecords.reduce((sum,r)=>sum+(Number(r.overtimePay)||0),0);
      const baseAmount=Math.max(0,Number(settings.normalHours)||0)*getWeeklyRestRate(date);
      return renderDailyRestCard(date,weekday,dayRecords,normalMinutes,baseAmount,overtimeMinutes,overtimePay);
    }
    return dayRecords.map(r=>renderDailyRecordCard(r,weekday)).join("");
  }).join("");
  $("emptyState").style.display=allDates.length?"none":"block";
  renderWeeklyReview(restRange[0],restRange[1],list);
}
function escapeHtml(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
$("recordsList").addEventListener("click",async e=>{
  if(calculatorAction!=="idle")return;
  const details=e.target.closest("[data-rest-details]");
  if(details){
    const date=details.dataset.restDetails,panel=$("recordsList").querySelector('[data-rest-details-panel="'+date+'"]');
    if(panel){const opening=panel.classList.contains("hidden");panel.classList.toggle("hidden",!opening);details.setAttribute("aria-expanded",String(opening));}
    return;
  }
  const action=e.target.closest("button[data-edit],button[data-edit-multiplier],button[data-delete]");
  if(!action)return;
  const edit=action.dataset.edit,editMultiplier=action.dataset.editMultiplier,del=action.dataset.delete;
  if(editMultiplier){
    if(!requireWriteAccess())return;
    const r=records.find(x=>x.id===editMultiplier);if(!r)return;
    if((Number(r.overtimeMinutes)||0)<=0){showToast("هذا اليوم لا يحتوي على ساعات إضافية، لذلك معامله 0× ولا يحتاج إلى تعديل.");return;}
    const current=recordOvertimeMultiplier(r);
    const entered=prompt(`سعر أجر الساعة الإضافية لهذا اليوم.\n1 = سعر ساعة\n1.5 = سعر ساعة ونصف\n2 = بسعر ساعتين`,String(current));
    if(entered===null)return;
    const multiplier=Number(entered);
    if(!Number.isFinite(multiplier)||multiplier<1||multiplier>5){showToast("أدخل معاملًا صحيحًا من 1 إلى 5.");return;}
    const previous={...r};
    const regularPay=(Number(r.regularMinutes)||0)/60*Number(r.rate||0);
    const payableMinutes=Math.max(0,(Number(r.overtimeMinutes)||0)-(Number(r.carryOvertimeMinutes)||0));
    const overtimePay=payableMinutes/60*Number(r.rate||0)*multiplier;
    r.overtimeMultiplier=multiplier;r.payableOvertimeMinutes=payableMinutes;r.overtimePay=overtimePay;r.pay=regularPay+overtimePay;
    try{await persist();}catch(error){Object.assign(r,previous);showToast(error?.message||tr("runtime.cloud.saveEditError","تعذر حفظ التعديل في السحابة."),"error");return;}
    renderHistory();renderMiniSummary();
    return;
  }
  if(edit){
    if(!requireWriteAccess())return;
    const r=records.find(x=>x.id===edit);if(!r)return;
    showTab("home");isEditingRecord=true;$("recordId").value=r.id;$("workDate").value=r.date;updateWorkDateDisplay();
    $("startTime").value=r.start;$("endTime").value=r.end;updateClockCards();setBreakDurationValue(r.breakMinutes);
    editingOriginalRate=Number(r.rate);editingOriginalMultiplier=recordOvertimeMultiplier(r);
    const recordMonth=monthKey(r.date);
    if(!$("salaryMonth").querySelector(`option[value="${recordMonth}"]`))populateSalaryMonths(recordMonth);
    $("salaryMonth").value=recordMonth;$("monthlySalary").dataset.dirty="";$("monthlySalary").value=settings.monthlyRates[recordMonth]?.salary ?? "";
    updateSalaryMonthInfo();
    $("notes").value=r.notes||"";$("dayNotesDetails").open=Boolean(r.notes);
    populateCarryOvertimeOptions(Number(r.overtimeMinutes)||0);
    $("carryOvertimeHours").value=String(Number(r.carryOvertimeMinutes)||0);
    $("settlementNotes").value=r.settlementNotes||"";
    $("calculationDetails").open=false;$("overtimeSettlement").open=false;setSaveButtonState("idle");calculate();
    document.getElementById("appScrollRegion")?.scrollTo({top:0,behavior:"smooth"});
  }
  if(del&&!requireWriteAccess())return;
  if(del&&confirm("هل تريد حذف هذا السجل؟")){
    const previousRecords=records;
    records=records.filter(r=>r.id!==del);
    try{await persist();}catch(error){records=previousRecords;showToast(error?.message||"تعذر حذف السجل من السحابة.","error");}
    renderHistory();renderMiniSummary();
  }
});
$("monthFilter").addEventListener("change",()=>{updateMonthFilterLabel();renderHistory();});
$("monthFilterTrigger").addEventListener("click",openMonthPicker);
$("monthPickerCancel").addEventListener("click",closeMonthPicker);
$("monthPickerApply").addEventListener("click",applyMonthPicker);
$("monthPickerDialog").querySelectorAll("[data-month-picker-close]").forEach(node=>node.addEventListener("click",closeMonthPicker));
document.addEventListener("workhours:language-changed",()=>{updateMonthFilterLabel();populateMonthPickerOptions();});
$("historyFilterMode").addEventListener("change",renderHistory);
document.querySelectorAll("[data-history-mode]").forEach(button=>{
  button.addEventListener("click",()=>{
    const mode=button.dataset.historyMode;
    if($("historyFilterMode").value===mode)return;
    $("historyFilterMode").value=mode;
    $("historyFilterMode").dispatchEvent(new Event("change",{bubbles:true}));
  });
});
$("historyStartDate").addEventListener("change",renderHistory);
$("historyEndDate").addEventListener("change",renderHistory);
function renderMiniSummary(){
  const month=todayISO().slice(0,7),list=records.filter(r=>normalizeRecordDate(r.date).startsWith(month));
  const rest=getWeeklyRestSummary(month+"-01",month+"-"+String(daysInMonth(month)).padStart(2,"0"),list);
  const monthDates=new Set([...list.map(record=>normalizeRecordDate(record.date)),...getWeeklyRestDates(month+"-01",month+"-"+String(daysInMonth(month)).padStart(2,"0"))]);
  $("monthDays").textContent=monthDates.size;
  $("monthHours").textContent=minutesToTime(list.reduce((s,r)=>s+r.netMinutes,0)+rest.minutes);
  $("monthPay").textContent=moneyAmount(list.reduce((sum,r)=>sum+Number(r.pay||0),0)+rest.amount);
}

// Rebuild language-dependent content after every in-app language switch.
// Rendering first is important: generated history/settings labels must then
// pass through the active dictionary in the same turn, without a page reload.
document.addEventListener("workhours:language-changed",()=>{
  try { renderHistory(); } catch(error) { console.warn("Unable to refresh history language",error); }
  try { renderMiniSummary(); } catch(error) { console.warn("Unable to refresh summary language",error); }
  try { updateRateSettingsSummary(); } catch(error) { console.warn("Unable to refresh calculator language",error); }
  try { updateReminderPermissionStatus(); } catch(error) { console.warn("Unable to refresh settings language",error); }
  window.WorkHoursI18n?.applyTranslations?.(document);
});
function download(name,content,type){
  const blob=new Blob([content],{type}),url=URL.createObjectURL(blob),a=document.createElement("a");
  a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
$("exportCsv").addEventListener("click",()=>{
  const selectedRecords=monthRecords();
  const selectedCycle=$("historyFilterMode").value==="month"?$("monthFilter").value:"";
  const carryIn=selectedCycle?getCycleCarryIn(selectedCycle):{entries:[],minutes:0,amount:0};
  const exportStart=$("historyFilterMode").value==="range"?$("historyStartDate").value:(selectedCycle?selectedCycle+"-01":"");
  const exportEnd=$("historyFilterMode").value==="range"?$("historyEndDate").value:(selectedCycle?selectedCycle+"-"+String(daysInMonth(selectedCycle)).padStart(2,"0"):"");
  const weeklyRest=getWeeklyRestSummary(exportStart,exportEnd,selectedRecords);
  const recordsPay=selectedRecords.reduce((sum,r)=>sum+Number(r.pay||0),0)+weeklyRest.amount;
  const rows=[[tr("runtime.export.currency","العملة"),settings.currency||"AED"],[tr("runtime.export.weeklyRest","أيام العطلة الأسبوعية المضافة تلقائيًا"),weeklyRest.days,minutesToTime(weeklyRest.minutes),weeklyRest.amount],[tr("runtime.export.date","التاريخ"),tr("runtime.export.clockIn","الحضور"),tr("runtime.export.clockOut","الانصراف"),tr("runtime.export.breakHours","الاستراحة بالساعات"),tr("runtime.export.workMinutes","ساعات العمل بالدقائق"),tr("runtime.export.regularMinutes","الساعات العادية بالدقائق"),tr("runtime.export.overtimeMinutes","إجمالي الإضافي بالدقائق"),tr("runtime.export.carriedMinutes","الساعات المرحّلة بالدقائق"),tr("runtime.export.payableMinutes","الإضافي المستحق للصرف بالدقائق"),tr("runtime.export.overtimeRate","سعر أجر الساعة الإضافية"),tr("runtime.export.overtimePay","أجر الإضافي المصروف"),tr("runtime.rate.hourlyPrefix","سعر الساعة: "),tr("runtime.export.dailyPay","الأجر اليومي"),tr("runtime.export.notes","ملاحظات")],...selectedRecords.map(r=>[r.date,r.start,r.end,(Number(r.breakMinutes)||0)/60,r.netMinutes,r.regularMinutes,r.overtimeMinutes,Number(r.carryOvertimeMinutes)||0,Math.max(0,(Number(r.overtimeMinutes)||0)-(Number(r.carryOvertimeMinutes)||0)),recordOvertimeMultiplier(r),r.overtimePay,r.rate,r.pay,r.notes||""]),[],[tr("runtime.export.settlement","تسوية الترحيل الوارد"),tr("runtime.export.hours","الساعات"),tr("runtime.export.value","القيمة")],...carryIn.entries.map(entry=>[entry.date,minutesToTime(entry.minutes),entry.amount]),[tr("runtime.export.previousCarry","إجمالي المرحل من الشهر السابق"),minutesToTime(carryIn.minutes),carryIn.amount],[tr("runtime.export.currentMonth","إجمالي الشهر الحالي"),"",recordsPay],[tr("runtime.export.totalWithCarry","الإجمالي بعد إضافة الترحيل"),"","",recordsPay+carryIn.amount]];
  const csv="\uFEFF"+rows.map(row=>row.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(",")).join("\r\n");
  download("work-hours-report.csv",csv,"text/csv;charset=utf-8");
});
$("backupBtn").addEventListener("click",()=>download("work-hours-backup.json",JSON.stringify({records,settings},null,2),"application/json"));
$("restoreFile").addEventListener("change",async e=>{
  if(!requireWriteAccess()){e.target.value="";return;}
  const f=e.target.files[0];if(!f)return;
  try{
    const data=JSON.parse(await f.text());if(!Array.isArray(data.records))throw Error();
    if(!confirm("استعادة النسخة ستستبدل السجلات والإعدادات الحالية. هل تريد المتابعة؟"))return;
    const previousRecords=records,previousSettings=settings;
    records=data.records;settings={...DEFAULT_SETTINGS,...settings,...(data.settings||{}),rateMode:"monthly"};settings.monthlyRates=settings.monthlyRates||{};settings.monthlyOvertimeSettlements=settings.monthlyOvertimeSettlements||{};
    try{await window.WorkHoursAccount.saveData({records,settings});}
    catch(error){records=previousRecords;settings=previousSettings;throw error;}
    fillSettings();renderHistory();renderMiniSummary();showToast("تمت استعادة النسخة السحابية بنجاح.");
  }catch(error){showToast(error?.message||"ملف النسخة الاحتياطية غير صالح أو تعذر حفظه سحابيًا.","error");}
  e.target.value="";
});
let printingReport=false;
async function printCurrentReport(){
  if(printingReport)return;
  const name=(settings.workerName||"").trim();
  $("printWorkerHeader").textContent=name?"اسم العامل: "+name:"اسم العامل: غير محدد";
  const ads=getNativeAds();
  if(typeof ads?.printReport!=="function"){window.print();return;}
  printingReport=true;
  bannerPrinting=true;
  hideHistoryBanner(true);
  try{
    // Native PrintManager opens the actual print sheet first. Its return
    // lifecycle (not this click) determines whether a print ad is eligible.
    await new Promise(resolve=>requestAnimationFrame(resolve));
    const result=await ads.printReport();
    if(result?.started!==true)showToast(tr("runtime.print.unavailable","تعذر فتح الطباعة. حاول مرة أخرى."),"warning");
  }catch(error){
    showToast(tr("runtime.print.unavailable","تعذر فتح الطباعة. حاول مرة أخرى."),"error");
  }finally{printingReport=false;bannerPrinting=false;bannerLayoutChanged();}
}
$("printReport").addEventListener("click",printCurrentReport);
$("printReportBottom").addEventListener("click",printCurrentReport);
$("clearData").addEventListener("click",async()=>{
  if(!requireWriteAccess())return;
  if(!confirm("سيتم حذف جميع سجلات العمل من حسابك السحابي نهائيًا. هل أنت متأكد؟"))return;
  const previousRecords=records;
  records=[];
  try{
    await window.WorkHoursAccount.saveData({records,settings});
    window.WorkHoursActivity?.begin("reload");
    window.location.reload();
  }catch(error){
    records=previousRecords;
    showToast(error?.message||"تعذر حذف السجلات من السحابة. أُعيدت البيانات إلى الشاشة.","error");
  }
});
// Appearance themes are stored separately from work settings and backups.
const APP_THEMES = ["classic","premium"];
function applyAppTheme(theme, persistChoice=true){
  const selected=APP_THEMES.includes(theme)?theme:"classic";
  document.documentElement.dataset.appTheme=selected;
  document.querySelectorAll("[data-app-theme-choice]").forEach(button=>button.setAttribute("aria-pressed",String(button.dataset.appThemeChoice===selected)));
  const feedback=$("appearanceFeedback");
  if(feedback) feedback.textContent=selected==="classic"?"تم تفعيل التصميم الأصلي.":"تم تفعيل التصميم المالي الفاخر.";
  if(persistChoice){
    const previous=settings.appearanceTheme||"classic";
    settings.appearanceTheme=selected;
    saveSettings().catch(error=>{
      settings.appearanceTheme=previous;
      applyAppTheme(previous,false);
      showToast(error?.message||"تعذر حفظ مظهر التطبيق في السحابة.","error");
    });
  }
}
const savedAppTheme=settings.appearanceTheme||"classic";
applyAppTheme(savedAppTheme,false);
document.querySelectorAll("[data-app-theme-choice]").forEach(button=>button.addEventListener("click",()=>applyAppTheme(button.dataset.appThemeChoice,true)));
$("restoreOriginalTheme")?.addEventListener("click",()=>applyAppTheme("classic",true));
renderHistory();
window.WorkHoursActivity?.setStage?.("history");
renderMiniSummary();
fillSettings();
window.WorkHoursActivity?.setStage?.("settings");
prepareNativeAds();

if("serviceWorker" in navigator && location.protocol.startsWith("http") && !window.Capacitor?.isNativePlatform?.())window.addEventListener("load",()=>navigator.serviceWorker.register("./sw.js").catch(()=>{}));
// Expand/collapse the license panel without occupying the app toolbar.
const licenseToggle = $("licenseToggle");
const licenseDetails = $("licenseDetails");
if (licenseToggle && licenseDetails) {
  licenseToggle.addEventListener("click", () => {
    const expanded = licenseToggle.getAttribute("aria-expanded") !== "true";
    licenseToggle.setAttribute("aria-expanded", String(expanded));
    licenseDetails.hidden = !expanded;
  });
}

// زر عرض السجل بعد حفظ البيانات
const historyBtn = document.getElementById("showHistoryBtn");

if (historyBtn) {
  historyBtn.addEventListener("click", function () {
    showTab("history");
    document.getElementById("appScrollRegion")?.scrollTo({top:0,behavior:"smooth"});
  });
}

