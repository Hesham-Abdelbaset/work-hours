const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const app=fs.readFileSync("app.js","utf8");
const html=fs.readFileSync("index.html","utf8");
const start=app.indexOf("function renderHistoryCarrySummary(");
const end=app.indexOf("function renderHistory(){",start);
function fixture(){
  const ids=["historyCarrySummary","historyCarryLabel","historyPeriodPayLabel","historyCarryHours","historyCarryPay","historyPeriodPay"];
  const nodes=Object.fromEntries(ids.map(id=>[id,{dataset:{},hidden:true,textContent:""}]));
  const format=(m)=>Math.floor(m/60)+":"+String(m%60).padStart(2,"0");
  const money=(v)=>Number(v).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
  const context=vm.createContext({$:id=>nodes[id],tr:(key,fallback)=>fallback,minutesToTime:format,moneyAmount:money});
  vm.runInContext(app.slice(start,end),context);
  return {nodes,render:context.renderHistoryCarrySummary};
}
test("History summary exposes the already-calculated carried hours, their value, and current period earnings",()=>{
  const {nodes,render}=fixture();
  render({minutes:180,amount:152},58.48,false,true);
  assert.equal(nodes.historyCarrySummary.hidden,false);
  assert.equal(nodes.historyCarryHours.textContent,"3:00");
  assert.equal(nodes.historyCarryPay.textContent,"152.00");
  assert.equal(nodes.historyPeriodPay.textContent,"58.48");
  assert.equal(nodes.historyCarryLabel.dataset.i18n,"history.summary.carriedPrevious");
  assert.equal(nodes.historyPeriodPayLabel.dataset.i18n,"history.summary.currentMonthPay");
});
test("switching month/range updates the card without retaining old amounts or mislabeling the selected period",()=>{
  const {nodes,render}=fixture();
  render({minutes:180,amount:152},58.48,false,true);
  render({minutes:65,amount:20},10,true,true);
  assert.equal(nodes.historyCarryHours.textContent,"1:05");
  assert.equal(nodes.historyCarryPay.textContent,"20.00");
  assert.equal(nodes.historyPeriodPay.textContent,"10.00");
  assert.equal(nodes.historyCarryLabel.dataset.i18n,"history.summary.carriedRange");
  assert.equal(nodes.historyPeriodPayLabel.dataset.i18n,"history.summary.currentRangePay");
  render({minutes:0,amount:0},10,false,true);
  assert.equal(nodes.historyCarrySummary.hidden,true);
  assert.equal(nodes.historyCarryHours.textContent,"0:00");
  assert.equal(nodes.historyCarryPay.textContent,"0.00");
  render({minutes:65,amount:20},10,true,false);
  assert.equal(nodes.historyCarrySummary.hidden,true);
});
test("a nonzero carry quantity is displayed even with zero monetary value",()=>{
  const {nodes,render}=fixture();
  render({minutes:60,amount:0},0,false,true);
  assert.equal(nodes.historyCarrySummary.hidden,false);
  assert.equal(nodes.historyCarryHours.textContent,"1:00");
  assert.equal(nodes.historyCarryPay.textContent,"0.00");
});
test("display consumes the existing carry settlement without changing financial results or saved records",()=>{
  assert.match(app,/const finalPay=recordsPay\+carryIn\.amount;/);
  assert.match(app,/\$\("totalPay"\)\.textContent=moneyAmount\(finalPay\);/);
  assert.match(app,/\$\("totalHours"\)\.textContent=minutesToTime\(hours\.total\);/);
  assert.match(app,/renderHistoryCreditedHours\(regularMinutes,list,carryIn,validRange\);/);
  assert.match(app,/renderHistoryCarrySummary\(carryIn,recordsPay,isRange,validRange\);/);
  assert.match(html,/id="historyCarrySummary" hidden/);
  const card=html.slice(html.indexOf('id="historyCarrySummary"'),html.indexOf('class="history-period-heading"'));
  assert.match(card,/id="historyCarryHours"/);
  assert.match(card,/id="historyCarryPay"/);
  assert.match(card,/id="historyPeriodPay"/);
});

test("History pay explanation is immediately below total pay and completed days are last",()=>{
  const summary=html.slice(html.indexOf('class="history-reference-grid"'),html.indexOf('data-ad-placement="history-summary"'));
  const order=['hr-pay hr-full','hr-card hr-carry hr-full','hr-card hr-hours hr-full','hr-card hr-mini hr-regular','hr-card hr-mini hr-overtime','hr-card hr-days hr-full'].map(name=>summary.indexOf('class="'+name+'"'));
  assert(order.every((position,i)=>position>=0&&(i===0||position>order[i-1])),"summary cards must retain semantic source order");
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
