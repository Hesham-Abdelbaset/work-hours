const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const app = fs.readFileSync("app.js", "utf8");
const css = fs.readFileSync("styles.css", "utf8");

test("new record save uses button-local progress without opening the global sync cover", () => {
  assert.ok(app.includes("await persist({silent:true})"));
  assert.ok(app.includes('saveButton.setAttribute("aria-busy","true")'));
  assert.ok(!app.includes("saveButton.textContent="));
});

test("calculate and save buttons share a compact accessible spinner", () => {
  assert.ok(app.includes('button.setAttribute("aria-busy","true")'));
  assert.ok(css.includes('.primary-btn[aria-busy="true"]::after'));
  assert.ok(css.includes('.save-btn[aria-busy="true"]::after'));
});

test("account save wrapper forwards silent options to the underlying cloud save", () => {
  const account = fs.readFileSync("account-client.js", "utf8");
  assert.ok(account.includes("async saveData(data, options = {}) { return saveData(data, options); }"));
});
test("calculating a workday does not trigger a monthly salary cloud save", () => {
  const rateFunction = app.match(/function getEffectiveRate\(\)\{([\s\S]*?)\n\}/);
  assert.ok(rateFunction, "getEffectiveRate should exist");
  assert.ok(!rateFunction[1].includes("storeMonthlySalary"));
});

test("monthly salary change persists silently so it cannot cover Calculate or Save", () => {
  const salaryFunction = app.match(/async function storeMonthlySalary\(\)\{([\s\S]*?)\n\}/);
  assert.ok(salaryFunction, "storeMonthlySalary should exist");
  assert.ok(salaryFunction[1].includes("saveData({records,settings},{silent:true})"));
});
