const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateWorkday, timeToMinutes } = require("../work-hours-core.js");

test("parses valid 24-hour times and rejects invalid values", () => {
  assert.equal(timeToMinutes("00:00"), 0);
  assert.equal(timeToMinutes("23:59"), 1439);
  assert.ok(Number.isNaN(timeToMinutes("24:00")));
  assert.ok(Number.isNaN(timeToMinutes("9:00")));
});

test("calculates a normal eight-hour day without overtime", () => {
  const result = calculateWorkday({
    start: "08:00", end: "16:00", breakMinutes: 60,
    normalHours: 8, rate: 7.5, overtimeMultiplier: 1.5
  });
  assert.equal(result.netMinutes, 420);
  assert.equal(result.regularMinutes, 420);
  assert.equal(result.overtimeMinutes, 0);
  assert.equal(result.overtimeMultiplier, 0);
  assert.equal(result.pay, 52.5);
});

test("calculates overtime using the multiplier only for overtime minutes", () => {
  const result = calculateWorkday({
    start: "08:00", end: "18:00", breakMinutes: 60,
    normalHours: 8, rate: 7.5, overtimeMultiplier: 1.5
  });
  assert.equal(result.netMinutes, 540);
  assert.equal(result.regularMinutes, 480);
  assert.equal(result.overtimeMinutes, 60);
  assert.equal(result.regularPay, 60);
  assert.equal(result.overtimePay, 11.25);
  assert.equal(result.pay, 71.25);
});

test("handles overnight shifts", () => {
  const result = calculateWorkday({
    start: "22:00", end: "06:00", breakMinutes: 30,
    normalHours: 8, rate: 10, overtimeMultiplier: 2
  });
  assert.equal(result.grossMinutes, 480);
  assert.equal(result.netMinutes, 450);
  assert.equal(result.regularMinutes, 450);
  assert.equal(result.overtimeMinutes, 0);
});

test("treats work on a weekly rest day as overtime", () => {
  const result = calculateWorkday({
    start: "09:00", end: "13:00", breakMinutes: 0,
    normalHours: 8, rate: 10, overtimeMultiplier: 2, restDay: true
  });
  assert.equal(result.regularMinutes, 0);
  assert.equal(result.overtimeMinutes, 240);
  assert.equal(result.pay, 80);
});

test("deducts carried overtime before calculating payable overtime", () => {
  const result = calculateWorkday({
    start: "08:00", end: "18:00", breakMinutes: 60,
    normalHours: 8, rate: 12, overtimeMultiplier: 1.5,
    carryOvertimeMinutes: 30
  });
  assert.equal(result.overtimeMinutes, 60);
  assert.equal(result.payableOvertimeMinutes, 30);
  assert.equal(result.overtimePay, 9);
  assert.equal(result.pay, 105);
});

test("rejects invalid breaks and carry-over beyond earned overtime", () => {
  assert.equal(calculateWorkday({
    start: "08:00", end: "12:00", breakMinutes: 240,
    normalHours: 8, rate: 10, overtimeMultiplier: 1
  }).error, "invalid-break");
  assert.equal(calculateWorkday({
    start: "08:00", end: "18:00", breakMinutes: 60,
    normalHours: 8, rate: 10, overtimeMultiplier: 1,
    carryOvertimeMinutes: 61
  }).error, "invalid-carry");
});

test("rejects invalid overtime multipliers when overtime exists", () => {
  assert.equal(calculateWorkday({
    start: "08:00", end: "18:00", breakMinutes: 60,
    normalHours: 8, rate: 10, overtimeMultiplier: 0.5
  }).error, "invalid-multiplier");
});
