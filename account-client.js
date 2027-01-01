(() => {
  // Capacitor forwards native plugin response payloads to the WebView console.
  // Never log Google identity tokens or other credential-bearing plugin results.
  if (window.Capacitor?.isNativePlatform?.()) window.Capacitor.logFromNative = () => {};
  const API = "/api/account";
  const DEVICE_KEY = "work-hours-license-device-v1";
  const LEGACY_SYNC_KEY = "work-hours-account-sync-v1";
  try { localStorage.removeItem(LEGACY_SYNC_KEY); } catch (_) {}
  let challengeId = "";
  let email = "";
  let busy = false;
  let authProgressRelease = null;
  let authTransitionAwaitingRoute = false;
  let syncTimer = null;
  let cloudData = null;
  let cloudUpdatedAt = 0;
  let resolveReady;
  let readyDone = false;
  let accountClosing = false;
  let accountRouteRedirecting = false;
  let readyResolved = false;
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

  let nativeDeviceReady;
  let nativeQaInstall = false;
  function restoreNativeDevice() {
    if (!window.WorkHoursApi?.isPackagedAndroid()) return Promise.resolve();
    if (!nativeDeviceReady) nativeDeviceReady = (async () => {
      try {
        const bridge = window.Capacitor?.Plugins?.WorkHoursApi;
        const match = await bridge?.getSessionDeviceId?.();
        nativeQaInstall = match?.qaInstall === true;
        if (typeof match?.deviceId === "string" && match.deviceId.length >= 16 && match.deviceId.length <= 100) {
          localStorage.setItem(DEVICE_KEY, match.deviceId);
          document.cookie = DEVICE_KEY + "=" + encodeURIComponent(match.deviceId) + "; Path=/; Max-Age=31536000; SameSite=Lax; Secure";
        }
      } catch (_) { /* A missing legacy cookie must not stop a fresh OTP login. */ }
    })();
    return nativeDeviceReady;
  }
  async function api(path, options = {}) {
    await restoreNativeDevice();
    const response = await window.WorkHoursApi.fetch(API + "/" + path, {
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
    if (nativeQaInstall) visible = false;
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
    icon.innerHTML = kind === "success" ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.2 4.2L19 6.8"/></svg>' : kind === "error" ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5m0 3h.01"/><circle cx="12" cy="12" r="9"/></svg>' : kind === "warning" ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5m0 3h.01"/><path d="M10.3 3.9 2.8 17a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3l-7.5-13.1a2 2 0 0 0-3.4 0Z"/></svg>' : '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></svg>';
    const copy = document.createElement("span");
    copy.className = "account-notice-copy";
    const heading = document.createElement("strong");
    heading.textContent = kind === "success" ? tr("account.success", "Success") : kind === "error" ? tr("account.error.complete", "Something went wrong") : kind === "warning" ? tr("account.notice", "Notice") : tr("account.notification", "Notification");
    const body = document.createElement("span");
    body.textContent = value;
    copy.append(heading, body);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "account-notice-close";
    close.setAttribute("aria-label", tr("account.close", "Close notification"));
    close.textContent = "\u00D7";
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
    if(profileName) profileName.textContent=workerName?.value?.trim()||tr("account.user", "Work Hours user");
    gate(false);
    if (!readyResolved) { readyResolved = true; resolveReady(true); }
    window.dispatchEvent(new CustomEvent("workhours:account-ready"));
  }
  function cloneData(data) {
    return JSON.parse(JSON.stringify({
      records:Array.isArray(data?.records)?data.records:[],
      settings:data?.settings&&typeof data.settings==="object"?data.settings:{},
      onboarding:normalizeOnboarding(data?.onboarding ?? cloudData?.onboarding)
    }));
  }
  function normalizeOnboarding(value) { return window.WorkHoursOnboarding.normalize(value); }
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
      if (accountClosing) throw new Error(tr("account.cloud.notReady", "Account session is closing."));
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
  async function saveData(data, options = {}) {
    if (!readyDone || accountClosing) throw new Error(tr("account.cloud.notReady", "لم يكتمل تحميل بيانات الحساب السحابية بعد."));
    if (!navigator.onLine) throw new Error(tr("account.cloud.onlineRequired", "Ø§Ù„Ø§ØªØµØ§Ù„ Ø¨Ø§Ù„Ø¥Ù†ØªØ±Ù†Øª Ù…Ø·Ù„ÙˆØ¨ Ù„Ø­ÙØ¸ Ø¨ÙŠØ§Ù†Ø§ØªÙƒ."));
    const snapshot = cloneData(data);
    const releaseProgress = options.silent === true ? null : window.WorkHoursActivity?.begin("sync");
    try {
      const saved = await syncNow(false,snapshot);
      if (!saved) throw new Error(tr("account.cloud.notConfirmed", "Ù„Ù… ÙŠØ¤ÙƒØ¯ Ø§Ù„Ø®Ø§Ø¯Ù… Ø­ÙØ¸ Ø¨ÙŠØ§Ù†Ø§Øª Ø§Ù„Ø­Ø³Ø§Ø¨."));
      // Promote the snapshot to the in-memory source of truth only after the server confirms it.
      cloudData = snapshot;
      return true;
    } finally {
      releaseProgress?.();
    }
  }
  function isValidCloudSnapshot(result) {
    return !!result?.exists && Array.isArray(result.backup?.records) && !!result.backup?.settings &&
      typeof result.backup.settings === "object" && (result.backup.onboarding === undefined ||
      (!!result.backup.onboarding && typeof result.backup.onboarding === "object" && !Array.isArray(result.backup.onboarding)));
  }
  async function migrateLegacyOnboarding(rawBackup) {
    // Only a legacy account with all real required settings and no onboarding state
    // qualifies. Never infer completion from records, partial defaults or local storage.
    const next = window.WorkHoursOnboarding.legacyUpgrade(rawBackup, Date.now());
    if (!next || !cloudData) return;
    const migrated = cloneData({...cloudData,onboarding:next});
    try {
      if (await syncNow(false,migrated)) cloudData = migrated;
    } catch (error) {
      if (error?.status !== 409) { console.warn("Legacy onboarding migration deferred:",error); return; }
      const latest = await api("sync");
      if (!isValidCloudSnapshot(latest)) throw error;
      applyBackup(latest.backup,latest.updatedAt);
    }
  }
  async function reconcileCloud() {
    // navigator.onLine is unreliable in some Android WebViews; let fetch verify connectivity.
    let result = await api("sync");
    if (!result.exists) {
      // A newly created account (or an account whose first sync never completed)
      // needs an initial cloud document before the app can become ready.
      // Create it conditionally at version 0 so an existing snapshot is never overwritten.
      const initialSnapshot = {records:[],settings:{},onboarding:normalizeOnboarding({})};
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
    await migrateLegacyOnboarding(result.backup);
  }
  async function reconcileCloudWithProgress() {
      const releaseProgress = window.WorkHoursActivity?.begin("sync",{skipDuringBoot:true});
    try { return await reconcileCloud(); }
    finally { releaseProgress?.(); }
  }
  // A transient per-window flag, never included in the cloud account and never
  // written to localStorage. A newly opened tab/WebView starts a new session.
  const LAUNCH_TOUR_SESSION_KEY = "work-hours-launch-tour-session-v1";
  function launchSessionTag() {
    try {
      // Packaged Preview exposes the Activity instance ID; bind the temporary
      // flag to it so a recreated Activity cannot inherit an old launch flag.
      const id = window.WorkHoursNativeMigration?.getLaunchId?.();
      if (id) return "android:" + id;
    } catch (_) {}
    return "window";
  }
  function getLaunchContext() {
    let seen = false, navigationType = "";
    try { seen = sessionStorage.getItem(LAUNCH_TOUR_SESSION_KEY) === launchSessionTag(); } catch (_) {}
    try {
      navigationType = window.performance?.getEntriesByType?.("navigation")?.[0]?.type ||
        (window.performance?.navigation?.type === 1 ? "reload" : window.performance?.navigation?.type === 2 ? "back_forward" : "");
    } catch (_) {}
    return {seen,navigationType};
  }
  function rememberOpenApp() {
    try { sessionStorage.setItem(LAUNCH_TOUR_SESSION_KEY, launchSessionTag()); } catch (_) {}
  }
  async function enterAccount(data, options = {}) {
    const profile = data || await api("me");
    if (profile.deviceStatus === "transfer_required" || profile.deviceStatus === "transferred" || profile.deviceStatus === "revoked") {
      if (!el("accountGate")) { accountRouteRedirecting = true; location.replace("settings.html"); return true; }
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
    const signedEmail = el("accountSignedEmail");
    if (signedEmail) signedEmail.textContent = profile.user?.email || email;
    try {
      await reconcileCloudWithProgress();
    } catch (error) {
      gate(true);
      message((error?.message||tr("account.cloud.loadFailed", "Could not load account data from the cloud."))+tr("account.reload", " Reload the page to try again."),"error");
      console.warn("Initial cloud bootstrap failed:",error);
      if (!el("accountGate")) { accountRouteRedirecting = true; location.replace("settings.html"); return true; }
      return false;
    }
    const destination = window.WorkHoursOnboarding.entryDestination(
      cloudData, document.body?.dataset?.workhoursPage, options.afterLogin === true, location.search, getLaunchContext()
    );
    if (destination) {
      // Navigation always follows this authenticated account's cloud snapshot.
      // Do not resolve account-ready or expose calculator UI during a redirect.
      accountRouteRedirecting = true;
      location.replace(destination);
      return true;
    }
    if (document.body?.dataset?.workhoursPage === "index.html" && window.WorkHoursOnboarding.step(cloudData) === "ready") rememberOpenApp();
    finishReady();
    return true;
  }
  async function restoreSession() {
    try {
      const profile = await api("me");
      await enterAccount(profile);
    } catch (error) {
      if (document.body?.dataset?.introGuest === "true") {
        accountRouteRedirecting = true;
        location.replace("settings.html");
        return;
      }
      if (error.status === 401) {
        if (!el("accountGate")) { location.replace("settings.html"); return; }
        gate(true);
        el("accountLoginForm").hidden = false;
        el("accountCodeForm").hidden = true;
        el("accountTransferPanel").hidden = true;
        setGoogleSignInVisible(true);
        const divider = document.querySelector(".account-login-divider");
        if (divider) divider.hidden = false;
      } else {
        if (!el("accountGate")) { console.warn("Account session restore failed on intro page:", error); location.replace("settings.html"); return; }
        gate(true);
        el("accountLoginForm").hidden = false;
        el("accountCodeForm").hidden = true;
        el("accountTransferPanel").hidden = true;
        setGoogleSignInVisible(true);
        const divider = document.querySelector(".account-login-divider");
        if (divider) divider.hidden = false;
        message(error.message,"error");
      }
    } finally {
      // Always release the reload cover once session restoration has resolved.
      // A signed-out or transfer-required account must show its account gate,
      // while a successfully restored account is revealed by app.js showTab().
      if (!readyDone && !accountRouteRedirecting) {
        // Resolve bootstrap for a visible login/transfer gate without hiding it.
        const accountGate = el("accountGate");
        if (accountGate && !accountGate.hidden && !readyResolved) {
          readyResolved = true;
          resolveReady(false);
        }
        // A signed-out or blocked account has reached its real stopping point: show the login/transfer gate.

      }
    }
  }

  function clearAccountSessionView() {
    accountClosing = true;
    cloudData = null; cloudUpdatedAt = 0; readyDone = false;
    for (const key of ["work-hours-intro-navigation-v1","work-hours-app-session-v1","work-hours-pending-paddle-transaction-v1","work-hours-pending-paddle-claim-v1"]) {
      try { sessionStorage.removeItem(key); } catch (_) {}
    }
    for (const key of ["work-hours-language-v1","work-hours-active-tab-v1","work-hours-license-entitlement-v1","work-hours-license-recovery-code-v1","work-hours-creator-access-key-v1",LEGACY_SYNC_KEY]) {
      try { localStorage.removeItem(key); } catch (_) {}
    }
    // Preserve the device identifier, not previous-account navigation, language or entitlement.
    document.documentElement.classList.add("onboarding-route-pending");
    gate(true);
  }

  window.WorkHoursAccount = {
    ready,
    getData() { return cloudData ? cloneData(cloudData) : null; },
    getOnboarding() { return normalizeOnboarding(cloudData?.onboarding); },
    getLaunchContext,
    async updateOnboarding(patch) {
      if (!readyDone || !cloudData) throw new Error(tr("account.cloud.notReady", "لم يكتمل تحميل بيانات الحساب السحابية بعد."));
      const current = normalizeOnboarding(cloudData.onboarding);
      const next = normalizeOnboarding({...current,...(patch && typeof patch === "object" ? patch : {})});
      if (JSON.stringify(current) === JSON.stringify(next)) return next;
      await saveData({...cloudData,onboarding:next},{silent:Object.keys(patch||{}).length===1 && Object.prototype.hasOwnProperty.call(patch,"lastRoute")});
      return next;
    },
    async saveData(data, options = {}) { return saveData(data, options); },
    async syncNow() { if (!readyDone || !navigator.onLine) return false; return syncNow(false); },
    // No background upload from browser storage: the server is authoritative.
    async sync() { return false; },
    getUser() { return el("accountSignedEmail")?.textContent || ""; },
    async logout() {
      if (accountClosing) return;
      accountClosing = true;
      const releaseProgress = window.WorkHoursActivity?.begin("sync");
      try { await api("logout",{method:"POST",body:{}}); }
      catch (error) { accountClosing = false; message(error.message || tr("account.error.connection", "تعذر الاتصال بخدمة الحساب."), "error"); return; }
      finally { releaseProgress?.(); }
      window.WorkHoursActivity?.begin("reload");
      clearAccountSessionView();
      location.replace("settings.html");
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
      await restoreNativeDevice();
      // Side-by-side QA uses a different application ID and a temporary debug key.
      // Test OTP instead; official Google OAuth must be tested with the real app signature.
      if (nativeQaInstall) { setGoogleSignInVisible(false); return; }
      const GoogleSignIn = window.capacitorGoogleSignIn?.GoogleSignIn;
      if (typeof GoogleSignIn?.initialize !== "function" || typeof GoogleSignIn?.signIn !== "function") {
        throw new Error("تعذر تحميل إضافة Google الأصلية. تحقق من تحميل ملف الإضافة ثم أعد المحاولة.");
      }
      nativeGoogleSignIn = GoogleSignIn;
      await nativeGoogleSignIn.initialize({
        clientId: GOOGLE_WEB_CLIENT_ID,
        scopes: ["openid", "email"]
      });
      button.disabled = false;
      button.setAttribute("aria-busy", "false");
      button.addEventListener("click", async () => {
        if (!nativeGoogleSignIn || busy) return;
        busy = true;
        beginAuthTransition();
        setGoogleBusy(true);
        message(tr("account.google.checking", "Checking your Google account…"));
        try {
          const result = await nativeGoogleSignIn.signIn();
          if (!result?.idToken) {
            throw new Error(tr("account.google.verify", "Google verification did not complete. Please try again."));
          }
          const profile = await api("google", {
            method: "POST",
            body: { idToken: result.idToken, deviceId: deviceId() }
          });
          const entered = await enterAccount(profile, { afterLogin: true });
          if (!entered) endAuthTransition();
        } catch (error) {
          endAuthTransition();
          const code = error?.code || error?.message || "";
          if (!["AUTHORIZATION_CANCELED", "SIGN_IN_CANCELED"].includes(code)) {
            const fallback = code === "NO_CREDENTIAL_AVAILABLE"
              ? "No Google account is available on this device."
              : code === "PROVIDER_CONFIGURATION_ERROR"
                ? "Google Play services is unavailable or needs an update."
                : error?.message || tr("account.google.failed", "Google sign-in could not be completed. Please try again.");
            message(fallback, "error");
          }
        } finally {
          busy = false;
          setGoogleBusy(false);
        }
      });
    } catch (error) {
      button.disabled = true;
      message(error?.message || tr("account.google.unavailable", "Google sign-in is unavailable. Please try again later."), "error");
    }
  }
  function beginAuthTransition() {
    if (authProgressRelease) return;
      authProgressRelease = window.WorkHoursActivity?.begin("boot") || null;
    }
  function endAuthTransition(success = false) {
    if (success) {
      authTransitionAwaitingRoute = true;
      return;
    }
    authTransitionAwaitingRoute = false;
    authProgressRelease?.();
    authProgressRelease = null;
  }
  window.addEventListener("workhours:route-ready", () => {
    if (!authTransitionAwaitingRoute) return;
    authTransitionAwaitingRoute = false;
    authProgressRelease?.();
    authProgressRelease = null;
  });
  function setGoogleBusy(value) {
    const button = el("googleSignInButton");
    if (!button) return;
    button.disabled = !!value;
    button.setAttribute("aria-busy", value ? "true" : "false");
  }
  function handleGoogleToken(response) {
    if (response?.error) {
      endAuthTransition();
      if (response.error !== "popup_closed" && response.error !== "access_denied") message(tr("account.google.failed", "تعذر إكمال تسجيل الدخول باستخدام Google. حاول مجددًا."),"error");
      return;
    }
    if (!response?.access_token || busy) {
      if (!response?.access_token) endAuthTransition();
      if (!response?.access_token) message(tr("account.google.verify", "لم يكتمل التحقق من Google. حاول مجددًا."),"error");
      return;
    }
    busy = true;
        beginAuthTransition();
    setGoogleBusy(true);
    message(tr("account.google.checking", "جارٍ التحقق من حساب Google…"));
    api("google",{method:"POST",body:{accessToken:response.access_token,deviceId:deviceId()}})
      .then(async profile => { const entered = await enterAccount(profile,{afterLogin:true}); if (!entered) endAuthTransition(); })
      .catch(error => { endAuthTransition(); message(error.message,"error"); })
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
        endAuthTransition();
        if (error?.type !== "popup_closed") message(tr("account.google.failed", "تعذر إكمال تسجيل الدخول باستخدام Google. حاول مجددًا."),"error");
      }
    });
    button.disabled = false;
    button.setAttribute("aria-busy","false");
    button.addEventListener("click", () => {
      if (!googleTokenClient || busy) return;
      try { beginAuthTransition(); googleTokenClient.requestAccessToken({prompt:"select_account"}); }
      catch (_) { endAuthTransition(); message(tr("account.google.popup", "تعذر فتح نافذة Google. تحقق من إعدادات المتصفح ثم حاول مجددًا."),"error"); }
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
            ? tr("account.otp.resendAfter", "Resend code in ") + minutes + ":" + secondsLeft
            : tr("account.otp.resendNow", "إعادة إرسال الرمز الآن");
        }
        if (resendCountdown) {
          resendCountdown.hidden = resendSeconds <= 0;
          resendCountdown.textContent = resendSeconds > 0
            ? tr("account.otp.requestAfter", "You can request a new code in ") + minutes + ":" + secondsLeft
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
      beginAuthTransition();
      const button = codeForm.querySelector("button[type=submit]");
      if (button) button.disabled = true;
      message(tr("account.otp.checking", "جارٍ التحقق من الرمز…"));
      try {
        const result = await api("verify-code",{method:"POST",body:{email,challengeId,code:el("accountOtp")?.value||"",deviceId:deviceId()}});
        const entered = await enterAccount(result,{afterLogin:true});
        if (!entered) endAuthTransition();
      } catch (error) { endAuthTransition(); message(error.message,"error"); }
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
      beginAuthTransition();
      message(tr("account.transfer.sending", "جارٍ نقل ارتباط الحساب والترخيص إلى هذا الجهاز…"));
      try {
        await api("transfer-device",{method:"POST",body:{deviceId:deviceId()}});
        const profile = await api("me");
        if (profile.deviceStatus !== "bound") throw new Error(tr("account.transfer.failed", "لم يكتمل ربط الجهاز الجديد."));
        if (!await enterAccount(profile,{afterLogin:true})) endAuthTransition();
      } catch (error) { endAuthTransition(); message(error.message,"error"); }
      finally { busy = false; transferButton.disabled = false; }
    });
    const deleteButton=el('accountDeleteButton'),deletePanel=el('accountDeletePanel'),deleteCode=el('accountDeleteCode'),deleteConfirm=el('accountDeleteConfirm'),deleteMessage=el('accountDeleteMessage');
    const deleteStatus=(v,e=false)=>{if(deleteMessage){deleteMessage.textContent=v;deleteMessage.dataset.state=e?'error':'success'}};
    if(deleteButton)deleteButton.addEventListener('click',async()=>{if(busy)return;busy=true;deleteButton.disabled=true;deleteStatus(tr('account.delete.sending','Sending a confirmation code…'));try{const r=await api('request-delete-code',{method:'POST',body:{}});window.__accountDeleteChallengeId=r.challengeId;if(deletePanel)deletePanel.hidden=false;deleteStatus(tr('account.delete.sent','A one-time code was sent to your account email.'));deleteCode?.focus()}catch(e){deleteStatus(e.message||tr('account.delete.failed','Could not send the confirmation code.'),true)}finally{busy=false;deleteButton.disabled=false}});
    if(deleteConfirm)deleteConfirm.addEventListener('click',async()=>{
      if(busy || accountClosing)return;
      const code=deleteCode?.value?.trim()||'';
      if(!/^[0-9]{6}$/.test(code)){deleteStatus(tr('account.delete.invalidCode','Enter the six-digit code.'),true);deleteCode?.focus();return}
      busy=true;accountClosing=true;deleteConfirm.disabled=true;deleteButton&&(deleteButton.disabled=true);
      deleteStatus(tr('account.delete.deleting','Deleting account data…'));
      try {
        await syncQueue.catch(()=>false);
        const result=await api('delete-account',{method:'POST',body:{challengeId:window.__accountDeleteChallengeId||'',code}});
        if(result?.deleted!==true)throw new Error(tr('account.delete.failed','Account deletion failed. Please try again.'));
        clearAccountSessionView();
        window.WorkHoursActivity?.begin('reload');
        location.replace("settings.html");
      } catch(e) {
        accountClosing=false;
        deleteStatus(e.message||tr('account.delete.failed','Account deletion failed. Please try again.'),true);
        deleteConfirm.disabled=false;deleteButton&&(deleteButton.disabled=false);
      } finally {busy=false}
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