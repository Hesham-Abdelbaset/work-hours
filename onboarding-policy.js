/* Cloud account onboarding policy shared by the web and packaged Android app. */
(function (root) {
  "use strict";
  const LANGUAGES = ["ar", "ur", "en"];
  const ROUTES = ["home", "history", "account", "settings", "contact"];
  const time = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
  function normalize(value) {
    const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    return {
      preferredLanguage: LANGUAGES.includes(source.preferredLanguage) ? source.preferredLanguage : null,
      introCompletedAt: time(source.introCompletedAt),
      initialSetupCompletedAt: time(source.initialSetupCompletedAt),
      lastRoute: ROUTES.includes(source.lastRoute) ? source.lastRoute : null
    };
  }
  function validRequiredSettings(settings) {
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) return false;
    const normal = Number(settings.normalHours), overtime = Number(settings.overtimeMultiplier);
    return typeof settings.workerName === "string" && settings.workerName.trim().length > 0 &&
      typeof settings.currency === "string" && /^[A-Z]{3}$/.test(settings.currency) &&
      (typeof settings.normalHours === "number" || (typeof settings.normalHours === "string" && settings.normalHours.trim() !== "")) &&
      Number.isFinite(normal) && normal > 0 && normal <= 24 &&
      (typeof settings.overtimeMultiplier === "number" || (typeof settings.overtimeMultiplier === "string" && settings.overtimeMultiplier.trim() !== "")) &&
      Number.isFinite(overtime) && overtime >= 0.5 && overtime <= 10 &&
      Array.isArray(settings.weeklyRestDays) && settings.weeklyRestDays.length > 0 &&
      settings.weeklyRestDays.every(day => (typeof day === "number" || (typeof day === "string" && /^[0-6]$/.test(day))) &&
        Number.isInteger(Number(day)) && Number(day) >= 0 && Number(day) <= 6);
  }
  function step(snapshot) {
    if (!snapshot) return "login";
    const onboarding = normalize(snapshot.onboarding);
    if (!onboarding.preferredLanguage) return "language";
    if (!onboarding.introCompletedAt) return "intro";
    if (!onboarding.initialSetupCompletedAt || !validRequiredSettings(snapshot.settings)) return "setup";
    return "ready";
  }
  function target(snapshot) {
    const next = step(snapshot);
    return next === "ready" ? "index.html" : next === "intro" ? "welcome.html" : "settings.html";
  }
  function legacyUpgrade(snapshot, now) {
    if (!snapshot || !validRequiredSettings(snapshot.settings)) return null;
    // Do not promote an explicit incomplete onboarding state, even if records/default settings exist.
    const raw = snapshot.onboarding;
    if (raw && (typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length)) return null;
    // Old accounts with complete real settings may retain completed setup; no other
    // account's device cache is used as evidence of a language selection.
    const language = LANGUAGES.includes(snapshot.settings.preferredLanguage) ? snapshot.settings.preferredLanguage : null;
    return normalize({preferredLanguage: language, introCompletedAt: now, initialSetupCompletedAt: now, lastRoute: "home"});
  }
  // A launch tour is separate from persistent account onboarding. A ready
  // account already inside this window must not be sent back to the tour.
  function canShowIntro(snapshot) {
    return ["intro", "ready"].includes(step(snapshot));
  }
  function introExitDestination(snapshot, search = "") {
    const page = target(snapshot);
    if (page !== "index.html") return page;
    const params = new URLSearchParams(search);
    return page + "?from-intro=1" + (params.has("weekly-review") ? "&weekly-review=1" : "");
  }
  function entryDestination(snapshot, currentPage, afterLogin, search = "", launch = {}) {
    const page = target(snapshot);
    if (page === "index.html") {
      const params = new URLSearchParams(search);
      const weekly = params.has("weekly-review") ? "?weekly-review=1" : "";
      // A tour URL opened while the app is already running is not a new launch.
      if (currentPage === "welcome.html") return launch.seen ? "index.html" + weekly : null;
      const continuing = launch.seen === true || (currentPage === "index.html" &&
        (params.get("from-intro") === "1" || ["reload", "back_forward"].includes(launch.navigationType)));
      if (continuing) {
        if (currentPage === "index.html" && !afterLogin) return null;
        // Account switching in the same running window opens the home page.
        return introExitDestination(snapshot, search);
      }
      return "welcome.html" + weekly;
    }
    // First-run language, introduction, and actual settings are mandatory even
    // if another account already completed a tour in this open window.
    return afterLogin || page !== currentPage ? page : null;
  }
  const api = Object.freeze({ normalize, validRequiredSettings, step, target, legacyUpgrade, canShowIntro, introExitDestination, entryDestination });
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.WorkHoursOnboarding = api;
})(typeof window !== "undefined" ? window : null);
