const $ = id => document.getElementById(id);
const STORAGE_KEY = "work-hours-records-v1";
const SETTINGS_KEY = "work-hours-settings-v1";
const DEFAULT_SETTINGS = {normalHours:8, overtimeMultiplier:1, rateMode:"monthly", currency:"AED", monthlyRates:{}, monthlyOvertimeSettlements:{}};
let records = load(STORAGE_KEY, []);
const savedSettings = load(SETTINGS_KEY, {});
let settings = {...DEFAULT_SETTINGS, ...savedSettings};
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

function licenseCanWrite(){
  return Boolean(window.WorkHoursLicense && window.WorkHoursLicense.canWrite());
}

function showToast(message,type){
  const region=$("toastRegion");
  if(!region){console.warn(message);return;}
  const text=String(message||"");
  const kind=type||(/تم|نجاح|بنجاح/i.test(text)?"success":/انتهت|يتطلب|غير صالح|خطأ|مسجل بالفعل|يجب|يرجى|أدخل|لا يحتوي/i.test(text)?"error":"warning");
  const item=document.createElement("div");
  item.className="app-toast app-toast-"+kind;
  item.setAttribute("role",kind==="error"?"alert":"status");
  const icon=document.createElement("span");
  icon.className="app-toast-icon";
  icon.setAttribute("aria-hidden","true");
  icon.textContent=kind==="success"?"✓":kind==="error"?"!":"i";
  const copy=document.createElement("span");
  copy.className="app-toast-message";
  copy.textContent=text;
  const close=document.createElement("button");
  close.type="button";close.className="app-toast-close";close.setAttribute("aria-label","إغلاق الإشعار");close.textContent="×";
  close.addEventListener("click",()=>dismissToast(item));
  item.append(icon,copy,close);region.appendChild(item);
  requestAnimationFrame(()=>item.classList.add("is-visible"));
  const duration=kind==="error"?5200:3600;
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
    const kind=/تم|بنجاح/.test(message)?"success":/انتهت|يتطلب|غير صالح|خطأ|مسجل بالفعل|يجب|يرجى|أدخل/.test(message)?"error":"warning";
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
    : "انتهت التجربة أو صلاحية العمل دون اتصال. يمكنك عرض سجلاتك وتصديرها، لكن الإضافة والتعديل والحذف تتطلب ترخيصًا.";
  $("validation").style.color = "#b45309";
  return false;
}
function load(key, fallback){try{return JSON.parse(localStorage.getItem(key)) ?? fallback}catch{return fallback}}
function persist(){localStorage.setItem(STORAGE_KEY, JSON.stringify(records));syncReminderCompletion();}
function saveSettings(){localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))}
function todayISO(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`}
function minutesToTime(mins){const h=Math.floor(mins/60),m=mins%60;return `${h}:${String(m).padStart(2,"0")}`}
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
  if(n<=0)return "0× (لا توجد ساعات إضافية)";
  const formatted=Number.isInteger(n)?String(n):String(Number(n.toFixed(2)));
  const meaning=Math.abs(n-1)<0.000001?"سعر ساعة":Math.abs(n-1.5)<0.000001?"بسعر ساعة ونصف":Math.abs(n-2)<0.000001?"بسعر ساعتين":`مضاعف ${formatted} من سعر الساعة`;
  return `${formatted}× (${meaning})`;
}
function updateCurrencyLabels(){document.querySelectorAll("[data-currency-code]").forEach(el=>el.textContent=settings.currency||"AED")}
function populateCurrencyOptions(){
  const select=$("currency");if(!select)return;
  try{Intl.supportedValuesOf("currency").forEach(code=>{if(![...select.options].some(option=>option.value===code)){const option=document.createElement("option");option.value=code;option.textContent=code;select.appendChild(option);}})}catch{}
  const saved=settings.currency||"AED";if(saved&&! [...select.options].some(option=>option.value===saved)){const option=document.createElement("option");option.value=saved;option.textContent=saved;select.appendChild(option);}
}
function timeToMinutes(v){if(!v || !/^\d{2}:\d{2}$/.test(v))return NaN;const [h,m]=v.split(":").map(Number);return h*60+m}
function monthKey(date){return String(date).slice(0,7)}
function normalizeRecordDate(value){
  const raw=String(value??"").trim();
  if(!raw)return "";
  let match=raw.match(/^(\\d{4})-(\\d{1,2})-(\\d{1,2})/);
  let year,month,day;
  if(match){
    year=Number(match[1]);month=Number(match[2]);day=Number(match[3]);
  }else{
    match=raw.match(/^(\\d{1,2})[\\/.-](\\d{1,2})[\\/.-](\\d{4})$/);
    if(!match)return "";
    day=Number(match[1]);month=Number(match[2]);year=Number(match[3]);
  }
  const date=new Date(Date.UTC(year,month-1,day));
  if(date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return "";
  return `${year}-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")}`;
}
function daysInMonth(key){const [year,month]=key.split("-").map(Number);return new Date(year,month,0).getDate()}
function monthLabel(key){const [year,month]=key.split("-").map(Number);return new Intl.DateTimeFormat("ar",{month:"long",year:"numeric"}).format(new Date(year,month-1,1))}

const REMINDER_TOKEN_KEY = "work-hours-reminder-device-token-v1";
function getReminderSettings(){
  const saved=settings.reminder||{};
  return {enabled:Boolean(saved.enabled),time:(typeof saved.time==="string"&&/^([01]\d|2[0-3]):[0-5]\d$/.test(saved.time))?saved.time:"18:00",days:Array.isArray(saved.days)?[...new Set(saved.days.map(Number).filter(day=>Number.isInteger(day)&&day>=0&&day<=6))]:[0,1,2,3,4,5,6]};
}
function fillReminderSettings(){
  const reminder=getReminderSettings();
  $("reminderEnabled").checked=reminder.enabled;
  $("reminderTime").value=reminder.time;
  document.querySelectorAll("[data-reminder-day]").forEach(input=>input.checked=reminder.days.includes(Number(input.value)));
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
  const reminder=getReminderSettings();
  return {...reminder,timezone:reminderTimezone()};
}
async function reminderApi(action,body,token){
  const response=await fetch("/api/reminders/"+action,{
    method:action==="config"?"GET":"POST",
    headers:action==="config"?{}:{"Content-Type":"application/json","Authorization":"Bearer "+(token||getReminderToken())},
    body:action==="config"?undefined:JSON.stringify(body||{}),
    cache:"no-store"
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error||"تعذر الاتصال بخدمة التذكير.");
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
    completedToday:records.some(record=>record.date===todayISO())
  },token);
  return result;
}
async function updateReminderPermissionStatus(){
  const status=$("reminderPermissionStatus"),button=$("enableReminderNotifications");
  if(!status||!button)return;
  if(!("Notification" in window)){status.textContent="هذا المتصفح لا يدعم إشعارات الهاتف.";button.disabled=true;button.textContent="غير مدعوم";return;}
  if(Notification.permission==="denied"){status.textContent="الإشعارات محظورة. اسمح بها من إعدادات الموقع في المتصفح.";button.disabled=true;button.textContent="الإشعارات محظورة";return;}
  if(Notification.permission!=="granted"){status.textContent="اسمح بالإشعارات لربط هاتفك بخدمة التذكير.";button.disabled=false;button.textContent="السماح بالإشعارات";return;}
  try{
    const registration=await getPushRegistration();
    const subscription=await registration.pushManager.getSubscription();
    if(subscription){
      status.textContent="إشعارات الهاتف مفعّلة لهذا الجهاز.";
      button.disabled=true;button.textContent="الإشعارات مفعّلة";
    }else{
      status.textContent="تم السماح بالإشعارات. اضغط لربط هذا الجهاز بخدمة التذكير.";
      button.disabled=false;button.textContent="إكمال تفعيل التذكير";
    }
  }catch(error){
    status.textContent=error.message||"تعذر التحقق من دعم الإشعارات.";
    button.disabled=true;button.textContent="غير متاح";
  }
}
$("reminderEnabled").addEventListener("change",()=>{
  $("reminderOptions").classList.toggle("is-disabled",!$("reminderEnabled").checked);
});
$("enableReminderNotifications").addEventListener("click",async()=>{
  const button=$("enableReminderNotifications"),feedback=$("reminderFeedback");
  button.disabled=true;feedback.textContent="جارٍ إعداد إشعارات الهاتف...";
  try{
    if(!("Notification" in window))throw new Error("هذا المتصفح لا يدعم إشعارات الهاتف.");
    const permission=Notification.permission==="granted"?"granted":await Notification.requestPermission();
    if(permission!=="granted")throw new Error("لم يتم السماح بالإشعارات. تحقق من إعدادات المتصفح.");
    const config=await reminderApi("config");
    if(!config.publicKey||!config.configured)throw new Error("خدمة الإشعارات على الخادم تحتاج إلى إكمال إعداد مفاتيح الحماية أولًا.");
    const registration=await getPushRegistration();
    let subscription=await registration.pushManager.getSubscription();
    if(!subscription){
      subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:base64UrlToBytes(config.publicKey)});
    }
    await syncPushSubscription(subscription);
    feedback.textContent="تم ربط هذا الجهاز بخدمة التذكير. ستصل الإشعارات في الموعد حتى عند إغلاق التطبيق.";
  }catch(error){feedback.textContent=error.message||"تعذر تفعيل الإشعارات.";}
  await updateReminderPermissionStatus();
});
$("saveReminderSettings").addEventListener("click",async()=>{
  const enabled=$("reminderEnabled").checked;
  const time=$("reminderTime").value;
  const days=[...document.querySelectorAll("[data-reminder-day]:checked")].map(input=>Number(input.value));
  if(enabled&&(!time||!days.length)){$("reminderFeedback").textContent="اختر وقت التذكير ويومًا واحدًا على الأقل.";return;}
  settings={...settings,reminder:{enabled,time:time||"18:00",days}};
  saveSettings();
  $("reminderOptions").classList.toggle("is-disabled",!enabled);
  try{
    const token=localStorage.getItem(REMINDER_TOKEN_KEY);
    if(token&&"serviceWorker" in navigator){
      const registration=await getPushRegistration();
      const subscription=await registration.pushManager.getSubscription();
      if(subscription)await reminderApi("settings",reminderPayload(),token);
      else if(enabled)throw new Error("احفظ الإعدادات أولًا، ثم اضغط «السماح بالإشعارات» لربط الهاتف.");
    }else if(enabled){
      throw new Error("اضغط «السماح بالإشعارات» لربط الهاتف أولًا.");
    }
    $("reminderFeedback").textContent=enabled?"تم حفظ إعدادات التذكير على الخادم.":"تم حفظ الإعدادات وإيقاف التذكير.";
  }catch(error){$("reminderFeedback").textContent=error.message||"تم حفظ الإعدادات محليًا، لكن تعذر تحديث الخادم.";}
  updateReminderPermissionStatus();
});
async function syncReminderCompletion(){
  const token=localStorage.getItem(REMINDER_TOKEN_KEY);
  if(!token)return;
  try{
    const registration=await getPushRegistration();
    if(!await registration.pushManager.getSubscription())return;
    const date=todayISO(),completed=records.some(record=>record.date===date);
    await reminderApi(completed?"complete":"incomplete",{date},token);
  }catch(error){console.warn("Could not sync today's reminder completion:",error);}
}
async function initializeReminderPush(){
  if(!("Notification" in window)||Notification.permission!=="granted")return;
  try{
    const registration=await getPushRegistration();
    const subscription=await registration.pushManager.getSubscription();
    if(subscription){
      const token=localStorage.getItem(REMINDER_TOKEN_KEY);
      if(token){
        await reminderApi("settings",reminderPayload(),token);
        await syncReminderCompletion();
      }else{
        await syncPushSubscription(subscription);
      }
    }
  }catch(error){console.warn("Reminder push initialization:",error);}
  updateReminderPermissionStatus();
}
if("Notification" in window)initializeReminderPush();

function showTab(tab){document.querySelectorAll(".tab").forEach(b=>b.classList.toggle("active",b.dataset.tab===tab));document.querySelectorAll(".page").forEach(p=>p.classList.toggle("active",p.id===tab));if(tab==="history")renderHistory();if(tab==="settings")fillSettings()}
if("serviceWorker" in navigator)navigator.serviceWorker.addEventListener("message",event=>{if(event.data?.type==="OPEN_WORK_HOURS_HOME")showTab("home");});
document.querySelectorAll(".tab").forEach(b=>b.addEventListener("click",()=>showTab(b.dataset.tab)));

$("todayLabel").textContent=new Intl.DateTimeFormat("ar",{dateStyle:"full"}).format(new Date());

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
  return rate;
}
function storeMonthlySalary(){
  if(!requireWriteAccess())return;
  const key=$("salaryMonth").value;
  const raw=$("monthlySalary").value;
  if(!key || raw==="" || !Number.isFinite(Number(raw)) || Number(raw)<0)return;
  const rate=updateCalculatedRate();
  settings.monthlyRates[key]={salary:Number(raw),days:daysInMonth(key),dailyHours:Number(settings.normalHours),hourlyRate:rate};
  saveSettings();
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
  const rate=updateCalculatedRate();
  if(Number.isFinite(rate) && $("monthlySalary").value!=="")storeMonthlySalary();
  return rate;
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
  if(!value){display.textContent="اختر التاريخ";return;}
  const [year,month,day]=value.split("-");
  display.textContent=`${day}/${month}/${year}`;
}
$("workDate").addEventListener("change",()=>{updateWorkDateDisplay();if(!isEditingRecord)syncSalaryMonthToWorkDate();});
$("workDate").value=todayISO();
updateWorkDateDisplay();
$("monthFilter").value=todayISO().slice(0,7);
$("historyStartDate").value=todayISO().slice(0,8)+"01";
$("historyEndDate").value=todayISO();
populateSalaryMonths(monthKey(todayISO()));

function calculate(){
  $("validation").textContent="";$("validation").style.color="";
  const start=timeToMinutes($("startTime").value),end0=timeToMinutes($("endTime").value);
  const rate=isEditingRecord && editingOriginalRate!==null ? editingOriginalRate : getEffectiveRate(),breakM=Number($("breakMinutes").value||0);
  if(!Number.isFinite(start)||!Number.isFinite(end0)){$("validation").textContent="يرجى إدخال وقت حضور وانصراف صحيح.";return null;}
  let end=end0;if(end<=start)end+=1440;
  const gross=end-start;
  if(breakM<0||breakM>=gross){$("validation").textContent="مدة الاستراحة يجب أن تكون أقل من مدة الدوام.";return null;}
  if(!Number.isFinite(rate)||rate<0){$("validation").textContent="أدخل الراتب الشهري لهذا الشهر وتأكد من عدد ساعات العمل اليومية في الإعدادات.";return null;}
  const net=gross-breakM,normal=Math.round(Number(settings.normalHours)*60);
  const regular=Math.min(net,normal),overtime=Math.max(0,net-normal);
  const overtimeMultiplier=overtime<=0?0:(isEditingRecord&&Number(editingOriginalMultiplier)>=1?Number(editingOriginalMultiplier):(Number(settings.overtimeMultiplier)||1));
  const regularPay=regular/60*rate,overtimePay=overtime/60*rate*overtimeMultiplier;
  currentCalc={overtimeMultiplier,date:$("workDate").value,start:$("startTime").value,end:$("endTime").value,breakMinutes:breakM,rate,rateMode:"monthly",rateMonth:$("salaryMonth").value,monthlySalary:Number($("monthlySalary").value),notes:$("notes").value.trim(),netMinutes:net,regularMinutes:regular,overtimeMinutes:overtime,pay:regularPay+overtimePay,overtimePay};
  $("netHours").textContent=minutesToTime(net);$("dailyPay").textContent=moneyAmount(currentCalc.pay);
  $("regularHours").textContent=minutesToTime(regular);$("overtimeHours").textContent=minutesToTime(overtime);$("overtimePay").textContent=moneyAmount(overtimePay);
  $("result").classList.remove("hidden");return currentCalc;
}
$("calculateBtn").addEventListener("click",()=>{if(calculate()) $("result").scrollIntoView({behavior:"smooth",block:"center"});});
$("workForm").addEventListener("submit",e=>{
  e.preventDefault();if(!requireWriteAccess())return;
  const existingId=$("recordId").value;
  const selectedDate=$("workDate").value;
  const duplicate=records.find(r=>r.date===selectedDate&&String(r.id)!==String(existingId));
  if(duplicate){
    $("validation").textContent="هذا اليوم مسجل بالفعل. يمكنك تعديل بياناته من سجل الأيام في التقارير.";
    $("validation").style.color="#b45309";
    return;
  }
  const c=calculate();if(!c)return;
  const id=existingId||crypto.randomUUID?.()||String(Date.now());
  const oldIndex=records.findIndex(r=>String(r.id)===String(id));
  const item={...c,id};
  if(oldIndex>=0)records[oldIndex]=item;else records.push(item);
  records.sort((a,b)=>b.date.localeCompare(a.date));persist();resetForm();renderMiniSummary();
  $("validation").textContent="تم حفظ سجل اليوم بنجاح.";
$("validation").style.color="#16834b";

const historyBtn = document.getElementById("showHistoryBtn");
if (historyBtn) {
  historyBtn.style.display = "block";
}
});
function resetForm(){
  isEditingRecord=false;editingOriginalRate=null;editingOriginalMultiplier=null;$("recordId").value="";$("notes").value="";$("workDate").value=todayISO();updateWorkDateDisplay();
  $("result").classList.add("hidden");$("saveBtn").textContent="حفظ سجل اليوم";
  $("monthlySalary").dataset.dirty="";syncSalaryMonthToWorkDate();currentCalc=null;
}
function fillSettings(){
  $("normalHours").value=settings.normalHours;$("overtimeMultiplier").value=settings.overtimeMultiplier;
  populateCurrencyOptions();$("currency").value=settings.currency||"AED";updateCurrencyLabels();
  fillReminderSettings();
}
$("settingsForm").addEventListener("submit",e=>{
  e.preventDefault();if(!requireWriteAccess())return;
  const nextCurrency=$("currency").value||"AED";
  if(records.length&&nextCurrency!==(settings.currency||"AED")&&!confirm("تغيير العملة سيغيّر رمز العملة المعروض لجميع سجلاتك السابقة أيضًا، دون تحويل قيمها. هل تريد المتابعة؟")){$("currency").value=settings.currency||"AED";return;}
  settings={...settings,normalHours:Number($("normalHours").value),overtimeMultiplier:Number($("overtimeMultiplier").value),currency:nextCurrency};
  updateCurrencyLabels();
  saveSettings();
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
  return records.filter(r=>!month||normalizeRecordDate(r.date).startsWith(month));
}
function getMonthFinancials(key,list,override){
  const saved=override||settings.monthlyOvertimeSettlements[key]||{};
  const basePay=list.reduce((sum,r)=>sum+Number(r.pay||0),0);
  const baseOvertimeMinutes=list.reduce((sum,r)=>sum+Number(r.overtimeMinutes||0),0);
  const baseOvertimePay=list.reduce((sum,r)=>sum+Number(r.overtimePay||0),0);
  const carryInMinutes=Math.round(Math.max(0,Number(saved.carryInHours)||0)*60);
  const carryOutMinutes=Math.round(Math.max(0,Number(saved.carryOutHours)||0)*60);
  const previousDate=new Date(Number(key.slice(0,4)),Number(key.slice(5,7))-2,1);
  const previousKey=`${previousDate.getFullYear()}-${String(previousDate.getMonth()+1).padStart(2,"0")}`;
  const previousSettlement=settings.monthlyOvertimeSettlements[previousKey]||{};
  const previousCarryHours=Number(previousSettlement.carryOutHours)||0;
  let carryInValue=Number(saved.carryInValue);
  if(!Number.isFinite(carryInValue)||carryInValue<0){
    if(Math.abs(previousCarryHours-(carryInMinutes/60))<0.0001&&Number.isFinite(Number(previousSettlement.carryOutValue))){
      carryInValue=Number(previousSettlement.carryOutValue);
    }else if(Math.abs(previousCarryHours-(carryInMinutes/60))<0.0001&&carryInMinutes>0){
      const previousRecords=records.filter(r=>String(r.date||"").startsWith(previousKey));
      const previousOvertimeMinutes=previousRecords.reduce((sum,r)=>sum+Number(r.overtimeMinutes||0),0);
      const previousOvertimePay=previousRecords.reduce((sum,r)=>sum+Number(r.overtimePay||0),0);
      carryInValue=previousOvertimeMinutes>0
        ? (carryInMinutes/60)*(previousOvertimePay/(previousOvertimeMinutes/60))
        : 0;
    }else{
      carryInValue=0;
    }
  }
  const availableMinutes=baseOvertimeMinutes+carryInMinutes;
  const valid=carryOutMinutes<=availableMinutes;
  const appliedCarryOut=Math.min(carryOutMinutes,availableMinutes);
  const payableMinutes=Math.max(0,availableMinutes-appliedCarryOut);
  const totalAvailableValue=baseOvertimePay+carryInValue;
  const overtimeValuePerHour=availableMinutes>0?totalAvailableValue/(availableMinutes/60):0;
  const carryOutValue=availableMinutes>0?(appliedCarryOut/availableMinutes)*totalAvailableValue:0;
  const adjustedPay=basePay+carryInValue-carryOutValue;
  return {basePay,baseOvertimeMinutes,baseOvertimePay,carryInMinutes,carryInValue,carryOutMinutes,carryOutValue,availableMinutes,payableMinutes,overtimeValuePerHour,adjustedPay,valid};
}
function renderSettlementPreview(){
  const list=monthRecords();
  if($("historyFilterMode").value==="range"){
    $("totalPay").textContent=moneyAmount(list.reduce((sum,r)=>sum+Number(r.pay||0),0));
    return;
  }
  const key=$("monthFilter").value;
  if(!key){
    $("totalPay").textContent=moneyAmount(list.reduce((sum,r)=>sum+Number(r.pay||0),0));
    return;
  }
  const summary=getMonthFinancials(key,list,{carryInHours:$("carryInHours").value,carryOutHours:$("carryOutHours").value});
  $("earnedOvertime").textContent=minutesToTime(summary.baseOvertimeMinutes);
  $("availableOvertime").textContent=minutesToTime(summary.availableMinutes);
  $("payableOvertime").textContent=minutesToTime(summary.payableMinutes);
  $("settlementRate").textContent=money(summary.overtimeValuePerHour);
  $("settlementError").textContent=summary.valid?"":"ساعات الترحيل للقادم لا يمكن أن تتجاوز إجمالي الأوفر تايم المتاح.";
  $("settlementError").classList.toggle("hidden",summary.valid);
  $("totalPay").textContent=moneyAmount(summary.adjustedPay);
}
function renderHistory(){
  const isRange=$("historyFilterMode").value==="range";
  const key=$("monthFilter").value,list=monthRecords(),mins=list.reduce((s,r)=>s+r.netMinutes,0);
  $("monthFilterGroup").classList.toggle("hidden",isRange);
  $("dateRangeFilter").classList.toggle("hidden",!isRange);
  $("historyFilterError").textContent=isRange&&$("historyStartDate").value&&$("historyEndDate").value&&$("historyStartDate").value>$("historyEndDate").value
    ?"تاريخ البداية يجب أن يكون قبل تاريخ النهاية أو مساويًا له.":"";
  $("historyFilterError").classList.toggle("hidden",!$("historyFilterError").textContent);
  if(!isRange){
    const settlement=settings.monthlyOvertimeSettlements[key]||{carryInHours:0,carryOutHours:0};
    $("carryInHours").value=settlement.carryInHours??0;
    $("carryOutHours").value=settlement.carryOutHours??0;
  }
  // Keep the settlement panel visible in every entry path.
  // Range reports do not support monthly settlement, so show an explanation
  // and hide only the month-specific controls.
  $("settlementRangeNotice").classList.toggle("hidden",!isRange);
  $("settlementControls").classList.toggle("hidden",isRange);
  $("settlementError").classList.add("hidden");
  $("emptyState").textContent=isRange?"لا توجد سجلات ضمن الفترة المحددة.":"لا توجد سجلات لهذا الشهر بعد.";
  $("totalHours").textContent=minutesToTime(mins);$("totalDays").textContent=list.length;$("recordsCount").textContent=list.length+" سجل";
  $("recordsList").innerHTML=list.map(r=>{
    const note=r.notes?'<div class="record-meta">'+escapeHtml(r.notes)+'</div>':'';
    const weekday=new Intl.DateTimeFormat("ar",{weekday:"long"}).format(new Date(r.date+"T12:00:00"));
    const multiplier=recordOvertimeMultiplier(r);
    return '<article class="record"><div><div class="record-date">'+weekday+' · '+escapeHtml(r.date)+'</div><div class="record-meta">'+escapeHtml(r.start)+' – '+escapeHtml(r.end)+' · صافي '+minutesToTime(r.netMinutes)+' · استراحة '+(Number(r.breakMinutes)||0)+' د · سعر الساعة '+money(r.rate)+'</div><div class="record-meta">سعر أجر الساعة الإضافية: <strong>'+escapeHtml(overtimeMultiplierLabel(multiplier))+'</strong></div>'+note+'</div><div class="record-pay">'+money(r.pay)+'</div><div class="record-actions"><button class="small-btn" data-edit="'+escapeHtml(r.id)+'">تعديل</button><button class="small-btn" data-edit-multiplier="'+escapeHtml(r.id)+'">تعديل السعر</button><button class="small-btn delete" data-delete="'+escapeHtml(r.id)+'">حذف</button></div></article>';
  }).join("");
  $("emptyState").style.display=list.length?"none":"block";
  renderSettlementPreview();
}
$("carryInHours").addEventListener("input",renderSettlementPreview);
$("carryOutHours").addEventListener("input",renderSettlementPreview);
$("saveSettlement").addEventListener("click",()=>{
  if(!requireWriteAccess())return;
  const key=$("monthFilter").value;
  if(!key)return;
  const settlement={carryInHours:Number($("carryInHours").value||0),carryOutHours:Number($("carryOutHours").value||0)};
  if(!Number.isFinite(settlement.carryInHours)||!Number.isFinite(settlement.carryOutHours)||settlement.carryInHours<0||settlement.carryOutHours<0){
    $("settlementError").textContent="";
    $("settlementError").classList.add("hidden");
    showToast("أدخل عدد ساعات صحيحًا لا يقل عن صفر.","error");
    return;
  }
  const summary=getMonthFinancials(key,monthRecords(),settlement);
  if(!summary.valid){
    $("settlementError").textContent="";
    $("settlementError").classList.add("hidden");
    showToast("ساعات الترحيل للقادم لا يمكن أن تتجاوز إجمالي الأوفر تايم المتاح.","error");
    return;
  }
  settlement.carryInValue=summary.carryInValue;
  settlement.carryOutValue=summary.carryOutValue;
  settings.monthlyOvertimeSettlements[key]=settlement;
  saveSettings();
  renderHistory();
  renderMiniSummary();
  $("settlementSaved").textContent="";
  $("settlementError").textContent="";
  $("settlementError").classList.add("hidden");
  showToast("تم حفظ تسوية هذا الشهر.","success");
});
function escapeHtml(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
$("recordsList").addEventListener("click",e=>{
  const edit=e.target.dataset.edit,editMultiplier=e.target.dataset.editMultiplier,del=e.target.dataset.delete;
  if(editMultiplier){
    if(!requireWriteAccess())return;
    const r=records.find(x=>x.id===editMultiplier);if(!r)return;
    if((Number(r.overtimeMinutes)||0)<=0){showToast("هذا اليوم لا يحتوي على ساعات إضافية، لذلك معامله 0× ولا يحتاج إلى تعديل.");return;}
    const current=recordOvertimeMultiplier(r);
    const entered=prompt(`سعر أجر الساعة الإضافية لهذا اليوم.\n1 = سعر ساعة\n1.5 = سعر ساعة ونصف\n2 = بسعر ساعتين`,String(current));
    if(entered===null)return;
    const multiplier=Number(entered);
    if(!Number.isFinite(multiplier)||multiplier<1||multiplier>5){showToast("أدخل معاملًا صحيحًا من 1 إلى 5.");return;}
    const regularPay=(Number(r.regularMinutes)||0)/60*Number(r.rate||0);
    const overtimePay=(Number(r.overtimeMinutes)||0)/60*Number(r.rate||0)*multiplier;
    r.overtimeMultiplier=multiplier;r.overtimePay=overtimePay;r.pay=regularPay+overtimePay;
    persist();renderHistory();renderMiniSummary();
    return;
  }
  if(edit){
    if(!requireWriteAccess())return;
    const r=records.find(x=>x.id===edit);if(!r)return;
    showTab("home");isEditingRecord=true;$("recordId").value=r.id;$("workDate").value=r.date;updateWorkDateDisplay();
    $("startTime").value=r.start;$("endTime").value=r.end;$("breakMinutes").value=r.breakMinutes;
    editingOriginalRate=Number(r.rate);editingOriginalMultiplier=recordOvertimeMultiplier(r);
    const recordMonth=monthKey(r.date);
    if(!$("salaryMonth").querySelector(`option[value="${recordMonth}"]`))populateSalaryMonths(recordMonth);
    $("salaryMonth").value=recordMonth;$("monthlySalary").dataset.dirty="";$("monthlySalary").value=settings.monthlyRates[recordMonth]?.salary ?? "";
    updateSalaryMonthInfo();
    $("notes").value=r.notes||"";$("saveBtn").textContent="حفظ التعديلات";calculate();
    window.scrollTo({top:0,behavior:"smooth"});
  }
  if(del&&!requireWriteAccess())return;
  if(del&&confirm("هل تريد حذف هذا السجل؟")){records=records.filter(r=>r.id!==del);persist();renderHistory();renderMiniSummary();}
});
$("monthFilter").addEventListener("change",renderHistory);
$("historyFilterMode").addEventListener("change",renderHistory);
$("historyStartDate").addEventListener("change",renderHistory);
$("historyEndDate").addEventListener("change",renderHistory);
function renderMiniSummary(){
  const month=todayISO().slice(0,7),list=records.filter(r=>r.date.startsWith(month));
  const financials=getMonthFinancials(month,list);
  $("monthDays").textContent=list.length;$("monthHours").textContent=minutesToTime(list.reduce((s,r)=>s+r.netMinutes,0));$("monthPay").textContent=moneyAmount(financials.adjustedPay);
}
function download(name,content,type){
  const blob=new Blob([content],{type}),url=URL.createObjectURL(blob),a=document.createElement("a");
  a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
$("exportCsv").addEventListener("click",()=>{
  const selectedRecords=monthRecords();
  const rows=[["العملة",settings.currency||"AED"],["التاريخ","الحضور","الانصراف","الاستراحة بالدقائق","ساعات العمل بالدقائق","الساعات العادية بالدقائق","الإضافي بالدقائق","سعر أجر الساعة الإضافية","أجر الساعات الإضافية","سعر الساعة","الأجر اليومي","ملاحظات"],...selectedRecords.map(r=>[r.date,r.start,r.end,r.breakMinutes,r.netMinutes,r.regularMinutes,r.overtimeMinutes,recordOvertimeMultiplier(r),r.overtimePay,r.rate,r.pay,r.notes||""])];
  if($("historyFilterMode").value!=="range"){
    const summary=getMonthFinancials($("monthFilter").value,selectedRecords);
    rows.push([],["ملخص تسوية الأوفر تايم","ساعات"],["أوفر تايم الشهر",minutesToTime(summary.baseOvertimeMinutes)],["مرحل من الشهر السابق",minutesToTime(summary.carryInMinutes)],["إجمالي المتاح",minutesToTime(summary.availableMinutes)],["مرحل إلى الشهر القادم",minutesToTime(summary.carryOutMinutes)],["المستحق للصرف",minutesToTime(summary.payableMinutes)],["متوسط قيمة ساعة الأوفر تايم",money(summary.overtimeValuePerHour)],["إجمالي الأجر بعد التسوية",money(summary.adjustedPay)]);
  }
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
    records=data.records;settings={...DEFAULT_SETTINGS,...settings,...(data.settings||{}),rateMode:"monthly"};settings.monthlyRates=settings.monthlyRates||{};settings.monthlyOvertimeSettlements=settings.monthlyOvertimeSettlements||{};
    persist();saveSettings();fillSettings();renderHistory();renderMiniSummary();showToast("تمت استعادة النسخة بنجاح.");
  }catch{showToast("ملف النسخة الاحتياطية غير صالح.");}
  e.target.value="";
});
$("printReport").addEventListener("click",()=>window.print());
$("clearData").addEventListener("click",()=>{if(!requireWriteAccess())return;if(confirm("سيتم حذف جميع السجلات من هذا الجهاز، ثم إعادة تحميل التطبيق. هل أنت متأكد؟")){records=[];persist();window.location.reload();}});
renderMiniSummary();fillSettings();

if("serviceWorker" in navigator && location.protocol.startsWith("http"))window.addEventListener("load",()=>navigator.serviceWorker.register("./sw.js").catch(()=>{}));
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
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
}
