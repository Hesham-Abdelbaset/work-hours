(() => {
  const $ = selector => document.querySelector(selector);
  const loginView = $("#adminLoginView");
  const dashboardView = $("#adminDashboardView");
  const loginForm = $("#adminLoginForm");
  const loginMessage = $("#loginMessage");
  const giftForm = $("#giftForm");
  const giftMessage = $("#giftMessage");
  const issuedBox = $("#issuedKeyBox");
  const issuedKey = $("#issuedKey");
  const tableBody = $("#licensesTableBody");
  const toast = $("#adminToast");
  let toastTimer;

  async function api(action, options = {}) {
    const response = await fetch("/api/admin/" + action, {
      method: options.method || "GET",
      credentials: "same-origin",
      headers: options.body ? {"content-type":"application/json"} : {},
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: "no-store"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "تعذر تنفيذ الطلب.");
    return data;
  }
  function showDashboard(show) {
    loginView.hidden = show;
    dashboardView.hidden = !show;
  }
  function notify(text, type = "success") {
    if (!toast) return;
    toast.textContent = text;
    toast.dataset.state = type;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 4200);
  }
  function message(element, text, error = false) {
    element.textContent = text;
    element.dataset.state = error ? "error" : "success";
    if (text && !text.startsWith("جارٍ")) notify(text, error ? "error" : "success");
  }
  function date(value) {
    return new Intl.DateTimeFormat("ar", {dateStyle:"medium"}).format(new Date(value));
  }
  function dateTime(value) {
    return value ? new Intl.DateTimeFormat("ar", {dateStyle:"medium", timeStyle:"short"}).format(new Date(value)) : "لم يتم التحقق بعد";
  }
  function renderLicenses(items) {
    tableBody.replaceChildren();
    const total = items.length;
    const activeCount = items.filter(item => item.status === "active").length;
    const revokedCount = total - activeCount;
    $("#metricTotal").textContent = total.toLocaleString("ar");
    $("#metricActive").textContent = activeCount.toLocaleString("ar");
    $("#metricRevoked").textContent = revokedCount.toLocaleString("ar");
    if (!items.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 11;
      cell.className = "empty-cell";
      cell.textContent = "لا توجد تراخيص تطابق البحث.";
      row.append(cell); tableBody.append(row); return;
    }
    for (const item of items) {
      const row = document.createElement("tr");
      const recipient = document.createElement("td"); recipient.textContent = item.recipient || "لم يُسجل الاسم";
      const phone = document.createElement("td"); phone.textContent = item.phone || "—";
      phone.dir = "ltr"; phone.style.unicodeBidi = "plaintext"; phone.style.whiteSpace = "nowrap";
      const email = document.createElement("td"); email.textContent = item.email || "—"; email.dir = "ltr"; email.style.unicodeBidi = "plaintext";
      const channel = document.createElement("td");
      channel.textContent = item.saleChannel === "online_purchase" ? "شراء أونلاين" :
        item.saleChannel === "whatsapp_sale" ? "بيع عبر واتساب" :
        item.saleChannel === "direct_sale" ? "بيع مباشر" : "هدية مجانية";
      const amount = document.createElement("td");
      amount.textContent = item.amount == null ? "—" : Number(item.amount).toLocaleString("en-US", {minimumFractionDigits:2,maximumFractionDigits:2}) + " " + (item.currency || "AED");
      const created = document.createElement("td"); created.textContent = date(item.createdAt);
      const devices = document.createElement("td"); devices.textContent = item.activatedDevices + " / " + item.maxDevices;
      const lastSeen = document.createElement("td"); lastSeen.textContent = dateTime(item.lastSeenAt);
      const activation = document.createElement("td");
      const activationBadge = document.createElement("span");
      const isActivated = Number(item.activatedDevices) > 0;
      activationBadge.className = "status-badge " + (isActivated ? "active" : "pending");
      activationBadge.textContent = isActivated ? "تم التفعيل" : "لم يفعّل بعد";
      activation.append(activationBadge);
      const status = document.createElement("td");
      const badge = document.createElement("span"); badge.className = "status-badge " + (item.status === "active" ? "active" : "revoked");
      badge.textContent = item.status === "active" ? "نشط" : "ملغي"; status.append(badge);
      const actions = document.createElement("td"); actions.className = "record-actions-cell";
      const actionGroup = document.createElement("div"); actionGroup.className = "record-actions";
      if (item.source === "gift") {
        const editButton = document.createElement("button");
        editButton.className = "text-button edit"; editButton.type = "button"; editButton.textContent = "تعديل البيانات";
        editButton.addEventListener("click", () => openEditForm(item)); actionGroup.append(editButton);
        const keyButton = document.createElement("button");
        keyButton.className = "text-button key-action"; keyButton.type = "button"; keyButton.textContent = "استرجاع المفتاح";
        keyButton.addEventListener("click", () => revealLicenseKey(item)); actionGroup.append(keyButton);
      }
      if (item.status === "active") {
        const revokeButton = document.createElement("button");
        revokeButton.className = "text-button danger"; revokeButton.type = "button"; revokeButton.textContent = "إلغاء الترخيص";
        revokeButton.addEventListener("click", async () => {
          if (!confirm("هل تريد إلغاء ترخيص " + (item.recipient || "هذا العميل") + "؟")) return;
          try { await api("revoke", {method:"POST", body:{id:item.id}}); notify("تم إلغاء الترخيص بنجاح."); await loadLicenses(); }
          catch (error) { notify(error.message, "error"); }
        });
        actionGroup.append(revokeButton);
      }
      actions.append(actionGroup);
      const cells = [recipient, phone, email, channel, amount, created, devices, lastSeen, activation, status, actions];
      const labels = ["العميل","واتساب","البريد الإلكتروني","طريقة البيع","المبلغ","تاريخ الإصدار","الأجهزة المسجلة","آخر تحقق من الجهاز","حالة التفعيل","حالة الترخيص","الإجراءات"];
      cells.forEach((cell, index) => { cell.dataset.label = labels[index]; });
      row.append(...cells); tableBody.append(row);
    }
  }
  function showPage(pageId) {
    document.querySelectorAll("[data-admin-page]").forEach(page => {
      page.hidden = page.dataset.adminPage !== pageId;
    });
    document.querySelectorAll(".admin-nav [data-page]").forEach(button => {
      if (button.dataset.page === pageId) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    window.scrollTo({top:0,behavior:"smooth"});
  }
  const mobileMenuToggle = $("#mobileMenuToggle");
  const mobileNavigation = $("#adminNavigation");
  const mobileNavBackdrop = $("#mobileNavBackdrop");
  function closeMobileNavigation() {
    if (!mobileNavigation || !mobileMenuToggle || !mobileNavBackdrop) return;
    mobileNavigation.classList.remove("mobile-open");
    mobileNavBackdrop.classList.remove("visible");
    mobileMenuToggle.setAttribute("aria-expanded", "false");
    mobileMenuToggle.setAttribute("aria-label", "فتح قائمة التنقل");
    document.body.classList.remove("mobile-nav-open");
  }
  function toggleMobileNavigation() {
    if (!mobileNavigation || !mobileMenuToggle || !mobileNavBackdrop) return;
    const open = !mobileNavigation.classList.contains("mobile-open");
    mobileNavigation.classList.toggle("mobile-open", open);
    mobileNavBackdrop.classList.toggle("visible", open);
    mobileMenuToggle.setAttribute("aria-expanded", String(open));
    mobileMenuToggle.setAttribute("aria-label", open ? "إغلاق قائمة التنقل" : "فتح قائمة التنقل");
    document.body.classList.toggle("mobile-nav-open", open);
  }
  mobileMenuToggle?.addEventListener("click", toggleMobileNavigation);
  mobileNavBackdrop?.addEventListener("click", closeMobileNavigation);
  document.addEventListener("keydown", event => { if (event.key === "Escape") closeMobileNavigation(); });
  document.querySelectorAll(".admin-nav [data-page]").forEach(button => {
    button.addEventListener("click", () => {
      showPage(button.dataset.page);
      closeMobileNavigation();
    });
  });
  $("#goToRecords").addEventListener("click", () => showPage("recordsPanel"));
  $("#overviewRefresh").addEventListener("click", async () => {
    try { await loadLicenses(); notify("تم تحديث ملخص لوحة المطور."); }
    catch(error) { notify(error.message,"error"); }
  });
  async function revealLicenseKey(item) {
    if (!confirm("سيتم تسجيل عملية استرجاع المفتاح في سجل أمان المطور. هل تريد المتابعة؟")) return;
    try {
      const data = await api("key", {method:"POST", body:{id:item.id}});
      $("#revealedKey").textContent = data.licenseKey;
      $("#revealedKeyBox").hidden = false;
      $("#revealedKeyTitle").textContent = "مفتاح ترخيص: " + (item.recipient || "العميل");
      $("#revealedKeyBox").scrollIntoView({behavior:"smooth",block:"center"});
      notify("تم استرجاع المفتاح بأمان. يمكنك نسخه وإرساله للعميل.");
    } catch (error) { notify(error.message, "error"); }
  }
  function openEditForm(item) {
    const form = $("#editCustomerForm");
    form.elements.id.value = item.id;
    form.elements.recipient.value = item.recipient || "";
    form.elements.phone.value = item.phone || "";
    form.elements.email.value = item.email || "";
    form.elements.issueType.value = item.issueType || "gift";
    form.elements.amount.value = item.amount == null ? "" : item.amount;
    form.elements.currency.value = item.currency || "AED";
    form.elements.orderReference.value = item.orderReference || "";
    form.elements.customerNotes.value = item.customerNotes || "";
    $("#editCustomerTitle").textContent = "تعديل بيانات: " + (item.recipient || "العميل");
    $("#editCustomerBox").hidden = false;
    $("#editCustomerBox").scrollIntoView({behavior:"smooth",block:"center"});
    form.elements.recipient.focus();
  }
  $("#editCustomerForm").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    message($("#editCustomerMessage"), "جارٍ حفظ بيانات العميل...");
    try {
      await api("update-customer", {method:"POST", body:{
        id:form.elements.id.value, recipient:form.elements.recipient.value,
        phone:form.elements.phone.value, email:form.elements.email.value,
        issueType:form.elements.issueType.value, amount:form.elements.amount.value,
        currency:form.elements.currency.value, orderReference:form.elements.orderReference.value,
        customerNotes:form.elements.customerNotes.value
      }});
      message($("#editCustomerMessage"), "تم تحديث بيانات العميل بنجاح.");
      await loadLicenses();
      setTimeout(() => { $("#editCustomerBox").hidden = true; }, 700);
    } catch(error) { message($("#editCustomerMessage"), error.message, true); }
    finally { button.disabled = false; }
  });
  $("#cancelCustomerEdit").addEventListener("click", () => {
    $("#editCustomerBox").hidden = true;
    message($("#editCustomerMessage"), "");
  });
  async function loadLicenses() {
    const query = $("#licenseSearch").value.trim();
    const data = await api("licenses" + (query ? "?q=" + encodeURIComponent(query) : ""));
    renderLicenses(data.licenses || []);
  }
  async function checkSession() {
    try { await api("session"); showDashboard(true); showPage("overviewPanel"); await loadLicenses(); }
    catch { showDashboard(false); }
  }
  $("#requestLoginCode").addEventListener("click", async () => {
    const button=$("#requestLoginCode"); button.disabled=true; message(loginMessage,"جارٍ إرسال رمز الدخول...");
    try { await api("request-code",{method:"POST",body:{}}); $("#codeEntry").hidden=false; $("#adminCode").focus(); message(loginMessage,"تم إرسال الرمز إلى بريدك. تحقق من صندوق الوارد والرسائل غير المرغوب فيها."); }
    catch(error){message(loginMessage,error.message,true);} finally{button.disabled=false;}
  });
  loginForm.addEventListener("submit", async event => {
    event.preventDefault();
    const button = loginForm.querySelector("button[type=submit]");
    button.disabled = true; message(loginMessage, "جارٍ التحقق...");
    try {
      await api("verify-code", {method:"POST", body:{code:$("#adminCode").value}});
      $("#adminCode").value = "";
      showDashboard(true); showPage("overviewPanel"); message(loginMessage, "");
      await loadLicenses();
    } catch (error) { message(loginMessage, error.message, true); }
    finally { button.disabled = false; }
  });
  giftForm.addEventListener("submit", async event => {
    event.preventDefault();
    const button = giftForm.querySelector("button[type=submit]");
    button.disabled = true; message(giftMessage, "جارٍ إصدار الترخيص أو استرجاع نتيجة الطلب السابق...");
    issuedBox.hidden = true;
    const pendingKey = "wh-admin-pending-gift-issue-v1";
    try {
      let pending = null;
      try { pending = JSON.parse(sessionStorage.getItem(pendingKey) || "null"); } catch {}
      if (!pending) {
        pending = {
          requestId: crypto.randomUUID(),
          recipient:$("#giftRecipient").value, phone:$("#giftPhone").value,
          email:$("#giftEmail").value, issueType:$("#giftType").value,
          amount:$("#giftAmount").value, currency:$("#giftCurrency").value,
          orderReference:$("#giftOrder").value, customerNotes:$("#giftNotes").value
        };
        sessionStorage.setItem(pendingKey, JSON.stringify(pending));
      }
      const data = await api("issue", {method:"POST", body:pending});
      issuedKey.textContent = data.licenseKey;
      issuedBox.hidden = false;
      sessionStorage.removeItem(pendingKey);
      message(giftMessage, data.reusedRequest ? "تم استرجاع المفتاح للعملية السابقة دون إصدار ترخيص مكرر." : "تم إصدار الترخيص وحفظ نسخة مشفرة منه. يمكنك استرجاعه لاحقاً من السجل.");
      if (!data.reusedRequest) giftForm.reset();
      loadLicenses().catch(error => notify("تم الإصدار، لكن تعذر تحديث السجل: " + error.message, "error"));
    } catch (error) {
      message(giftMessage, error.message + " إذا كان الاتصال قد انقطع أثناء الإصدار، أعد المحاولة دون تغيير بيانات العميل لضمان عدم إنشاء ترخيص مكرر.", true);
    } finally { button.disabled = false; }
  });
  $("#copyGiftKey").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(issuedKey.textContent); message(giftMessage, "تم نسخ مفتاح الترخيص."); }
    catch { notify("تعذر النسخ التلقائي. حدد المفتاح وانسخه يدوياً.", "error"); }
  });
  $("#copyRevealedKey").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($("#revealedKey").textContent); notify("تم نسخ المفتاح إلى الحافظة."); }
    catch { notify("تعذر النسخ التلقائي. حدد المفتاح وانسخه يدوياً.", "error"); }
  });
  $("#closeRevealedKey").addEventListener("click", () => { $("#revealedKeyBox").hidden = true; $("#revealedKey").textContent = ""; });
  $("#activateCreatorDevice").addEventListener("click", async () => {
    const button = $("#activateCreatorDevice");
    const status = $("#creatorDeviceMessage");
    button.disabled = true; message(status, "جارٍ تفعيل هذا الجهاز...");
    try {
      let deviceId = localStorage.getItem("work-hours-license-device-v1");
      if (!deviceId) {
        deviceId = crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(24))).map(x => x.toString(16).padStart(2, "0")).join("");
        localStorage.setItem("work-hours-license-device-v1", deviceId);
      }
      const data = await api("creator", {method:"POST", body:{deviceId}});
      if (!data.entitlement) throw new Error("لم يصل تصريح المطور من الخادم.");
      localStorage.setItem("work-hours-license-entitlement-v1", JSON.stringify(data.entitlement));
      message(status, "تم تفعيل هذا المتصفح كجهاز المطور مدى الحياة. افتح التطبيق أو حدّث صفحته.");
    } catch (error) { message(status, error.message || "تعذر تفعيل الجهاز.", true); }
    finally { button.disabled = false; }
  });
  $("#logoutButton").addEventListener("click", async () => {
    try { await api("logout", {method:"POST", body:{}}); } catch {}
    showDashboard(false);
    notify("تم تسجيل الخروج بأمان.");
  });
  const licenseSearchRow = $("#licenseSearchRow");
  const toggleLicenseSearch = $("#toggleLicenseSearch");
  toggleLicenseSearch?.addEventListener("click", () => {
    const expanded = licenseSearchRow.classList.toggle("search-expanded");
    licenseSearchRow.classList.toggle("search-collapsed", !expanded);
    toggleLicenseSearch.setAttribute("aria-expanded", String(expanded));
    toggleLicenseSearch.setAttribute("aria-label", expanded ? "إغلاق البحث" : "فتح البحث");
    if (expanded) $("#licenseSearch").focus({preventScroll:true});
    else {
      $("#licenseSearch").value = "";
      $("#clearSearch").hidden = true;
      loadLicenses().catch(error => notify(error.message, "error"));
    }
  });
  $("#licenseSearch").addEventListener("input", () => {
    $("#clearSearch").hidden = !$("#licenseSearch").value;
  });
  let searchTimer;
  $("#licenseSearch").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer=setTimeout(() => loadLicenses().catch(error => notify(error.message, "error")), 250); });
  $("#clearSearch").addEventListener("click", () => { $("#licenseSearch").value=""; $("#clearSearch").hidden=true; loadLicenses().catch(error => notify(error.message, "error")); });
  $("#refreshLicenses").addEventListener("click", async () => {
    try { await loadLicenses(); notify("تم تحديث سجل التراخيص."); } catch (error) { notify(error.message, "error"); }
  });
  checkSession();
})();
