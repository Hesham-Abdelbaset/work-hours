[Reading 449 lines from start (total: 449 lines, 0 remaining)]

(() => {
  "use strict";
  const STORAGE_KEY = "work-hours-language-v1";
  const SCRIPT_BASE = new URL(".", document.currentScript?.src || location.href);
  const SUPPORTED = ["ar","ur","en"];
  const LANGUAGE_DISPLAY_NAMES = {
    ar: String.fromCodePoint(0x627,0x644,0x639,0x631,0x628,0x64a,0x629),
    ur: String.fromCodePoint(0x627,0x631,0x62f,0x648),
    en: "English"
  };
  const languageName = code => LANGUAGE_DISPLAY_NAMES[code] || code.toUpperCase();
  let dictionary = {};
  const languageCache = new Map();
  let languageChangeInProgress = false;
  let languageLoaderShownAt = 0;
  let sourceDictionary = {};
  let sourceLookup = new Map();
  let current = "ar";
  let initialized = false;
  let languageChangeEventDispatching = false;
  let resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });

  const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
  }[char]));

  function getCachedLanguage() {
    try { const value = localStorage.getItem(STORAGE_KEY); return SUPPORTED.includes(value) ? value : ""; }
    catch (_) { return ""; }
  }
  async function loadLanguage(language) {
    if (languageCache.has(language)) return languageCache.get(language);
    const response = await fetch(new URL("locales/" + language + ".json", SCRIPT_BASE));
    if (!response.ok) throw new Error("Unable to load language: " + language);
    const loaded = await response.json();
    languageCache.set(language, loaded);
    return loaded;
  }

  function translate(key, fallback) {
    return dictionary[key] ?? fallback ?? key;
  }

  function translateText(value) {
    const original = String(value ?? "");
    const key = sourceLookup.get(original.trim());
    return key ? translate(key, original) : original;
  }

  function rebuildSourceLookup() {
    sourceLookup = new Map();
    for (const source of languageCache.values()) {
      for (const [key, value] of Object.entries(source)) {
        if (typeof value === "string" && value.trim()) sourceLookup.set(value.trim(), key);
      }
    }
  }

  function translateTextNode(node) {
    const parent = node?.parentElement;
    if (!parent || parent.closest("script,style,textarea,[data-no-auto-i18n]")) return;
    const original = node.nodeValue || "";
    const translated = translateText(original);
    if (translated === original) return;
    const leading = original.match(/^\s*/)?.[0] || "";
    const trailing = original.match(/\s*$/)?.[0] || "";
    node.nodeValue = leading + translated.trim() + trailing;
  }

  function translateTextNodes(root) {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) translateTextNode(walker.currentNode);
  }

  function applyTranslations(root = document) {
    const translatedNodes = root.matches?.("[data-i18n]") ? [root, ...root.querySelectorAll("[data-i18n]")] : [...root.querySelectorAll("[data-i18n]")];
    translatedNodes.forEach(node => {
      const value = translate(node.dataset.i18n);
      if (value !== undefined) node.textContent = value;
    });
    root.querySelectorAll("[data-i18n-content]").forEach(node => {
      node.setAttribute("content", translate(node.dataset.i18nContent));
    });
    root.querySelectorAll("[data-i18n-placeholder]").forEach(node => {
      node.setAttribute("placeholder", translate(node.dataset.i18nPlaceholder));
    });
    root.querySelectorAll("[data-i18n-alt]").forEach(node => {
      node.setAttribute("alt", translate(node.dataset.i18nAlt));
    });
    root.querySelectorAll("[data-i18n-title]").forEach(node => {
      node.setAttribute("title", translate(node.dataset.i18nTitle));
    });
    root.querySelectorAll("[data-i18n-aria-label]").forEach(node => {
      node.setAttribute("aria-label", translate(node.dataset.i18nAriaLabel));
    });
    const loaderNodes = root.matches?.("[data-i18n-loader-message]") ? [root, ...root.querySelectorAll("[data-i18n-loader-message]")] : [...root.querySelectorAll("[data-i18n-loader-message]")];
    loaderNodes.forEach(node => node.setAttribute("data-loader-message", translate(node.dataset.i18nLoaderMessage)));
    translateTextNodes(root);
    const attributeNodes = root.matches?.("[placeholder],[title],[aria-label]") ? [root, ...root.querySelectorAll("[placeholder],[title],[aria-label]")] : [...root.querySelectorAll("[placeholder],[title],[aria-label]")];
    attributeNodes.forEach(node => ["placeholder","title","aria-label"].forEach(name => {
      if (!node.hasAttribute(name)) return;
      const original = node.getAttribute(name);
      const translated = translateText(original);
      if (translated !== original) node.setAttribute(name, translated);
    }));
    document.documentElement.lang = current;
    document.documentElement.dir = current === "en" ? "ltr" : "rtl";
    document.documentElement.dataset.language = current;
    document.body?.classList.toggle("language-ltr", current === "en");
    document.body?.classList.toggle("language-rtl", current !== "en");
    if (root === document && !languageChangeEventDispatching) {
      languageChangeEventDispatching = true;
      try {
        document.dispatchEvent(new CustomEvent("workhours:language-changed", {detail:{language:current}}));
      } finally {
        languageChangeEventDispatching = false;
      }
    }
  }

  const languageLoadingCopy = {
    ar: String.fromCodePoint(0x62c,0x627,0x631,0x64d,0x20,0x62a,0x63a,0x64a,0x64a,0x631,0x20,0x644,0x63a,0x629,0x20,0x627,0x644,0x62a,0x637,0x628,0x64a,0x642,0x2026),
    ur: String.fromCodePoint(0x627,0x6cc,0x67e,0x20,0x6a9,0x6cc,0x20,0x632,0x628,0x627,0x646,0x20,0x62a,0x628,0x62f,0x6cc,0x644,0x20,0x6a9,0x6cc,0x20,0x62c,0x627,0x20,0x631,0x6c1,0x6cc,0x20,0x6c1,0x6d2,0x2026),
    en: "Changing app language\u2026"
  };

  function showLanguageLoader(language) {
    if (!document.body) return;
    let overlay = document.getElementById("whLanguageLoadingOverlay");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "whLanguageLoadingOverlay";
      overlay.className = "wh-language-loading-overlay";
      overlay.setAttribute("role", "status");
      overlay.setAttribute("aria-live", "polite");
      overlay.setAttribute("data-no-auto-i18n", "");
      overlay.innerHTML = '<div class="wh-language-loading-card"><div class="wh-language-loading-mark" aria-hidden="true"><svg viewBox="0 0 64 64" role="img"><defs><linearGradient id="whLanguageMarkAccent" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#65dcff"/><stop offset="1" stop-color="#2878c8"/></linearGradient></defs><path d="M5 16 14 47 24 28 34 47 43 16" fill="none" stroke="#f5fbff" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M43 16v31M59 16v31M43 31h16" fill="none" stroke="url(#whLanguageMarkAccent)" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/></svg><i></i></div><p class="wh-language-loading-text"></p></div>';
      document.body.appendChild(overlay);
    }
    languageLoaderShownAt = performance.now();
    overlay.lang = language;
    overlay.dir = language === "en" ? "ltr" : "rtl";
    overlay.querySelector(".wh-language-loading-text").textContent = languageLoadingCopy[language] || languageLoadingCopy.en;
    requestAnimationFrame(() => overlay.classList.add("is-visible"));
  }

  function hideLanguageLoader() {
    const overlay = document.getElementById("whLanguageLoadingOverlay");
    if (!overlay) return;
    overlay.classList.remove("is-visible");
    window.setTimeout(() => { if (overlay.isConnected && !overlay.classList.contains("is-visible")) overlay.remove(); }, 220);
  }

  async function setLanguage(language, options = {}) {
    if (!SUPPORTED.includes(language)) return false;
    if (languageChangeInProgress) return false;
    if (language === current) {
      try {
        if (window.WorkHoursAccount?.getOnboarding && window.WorkHoursAccount?.updateOnboarding && window.WorkHoursAccount?.getData?.()) {
          const existing = window.WorkHoursAccount.getOnboarding();
          if (existing.preferredLanguage !== language) await window.WorkHoursAccount.updateOnboarding({preferredLanguage:language});
        }
        try { localStorage.setItem(STORAGE_KEY, language); } catch (_) {}
        if (options.closeGate) {
          document.getElementById("whLanguageGate")?.remove();
          document.documentElement.classList.remove("language-choice-pending");
          document.dispatchEvent(new CustomEvent("workhours:language-selected",{detail:{language}}));
        }
        return true;
      } catch (error) {
        console.error("Work Hours language confirmation failed:", error);
        return false;
      }
    }
    languageChangeInProgress = true;
    showLanguageLoader(language);
    try {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const next = await loadLanguage(language);
      rebuildSourceLookup();
      if (window.WorkHoursAccount?.getOnboarding && window.WorkHoursAccount?.updateOnboarding && window.WorkHoursAccount?.getData?.()) {
        const existing = window.WorkHoursAccount.getOnboarding();
        if (existing.preferredLanguage !== language) await window.WorkHoursAccount.updateOnboarding({preferredLanguage:language});
      }
      current = language;
      dictionary = next;
      if (language === "ur") ensureUrduFont();
      // Local language is only a display cache; authenticated onboarding reads the cloud value.
      try { localStorage.setItem(STORAGE_KEY, language); } catch (_) {}
      if (document.body) applyTranslations();
      updateLanguageTrigger();
      if (options.closeGate) document.getElementById("whLanguageGate")?.remove();
      return true;
    } catch (error) {
      console.error("Work Hours language change failed:", error);
      return false;
    } finally {
      const remaining = Math.max(0, 420 - (performance.now() - languageLoaderShownAt));
      if (remaining) await new Promise(resolve => window.setTimeout(resolve, remaining));
      languageChangeInProgress = false;
      hideLanguageLoader();
    }
  }

  function updateLanguageTrigger() {
    const trigger = document.getElementById("whLanguageTrigger");
    if (trigger) {
      trigger.setAttribute("aria-label", translate("language.menu", "Change language"));
      trigger.title = translate("language.menu", "Change language");
      trigger.querySelector(".wh-language-current").textContent = languageName(current);
    }
    const menu = document.getElementById("whLanguageMenu");
    if (menu) menu.querySelectorAll("[data-language]").forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.language === current));
      const name = button.querySelector(".wh-language-option-name");
      if (name) name.textContent = languageName(button.dataset.language);
    });
  }

  function languageOptionsMarkup() {
    return SUPPORTED.map(code => '<button type="button" class="wh-language-option" data-language="' + code + '" aria-pressed="' + (code === current) + '"><span class="wh-language-option-name">' + escapeHtml(languageName(code)) + '</span><span class="wh-language-check" aria-hidden="true">&#10003;</span></button>').join("");
  }

  let urduFontRequested = false;
  function ensureUrduFont() {
    if (urduFontRequested || document.querySelector("link[data-wh-urdu-font]")) return;
    urduFontRequested = true;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "https://fonts.googleapis.com/css2?family=Noto+Nastaliq+Urdu:wght@400;500;600;700&display=swap";
    link.media = "print";
    link.onload = () => { link.media = "all"; };
    link.onerror = () => { urduFontRequested = false; link.remove(); };
    document.head.appendChild(link);
  }

  function injectStyles() {
    if (document.getElementById("whLanguageStyles")) return;
    const style = document.createElement("style");
    style.id = "whLanguageStyles";
    style.textContent = `
      html[lang="ur"] body,html[lang="ur"] button,html[lang="ur"] input,html[lang="ur"] select,html[lang="ur"] textarea{font-family:"Noto Nastaliq Urdu","Noto Naskh Arabic",Tahoma,sans-serif}
      html[lang="ur"] body{line-height:2}

      .wh-language-loading-overlay{position:fixed;inset:0;z-index:2147483646;display:grid;place-items:center;padding:24px;background:rgba(9,28,45,.34);backdrop-filter:blur(9px);-webkit-backdrop-filter:blur(9px);opacity:0;visibility:hidden;transition:opacity .18s ease,visibility .18s ease;font-family:system-ui,"Cairo",Tahoma,sans-serif}
      .wh-language-loading-overlay.is-visible{opacity:1;visibility:visible}
      .wh-language-loading-card{display:grid;justify-items:center;gap:20px;width:min(290px,calc(100vw - 56px));padding:28px 22px 25px;border:1px solid rgba(255,255,255,.82);border-radius:25px;background:linear-gradient(150deg,#fff,#f1f7fd);box-shadow:0 24px 70px rgba(8,31,54,.28),inset 0 1px #fff;text-align:center}
      .wh-language-loading-mark{position:relative;display:grid;place-items:center;width:64px;height:64px;border-radius:50%;background:linear-gradient(145deg,#173d5b,#0f2638);color:#fff;box-shadow:0 10px 25px rgba(15,38,56,.2),inset 0 1px rgba(255,255,255,.18)}
      .wh-language-loading-mark svg{display:block;width:40px;height:40px;overflow:visible;filter:drop-shadow(0 2px 3px rgba(0,0,0,.18))}
      .wh-language-loading-mark i{position:absolute;inset:-8px;border:3px solid rgba(40,120,200,.14);border-top-color:#2878c8;border-left-color:#35b8df;border-radius:50%;animation:wh-language-spin .85s linear infinite}
      .wh-language-loading-text{margin:0;color:#173b5c;font-size:14px;font-weight:800;line-height:1.9}
      @keyframes wh-language-spin{to{transform:rotate(360deg)}}
      @media(prefers-reduced-motion:reduce){.wh-language-loading-overlay{transition:none}.wh-language-loading-mark i{animation:none;border-top-color:#2878c8}}

      .wh-language-trigger{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-width:48px;height:44px;padding:0 11px;border:1px solid #d9e5f2;border-radius:14px;background:rgba(255,255,255,.94);color:#174b75;box-shadow:0 5px 16px rgba(20,55,90,.10),inset 0 1px rgba(255,255,255,.8);font:700 12px/1 system-ui,sans-serif;cursor:pointer;z-index:10020}
      .wh-language-trigger svg{width:20px;height:20px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
      .wh-language-trigger:hover{transform:translateY(-1px);box-shadow:0 8px 20px rgba(20,55,90,.15),inset 0 1px rgba(255,255,255,.8)}
      .wh-language-wrap{position:fixed;top:max(12px,env(safe-area-inset-top));inset-inline-end:12px;z-index:10020}
      .wh-language-menu{position:absolute;top:52px;inset-inline-end:0;width:205px;padding:7px;border:1px solid #dce7f3;border-radius:17px;background:#fff;box-shadow:0 18px 48px rgba(14,39,66,.20);display:none;direction:inherit}
      .wh-language-menu.is-open{display:block}
      .hero-actions{display:flex;align-items:center;gap:8px}
      .wh-language-wrap.wh-language-inline{position:relative;top:auto;inset:auto;display:inline-flex;flex:0 0 auto}
      .wh-language-inline .wh-language-trigger{height:40px;background:rgba(255,255,255,.18);border-color:rgba(255,255,255,.42);color:#fff;box-shadow:inset 0 1px rgba(255,255,255,.16)}
      .wh-language-inline .wh-language-menu{top:48px}
      .wh-language-option{display:flex;align-items:center;gap:10px;width:100%;padding:11px 10px;border:0;border-radius:11px;background:transparent;color:#20364d;text-align:start;font:600 14px/1.4 system-ui,sans-serif;cursor:pointer}
      .wh-language-option:hover,.wh-language-option[aria-pressed="true"]{background:#edf5ff}
      .wh-language-option-code{display:grid;place-items:center;width:34px;height:30px;border-radius:9px;background:#e5f0fb;color:#1c6097;font-size:11px;font-weight:800}
      .wh-language-check{margin-inline-start:auto;color:#16834b;opacity:0}.wh-language-option[aria-pressed="true"] .wh-language-check{opacity:1}
      .wh-language-gate{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:max(24px,env(safe-area-inset-top)) 20px max(24px,env(safe-area-inset-bottom));background:radial-gradient(ellipse at 12% 8%,#fff 0,transparent 34%),radial-gradient(ellipse at 90% 90%,#d8f4ed 0,transparent 36%),linear-gradient(145deg,#eaf2ff,#f8fbff 55%,#eaf7f3);font-family:system-ui,"Cairo",Tahoma,sans-serif}
      .wh-language-card{width:min(100%,460px);padding:clamp(25px,5vw,42px);border:1px solid rgba(255,255,255,.95);border-radius:28px;background:rgba(255,255,255,.90);box-shadow:0 24px 70px rgba(28,65,104,.17),inset 0 1px #fff;text-align:center}
      .wh-language-emblem{display:grid;place-items:center;width:72px;height:72px;margin:0 auto 18px;border-radius:23px;background:linear-gradient(145deg,#e7f2ff,#dff5ef);color:#17699b;box-shadow:inset 0 1px #fff,0 9px 24px rgba(24,89,133,.12)}
      .wh-language-emblem svg{width:38px;height:38px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
      .wh-language-card h1{margin:0 0 8px;color:#173b5c;font-size:clamp(22px,5vw,28px);font-weight:800;line-height:1.5}
      .wh-language-card p{margin:0 0 24px;color:#647b91;font-size:13px;line-height:1.8}
      .wh-language-choices{display:grid;gap:10px}
      .wh-language-choice{display:flex;align-items:center;gap:13px;width:100%;min-height:62px;padding:10px 15px;border:1px solid #dce7f2;border-radius:16px;background:#fff;color:#1c3e5b;text-align:start;cursor:pointer;box-shadow:inset 0 1px #fff;transition:border-color .18s,background .18s,transform .18s}
      .wh-language-choice:hover{border-color:#78a9d0;background:#f7fbff;transform:translateY(-1px)}
      .wh-language-choice[aria-pressed="true"]{border-color:#3986bd;background:#eff7ff;box-shadow:inset 0 0 0 1px #3986bd}
      .wh-language-choice-code{display:grid;place-items:center;flex:0 0 40px;height:40px;border-radius:12px;background:linear-gradient(145deg,#e7f2ff,#e2f5ee);color:#17699b;font-size:13px;font-weight:800}
      .wh-language-choice-name{flex:1;font-size:15px;font-weight:750}
      .wh-language-choice-check{color:#16834b;opacity:0}.wh-language-choice[aria-pressed="true"] .wh-language-choice-check{opacity:1}
      .wh-language-continue{width:100%;min-height:52px;margin-top:18px;border:0;border-radius:15px;background:linear-gradient(110deg,#287fc7,#1765ad);color:#fff;font:800 15px system-ui,sans-serif;box-shadow:0 10px 24px rgba(28,102,164,.24);cursor:pointer}
      html.language-choice-pending body>.app-shell{visibility:hidden!important}
      @media(prefers-reduced-motion:reduce){.wh-language-choice,.wh-language-trigger{transition:none}}
    `;
    document.head.appendChild(style);
  }

  function createLanguageGate() {
    const cloudLanguage = window.WorkHoursAccount?.getOnboarding?.().preferredLanguage;
    const initialLanguage = SUPPORTED.includes(cloudLanguage) ? cloudLanguage : getCachedLanguage();
    if (!document.body?.hasAttribute("data-language-first-run") || SUPPORTED.includes(initialLanguage)) return;
    const gate = document.createElement("section");
    gate.id = "whLanguageGate";
    gate.className = "wh-language-gate";
    gate.setAttribute("data-no-auto-i18n", "");
    gate.setAttribute("role","dialog");
    gate.setAttribute("aria-modal","true");
    gate.setAttribute("aria-labelledby","whLanguageTitle");
    gate.innerHTML = `
      <div class="wh-language-card">
        <div class="wh-language-emblem" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/></svg></div>
        <h1 id="whLanguageTitle" data-i18n="language.title"></h1>
        <p data-i18n="language.subtitle"></p>
        <div class="wh-language-choices">
          <button type="button" class="wh-language-choice" data-language="ar" aria-pressed="true"><span class="wh-language-choice-code">AR</span><span class="wh-language-choice-name" data-i18n="language.ar"></span><span class="wh-language-choice-check">&#10003;</span></button>
          <button type="button" class="wh-language-choice" data-language="ur" aria-pressed="false"><span class="wh-language-choice-code">UR</span><span class="wh-language-choice-name" data-i18n="language.ur"></span><span class="wh-language-choice-check">&#10003;</span></button>
          <button type="button" class="wh-language-choice" data-language="en" aria-pressed="false"><span class="wh-language-choice-code">EN</span><span class="wh-language-choice-name" data-i18n="language.en"></span><span class="wh-language-choice-check">&#10003;</span></button>
        </div>
        <button type="button" class="wh-language-continue" id="whLanguageContinue" data-i18n="language.continue"></button>
      </div>`;
    document.body.prepend(gate);
    let selected = "ar";
    gate.querySelectorAll("[data-language]").forEach(button => button.addEventListener("click", async () => {
      selected = button.dataset.language;
      gate.querySelectorAll("[data-language]").forEach(item => item.setAttribute("aria-pressed",String(item===button)));
      await setLanguage(selected);
      applyTranslations(gate);
    }));
    gate.querySelector("#whLanguageContinue").addEventListener("click", async () => {
      const button = gate.querySelector("#whLanguageContinue");
      button.disabled = true;
      try {
        if (await setLanguage(selected,{closeGate:true})) {
          document.documentElement.classList.remove("language-choice-pending");
          document.dispatchEvent(new CustomEvent("workhours:language-selected",{detail:{language:selected}}));
        } else button.disabled = false;
      } catch (error) {
        button.disabled = false;
        console.error("Could not save preferred language to cloud:", error);
      }
    });
    applyTranslations(gate);
    gate.querySelectorAll(".wh-language-choice[data-language]").forEach(button => {
      const name = button.querySelector(".wh-language-choice-name");
      if (name) name.textContent = languageName(button.dataset.language);
    });
  }

  function createLanguageTrigger() {
    if (document.body?.hasAttribute("data-language-first-run") || document.getElementById("whLanguageTrigger")) return;
    const wrap = document.createElement("div");
    wrap.className = "wh-language-wrap";
    wrap.setAttribute("data-no-auto-i18n", "");
    wrap.innerHTML = `
      <button type="button" id="whLanguageTrigger" class="wh-language-trigger" aria-haspopup="true" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/></svg><span class="wh-language-current"></span></button>
      <div class="wh-language-menu" id="whLanguageMenu" role="menu">${languageOptionsMarkup()}</div>`;
    const heroActions = document.querySelector(".hero-actions");
    if (heroActions) {
      wrap.classList.add("wh-language-inline");
      heroActions.insertBefore(wrap, heroActions.firstChild);
    } else {
      document.body.appendChild(wrap);
    }
    const trigger = wrap.querySelector("#whLanguageTrigger");
    const menu = wrap.querySelector("#whLanguageMenu");
    trigger.addEventListener("click", () => {
      const open = !menu.classList.contains("is-open");
      menu.classList.toggle("is-open",open);
      trigger.setAttribute("aria-expanded",String(open));
    });
    menu.querySelectorAll("[data-language]").forEach(button => button.addEventListener("click", async () => {
      const ok = await setLanguage(button.dataset.language);
      if (ok) {
        menu.classList.remove("is-open");
        trigger.setAttribute("aria-expanded","false");
      }
    }));
    document.addEventListener("click", event => {
      if (!wrap.contains(event.target)) {
        menu.classList.remove("is-open");
        trigger.setAttribute("aria-expanded","false");
      }
    });
    updateLanguageTrigger();
  }

  async function init() {
    injectStyles();
    current = "ar";
    if (window.WorkHoursAccount?.ready) {
      try {
        await window.WorkHoursAccount.ready;
        const cloudLanguage = window.WorkHoursAccount.getOnboarding?.().preferredLanguage;
        if (SUPPORTED.includes(cloudLanguage)) current = cloudLanguage; else current = getCachedLanguage() || "ar";
      } catch (error) { console.warn("Cloud language restore failed:", error); }
    } else {
      // Standalone public information pages have no account session; use the cached display language only there.
      current = getCachedLanguage() || "ar";
    }
    try { dictionary = await loadLanguage(current); }
    catch (error) { console.error("Work Hours default language unavailable:",error); dictionary = {}; }
    if (current === "ur") ensureUrduFont();
    // Keep Arabic as the source-text fallback and load the selected locale.
    // The third locale is fetched only if the user switches to it.
    if (current !== "ar") {
      try { await loadLanguage("ar"); }
      catch (error) { console.warn("Work Hours source locale unavailable:", error); }
    }
    rebuildSourceLookup();
    applyTranslations();
    createLanguageGate();
    if (!document.getElementById("whLanguageGate")) document.documentElement.classList.remove("language-choice-pending");
    createLanguageTrigger();
    if (window.MutationObserver && document.body) {
      // Batch inserted content once per frame. Avoid observing every text and
      // attribute mutation across the whole app, which caused repeated scans.
      const pendingNodes = new Set();
      let translationFrame = 0;
      const flushTranslations = () => {
        translationFrame = 0;
        const batch = [...pendingNodes];
        pendingNodes.clear();
        const batchSet = new Set(batch);
        batch.forEach(node => {
          let parent = node.parentElement;
          while (parent) {
            if (batchSet.has(parent)) return;
            parent = parent.parentElement;
          }
          if (node.nodeType === 1) {
            if (!node.closest("[data-no-auto-i18n]")) applyTranslations(node);
          } else if (node.nodeType === 3) {
            translateTextNode(node);
          }
        });
      };
      const observer = new MutationObserver(records => {
        records.forEach(record => {
          if (record.target.nodeType === 1 && record.target.closest("[data-no-auto-i18n]")) return;
          record.addedNodes.forEach(node => {
            if (node.nodeType === 1 || node.nodeType === 3) pendingNodes.add(node);
          });
        });
        if (pendingNodes.size && !translationFrame) translationFrame = requestAnimationFrame(flushTranslations);
      });
      observer.observe(document.body,{childList:true,subtree:true});
    }
    initialized = true;
    resolveReady(api);
  }

  const api = {ready,setLanguage,translate,translateText,applyTranslations,getLanguage:()=>current,getSupportedLanguages:()=>SUPPORTED.slice()};
  window.WorkHoursI18n = api;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded",init,{once:true});
  else init();
})();

[executed on device: DESKTOP-IJRTQEB (441f93a3-ed31-4727-8c77-caebf9d60306)]