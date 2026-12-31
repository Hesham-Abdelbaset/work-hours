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
