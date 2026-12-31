const { test } = require("node:test");
const assert = require("node:assert/strict");
const { shouldShowBanner } = require("../native-admob.js");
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
