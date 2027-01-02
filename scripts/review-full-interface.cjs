// Browser review of the checked-in application, not the live service.
// Every request is intercepted; cloud, license and identity state are synthetic.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const report = process.env.NAV_REVIEW_DIR || path.join(root, 'navigation-review');
const origin = 'https://work-hours-review.invalid';
const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2','.woff':'font/woff','.webmanifest':'application/manifest+json'};
const tabs = ['home','history','account','settings','contact'];
const languages = ['ar','en','ur'];
const themes = ['classic','premium'];
const glyphError = /â[€“”€™œ]|ðŸ|(?:Ø|Ù|Û|Ú)[\u0080-\u00bf\u2010-\u203a]|\ufffd/;
fs.mkdirSync(report,{recursive:true});
let count = 0;

async function makePage(browser, language, theme, width, native, sample = true, options = {}) {
  const context = await browser.newContext({viewport:{width,height:options.height||844},deviceScaleFactor:options.scale||1,serviceWorkers:'block',reducedMotion:'reduce',timezoneId:'Asia/Dubai'});
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror',error=>errors.push(error.message));
  await context.addInitScript(({language,theme,native,sample})=>{
    const date = new Date();
    const month = date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0');
    const day = month+'-'+String(date.getDate()).padStart(2,'0');
    const days = new Date(date.getFullYear(),date.getMonth()+1,0).getDate();
    const salary = days * 8 * 20;
    const onboarding = {preferredLanguage:language,lastRoute:'home',introCompletedAt:1,initialSetupCompletedAt:2};
    let data = {onboarding:structuredClone(onboarding),settings:{workerName:'Review User',normalHours:8,overtimeMultiplier:2,currency:'AED',weeklyRestDays:[0],rateMode:'monthly',monthlyRates:{[month]:{salary,days,dailyHours:8,hourlyRate:20}},monthlyOvertimeSettlements:{},appearanceTheme:theme},records:sample?[{id:'review-sample',date:day,start:'08:00',end:'18:00',breakMinutes:60,netMinutes:540,regularMinutes:480,overtimeMinutes:60,overtimePay:40,rate:20,pay:200,overtimeMultiplier:2,carryOvertimeMinutes:0,payableOvertimeMinutes:60,rateMode:'monthly',rateMonth:month,monthlySalary:salary,notes:''}]:[]};
    // The previous work cycle contributes 3 carried hours at 20 × 2 = 120,
    // not three extra hours worked in the selected calendar month.
    const previousMonthDate=new Date(date.getFullYear(),date.getMonth()-1,25,12);
    const previousDay=previousMonthDate.getFullYear()+'-'+String(previousMonthDate.getMonth()+1).padStart(2,'0')+'-25';
    if(sample) data.records.push({id:'review-carry',date:previousDay,start:'08:00',end:'19:00',breakMinutes:0,netMinutes:660,regularMinutes:480,overtimeMinutes:180,overtimePay:0,rate:20,pay:160,overtimeMultiplier:2,carryOvertimeMinutes:180,payableOvertimeMinutes:0,rateMode:'monthly',rateMonth:previousDay.slice(0,7),notes:''});
    window.__reviewPreviousDay=previousDay;
    window.__reviewSnapshot=()=>structuredClone(data);
    window.__reviewRecordWrites=0;
    window.__reviewHaptics=0;
    window.__reviewAdSaves=0;
    window.__reviewNativePrints=0;
    window.__reviewBannerPayload=null;
    window.__reviewBannerRequests=[];
    window.__reviewBannerPrintWasHidden=false;
    window.__reviewWebPrints=0;
    window.print=()=>{window.__reviewWebPrints++;};
    window.__reviewFailNextRecordWrite=false;
    window.WorkHoursAccount={
      ready:Promise.resolve(true),
      getData:()=>structuredClone(data),
      getOnboarding:()=>structuredClone(onboarding),
      updateOnboarding:async patch=>{Object.assign(onboarding,patch);data.onboarding=structuredClone(onboarding);return structuredClone(onboarding);},
      saveData:async next=>{if(JSON.stringify(next.records)!==JSON.stringify(data.records)){window.__reviewRecordWrites++;await new Promise(resolve=>setTimeout(resolve,220));if(window.__reviewFailNextRecordWrite){window.__reviewFailNextRecordWrite=false;throw new Error('Simulated connection failure');}}data=structuredClone({...next,onboarding:next.onboarding||onboarding}); return true;}
    };
    window.WorkHoursLicense={canWrite:()=>true,getState:()=>'licensed'};
    window.Capacitor={isNativePlatform:()=>native,getPlatform:()=>native?'android':'web',Plugins:{WorkHoursFeedback:{saved:async()=>{window.__reviewHaptics++;return {performed:true};}},WorkHoursAds:{prepare:async()=>({required:false}),getPrivacyStatus:async()=>({required:false}),afterSave:async()=>{window.__reviewAdSaves++;return {shown:false};},syncHistoryBanner:async payload=>{window.__reviewBannerPayload=payload;window.__reviewBannerRequests.push(payload.placement);},hideHistoryBanner:async()=>{window.__reviewBannerPayload=null;},printReport:async()=>{window.__reviewBannerPrintWasHidden=window.__reviewBannerPayload===null;window.__reviewNativePrints++;return {started:true};}}}};
  },{language,theme,native,sample});
  await context.route('**/*',async route=>{
    const u = new URL(route.request().url());
    if(u.origin!==origin || route.request().method()!=='GET')return route.abort();
    const rel=decodeURIComponent(u.pathname).replace(/^\/+/,'')||'index.html';
    if(!/^(?:(?:icons|locales|fonts|images|assets)\/[\w./-]+|[\w.-]+\.(?:html|css|js|svg|png|jpg|jpeg|webp|json|webmanifest))$/.test(rel))return route.abort();
    const file=path.resolve(root,rel),ext=path.extname(file);
    if(!file.startsWith(root+path.sep)||!types[ext]||!fs.existsSync(file)||!fs.statSync(file).isFile())return route.abort();
    let body=fs.readFileSync(file);
    // Keep the original HTML, CSS and assets, but never run the real auth,
    // license, native bridge, install or backend scripts in this fixture.
    if(ext==='.html')body=body.toString('utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
    await route.fulfill({contentType:types[ext],body});
  });
  async function open(file) {
    await page.goto(origin+'/'+file,{waitUntil:'domcontentloaded'});
    await page.evaluate(({native,theme})=>{
      const html=document.documentElement;
      html.dataset.appTheme=theme;
      if(native)html.dataset.whNativeAndroid='true';
      html.classList.remove('account-checking','license-status-pending','language-choice-pending');
      document.getElementById('workHoursActivity')?.remove();
      document.getElementById('whStartupLoader')?.remove();
    },{native,theme});
    await page.addScriptTag({url:origin+'/onboarding-policy.js'});
    await page.addScriptTag({url:origin+'/i18n.js'});
    await page.evaluate(()=>window.WorkHoursI18n.ready);
    assert.equal(await page.evaluate(()=>window.WorkHoursI18n.getLanguage()),language);
    assert.equal(await page.locator('html').getAttribute('dir'),language==='en'?'ltr':'rtl');
    await page.evaluate(()=>document.fonts.ready);
    if(language==='ur') await verifyUrduFont(page);
  }
  return {context,page,errors,open};
}

// Chromium must actually use the packaged font; text-only Unicode checks
// cannot detect missing-glyph boxes from fonts without Urdu characters.
async function verifyUrduFont(page){
  const probeId='wh-urdu-glyph-probe';
  const sample='کےہھٹڑگچپژں';
  await page.evaluate(async({probeId,sample})=>{
    const font='Work Hours Urdu';
    for(const weight of [400,700]){
      const faces=await document.fonts.load(weight+' 20px "'+font+'"',sample);
      if(!faces.length||faces.some(face=>face.status!=='loaded'))throw new Error('Missing packaged Urdu font: '+weight);
    }
    if(!getComputedStyle(document.body).fontFamily.includes(font))throw new Error('Urdu font is not applied to the UI');
    const node=document.createElement('span');node.id=probeId;
    node.style.cssText='position:fixed;top:-100px;left:0;font-size:20px;line-height:2;pointer-events:none';
    node.textContent=sample;document.body.appendChild(node);
  },{probeId,sample});
  const cdp=await page.context().newCDPSession(page);
  try{
    await cdp.send('DOM.enable');await cdp.send('CSS.enable');
    const {root:{nodeId}}=await cdp.send('DOM.getDocument');
    const {nodeId:probe}=await cdp.send('DOM.querySelector',{nodeId,selector:'#'+probeId});
    for(const weight of [400,700]){
      await page.evaluate(({probeId,weight})=>{const node=document.getElementById(probeId);node.style.fontWeight=String(weight);node.getBoundingClientRect();},{probeId,weight});
      const {fonts}=await cdp.send('CSS.getPlatformFontsForNode',{nodeId:probe});
      assert(fonts.length>0 && fonts.every(font=>font.isCustomFont && /Noto\s*Sans\s*Arabic/i.test(font.familyName)), 'Urdu text requires bundled custom font: '+JSON.stringify(fonts));
    }
  }finally{await cdp.detach();await page.evaluate(probeId=>document.getElementById(probeId)?.remove(),probeId);}
}

async function settle(page){await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));}
async function verify(page, selector, label, errors, screenshot) {
  await settle(page);
  assert.equal(await page.locator(selector).isVisible(),true,label+' not visible');
  const detail=await page.locator(selector).evaluate(el=>({
    text:el.innerText, docWidth:document.documentElement.scrollWidth,
    viewport:innerWidth, box:el.getBoundingClientRect().toJSON()
  }));
  assert.ok(detail.text.trim(),label+' has no visible text');
  assert.ok(!glyphError.test(detail.text),label+' contains corrupt text');
  assert.ok(detail.docWidth<=detail.viewport+2,label+' horizontally overflows: '+detail.docWidth+' > '+detail.viewport);
  assert.ok(detail.box.x>=-2 && detail.box.right<=detail.viewport+2,label+' outside viewport');
  assert.deepEqual(errors,[],label+' page errors');
  if(screenshot)await page.screenshot({path:path.join(report,'full-'+label+'.png'),animations:'disabled',fullPage:true,timeout:15000});
  count++;
  console.log('PASS full interface: '+label);
}

// Store captures use synthetic records; no customer data or live advertising.
async function storeAssets(browser,dir){
  fs.mkdirSync(dir,{recursive:true});
  const assetLabels={ar:["سجّل ساعاتك","وتابع أجرك بسهولة","عربي"],en:["Track your work hours","Know your time and pay","English"],ur:["اپنے کام کے اوقات درج کریں","اپنی اجرت آسانی سے دیکھیں","اردو"]};
  for(const language of languages){
    const out=path.join(dir,language);fs.mkdirSync(out,{recursive:true});
    const {context,page,errors,open}=await makePage(browser,language,'classic',420,true,true,{height:840,scale:3});
    async function shot(selector,name){
      await settle(page);
      assert.equal(await page.locator(selector).first().isVisible(),true,name);
      assert.deepEqual(errors,[],name);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),name);
      const file=path.join(out,name+'.jpg');
      await page.screenshot({path:file,type:'jpeg',quality:96,animations:'disabled',fullPage:false});
      return file;
    }
    let home,history;
    try{
      await open('index.html');
      await page.evaluate(()=>{
        document.getElementById('accountGate').hidden=true;
        document.getElementById('accountProfileCard').hidden=false;
        document.getElementById('accountProfileName').textContent='Demo';
        document.getElementById('accountProfileEmail').textContent='demo@example.invalid';
        document.getElementById('accountProfileLicenseStatus').textContent='Active';
        document.getElementById('accountProfileLicenseSlot').append(document.getElementById('licensePanel'));
      });
      await page.addScriptTag({url:origin+'/work-hours-core.js'});
      await page.addScriptTag({url:origin+'/app.js'});
      await page.locator('.tab[data-tab="home"]').click();
      await page.evaluate(()=>document.getElementById('appScrollRegion').scrollTo(0,0));
      home=await shot('#home','01-calculator');
      await page.locator('.tab[data-tab="history"]').click();
      await page.evaluate(()=>document.getElementById('appScrollRegion').scrollTo(0,0));
      history=await shot('#history','02-monthly-report');
      await page.locator('#recordsList .daily-record-card').first().evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
      await shot('#recordsList .daily-record-card','03-day-details');
      await page.locator('.tab[data-tab="settings"]').click();
      await page.evaluate(()=>document.getElementById('appScrollRegion').scrollTo(0,0));
      await shot('#settings','04-settings');
    }finally{await context.close();}
    // Onboarding is genuine app UI, captured at the same store-compatible aspect.
    const intro=await makePage(browser,language,'classic',420,true,true,{height:840,scale:3});
    try{
      await intro.open('welcome.html');
      // Existing fixture initializes welcome slides with synthetic first-run state.
      await intro.page.evaluate(()=>{document.querySelectorAll('[data-slide]').forEach(el=>el.classList.toggle('active',Number(el.dataset.slide)===0));});
      await settle(intro.page);
      if(await intro.page.locator('.slide[data-slide="0"]').isVisible())await intro.page.screenshot({path:path.join(out,'05-welcome.jpg'),type:'jpeg',quality:96,animations:'disabled'});
    }finally{await intro.context.close();}
    // Feature graphic: actual app screen images in phone frames; no synthetic UI.
    const banner=await browser.newPage({viewport:{width:1024,height:500},deviceScaleFactor:1});
    try{
      const image=f=>'data:image/jpeg;base64,'+fs.readFileSync(f).toString('base64');
      const [title,subtitle]=assetLabels[language];
      const rtl=language!=='en';
      const embedUrdu=language==='ur'?fs.readFileSync(path.join(root,'fonts','urdu.css'),'utf8').replace(/url\("\.\/([^"]+\.woff2)"\)/g,(_,name)=>'url("data:font/woff2;base64,'+fs.readFileSync(path.join(root,'fonts',name)).toString('base64')+'")'):'';
      await banner.setContent(`<!doctype html><html lang="${language}" dir="${rtl?'rtl':'ltr'}"><meta charset="utf-8"><style>
        *{box-sizing:border-box}body{margin:0;font-family:Arial,"Noto Sans Arabic",sans-serif;color:#122b48;background:linear-gradient(125deg,#eef7ff,#d8ebfc);height:500px;width:1024px;overflow:hidden}
        main{height:100%;display:grid;grid-template-columns:43% 57%;align-items:center;padding:46px 47px;gap:10px}
        section{position:relative;z-index:2}small{font-size:25px;color:#2264ba;font-weight:700}h1{font-size:48px;line-height:1.22;margin:18px 0 10px}p{font-size:26px;line-height:1.35;color:#38596e;margin:0}
        .phones{direction:ltr;position:relative;height:410px}.phone{position:absolute;width:199px;height:398px;object-fit:cover;border:5px solid #213b5c;border-radius:22px;box-shadow:0 20px 38px #163b7040;top:5px;background:white}
        .front{left:119px;top:0;transform:rotate(-6deg);z-index:1}.back{left:295px;top:28px;transform:rotate(7deg)}
        [dir=rtl] main{grid-template-columns:43% 57%} [dir=rtl] .phones{transform:translateX(-35px)}
        [dir=rtl] .front{left:50px}[dir=rtl] .back{left:222px}
      ${embedUrdu}
      </style><main><section><small>Work Hours</small><h1>${title}</h1><p>${subtitle}</p></section><div class="phones"><img class="phone back" src="${image(history)}"><img class="phone front" src="${image(home)}"></div></main></html>`);
      await banner.evaluate(()=>document.fonts.ready);
      if(language==='ur')await verifyUrduFont(banner);
      await banner.screenshot({path:path.join(out,'feature-1024x500.jpg'),type:'jpeg',quality:95});
    }finally{await banner.close();}
  }
  const icon=await browser.newPage({viewport:{width:512,height:512}});
  try{
    // Original app artwork, square Play Store canvas. Google applies its own mask.
    let svg=fs.readFileSync(path.join(root,'icon.svg'),'utf8').replace('rx="15"','rx="0"');
    await icon.setContent('<style>body{margin:0}svg{display:block;width:512px;height:512px}</style>'+svg);
    await icon.screenshot({path:path.join(dir,'icon-512.png'),omitBackground:false});
  }finally{await icon.close();}
  fs.copyFileSync(path.join(root,'docs','play-store-listing.json'),path.join(dir,'play-store-listing.json'));
  fs.writeFileSync(path.join(dir,'README.txt'),'Work Hours store draft. Screenshots show synthetic records in the real interface; no user data, no live ads. Review all images before upload. Locales: ar/en/ur. Feature graphics are 1024×500; phone screenshots 1260×2520; icon 512×512.\n');
  console.log('Play Store assets generated: '+dir);
}

async function main() {
  const browser=await chromium.launch({headless:true,...(process.env.BROWSER_EXECUTABLE?{executablePath:process.env.BROWSER_EXECUTABLE}:{}),args:['--no-sandbox']});
  try {
    if(process.env.PLAY_STORE_DIR){await storeAssets(browser,process.env.PLAY_STORE_DIR);if(process.env.PLAY_STORE_ONLY==='true')return;}
    for(const language of languages)for(const theme of themes)for(const width of [320,390,768]){
      const native=width!==768;
      const {context,page,errors,open}=await makePage(browser,language,theme,width,native);
      try{
        await open('index.html');
        await page.evaluate(()=>{
          const gate=document.getElementById('accountGate');gate.hidden=true;
          document.getElementById('accountProfileCard').hidden=false;
          document.getElementById('accountProfileName').textContent='Review User';
          document.getElementById('accountProfileEmail').textContent='review@example.invalid';
          document.getElementById('accountProfileLicenseStatus').textContent='Active';
          document.getElementById('accountProfileLicenseSlot').append(document.getElementById('licensePanel'));
        });
        await page.addScriptTag({url:origin+'/work-hours-core.js'});
        await page.addScriptTag({url:origin+'/app.js'});
        for(const tab of tabs){
          if(tab==='contact'){
            await page.locator('.tab[data-tab="account"]').click();
            await page.locator('#accountContactButton').click();
          }else await page.locator('.tab[data-tab="'+tab+'"]').click();
          await page.evaluate(()=>document.getElementById('appScrollRegion').scrollTo(0,0));
          assert.equal(await page.locator('.tab[aria-current="page"]').count(),1);
          assert.equal(await page.locator('.app-tabs .tab').count(),4,'exactly four dock destinations');
          assert.equal(await page.locator('.tab[aria-current="page"]').getAttribute('data-tab'),tab==='contact'?'account':tab);
          assert.equal(await page.locator('.page.active').getAttribute('id'),tab);
          assert.equal(await page.locator('#home .wh-ad-banner').count(),0,'calculator remains ad-free');
          if(tab==='history'){
            if(!native)assert.equal(await page.evaluate(()=>window.__reviewBannerRequests.length),0,'web must not request Android banners');
            const reserved=page.locator('#history > .wh-ad-banner[data-ad-state="reserved"]');
            assert.equal(await reserved.count(),3,'three non-interactive reserved History banners');
            const banners=await reserved.evaluateAll(els=>els.map(el=>({id:el.dataset.adPlacement,position:getComputedStyle(el).position,rect:el.getBoundingClientRect().toJSON(),interactive:el.querySelectorAll('a,button,iframe').length,viewport:innerWidth})));
            assert.deepEqual(banners.map(b=>b.id),['history-summary','history-weekly','history-records']);
            assert(banners.every(b=>b.position==='static'&&b.rect.width>0&&b.rect.height>=60&&b.rect.left>=-1&&b.rect.right<=b.viewport+1&&!b.interactive),'reserved banners must fit within document flow');
            assert(banners.every((b,i)=>i===0||b.rect.top>=banners[i-1].rect.bottom),'banners must not overlap');
            await page.emulateMedia({media:'print'});
            assert.equal(await reserved.first().isVisible(),false,'reserved banners do not appear on printed reports');
            await page.emulateMedia({media:'screen'});
          }

          assert.equal(await page.locator('html').getAttribute('data-app-theme'),theme);
          if(tab==='home'){
            assert.equal(await page.locator('#notes').isVisible(),false);
            const hero=await page.locator('header.hero').boundingBox(), dock=await page.locator('.app-tabs').boundingBox(), activeIcon=await page.locator('.tab.active .nav-icon').boundingBox();
            assert(hero&&hero.height<=100,'compact app header: '+JSON.stringify({hero,language,theme,width}));
            assert(dock&&dock.height<=68&&Math.abs(dock.x)<1&&Math.abs(dock.width-width)<1&&activeIcon&&activeIcon.height<=44&&activeIcon.y>=dock.y,'edge-to-edge navigation geometry');
            assert.equal(await page.locator('#calcCloudInfo .calc-cloud-popover').isVisible(),false);
            const info=await page.locator('#calcCloudInfo summary').boundingBox(),heading=await page.locator('.calculator-heading h2').boundingBox();
            assert(info&&heading,'calculator heading and information button exist');
            const headingBox=await page.locator('#home .calculator-heading').boundingBox();
            const topGap=headingBox.y-(hero.y+hero.height);
            assert(topGap>=5&&topGap<=10,'calculator must not waste vertical space above the title: '+JSON.stringify({topGap,language,theme,width}));
            assert.equal(await page.locator('#home').evaluate(el=>getComputedStyle(el).paddingTop),'4px');
            assert.equal(info.height,44,'retain the accessible information touch target');
            if(native&&language==='ar'&&theme==='classic'&&width===390){
              await page.setViewportSize({width:390,height:810});
              await page.evaluate(()=>document.getElementById('appScrollRegion').scrollTo(0,0));
              await settle(page);
              const summaryBox=await page.locator('#home .mini-summary').boundingBox(),navBox=await page.locator('.app-tabs').boundingBox();
              assert(summaryBox&&navBox&&summaryBox.y+summaryBox.height<=navBox.y+1,'monthly summary must be fully visible above navigation at 390x810: '+JSON.stringify({summaryBox,navBox}));
              await page.setViewportSize({width:390,height:844});
              await settle(page);
            }
            const gap=language==='en'?info.x-(heading.x+heading.width):heading.x-(info.x+info.width);
            assert(gap>=-1&&gap<=6,'information icon must sit beside title '+language+' '+width+' gap='+gap);
            assert.equal(await page.locator('#home .field-outline-icon[data-pictogram] image').count(),4,'all calculator fields have illustrated pictograms');
            assert.equal(await page.locator('#home .time-card-status-icon[data-pictogram] image').count(),2);
            assert.equal(await page.locator('#home .mini-summary-icon[data-pictogram] image').count(),3);
            assert.equal(await page.locator('.app-tabs .nav-icon[data-pictogram] image').count(),4);
            assert.equal(await page.locator('#calculateBtn [data-pictogram="calculator"] image').count(),1);
            assert(await page.evaluate(async()=>{const img=new Image();img.src='./icons/work-hours-pictograms-v252.png';try{await img.decode();return img.naturalWidth===1254&&img.naturalHeight===1254;}catch{return false;}}),'illustrated sprite must load and decode');
            if(language==='ar'){
              assert.equal(await page.locator('[data-i18n="summary.days"]').innerText(),'الأيام المسجلة');
              assert.equal(await page.locator('[data-i18n="summary.hours"]').innerText(),'إجمالي الساعات');
            }
            const globe=await page.locator('#whLanguageTrigger').boundingBox();
            assert(globe&&globe.width>=43&&globe.width<=45&&globe.height>=43,'globe-only language button preserves touch target '+JSON.stringify(globe));
            assert.equal(await page.locator('#whLanguageTrigger .wh-language-current').isVisible(),false);
            assert((await page.locator('#whLanguageTrigger').getAttribute('aria-label'))?.trim(),'globe accessible name');
            await page.locator('#whLanguageTrigger').click();
            assert.equal(await page.locator('#whLanguageMenu').isVisible(),true);
            assert.equal(await page.locator('#whLanguageMenu [data-language]').count(),3);
            assert.equal(await page.locator('#whLanguageMenu [data-language][aria-pressed="true"]').getAttribute('data-language'),language);
            await page.locator('#whLanguageTrigger').click();
            assert.equal(await page.locator('#whLanguageMenu').isVisible(),false);
            await page.locator('#calcCloudInfo summary').click();
            assert.equal(await page.locator('#calcCloudInfo .calc-cloud-popover').isVisible(),true);
            const tip=await page.locator('#calcCloudInfo .calc-cloud-popover').boundingBox();assert(tip&&tip.x>=-1&&tip.x+tip.width<=width+1,'information popup stays within viewport');
            assert.ok((await page.locator('#calcCloudInfo .calc-cloud-popover').innerText()).trim().length>20);
            await page.locator('#calcCloudInfo summary').click();
            assert.equal(await page.locator('#calcCloudInfo .calc-cloud-popover').isVisible(),false);
            const mini=await page.locator('.mini-summary').boundingBox(), footer=await page.locator('.app-legal-footer').boundingBox();
            assert(mini,'monthly summary must be visible');
            if(native){
              assert.equal(footer,null,'native footer must not occupy scroll space');
              assert(parseFloat(await page.locator('#appScrollRegion').evaluate(el=>getComputedStyle(el).paddingBottom))<=12,'no artificial native footer space');
            }else assert(footer&&footer.y-(mini.y+mini.height)>=-1&&footer.y-(mini.y+mini.height)<=24,'no artificial blank space before footer: '+JSON.stringify({mini,footer}));
            assert.equal(await page.locator('#startTimeDigits').innerText(),'08:00');
            assert.equal(await page.locator('#endTimeDigits').innerText(),'05:00');
            assert.equal(await page.locator('#endTimePeriod').getAttribute('data-i18n'),'runtime.time.pm');
            const date=await page.locator('.calc-date-row').boundingBox(), rate=await page.locator('#rateSettingsToggle').boundingBox(), start=await page.locator('.calc-clock-in').boundingBox(), end=await page.locator('.calc-clock-out').boundingBox(), rest=await page.locator('.calc-break-row').boundingBox();
            assert(date&&rate&&start&&end&&rest);
            assert(date.y<rate.y&&rate.y<start.y&&Math.abs(start.y-end.y)<2&&rest.y>start.y,'calculator entry order');
            assert(Math.abs(start.width-end.width)<2&&start.width>100,'balanced time cards');
            assert(date.height>=44&&date.height<=58&&rest.height>=44&&rest.height<=58,'compact date and break rows');
            assert(start.height>=136&&start.height<=190&&Math.abs(start.height-end.height)<=2,'large balanced time cards: '+JSON.stringify({start:start.height,end:end.height,language,width}));
            for(const selector of ['#startTime','#endTime','#workDate','#breakMinutes','#calculateBtn']){
              const hit=await page.locator(selector).boundingBox();
              assert(hit&&hit.height>=42&&hit.width>=44,'accessible control target '+selector);
            }
            const startDigits=await page.locator('#startTimeDigits').boundingBox(), startPeriod=await page.locator('#startTimePeriod').boundingBox();
            assert(startDigits&&startPeriod&&startPeriod.y>=startDigits.y+startDigits.height-1&&Math.abs(startDigits.x+startDigits.width/2-(start.x+start.width/2))<=2&&Math.abs(startPeriod.x+startPeriod.width/2-(start.x+start.width/2))<=2,'time and period centered inside large card');
            for(const [clock,expected] of [['in',theme==='premium'?'rgb(24, 68, 55)':'rgb(238, 249, 244)'],['out',theme==='premium'?'rgb(62, 53, 39)':'rgb(255, 247, 232)']]){
              const g=await page.locator('.calc-clock-'+clock).evaluate(card=>{
                const box=e=>e.getBoundingClientRect().toJSON(),edit=card.querySelector('.time-card-edit'),icon=card.querySelector('.time-card-status-icon'),period=card.querySelector('.time-card-period'),input=card.querySelector('input');
                return {card:box(card),edit:box(edit),icon:box(icon),period:box(period),input:box(input),bg:getComputedStyle(card).backgroundColor};
              });
              assert.equal(g.bg,expected,'clock card reference color '+clock);
              assert(Math.abs(g.icon.x+g.icon.width/2-(g.card.x+g.card.width/2))<1,'clock icon centered '+clock);
              assert(g.edit.right<g.card.right&&g.edit.bottom<g.card.bottom&&g.card.right-g.edit.right<=14&&g.card.bottom-g.edit.bottom<=14,'pencil in bottom-right corner '+clock);
              assert(g.edit.x>=g.period.right||g.edit.y>=g.period.bottom||g.edit.bottom<=g.period.y,'pencil overlaps period '+clock);
              assert(g.input.width>=g.card.width-3&&g.input.height>=g.card.height-3,'entire clock card must remain clickable '+clock);
            }
            const rateValue=await page.locator('.rate-settings-value').boundingBox(), dateValue=await page.locator('.fixed-date-field').boundingBox(), restValue=await page.locator('.calc-break-row .break-duration-control').boundingBox(), rateLabel=await page.locator('#rateSettingsToggle>.label-with-icon').boundingBox();
            assert(rateValue&&dateValue&&restValue&&rateLabel,'rate and field alignment boxes');
            // Long translated labels may wrap on narrow screens; keep the control aligned without clipping.
            const extraHeight=language==='ur'?20:2;
            assert(rate.height>=date.height-2&&rate.height<=date.height+extraHeight&&rate.height>=rest.height-2&&rate.height<=rest.height+extraHeight,'consistent row heights: '+language+' '+width+' '+JSON.stringify({date:date.height,rate:rate.height,rest:rest.height}));
            assert(Math.abs(rateValue.x-dateValue.x)<=2&&Math.abs(rateValue.width-dateValue.width)<=2&&Math.abs(rateValue.x-restValue.x)<=2,'aligned rate, date and rest fields');
            assert(language==='en'?rateLabel.x<rateValue.x:rateValue.x<rateLabel.x,'rate follows reading direction');
            for(const selector of ['#home .fixed-date-field','#home .rate-settings-value','#home .break-duration-control']){
              const look=await page.locator(selector).evaluate(el=>{const s=getComputedStyle(el);return {background:s.backgroundColor,border:s.borderTopWidth,shadow:s.boxShadow};});
              assert.deepEqual(look,{background:'rgba(0, 0, 0, 0)',border:'0px',shadow:'none'},'no nested field box '+selector);
            }
            assert.equal(await page.locator('#rateSettingsSummary').getAttribute('data-rate-missing'),'false');
            assert.equal(await page.locator('#rateSettingsSummary').evaluate(el=>getComputedStyle(el).color),theme==='premium'?'rgb(139, 226, 190)':'rgb(7, 139, 115)');
            assert.match(await page.locator('#rateSettingsSummary').innerText(),/20\.00/);
            await page.locator('#rateSettingsToggle').click();
            assert.equal(await page.locator('#monthlyRateGroup').isVisible(),true);
            await page.locator('#rateSettingsToggle').click();
            assert.equal(await page.locator('#monthlyRateGroup').isVisible(),false);
            await page.locator('#calculateBtn').click();
            await page.locator('#result').waitFor({state:'visible'});
            await page.waitForFunction(()=>!document.getElementById('calculateBtn').disabled);
            const cards=await page.locator('#result').evaluate(el=>{
              const box=s=>el.querySelector(s).getBoundingClientRect().toJSON();
              const overtime=el.querySelector('.calc-overtime-card');
              return {pay:box('.calc-pay-card'),icon:box('.calc-pay-icon'),copy:box('.calc-pay-copy'),regular:box('.calc-regular-card'),overtime:box('.calc-overtime-card'),svg:el.querySelectorAll('.calc-result-icon').length,state:overtime.dataset.overtimeState,value:el.querySelector('#overtimeHours').textContent,bg:getComputedStyle(overtime).backgroundColor};
            });
            assert(cards.pay.height<=(language==='ur'?108:90),'compact horizontal pay card '+language+' '+width+' '+JSON.stringify(cards.pay));
            assert(language==='en'?cards.icon.right<=cards.copy.x+1:cards.icon.x>=cards.copy.right-1,'pay icon follows direction');
            assert(Math.abs(cards.regular.width-cards.overtime.width)<2&&Math.abs(cards.regular.height-cards.overtime.height)<2,'balanced result cards');
            assert.equal(cards.svg,4,'all result cards share line icons');
            assert.equal(cards.state,cards.value==='0:00'?'empty':'positive','overtime indicator matches computed duration');
            if(cards.state==='empty')assert.equal(cards.bg,theme==='premium'?'rgb(38, 61, 80)':'rgb(244, 245, 247)','zero overtime neutral');
            await verify(page,'#result',language+'-'+theme+'-'+width+'-result',errors,width===390);
            await page.evaluate(()=>{document.getElementById('result').classList.add('hidden');document.getElementById('appScrollRegion').scrollTop=0;});
          }
          if(tab==='history'){
            assert.equal(await page.locator('#totalPay').innerText(),'320.00');
            assert.equal(await page.locator('#historyPayBreakdown').isVisible(),true);
            assert.equal(await page.locator('#history .hr-pay #historyPayBreakdown').count(),1,'two money components are nested inside total pay');
            assert.equal(await page.locator('#historyCarrySummary, #historyCarryHours, #historyCarryLabel').count(),0,'remove standalone carry-hours card completely');
            assert.equal(await page.locator('#historyCarryPay').innerText(),'120.00');
            assert.equal(await page.locator('#historyPeriodPay').innerText(),'200.00');
            assert.equal(await page.locator('#historyPeriodPayLabel').getAttribute('data-i18n'),'history.summary.currentMonthPay');
            assert.equal(await page.locator('#historyPayBreakdown .hr-pay-plus').innerText(),'+');
            const summaryLayout=await page.locator('#history .history-reference-grid').evaluate(grid=>{
              const rect=s=>grid.querySelector(s).getBoundingClientRect().toJSON();
              return {order:Array.from(grid.children).map(el=>el.classList.contains('hr-pay')?'pay':el.classList.contains('hr-hours')?'hours':el.classList.contains('hr-regular')?'regular':el.classList.contains('hr-overtime')?'overtime':'days'),pay:rect('.hr-pay'),main:rect('.hr-pay-main'),breakdown:rect('.hr-pay-breakdown'),carry:rect('#historyCarryPay'),current:rect('#historyPeriodPay'),hours:rect('.hr-hours'),regular:rect('.hr-regular'),overtime:rect('.hr-overtime'),days:rect('.hr-days')};
            });
            assert.deepEqual(summaryLayout.order,['pay','hours','regular','overtime','days'],'completed days remain last and pay explanation is integrated');
            const l=summaryLayout;
            assert(l.main.bottom<=l.breakdown.top+1&&l.breakdown.bottom<=l.pay.bottom+1&&l.pay.bottom<=l.hours.top+1&&l.hours.bottom<=l.regular.top+1&&Math.abs(l.regular.top-l.overtime.top)<=1&&Math.max(l.regular.bottom,l.overtime.bottom)<=l.days.top+1,'integrated pay breakdown does not overlap other cards: '+JSON.stringify(l));
            assert([l.carry,l.current].every(r=>r.left>=l.breakdown.left-1&&r.right<=l.breakdown.right+1),'both amounts fit within the new row');
            await verify(page,'#historyPayBreakdown',language+'-'+theme+'-'+width+'-pay-breakdown',errors,false);
            const dailyCard=page.locator('#recordsList .daily-record-card').filter({has:page.locator('[data-edit="review-sample"]')}).first();
            assert.equal(await dailyCard.count(),1,'saved record uses the new daily card');
            const details=await dailyCard.evaluate(card=>{
              const rect=s=>card.querySelector(s).getBoundingClientRect().toJSON();
              const r=card.getBoundingClientRect().toJSON();
              return {card:r,header:rect('.dr-header'),pay:rect('.dr-pay'),period:rect('.dr-period'),periodLabel:rect('.dr-period .dr-section-title'),time:rect('.dr-time'),arrow:rect('.dr-time-arrow'),start:rect('.dr-time bdi:first-child'),end:rect('.dr-time bdi:last-child'),summary:rect('.dr-summary'),summaryHeading:rect('.dr-summary-heading'),summaryLabel:rect('.dr-summary-heading .dr-section-title'),total:rect('.dr-summary-total'),regular:rect('.dr-line-regular'),regularHours:rect('.dr-line-regular .dr-line-hours'),regularRate:rect('.dr-line-regular .dr-line-rate'),overtime:rect('.dr-line-overtime'),otHours:rect('.dr-line-overtime .dr-line-hours'),otRate:rect('.dr-line-overtime .dr-line-rate'),factor:rect('.dr-line-factor'),edit:rect('.dr-edit'),price:rect('.dr-rate'),del:rect('.dr-delete'),overflow:[...card.querySelectorAll('.dr-pay,.dr-action,.dr-time,.dr-period .dr-section-title,.dr-summary-heading,.dr-summary-heading .dr-section-title,.dr-summary-total,.dr-summary-line,.dr-line-hours,.dr-line-rate,.dr-line-caption')].filter(e=>e.clientWidth>0&&e.scrollWidth>e.clientWidth+3).map(e=>[e.className,e.scrollWidth,e.clientWidth])};
            });
            const d=details;
            assert(d.periodLabel.top<d.time.bottom&&d.time.top<d.periodLabel.bottom,'Work period title and times share the same horizontal row');
            assert(language==='en'?d.periodLabel.right<=d.time.left+1:d.time.right<=d.periodLabel.left+1,'localized title and times align to opposite sides '+JSON.stringify(d));
            assert(language==='en'?d.start.right<=d.arrow.left+1&&d.arrow.right<=d.end.left+1:d.end.right<=d.arrow.left+1&&d.arrow.right<=d.start.left+1,'arrow separates start/end in reading order');
            assert.equal(await dailyCard.locator('.dr-net-chip').count(),0,'duplicated work/break chip removed');
            assert([d.periodLabel,d.time].every(r=>r.left>=d.period.left-1&&r.right<=d.period.right+1),'work period row fits within card '+JSON.stringify(d));
            assert(d.header.bottom<=d.pay.top+1&&d.pay.bottom<=d.period.top+1&&d.period.bottom<=d.summary.top+1&&d.summaryHeading.bottom<=d.regular.top+1&&d.regular.bottom<=d.overtime.top+1&&d.overtime.bottom<=d.factor.top+1&&d.factor.bottom<=d.edit.top+1&&Math.abs(d.edit.top-d.price.top)<=1&&Math.max(d.edit.bottom,d.price.bottom)<=d.del.top+1,'Summary has ordered flat lines and no overlapping elements '+JSON.stringify(d));
            assert(language==='en'?d.summaryLabel.right<=d.total.left+1:d.total.right<=d.summaryLabel.left+1,'summary title and total hours align to opposite sides');
            assert(d.summaryLabel.top<d.total.bottom&&d.total.top<d.summaryLabel.bottom,'summary title and hours share a row');
            assert(language==='en'?d.regularHours.right<=d.regularRate.left+1&&d.otHours.right<=d.otRate.left+1:d.regularRate.right<=d.regularHours.left+1&&d.otRate.right<=d.otHours.left+1,'hours and rate align in reading order');
            assert([d.pay,d.period,d.summary,d.regular,d.overtime,d.factor,d.edit,d.price,d.del].every(r=>r.left>=d.card.left-1&&r.right<=d.card.right+1),'Daily card elements fit inside card '+JSON.stringify(d));
            assert([d.edit,d.price,d.del].every(r=>r.height>=43),'Daily actions remain touch-sized');
            assert((await dailyCard.locator('.dr-summary-total').innerText()).includes('9'),'summary header uses actual net hours');
            assert((await dailyCard.locator('.dr-line-overtime .dr-line-rate strong').innerText()).includes('40.00'),'overtime hourly rate uses the saved multiplier');
            assert((await dailyCard.locator('.dr-line-factor').innerText()).includes('×2'),'multiplier is its own line');
            assert.equal(await dailyCard.locator('.dr-grid,.dr-metric,.dr-ot-money-grid,.dr-overtime').count(),0,'all boxes inside the summary are removed');
            assert.equal(d.overflow.length,0,'Daily card values/labels must not clip '+JSON.stringify(d.overflow));
            assert((await dailyCard.locator('.dr-pay-amount').first().innerText()).includes('200.00'),'Saved daily pay is shown without recalculation');
            if(width===390)await dailyCard.screenshot({path:path.join(report,'daily-'+language+'-'+theme+'.png'),animations:'disabled'});

            assert.equal(await page.locator('#totalHours').innerText(),'12:00','8 regular + 1 payable overtime + 3 carried');
            assert.equal(await page.locator('#historyRegularHours').innerText(),'8:00');
            assert.equal(await page.locator('#historyOvertimeHours').innerText(),'1:00');
            const breakdown=await page.locator('#historyHoursBreakdown').innerText();
            assert(breakdown.includes('8:00')&&breakdown.includes('1:00')&&breakdown.includes('3:00'),'all three credited hour components must be shown');
            const summaryWidth=await page.locator('#history .hr-hours').evaluate(el=>({width:el.clientWidth,scrollWidth:el.scrollWidth}));
            assert(summaryWidth.scrollWidth<=summaryWidth.width+1,'long translated breakdown must fit the hours card');
            assert.equal(await page.locator('#totalDays').innerText(),'1');
            assert.equal(await page.locator('#history [data-i18n="history.summary.completed"]').count(),1);
            assert.equal(await page.locator('#history .history-reference-panel [data-pictogram] image').count(),5,'history summary uses the illustrated icon set');
            assert.equal(await page.locator('#history .history-outline-icon').count(),5);
          }
          if(tab==='account'){
            assert.equal(await page.locator('#accountDeleteButton').isVisible(),true);
            assert.equal(await page.locator('#accountHelpPanel').isVisible(),true,'contact in account on web and Android');
            assert.equal(await page.locator('#accountContactButton').isVisible(),true);
            assert.equal(await page.locator('#accountHelpPanel a:not(#accountContactButton):visible').count(),native?6:0,'native legal links are retained and web links remain in footer');
            const legalLinks=await page.locator('#accountHelpPanel a').evaluateAll(links=>links.map(a=>({href:a.getAttribute('href'),label:a.textContent.trim()})));
            assert.equal(legalLinks.length,7);
            assert.deepEqual(legalLinks.map(a=>a.href),['/contact/index.html','/guide/index.html','/privacy/index.html','/terms/index.html','/about/index.html','/cookies/index.html','/faq/index.html']);
            for(const link of legalLinks){assert(link.label&&!glyphError.test(link.label),'localized legal link missing');assert(fs.existsSync(path.join(root,link.href.slice(1))),'Android bundled legal file missing '+link.href);}
            assert.equal(await page.locator('.app-legal-footer').isVisible(),!native,'web footer must be retained');
          }
          const motion=await page.evaluate(()=>{
            const region=document.getElementById('appScrollRegion'),dock=document.querySelector('.app-tabs');
            const before=dock.getBoundingClientRect().toJSON(),offset=region.scrollTop;
            region.scrollTo(100,region.scrollHeight);window.scrollTo(100,100);
            const after=dock.getBoundingClientRect().toJSON(),positive=region.scrollLeft;
            region.scrollTo(-100,region.scrollTop);const negative=region.scrollLeft;
            const root=[scrollX,scrollY,document.body.scrollLeft,document.body.scrollTop];
            region.scrollTo(0,offset);
            return {before,after,positive,negative,root,bodyDock:dock.parentElement===document.body};
          });
          assert(motion.bodyDock,'dock must be outside scroller');
          assert.deepEqual(motion.before,motion.after,'dock must remain fixed while content scrolls: '+tab);
          assert.deepEqual([motion.positive,motion.negative,...motion.root],[0,0,0,0,0,0],'page and viewport must not move sideways: '+tab);
          await verify(page,'#'+tab,language+'-'+theme+'-'+width+'-'+tab,errors,width===390);
          if(tab==='contact'){
            assert.equal(await page.locator('#contact .contact-link[href^="mailto:"]').count(),1,'original email contact kept');
            assert.equal(await page.locator('#contact .contact-link[href^="https://wa.me/"]').count(),1,'original WhatsApp kept');
            assert.equal(await page.evaluate(()=>window.WorkHoursAccount.getOnboarding().lastRoute),'account','contact is an account subpage');
            await page.locator('#contactReturnButton').click();
            assert.equal(await page.locator('.page.active').getAttribute('id'),'account','contact back returns to Account');
          }
        }
      } finally {await context.close();}
    }

    // Real calculation and save handlers, with the same core as the APK.
    const calc=await makePage(browser,'ar','classic',390,true,false);
    try{
      await calc.open('index.html');
      await calc.page.evaluate(()=>{document.getElementById('accountGate').hidden=true;});
      await calc.page.addScriptTag({url:origin+'/work-hours-core.js'});
      await calc.page.addScriptTag({url:origin+'/app.js'});
      await calc.page.setViewportSize({width:390,height:640});
      await calc.page.locator('#startTime').scrollIntoViewIfNeeded();
      const pickerBefore=await calc.page.evaluate(()=>({top:document.getElementById('appScrollRegion').scrollTop,dock:document.querySelector('.app-tabs').getBoundingClientRect().toJSON()}));
      await calc.page.locator('#startTime').click();
      assert.equal(await calc.page.locator('.time-wheel-overlay').isVisible(),true);
      assert.equal(await calc.page.locator('#appScrollRegion').getAttribute('data-scroll-locked'),'true');
      await calc.page.locator('.time-wheel-cancel').click();
      const pickerAfter=await calc.page.evaluate(()=>({top:document.getElementById('appScrollRegion').scrollTop,dock:document.querySelector('.app-tabs').getBoundingClientRect().toJSON()}));
      assert.deepEqual(pickerAfter,pickerBefore,'time picker must not shift dock or scroll position');
      assert.equal(await calc.page.locator('#appScrollRegion').getAttribute('data-scroll-locked'),null);
      await calc.page.setViewportSize({width:390,height:844});
      assert.equal(await calc.page.locator('#startTime').inputValue(),'08:00');
      assert.equal(await calc.page.locator('#startTimeDigits').innerText(),'08:00');
      await calc.page.evaluate(()=>{const el=document.getElementById('endTime');el.value='00:05';el.dispatchEvent(new Event('input',{bubbles:true}));});
      assert.equal(await calc.page.locator('#endTimeDigits').innerText(),'12:05');
      assert.equal(await calc.page.locator('#endTimePeriod').getAttribute('data-i18n'),'runtime.time.am');
      await calc.page.evaluate(()=>{const el=document.getElementById('endTime');el.value='12:00';el.dispatchEvent(new Event('input',{bubbles:true}));});
      assert.equal(await calc.page.locator('#endTimeDigits').innerText(),'12:00');
      assert.equal(await calc.page.locator('#endTimePeriod').getAttribute('data-i18n'),'runtime.time.pm');
      await calc.page.evaluate(()=>{
        const set=(id,value)=>{const el=document.getElementById(id); if(id==='breakMinutes'&&!Array.from(el.options).some(o=>o.value===value))el.add(new Option(value,value)); el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));};
        set('startTime','08:00');set('endTime','18:00');set('breakMinutes','60');
      });
      await calc.page.locator('#calculateBtn').click();
      await calc.page.locator('#result').waitFor({state:'visible'});
      assert.equal(await calc.page.locator('.calc-pay-card .money-currency').isVisible(),true);
      assert.equal(await calc.page.locator('.calc-pay-card .money-currency').innerText(),'AED');
      assert.equal(await calc.page.locator('#regularHours').isVisible(),true);
      assert.equal(await calc.page.locator('#overtimeHours').isVisible(),true);
      assert.equal(await calc.page.locator('#endTimeDigits').innerText(),'06:00');
      const payCard=await calc.page.locator('.calc-pay-card').boundingBox(), netCard=await calc.page.locator('.calc-net-card').boundingBox(), regularCard=await calc.page.locator('.calc-regular-card').boundingBox(), overtimeCard=await calc.page.locator('.calc-overtime-card').boundingBox();
      assert(payCard&&netCard&&regularCard&&overtimeCard);
      assert(payCard.y<netCard.y&&netCard.y<regularCard.y&&Math.abs(regularCard.y-overtimeCard.y)<2,'earnings hierarchy');
      assert(Math.abs(payCard.width-netCard.width)<2&&Math.abs(regularCard.width-overtimeCard.width)<2,'result grid layout');
      assert(payCard.height<=88,'compact pay card should not stack vertically');
      assert.equal(await calc.page.locator('.calc-overtime-card').getAttribute('data-overtime-state'),'positive');
      const resultGeometry=await calc.page.locator('#result').evaluate(el=>{
        const box=s=>el.querySelector(s).getBoundingClientRect().toJSON();
        return {pay:box('.calc-pay-card'),icon:box('.calc-pay-icon'),copy:box('.calc-pay-copy'),reg:box('.calc-regular-card'),ot:box('.calc-overtime-card'),regValue:box('#regularHours'),otValue:box('#overtimeHours')};
      });
      assert(resultGeometry.icon.x>=resultGeometry.copy.right-1,'RTL pay icon must appear to right of text');
      assert(Math.abs(resultGeometry.regValue.x+resultGeometry.regValue.width/2-(resultGeometry.reg.x+resultGeometry.reg.width/2))<2,'regular hours centered');
      assert(Math.abs(resultGeometry.otValue.x+resultGeometry.otValue.width/2-(resultGeometry.ot.x+resultGeometry.ot.width/2))<2,'overtime hours centered');
      assert.equal(await calc.page.locator('#calculationDetails').getAttribute('open'),null);
      await calc.page.locator('#calculationDetails > summary').click();
      for(const [id,value] of Object.entries({netHours:'9:00',regularHours:'8:00',overtimeHours:'1:00',dailyPay:'200.00'}))assert.equal(await calc.page.locator('#'+id).innerText(),value,id);
      assert.equal(await calc.page.locator('#overtimeSettlement').isVisible(),true);
      await calc.page.waitForFunction(()=>!document.getElementById('calculateBtn').disabled);
      await calc.page.evaluate(()=>{document.getElementById('endTime').value='17:00';});
      await calc.page.locator('#calculateBtn').click();
      await calc.page.waitForFunction(()=>!document.getElementById('calculateBtn').disabled);
      assert.equal(await calc.page.locator('#overtimeSettlement').isVisible(),false);
      assert.equal(await calc.page.locator('#overtimeHours').innerText(),'0:00');
      assert.equal(await calc.page.locator('.calc-overtime-card').getAttribute('data-overtime-state'),'empty');
      assert.equal(await calc.page.locator('.calc-overtime-card').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(244, 245, 247)');
      assert.equal(await calc.page.locator('#overtimeHours').evaluate(el=>getComputedStyle(el).color),'rgb(104, 119, 132)');
      await calc.page.evaluate(()=>{document.getElementById('endTime').value='18:00';});
      await calc.page.locator('#calculateBtn').click();
      await calc.page.waitForFunction(()=>!document.getElementById('calculateBtn').disabled);
      assert.equal(await calc.page.locator('#overtimeSettlement').isVisible(),true);
      await calc.page.locator('#overtimeSettlement > summary').click();
      assert.equal(await calc.page.locator('#carryOvertimeRow').isVisible(),false);
      await calc.page.locator('#carryOvertimeHours').selectOption('30');
      assert.equal(await calc.page.locator('#carryOvertimeRow').isVisible(),true);
      assert.equal(await calc.page.locator('#carryOvertimeDisplay').innerText(),'0:30');
      await calc.page.locator('#carryOvertimeHours').selectOption('0');
      assert.equal(await calc.page.locator('#carryOvertimeRow').isVisible(),false);
      assert.equal(await calc.page.locator('#dailyPay').innerText(),'200.00');
      await verify(calc.page,'#home','ar-classic-390-calculated',calc.errors,true);
      await calc.page.locator('#carryOvertimeHours').selectOption('30');
      assert.equal(await calc.page.locator('#notes').isVisible(),false);
      await calc.page.locator('#dayNotesDetails > summary').click();
      await calc.page.locator('#notes').fill('Review draft');
      await calc.page.evaluate(()=>{window.__reviewFailNextRecordWrite=true;});
      await calc.page.locator('#saveBtn').click();
      assert.equal(await calc.page.locator('#saveBtn').getAttribute('data-save-state'),'saving');
      assert.equal(await calc.page.locator('#calculateBtn').isDisabled(),true);
      assert.equal(await calc.page.locator('#notes').isDisabled(),true);
      await calc.page.evaluate(()=>{for(let n=0;n<3;n++)document.getElementById('workForm').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
      await calc.page.waitForFunction(()=>document.getElementById('saveBtn').dataset.saveState==='idle');
      assert.equal(await calc.page.evaluate(()=>window.__reviewRecordWrites),1);
      assert.equal(await calc.page.evaluate(()=>window.__reviewSnapshot().records.length),0);
      assert.equal(await calc.page.evaluate(()=>window.__reviewHaptics),0);
      assert.equal(await calc.page.evaluate(()=>window.__reviewAdSaves),0,"failed save must not request an advertisement");
      assert.equal(await calc.page.locator('#notes').inputValue(),'Review draft');
      assert.equal(await calc.page.locator('#startTime').inputValue(),'08:00');
      assert.equal(await calc.page.locator('#endTime').inputValue(),'18:00');
      assert.equal(await calc.page.locator('#result').isVisible(),true);
      assert.equal(await calc.page.locator('#carryOvertimeHours').inputValue(),'30');
      assert.equal(await calc.page.locator('#carryOvertimeDisplay').innerText(),'0:30');
      assert.equal(await calc.page.locator('#showHistoryBtn').isVisible(),false,'failed save must not reveal the history shortcut');
      await calc.page.locator('#carryOvertimeHours').selectOption('0');
      await calc.page.locator('#saveBtn').click();
      await calc.page.waitForFunction(()=>document.getElementById('saveBtn').dataset.saveState==='saved');
      assert.equal(await calc.page.locator('#saveBtn').innerText(),'تم حفظ اليوم بنجاح');
      assert.equal(await calc.page.locator('#saveBtn').isDisabled(),true);
      assert.equal(await calc.page.evaluate(()=>window.__reviewHaptics),1);
      const saved=await calc.page.evaluate(()=>window.__reviewSnapshot().records[0]);
      assert.equal(saved.netMinutes,540);assert.equal(saved.regularMinutes,480);assert.equal(saved.overtimeMinutes,60);assert.equal(saved.pay,200);assert.equal(saved.notes,'Review draft');
      assert.equal(await calc.page.evaluate(()=>window.__reviewRecordWrites),2);
      await calc.page.waitForFunction(()=>!document.getElementById('saveBtn').disabled);
      assert.equal(await calc.page.locator('#showHistoryBtn').isVisible(),true,'confirmed save exposes the History shortcut');
      assert.equal(await calc.page.evaluate(()=>window.__reviewAdSaves),1,'confirmed save is a single native ad opportunity');
      await calc.page.locator('#showHistoryBtn').click();
      assert.equal(await calc.page.locator('.page.active').getAttribute('id'),'history');
      assert.equal(await calc.page.locator('#showHistoryBtn').evaluate(el=>el.style.display),'none','opening History consumes the shortcut');
      await calc.page.locator('.tab[data-tab="home"]').click();
      assert.equal(await calc.page.locator('#showHistoryBtn').isVisible(),false,'shortcut stays hidden on return to calculator');
      await calc.page.locator('.tab[data-tab="history"]').click();
      assert.equal(await calc.page.locator('#totalPay').innerText(),'200.00');
      assert.equal(await calc.page.locator('#historyPayBreakdown').isVisible(),true,'zero carry still explains the total');
      assert.equal(await calc.page.locator('#historyCarryPay').innerText(),'0.00');
      assert.equal(await calc.page.locator('#historyPeriodPay').innerText(),'200.00');
      assert.equal(await calc.page.locator('#historyCarrySummary').count(),0);
      assert.equal(await calc.page.locator('#totalHours').innerText(),'9:00','no incoming carry preserves base plus payable overtime');
      await verify(calc.page,'#history','ar-classic-390-saved-history',calc.errors,true);
      for(const placement of ['history-summary','history-weekly','history-records']){
        await calc.page.locator('[data-ad-placement="'+placement+'"]').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
        await calc.page.waitForFunction(id=>window.__reviewBannerPayload?.placement===id,placement);
        const payload=await calc.page.evaluate(()=>window.__reviewBannerPayload);
        assert(payload.x>=0&&payload.y>=0&&payload.x+payload.width<=payload.viewportWidth&&payload.y+payload.height<=payload.viewportHeight,'native banner is entirely within the viewport');
      }
      await calc.page.locator('.tab[data-tab="home"]').click();
      await calc.page.waitForFunction(()=>window.__reviewBannerPayload===null);
      const requestsOutside=await calc.page.evaluate(()=>window.__reviewBannerRequests.length);
      await calc.page.waitForTimeout(600);
      assert.equal(await calc.page.evaluate(()=>window.__reviewBannerRequests.length),requestsOutside,'no banner requests in calculator');
      await calc.page.locator('.tab[data-tab="history"]').click();
      await calc.page.locator('[data-ad-placement="history-weekly"]').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      await calc.page.waitForFunction(()=>window.__reviewBannerPayload?.placement==='history-weekly');
      await calc.page.locator('#printReport').click();
      await calc.page.waitForFunction(()=>window.__reviewNativePrints===1);
      assert.equal(await calc.page.evaluate(()=>window.__reviewBannerPrintWasHidden),true,'native banner is hidden before printing');
      assert.equal(await calc.page.evaluate(()=>window.__reviewWebPrints),0,'Android uses the native print sheet');
      assert.equal(await calc.page.evaluate(()=>window.__reviewAdSaves),1,'print click does not invoke a save advertisement');
      // A subsequent confirmed edit also reveals the shortcut, and opening
      // via the bottom navigation (not the shortcut) consumes it.
      await calc.page.locator('#recordsList [data-edit]').first().click();
      assert.equal(await calc.page.locator('.page.active').getAttribute('id'),'home');
      assert.equal(await calc.page.locator('#showHistoryBtn').isVisible(),false);
      await calc.page.locator('#notes').fill('Review draft updated');
      await calc.page.locator('#saveBtn').click();
      await calc.page.waitForFunction(()=>document.getElementById('saveBtn').dataset.saveState==='idle'&&document.getElementById('showHistoryBtn').style.display==='block');
      assert.equal(await calc.page.locator('#showHistoryBtn').isVisible(),true,'another confirmed save exposes the shortcut again');
      assert.equal(await calc.page.evaluate(()=>window.__reviewAdSaves),2,'a confirmed edit provides exactly one opportunity, subject to native frequency rules');
      await calc.page.locator('.tab[data-tab="history"]').click();
      assert.equal(await calc.page.locator('#showHistoryBtn').evaluate(el=>el.style.display),'none','dock navigation consumes the shortcut too');
      await calc.page.locator('.tab[data-tab="home"]').click();
      assert.equal(await calc.page.locator('#showHistoryBtn').isVisible(),false);
      assert.equal(await calc.page.evaluate(()=>window.__reviewSnapshot().records.length),1,'editing keeps a single saved record');
      assert.equal(await calc.page.evaluate(()=>window.__reviewSnapshot().records[0].notes),'Review draft updated');
    }finally{await calc.context.close();}

    // Actual sign-in/OTP presentation and first-run screens; never send codes.
    for(const language of languages){
      const {context,page,errors,open}=await makePage(browser,language,'classic',390,true,false);
      try{
        await open('index.html');
        await page.evaluate(()=>{document.getElementById('accountGate').hidden=false;});
        await verify(page,'#accountGate',language+'-login',errors,true);
        await page.evaluate(()=>{
          document.getElementById('accountLoginForm').hidden=true;
          document.getElementById('accountCodeForm').hidden=false;
          document.getElementById('accountCodeEmail').textContent='review@example.invalid';
        });
        await verify(page,'#accountGate',language+'-otp',errors,true);
        await open('settings.html');
        await verify(page,'#firstSettingsForm',language+'-initial-settings',errors,true);
        await open('welcome.html');
        const headerAlignment=await page.locator('.topbar').evaluate(header=>{
          const r=header.getBoundingClientRect(), brand=header.querySelector('.brand').getBoundingClientRect(), skip=header.querySelector('.skip-button').getBoundingClientRect(), style=getComputedStyle(header);
          return {right:Math.abs(r.right-parseFloat(style.paddingRight)-brand.right),left:Math.abs(brand.left-r.left-parseFloat(style.paddingLeft)),skipRight:Math.abs(r.right-parseFloat(style.paddingRight)-skip.right),skipLeft:Math.abs(skip.left-r.left-parseFloat(style.paddingLeft)),brandLeft:brand.left,brandRight:brand.right,skipLeftEdge:skip.left,skipRightEdge:skip.right};
        });
        if(language==='en'){
          assert(headerAlignment.left<2&&headerAlignment.skipRight<2&&headerAlignment.brandRight<headerAlignment.skipLeftEdge,'English title and skip must align to opposite leading/trailing edges');
        }else{
          assert(headerAlignment.right<2&&headerAlignment.skipLeft<2&&headerAlignment.skipRightEdge<headerAlignment.brandLeft,'Arabic and Urdu title must be flush right, with skip on the left');
        }
        const welcomeMotions=[
          [['.art-clock','wh-object-float'],['.art-hand.second','wh-clock-sweep'],['.art-time-card','wh-object-float']],
          [['.art-calendar','wh-object-float'],['.art-day-cell .art-check','wh-check-appear'],['.art-pen','wh-pen-drift']],
          [['.art-wallet','wh-object-float'],['.wallet-coin-one','wh-coin-float'],['.art-pay-progress i','wh-progress-reveal','::before']],
          [['.art-report','wh-object-float'],['.art-bars i','wh-chart-grow'],['.report-gold-coin','wh-coin-float']]
        ];
        for(let n=0;n<5;n++){
          await page.evaluate(n=>document.querySelectorAll('[data-slide]').forEach(el=>el.classList.toggle('active',Number(el.dataset.slide)===n)),n);
          if(n<4){
            const feature=page.locator('.slide[data-slide="'+n+'"]');
            const art=await feature.locator('.art-stage').boundingBox();
            const copy=await feature.locator('.ref-copy').boundingBox();
            const nav=await page.locator('#introNavigation').boundingBox();
            const heading=await feature.locator('h1').boundingBox();
            assert.equal(await page.locator('#slideProgress .progress-dot').count(),4,'exactly four feature progress dots');
            assert(art&&copy&&nav&&heading,'feature artwork, copy and controls must be visible');
            assert(art.width>=150&&art.y+art.height<=copy.y+1,'feature illustration must fit above the copy');
            assert(copy.y+copy.height<=nav.y+1,'feature copy must not overlap the navigation');
            assert(nav.y+nav.height<=844+1,'welcome controls must fit inside the screen');
            const animationNames=()=>feature.evaluate((el,motions)=>motions.map(([selector,expected,pseudo])=>{
              const target=el.querySelector(selector);
              return target?getComputedStyle(target,pseudo||null).animationName:null;
            }),welcomeMotions[n]);
            assert.deepEqual(await animationNames(),welcomeMotions[n].map(()=> 'none'),'reduced motion keeps all illustrated elements still');
            await page.emulateMedia({reducedMotion:'no-preference'});
            assert.deepEqual(await animationNames(),welcomeMotions[n].map(([,expected])=>expected),'each slide has its own graphical movement');
            await page.emulateMedia({reducedMotion:'reduce'});
            assert.deepEqual(await animationNames(),welcomeMotions[n].map(()=> 'none'),'motion can be disabled immediately');
          }else{
            assert.equal(await page.locator('#introNavigation').isVisible(),false,'creator screen has a separate start action');
            assert.equal(await page.locator('#startAppButton').isVisible(),true);
            assert.equal(await page.locator('.topbar').isVisible(),false,'creator page must not repeat the application title');
            const creator=page.locator('.ref-creator-slide');
            const portrait=await creator.locator('.ref-portrait-stage').boundingBox();
            const copy=await creator.locator('.ref-creator-text').boundingBox();
            const action=await creator.locator('#startAppButton').boundingBox();
            assert(portrait&&copy&&action&&portrait.width>=120&&portrait.y+portrait.height<=copy.y+1&&copy.y+copy.height<=action.y+1&&action.y+action.height<=845,'creator portrait, copy and start fit in view');
            assert.equal(await creator.locator('img').evaluate(img=>img.complete&&img.naturalWidth>0),true,'creator retains the original portrait');
            await page.emulateMedia({reducedMotion:'no-preference'});
            assert.equal(await creator.locator('.ref-creator-tile.code').evaluate(el=>getComputedStyle(el).animationName),'wh-object-float');
            await page.emulateMedia({reducedMotion:'reduce'});
            assert.equal(await creator.locator('.ref-creator-tile.code').evaluate(el=>getComputedStyle(el).animationName),'none');
          }
          await verify(page,'.slide[data-slide="'+n+'"]',language+'-welcome-'+n,errors,true);
        }
      }finally{await context.close();}
    }
    console.log('Full interface review passed: '+count+' views; calculation and mocked save passed.');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
