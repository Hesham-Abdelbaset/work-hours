const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const app=fs.readFileSync(path.join(root,'app.js'),'utf8');
const start=app.indexOf('function dailyRecordIcon('),end=app.indexOf('function renderHistory(){',start);
assert(start!==-1&&end>start,'daily card render functions');
function fixture(lang='en'){
  const locale=JSON.parse(fs.readFileSync(path.join(root,'locales',lang+'.json'),'utf8'));
  const tr=(k,f)=>locale[k]??f;
  const c=vm.createContext({tr,window:{WorkHoursI18n:{getLanguage:()=>lang}},settings:{currency:'AED'},getWeeklyRestRate:()=>20,
    escapeHtml:s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x])),
    minutesToTime:m=>Math.floor(m/60)+':'+String(m%60).padStart(2,'0'),
    moneyAmount:n=>Number(n||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}),
    recordClockLabel:t=>t,breakDurationLabel:m=>m+' min',
    recordOvertimeMultiplier:r=>r.overtimeMinutes?r.overtimeMultiplier:0,
    overtimeMultiplierLabel:n=>n+'×'
  });
  vm.runInContext(app.slice(start,end),c);
  return c;
}
const base={id:'r-1',date:'2027-01-02',start:'07:00',end:'16:00',breakMinutes:60,netMinutes:480,regularMinutes:480,overtimeMinutes:0,rate:7.2580645161,pay:58.064516128,overtimeMultiplier:1,overtimePay:0,carryOvertimeMinutes:0};
test('normal day shows exact saved amount, base rate, net time, no overtime and all actions',()=>{
  const c=fixture(),before=structuredClone(base),html=c.renderDailyRecordCard(base,'Saturday');
  assert.match(html,/58\.06/);assert.match(html,/7\.26/);assert.match(html,/≈/);assert.match(html,/No overtime/);
  assert.match(html,/07:00/);assert.match(html,/16:00/);assert.match(html,/class="dr-time-arrow"/);assert.doesNotMatch(html,/dr-net-chip|60 min/);
  assert.match(html,/Hours and pay summary/);assert.match(html,/dr-summary-total"><bdi dir="ltr">8<\/bdi> hours/,'net hours remain in the header');
  assert.match(html,/data-edit="r-1"/);assert.match(html,/data-edit-multiplier="r-1"/);assert.match(html,/data-delete="r-1"/);
  assert.doesNotMatch(html,/dr-badge/);
  assert.deepEqual(base,before,'render does not change the record');
});
test('overtime and carry remain separate; total is not replaced by gross hours times the rate',()=>{
  const c=fixture(),r={...base,rate:20,netMinutes:660,regularMinutes:480,overtimeMinutes:180,carryOvertimeMinutes:120,overtimeMultiplier:2,pay:200,overtimePay:40,notes:'<script>bad</script>',settlementNotes:'carry memo'};
  const html=c.renderDailyRecordCard(r,'Saturday');
  assert.match(html,/200\.00/);assert.match(html,/40\.00/);assert.match(html,/Carried-over hours/);assert.match(html,/payable overtime/);assert.match(html,/× 2/);
  assert.match(html,/&lt;script&gt;bad&lt;\/script&gt;/);assert.doesNotMatch(html,/<script>/);assert.match(html,/carry memo/);
  assert.deepEqual(r,{...base,rate:20,netMinutes:660,regularMinutes:480,overtimeMinutes:180,carryOvertimeMinutes:120,overtimeMultiplier:2,pay:200,overtimePay:40,notes:'<script>bad</script>',settlementNotes:'carry memo'});
});
test('configured rest day displays actual base and recorded pay and never invents actions',()=>{
  const c=fixture();
  const quiet=c.renderDailyRestCard('2027-01-03','Sunday',[],480,160,0,0);
  assert.match(quiet,/Weekly rest day/);assert.match(quiet,/160\.00/);assert.match(quiet,/No work record/);
  assert.match(quiet,/data-rest-details="2027-01-03"/);assert.doesNotMatch(quiet,/data-edit=/);
  const r={...base,rate:20,netMinutes:60,regularMinutes:0,overtimeMinutes:60,overtimeMultiplier:2,pay:40,overtimePay:40};
  const work=c.renderDailyRestCard('2027-01-03','Sunday',[r],480,160,60,40);
  assert.match(work,/200\.00/);assert.match(work,/Recorded work pay/);assert.match(work,/data-edit="r-1"/);
});
test('all three languages include the daily-card text and nested action targeting',()=>{
  for(const lang of ['ar','en','ur']){
    const c=fixture(lang),html=c.renderDailyRecordCard(base,'Day');
    assert.match(html,/dr-summary-heading/);assert(!html.includes('undefined'));
  }
  assert.match(app,/e\.target\.closest\("button\[data-edit\],button\[data-edit-multiplier\],button\[data-delete\]"\)/);
});

test('14-hour statement follows the requested order without boxes',()=>{
  const c=fixture('ar'),rate=7.2580645161;
  const r={...base,netMinutes:840,regularMinutes:480,overtimeMinutes:360,rate,pay:14*rate,overtimePay:6*rate,overtimeMultiplier:1};
  const html=c.renderDailyRecordCard(r,'السبت');
  assert.match(html,/dr-summary-total"><bdi dir="ltr">14<\/bdi> ساعة/);
  assert.match(html,/dr-line-regular"><span class="dr-line-hours"><bdi dir="ltr">8<\/bdi> ساعات أساسية[\s\S]*?7\.26[\s\S]*?سعر الساعة/);
  assert.match(html,/dr-line-overtime"><span class="dr-line-hours"><bdi dir="ltr">6<\/bdi> ساعات إضافية[\s\S]*?7\.26[\s\S]*?سعر الساعة الإضافية/);
  assert.match(html,/dr-line-factor"[\s\S]*?المعامل[\s\S]*?×1[\s\S]*?=[\s\S]*?سعر ساعة الإضافي/);
  assert(html.indexOf('dr-line-regular')<html.indexOf('dr-line-overtime')&&html.indexOf('dr-line-overtime')<html.indexOf('dr-line-factor'));
  assert.doesNotMatch(html,/dr-grid|dr-metric|dr-ot-money-grid|dr-overtime-tag/);
  const empty=c.renderDailyRecordCard(base,'السبت');
  assert.match(empty,/لا توجد ساعات إضافية/);assert.doesNotMatch(empty,/dr-line-factor|dr-line-overtime/);
});
test('carried hours are disclosed, and only the payable hours multiply by the effective OT rate',()=>{
  const c=fixture(),r={...base,rate:20,netMinutes:660,regularMinutes:480,overtimeMinutes:180,carryOvertimeMinutes:120,overtimeMultiplier:2,pay:200,overtimePay:40};
  const html=c.renderDailyRecordCard(r,'Saturday');
  assert.match(html,/dr-line-overtime"><span class="dr-line-hours"><bdi dir="ltr">1<\/bdi> hour payable overtime[\s\S]*?40\.00/);
  assert.match(html,/Total overtime[\s\S]*?<bdi dir="ltr">3<\/bdi> hours/);
  assert.match(html,/Carried-over hours[\s\S]*?<bdi dir="ltr">2<\/bdi> hours/);
  assert.match(html,/dr-line-factor[\s\S]*?×2/);
  assert.match(html,/dr-pay-amount"><bdi dir="ltr">200\.00/);
  const rest=c.renderDailyRestCard('2027-01-03','Sunday',[{...r,regularMinutes:0,pay:40}],480,160,180,40);
  assert.match(rest,/dr-line-aggregate[\s\S]*?Overtime pay due/,'aggregate rest shows actual pay, not one invented rate');
});
test('fractional hours and alternate multipliers retain exact stored rates and display values',()=>{
  const c=fixture(),r={...base,rate:20,netMinutes:570,regularMinutes:480,overtimeMinutes:90,overtimeMultiplier:1.5,pay:205,overtimePay:45};
  const html=c.renderDailyRecordCard(r,'Saturday');
  assert.match(html,/dr-summary-total"><bdi dir="ltr">9:30<\/bdi> hours/);
  assert.match(html,/dr-line-overtime[\s\S]*?1:30[\s\S]*?30\.00/);
  assert.match(html,/dr-line-factor[\s\S]*?×1\.5/);
  assert.match(html,/dr-pay-amount"><bdi dir="ltr">205\.00/);
});
