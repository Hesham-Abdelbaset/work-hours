(function (root) {
  "use strict";

  function timeToMinutes(value) {
    if (typeof value !== "string" || !/^\\d{2}:\\d{2}$/.test(value)) return NaN;
    const [hour, minute] = value.split(":").map(Number);
    if (hour > 23 || minute > 59) return NaN;
    return hour * 60 + minute;
  }

  function calculateWorkday(input) {
    const start = timeToMinutes(input.start);
    const endValue = timeToMinutes(input.end);
    if (!Number.isFinite(start) || !Number.isFinite(endValue)) return { error: "invalid-time" };

    const end = endValue <= start ? endValue + 1440 : endValue;
    const grossMinutes = end - start;
    const breakMinutes = Number(input.breakMinutes);
    if (!Number.isFinite(breakMinutes) || breakMinutes < 0 || breakMinutes >= grossMinutes) {
      return { error: "invalid-break" };
    }

    const normalHours = Number(input.normalHours);
    const rate = Number(input.rate);
    if (!Number.isFinite(normalHours) || normalHours < 0 || !Number.isFinite(rate) || rate < 0) {
      return { error: "invalid-rate-or-hours" };
    }

    const netMinutes = grossMinutes - breakMinutes;
    const normalMinutes = Math.round(normalHours * 60);
    const regularMinutes = input.restDay ? 0 : Math.min(netMinutes, normalMinutes);
    const overtimeMinutes = input.restDay ? netMinutes : Math.max(0, netMinutes - normalMinutes);
    const multiplier = overtimeMinutes <= 0 ? 0 : Number(input.overtimeMultiplier);
    if (overtimeMinutes > 0 && (!Number.isFinite(multiplier) || multiplier < 1 || multiplier > 5)) {
      return { error: "invalid-multiplier" };
    }

    const carryOvertimeMinutes = Number(input.carryOvertimeMinutes ?? 0);
    if (!Number.isFinite(carryOvertimeMinutes) || carryOvertimeMinutes < 0 || carryOvertimeMinutes > overtimeMinutes) {
      return { error: "invalid-carry" };
    }
    const payableOvertimeMinutes = overtimeMinutes - carryOvertimeMinutes;
    const regularPay = regularMinutes / 60 * rate;
    const overtimePay = payableOvertimeMinutes / 60 * rate * multiplier;

    return {
      startMinutes: start,
      endMinutes: end,
      grossMinutes,
      netMinutes,
      regularMinutes,
      overtimeMinutes,
      overtimeMultiplier: multiplier,
      carryOvertimeMinutes,
      payableOvertimeMinutes,
      rate,
      regularPay,
      overtimePay,
      pay: regularPay + overtimePay
    };
  }

  const api = Object.freeze({ timeToMinutes, calculateWorkday });
  root.WorkHoursCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
