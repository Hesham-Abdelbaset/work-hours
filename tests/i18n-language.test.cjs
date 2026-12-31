const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "..", "i18n.js"), "utf8");

test("selected language is restored synchronously before loader first paint", () => {
  assert.match(source, /let current = getCachedLanguage\(\) \|\| "ar";/);
  assert.match(source, /current = getCachedLanguage\(\) \|\| "ar";\s*if \(window\.WorkHoursAccount\?\.ready\)/);
});

test("authenticated cloud language remains authoritative after account readiness", () => {
  assert.match(source, /await window\.WorkHoursAccount\.ready;[\s\S]*?const cloudLanguage = window\.WorkHoursAccount\.getOnboarding\?\.\(\)\.preferredLanguage;[\s\S]*?if \(SUPPORTED\.includes\(cloudLanguage\)\) current = cloudLanguage/);
});
