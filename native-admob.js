/* Native-only AdMob placement policy and UI adapter. No web ads are requested here. */
(function (root) {
  "use strict";
  function shouldShowBanner(state) {
    return state.nativeAndroid === true && state.localOrigin === true &&
      state.authenticated === true && state.history === true &&
      state.visible === true && !state.loading && !state.modal;
  }
  function shouldPrepareInterstitial(state) {
    return state.nativeAndroid === true && state.localOrigin === true &&
      state.authenticated === true && state.home === true &&
      state.visible === true && !state.loading && !state.modal;
  }
  // Count only real gestures on meaningful form controls, not synthetic
  // input/change events, generic taps, or submission attempts.
  function isQualifyingFormAction(event) {
    if (!event?.isTrusted || !event.target?.closest) return false;
    if (event.type === "click") {
      const button = event.target.closest("button");
      return Boolean(button && button.id !== "saveBtn" && button.type === "button" && !button.disabled);
    }
    if (event.type === "change") {
      const field = event.target.closest("input, select, textarea");
      return Boolean(field && field.type !== "hidden" && !field.disabled);
    }
    return false;
  }
  if (typeof module === "object" && module.exports) {
    module.exports = { shouldShowBanner, shouldPrepareInterstitial, isQualifyingFormAction };
    return;
  }
  if (!root || root.Capacitor?.getPlatform?.() !== "android" ||
      root.location.origin !== "https://localhost") return;
  const plugin = root.Capacitor?.Plugins?.WorkHoursAdMob;
  if (!plugin?.showHistoryBanner || !plugin?.hideBanner) return;
  let lastWanted = false, lastSaveScreen = false, scheduled = false;
  let privacyRequired = false;
  const doc = root.document;
  const isVisible = element => Boolean(element && !element.hidden && element.getClientRects().length);

  function updatePrivacyButton() {
    let button = doc.getElementById("nativeAdPrivacyOptions");
    const content = doc.querySelector("#account .account-page-content");
    if (!button && content && privacyRequired) {
      button = doc.createElement("button");
      button.type = "button";
      button.id = "nativeAdPrivacyOptions";
      button.className = "native-ad-privacy-options";
      content.appendChild(button);
      button.addEventListener("click", async () => {
        button.disabled = true;
        try { await plugin.showPrivacyOptions(); }
        catch (_) { /* Google UMP may be offline; do not alter the account. */ }
        finally { button.disabled = false; refreshStatus(); }
      });
    }
    if (button) {
      const language = root.WorkHoursI18n?.getLanguage?.() || doc.documentElement.lang || "ar";
      const label = language === "en" ? "Advertising privacy options" :
        language === "ur" ? "اشتہارات کی رازداری کے اختیارات" : "خيارات خصوصية الإعلانات";
      if (button.textContent !== label) button.textContent = label;
      if (button.hidden === privacyRequired) button.hidden = !privacyRequired;
    }
  }
  function acceptStatus(status) {
    privacyRequired = Boolean(status?.privacyOptionsRequired);
    updatePrivacyButton();
  }
  async function refreshStatus() {
    try { acceptStatus(await plugin.status()); } catch (_) {}
  }
  function state() {
    const html = doc.documentElement;
    return {
      nativeAndroid: true, localOrigin: true,
      authenticated: Boolean(root.WorkHoursAccount?.getData?.()) &&
        Boolean(doc.getElementById("accountGate")?.hidden),
      history: Boolean(doc.getElementById("history")?.classList.contains("active")),
      home: Boolean(doc.getElementById("home")?.classList.contains("active")),
      visible: doc.visibilityState === "visible",
      loading: html.classList.contains("wh-activity-active") || html.classList.contains("account-checking"),
      modal: [...doc.querySelectorAll('[aria-modal="true"], dialog[open]')].some(isVisible)
    };
  }
  function sync(force = false) {
    const wanted = shouldShowBanner(state());
    if (force || wanted !== lastWanted) {
      lastWanted = wanted;
      try {
        const result = wanted ? plugin.showHistoryBanner() : plugin.hideBanner();
        Promise.resolve(result).then(acceptStatus).catch(() => {});
      } catch (_) {}
    }
    const saveScreen = shouldPrepareInterstitial(state());
    if (force || saveScreen !== lastSaveScreen) {
      lastSaveScreen = saveScreen;
      try {
        const result = saveScreen ? plugin.prepareSaveInterstitial?.() : plugin.stopSaveInterstitial?.();
        Promise.resolve(result).catch(() => {});
      } catch (_) {}
    }
    updatePrivacyButton();
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    root.requestAnimationFrame(() => { scheduled = false; sync(); });
  }
  // Remove the banner immediately when switching screens, opening dialogs,
  // signing out, or displaying an activity cover. Do not use any account/license
  // status to target advertising; paid and trial users follow the same policy.
  const observer = new MutationObserver(schedule);
  observer.observe(doc.documentElement, {subtree:true, attributes:true, attributeFilter:["class","hidden","open","aria-hidden"], childList:true});
  doc.addEventListener("visibilitychange", () => sync(true));
  root.addEventListener("focus", () => sync(true));
  root.addEventListener("workhours:route-ready", () => { sync(); refreshStatus(); });
  root.addEventListener("workhours:account-ready", () => sync());
  root.addEventListener("workhours:login-complete", () => sync());
  const workForm = doc.getElementById("workForm");
  function recordFormAction(event) {
    if (!shouldPrepareInterstitial(state()) || !isQualifyingFormAction(event)) return;
    // No input values, record IDs, or account details are sent to the native ad bridge.
    try { Promise.resolve(plugin.onWorkFormAction?.()).catch(() => {}); } catch (_) {}
  }
  // Capture before the calculate button marks itself disabled for its own short progress state.
  workForm?.addEventListener("click", recordFormAction, true);
  workForm?.addEventListener("change", recordFormAction, true);
  // This event is emitted only after the actual cloud save succeeds and the form
  // has been reset. Never await ads, show late ads, or send any record data.
  root.addEventListener("workhours:record-saved", () => {
    if (!shouldPrepareInterstitial(state())) return;
    try { Promise.resolve(plugin.onRecordSaved?.()).catch(() => {}); } catch (_) {}
  });
  doc.addEventListener("workhours:language-changed", updatePrivacyButton);
  root.addEventListener("pagehide", () => { observer.disconnect(); try { Promise.resolve(plugin.hideBanner()).catch(() => {}); Promise.resolve(plugin.stopSaveInterstitial?.()).catch(() => {}); } catch (_) {} });
  try { Promise.resolve(plugin.addListener?.("statusChanged", acceptStatus)).catch(() => {}); } catch (_) {}
  refreshStatus();
  sync();
})(typeof window !== "undefined" ? window : null);
