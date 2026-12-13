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
  function message(element, text, error = false) {
    element.textContent = text;
    element.dataset.state = error ? "error" : "success";
  }
  function date(value) {
    return new Intl.DateTimeFormat("ar", {dateStyle:"medium"}).format(new Date(value));
  }
  function renderLicenses(items) {
    tableBody.replaceChildren();
    if (!items.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 5;
      cell.className = "empty-cell";
      cell.textContent = "لم تصدر أي تراخيص هدايا بعد.";
      row.append(cell); tableBody.append(row); return;
    }
    for (const item of items) {
      const row = document.createElement("tr");
      const recipient = document.createElement("td"); recipient.textContent = item.recipient || "بدون اسم";
      const created = document.createElement("td"); created.textContent = date(item.createdAt);
      const devices = document.createElement("td"); devices.textContent = item.activatedDevices + " / " + item.maxDevices;
      const status = document.createElement("td");
      const badge = document.createElement("span"); badge.className = "status-badge " + (item.status === "active" ? "active" : "revoked");
      badge.textContent = item.status === "active" ? "نشط" : "ملغي"; status.append(badge);
      const actions = document.createElement("td");
      if (item.status === "active") {
        const button = document.createElement("button"); button.className = "text-button danger"; button.type = "button"; button.textContent = "إلغاء الترخيص";
        button.addEventListener("click", async () => {
          if (!confirm("هل تريد إلغاء ترخيص " + (item.recipient || "هذا المستلم") + "؟")) return;
          try { await api("revoke", {method:"POST", body:{id:item.id}}); await loadLicenses(); }
          catch (error) { alert(error.message); }
        });
        actions.append(button);
      } else actions.textContent = "—";
      row.append(recipient, created, devices, status, actions);
      tableBody.append(row);
    }
  }
  async function loadLicenses() {
    const data = await api("licenses");
    renderLicenses(data.licenses || []);
  }
  async function checkSession() {
    try { await api("session"); showDashboard(true); await loadLicenses(); }
    catch { showDashboard(false); }
  }
  loginForm.addEventListener("submit", async event => {
    event.preventDefault();
    const button = loginForm.querySelector("button[type=submit]");
    button.disabled = true; message(loginMessage, "جارٍ التحقق...");
    try {
      await api("login", {method:"POST", body:{password:$("#adminPassword").value}});
      $("#adminPassword").value = "";
      showDashboard(true); message(loginMessage, "");
      await loadLicenses();
    } catch (error) { message(loginMessage, error.message, true); }
    finally { button.disabled = false; }
  });
  giftForm.addEventListener("submit", async event => {
    event.preventDefault();
    const button = giftForm.querySelector("button[type=submit]");
    button.disabled = true; message(giftMessage, "جارٍ إصدار الترخيص...");
    issuedBox.hidden = true;
    try {
      const data = await api("issue", {method:"POST", body:{recipient:$("#giftRecipient").value}});
      issuedKey.textContent = data.licenseKey;
      issuedBox.hidden = false;
      message(giftMessage, "تم إصدار ترخيص الهدية. انسخ المفتاح وأرسله إلى صاحبه؛ لن يظهر مرة أخرى.");
      giftForm.reset();
      await loadLicenses();
    } catch (error) { message(giftMessage, error.message, true); }
    finally { button.disabled = false; }
  });
  $("#copyGiftKey").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(issuedKey.textContent); message(giftMessage, "تم نسخ مفتاح الترخيص."); }
    catch { message(giftMessage, "تعذر النسخ التلقائي. حدد المفتاح وانسخه يدوياً.", true); }
  });
  $("#logoutButton").addEventListener("click", async () => {
    try { await api("logout", {method:"POST", body:{}}); } catch {}
    showDashboard(false);
  });
  $("#refreshLicenses").addEventListener("click", async () => {
    try { await loadLicenses(); } catch (error) { alert(error.message); }
  });
  checkSession();
})();
