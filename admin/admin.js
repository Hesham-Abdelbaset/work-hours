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
  let allLicenses = [];
  let financeData = null;
  let deviceMonitorSettings = {enabled:true, intervalMinutes:0.5};
  // Keep the per-customer device panel open across list refreshes and page reloads.
  const deviceAuditStorageKey = "wh-admin-open-device-audits-v1";
  let savedDeviceAudits = [];
  try {
    const parsed = JSON.parse(sessionStorage.getItem(deviceAuditStorageKey) || "[]");
    if (Array.isArray(parsed)) savedDeviceAudits = parsed.map(String);
  } catch {}
  const openDeviceAudits = new Set(savedDeviceAudits);
  function persistOpenDeviceAudits() {
    try { sessionStorage.setItem(deviceAuditStorageKey, JSON.stringify([...openDeviceAudits])); } catch {}
  }

  async function api(action, options = {}) {
    const response = await fetch("/api/admin/" + action, {
      method: options.method || "GET",
      credentials: "same-origin",
      headers: options.body ? {"content-type":"application/json"} : {},
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: "no-store"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.details ? (data.error || "تعذر تنفيذ الطلب.") + "\n\n" + data.details : (data.error || "تعذر تنفيذ الطلب."));
      error.details = data.details || "";
      error.status = response.status;
      throw error;
    }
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
  function money(value, currency) {
    try { return new Intl.NumberFormat("ar", {style:"currency",currency,maximumFractionDigits:2}).format(value); }
    catch { return Number(value).toFixed(2) + " " + currency; }
  }
  function renderFinance() {
    if (!financeData) return;
    const target=$("#revenueCurrency")?.value||"AED";
    const breakdown=$("#revenueBreakdown");
    if(breakdown)breakdown.replaceChildren();
    let transactionCount=0;
    for(const entry of financeData.revenue||[]){
      const amount=Number(entry.total||0);
      transactionCount+=Number(entry.transactions||0);
      if(breakdown){
        const line=document.createElement("div");line.className="revenue-breakdown-row";
        const label=document.createElement("span");
        label.textContent=entry.currency+" · "+Number(entry.transactions||0).toLocaleString("ar")+" عملية";
        const value=document.createElement("strong");value.textContent=money(amount,entry.currency);
        line.append(label,value);breakdown.append(line);
      }
    }
    const valid=financeData.currency===target&&Number.isFinite(financeData.convertedTotal);
    $("#revenueTotal").textContent=valid?money(financeData.convertedTotal,target):"تعذر التحويل حالياً";
    $("#revenueCount").textContent=transactionCount.toLocaleString("ar");
    const adjustmentsValue = $("#revenueAdjustmentsTotal");
    const netValue = $("#revenueNetTotal");
    if (adjustmentsValue) adjustmentsValue.textContent = Number.isFinite(financeData.approvedAdjustmentsTotal)
      ? money(financeData.approvedAdjustmentsTotal, target) : "غير متاح";
    if (netValue) netValue.textContent = Number.isFinite(financeData.netAfterAdjustments)
      ? money(financeData.netAfterAdjustments, target) : "غير متاح";
    const adjustmentHost = $("#adjustmentBreakdown");
    if (adjustmentHost) {
      adjustmentHost.replaceChildren();
      const title = document.createElement("strong");
      title.textContent = "تفاصيل تسويات Paddle";
      adjustmentHost.append(title);
      const actionLabels = {refund:"استرداد", credit:"رصيد دائن", chargeback:"اعتراض مالي", chargeback_reverse:"عكس اعتراض", chargeback_warning:"تحذير اعتراض", credit_reverse:"عكس رصيد"};
      const statusLabels = {pending_approval:"بانتظار موافقة Paddle", approved:"معتمد", rejected:"مرفوض", reversed:"تم عكسه"};
      if (!(financeData.adjustments || []).length) {
        const empty = document.createElement("p");
        empty.className = "muted";
        empty.textContent = "لا توجد استردادات أو تسويات مسجلة.";
        adjustmentHost.append(empty);
      } else {
        for (const entry of financeData.adjustments) {
          const line = document.createElement("div");
          line.className = "revenue-breakdown-row";
          const label = document.createElement("span");
          label.textContent = (actionLabels[entry.adjustment_type] || entry.adjustment_type) + " · " +
            (statusLabels[entry.status] || entry.status) + " · " + entry.currency + " · " +
            Number(entry.transactions || 0).toLocaleString("ar") + " عملية";
          const value = document.createElement("strong");
          value.textContent = money(Number(entry.total || 0), entry.currency);
          line.append(label, value);
          adjustmentHost.append(line);
        }
      }
    }
    $("#revenueRateNote").textContent=financeData.ratesUpdatedAt
      ?"آخر تحديث لأسعار الصرف: "+financeData.ratesUpdatedAt
      :"أسعار الصرف غير متاحة حالياً؛ تظهر المبالغ الأصلية لكل عملة.";
  }
  async function loadFinance() {
    const currency=$("#revenueCurrency")?.value||"AED";
    financeData=await api("finance?currency="+encodeURIComponent(currency));
    renderFinance();
  }

  const controlEventLabels = {
    license_issued:"إصدار ترخيص محلي", license_revoked:"إلغاء ترخيص", license_reactivated:"إعادة تفعيل ترخيص",
    license_device_activated:"تفعيل جهاز", license_device_transferred:"نقل ترخيص إلى جهاز", account_device_transferred:"نقل الحساب ذاتيًا إلى جهاز جديد",
    device_transfer_acknowledged:"الجهاز أكد فك الارتباط", license_device_removed:"إيقاف جهاز محدد",
    license_device_restored:"إعادة السماح لجهاز", paddle_device_activated:"تفعيل شراء Paddle على جهاز",
    paddle_purchase_completed:"اكتمال عملية شراء Paddle",
    device_license_state_confirmed:"تأكيد حالة الترخيص من الجهاز",
    device_license_verification_succeeded:"نجاح التحقق الدوري من الترخيص",
    device_license_verification_failed:"فشل التحقق من صلاحية الترخيص",
    license_customer_updated:"تعديل بيانات العميل", paddle_adjustment_created:"تسجيل تسوية مالية من Paddle",
    paddle_adjustment_updated:"تحديث حالة استرداد أو اعتراض مالي", license_archived:"أرشفة سجل",
    license_restored:"استعادة سجل", device_monitor_settings_updated:"تعديل مراقبة الأجهزة"
  };
  let controlEventsSocket = null;
  let controlEventsReconnectTimer = null;
  function connectControlEvents() {
    if (dashboardView.hidden) return;
    const liveStatus = $("#adminLiveConnection");
    if (!("WebSocket" in window)) {
      if (liveStatus) { liveStatus.dataset.state = "disconnected"; liveStatus.textContent = "التحديث المباشر غير مدعوم؛ التحديث الدوري نشط"; }
      return;
    }
    if (liveStatus) { liveStatus.dataset.state = "connecting"; liveStatus.textContent = "جارٍ الاتصال المباشر..."; }
    if (controlEventsSocket && (controlEventsSocket.readyState === WebSocket.OPEN || controlEventsSocket.readyState === WebSocket.CONNECTING)) return;
    try {
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      controlEventsSocket = new WebSocket(protocol + "//" + location.host + "/api/admin/events-stream");
      controlEventsSocket.addEventListener("open", () => {
        if (liveStatus) { liveStatus.dataset.state = "connected"; liveStatus.textContent = "الاتصال اللحظي متصل"; }
      });
      controlEventsSocket.addEventListener("message", event => {
        let payload = {};
        try { payload = JSON.parse(event.data); } catch { return; }
        if (payload.type !== "license-control-update") return;
        // Device presence and monitoring events must never rebuild customer articles.
        // Refresh their existing inner content in place; reserve full rendering for
        // actual license/customer record mutations.
        const deviceOnlyEvents = new Set([
          "device_monitor_settings_updated",
          "device_license_state_confirmed",
          "device_license_verification_succeeded",
          "device_license_verification_failed",
          "license_device_activated",
          "paddle_device_activated"
        ]);
        const refresh = deviceOnlyEvents.has(payload.event)
          ? loadLicenses({render:false})
          : loadLicenses();
        refresh.catch(() => {});
        if (!$("#controlEventsPanel").hidden) loadControlEvents().catch(() => {});
        if (["paddle_order_completed","paddle_refund_recorded","license_payment_adjusted","paddle_adjustment_updated"].includes(payload.event)) {
          loadFinance().catch(() => {});
        }
      });
      controlEventsSocket.addEventListener("close", () => {
        controlEventsSocket = null;
        if (liveStatus) { liveStatus.dataset.state = "disconnected"; liveStatus.textContent = "الاتصال اللحظي غير متاح؛ التحديث الدوري نشط"; }
        if (!dashboardView.hidden) {
          clearTimeout(controlEventsReconnectTimer);
          controlEventsReconnectTimer = window.setTimeout(connectControlEvents, 3000);
        }
      });
      controlEventsSocket.addEventListener("error", () => {
        try { controlEventsSocket?.close(); } catch {}
      });
    } catch {
      controlEventsSocket = null;
      clearTimeout(controlEventsReconnectTimer);
      controlEventsReconnectTimer = window.setTimeout(connectControlEvents, 5000);
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") connectControlEvents();
  });
  const controlEventRows = new Map();
  let controlEventsEmpty = null;
  let controlEventsBusy = false;
  function controlEventKey(event, index) {
    return String(event.id ?? event.eventId ?? [event.createdAt,event.type,event.licenseHash,event.deviceHash,event.actor,index].join("|"));
  }
  function updateControlEventCard(card, event) {
    const title = card.querySelector(".control-event-head strong");
    const status = card.querySelector(".control-event-status");
    const meta = card.querySelector(".control-event-meta");
    const detail = card.querySelector(".control-event-detail");
    title.textContent = controlEventLabels[event.type] || event.type;
    status.className = "control-event-status " + (event.outcome === "success" ? "is-success" : "is-warning");
    status.textContent = event.outcome === "success" ? "تم" : event.outcome === "pending" ? "قيد الانتظار" : "فشل";
    meta.textContent = dateTime(event.createdAt) + " · " +
      (event.actor === "admin" ? "لوحة المطور" : event.actor === "client" ? "جهاز العميل" : event.actor === "paddle" ? "Paddle" : "النظام");
    const suffix = event.licenseHash ? "الترخيص: " + String(event.licenseHash).slice(-10) : "";
    const device = event.deviceHash ? "الجهاز: " + String(event.deviceHash).slice(-10) : "";
    const reasonLabels = {license_active:"الترخيص نشط وصالح", license_revoked:"الترخيص ملغى", device_unbound:"الجهاز لم يعد مرتبطًا بالترخيص"};
    detail.textContent = [suffix, device, reasonLabels[event.details?.reason] || "",
      event.details?.knownDevices != null ? "الأجهزة المعروفة: " + event.details.knownDevices : ""].filter(Boolean).join(" · ") || "لا توجد تفاصيل إضافية.";
  }
  async function loadControlEvents() {
    const host = $("#controlEventsList");
    if (!host || controlEventsBusy) return;
    controlEventsBusy = true;
    try {
      const data = await api("events?limit=150");
      const events = data.events || [];
      const current = new Set();
      if (!events.length) {
        if (!controlEventsEmpty) {
          controlEventsEmpty = document.createElement("p");
          controlEventsEmpty.className = "footnote";
          controlEventsEmpty.textContent = "لا توجد أحداث مسجلة حتى الآن. ستظهر هنا عمليات التفعيل والإلغاء والتحقق والتغييرات الإدارية.";
        }
        if (!controlEventsEmpty.isConnected) host.append(controlEventsEmpty);
      } else {
        controlEventsEmpty?.remove();
        events.forEach((event, index) => {
          const key = controlEventKey(event, index);
          current.add(key);
          let card = controlEventRows.get(key);
          if (!card) {
            card = document.createElement("article");
            card.className = "control-event-card";
            const head = document.createElement("div");
            head.className = "control-event-head";
            const title = document.createElement("strong");
            const status = document.createElement("span");
            status.className = "control-event-status";
            head.append(title, status);
            const meta = document.createElement("p");
            meta.className = "control-event-meta";
            const detail = document.createElement("p");
            detail.className = "control-event-detail";
            card.append(head, meta, detail);
            controlEventRows.set(key, card);
          }
          updateControlEventCard(card, event);
          const expected = host.children[index];
          if (expected !== card) host.insertBefore(card, expected || null);
        });
      }
      for (const [key, card] of controlEventRows) {
        if (!current.has(key)) { card.remove(); controlEventRows.delete(key); }
      }
    } finally { controlEventsBusy = false; }
  }

  function filteredLicenseRows() {
    const status=$("#licenseStatusFilter")?.value||"all";
    const activation=$("#licenseActivationFilter")?.value||"all";
    const channel=$("#licenseChannelFilter")?.value||"all";
    return allLicenses.filter(item =>
      (status==="all"||item.status===status) &&
      (activation==="all"||(activation==="activated"?Number(item.activatedDevices)>0:Number(item.activatedDevices)===0)) &&
      (channel==="all"||(channel==="online_purchase"?item.saleChannel==="online_purchase":channel==="manual"?item.source==="gift":item.saleChannel===channel))
    );
  }
  function applyLicenseFilters() { renderLicenses(filteredLicenseRows()); }

  function renderLicenses(items) {
    tableBody.replaceChildren();
    $("#metricTotal").textContent = items.length.toLocaleString("ar");
    $("#metricActive").textContent = items.filter(item => item.status === "active").length.toLocaleString("ar");
    $("#metricRevoked").textContent = items.filter(item => item.status !== "active").length.toLocaleString("ar");

    const make = (tag, className, value) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (value !== undefined && value !== null) node.textContent = value;
      return node;
    };
    const detail = (label, value, dir = "auto") => {
      const row = make("div", "record-detail-row");
      row.append(make("span", "record-detail-label", label));
      const content = make("span", "record-detail-value", value ?? "—");
      content.dir = dir;
      content.style.unicodeBidi = "plaintext";
      row.append(content);
      return row;
    };

    if (!items.length) {
      tableBody.append(make("div", "license-list-empty", "لا توجد سجلات تطابق عوامل التصفية."));
      return;
    }

    for (const item of items) {
      const card = make("article", "license-record");
      const channel = item.saleChannel === "online_purchase" ? "شراء أونلاين"
        : item.saleChannel === "whatsapp_sale" ? "بيع عبر واتساب"
        : item.saleChannel === "direct_sale" ? "بيع مباشر"
        : item.saleChannel === "manual" ? "إصدار محلي" : "هدية مجانية";

      const header = make("div", "license-record-header");
      header.append(make("strong", "license-record-heading", "بيانات الترخيص"));
      const headerStatus = make("span",
        "license-record-header-status " + (item.status === "active" ? "is-active" : "is-revoked"),
        item.status === "active" ? "الترخيص نشط" : "الترخيص ملغي");
      header.append(headerStatus);
      const cardHeartbeatAt = Number(item.lastHeartbeatAt || 0);
      const cardHeartbeatAge = cardHeartbeatAt ? Date.now() - cardHeartbeatAt : Infinity;
      const cardDeviceConnected = deviceMonitorSettings.enabled && cardHeartbeatAt > 0 &&
        cardHeartbeatAge <= deviceMonitorSettings.intervalMinutes * 2.5 * 60000;
      const liveLabel = !deviceMonitorSettings.enabled ? "مراقبة الاتصال متوقفة"
        : !cardHeartbeatAt ? "لم تصل إشارة من الجهاز"
        : cardDeviceConnected ? "الجهاز متصل — تحديث لحظي"
        : "الجهاز غير متصل حالياً";
      const liveBadge = make("span", "license-record-live-status " +
        (!deviceMonitorSettings.enabled ? "is-disabled" : cardDeviceConnected ? "is-connected" : "is-offline"), liveLabel);
      liveBadge.title = cardHeartbeatAt ? "آخر إشارة من الجهاز: " + dateTime(cardHeartbeatAt) : "لم يستقبل الخادم إشارة اتصال من هذا الجهاز بعد";
      header.append(liveBadge);

      const summary = make("div", "license-record-summary");
      const identity = make("div", "license-record-identity");
      identity.append(make("h3", "license-record-name", item.recipient || "لم يُسجل الاسم"));
      identity.append(make("p", "license-record-email", item.email || "لا يوجد بريد إلكتروني"));
      const overview = make("div", "license-record-overview");
      const amountValue = item.amount == null ? "—" : money(Number(item.amount), item.currency || "AED");
      const phone = make("div", "license-record-phone");
      phone.append(make("span", "license-record-phone-label", "رقم الهاتف"));
      const phoneValue = make("b", "license-record-phone-value", item.phone || "—");
      phoneValue.dir = "ltr";
      phone.append(phoneValue);
      overview.append(phone);
      summary.append(identity, overview);

      const details = make("div", "license-record-details");
      details.append(make("div", "license-record-section-title", "تفاصيل التفعيل"));
      details.append(detail("طريقة البيع", channel));
      details.append(detail("تاريخ الإصدار", date(item.createdAt)));
      const registeredDevices = Number(item.activatedDevices || 0);
      const knownDevices = Number(item.knownDevices || 0);
      const verifiedDevices = item.status === "active"
        ? Number(item.verifiedActiveDevices || 0) : Number(item.verifiedRevokedDevices || 0);
      const devicesRow = make("div", "record-detail-row record-detail-status-row");
      devicesRow.append(make("span", "record-detail-label", "الأجهزة المسجلة"));
      const devicesValue = make("strong", "record-detail-value record-device-count", String(registeredDevices));
      devicesValue.style.color = registeredDevices > 0 ? "#16834a" : "#d14343";
      devicesValue.style.fontWeight = "800";
      devicesValue.style.fontSize = "1.08em";
      devicesValue.dir = "ltr";
      devicesRow.append(devicesValue);
      details.append(devicesRow);

      const deviceConfirmed = item.status === "active"
        ? item.lastDeviceStatus === "licensed"
        : item.lastDeviceStatus === "revoked";
      const verificationRow = make("div", "record-detail-row record-detail-status-row");
      verificationRow.style.display = "grid";
      verificationRow.style.gridTemplateColumns = "1fr auto";
      verificationRow.style.alignItems = "center";
      verificationRow.append(make("span", "record-detail-label", "آخر تحقق من الجهاز"));
      const verificationBadge = make("span",
        "record-detail-value record-verification-badge " + (deviceConfirmed ? "is-confirmed" : "is-pending"),
        deviceConfirmed ? "✓ تم التأكيد" : "◷ لم يتم التحقق");
      verificationBadge.style.color = deviceConfirmed ? "#16834a" : "#b77905";
      verificationBadge.style.fontWeight = "700";
      verificationBadge.style.display = "inline-flex";
      verificationBadge.style.alignItems = "center";
      verificationBadge.style.textAlign = "left";
      verificationBadge.style.flex = "none";
      verificationBadge.style.width = "auto";
      verificationBadge.style.gap = "6px";
      verificationRow.append(verificationBadge);
      details.append(verificationRow);

      const verificationDate = item.lastSeenAt
        ? new Intl.DateTimeFormat("ar", {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
          }).format(new Date(item.lastSeenAt))
        : "لم يتصل الجهاز بعد";
      details.append(detail("تاريخ التحقق من الترخيص", verificationDate));
      details.append(detail("آخر اتصال مسجل من الجهاز", cardHeartbeatAt ? dateTime(cardHeartbeatAt) : "لا توجد إشارة اتصال مسجلة"));

      const price = make("div", "license-record-price");
      price.append(make("span", "license-record-price-label", "السعر"));
      price.append(make("strong", "license-record-price-value", amountValue));

      const actions = make("div", "license-record-actions");
      const edit = make("button", "record-action record-action-edit", "تعديل");
      edit.type = "button";
      edit.addEventListener("click", () => openEditForm(item));
      actions.append(edit);

      if (item.source === "gift") {
        const key = make("button", "record-action record-action-key", "استرجاع المفتاح");
        key.type = "button";
        key.addEventListener("click", () => revealLicenseKey(item));
        actions.append(key);
      }

      if (item.status === "active" && !item.archived) {
        const revoke = make("button", "record-action record-action-danger", "إيقاف الترخيص");
        revoke.type = "button";
        revoke.addEventListener("click", async () => {
          if (!confirm("هل تريد إيقاف ترخيص " + (item.recipient || "هذا العميل") + "؟")) return;
          try {
            const result = await api("revoke", {method:"POST", body:{id:item.id}});
            notify(result.alreadyRevoked
              ? "الترخيص ملغى بالفعل على الخادم."
              : "تم تثبيت الإلغاء على الخادم وإرسال أمر الإيقاف إلى " + (result.queuedCommands || 0) + " جهاز. سيظهر تأكيد كل جهاز عند استلامه الأمر.");
            await loadLicenses();
          } catch (error) { notify(error.message, "error"); }
        });
        actions.append(revoke);

        if (Number(item.activatedDevices) > 0) {
          const transfer = make("button", "record-action record-action-key", "نقل لجهاز آخر");
          transfer.type = "button";
          transfer.addEventListener("click", async () => {
            if (!confirm("سيتم فك ارتباط الجهاز الحالي وإنشاء رمز نقل جديد وإرساله إلى بريد العميل. هل تريد المتابعة؟")) return;
            transfer.disabled = true;
            try {
              await api("transfer-device", {method:"POST", body:{id:item.id}});
              notify("تم تجهيز الترخيص للنقل وإرسال رمز جديد إلى بريد العميل.");
              await loadLicenses();
            } catch (error) { notify(error.message, "error"); }
            finally { transfer.disabled = false; }
          });
          actions.append(transfer);
        }
      } else if (item.status !== "active" && !item.archived) {
        const activate = make("button", "record-action record-action-edit", "إعادة تفعيل");
        activate.type = "button";
        activate.addEventListener("click", async () => {
          if (!confirm("إعادة تفعيل الترخيص الأصلي للعميل دون إصدار مفتاح جديد؟")) return;
          activate.disabled = true;
          try {
            const result = await api("reactivate", {method:"POST", body:{id:item.id}});
            notify(result.alreadyActive
              ? "الترخيص نشط بالفعل على الخادم."
              : "تمت إعادة التفعيل على الخادم وإرسال أمر السماح إلى " + (result.queuedCommands || 0) + " جهاز. سيظهر تأكيد كل جهاز عند استلامه الحالة الجديدة.");
            await loadLicenses();
          } catch (error) { notify(error.message, "error"); }
          finally { activate.disabled = false; }
        });
        actions.append(activate);
      }

      const archive = make("button", "record-action " + (item.archived ? "record-action-edit" : "record-action-danger"),
        item.archived ? "استعادة السجل" : "حذف من السجل");
      archive.type = "button";
      archive.addEventListener("click", async () => {
        const restore = item.archived;
        if (!confirm(restore
          ? "استعادة هذا السجل إلى القائمة؟"
          : "حذف هذا السجل من العرض؟ ستبقى بيانات الدفع والتفعيل محفوظة ويمكن استعادته لاحقاً.")) return;
        try {
          await api(restore ? "restore" : "archive", {method:"POST", body:{id:item.id}});
          notify(restore ? "تمت استعادة السجل." : "تم حذف السجل من العرض.");
          await loadLicenses();
        } catch (error) { notify(error.message, "error"); }
      });
      actions.append(archive);

      const deviceAudit = make("div", "license-device-audit");
      const deviceAuditHeader = make("div", "license-device-audit-header");
      const deviceAuditLabel = make("span", "license-device-audit-label", "بيانات الأجهزة المتصلة");
      const deviceAuditRefresh = make("button", "device-audit-refresh", "↻");
      deviceAuditRefresh.type = "button";
      deviceAuditRefresh.title = "تحديث بيانات الأجهزة الآن";
      deviceAuditRefresh.setAttribute("aria-label", "تحديث بيانات الأجهزة الآن");
      deviceAuditHeader.append(deviceAuditLabel, deviceAuditRefresh);
      const deviceAuditBody = make("div", "license-device-audit-body", "افتح القسم لتحميل بيانات الأجهزة والأحداث من الخادم.");
      deviceAudit.append(deviceAuditHeader, deviceAuditBody);
      let deviceAuditLoaded = false;
      let deviceAuditBusy = false;
      let deviceAuditRows = new Map();

      // Build the device section once. Subsequent requests update existing cells and
      // add/remove only the rows whose device identity actually changed.
      const deviceAuditTitle = make("strong", "license-device-audit-title", "جدول الأجهزة وبيانات الاتصال");
      const deviceAuditStatus = make("p", "footnote", "جارٍ تحميل الأجهزة والأحداث...");
      const deviceTableWrap = make("div", "license-device-table-wrap");
      const deviceTable = make("table", "license-device-table");
      const deviceTableHead = make("thead");
      const deviceTableHeadRow = make("tr");
      const deviceTableBody = make("tbody");
      const deviceColumns = ["الجهاز / المعرّف","النظام والمتصفح","حالة الربط","تأكيد الترخيص","الاتصال","تاريخ التفعيل","آخر تحقق","آخر اتصال","أوامر معلقة","التحكم"];
      for (const label of deviceColumns) deviceTableHeadRow.append(make("th", "", label));
      deviceTableHead.append(deviceTableHeadRow);
      deviceTable.append(deviceTableHead, deviceTableBody);
      deviceTableWrap.append(deviceTable);
      const deviceEventsTitle = make("strong", "license-device-audit-title", "آخر الأحداث");
      const deviceEventsHost = make("div", "license-device-audit-events");
      deviceAuditBody.replaceChildren(deviceAuditTitle, deviceAuditStatus, deviceTableWrap, deviceEventsTitle, deviceEventsHost);
      deviceTableWrap.hidden = true;
      deviceEventsTitle.hidden = true;
      deviceEventsHost.hidden = true;

      function updateDeviceRow(row, device) {
        const cells = row.cells;
        const label = device.deviceLabel || ("جهاز ينتهي بـ " + device.deviceIdSuffix);
        cells[0].querySelector("strong").textContent = label;
        cells[0].querySelector("small").textContent = "••••" + device.deviceIdSuffix;
        cells[1].textContent = device.userAgent || "معلومات الجهاز غير متاحة";
        cells[2].textContent = device.bindingStatus === "bound" ? "مرتبط"
          : device.bindingStatus === "transferred" ? "تم نقله" : "تم فك ارتباطه";
        cells[3].textContent = device.lastVerifiedStatus === "licensed" ? "أكد أن الترخيص نشط"
          : device.lastVerifiedStatus === "revoked" ? "أكد استلام الإلغاء"
          : device.lastVerifiedStatus === "not_bound" ? "لم يعد مرتبطًا" : "بانتظار التحقق";
        const heartbeatAt = Number(device.lastHeartbeatAt || 0);
        const connected = deviceMonitorSettings.enabled && heartbeatAt > 0 &&
          Date.now() - heartbeatAt <= deviceMonitorSettings.intervalMinutes * 2.5 * 60000;
        cells[4].textContent = !deviceMonitorSettings.enabled ? "المراقبة متوقفة"
          : !heartbeatAt ? "لم يتصل بعد" : connected ? "متصل الآن" : "غير متصل";
        cells[4].dataset.state = !deviceMonitorSettings.enabled ? "disabled" : connected ? "connected" : "offline";
        cells[5].textContent = dateTime(device.activatedAt);
        cells[6].textContent = dateTime(device.lastVerifiedAt);
        cells[7].textContent = dateTime(device.lastHeartbeatAt);
        cells[8].textContent = Number(device.pendingCommands || 0).toLocaleString("ar");

        const controlsCell = cells[9];
        if (controlsCell.dataset.bindingStatus !== device.bindingStatus ||
            controlsCell.dataset.licenseStatus !== item.status) {
          controlsCell.replaceChildren();
          const controls = make("div", "license-device-audit-actions");
          if (device.bindingStatus === "bound") {
            const remove = make("button", "record-action record-action-danger", "إيقاف هذا الجهاز");
            remove.type = "button";
            remove.addEventListener("click", async () => {
              if (!confirm("سيتم فك ارتباط هذا الجهاز ومنعه من إعادة التفعيل ذاتيًا. هل تريد المتابعة؟")) return;
              remove.disabled = true;
              try {
                await api("remove-device", {method:"POST", body:{id:item.id, deviceHash:device.deviceHash}});
                notify("تم فك ارتباط الجهاز وإرسال أمر الإيقاف اللحظي.");
                deviceAuditLoaded = false;
                await loadDeviceAudit(true);
              } catch (error) { notify(error.message, "error"); }
              finally { remove.disabled = false; }
            });
            controls.append(remove);
          } else if (item.status === "active") {
            const restore = make("button", "record-action record-action-edit", "إعادة السماح بهذا الجهاز");
            restore.type = "button";
            restore.addEventListener("click", async () => {
              if (!confirm("سيُعاد ربط هذا الجهاز بالترخيص النشط وإرسال أمر السماح له. هل تريد المتابعة؟")) return;
              restore.disabled = true;
              try {
                await api("restore-device", {method:"POST", body:{id:item.id, deviceHash:device.deviceHash}});
                notify("تمت إعادة السماح بالجهاز. ننتظر تأكيده من التطبيق.");
                deviceAuditLoaded = false;
                await loadDeviceAudit(true);
              } catch (error) { notify(error.message, "error"); }
              finally { restore.disabled = false; }
            });
            controls.append(restore);
          } else {
            controls.append(make("span", "footnote", "أعد تفعيل الترخيص أولاً لإعادة السماح بهذا الجهاز."));
          }
          controlsCell.append(controls);
          controlsCell.dataset.bindingStatus = device.bindingStatus || "";
          controlsCell.dataset.licenseStatus = item.status || "";
        }
      }

      async function loadDeviceAudit(force = false) {
        if (deviceAuditBusy || (!force && deviceAuditLoaded)) return;
        deviceAuditBusy = true;
        deviceAuditRefresh.disabled = true;
        deviceAuditRefresh.classList.add("is-refreshing");
        deviceAuditRefresh.title = "جارٍ تحديث بيانات الأجهزة...";
        if (!deviceAuditLoaded) {
          deviceAuditStatus.hidden = false;
          deviceAuditStatus.textContent = "جارٍ تحميل الأجهزة والأحداث...";
        }
        try {
          const [deviceData, eventData] = await Promise.all([
            api("devices?id=" + encodeURIComponent(item.id)),
            api("events?id=" + encodeURIComponent(item.id) + "&limit=20")
          ]);
          const devices = deviceData.devices || [];
          const currentIds = new Set(devices.map(device => String(device.deviceHash || device.deviceIdSuffix)));
          for (const [id, row] of deviceAuditRows) {
            if (!currentIds.has(id)) {
              row.remove();
              deviceAuditRows.delete(id);
            }
          }
          for (const device of devices) {
            const id = String(device.deviceHash || device.deviceIdSuffix);
            let row = deviceAuditRows.get(id);
            if (!row) {
              row = make("tr", "license-device-table-row");
              const labels = ["الجهاز / المعرّف","النظام والمتصفح","حالة الربط","تأكيد الترخيص","الاتصال","تاريخ التفعيل","آخر تحقق","آخر اتصال","أوامر معلقة","التحكم"];
              for (const label of labels) {
                const cell = make("td");
                cell.dataset.label = label;
                row.append(cell);
              }
              const identity = make("div", "license-device-audit-identity");
              identity.append(make("strong"), make("small"));
              row.cells[0].append(identity);
              row.cells[4].className = "device-connection-cell";
              deviceAuditRows.set(id, row);
              deviceTableBody.append(row);
            }
            updateDeviceRow(row, device);
          }
          const hasDevices = devices.length > 0;
          deviceTableWrap.hidden = !hasDevices;
          deviceAuditStatus.hidden = hasDevices;
          deviceAuditStatus.textContent = "لا توجد أجهزة مسجلة لهذا الترخيص حتى الآن.";
          const events = eventData.events || [];
          const currentEventKeys = new Set();
          if (!deviceEventsHost._eventRows) deviceEventsHost._eventRows = new Map();
          if (!deviceEventsHost._emptyEvent) deviceEventsHost._emptyEvent = make("p", "footnote", "لا توجد أحداث لهذا الترخيص بعد.");
          if (!events.length) {
            for (const [key, line] of deviceEventsHost._eventRows) { line.remove(); deviceEventsHost._eventRows.delete(key); }
            if (!deviceEventsHost._emptyEvent.isConnected) deviceEventsHost.append(deviceEventsHost._emptyEvent);
          } else {
            deviceEventsHost._emptyEvent.remove();
            events.forEach((event, index) => {
              const key = String(event.id ?? event.eventId ?? [event.createdAt,event.type,event.actor,index].join("|"));
              currentEventKeys.add(key);
              let line = deviceEventsHost._eventRows.get(key);
              if (!line) {
                line = make("div", "license-device-audit-event");
                deviceEventsHost._eventRows.set(key, line);
              }
              line.textContent = dateTime(event.createdAt) + " · " +
                (controlEventLabels[event.type] || event.type) + " · " +
                (event.actor === "admin" ? "المطور" : event.actor === "client" ? "الجهاز" : event.actor);
              const expected = deviceEventsHost.children[index];
              if (expected !== line) deviceEventsHost.insertBefore(line, expected || null);
            });
            for (const [key, line] of deviceEventsHost._eventRows) {
              if (!currentEventKeys.has(key)) { line.remove(); deviceEventsHost._eventRows.delete(key); }
            }
          }
          deviceEventsTitle.hidden = false;
          deviceEventsHost.hidden = false;
          deviceAuditLoaded = true;
        } catch (error) {
          deviceAuditStatus.hidden = false;
          deviceAuditStatus.textContent = "تعذر تحديث بيانات الأجهزة: " + error.message;
          deviceAuditLoaded = false;
        } finally {
          deviceAuditBusy = false;
          deviceAuditRefresh.disabled = false;
          deviceAuditRefresh.classList.remove("is-refreshing");
          deviceAuditRefresh.title = "تحديث بيانات الأجهزة الآن";
        }
      }
      deviceAudit.refreshData = () => loadDeviceAudit(true);
      deviceAuditRefresh.addEventListener("click", async event => {
        event.preventDefault();
        event.stopPropagation();
        await loadDeviceAudit(true);
      });
      // Load the inner device data without replacing the surrounding customer card.
      loadDeviceAudit().catch(() => {});

      // Keep all license and device information in one customer card; actions come last.
      card.dataset.licenseId = String(item.id);
      card.append(header, summary, details, price, deviceAudit, actions);
      tableBody.append(card);
    }
  }
  function escapeAccountText(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
  }
  async function loadAccounts() {
    const body=$("#accountsTableBody");
    if(body) body.innerHTML='<tr><td class="empty-cell" colspan="9">جارٍ تحميل الحسابات…</td></tr>';
    const data=await api("accounts");
    const accounts=data.accounts||[];
    if(!body)return;
    if(!accounts.length) {
      body.innerHTML='<tr><td class="empty-cell" colspan="9">لا توجد حسابات مسجلة حتى الآن.</td></tr>';
      return;
    }
    body.innerHTML=accounts.map(account=>{
      const status=account.status==="active"?"نشط":"موقوف";
      const statusClass=account.status==="active"?"active":"revoked";
      const devices=String(account.activeDevices||0)+" نشط / "+String(account.knownDevices||0)+" معروف";
      const licenses=String(account.activeLicenses||0)+" / "+String(account.linkedLicenses||0);
      return '<tr>'+
        '<td class="account-email">'+escapeAccountText(account.email)+'</td>'+
        '<td><span class="status-badge '+statusClass+'">'+status+'</span></td>'+
        '<td>'+devices+'</td>'+
        '<td>'+String(account.activeLicenses||0)+'</td>'+
        '<td>'+String(account.linkedLicenses||0)+'</td>'+
        '<td>'+escapeAccountText(account.trialExpiresAt?dateTime(account.trialExpiresAt):"—")+'</td>'+
        '<td>'+escapeAccountText(account.lastDeviceSeen?dateTime(account.lastDeviceSeen):"لم يسجل")+'</td>'+
        '<td>'+String(account.transfers||0)+'</td>'+
        '<td>'+escapeAccountText(account.lastTransfer?dateTime(account.lastTransfer):"—")+'</td>'+
        '</tr>';
    }).join("");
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
      if (button.dataset.page === "controlEventsPanel") loadControlEvents().catch(error => notify(error.message, "error"));
      if (button.dataset.page === "accountsPanel") loadAccounts().catch(error => notify(error.message, "error"));
    });
  });
  $("#refreshControlEvents")?.addEventListener("click", () => loadControlEvents().catch(error => notify(error.message, "error")));
  $("#refreshAccounts")?.addEventListener("click", () => loadAccounts().then(()=>notify("تم تحديث حسابات المستخدمين.")).catch(error=>notify(error.message,"error")));

  $("#goToRecords").addEventListener("click", () => showPage("recordsPanel"));
  $("#overviewRefresh").addEventListener("click", async () => {
    try { await loadLicenses(); await loadFinance().catch(error => notify("تعذر تحديث الملخص المالي: " + error.message, "error")); notify("تم تحديث بيانات لوحة المطور."); }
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
    const form=$("#editCustomerForm");
    form.elements.id.value=item.id;
    form.elements.recipient.value=item.recipient||"";
    form.elements.phone.value=item.phone||"";
    form.elements.email.value=item.email||"";
    form.elements.issueType.value=item.issueType||"gift";
    form.elements.amount.value=item.amount==null?"":item.amount;
    form.elements.currency.value=item.currency||"AED";
    form.elements.orderReference.value=item.orderReference||"";
    form.elements.customerNotes.value=item.customerNotes||"";
    const isOnline=item.source==="paddle";
    ["issueType","amount","currency","orderReference"].forEach(name=>form.elements[name].disabled=isOnline);
    $("#financialFieldsNote").hidden=!isOnline;
    $("#editCustomerTitle").textContent="تعديل بيانات: "+(item.recipient||"العميل");
    $("#editCustomerBox").hidden=false;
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
      message($("#editCustomerMessage"), "تم تحديث بيانات العميل بنجاح." + (form.elements.issueType.disabled ? " بيانات الدفع الأصلية محفوظة دون تغيير." : ""));
      await loadLicenses();
      loadFinance().catch(error => notify("تم حفظ التعديل، لكن تعذر تحديث الملخص المالي: " + error.message, "error"));
      setTimeout(() => { $("#editCustomerBox").hidden = true; }, 700);
    } catch(error) { message($("#editCustomerMessage"), error.message, true); }
    finally { button.disabled = false; }
  });
  $("#cancelCustomerEdit").addEventListener("click", () => {
    $("#editCustomerBox").hidden = true;
    message($("#editCustomerMessage"), "");
  });
  async function loadDeviceMonitorSettings() {
    const data = await api("device-monitor");
    deviceMonitorSettings = data.settings || {enabled:true, intervalMinutes:0.5};
    const enabled = $("#deviceMonitorEnabled");
    const interval = $("#deviceMonitorInterval");
    if (enabled) enabled.checked = deviceMonitorSettings.enabled !== false;
    if (interval) interval.value = String(deviceMonitorSettings.intervalMinutes || 1);
    if (interval) interval.disabled = !deviceMonitorSettings.enabled;
    return deviceMonitorSettings;
  }
  async function loadLicenses({render = true} = {}) {
    const query=$("#licenseSearch").value.trim();
    const archived=$("#recordViewFilter")?.value==="archived";
    const params=new URLSearchParams();
    if(query)params.set("q",query);
    if(archived)params.set("archived","1");
    const data=await api("licenses"+(params.toString()?"?"+params.toString():""));
    allLicenses=data.licenses||[];
    const deviceNote=$("#recordsPanel .footnote");
    if(deviceNote) deviceNote.textContent=data.deviceVerificationAvailable===false
      ?"تظهر حالة تأكيد الجهاز اعتمادًا على آخر اتصال مسجل به، حتى عند عدم توفر عمود التحقق الإضافي في قاعدة البيانات."
      :"حالة الترخيص لا تعني أن الجهاز متصل الآن. راجع وقت آخر تحقق مسجل لمعرفة آخر مرة تواصل فيها جهاز العميل مع الخادم.";
    if (render) {
      applyLicenseFilters();
    } else {
      const visibleItems = filteredLicenseRows();
      $("#metricTotal").textContent = visibleItems.length.toLocaleString("ar");
      $("#metricActive").textContent = visibleItems.filter(item => item.status === "active").length.toLocaleString("ar");
      $("#metricRevoked").textContent = visibleItems.filter(item => item.status !== "active").length.toLocaleString("ar");
      // Update connection badges in place; keep every existing customer card and its DOM intact.
      const visibleById = new Map(visibleItems.map(item => [String(item.id), item]));
      for (const card of tableBody.querySelectorAll(".license-record[data-license-id]")) {
        const item = visibleById.get(card.dataset.licenseId);
        const badge = card.querySelector(".license-record-live-status");
        if (!item || !badge) continue;
        const heartbeatAt = Number(item.lastHeartbeatAt || 0);
        const connected = deviceMonitorSettings.enabled && heartbeatAt > 0 &&
          Date.now() - heartbeatAt <= deviceMonitorSettings.intervalMinutes * 2.5 * 60000;
        badge.className = "license-record-live-status " +
          (!deviceMonitorSettings.enabled ? "is-disabled" : connected ? "is-connected" : "is-offline");
        badge.textContent = !deviceMonitorSettings.enabled ? "مراقبة الاتصال متوقفة"
          : !heartbeatAt ? "لم تصل إشارة من الجهاز"
          : connected ? "الجهاز متصل — تحديث لحظي" : "الجهاز غير متصل حالياً";
        badge.title = heartbeatAt ? "آخر إشارة من الجهاز: " + dateTime(heartbeatAt)
          : "لم يستقبل الخادم إشارة اتصال من هذا الجهاز بعد";
      }
      // Refresh only the data inside each existing device-audit box.
      await Promise.all(Array.from(tableBody.querySelectorAll(".license-device-audit"), audit =>
        typeof audit.refreshData === "function" ? audit.refreshData() : Promise.resolve()
      ));
    }
  }
  // Keep device verification details current while the developer is viewing the records.
  // Client devices report their status to the license API; this refresh reads the latest server state.
  let recordsAutoRefreshBusy = false;
  async function refreshVisibleRecords() {
    if (dashboardView.hidden || document.visibilityState !== "visible" ||
        $("#recordsPanel").hidden || recordsAutoRefreshBusy) return;
    recordsAutoRefreshBusy = true;
    try { await loadLicenses({render:false}); }
    catch (_) { /* Preserve the visible records and their inner data during temporary network failures. */ }
    finally { recordsAutoRefreshBusy = false; }
  }
  window.setInterval(refreshVisibleRecords, 15000);
  window.setInterval(() => {
    if (!dashboardView.hidden && !$("#controlEventsPanel").hidden) {
      loadControlEvents().catch(() => {});
    }
  }, 15000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      refreshVisibleRecords();
      if (!$("#controlEventsPanel").hidden) loadControlEvents().catch(() => {});
    }
  });

  async function checkSession() {
    try {
      await api("session");
    } catch (error) {
      if(error.status===401){showDashboard(false);return;}
      // A temporary session-check/network failure is not proof that the admin signed out.
      showDashboard(true);
      showPage("overviewPanel");
      notify("تعذر التحقق من الجلسة حالياً. أعد المحاولة بعد التأكد من الاتصال.", "error");
      return;
    }
    showDashboard(true);
    showPage("overviewPanel");
    connectControlEvents();
    try { await loadDeviceMonitorSettings(); }
    catch(error) { notify("تعذر تحميل إعدادات مراقبة الأجهزة: "+error.message,"error"); }
    try { await loadLicenses(); }
    catch(error) { notify("تعذر تحميل سجل التراخيص: "+error.message,"error"); }
    loadFinance().catch(error => notify("تعذر تحميل الملخص المالي: " + error.message, "error"));
  }
  $("#revenueCurrency")?.addEventListener("change",()=>loadFinance().catch(error=>notify("تعذر تحويل العملة: "+error.message,"error")));
  ["licenseStatusFilter","licenseActivationFilter","licenseChannelFilter","recordViewFilter"].forEach(id=>{
    $("#"+id)?.addEventListener("change",()=>loadLicenses().catch(error=>notify(error.message,"error")));
  });
  $("#exportLicenses")?.addEventListener("click",()=>{
    const rows=[["العميل","واتساب","البريد الإلكتروني","طريقة البيع","المبلغ","العملة","تاريخ الإصدار","الأجهزة","حالة آخر تحقق","تاريخ التحقق","التفعيل","حالة الترخيص"]];
    for(const item of filteredLicenseRows())rows.push([item.recipient,item.phone,item.email,
      item.saleChannel==="online_purchase"?"شراء أونلاين":item.saleChannel==="whatsapp_sale"?"بيع عبر واتساب":item.saleChannel==="direct_sale"?"بيع مباشر":"هدية مجانية",
      item.amount??"",item.currency||"",new Date(item.createdAt).toISOString(),item.activatedDevices+"/"+item.maxDevices,
      ({licensed:"أكد الجهاز أن الترخيص نشط",revoked:"أكد الجهاز استلام الإيقاف",pending:item.status==="active"?"بانتظار اتصال الجهاز لتأكيد التفعيل":"بانتظار اتصال الجهاز لتأكيد الإيقاف"}[item.lastDeviceStatus]||"بانتظار التحقق"),
      item.lastSeenAt?new Date(item.lastSeenAt).toISOString():"",Number(item.activatedDevices)>0?"تم التفعيل":"لم يفعّل بعد",item.status]);
    const csv="\uFEFF"+rows.map(row=>row.map(value=>'"'+String(value??"").replace(/"/g,'""')+'"').join(",")).join("\r\n");
    const blob=new Blob([csv],{type:"text/csv;charset=utf-8"}),url=URL.createObjectURL(blob);
    const link=document.createElement("a");link.href=url;link.download="work-hours-license-records.csv";link.click();URL.revokeObjectURL(url);
    notify("تم تجهيز ملف السجل للتصدير.");
  });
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
      connectControlEvents();
      try { await loadDeviceMonitorSettings(); }
      catch(error) { notify("تعذر تحميل إعدادات مراقبة الأجهزة: " + error.message, "error"); }
      try { await loadLicenses(); }
      catch(error) { notify("تم تسجيل الدخول، لكن تعذر تحميل سجل التراخيص: "+error.message,"error"); }
      loadFinance().catch(error => notify("تعذر تحميل الملخص المالي: " + error.message, "error"));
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
      Promise.all([loadLicenses(), loadFinance()]).catch(error => notify("تم الإصدار، لكن تعذر تحديث بعض بيانات اللوحة: " + error.message, "error"));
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
  $("#deviceMonitorEnabled")?.addEventListener("change", () => {
    $("#deviceMonitorInterval").disabled = !$("#deviceMonitorEnabled").checked;
  });
  $("#deviceMonitorForm")?.addEventListener("submit", async event => {
    event.preventDefault();
    const button = $("#saveDeviceMonitorSettings");
    button.disabled = true;
    try {
      const data = await api("device-monitor", {method:"POST", body:{
        enabled:$("#deviceMonitorEnabled").checked,
        intervalMinutes:Number($("#deviceMonitorInterval").value)
      }});
      deviceMonitorSettings = data.settings;
      $("#deviceMonitorInterval").disabled = !deviceMonitorSettings.enabled;
      notify(deviceMonitorSettings.enabled
        ? "تم حفظ مراقبة الاتصال كل " + (deviceMonitorSettings.intervalMinutes === 0.5 ? "30 ثانية" : deviceMonitorSettings.intervalMinutes + " دقيقة") + "."
        : "تم إيقاف مراقبة اتصال الأجهزة. التحقق من صلاحية الترخيص مستمر.");
      await loadLicenses({render:false});
    } catch(error) { notify(error.message, "error"); }
    finally { button.disabled = false; }
  });
  $("#logoutButton").addEventListener("click", async () => {
    try { await api("logout", {method:"POST", body:{}}); } catch {}
    showDashboard(false);
    try { controlEventsSocket?.close(); } catch {}
    controlEventsSocket = null;
    clearTimeout(controlEventsReconnectTimer);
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
    try { await loadLicenses(); await loadFinance().catch(error => notify("تعذر تحديث الملخص المالي: " + error.message, "error")); notify("تم تحديث سجل التراخيص."); } catch (error) { notify(error.message, "error"); }
  });
  checkSession();
})();
