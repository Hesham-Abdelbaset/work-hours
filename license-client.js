// License client: records/settings remain local and untouched.
(() => {
  const DEVICE_KEY = "work-hours-license-device-v1";
  const CACHE_KEY = "work-hours-license-entitlement-v1";
  const API = "./api/license";
  // Public Ed25519 SPKI key; the matching private key stays in Cloudflare Secrets.
  const PUBLIC_KEY_SPKI_BASE64 = "MCowBQYDK2VwAyEA2Ttl2IiRfd9sPQN6FQzbQG6Kx+sXMX+aawcOlGUQAFw=";
  let state = "pending";
  let detail = null;
  let generatedRecoveryCode = "";

  function base64Bytes(value) {
    const raw = atob(value);
    return Uint8Array.from(raw, c => c.charCodeAt(0));
  }
  function b64urlOrBase64(value) {
    return value.replace(/-/g, "+").replace(/_/g, "/");
  }
  function deviceId() {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(24))).map(x => x.toString(16).padStart(2,"0")).join("");
      localStorage.setItem(DEVICE_KEY, id);
    }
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
  function saveEnvelope(envelope) {
    localStorage.setItem(CACHE_KEY, JSON.stringify(envelope));
  }
  async function useEnvelope(envelope) {
    if (!await verify(envelope)) return false;
    const p = envelope.payload;
    if (p.deviceHash !== await hashDeviceId(deviceId()) || p.expiresAt <= Date.now()) return false;
    state = p.kind === "lifetime" ? "licensed" : "trial";
    detail = p;
    saveEnvelope(envelope);
    render();
    return true;
  }
  function downloadTextFile(value, fileName) {
    const code = String(value || "").trim();
    if (!code) return;
    const blob = new Blob([code + "\\n"], { type: "text/plain;charset=utf-8" });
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
    document.querySelectorAll("[data-download-input]").forEach(button => {
      const input = document.getElementById(button.dataset.downloadInput);
      if (!input) return;
      const sync = () => { button.disabled = !input.value.trim(); };
      input.addEventListener("input", sync);
      sync();
      button.addEventListener("click", () => {
        downloadTextFile(input.value, button.dataset.downloadName || "work-hours-code");
      });
    });
    const generatedButton = document.getElementById("downloadGeneratedRecoveryCode");
    if (generatedButton) {
      generatedButton.addEventListener("click", () => {
        downloadTextFile(generatedRecoveryCode, "work-hours-recovery-code");
      });
    }
  }
  function render() {
    const el = document.getElementById("licenseStatus");
    if (!el) return;
    const labels = {
      pending: "جارٍ التحقق من الترخيص…",
      trial: "التجربة المجانية نشطة",
      licensed: "الترخيص مدى الحياة نشط",
      expired: "انتهت التجربة أو صلاحية العمل دون اتصال",
      error: "تعذر التحقق من الترخيص"
    };
    el.textContent = labels[state] || labels.error;
    el.dataset.state = state;
    document.querySelectorAll("[data-license-action]").forEach(node => {
      node.disabled = state !== "trial" && state !== "licensed";
    });
  }
  async function request(path, body) {
    const response = await fetch(API + "/" + path, {
      method: "POST",
      headers: {"content-type":"application/json"},
      body: JSON.stringify({...body, deviceId: deviceId()})
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "License request failed");
    return data;
  }
  async function initialize() {
    const cached = localStorage.getItem(CACHE_KEY);
    if (cached) {
      try { await useEnvelope(JSON.parse(cached)); } catch (_) {}
    }
    try {
      let response = await fetch(API + "/status?deviceId=" + encodeURIComponent(deviceId()), {cache:"no-store"});
      let data = await response.json();
      if (data.status === "not_started") data = await request("trial", {});
      if (data.entitlement) await useEnvelope(data.entitlement);
      else if (data.status === "expired") { state = "expired"; detail = data; render(); }
      else if (data.status === "not_started") { state = "error"; render(); }
    } catch (_) {
      if (state !== "trial" && state !== "licensed") state = "error";
      render();
    }
  }
  async function activate(licenseKey, recoveryCode) {
    const data = await request("activate", {licenseKey, recoveryCode});
    if (!await useEnvelope(data.entitlement)) throw new Error("تعذر التحقق من تصريح الترخيص الموقع.");
    if (data.recoveryCode) {
      generatedRecoveryCode = data.recoveryCode;
      const box = document.getElementById("recoveryCodeResult");
      const message = document.getElementById("recoveryCodeResultText");
      const downloadButton = document.getElementById("downloadGeneratedRecoveryCode");
      if (box && message) {
        message.textContent = "احفظ رمز الاسترداد الآن في مكان آمن: " + data.recoveryCode;
        box.hidden = false;
      }
      if (downloadButton) downloadButton.hidden = false;
    }
    return data;
  }
  window.WorkHoursLicense = {
    canWrite: () => state === "trial" || state === "licensed",
    getState: () => state,
    activate,
    refresh: initialize
  };
  document.addEventListener("DOMContentLoaded", () => {
    render();
    setupCodeDownloads();
    const form = document.getElementById("licenseForm");
    if (form) form.addEventListener("submit", async event => {
      event.preventDefault();
      const key = document.getElementById("licenseKey").value.trim();
      const recovery = document.getElementById("recoveryCode").value.trim();
      const msg = document.getElementById("licenseMessage");
      msg.textContent = "جارٍ تفعيل الترخيص…";
      try {
        await activate(key, recovery);
        msg.textContent = "تم تفعيل الترخيص على هذا الجهاز.";
      } catch (error) { msg.textContent = error.message; }
    });
    initialize();
  });
})();
