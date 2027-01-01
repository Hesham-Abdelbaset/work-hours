const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const app=fs.readFileSync("app.js","utf8");
const html=fs.readFileSync("index.html","utf8");
const start=app.indexOf("function renderHistoryPayBreakdown(");
const end=app.indexOf("function getHistoryCreditedHours(",start);
function fixture(){
  const ids=["historyPayBreakdown","historyPeriodPayLabel","historyCarryPay","historyPeriodPay"];
  const nodes=Object.fromEntries(ids.map(id=>[id,{dataset:{},hidden:true,textContent:""}]));
  const money=(v)=>Number(v).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
  const context=vm.createContext({$:id=>nodes[id],tr:(key,fallback)=>fallback,moneyAmount:money});
  vm.runInContext(app.slice(start,end),context);
  return {nodes,render:context.renderHistoryPayBreakdown};
}
test("pay breakdown shows only the two existing financial components",()=>{
  const {nodes,render}=fixture();
  render({minutes:180,amount:152.42},116.13,false,true);
  assert.equal(nodes.historyPayBreakdown.hidden,false);
  assert.equal(nodes.historyCarryPay.textContent,"152.42");
  assert.equal(nodes.historyPeriodPay.textContent,"116.13");
  assert.equal(nodes.historyPeriodPayLabel.dataset.i18n,"history.summary.currentMonthPay");
  assert.equal(nodes.historyPeriodPayLabel.textContent,"أجر الشهر الحالي");
});
test("pay decomposition stays visible with zero carry and uses period wording in range mode",()=>{
  const {nodes,render}=fixture();
  render({minutes:65,amount:20},10,true,true);
  assert.equal(nodes.historyCarryPay.textContent,"20.00");
  assert.equal(nodes.historyPeriodPay.textContent,"10.00");
  assert.equal(nodes.historyPeriodPayLabel.dataset.i18n,"history.summary.currentRangePay");
  render({minutes:0,amount:0},10,false,true);
  assert.equal(nodes.historyPayBreakdown.hidden,false);
  assert.equal(nodes.historyCarryPay.textContent,"0.00");
  assert.equal(nodes.historyPeriodPay.textContent,"10.00");
  assert.equal(nodes.historyPeriodPayLabel.dataset.i18n,"history.summary.currentMonthPay");
  render({minutes:0,amount:0},0,true,false);
  assert.equal(nodes.historyPayBreakdown.hidden,true);
});
test("financial results and credited-hour formula are unchanged",()=>{
  assert.match(app,/const finalPay=recordsPay\+carryIn\.amount;/);
  assert.match(app,/\$\("totalPay"\)\.textContent=moneyAmount\(finalPay\);/);
  assert.match(app,/\$\("totalHours"\)\.textContent=minutesToTime\(hours\.total\);/);
  assert.match(app,/renderHistoryCreditedHours\(regularMinutes,list,carryIn,validRange\);/);
  assert.match(app,/renderHistoryPayBreakdown\(carryIn,recordsPay,isRange,validRange\);/);
});
test("pay components are inside the total-pay card and the separate carry-hours card is removed",()=>{
  const summary=html.slice(html.indexOf('class="history-reference-grid"'),html.indexOf('data-ad-placement="history-summary"'));
  const order=['class="hr-pay hr-full"','id="totalPay"','id="historyPayBreakdown"','id="historyCarryPay"','class="hr-pay-plus"','id="historyPeriodPay"','class="hr-card hr-hours hr-full"','class="hr-card hr-mini hr-regular"','class="hr-card hr-mini hr-overtime"','class="hr-card hr-days hr-full"'].map(marker=>summary.indexOf(marker));
  assert(order.every((position,i)=>position>=0&&(i===0||position>order[i-1])),"summary must show money decomposition under total and completed days last");
  assert.doesNotMatch(summary,/id="historyCarrySummary"|id="historyCarryHours"|id="historyCarryLabel"/);
});

test("credited hours add regular, payable overtime and incoming carry without counting deferred hours twice",()=>{
  const context=vm.createContext({});
  const start=app.indexOf("function getHistoryCreditedHours("),end=app.indexOf("function renderHistoryCreditedHours(",start);
  assert(start>=0&&end>start);
  vm.runInContext(app.slice(start,end),context);
  const calc=(regular,records,carry)=>JSON.parse(JSON.stringify(context.getHistoryCreditedHours(regular,records,{minutes:carry})));
  assert.deepEqual(calc(960,[],1260),{regular:960,overtime:0,carried:1260,total:2220});
  assert.deepEqual(calc(480,[{overtimeMinutes:60,carryOvertimeMinutes:0}],180),{regular:480,overtime:60,carried:180,total:720});
  assert.deepEqual(calc(480,[{overtimeMinutes:180,carryOvertimeMinutes:60}],90),{regular:480,overtime:120,carried:90,total:690});
  // Same selected record is also the source of carry-in in a date range.
  assert.deepEqual(calc(480,[{overtimeMinutes:180,carryOvertimeMinutes:180}],180),{regular:480,overtime:0,carried:180,total:660});
  assert.deepEqual(calc(480,[{overtimeMinutes:90,carryOvertimeMinutes:45}],0),{regular:480,overtime:45,carried:0,total:525});
  assert.deepEqual(calc(0,[],0),{regular:0,overtime:0,carried:0,total:0});
});
