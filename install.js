(() => {
  let deferredPrompt = null;
  const button = document.getElementById("installAppButton");
  if (!button) return;

  // A native Capacitor app is already installed; the web install prompt
  // belongs only to browser/PWA visitors.
  const isNativeApp = () => {
    const capacitor = window.Capacitor;
    return Boolean(
      capacitor &&
      typeof capacitor.isNativePlatform === "function" &&
      capacitor.isNativePlatform()
    );
  };

  if (isNativeApp()) {
    button.hidden = true;
    return;
  }

  // Determine the display mode before revealing the button to prevent a flash
  // inside an already-installed PWA on every page load.
  const isInstalled = () =>
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;

  const syncInstallButton = () => {
    const installed = isInstalled();
    button.dataset.installed = String(installed);
    button.hidden = installed;
    return installed;
  };

  if (syncInstallButton()) return;

  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    deferredPrompt = event;
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    button.dataset.installed = "true";
    button.hidden = true;
  });

  button.addEventListener("click", async () => {
    if (isInstalled()) {
      button.hidden = true;
      return;
    }
    if (deferredPrompt) {
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
      return;
    }
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const isSafari = isIOS && /safari/i.test(navigator.userAgent) && !/crios|fxios|edgios/i.test(navigator.userAgent);
    if (isSafari) alert("لتثبيت التطبيق: اضغط زر المشاركة في Safari، ثم اختر «إضافة إلى الشاشة الرئيسية».");
    else if (isIOS) alert("لتثبيت التطبيق على iPhone: افتح الموقع في Safari، واضغط زر المشاركة، ثم اختر «إضافة إلى الشاشة الرئيسية».");
    else alert("إذا لم يظهر خيار التثبيت، افتح قائمة المتصفح واختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».");
  });
})();
