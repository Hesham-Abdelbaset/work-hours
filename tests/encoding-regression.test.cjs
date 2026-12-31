const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const html = fs.readFileSync("index.html", "utf8");

test("main app pages contain readable UTF-8 Arabic, not mojibake", () => {
  assert.doesNotMatch(html, /[\u00D8\u00D9\u00C3\u00C2]/);
  for (const label of ["\u0627\u0644\u0631\u0626\u064a\u0633\u064a\u0629", "\u0627\u0644\u0633\u062c\u0644\u0627\u062a", "\u0627\u0644\u062d\u0633\u0627\u0628", "\u0627\u0644\u0625\u0639\u062f\u0627\u062f\u0627\u062a"]) assert.ok(html.includes(label), "missing readable label: " + label);
});
