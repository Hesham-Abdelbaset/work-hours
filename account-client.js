(() => {
  const API = "/api/account";
  const DEVICE_KEY = "work-hours-license-device-v1";
  const RECORDS_KEY = "work-hours-records-v1";
  const SETTINGS_KEY = "work-hours-settings-v1";
  const SYNC_KEY = "work-hours-account-sync-v1";
  const MIGRATION_KEY = "work-hours-cloud-migration-id-v1";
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
      const error = new Error(data.error || "تعذر الاتصال بخدمة الحساب.");
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function el(id) { return document.getElementById(id); }
  function message(value, kind = "info") {
    const node = el("accountMessage");
    if (!node) return;
    node.textContent = value || "";
    node.dataset.kind = kind;
    node.hidden = !value;
  }
  function gate(show = true) {
    const panel = el("accountGate");
    if (panel) panel.hidden = !show;
    document.documentElement.classList.toggle("account-checking", show);
  }
  function finishReady() {
    if (readyDone) return;
    readyDone = true;
    const profileBar=el("accountProfileBar");
    if(profileBar) profileBar.hidden=false;
    const profileEmail=el("accountProfileEmail");
    if(profileEmail) profileEmail.textContent=el("accountSignedEmail")?.textContent||email;
    gate(false);
    resolveReady(true);
    window.dispatchEvent(new CustomEvent("workhours:account-ready"));
  }
  function localData() {
    let records = [], settings = {};
    try { records = JSON.parse(localStorage.getItem(RECORDS_KEY) || "[]"); } catch (_) {}
    try { settings = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"); } catch (_) {}
    return {records:Array.isArray(records)?records:[],settings:settings&&typeof settings==="object"?settings:{}};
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
    localStorage.setItem(SYNC_KEY,String(cloudUpdatedAt));
  }
  // Serialize account snapshot writes so two rapid edits cannot race and
  // overwrite a newer snapshot with an older request.
  let syncQueue = Promise.resolve();
  function syncNow(force = false, suppliedData = null) {
    const snapshot = cloneData(suppliedData || cloudData || {records:[],settings:{}});
    const run = async () => {
      if (!navigator.onLine) throw new Error("يلزم الاتصال بالإنترنت لحفظ بياناتك.");
      const result = await api("sync",{method:"POST",body:{backup:snapshot,baseUpdatedAt:cloudUpdatedAt,force}});
      if (result.saved) {
        cloudData = snapshot;
        cloudUpdatedAt = Number(result.updatedAt)||Date.now();
        localStorage.setItem(SYNC_KEY,String(cloudUpdatedAt));
      }
      return !!result.saved;
    };
    const pending = syncQueue.then(run,run);
    syncQueue = pending.catch(() => false);
    return pending;
  }
  async function saveData(data) {
    if (!readyDone) throw new Error("لم يكتمل تحميل بيانات الحساب السحابية بعد.");
    if (!navigator.onLine) throw new Error("الاتصال بالإنترنت مطلوب لحفظ بياناتك.");
    const snapshot = cloneData(data);
    cloudData = snapshot;
    const saved = await syncNow(false,snapshot);
    if (!saved) throw new Error("لم يؤكد الخادم حفظ بيانات الحساب.");
    return true;
  }
  async function migrateLocalData(data) {
    if (!navigator.onLine) throw new Error("يلزم الاتصال بالإنترنت لنقل بياناتك إلى السحابة.");
    let migrationId = localStorage.getItem(MIGRATION_KEY) || "";
    if (!/^[a-f0-9-]{36}$/i.test(migrationId)) {
      migrationId = crypto.randomUUID();
      localStorage.setItem(MIGRATION_KEY,migrationId);
    }
    const result = await api("migrate",{method:"POST",body:{backup:data,migrationId}});
    if (!result.saved) throw new Error("لم يؤكد الخادم اكتمال نقل البيانات.");
    const verified = await api("sync");
    if (!verified.exists || !Array.isArray(verified.backup?.records) || !verified.backup?.settings) {
      throw new Error("تعذر التحقق من البيانات بعد رفعها إلى السحابة.");
    }
    if (verified.backup.records.length !== data.records.length ||
        JSON.stringify(verified.backup.records) !== JSON.stringify(data.records) ||
        JSON.stringify(verified.backup.settings) !== JSON.stringify(data.settings)) {
      throw new Error("لم تتطابق البيانات السحابية مع بيانات الجهاز. احتفظنا بالنسخة المحلية دون تغيير.");
    }
    cloudData = cloneData(verified.backup);
    cloudUpdatedAt = Number(verified.updatedAt)||Date.now();
    localStorage.setItem(SYNC_KEY,String(cloudUpdatedAt));
    return true;
  }
  async function reconcileCloud() {
    const result = await api("sync");
    const local = localData();
    const hasLocal = local.records.length > 0 || Object.keys(local.settings).length > 0;
    if (!result.exists) {
      await migrateLocalData(local);
      return;
    }
    const knownVersion = Number(localStorage.getItem(SYNC_KEY)||0);
    if (!hasLocal || (knownVersion && knownVersion === Number(result.updatedAt))) {
      applyBackup(result.backup,result.updatedAt);
      return;
    }
    const accepted = await chooseCloudVersion(result.backup,result.updatedAt);
    if (!accepted) throw new Error("لم يتم حسم تعارض البيانات. لم نفتح التطبيق حفاظًا على سجلاتك.");
  }
  function chooseCloudVersion(backup, updatedAt) {
    return new Promise(resolve => {
      const area = el("accountConflictChoice");
      if (!area) { resolve(false); return; }
      // The app shell remains hidden until account and license startup complete.
      // Reveal the account gate so the cloud/local choice is visible during that wait.
      gate(true);
      area.hidden = false;
      el("accountRestoreCloud").onclick = () => {
        try { applyBackup(backup,updatedAt); area.hidden = true; resolve(true); }
        catch (_) { message("تعذر استعادة بيانات الحساب.", "error"); resolve(false); }
      };
      el("accountKeepLocal").onclick = async () => {
        el("accountRestoreCloud").disabled = true;
        el("accountKeepLocal").disabled = true;
        try {
          const data = localData();
          const result = await api("sync",{method:"POST",body:{backup:data,baseUpdatedAt:updatedAt,force:true}});
          if (result.saved) {
            cloudData = data;
            cloudUpdatedAt = Number(result.updatedAt)||Date.now();
            localStorage.setItem(SYNC_KEY,String(cloudUpdatedAt));
            area.hidden = true;
            message("تم اعتماد بيانات هذا الجهاز ومزامنتها مع الحساب.", "success");
            resolve(true);
          }
        } catch (error) {
          message(error.message,"error");
          el("accountRestoreCloud").disabled = false;
          el("accountKeepLocal").disabled = false;
          resolve(false);
        }
      };
    });
  }
  async function enterAccount(data) {
    const profile = data || await api("me");
    if (profile.deviceStatus === "transfer_required" || profile.deviceStatus === "transferred" || profile.deviceStatus === "revoked") {
      // accountGate starts hidden to prevent a login flash; explicitly show it
      // when this session requires the user to transfer the account to this device.
      gate(true);
      el("accountLoginForm").hidden = true;
      el("accountCodeForm").hidden = true;
      el("accountTransferPanel").hidden = false;
      el("accountSignedEmail").textContent = profile.user?.email || email;
      message("هذا الحساب مرتبط بجهاز آخر. يمكنك نقل الحساب إلى هذا الجهاز بعد التحقق من بريدك الإلكتروني.", "warning");
      return false;
    }
    if (profile.deviceStatus !== "bound") throw new Error("تعذر تأكيد ارتباط هذا الجهاز بالحساب.");
    el("accountSignedEmail").textContent = profile.user?.email || email;
    try {
      await reconcileCloud();
    } catch (error) {
      gate(true);
      message((error?.message||"تعذر تحميل بيانات الحساب من السحابة.")+" أعد تحميل الصفحة للمحاولة مجددًا.","error");
      console.warn("Initial cloud bootstrap failed:",error);
      return false;
    }
    finishReady();
    return true;
  }
  async function restoreSession() {
    try {
      const profile = await api("me");
      await enterAccount(profile);
    } catch (error) {
      if (error.status === 401) {
        gate(true);
        message("سجّل الدخول ببريدك الإلكتروني للمتابعة.");
      } else {
        gate(true);
        message(error.message,"error");
      }
    }
  }

  window.WorkHoursAccount = {
    ready,
    getData() { return cloudData ? cloneData(cloudData) : null; },
    async saveData(data) { return saveData(data); },
    async syncNow() { if (!readyDone || !navigator.onLine) return false; return syncNow(false); },
    async sync() {
      if (!readyDone || !navigator.onLine) return false;
      clearTimeout(syncTimer);
      syncTimer = setTimeout(async () => {
        try { await syncNow(false); }
        catch (error) {
          if (error.status === 409) message("توجد نسخة أحدث من بيانات الحساب. افتح التطبيق على الجهاز الذي يحتوي على أحدث البيانات لمراجعتها.", "warning");
          else console.warn("Account sync failed:",error);
        }
      },1200);
      return true;
    },
    getUser() { return el("accountSignedEmail")?.textContent || ""; },
    async logout() {
      try { await api("logout",{method:"POST",body:{}}); } catch (_) {}
      location.reload();
    }
  };

  document.addEventListener("DOMContentLoaded", () => {
    const emailForm = el("accountLoginForm");
    const codeForm = el("accountCodeForm");
    const transferButton = el("accountTransferButton");
    const resendButton = el("accountResendCode");
    if (emailForm) emailForm.addEventListener("submit",async event => {
      event.preventDefault();
      if (busy) return;
      email = (el("accountEmail")?.value || "").trim().toLowerCase();
      busy = true;
      const button = emailForm.querySelector("button[type=submit]");
      if (button) button.disabled = true;
      message("جارٍ إرسال رمز التحقق إلى بريدك…");
      try {
        const result = await api("request-code",{method:"POST",body:{email}});
        challengeId = result.challengeId;
        emailForm.hidden = true;
        codeForm.hidden = false;
        el("accountCodeEmail").textContent = email;
        el("accountOtp")?.focus();
        message("أرسلنا رمز التحقق. أدخله لإكمال تسجيل الدخول.","success");
      } catch (error) { message(error.message,"error"); }
      finally { busy = false; if (button) button.disabled = false; }
    });
    if (codeForm) codeForm.addEventListener("submit",async event => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      const button = codeForm.querySelector("button[type=submit]");
      if (button) button.disabled = true;
      message("جارٍ التحقق من الرمز…");
      try {
        const result = await api("verify-code",{method:"POST",body:{email,challengeId,code:el("accountOtp")?.value||"",deviceId:deviceId()}});
        await enterAccount(result);
      } catch (error) { message(error.message,"error"); }
      finally { busy = false; if (button) button.disabled = false; }
    });
    if (resendButton) resendButton.addEventListener("click",async () => {
      el("accountBackToEmail").click();
      message("يمكنك طلب رمز جديد بإدخال بريدك مرة أخرى.");
    });
    const back = el("accountBackToEmail");
    if (back) back.addEventListener("click",() => {
      codeForm.hidden = true;
      emailForm.hidden = false;
      challengeId = "";
      if (el("accountOtp")) el("accountOtp").value = "";
      message("");
    });
    if (transferButton) transferButton.addEventListener("click",async () => {
      if (busy) return;
      busy = true;
      transferButton.disabled = true;
      message("جارٍ نقل ارتباط الحساب والترخيص إلى هذا الجهاز…");
      try {
        const transferResult=await api("transfer-device",{method:"POST",body:{deviceId:deviceId()}});
        const profile = await api("me");
        if (profile.deviceStatus !== "bound") throw new Error("لم يكتمل ربط الجهاز الجديد.");
        await reconcileCloud();
        finishReady();
        window.setTimeout(()=>window.showToast?.(transferResult.emailSent?"تم نقل الحساب والتراخيص إلى هذا الجهاز وإرسال إشعار إلى بريدك.":"تم نقل الحساب والتراخيص إلى هذا الجهاز.", "success"),250);
      } catch (error) { message(error.message,"error"); }
      finally { busy = false; transferButton.disabled = false; }
    });
    const logout = el("accountLogoutButton");
    const transferLogout = el("accountTransferLogoutButton");
    if (logout) logout.addEventListener("click",() => window.WorkHoursAccount.logout());
    if (transferLogout) transferLogout.addEventListener("click",() => window.WorkHoursAccount.logout());
    restoreSession();
    window.addEventListener("online",() => window.WorkHoursAccount?.sync?.());
    document.addEventListener("visibilitychange",() => { if(document.visibilityState==="visible") window.WorkHoursAccount?.sync?.(); });
  });
})();
