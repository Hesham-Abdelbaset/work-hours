// License client: records/settings remain local and untouched.
(() => {
  const DEVICE_KEY = "work-hours-license-device-v1";
  const CACHE_KEY = "work-hours-license-entitlement-v1";
  const RECOVERY_CODE_KEY = "work-hours-license-recovery-code-v1";
  const API = "/api/license";
  const isNativeAndroid = () => window.Capacitor?.getPlatform?.() === "android" && window.Capacitor?.isNativePlatform?.() === true;
  const tr = (key, fallback) => window.WorkHoursI18n?.translate?.(key, fallback) ?? fallback;
  const trText = value => window.WorkHoursI18n?.translateText?.(value) ?? value;
  const OFFLINE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
  // Public Ed25519 SPKI key; the matching private key stays in Cloudflare Secrets.
  const PUBLIC_KEY_SPKI_BASE64 = "MCowBQYDK2VwAyEA2Ttl2IiRfd9sPQN6FQzbQG6Kx+sXMX+aawcOlGUQAFw=";
  let state = "pending";
  let detail = null;
  let generatedRecoveryCode = (() => { try { return localStorage.getItem(RECOVERY_CODE_KEY) || ""; } catch (_) { return ""; } })();
  let paddleConfig = null;
  let paddleReady = false;
  let pendingPurchaseClaimToken = "";
  let purchaseClaimStarted = false;
  let initializePromise = null;
  let lastInitializeAt = 0;
  let cachedEntitlementExpired = false;
  let cachedLicensedDeviceMismatch = false;

  function base64Bytes(value) {
    const raw = atob(value);
    return Uint8Array.from(raw, c => c.charCodeAt(0));
  }
  function b64urlOrBase64(value) {
    return value.replace(/-/g, "+").replace(/_/g, "/");
  }
  function deviceId() {
    let id = "";
    try { id = localStorage.getItem(DEVICE_KEY) || ""; } catch (_) {}
    if (!id) {
      try {
        const cookie = document.cookie.split(";").map(x => x.trim()).find(x => x.startsWith(DEVICE_KEY + "="));
        if (cookie) id = decodeURIComponent(cookie.slice(DEVICE_KEY.length + 1));
      } catch (_) {}
    }
    if (!id) id = crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(24))).map(x => x.toString(16).padStart(2,"0")).join("");
    try { localStorage.setItem(DEVICE_KEY, id); } catch (_) {}
    try { document.cookie = DEVICE_KEY + "=" + encodeURIComponent(id) + "; Max-Age=31536000; Path=/; SameSite=Lax" + (location.protocol === "https:" ? "; Secure" : ""); } catch (_) {}
    return id;
  }
  async function hashDeviceId(id) {
    const bytes = new TextEncoder().encode("work-hours-device-v1:" + id);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
  }
  async function verify(envelope) {
    if (!envelope?.payload || !envelope?.signature || PUBLIC_KEY_SPKI_BASE64.startsWith("REPLACE_")) return false;
    try {
      const key = await crypto.subtle.importKey("spki", base64Bytes(PUBLIC_KEY_SPKI_BASE64), {name:"Ed25519"}, false, ["verify"]);
      const body = new TextEncoder().encode(JSON.stringify(envelope.payload));
      return await crypto.subtle.verify({name:"Ed25519"}, key, base64Bytes(b64urlOrBase64(envelope.signature)), body);
    } catch (_) { return false; }
  }
  function clearRecoveryCode() {
    generatedRecoveryCode = "";
    try { localStorage.removeItem(RECOVERY_CODE_KEY); } catch (_) {}
    const box = document.getElementById("recoveryCodeResult");
    const message = document.getElementById("recoveryCodeResultText");
    const button = document.getElementById("downloadGeneratedRecoveryCode");
    if (box) box.hidden = true;
    if (message) message.textContent = "";
    if (button) button.hidden = true;
  }
  function saveEnvelope(envelope) {
    localStorage.setItem(CACHE_KEY, JSON.stringify(envelope));
  }
  async function useEnvelope(envelope) {
    if (!await verify(envelope)) return false;
    const p = envelope.payload;
    if (!["creator", "lifetime", "trial"].includes(p.kind) || p.deviceHash !== await hashDeviceId(deviceId()) || (p.expiresAt != null && p.expiresAt <= Date.now()) || !Number.isFinite(p.issuedAt) || (p.kind !== "creator" && p.issuedAt + OFFLINE_WINDOW_MS <= Date.now())) return false;
    state = p.kind === "creator" ? "creator" : p.kind === "lifetime" ? "licensed" : "trial";
    detail = p;
    saveEnvelope(envelope);
    render();
    return true;
  }
  function downloadTextFile(value, fileName) {
    const code = String(value || "").trim();
    if (!code) return;
    const blob = new Blob([code + "\n"], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName + ".txt";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function setupCodeDownloads() {
    // Only download a server-generated recovery code; never export arbitrary input text.
    const generatedButton = document.getElementById("downloadGeneratedRecoveryCode");
    const box = document.getElementById("recoveryCodeResult");
    const message = document.getElementById("recoveryCodeResultText");
    if (generatedRecoveryCode && box && message) {
      message.textContent = "رمز نقل التفعيل إلى جهاز آخر المحفوظ على هذا الجهاز: " + generatedRecoveryCode;
      box.hidden = false;
      if (generatedButton) generatedButton.hidden = false;
    }
    if (generatedButton) {
      generatedButton.addEventListener("click", () => {
        downloadTextFile(generatedRecoveryCode, "work-hours-recovery-code");
      });
    }
  }
  async function loadPaddleConfig() {
    if (isNativeAndroid()) throw new Error("Paddle is available on the web only");
    if (paddleConfig) return paddleConfig;
    const response = await fetch("/api/paddle/config", { cache: "no-store" });
    let data = {};
    try { data = await response.json(); } catch (_) {}
    if (!response.ok) throw new Error(data.error || "Paddle checkout configuration unavailable");
    const environment = String(data.environment || "").toLowerCase();
    const clientToken = String(data.clientToken || "").trim();
    const priceId = String(data.priceId || "").trim();
    const expectedPrefix = environment === "sandbox" ? "test_" : environment === "production" ? "live_" : "";
    if (!expectedPrefix || !clientToken.startsWith(expectedPrefix) || !/^pri_[a-z0-9]{26}$/.test(priceId)) {
      throw new Error("Paddle checkout configuration is invalid for this environment.");
    }
    paddleConfig = { environment, clientToken, priceId };
    return paddleConfig;
  }

  async function updateLocalizedPurchasePrice() {
    const button = document.getElementById("licensePurchaseButton");
    const message = document.getElementById("licensePurchaseMessage");
    if (state === "licensed" || state === "creator") { if (message) message.hidden = true; return; }
    if (message) message.hidden = false;
    if (!button || !paddleConfig || !window.Paddle || typeof window.Paddle.PricePreview !== "function") return;
    try {
      const preview = await window.Paddle.PricePreview({
        items: [{ priceId: paddleConfig.priceId, quantity: 1 }]
      });
      const items = preview?.data?.details?.lineItems || [];
      const lineItem = items.find(item => item?.price?.id === paddleConfig.priceId) || items[0];
      const localizedTotal = lineItem?.formattedTotals?.total;
      if (typeof localizedTotal !== "string" || !localizedTotal.trim()) {
        throw new Error("Localized price is unavailable");
      }
      button.textContent = trText("شراء الترخيص مدى الحياة — ") + " " + localizedTotal;
      if (message && !purchaseClaimStarted) message.textContent = "السعر حسب بلدك، وقد يتغير إذا اختلف بلد الفوترة عند الدفع.";
    } catch (_) {
      button.textContent = tr("license.runtime.price.atCheckout","شراء الترخيص مدى الحياة — عرض السعر عند الدفع");
      if (message && !purchaseClaimStarted) message.textContent = "تعذر تحديد السعر المحلي الآن؛ سيظهر السعر النهائي داخل نافذة الدفع.";
    }
  }
  function renderOfflineGate(show) {
    if (!document.body) return;
    let gate = document.getElementById("offlineAccessGate");
    if (!gate) {
      if (!document.getElementById("offlineAccessGateStyles")) {
        const style = document.createElement("style");
        style.id = "offlineAccessGateStyles";
        style.textContent = `
          #offlineAccessGate{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:22px;background:linear-gradient(145deg,#eef4ff,#f5fbff);font-family:inherit;direction:rtl}
          #offlineAccessGate[hidden]{display:none!important}
          #offlineAccessGate .offline-gate-card{width:min(100%,440px);padding:30px 24px;text-align:center;background:#fff;border:1px solid #dce7f7;border-radius:24px;box-shadow:0 18px 55px rgba(27,66,125,.14)}
          #offlineAccessGate .offline-gate-icon{width:76px;height:76px;display:grid;place-items:center;margin:0 auto 18px;border-radius:23px;background:#eaf2ff;color:#2164c5;font-size:36px}
          #offlineAccessGate h1{margin:0 0 12px;color:#183b70;font-size:22px;line-height:1.5}
          #offlineAccessGate p{margin:0 0 20px;color:#60718b;font-size:14px;line-height:2}
          #offlineAccessGate button{width:100%;min-height:50px;border:0;border-radius:14px;background:#1764d8;color:#fff;font:inherit;font-size:15px;font-weight:800;cursor:pointer}
          #offlineAccessGate button:disabled{opacity:.65;cursor:wait}
          #offlineAccessGate .offline-gate-help{display:block;margin-top:13px;color:#8290a5;font-size:11px;line-height:1.8}
        `;
        document.head.appendChild(style);
      }
      gate = document.createElement("section");
      gate.id = "offlineAccessGate";
      gate.hidden = true;
      gate.innerHTML = '<div class="offline-gate-card"><div class="offline-gate-icon" aria-hidden="true">↻</div><h1 data-i18n="license.offline.title">يلزم الاتصال بالإنترنت</h1><p data-i18n="license.offline.body">يتطلب استخدام Work Hours اتصالًا بالإنترنت. أعد الاتصال ثم اضغط على زر التحقق للمتابعة. بياناتك وسجلاتك محفوظة ولن يتم تسجيل خروجك بسبب انقطاع الاتصال.</p><button type="button" id="offlineAccessRetry" data-i18n="license.offline.retry">إعادة الاتصال والتحقق</button><small class="offline-gate-help" id="offlineAccessHelp" data-i18n="license.offline.help">تأكد من اتصال جهازك بالإنترنت ثم اضغط على الزر.</small></div>';
      document.body.appendChild(gate);
      window.WorkHoursI18n?.applyTranslations?.(gate);
      gate.querySelector("#offlineAccessRetry").addEventListener("click", async () => {
        if (state === "verification_required" && detail?.kind === "creator") {
          window.location.assign("/admin/");
          return;
        }
        const button = gate.querySelector("#offlineAccessRetry");
        const help = gate.querySelector("#offlineAccessHelp");
        button.disabled = true;
        button.textContent = "جارٍ التحقق...";
        help.textContent = "يتم الاتصال بالخادم والتحقق من حالة التطبيق.";
        await initialize();
        if (state === "verification_required") {
          button.disabled = false;
          button.textContent = "إعادة المحاولة";
          help.textContent = navigator.onLine ? "تعذر إكمال التحقق. حاول مرة أخرى بعد قليل." : "لا يوجد اتصال بالإنترنت حاليًا.";
        }
      });
    }
    const title = gate.querySelector("h1");
    const description = gate.querySelector("p");
    const button = gate.querySelector("#offlineAccessRetry");
    const help = gate.querySelector("#offlineAccessHelp");
    if (show && detail?.kind === "creator") {
      title.textContent = "انتهت صلاحية المطور على هذا الجهاز";
      description.textContent = tr("license.offline.creator", "لتجديد صلاحية المطور، افتح لوحة المطور وسجّل الدخول ثم اختر «تفعيل هذا الجهاز». سجلاتك وإعداداتك محفوظة في حسابك السحابي، ويلزم الاتصال بالإنترنت للوصول إليها.");
      button.textContent = "فتح لوحة المطور";
      help.textContent = "يلزم تسجيل الدخول إلى لوحة المطور لتجديد الصلاحية.";
    } else {
      title.textContent = "يلزم الاتصال بالإنترنت";
      description.textContent = "يتطلب استخدام Work Hours اتصالًا بالإنترنت. أعد الاتصال ثم اضغط على زر التحقق للمتابعة. بياناتك وسجلاتك محفوظة ولن يتم تسجيل خروجك بسبب انقطاع الاتصال.";
      button.textContent = "إعادة الاتصال والتحقق";
      help.textContent = "تأكد من اتصال جهازك بالإنترنت ثم اضغط على الزر.";
    }
    gate.hidden = !show;
  }
  function renderTrialDays() {
    const card = document.getElementById("trialDaysCard");
    if (!card) return;
    const activeTrial = state === "trial" || state === "expired";
    card.hidden = !activeTrial;
    if (!activeTrial) return;
    const expiresAt = Number(detail?.expiresAt || detail?.trialEndsAt || 0);
    const remainingMs = Math.max(0, expiresAt - Date.now());
    const days = Math.max(0, Math.ceil(remainingMs / 86400000));
    const percent = Math.max(0, Math.min(100, Math.round(remainingMs / (7 * 86400000) * 100)));
    const count = document.getElementById("trialDaysRemaining");
    const fill = document.getElementById("trialProgressFill");
    const track = document.getElementById("trialProgressTrack");
    const caption = document.getElementById("trialDaysCaption");
    const elapsed = document.getElementById("trialDaysElapsed");
    const percentLabel = document.getElementById("trialDaysPercent");
    if (count) count.textContent = String(days);
    if (fill) fill.style.width = percent + "%";
    if (track) track.setAttribute("aria-valuenow", String(days));
    if (caption) caption.textContent = days === 0 ? tr("license.runtime.trial.ended","انتهت الفترة المجانية") : days === 1 ? tr("license.runtime.trial.oneDay","متبقي يوم واحد فقط") : tr("license.runtime.trial.daysText","متبقي {days} أيام من الفترة المجانية").replace("{days}",String(days));
    if (elapsed) elapsed.textContent = days === 0 ? tr("license.runtime.trial.expired","انتهت التجربة") : days <= 2 ? tr("license.runtime.trial.warning","اقترب موعد انتهاء التجربة") : tr("license.runtime.trial.active","التجربة مستمرة");
    if (percentLabel) percentLabel.textContent = percent + "%";
    card.dataset.level = days <= 1 ? "critical" : days <= 2 ? "warning" : "normal";
  }
  function render() {
    renderOfflineGate(state === "verification_required");
    renderTrialDays();
    const expiredNotice = document.getElementById("licenseExpiredNotice");
    if (expiredNotice) expiredNotice.hidden = state !== "expired";
    if (state === "expired") {
      const toggle = document.getElementById("licenseToggle");
      const details = document.getElementById("licenseDetails");
      if (toggle && details) {
        toggle.setAttribute("aria-expanded", "true");
        details.hidden = false;
      }
    }
    const keyField = document.getElementById("licenseKeyField");
    const licenseForm = document.getElementById("licenseForm");
    const licenseMessage = document.getElementById("licenseMessage");
    const purchaseMessage = document.getElementById("licensePurchaseMessage");
    const isActivated = state === "licensed" || state === "creator";
    const isLifetimeLicensed = state === "licensed";
    // Keep all license controls inside the signed-in personal profile.
    // Move the existing nodes instead of cloning them so their handlers and state remain intact.
    const licensePanel = document.getElementById("licensePanel");
    const profileSlot = document.getElementById("accountProfileLicenseSlot");
    if (profileSlot) {
      if (licensePanel && licensePanel.parentElement !== profileSlot) profileSlot.appendChild(licensePanel);
      if (expiredNotice && expiredNotice.parentElement !== profileSlot) profileSlot.appendChild(expiredNotice);
    }
    const licenseChoiceBlock = document.getElementById("licenseChoiceBlock");
    const trialDaysCard = document.getElementById("trialDaysCard");
    const licenseStatus = document.getElementById("licenseStatus");
    const existingDetails = document.getElementById("licenseExistingDetails");
    const existingSummaryLabel = document.getElementById("licenseExistingSummaryLabel");
    const activationHeading = document.getElementById("licenseActivationHeading");
    const activateButton = document.getElementById("licenseActivateButton");
    const licenseFormHelp = document.getElementById("licenseFormHelp");
    const transferOption = document.querySelector("#licenseForm .license-transfer-option");
    if (keyField) keyField.hidden = isActivated;
    if (licenseForm) licenseForm.hidden = state === "creator";
    if (licenseMessage && isActivated) { licenseMessage.textContent = ""; licenseMessage.hidden = true; }
    if (purchaseMessage) purchaseMessage.hidden = isActivated;
    if (licenseChoiceBlock) licenseChoiceBlock.hidden = isLifetimeLicensed;
    if (trialDaysCard && isLifetimeLicensed) trialDaysCard.hidden = true;
    if (licenseStatus) licenseStatus.hidden = isLifetimeLicensed;
    if (existingDetails) existingDetails.hidden = false;
    if (existingSummaryLabel) existingSummaryLabel.textContent = isLifetimeLicensed ? "اشتريت التطبيق بالفعل" : "لديك مفتاح تفعيل بالفعل؟";
    if (activationHeading) activationHeading.hidden = isLifetimeLicensed;
    if (activateButton) activateButton.hidden = isLifetimeLicensed;
    if (licenseFormHelp) licenseFormHelp.hidden = isLifetimeLicensed;
    if (transferOption) transferOption.hidden = state === "creator";
    const licenseFormButton = document.querySelector("#licenseForm .license-activate-btn");
    if (licenseFormButton && !isLifetimeLicensed) licenseFormButton.textContent = "تفعيل الترخيص";
    const el = document.getElementById("licenseStatus");
    if (!el) return;
    const labels = {
      pending: "جارٍ التحقق من الترخيص…",
      trial: "التجربة المجانية نشطة",
      creator: "ترخيص المطور نشط على هذا الجهاز",
      licensed: "الترخيص مدى الحياة نشط",
      expired: "انتهت الفترة المجانية. التطبيق الآن في وضع العرض فقط؛ أدخل مفتاح التفعيل لمتابعة إضافة السجلات وتعديلها.",
      revoked: "تم إيقاف هذا الترخيص من لوحة المطور. إذا كان ذلك بالخطأ، يرجى التواصل مع الدعم بعد اتصال التطبيق بالإنترنت.",
      device_mismatch: "تعذر مطابقة هذا الجهاز مع التفعيل المحفوظ. لم يتم إلغاء الترخيص؛ أدخل رمز نقل التفعيل إلى جهاز آخر لإعادة ربطه بهذا الجهاز.",
      verification_required: "الاتصال بالإنترنت مطلوب. أعد الاتصال للمتابعة.",
      error: "تعذر التحقق من الترخيص. تحقق من اتصال الإنترنت."
    };
    el.textContent = labels[state] || labels.error;
    el.dataset.state = state;
    const topStatus = document.getElementById("licenseTopStatus");
    if (topStatus) {
      const topLabels = {
        pending: "جارٍ التحقق",
        trial: "نسخة مجانية نشطة",
        creator: "المطور",
        licensed: "مدى الحياة",
        expired: "انتهت التجربة",
        revoked: "الترخيص موقوف",
        device_mismatch: "استعادة التفعيل",
        verification_required: "يلزم التحقق",
        error: "تعذر التحقق"
      };
      topStatus.dataset.state = state;
      const label = topStatus.querySelector("span");
      if (label) label.textContent = topLabels[state] || topLabels.error;
    }
    const accountLicenseStatus = document.getElementById("accountProfileLicenseStatus");
    if (accountLicenseStatus) {
      const accountLabels = {
        pending: "جارٍ التحقق من الترخيص",
        trial: "التجربة المجانية نشطة",
        creator: "ترخيص المطور نشط",
        licensed: "الترخيص مدى الحياة نشط",
        expired: "انتهت الفترة المجانية",
        revoked: "الترخيص موقوف",
        device_mismatch: "يلزم استعادة التفعيل",
        verification_required: "يلزم الاتصال للتحقق",
        error: "تعذر التحقق من الترخيص"
      };
      accountLicenseStatus.textContent = accountLabels[state] || accountLabels.error;
      accountLicenseStatus.dataset.state = state;
    }
    const purchaseButton = document.getElementById("licensePurchaseButton");
    if (purchaseButton) {
      purchaseButton.hidden = state === "licensed" || state === "creator";
      if (isNativeAndroid()) {
        purchaseButton.disabled = true;
        const purchaseMessage = document.getElementById("licensePurchaseMessage");
        const lang = window.WorkHoursI18n?.getLanguage?.() || "ar";
        const labels = {ar:"الشراء عبر Google Play غير متاح بعد",en:"Google Play purchase is not available yet",ur:"گوگل پلے سے خریداری ابھی دستیاب نہیں ہے"};
        purchaseButton.textContent = labels[lang] || labels.en;
        if (purchaseMessage) purchaseMessage.hidden = true;
      }
    }
    document.querySelectorAll("[data-license-action]").forEach(node => {
      node.disabled = state !== "trial" && state !== "licensed" && state !== "creator";
    });
  }
  async function request(path, body) {
    const response = await window.WorkHoursApi.fetch(API + "/" + path, {
      method: "POST",
      headers: {"content-type":"application/json"},
      body: JSON.stringify({...body, deviceId: deviceId()})
    });
    const data = await response.json();
    if (!response.ok) { const error = new Error(data.error || "License request failed"); error.status = response.status; throw error; }
    return data;
  }
  async function initialize() {
    if (initializePromise) return initializePromise;
    const releaseProgress = window.WorkHoursActivity?.begin("update",{skipDuringBoot:true});
    initializePromise = (async () => {
      let cached = null;
      cachedEntitlementExpired = false;
      cachedLicensedDeviceMismatch = false;
      try {
        // navigator.onLine is unreliable in Android WebView; the server check below is authoritative.
        // Remove the legacy developer key if storage is available; never persist admin credentials in the browser.
        try { localStorage.removeItem("work-hours-creator-access-key-v1"); } catch (_) {}
        // Keep storage access inside the guarded block: if the browser blocks
        // localStorage, the page must still leave its startup-checking state.
        cached = localStorage.getItem(CACHE_KEY);
        if (cached) {
          try {
            const envelope = JSON.parse(cached);
            const p = envelope && envelope.payload;
            const signatureValid = await verify(envelope);
            const currentDeviceHash = await hashDeviceId(deviceId());
            if (signatureValid && p?.kind === "lifetime" && p.deviceHash !== currentDeviceHash) {
              cachedLicensedDeviceMismatch = true;
              state = "device_mismatch";
              detail = p;
              render();
              return;
            }
            const accepted = await useEnvelope(envelope);
            cachedEntitlementExpired = !accepted && !!p && (
              (p.expiresAt != null && p.expiresAt <= Date.now()) ||
              !Number.isFinite(p.issuedAt) ||
              (p.kind !== "creator" && p.issuedAt + OFFLINE_WINDOW_MS <= Date.now())
            );
            if (accepted && p.kind === "creator") {
              // A creator entitlement is account-scoped. Never let a cached
              // device-bound creator envelope authorize a different account.
              // Clear it and require the current verified account's online status.
              try { localStorage.removeItem(CACHE_KEY); } catch (_) {}
              state = "checking";
              detail = null;
              render();
            }
            if (p?.kind === "creator" && cachedEntitlementExpired) {
              state = "verification_required";
              detail = p;
              render();
              return;
            }
            if (false && cachedEntitlementExpired && !navigator.onLine) {
              state = "verification_required";
              detail = p;
              render();
            }
          } catch (_) {}
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);
        let response;
        try {
          response = await window.WorkHoursApi.fetch(API + "/status?deviceId=" + encodeURIComponent(deviceId()), {
            cache: "no-store",
            signal: controller.signal
          });
        } finally {
          clearTimeout(timeout);
        }

        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "License verification failed");
        // The server is authoritative: if this device no longer owns an active
        // lifetime activation, remove its locally cached recovery credential.
        if (data.status === "revoked") {
          // Clear only the signed local entitlement; preserve the stable device ID
          // and server activation row so the original device can be reactivated.
          try { localStorage.removeItem(CACHE_KEY); } catch (_) {}
          state = "revoked";
          detail = data;
          render();
          return;
        }
        if (data.status !== "licensed" && !cachedLicensedDeviceMismatch && data.status !== "revoked") clearRecoveryCode();
        if (data.status === "not_started") {
          const trialData = await request("trial", {});
          if (trialData.entitlement) await useEnvelope(trialData.entitlement);
        } else if (data.entitlement) {
          const accepted = await useEnvelope(data.entitlement);
          if (!accepted && cachedEntitlementExpired && cached) {
            state = "verification_required";
            detail = JSON.parse(cached).payload;
            render();
          }
        } else if (data.status === "expired") {
          state = "expired";
          detail = data;
          render();
        } else if (data.status === "not_started") {
          state = "error";
          render();
        }
        if (state === "licensed" && navigator.onLine) {
          window.WorkHoursBackup?.sync?.();
        }
      } catch (_) {
        // A cached entitlement never substitutes for a successful online check.
        state = "verification_required";
        render();
      } finally {
        // Reveal the license panel only after its authoritative state has been rendered.
        document.documentElement.classList.remove("license-status-pending");
        window.dispatchEvent(new CustomEvent("workhours:license-ready"));
        connectLicenseEvents();
      }
    })();
    try { await initializePromise; } finally { lastInitializeAt = Date.now(); initializePromise = null; releaseProgress?.(); }
  }
  let licenseEventsSocket = null;
  let licenseEventsReconnectTimer = null;
  function connectLicenseEvents() {
    // Native HTTP status polling below preserves server-side revocation checks
    // without exposing cookies or weakening the WebSocket same-origin policy.
    if (isNativeAndroid()) return;
    if (!navigator.onLine || (state !== "licensed" && state !== "revoked") || !("WebSocket" in window)) return;
    if (licenseEventsSocket && (licenseEventsSocket.readyState === WebSocket.OPEN || licenseEventsSocket.readyState === WebSocket.CONNECTING)) return;
    try {
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const endpoint = protocol + "//" + location.host + API + "/events-stream?deviceId=" + encodeURIComponent(deviceId());
      licenseEventsSocket = new WebSocket(endpoint);
      licenseEventsSocket.addEventListener("message", event => {
        let payload = {};
        try { payload = JSON.parse(event.data); } catch { return; }
        if (payload.type !== "license-control-update") return;
        if (payload.event === "license_revoked" || payload.event === "license_reactivated" ||
            payload.event === "license_device_transferred" || payload.event === "license_device_activated" ||
            payload.event === "license_device_removed" || payload.event === "license_device_restored") {
          refreshDeviceVerification();
        }
      });
      licenseEventsSocket.addEventListener("close", () => {
        licenseEventsSocket = null;
        if (navigator.onLine && (state === "licensed" || state === "revoked")) {
          clearTimeout(licenseEventsReconnectTimer);
          licenseEventsReconnectTimer = window.setTimeout(connectLicenseEvents, 3000);
        }
      });
      licenseEventsSocket.addEventListener("error", () => {
        try { licenseEventsSocket?.close(); } catch {}
      });
    } catch {
      licenseEventsSocket = null;
      clearTimeout(licenseEventsReconnectTimer);
      licenseEventsReconnectTimer = window.setTimeout(connectLicenseEvents, 5000);
    }
  }
  window.addEventListener("offline", () => {
    state = "verification_required";
    detail = null;
    try { licenseEventsSocket?.close(); } catch {}
    licenseEventsSocket = null;
    render();
  });
  window.addEventListener("online", async () => {
    await initialize();
    connectLicenseEvents();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") connectLicenseEvents();
  });
  let deviceStatusRefreshPromise = null;
  async function refreshDeviceVerification() {
    if (!navigator.onLine || (state !== "licensed" && state !== "revoked")) return;
    if (deviceStatusRefreshPromise) return deviceStatusRefreshPromise;
    deviceStatusRefreshPromise = (async () => {
      try {
        const data = await request("status", {});
        if (data.status === "revoked") {
          try { localStorage.removeItem(CACHE_KEY); } catch (_) {}
          state = "revoked";
          detail = data;
          render();
        } else if (data.status === "licensed" && data.entitlement) {
          if (await useEnvelope(data.entitlement)) {
            detail = data;
            render();
          }
        }
      } catch (error) {
        if (error?.status === 401 || error?.status === 403) {
          try { localStorage.removeItem(CACHE_KEY); } catch (_) {}
          state = "verification_required"; detail = null; render();
        }
        // Other temporary network errors do not invalidate the last signed entitlement.
      }
    })();
    try { await deviceStatusRefreshPromise; } finally { deviceStatusRefreshPromise = null; }
  }
  let deviceHeartbeatTimer = null;
  let deviceHeartbeatBusy = false;
  let deviceHeartbeatIntervalMinutes = 0.5;
  function scheduleDeviceHeartbeat(delayMs) {
    if (deviceHeartbeatTimer) window.clearTimeout(deviceHeartbeatTimer);
    deviceHeartbeatTimer = window.setTimeout(sendDeviceHeartbeat, delayMs);
  }
  async function sendDeviceHeartbeat() {
    if (deviceHeartbeatBusy) return;
    if (!navigator.onLine || (state !== "licensed" && state !== "revoked")) {
      scheduleDeviceHeartbeat(60000);
      return;
    }
    deviceHeartbeatBusy = true;
    try {
      const deviceLabel = String(navigator.userAgentData?.platform || navigator.platform || "متصفح").slice(0, 80);
      const data = await request("heartbeat", {deviceLabel});
      if (Number.isFinite(Number(data.intervalMinutes)) && [0.5,1,2,5,10,15,30].includes(Number(data.intervalMinutes))) {
        deviceHeartbeatIntervalMinutes = Number(data.intervalMinutes);
      }
      const delay = data.enabled === false
        ? 5 * 60 * 1000
        : deviceHeartbeatIntervalMinutes * 60 * 1000;
      scheduleDeviceHeartbeat(delay);
    } catch (_) {
      scheduleDeviceHeartbeat(Math.max(60000, deviceHeartbeatIntervalMinutes * 60 * 1000));
    } finally {
      deviceHeartbeatBusy = false;
    }
  }

  async function activate(licenseKey, recoveryCode) {
    const data = await request("activate", {licenseKey, recoveryCode});
    if (!await useEnvelope(data.entitlement)) throw new Error("تعذر التحقق من تصريح الترخيص الموقع.");
    connectLicenseEvents();
    if (data.recoveryCodeEmailSent) {
      clearRecoveryCode();
      const box = document.getElementById("recoveryCodeResult");
      const message = document.getElementById("recoveryCodeResultText");
      const downloadButton = document.getElementById("downloadGeneratedRecoveryCode");
      if (box && message) {
        message.textContent = "تم إرسال رمز نقل التفعيل إلى جهاز آخر إلى بريد الشراء الإلكتروني.";
        box.hidden = false;
      }
      if (downloadButton) downloadButton.hidden = true;
    } else if (data.recoveryCode) {
      generatedRecoveryCode = data.recoveryCode;
      try { localStorage.setItem(RECOVERY_CODE_KEY, generatedRecoveryCode); } catch (_) {}
      const box = document.getElementById("recoveryCodeResult");
      const message = document.getElementById("recoveryCodeResultText");
      const downloadButton = document.getElementById("downloadGeneratedRecoveryCode");
      if (box && message) {
        message.textContent = "تعذر إرسال الرمز إلى البريد؛ احفظ رمز نقل التفعيل إلى جهاز آخر الآن في مكان آمن: " + data.recoveryCode;
        box.hidden = false;
      }
      if (downloadButton) downloadButton.hidden = false;
    }
    window.WorkHoursBackup?.offerRestore?.();
    return data;
  }
  function showPurchaseActivationStatus() {
    const message = document.getElementById("licenseMessage");
    if (message) {
      message.hidden = false;
      message.textContent = tr("license.runtime.payment.processing", "Your payment is complete. Activating your purchase…");
    }
  }
  function finishPurchaseActivationStatus() {}
  async function claimPurchase(transactionId, claimToken) {
    purchaseClaimStarted = true;
    const id = String(transactionId || "").trim();
    const token = String(claimToken || "");
    if (!/^txn_[a-z0-9]{26}$/.test(id)) throw new Error("تعذر قراءة مرجع عملية الشراء من Paddle.");
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("تعذر استعادة إثبات الشراء الآمن من هذا الجهاز.");
    showPurchaseActivationStatus();
    const pendingKey = "work-hours-pending-paddle-transaction-v1";
    const claimKey = "work-hours-pending-paddle-claim-v1";
    try {
      sessionStorage.setItem(pendingKey, id);
      sessionStorage.setItem(claimKey, token);
    } catch (_) {}
    let lastError = null;
    for (let attempt = 0; attempt < 12; attempt++) {
      try {
        const response = await fetch("/api/paddle/claim", {
          method: "POST",
          headers: { "content-type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({ transactionId: id, deviceId: deviceId(), claimToken: token })
        });
        const data = await response.json();
        if (response.ok && data.status === "licensed" && await useEnvelope(data.entitlement)) {
          try {
            sessionStorage.removeItem(pendingKey);
            sessionStorage.removeItem(claimKey);
            pendingPurchaseClaimToken = "";
          } catch (_) {}
          clearRecoveryCode();
          finishPurchaseActivationStatus(true);
          const message = document.getElementById("licenseMessage");
          if (message) { message.textContent = ""; message.hidden = true; }
          const resultBox = document.getElementById("recoveryCodeResult");
          if (resultBox) resultBox.hidden = true;
          if (typeof window.showToast === "function") {
            window.showToast("تم شراء Work Hours وتفعيله بنجاح. أرسلنا رمز نقل التفعيل السري إلى بريدك الإلكتروني.", "success");
          }
          window.WorkHoursBackup?.offerRestore?.();
          return true;
        }
        const retryable = response.status === 409 &&
          ["PURCHASE_NOT_READY", "PURCHASE_EMAIL_PENDING", "TRANSFER_CODE_NOT_READY"].includes(data.error);
        if (!retryable) {
          const error = new Error(data.error || "تعذر تفعيل عملية الشراء تلقائيًا.");
          error.nonRetryable = true;
          throw error;
        }
        lastError = new Error(data.error);
      } catch (error) {
        lastError = error;
        if (error.nonRetryable || !navigator.onLine) break;
      }
      if (attempt < 11) await new Promise(resolve => setTimeout(resolve, 1500));
    }
    const purchaseMessage = document.getElementById("licensePurchaseMessage");
    const failureCode = lastError?.message || "UNKNOWN";
    const friendlyErrors = {
      PURCHASE_NOT_READY: "تم تسجيل الشراء، لكن بيانات الترخيص لم تكتمل بعد. أعد المحاولة بعد قليل.",
      PURCHASE_EMAIL_PENDING: "تم تسجيل الشراء، لكن تأكيد إرسال البريد لم يكتمل. أعد المحاولة بعد قليل.",
      TRANSFER_CODE_NOT_READY: "تم إصدار الترخيص، لكن رمز نقل الجهاز لم يجهز بعد. أعد المحاولة بعد قليل.",
      PURCHASE_CLAIM_MISMATCH: "وصل الشراء، لكن إثبات ربطه بهذا الجهاز غير متطابق. لا تشترِ مرة أخرى؛ نحتاج إلى إصلاح الربط.",
      LICENSE_ALREADY_BOUND_TO_ANOTHER_DEVICE: "الترخيص مرتبط بجهاز آخر. لا تحاول شراءه مرة أخرى؛ نحتاج إلى مراجعة الربط.",
      LICENSE_NOT_ACTIVE: "تم تسجيل الشراء، لكن حالة الترخيص في الخادم ليست نشطة. نحتاج إلى مراجعة الترخيص."
    };
    const message = friendlyErrors[failureCode] || tr("license.runtime.failurePrefix","تعذر إكمال التفعيل التلقائي. رمز المشكلة: ") + failureCode;
    finishPurchaseActivationStatus(false);
    if (purchaseMessage) {
      purchaseMessage.hidden = false;
      purchaseMessage.textContent = message;
    }
    throw new Error(message);
  }
  async function backupRequest(action, backup, baseUpdatedAt) {
    if (state !== "licensed" || !detail?.licenseHash) throw new Error("Ù„Ø§ ÙŠÙˆØ¬Ø¯ ØªØ±Ø®ÙŠØµ Ù†Ø´Ø· Ù„Ù„Ù…Ø²Ø§Ù…Ù†Ø©.");
    const releaseProgress = window.WorkHoursActivity?.begin("sync");
    try {
      const payload = {action, backup, licenseHash: detail.licenseHash, deviceId: deviceId()};
      if (action === "save") payload.baseUpdatedAt = baseUpdatedAt;
      const response = await window.WorkHoursApi.fetch("/api/backup", {
        method: "POST",
        headers: {"content-type":"application/json"},
        cache: "no-store",
        body: JSON.stringify(payload)
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Backup request failed");
      return data;
    } finally {
      releaseProgress?.();
    }
  }
  window.WorkHoursLicense = {
    canWrite: () => state === "trial" || state === "licensed" || state === "creator",
    getState: () => state,
    activate,
    refresh: initialize,
    backupRequest
  };
  let paddleSdkPromise = null;
  function loadPaddleSdk() {
    if (isNativeAndroid()) return Promise.reject(new Error("Paddle is available on the web only"));
    if (window.Paddle) return Promise.resolve(window.Paddle);
    if (paddleSdkPromise) return paddleSdkPromise;
    paddleSdkPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
      script.async = true;
      script.onload = () => {
        if (window.Paddle) resolve(window.Paddle);
        else { paddleSdkPromise = null; reject(new Error("Checkout SDK unavailable")); }
      };
      script.onerror = () => { paddleSdkPromise = null; reject(new Error("Could not load secure checkout")); };
      document.head.appendChild(script);
    });
    return paddleSdkPromise;
  }

  async function initializePaddle() {
    if (paddleReady && window.Paddle) return;
    const [Paddle, config] = await Promise.all([loadPaddleSdk(), loadPaddleConfig()]);
    Paddle.Environment.set(config.environment);
    Paddle.Initialize({
      token: config.clientToken,
      eventCallback: event => {
        const purchaseMessage = document.getElementById("licensePurchaseMessage");
        if (event?.name === "checkout.completed") {
          const transactionId = event?.data?.transaction_id || event?.data?.transactionId;
          const claimToken = (() => {
            try { return pendingPurchaseClaimToken || sessionStorage.getItem("work-hours-pending-paddle-claim-v1") || ""; }
            catch (_) { return ""; }
          })();
          showPurchaseActivationStatus();
          if (purchaseMessage) {
            purchaseMessage.hidden = false;
            purchaseMessage.textContent = tr("license.runtime.payment.processing", "Your payment is complete. Activating your purchase?");
          }
          if (transactionId) {
            claimPurchase(transactionId, claimToken).catch(error => {
              if (purchaseMessage) purchaseMessage.textContent = error.message || tr("license.runtime.purchase.autoFailedNow", "Could not activate the purchase yet. Please try again.");
            });
          } else if (purchaseMessage) {
            purchaseMessage.textContent = tr("license.runtime.payment.noReference", "The payment confirmation did not include a transaction reference. Contact support if you were charged.");
            finishPurchaseActivationStatus(false);
          }
        }
        if (event?.name === "checkout.error") {
          pendingPurchaseClaimToken = "";
          try { sessionStorage.removeItem("work-hours-pending-paddle-claim-v1"); } catch (_) {}
          if (purchaseMessage) purchaseMessage.textContent = tr("license.runtime.payment.failed", "Checkout could not be completed. Please try again.");
        }
      }
    });
    paddleReady = true;
    updateLocalizedPurchasePrice().catch(() => {});
  }

  document.addEventListener("DOMContentLoaded", async () => {
    const accountReady = window.WorkHoursAccount?.ready ? await window.WorkHoursAccount.ready : true;
    const needsAccountLogin = accountReady === false;
    if (needsAccountLogin) {
      // Authentication is required before license status can be queried.
      // Keep the email/Google account gate visible instead of mislabeling HTTP 401 as offline.
      state = "pending";
      detail = null;
      render();
      document.documentElement.classList.remove("license-status-pending");
      window.dispatchEvent(new CustomEvent("workhours:license-ready"));
      window.addEventListener("workhours:login-complete", () => {
        initializePromise = null;
        initialize();
      });
    }
    if (window.WorkHoursI18n?.ready) await window.WorkHoursI18n.ready;
    render();
    setupCodeDownloads();
    const purchaseButton = document.getElementById("licensePurchaseButton");
    const purchaseMessage = document.getElementById("licensePurchaseMessage");
    if (purchaseButton && !isNativeAndroid()) {
      purchaseButton.addEventListener("click", async () => {
        if (!paddleReady || !window.Paddle) {
          purchaseButton.disabled = true;
          try {
            await initializePaddle();
          } catch (error) {
            if (purchaseMessage) {
              purchaseMessage.hidden = false;
              purchaseMessage.textContent = tr("license.runtime.payment.loadFailed", "Secure checkout could not be loaded. Check your connection and try again.");
            }
            purchaseButton.disabled = false;
            return;
          }
          purchaseButton.disabled = false;
        }
        try {
          const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
          const claimToken = Array.from(tokenBytes).map(byte => byte.toString(16).padStart(2, "0")).join("");
          pendingPurchaseClaimToken = claimToken;
          try { sessionStorage.setItem("work-hours-pending-paddle-claim-v1", claimToken); } catch (_) {}
          window.Paddle.Checkout.open({
            items: [{ priceId: paddleConfig.priceId, quantity: 1 }],
            customer: { email: window.WorkHoursAccount?.getUser?.() || undefined },
            customData: { work_hours_claim_token: claimToken },
            settings: { displayMode: "overlay", theme: "light" }
          });
        } catch (error) {
          try { sessionStorage.removeItem("work-hours-pending-paddle-claim-v1"); } catch (_) {}
          if (purchaseMessage) purchaseMessage.textContent = tr("license.runtime.payment.openFailed", "Checkout could not be opened. Please try again.");
        }
      });
    }
    const recoveryToggle = document.getElementById("recoveryCodeToggle");
    const recoveryField = document.getElementById("recoveryCodeField");
    if (recoveryToggle && recoveryField) recoveryToggle.addEventListener("click", () => {
      const willShow = recoveryField.hidden;
      recoveryField.hidden = !willShow;
      recoveryToggle.setAttribute("aria-expanded", String(willShow));
      if (willShow) document.getElementById("recoveryCode")?.focus();
    });
    const expiredAction = document.getElementById("licenseExpiredAction");
    if (expiredAction) expiredAction.addEventListener("click", () => {
      const toggle = document.getElementById("licenseToggle");
      const details = document.getElementById("licenseDetails");
      const keyInput = document.getElementById("licenseKey");
      if (toggle && details) {
        toggle.setAttribute("aria-expanded", "true");
        details.hidden = false;
      }
      document.getElementById("licensePanel")?.scrollIntoView({behavior:"smooth", block:"start"});
      window.setTimeout(() => keyInput?.focus({preventScroll:true}), 350);
    });
    const form = document.getElementById("licenseForm");
    if (form) form.addEventListener("submit", async event => {
      event.preventDefault();
      const keyInput = document.getElementById("licenseKey");
      const key = keyInput ? keyInput.value.trim() : "";
      const recovery = document.getElementById("recoveryCode").value.trim();
      const msg = document.getElementById("licenseMessage");
      msg.textContent = "جارٍ تفعيل الترخيص…";
      try {
        await activate(key, recovery);
        msg.textContent = "تم تفعيل الترخيص على هذا الجهاز.";
        msg.hidden = true;
        if (typeof window.showToast === "function") window.showToast("تم تفعيل الترخيص بنجاح على هذا الجهاز.", "success");
      } catch (error) {
        msg.textContent = error.message;
        msg.hidden = false;
        if (typeof window.showToast === "function") window.showToast(error.message, "error");
      }
    });
    if (!needsAccountLogin) initialize();
    if (!needsAccountLogin) scheduleDeviceHeartbeat(1500);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") scheduleDeviceHeartbeat(1000);
    });
    window.addEventListener("online", () => scheduleDeviceHeartbeat(1000));
    if (!isNativeAndroid()) try {
      const pendingTransaction = sessionStorage.getItem("work-hours-pending-paddle-transaction-v1");
      const pendingClaimToken = sessionStorage.getItem("work-hours-pending-paddle-claim-v1");
      if (pendingTransaction && pendingClaimToken) {
        showPurchaseActivationStatus();
        claimPurchase(pendingTransaction, pendingClaimToken).catch(() => { finishPurchaseActivationStatus(false); });
      }
    } catch (_) {}
    // Trial status does not need a network round-trip every 15 seconds.
    // Signed entitlements remain authoritative; refresh periodically while visible.
    window.setInterval(() => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      const lastVerifiedAt = Number(detail?.checkedAt || detail?.issuedAt || 0);
      const verificationExpired = lastVerifiedAt > 0 && Date.now() - lastVerifiedAt >= OFFLINE_WINDOW_MS;
      if ((state === "licensed" || state === "trial") && verificationExpired) {
        state = "verification_required";
        render();
        initialize();
        return;
      }
      if (state === "trial") {
        if (Date.now() - lastInitializeAt >= 5 * 60 * 1000) initialize();
      } else if (state === "verification_required") {
        initialize();
      } else if (state === "expired") {
        renderTrialDays();
      } else if (state === "licensed" || state === "revoked") {
        refreshDeviceVerification();
      }
    }, 60000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      if (state === "trial" && Date.now() - lastInitializeAt >= 60000) initialize();
      else refreshDeviceVerification();
    });
    window.addEventListener("online", initialize);
  });
})();