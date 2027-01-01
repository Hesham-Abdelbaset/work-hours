const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source=fs.readFileSync("app.js","utf8");
const html=fs.readFileSync("index.html","utf8");
function fixture(native=true){
  const nodes={};
  for(const id of ["saveBtn","saveBtnLabel","calculateBtn","workForm","overtimeSettlement","settlementControls","carryOvertimeRow","settlementNotes","notes"]){
    nodes[id]={id,dataset:{},attrs:{},disabled:false,hidden:false,open:false,value:"",setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];}};
  }
  const excluded={disabled:true};
  nodes.workForm.querySelectorAll=()=>[nodes.saveBtn,nodes.calculateBtn,nodes.notes,excluded];
  let buzz=0;
  const context=vm.createContext({$:id=>nodes[id],tr:(k,f)=>f,isEditingRecord:false,window:{Capacitor:{isNativePlatform:()=>native,getPlatform:()=>native?"android":"web",Plugins:{WorkHoursFeedback:{saved(){buzz++;return Promise.resolve();}}}}}});
  vm.runInContext(source.slice(source.indexOf("let calculatorAction="),source.indexOf("function licenseCanWrite()")),context);
  return {nodes,excluded,c:context,buzz:()=>buzz};
}
test("saving has three states and rejects reentrant calculate and save until completion",()=>{
  const {nodes,excluded,c}=fixture();
  c.setSaveButtonState("idle");
  assert.equal(nodes.saveBtnLabel.dataset.i18n,"calc.save");
  assert.equal(c.beginCalculatorAction("saving"),true);
  assert.equal(nodes.saveBtn.dataset.saveState,"saving");
  assert.equal(nodes.saveBtn.attrs["aria-busy"],"true");
  assert.equal(nodes.notes.disabled,true);
  assert.equal(c.beginCalculatorAction("saving"),false);
  assert.equal(c.beginCalculatorAction("calculating"),false);
  c.setSaveButtonState("saved");
  assert.equal(nodes.saveBtn.dataset.saveState,"saved");
  assert.equal(nodes.saveBtn.attrs["aria-busy"],undefined);
  assert.equal(nodes.saveBtn.disabled,true);
  c.finishCalculatorAction();
  assert.equal(nodes.saveBtn.dataset.saveState,"idle");
  assert.equal(nodes.notes.disabled,false);
  assert.equal(excluded.disabled,true,"originally disabled controls remain disabled");
});
test("calculate locks submission and failure restores the draft without changing entered notes",()=>{
  const {nodes,c}=fixture();
  nodes.notes.value="draft";
  assert.equal(c.beginCalculatorAction("calculating"),true);
  assert.equal(c.beginCalculatorAction("saving"),false);
  c.finishCalculatorAction();
  assert.equal(c.beginCalculatorAction("saving"),true);
  c.finishCalculatorAction();
  assert.equal(nodes.notes.value,"draft");
  assert.equal(nodes.notes.disabled,false);
});
test("settlement control is available only when relevant, and zero carry stays hidden",()=>{
  const {nodes,c}=fixture();
  c.updateCalculatorSettlement({overtimeMinutes:0,carryOvertimeMinutes:0});
  assert.equal(nodes.overtimeSettlement.hidden,true);
  c.updateCalculatorSettlement({overtimeMinutes:60,carryOvertimeMinutes:0});
  assert.equal(nodes.overtimeSettlement.hidden,false);
  assert.equal(nodes.settlementControls.hidden,false);
  assert.equal(nodes.carryOvertimeRow.hidden,true);
  c.updateCalculatorSettlement({overtimeMinutes:60,carryOvertimeMinutes:15});
  assert.equal(nodes.carryOvertimeRow.hidden,false);
  assert.equal(nodes.overtimeSettlement.open,true);
  c.updateCalculatorSettlement({overtimeMinutes:60,carryOvertimeMinutes:0});
  assert.equal(nodes.carryOvertimeRow.hidden,true);
  nodes.settlementNotes.value="existing note";
  c.updateCalculatorSettlement({overtimeMinutes:0,carryOvertimeMinutes:0});
  assert.equal(nodes.overtimeSettlement.hidden,false);
  assert.equal(nodes.settlementControls.hidden,true);
});
test("native haptic is optional and never runs on the web",()=>{
  const mobile=fixture(true),web=fixture(false);
  mobile.c.notifySaveSuccess();web.c.notifySaveSuccess();
  assert.equal(mobile.buzz(),1);
  assert.equal(web.buzz(),0);
  const plugin=fs.readFileSync("android/app/src/main/java/com/itsheco/workhours/WorkHoursFeedbackPlugin.java","utf8");
  assert.match(plugin,/performHapticFeedback\(feedback\)/);
  assert.doesNotMatch(plugin,/FLAG_IGNORE_GLOBAL_SETTING/);
  assert.match(fs.readFileSync("android/app/src/main/java/com/itsheco/workhours/MainActivity.java","utf8"),/registerPlugin\(WorkHoursFeedbackPlugin.class\)/);
});
test("only a confirmed cloud save commits candidate records, triggers haptic, and clears fields",()=>{
  const start=source.indexOf('$("workForm").addEventListener("submit"');
  const end=source.indexOf("function resetForm()",start);
  const save=source.slice(start,end);
  const persistAt=save.indexOf("await persist({silent:true},nextRecords)");
  const failed=save.indexOf("catch(error)");
  const earlyReturn=save.indexOf("return;",failed);
  const commit=save.indexOf("records=nextRecords;");
  assert.ok(persistAt>=0&&failed>persistAt&&earlyReturn>failed&&commit>earlyReturn);
  assert.ok(save.indexOf('setSaveButtonState("saved")')>commit);
  assert.ok(save.indexOf("notifySaveSuccess()")>commit);
  assert.ok(save.indexOf("resetForm()")>save.indexOf("notifySaveSuccess()"));
  assert.match(save,/if\(calculatorAction!=="idle"\|\|!requireWriteAccess\(\)\)return;/);
  assert.match(html,/<details class="calc-details" id="calculationDetails">/);
  assert.match(html,/id="overtimeSettlement" hidden/);
});

test("history shortcut is dismissed by the accepted History route, not merely hidden behind the page",()=>{
  const route=source.slice(source.indexOf("function showTab(tab){"),source.indexOf("function updateHistoryBackToTop()"));
  assert.match(route,/if\(calculatorAction!=="idle"\)return;/);
  assert.match(route,/if\(tab==="history"\)\{\s*renderHistory\(\);[\s\S]*?getElementById\("showHistoryBtn"\);\s*if\(savedRecordShortcut\)savedRecordShortcut\.style\.display="none";/);
  assert.match(source,/historyBtn\.addEventListener\("click", function \(\) \{\s*showTab\("history"\)/);
  assert.match(source,/if\(historyBtn\)historyBtn\.style\.display="block"/);
});
