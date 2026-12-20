const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");

test("service worker cache is versioned and contains interface assets only", () => {
  assert.match(source, /const CACHE = "work-hours-cache-v\\d+"/);
  const assets = source.match(/const ASSETS = \\[([\\s\\S]*?)\\];/);
  const staticAssets = source.match(/const STATIC_ASSETS = new Set\\(\\[([\\s\\S]*?)\\]\\);/);
  assert.ok(assets && staticAssets, "both cache allowlists must exist");
  for (const block of [assets[1], staticAssets[1]]) {
    assert.doesNotMatch(block, /\\.html|\\/api\\//i, "HTML pages and API routes must not be cached");
  }
});

test("navigation requests bypass Cache Storage and reach the network", () => {
  const navigationGuard = source.indexOf('if (request.mode === "navigate") return;');
  const respondWith = source.indexOf("event.respondWith", navigationGuard);
  assert.notEqual(navigationGuard, -1, "navigation guard must exist");
  assert.notEqual(respondWith, -1, "static resource handler must remain available");
  assert.ok(navigationGuard < respondWith, "navigation must exit before cache handling");
});

test("only same-origin GET requests from the static allowlist are cached", () => {
  assert.match(source, /if \(request.method !== "GET"\) return;/);
  assert.match(source, /if \(requestUrl.origin !== self.location.origin\) return;/);
  assert.match(source, /if \(!STATIC_ASSETS.has\(relativePath\)\) return;/);
  assert.match(source, /cache-control|no-store/i) === false;
});
