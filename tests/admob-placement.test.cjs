const { test } = require("node:test");
const assert = require("node:assert/strict");
const { shouldShowBanner, shouldPrepareInterstitial, isQualifyingFormAction } = require("../native-admob.js");
const fs = require("node:fs");

const ready = { nativeAndroid:true, localOrigin:true, authenticated:true, history:true, visible:true, loading:false, modal:false };
test("AdMob history banner eligible only on the packaged Android report screen", () => {
  assert.equal(shouldShowBanner(ready), true);
  for (const key of ["nativeAndroid","localOrigin","authenticated","history","visible"]) {
    assert.equal(shouldShowBanner({...ready, [key]:false}), false, key);
  }
  for (const key of ["loading","modal"]) assert.equal(shouldShowBanner({...ready, [key]:true}), false, key);
});
test("no ad eligibility difference between trial and paid", () => {
  assert.equal(shouldShowBanner({...ready, paid:true}), true);
  assert.equal(shouldShowBanner({...ready, paid:false}), true);
});
test("native SDK does not initialize before consent and has no production fallback", () => {
  const native = fs.readFileSync("android/app/src/main/java/com/itsheco/workhours/WorkHoursAdMobPlugin.java","utf8");
  const gradle = fs.readFileSync("android/app/build.gradle","utf8");
  assert.match(native, /!consentComplete \|\| !consent\.canRequestAds\(\)/);
  assert.match(native, /UserMessagingPlatform\.loadAndShowConsentFormIfRequired/);
  assert.match(native, /showPrivacyOptionsForm/);
  assert.match(gradle, /System.getenv\("WORK_HOURS_ADMOB_MODE"\) \?: "disabled"/);
  assert.match(gradle, /admobAppId\.startsWith\(demoPublisher\)/);
  assert.match(gradle, /WORK_HOURS_ADMOB_READY/);
});


test("registered app ID is bound to Work Hours and the QA banner remains Google's demo", () => {
  const gradle = fs.readFileSync("android/app/build.gradle","utf8");
  assert.match(gradle, /registeredAppId = "ca-app-pub-9574674842807392~6004644178"/);
  assert.match(gradle, /registeredBannerId = "ca-app-pub-9574674842807392\/5531457728"/);
  assert.match(gradle, /def admobAppId = registeredAppId/);
  assert.match(gradle, /def admobBannerId = demoPublisher \+ "\/9214589741"/);
  assert.match(gradle, /admobAppId != registeredAppId \|\| admobBannerId != registeredBannerId/);
  const workflow = fs.readFileSync(".github/workflows/store-readiness.yml", "utf8");
  assert.match(workflow, /WORK_HOURS_ADMOB_MODE: test/);
});


test("interstitial preparation is limited to the authenticated calculator screen", () => {
  const home = {...ready, history:false, home:true};
  assert.equal(shouldPrepareInterstitial(home), true);
  for (const key of ["nativeAndroid","localOrigin","authenticated","home","visible"]) {
    assert.equal(shouldPrepareInterstitial({...home, [key]:false}), false, key);
  }
  for (const key of ["loading","modal"]) assert.equal(shouldPrepareInterstitial({...home, [key]:true}), false, key);
});
test("every confirmed save, new or edited, emits an event after persistence, not on failure", () => {
  const src = fs.readFileSync("app.js", "utf8");
  const start = src.indexOf('$("workForm").addEventListener("submit"');
  const end = src.indexOf("function resetForm()", start);
  const handler = src.slice(start, end);
  const persistAt=handler.indexOf("await persist({silent:true},nextRecords)");
  const failureAt=handler.indexOf("catch(error)",persistAt);
  const failureReturn=handler.indexOf("return;",failureAt);
  const confirmedAt=handler.indexOf("records=nextRecords;",failureReturn);
  const feedbackAt=handler.indexOf('setSaveButtonState("saved")',confirmedAt);
  const eventAt=handler.indexOf('window.dispatchEvent(new CustomEvent("workhours:record-saved"));');
  assert.ok(persistAt>=0&&failureAt>persistAt&&failureReturn>failureAt&&confirmedAt>failureReturn&&feedbackAt>confirmedAt&&eventAt>feedbackAt);
  assert.ok(handler.indexOf("resetForm();",feedbackAt)<eventAt);
  assert.equal((handler.match(/workhours:record-saved/g)||[]).length, 1);
  assert.ok(!handler.includes('if (oldIndex < 0) window.dispatchEvent'));
});
test("interstitial uses its own test unit and cannot display from load callback", () => {
  const native = fs.readFileSync("android/app/src/main/java/com/itsheco/workhours/WorkHoursAdMobPlugin.java","utf8");
  const gradle = fs.readFileSync("android/app/build.gradle","utf8");
  assert.ok(gradle.includes('demoPublisher + "/1033173712"'));
  assert.ok(gradle.includes("admobInterstitialId == admobBannerId"));
  assert.ok(gradle.includes("WORK_HOURS_ADMOB_INTERSTITIAL_ID"));
  assert.match(native, /InterstitialFrequencyPolicy\.canShow\(count\)/);
  assert.equal((native.match(/ad\.show\(getActivity\(\)\)/g)||[]).length, 1);
  assert.ok(native.indexOf("ad.show(getActivity())") > native.indexOf("public void onRecordSaved"));
});


test("qualifying actions are trusted and exclude save clicks, hidden or disabled controls", () => {
  const action = (type, node, isTrusted=true) => ({type,isTrusted,target:{closest:()=>node}});
  assert.equal(isQualifyingFormAction(action("click",{id:"calculateBtn",type:"button",disabled:false})), true);
  assert.equal(isQualifyingFormAction(action("change",{id:"monthlySalary",type:"number",disabled:false})), true);
  assert.equal(isQualifyingFormAction(action("click",{id:"saveBtn",type:"submit"})), false);
  assert.equal(isQualifyingFormAction(action("click",{type:"button",disabled:true})), false);
  assert.equal(isQualifyingFormAction(action("change",{type:"hidden"})), false);
  assert.equal(isQualifyingFormAction(action("change",{type:"text",disabled:true})), false);
  assert.equal(isQualifyingFormAction(action("click",{id:"calculateBtn",type:"button"},false)), false);
});
test("registered interstitial is distinct, protected, and absent from QA generated configuration", () => {
  const gradle = fs.readFileSync("android/app/build.gradle","utf8");
  assert.ok(gradle.includes('def registeredInterstitialId = "ca-app-pub-9574674842807392/6311911724"'));
  assert.ok(gradle.includes('System.getenv("WORK_HOURS_ADMOB_INTERSTITIAL_ID") ?: registeredInterstitialId'));
  assert.ok(gradle.includes("admobInterstitialId != registeredInterstitialId"));
  const workflow = fs.readFileSync(".github/workflows/store-readiness.yml","utf8");
  assert.ok(workflow.includes('live_interstitial = "ca-app-pub-9574674842807392/6311911724"'));
  assert.ok(workflow.includes("live_interstitial not in c"));
});

test("form gestures are counted before the calculate handler disables its button", () => {
  const adapter = fs.readFileSync("native-admob.js","utf8");
  assert.ok(adapter.includes('workForm?.addEventListener("click", recordFormAction, true)'));
});
