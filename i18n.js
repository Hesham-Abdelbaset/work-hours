(() => {
  "use strict";
  const STORAGE_KEY = "work-hours-language-v1";
  const SCRIPT_BASE = new URL(".", document.currentScript?.src || location.href);
  const SUPPORTED = ["ar","ur","en"];
  const labels = {ar:"العربية",ur:"اردو",en:"English"};
  let dictionary = {};
  let sourceDictionary = {};
  let sourceLookup = new Map();
  let current = "ar";
  let initialized = false;
  let resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });

  const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
  }[char]));

  function getSavedLanguage() {
    try {
      const value = localStorage.getItem(STORAGE_KEY);
      return SUPPORTED.includes(value) ? value : "";
    } catch (_) { return ""; }
  }

  async function loadLanguage(language) {
    const response = await fetch(new URL("locales/" + language + ".json", SCRIPT_BASE), {cache:"no-cache"});
    if (!response.ok) throw new Error("Unable to load language: " + language);
    return response.json();
  }

  function translate(key, fallback) {
    return dictionary[key] ?? fallback ?? key;
  }

  function translateText(value) {
    const original = String(value ?? "");
    const key = sourceLookup.get(original.trim());
    return key ? translate(key, original) : original;
  }

  function translateTextNodes(root) {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(node => {
      const parent = node.parentElement;
      if (!parent || parent.closest("script,style,textarea,option[data-no-auto-i18n]")) return;
      const translated = translateText(node.nodeValue);
      if (translated !== node.nodeValue) {
        const leading = node.nodeValue.match(/^\\s*/)?.[0] || "";
        const trailing = node.nodeValue.match(/\\s*$/)?.[0] || "";
        node.nodeValue = leading + translated.trim() + trailing;
      }
    });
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
    if (root === document) document.dispatchEvent(new CustomEvent("workhours:language-changed", {detail:{language:current}}));
  }

  async function setLanguage(language, options = {}) {
    if (!SUPPORTED.includes(language)) return false;
    let next;
    try { next = await loadLanguage(language); }
    catch (error) { console.error("Work Hours language loading failed:", error); return false; }
    current = language;
    dictionary = next;
    try { localStorage.setItem(STORAGE_KEY, language); } catch (_) {}
    if (document.body) applyTranslations();
    updateLanguageTrigger();
    if (options.closeGate) document.getElementById("whLanguageGate")?.remove();
    return true;
  }

  function updateLanguageTrigger() {
    const trigger = document.getElementById("whLanguageTrigger");
    if (trigger) {
      trigger.setAttribute("aria-label", translate("language.menu", "Change language"));
      trigger.title = translate("language.menu", "Change language");
      trigger.querySelector(".wh-language-current").textContent = current.toUpperCase();
    }
    const menu = document.getElementById("whLanguageMenu");
    if (menu) menu.querySelectorAll("[data-language]").forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.language === current));
    });
  }

  function languageOptionsMarkup() {
    return SUPPORTED.map(code => '<button type="button" class="wh-language-option" data-language="' + code + '" aria-pressed="' + (code === current) + '"><span class="wh-language-option-code">' + code.toUpperCase() + '</span><span>' + escapeHtml(labels[code]) + '</span><span class="wh-language-check" aria-hidden="true">✓</span></button>').join("");
  }

  function injectStyles() {
    if (document.getElementById("whLanguageStyles")) return;
    const style = document.createElement("style");
    style.id = "whLanguageStyles";
    style.textContent = `
      @import url("https://fonts.googleapis.com/css2?family=Noto+Nastaliq+Urdu:wght@400;500;600;700&display=swap");
      html[lang="ur"] body,html[lang="ur"] button,html[lang="ur"] input,html[lang="ur"] select,html[lang="ur"] textarea{font-family:"Noto Nastaliq Urdu","Noto Naskh Arabic",Tahoma,sans-serif}
      html[lang="ur"] body{line-height:2}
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
    if (!document.body?.hasAttribute("data-language-first-run") || getSavedLanguage()) return;
    const gate = document.createElement("section");
    gate.id = "whLanguageGate";
    gate.className = "wh-language-gate";
    gate.setAttribute("role","dialog");
    gate.setAttribute("aria-modal","true");
    gate.setAttribute("aria-labelledby","whLanguageTitle");
    gate.innerHTML = `
      <div class="wh-language-card">
        <div class="wh-language-emblem" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/></svg></div>
        <h1 id="whLanguageTitle" data-i18n="language.title"></h1>
        <p data-i18n="language.subtitle"></p>
        <div class="wh-language-choices">
          <button type="button" class="wh-language-choice" data-language="ar" aria-pressed="true"><span class="wh-language-choice-code">ع</span><span class="wh-language-choice-name" data-i18n="language.ar"></span><span class="wh-language-choice-check">✓</span></button>
          <button type="button" class="wh-language-choice" data-language="ur" aria-pressed="false"><span class="wh-language-choice-code">اردو</span><span class="wh-language-choice-name" data-i18n="language.ur"></span><span class="wh-language-choice-check">✓</span></button>
          <button type="button" class="wh-language-choice" data-language="en" aria-pressed="false"><span class="wh-language-choice-code">EN</span><span class="wh-language-choice-name" data-i18n="language.en"></span><span class="wh-language-choice-check">✓</span></button>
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
      if (await setLanguage(selected,{closeGate:true})) {
        document.documentElement.classList.remove("language-choice-pending");
        document.dispatchEvent(new CustomEvent("workhours:language-selected",{detail:{language:selected}}));
      }
    });
    applyTranslations(gate);
  }

  function createLanguageTrigger() {
    if (document.body?.hasAttribute("data-language-first-run") || document.getElementById("whLanguageTrigger")) return;
    const wrap = document.createElement("div");
    wrap.className = "wh-language-wrap";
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
    const saved = getSavedLanguage();
    current = saved || "ar";
    try { dictionary = await loadLanguage(current); }
    catch (error) { console.error("Work Hours default language unavailable:",error); dictionary = {}; }
    try {
      // Keep a lookup for every supported language. Text nodes without an explicit
      // data-i18n key must be reversible when users switch languages repeatedly.
      sourceLookup = new Map();
      for (const language of SUPPORTED) {
        const source = language === current ? dictionary : await loadLanguage(language);
        for (const [key,value] of Object.entries(source)) {
          if (typeof value === "string" && value.trim()) sourceLookup.set(value.trim(),key);
        }
      }
    } catch (error) { console.error("Work Hours source language unavailable:",error); }
    applyTranslations();
    createLanguageGate();
    createLanguageTrigger();
    if (window.MutationObserver && document.body) {
      const observer = new MutationObserver(records => {
        records.forEach(record => {
          if (record.type === "characterData" && record.target.parentElement) {
            const translated = translateText(record.target.nodeValue);
            if (translated !== record.target.nodeValue) record.target.nodeValue = translated;
          } else if (record.type === "attributes" && record.target) {
            const name = record.attributeName;
            const original = record.target.getAttribute(name);
            const translated = translateText(original);
            if (translated !== original) record.target.setAttribute(name, translated);
          } else {
            record.addedNodes.forEach(node => {
              if (node.nodeType === 1) applyTranslations(node);
              else if (node.nodeType === 3 && node.parentElement) translateTextNodes(node.parentElement);
            });
          }
        });
      });
      observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:["placeholder","title","aria-label"]});
    }
    initialized = true;
    resolveReady(api);
  }

  const api = {ready,setLanguage,translate,translateText,applyTranslations,getLanguage:()=>current,getSupportedLanguages:()=>SUPPORTED.slice()};
  window.WorkHoursI18n = api;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded",init,{once:true});
  else init();
})();
