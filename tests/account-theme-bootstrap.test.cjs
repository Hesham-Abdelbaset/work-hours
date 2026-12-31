const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("main app applies the authenticated account theme before loading app.js", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const bootStart = html.indexOf("async function bootWorkHoursApp()");
  const themeRead = html.indexOf("const accountSnapshot = window.WorkHoursAccount?.getData?.();", bootStart);
  const themeApply = html.indexOf("document.documentElement.dataset.appTheme", bootStart);
  const appScript = html.indexOf('appScript.src = "app.js?', bootStart);
  const appendScript = html.indexOf("document.body.appendChild(appScript)", bootStart);
  assert.ok(bootStart >= 0, "app bootstrap function exists");
  assert.ok(themeRead > bootStart && themeRead < themeApply, "theme comes from the current cloud account snapshot");
  assert.ok(themeApply < appScript && appScript < appendScript, "theme is applied before app.js is requested and executed");
  assert.match(html.slice(bootStart, appendScript), /appearanceTheme\s*===\s*"premium"\s*\?\s*"premium"\s*:\s*"classic"/);
});
