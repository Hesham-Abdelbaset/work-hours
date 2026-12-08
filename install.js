(() => {
  let deferredPrompt = null;
  const button = document.getElementById("installAppButton");
  if (!button) return;
  const isInstalled = () => window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
  }
  if (isInstalled()) { button.hidden = true; return; }
  window.addEventListener("beforeinstallprompt", event => { event.preventDefault(); deferredPrompt = event; });
  window.addEventListener("appinstalled", () => { deferredPrompt = null; button.hidden = true; });
  button.addEventListener("click", async () => {
    if (isInstalled()) { button.hidden = true; return; }
    if (deferredPrompt) { deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; return; }
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const isSafari = isIOS && /safari/i.test(navigator.userAgent) && !/crios|fxios|edgios/i.test(navigator.userAgent);
    if (isSafari) alert("لتثبيت التطبيق: اضغط زر المشاركة في Safari، ثم اختر «إضافة إلى الشاشة الرئيسية».");
    else if (isIOS) alert("لتثبيت التطبيق على iPhone: افتح الموقع في Safari، واضغط زر المشاركة، ثم اختر «إضافة إلى الشاشة الرئيسية».");
    else alert("إذا لم يظهر خيار التثبيت، افتح قائمة المتصفح واختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».");
  });
})();