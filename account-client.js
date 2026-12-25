(() => {
  const API = "/api/account";
  const DEVICE_KEY = "work-hours-license-device-v1";
  const LEGACY_SYNC_KEY = "work-hours-account-sync-v1";
  try { localStorage.removeItem(LEGACY_SYNC_KEY); } catch (_) {}
  let challengeId = "";
  let email = "";
  let busy = false;
  let syncTimer = null;
  let cloudData = null;
  let cloudUpdatedAt = 0;
  let resolveReady;
  let readyDone = false;
  const ready = new Promise(resolve => { resolveReady = resolve; });

  function deviceId() {
    let id = "";
    try { id = localStorage.getItem(DEVICE_KEY) || ""; } catch (_) {}
    if (!id) {
      try {
        const item = document.cookie.split(";").map(x => x.trim()).find(x => x.startsWith(DEVICE_KEY + "="));
        if (item) id = decodeURIComponent(item.slice(DEVICE_KEY.length + 1));
      } catch (_) {}
    }
    if (!id) id = crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(24))).map(x => x.toString(16).padStart(2,"0")).join("");
    try { localStorage.setItem(DEVICE_KEY,id); } catch (_) {}
    try { document.cookie = DEVICE_KEY + "=" + encodeURIComponent(id) + "; Path=/; Max-Age=31536000; SameSite=Lax; Secure"; } catch (_) {}
    return id;
  }

  async function api(path, options = {}) {
    const response = await fetch(API + "/" + path, {
      method: options.method || "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: options.body ? {"content-type":"application/json"} : {},
      body: options.body ? JSON.stringify(options.body) : undefined
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || tr("account.error.connection", "تعذر الاتصال بخدمة الحساب."));
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function el(id) { return document.getElementById(id); }
  function tr(key, fallback) { return window.WorkHoursI18n?.translate(key, fallback) || fallback; }
  function setGoogleSignInVisible(visible) {
    const target = el("googleSignInButton");
    if (target) target.hidden = !visible;
    const section = target?.closest(".google-auth-section");
    if (section) section.hidden = !visible;
  }
  let noticeTimer = null;
  function message(value, kind = "info") {
    const liveRegion = el("accountMessage");
    if (liveRegion) {
      liveRegion.textContent = value || "";
      liveRegion.dataset.kind = kind;
      liveRegion.hidden = true;
    }
    const previous = el("accountNotice");
    if (previous) previous.remove();
    if (noticeTimer) window.clearTimeout(noticeTimer);
    if (!value) return;
    const notice = document.createElement("div");
    notice.id = "accountNotice";
    notice.className = "account-notice account-notice-" + (["success","error","warning"].includes(kind) ? kind : "info");
    notice.setAttribute("role", kind === "error" ? "alert" : "status");
    notice.setAttribute("aria-live", kind === "error" ? "assertive" : "polite");
    const icon = document.createElement("span");
    icon.className = "account-notice-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = kind === "success" ? "✓" : kind === "error" ? "!" : kind === "warning" ? "⚠" : "i";
    const copy = document.createElement("span");
    copy.className = "account-notice-copy";
    const heading = document.createElement("strong");
    heading.textContent = kind === "success" ? tr("account.success", "تم بنجاح") : kind === "error" ? tr("account.error.complete", "تعذر إكمال العملية") : kind === "warning" ? tr("account.notice", "تنبيه") : tr("account.notification", "إشعار");
    const body = document.createElement("span");
    body.textContent = value;
    copy.append(heading, body);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "account-notice-close";
    close.setAttribute("aria-label", tr("account.close", "إغلاق الإشعار"));
    close.textContent = "×";
    close.addEventListener("click", () => notice.remove());
    notice.append(icon, copy, close);
    document.body.appendChild(notice);
    noticeTimer = window.setTimeout(() => {
      notice.classList.add("is-leaving");
      window.setTimeout(() => notice.remove(), 280);
    }, 5200);
  }
  function gate(show = true) {
    const panel = el("accountGate");
    if (panel) panel.hidden = !show;
    document.documentElement.classList.toggle("account-checking", show);
  }
  function finishReady() {
    if (readyDone) return;
    readyDone = true;
    const profileCard=el("accountProfileCard");
    if(profileCard) profileCard.hidden=false;
    const profileEmail=el("accountProfileEmail");
    if(profileEmail) profileEmail.textContent=el("accountSignedEmail")?.textContent||email;
    const profileName=el("accountProfileName");
    const workerName=el("workerName");
    if(profileName) profileName.textContent=workerName?.value?.trim()||tr("account.user", "مستخدم Work Hours");
    gate(false);
    resolveReady(true);
    window.dispatchEvent(new CustomEvent("workhours:account-ready"));
  }
  function cloneData(data) {
    return JSON.parse(JSON.stringify({
      records:Array.isArray(data?.records)?data.records:[],
      settings:data?.settings&&typeof data.settings==="object"?data.settings:{}
    }));
  }
  function applyBackup(backup, updatedAt) {
    cloudData = cloneData(backup);
    cloudUpdatedAt = Number(updatedAt)||0;
  }
  // Serialize account snapshot writes so two rapid edits cannot race and
  // overwrite a newer snapshot with an older request.
  let syncQueue = Promise.resolve();
  function syncNow(force = false, suppliedData = null) {
    const snapshot = cloneData(suppliedData || cloudData || {records:[],settings:{}});
    const run = async () => {
      if (!navigator.onLine) throw new Error(tr("account.cloud.saveRequired", "يلزم الاتصال بالإنترنت لحفظ بياناتك."));
      const result = await api("sync",{method:"POST",body:{backup:snapshot,baseUpdatedAt:cloudUpdatedAt,force}});
      if (result.saved) {
        cloudUpdatedAt = Number(result.updatedAt)||Date.now();
      }
      return !!result.saved;
    };
    const pending = syncQueue.then(run,run);
    syncQueue = pending.catch(() => false);
    return pending;
  }
  async function saveData(data) {
    if (!readyDone) throw new Error(tr("account.cloud.notReady", "لم يكتمل تحميل بيانات الحساب السحابية بعد."));
    if (!navigator.onLine) throw new Error(tr("account.cloud.onlineRequired", "الاتصال بالإنترنت مطلوب لحفظ بياناتك."));
    const snapshot = cloneData(data);
    const saved = await syncNow(false,snapshot);
    if (!saved) throw new Error(tr("account.cloud.notConfirmed", "لم يؤكد الخادم حفظ بيانات الحساب."));
    // Promote the snapshot to the in-memory source of truth only after the server confirms it.
    cloudData = snapshot;
    return true;
  }
  function isValidCloudSnapshot(result) {
    return !!result?.exists &&
      Array.isArray(result.backup?.records) &&
      !!result.backup?.settings &&
      typeof result.backup.settings === "object";
  }
  async function reconcileCloud() {
    if (!navigator.onLine) throw new Error(tr("account.cloud.openRequired", "الاتصال بالإنترنت مطلوب لفتح بيانات الحساب."));
    let result = await api("sync");
    if (!result.exists) {
      // A newly created account (or an account whose first sync never completed)
      // needs an initial cloud document before the app can become ready.
      // Create it conditionally at version 0 so an existing snapshot is never overwritten.
      const initialSnapshot = {records:[],settings:{}};
      try {
        const seeded = await api("sync",{
          method:"POST",
          body:{backup:initialSnapshot,baseUpdatedAt:0,force:false}
        });
        if (!seeded.saved) throw new Error(tr("account.cloud.createFailed", "تعذر إنشاء ملف بيانات الحساب السحابي."));
        applyBackup(initialSnapshot,seeded.updatedAt);
        return;
      } catch (seedError) {
        // Another device may have initialized the account between our GET and POST.
        // In that case, load its snapshot rather than replacing it with an empty one.
        result = await api("sync");
        if (!isValidCloudSnapshot(result)) throw seedError;
      }
    }
    if (!isValidCloudSnapshot(result)) {
      throw new Error(tr("account.cloud.invalid", "النسخة السحابية غير مكتملة أو غير صالحة. لم نفتح التطبيق حفاظًا على بياناتك."));
    }
    applyBackup(result.backup,result.updatedAt);
  }
  async function enterAccount(data, options = {}) {
    const profile = data || await api("me");
    if (profile.deviceStatus === "transfer_required" || profile.deviceStatus === "transferred" || profile.deviceStatus === "revoked") {
      // accountGate starts hidden to prevent a login flash; explicitly show it
      // when this session requires the user to transfer the account to this device.
      gate(true);
      el("accountLoginForm").hidden = true;
      el("accountCodeForm").hidden = true;
      setGoogleSignInVisible(false);
      const loginDivider = document.querySelector(".account-login-divider");
      if (loginDivider) loginDivider.hidden = true;
      el("accountTransferPanel").hidden = false;
      el("accountSignedEmail").textContent = profile.user?.email || email;
      message(tr("account.device.other", "هذا الحساب مرتبط بجهاز آخر. يمكنك نقل الحساب إلى هذا الجهاز بعد التحقق من بريدك الإلكتروني."), "warning");
      return false;
    }
    if (profile.deviceStatus !== "bound") throw new Error(tr("account.device.verify", "تعذر تأكيد ارتباط هذا الجهاز بالحساب."));
    el("accountSignedEmail").textContent = profile.user?.email || email;
    try {
      await reconcileCloud();
    } catch (error) {
      gate(true);
      message((error?.message||tr("account.cloud.loadFailed", "تعذر تحميل بيانات الحساب من السحابة."))+tr("account.reload", " أعد تحميل الصفحة للمحاولة مجددًا."),"error");
      console.warn("Initial cloud bootstrap failed:",error);
      return false;
    }
    finishReady();
    if (options.afterLogin === true) {
      window.dispatchEvent(new CustomEvent("workhours:login-complete"));
    }
    return true;
  }
  async function restoreSession() {
    try {
      const profile = await api("me");
      await enterAccount(profile);
    } catch (error) {
      if (error.status === 401) {
        gate(true);
        message(tr("account.login.required", "سجّل الدخول ببريدك الإلكتروني للمتابعة."));
      } else {
        gate(true);
        message(error.message,"error");
      }
    } finally {
      // Always release the reload cover once session restoration has resolved.
      // A signed-out or transfer-required account must show its account gate,
      // while a successfully restored account is revealed by app.js showTab().
      if (!readyDone) {
        // A signed-out or blocked account has reached its real stopping point: show the login/transfer gate.
        document.documentElement.classList.remove("license-checking", "page-restoring", "startup-progress-active");
      }
    }
  }

  window.WorkHoursAccount = {
    ready,
    getData() { return cloudData ? cloneData(cloudData) : null; },
    async saveData(data) { return saveData(data); },
    async syncNow() { if (!readyDone || !navigator.onLine) return false; return syncNow(false); },
    // No background upload from browser storage: the server is authoritative.
    async sync() { return false; },
    getUser() { return el("accountSignedEmail")?.textContent || ""; },
    async logout() {
      try { await api("logout",{method:"POST",body:{}}); } catch (_) {}
      location.reload();
    }
  };

  let googleTokenClient = null;
  let nativeGoogleSignIn = null;
  const GOOGLE_WEB_CLIENT_ID = "269333989603-hkh46ercpbv9uefcj8egsfqhurkr5pcl.apps.googleusercontent.com";
  function isNativeAndroid() {
    return window.Capacitor?.isNativePlatform?.() === true &&
      window.Capacitor?.getPlatform?.() === "android";
  }
  async function initializeNativeGoogleSignIn(button) {
    try {
      const registerPlugin = window.Capacitor?.registerPlugin;
      if (typeof registerPlugin !== "function") {
        throw new Error("تعذر تهيئة خدمة Google الأصلية على هذا الجهاز.");
      }
      nativeGoogleSignIn = registerPlugin("GoogleSignIn");
      await nativeGoogleSignIn.initialize({
        clientId: GOOGLE_WEB_CLIENT_ID,
        scopes: ["openid", "email"]
      });
      button.disabled = false;
      button.setAttribute("aria-busy", "false");
      button.addEventListener("click", async () => {
        if (!nativeGoogleSignIn || busy) return;
        busy = true;
        setGoogleBusy(true);
        message(tr("account.google.checking", "جارٍ التحقق من حساب Google…"));
        try {
          const result = await nativeGoogleSignIn.signIn();
          if (!result?.accessToken) {
            throw new Error(tr("account.google.verify", "لم يكتمل التحقق من Google. حاول مجددًا."));
          }
          const profile = await api("google", {
            method: "POST",
            body: { accessToken: result.accessToken, deviceId: deviceId() }
          });
          await enterAccount(profile, { afterLogin: true });
        } catch (error) {
          const code = error?.code || error?.message || "";
          if (!["AUTHORIZATION_CANCELED", "SIGN_IN_CANCELED"].includes(code)) {
            const fallback = code === "NO_CREDENTIAL_AVAILABLE"
              ? "لم يتم العثور على حساب Google متاح على الجهاز."
              : code === "PROVIDER_CONFIGURATION_ERROR"
                ? "إعدادات تسجيل الدخول باستخدام Google غير مكتملة."
                : error?.message || tr("account.google.failed", "تعذر إكمال تسجيل الدخول باستخدام Google. حاول مجددًا.");
            message(fallback, "error");
          }
        } finally {
          busy = false;
          setGoogleBusy(false);
        }
      });
    } catch (error) {
      button.disabled = true;
      message(error?.message || tr("account.google.unavailable", "تعذر تحميل خدمة تسجيل الدخول باستخدام Google. أعد تحميل الصفحة وحاول مجددًا."), "error");
    }
  }
  function setGoogleBusy(value) {
    const button = el("googleSignInButton");
    if (!button) return;
    button.disabled = !!value;
    button.setAttribute("aria-busy", value ? "true" : "false");
  }
  function handleGoogleToken(response) {
    if (response?.error) {
      if (response.error !== "popup_closed" && response.error !== "access_denied") message(tr("account.google.failed", "تعذر إكمال تسجيل الدخول باستخدام Google. حاول مجددًا."),"error");
      return;
    }
    if (!response?.access_token || busy) {
      if (!response?.access_token) message(tr("account.google.verify", "لم يكتمل التحقق من Google. حاول مجددًا."),"error");
      return;
    }
    busy = true;
    setGoogleBusy(true);
    message(tr("account.google.checking", "جارٍ التحقق من حساب Google…"));
    api("google",{method:"POST",body:{accessToken:response.access_token,deviceId:deviceId()}})
      .then(profile => enterAccount(profile,{afterLogin:true}))
      .catch(error => message(error.message,"error"))
      .finally(() => { busy = false; setGoogleBusy(false); });
  }
  function initializeGoogleSignIn() {
    const button = el("googleSignInButton");
    if (!button || button.dataset.initialized === "true") return false;
    if (isNativeAndroid()) {
      button.dataset.initialized = "true";
      initializeNativeGoogleSignIn(button);
      return true;
    }
    if (!window.google?.accounts?.oauth2) return false;
    button.dataset.initialized = "true";
    googleTokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id:GOOGLE_WEB_CLIENT_ID,
      scope:"openid email",
      callback:handleGoogleToken,
      error_callback:error => {
        if (error?.type !== "popup_closed") message(tr("account.google.failed", "تعذر إكمال تسجيل الدخول باستخدام Google. حاول مجددًا."),"error");
      }
    });
    button.disabled = false;
    button.setAttribute("aria-busy","false");
    button.addEventListener("click", () => {
      if (!googleTokenClient || busy) return;
      try { googleTokenClient.requestAccessToken({prompt:"select_account"}); }
      catch (_) { message(tr("account.google.popup", "تعذر فتح نافذة Google. تحقق من إعدادات المتصفح ثم حاول مجددًا."),"error"); }
    });
    return true;
  }
  const googleLoadTimer = window.setInterval(() => {
    if (initializeGoogleSignIn()) window.clearInterval(googleLoadTimer);
  },250);
  window.setTimeout(()=>{
    window.clearInterval(googleLoadTimer);
    const button = el("googleSignInButton");
    if (button && button.dataset.initialized !== "true") {
      button.disabled = true;
      message(tr("account.google.unavailable", "تعذر تحميل خدمة تسجيل الدخول باستخدام Google. أعد تحميل الصفحة وحاول مجددًا."),"error");
    }
  },15000);
  document.addEventListener("DOMContentLoaded", async () => {
    await window.WorkHoursI18n?.ready;
    const emailForm = el("accountLoginForm");
    const codeForm = el("accountCodeForm");
    const transferButton = el("accountTransferButton");
    const resendButton = el("accountResendCode");
    const resendCountdown = el("accountResendCountdown");
    let resendSeconds = 0;
    let resendInterval = null;
    function startResendCountdown(seconds = 60) {
      resendSeconds = Math.max(0, Math.ceil(seconds));
      if (resendInterval) window.clearInterval(resendInterval);
      const renderCountdown = () => {
        const minutes = String(Math.floor(resendSeconds / 60)).padStart(2, "0");
        const secondsLeft = String(resendSeconds % 60).padStart(2, "0");
        if (resendButton) {
          resendButton.disabled = resendSeconds > 0;
          resendButton.textContent = resendSeconds > 0
            ? tr("account.otp.resendAfter", "إعادة إرسال الرمز بعد ") + minutes + ":" + secondsLeft
            : tr("account.otp.resendNow", "إعادة إرسال الرمز الآن");
        }
        if (resendCountdown) {
          resendCountdown.hidden = resendSeconds <= 0;
          resendCountdown.textContent = resendSeconds > 0
            ? tr("account.otp.requestAfter", "يمكنك طلب رمز جديد بعد ") + minutes + ":" + secondsLeft
            : "";
        }
        if (resendSeconds <= 0 && resendInterval) {
          window.clearInterval(resendInterval);
          resendInterval = null;
        }
      };
      renderCountdown();
      if (resendSeconds > 0) {
        resendInterval = window.setInterval(() => {
          resendSeconds = Math.max(0, resendSeconds - 1);
          renderCountdown();
        }, 1000);
      }
    }
    if (emailForm) emailForm.addEventListener("submit",async event => {
      event.preventDefault();
      if (busy) return;
      email = (el("accountEmail")?.value || "").trim().toLowerCase();
      busy = true;
      const button = emailForm.querySelector("button[type=submit]");
      if (button) button.disabled = true;
      message(tr("account.otp.sending", "جارٍ إرسال رمز التحقق إلى بريدك…"));
      try {
        const result = await api("request-code",{method:"POST",body:{email}});
        challengeId = result.challengeId;
        emailForm.hidden = true;
        codeForm.hidden = false;
        setGoogleSignInVisible(false);
        const loginDivider = document.querySelector(".account-login-divider");
        if (loginDivider) loginDivider.hidden = true;
        el("accountCodeEmail").textContent = email;
        el("accountOtp")?.focus();
        startResendCountdown(60);
        message(tr("account.otp.sent", "أرسلنا رمز التحقق إلى بريدك الإلكتروني. يمكنك طلب رمز جديد بعد انتهاء العدّاد."),"success");
      } catch (error) { message(error.message,"error"); }
      finally { busy = false; if (button) button.disabled = false; }
    });
    if (codeForm) codeForm.addEventListener("submit",async event => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      const button = codeForm.querySelector("button[type=submit]");
      if (button) button.disabled = true;
      message(tr("account.otp.checking", "جارٍ التحقق من الرمز…"));
      try {
        const result = await api("verify-code",{method:"POST",body:{email,challengeId,code:el("accountOtp")?.value||"",deviceId:deviceId()}});
        await enterAccount(result,{afterLogin:true});
      } catch (error) { message(error.message,"error"); }
      finally { busy = false; if (button) button.disabled = false; }
    });
    if (resendButton) resendButton.addEventListener("click",async () => {
      if (busy || resendSeconds > 0 || !email) return;
      busy = true;
      resendButton.disabled = true;
      resendButton.textContent = tr("account.otp.sendingAgain", "جارٍ إرسال الرمز…");
      try {
        const result = await api("request-code",{method:"POST",body:{email}});
        challengeId = result.challengeId;
        if (el("accountOtp")) el("accountOtp").value = "";
        startResendCountdown(60);
        el("accountOtp")?.focus();
        message(tr("account.otp.resent", "تم إرسال رمز تحقق جديد إلى بريدك الإلكتروني."),"success");
      } catch (error) {
        message(error.message,"error");
        if (/انتظر دقيقة|حد طلب الرموز/.test(error.message || "")) startResendCountdown(60);
        else {
          resendButton.disabled = false;
          resendButton.textContent = tr("account.otp.resendNow", "إعادة إرسال الرمز الآن");
        }
      } finally { busy = false; }
    });
    const back = el("accountBackToEmail");
    if (back) back.addEventListener("click",() => {
      codeForm.hidden = true;
      emailForm.hidden = false;
      setGoogleSignInVisible(true);
      const loginDivider = document.querySelector(".account-login-divider");
      if (loginDivider) loginDivider.hidden = false;
      challengeId = "";
      if (resendInterval) window.clearInterval(resendInterval);
      resendInterval = null;
      resendSeconds = 0;
      if (resendButton) { resendButton.disabled = false; resendButton.textContent = tr("account.otp.resendNow", "إعادة إرسال الرمز الآن"); }
      if (resendCountdown) { resendCountdown.hidden = true; resendCountdown.textContent = ""; }
      if (el("accountOtp")) el("accountOtp").value = "";
      message("");
    });
    if (transferButton) transferButton.addEventListener("click",async () => {
      if (busy) return;
      busy = true;
      transferButton.disabled = true;
      message(tr("account.transfer.sending", "جارٍ نقل ارتباط الحساب والترخيص إلى هذا الجهاز…"));
      try {
        const transferResult=await api("transfer-device",{method:"POST",body:{deviceId:deviceId()}});
        const profile = await api("me");
        if (profile.deviceStatus !== "bound") throw new Error(tr("account.transfer.failed", "لم يكتمل ربط الجهاز الجديد."));
        await reconcileCloud();
        finishReady();
        window.setTimeout(()=>window.showToast?.(transferResult.emailSent?tr("account.transfer.notice", "تم نقل الحساب والتراخيص إلى هذا الجهاز وإرسال إشعار إلى بريدك."):tr("account.transfer.success", "تم نقل الحساب والتراخيص إلى هذا الجهاز."), "success"),250);
      } catch (error) { message(error.message,"error"); }
      finally { busy = false; transferButton.disabled = false; }
    });
    const logout = el("accountLogoutButton");
    const transferLogout = el("accountTransferLogoutButton");
    const updateProfileName = () => {
      const name = el("workerName")?.value?.trim() || tr("account.user", "مستخدم Work Hours");
      const profileName = el("accountProfileName");
      if (profileName) profileName.textContent = name;
    };
    el("workerName")?.addEventListener("input", updateProfileName);
    el("workerName")?.addEventListener("change", updateProfileName);
    window.addEventListener("workhours:account-ready", updateProfileName);
    window.addEventListener("workhours:settings-filled", updateProfileName);
    if (logout) logout.addEventListener("click",() => {
      if (window.confirm(tr("account.logout.confirm", "هل تريد تسجيل الخروج من حسابك؟"))) window.WorkHoursAccount.logout();
    });
    if (transferLogout) transferLogout.addEventListener("click",() => {
      if (window.confirm(tr("account.logout.confirm", "هل تريد تسجيل الخروج من حسابك؟"))) window.WorkHoursAccount.logout();
    });
    restoreSession();
    window.addEventListener("online",() => window.WorkHoursAccount?.sync?.());
    document.addEventListener("visibilitychange",() => { if(document.visibilityState==="visible") window.WorkHoursAccount?.sync?.(); });
  });
})();
