// Visual regression review of actual navigation markup and routing.
// No accounts, user records, authentication, or external requests are used.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..'),read=p=>fs.readFileSync(path.join(root,p),'utf8');
const css=read('styles.css'),index=read('index.html'),app=read('app.js');
const mainActivity=read('android/app/src/main/java/com/itsheco/workhours/MainActivity.java');
assert(mainActivity.includes('webView.setVerticalScrollBarEnabled(false);')&&mainActivity.includes('webView.setHorizontalScrollBarEnabled(false);')&&mainActivity.includes('webView.setOverScrollMode(android.view.View.OVER_SCROLL_NEVER);'),'Native viewport scroll indicators and edge stretch must be disabled');
const spriteFile=path.join(root,'icons/work-hours-pictograms-v252.png');
const spriteURL='https://work-hours-review.invalid/icons/work-hours-pictograms-v252.png';
const useSprite=s=>s?.replaceAll('href="./icons/work-hours-pictograms-v252.png"','href="'+spriteURL+'"');
const allowSprite=route=>route.request().url()===spriteURL?route.fulfill({path:spriteFile,contentType:'image/png'}):route.abort();
const nav=useSprite(index.match(/<nav class="tabs app-tabs"[\s\S]*?<\/nav>/)?.[0]);
const route=app.match(/const VALID_TABS=new Set\([^\n]+\);\s*function showTab\(tab\)\{[\s\S]*?\n\}/)?.[0];
const listener=app.match(/document\.querySelectorAll\("\.tab"\)\.forEach\(b=>b\.addEventListener\("click",\(\)=>showTab\(b\.dataset\.tab\)\)\);/)?.[0];
assert(nav&&route&&listener,'Navigation markup/routing not found');
const report=process.env.NAV_REVIEW_DIR||path.join(require('os').tmpdir(),'work-hours-nav-review');
fs.mkdirSync(report,{recursive:true});
const languages=['ar','en','ur'],destinations=['home','history','account','settings'];
const translations=Object.fromEntries(languages.map(lang=>[lang,JSON.parse(read('locales/'+lang+'.json'))]));
(async()=>{
  const opts={headless:true,args:['--no-sandbox']};
  if(process.env.BROWSER_EXECUTABLE)opts.executablePath=process.env.BROWSER_EXECUTABLE;
  const browser=await chromium.launch(opts);
  try{
    const page=await browser.newPage({deviceScaleFactor:1});
    await page.route('**/*',allowSprite);
    await page.emulateMedia({reducedMotion:'reduce'});
    let checks=0;
    for(const width of [320,360,390,430,600,789,1024])for(const lang of languages)for(const theme of ['original','premium']){
      const context=theme+' '+lang+' '+width+'px';
      await page.setViewportSize({width,height:640});
      const sections=destinations.map(k=>'<section class="page'+(k==='home'?' active':'')+'" id="'+k+'"></section>').join('');
      await page.setContent('<!doctype html><html class="workhours-app-shell" lang="'+lang+'" dir="'+(lang==='en'?'ltr':'rtl')+'" data-app-theme="'+theme+'"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>'+css+'</style></head><body><div id="appScrollRegion"><main class="container">'+sections+'</main></div>'+nav+'<script>(()=>{let calculatorAction="idle";window.__reviewSetCalculatorAction=value=>{calculatorAction=value;};function renderHistory(){} function fillSettings(){} function hideHistoryBanner(){} function bannerLayoutChanged(){} function refreshAdsPrivacyStatus(){} '+route+'\n'+listener+'\n})();</script></body></html>');
      await page.evaluate(translation=>document.querySelectorAll('[data-i18n]').forEach(e=>{e.textContent=translation[e.dataset.i18n]??e.textContent;}),translations[lang]);
      await page.locator('[data-tab=history]').click();
      await page.waitForTimeout(280);
      const g=await page.evaluate(()=>{
        const bar=document.querySelector('.app-tabs'),tabs=[...bar.querySelectorAll('.tab')];
        const d=el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return{x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom,bg:s.backgroundColor,bgi:s.backgroundImage,position:s.position,top:s.top,raisedTop:s.getPropertyValue('--dock-raised-top'),color:s.color,scroll:el.scrollWidth,client:el.clientWidth}};
        return{bar:d(bar),tabs:tabs.map(b=>({id:b.dataset.tab,active:b.classList.contains('active'),button:d(b),icon:d(b.querySelector('svg')),label:d(b.querySelector('span')),aria:b.getAttribute('aria-current')})),width:document.documentElement.scrollWidth};
      });
      assert.equal(g.bar.position,'fixed',context);
      assert(g.bar.h<=66,context+': dock too tall');
      assert(Math.abs(g.bar.x)<1&&Math.abs(g.bar.right-width)<1,context+': dock must fill viewport width');
      assert.equal(g.width,width,context+': horizontal overflow');
      assert.deepEqual(g.tabs.map(t=>t.id),destinations);
      assert(g.tabs.every(t=>t.button.w>=44&&t.button.h>=44),context+': all four touch targets must be at least 44px');
      assert.equal(g.tabs.filter(t=>t.active).length,1);
      const s=g.tabs[1];
      if(s.aria!=='page'){console.error('ROUTE GEOMETRY',context,JSON.stringify(g));await page.screenshot({path:path.join(report,'failure-route-'+lang+'-'+theme+'-'+width+'.png'),clip:{x:0,y:480,width,height:160}});}
      assert.equal(s.aria,'page',context);
      assert(s.icon.y>=g.bar.y&&s.icon.bottom<=g.bar.bottom,context+': selected icon must remain inside dock');
      assert(Math.abs(s.icon.h-s.icon.w)<1,context+': selected icon not round');
      assert(s.icon.h<=44&&s.icon.h>g.tabs[0].icon.h,context+': selected icon should be larger but contained');
      assert(s.icon.bgi.includes('linear-gradient'),context+': missing gradient');
      assert.equal(s.icon.color,'rgb(255, 255, 255)',context);
      for(const v of g.tabs){
        assert(v.label.scroll<=v.label.client+1,context+': label clipped '+v.id);
        assert(v.label.y>=v.icon.bottom-1,context+': label overlaps icon '+v.id);
        if(!v.active){assert.equal(v.icon.bgi,'none',context);assert(v.icon.y>=g.bar.y,context);}
      }
      assert(lang==='en'?g.tabs[0].button.x<g.tabs[3].button.x:g.tabs[0].button.x>g.tabs[3].button.x,context+': invalid reading direction');
      assert.equal(g.bar.bg,theme==='premium'?'rgb(23, 46, 64)':'rgb(255, 255, 255)',context);
      assert.equal(await page.locator('.page.active').getAttribute('id'),'history');
      if(width===320&&lang==='ar'&&theme==='original'){
        await page.evaluate(()=>window.__reviewSetCalculatorAction('saving'));
        await page.locator('[data-tab=settings]').click();
        assert.equal(await page.locator('.page.active').getAttribute('id'),'history','navigation waits for an active save');
        await page.evaluate(()=>window.__reviewSetCalculatorAction('idle'));
      }
      if((lang==='ar'&&[360,390,789].includes(width))||(lang!=='ar'&&width===390&&theme==='original')){
        await page.screenshot({path:path.join(report,lang+'-'+theme+'-'+width+'.png'),clip:{x:0,y:480,width,height:160}});
      }
      for(const id of destinations){
        await page.locator('[data-tab='+id+']').click();
        assert.equal(await page.locator('.tab.active').getAttribute('data-tab'),id,context);
        assert.equal(await page.locator('.page.active').getAttribute('id'),id,context);
        await page.waitForFunction(()=>{const icon=document.querySelector('.tab.active svg').getBoundingClientRect(),bar=document.querySelector('.app-tabs').getBoundingClientRect();return icon.top>=bar.top&&icon.bottom<=bar.bottom;},{},{timeout:2500});
      }
      checks++;
    }
    // Native Android reserves the OS system bars outside the WebView. Test the
    // real early platform detection and the dock with additional reported CSS
    // insets, without misclassifying an Android browser or PWA as native.
    const platformScript=index.match(/<script id="native-android-layout">[\s\S]*?<\/script>/)?.[0];
    assert(platformScript,'Native Android layout detection missing');
    let insetChecks=0;
    for(const width of [320,360,390,430,789])for(const theme of ['original','premium'])for(const native of [false,true]){
      const context=(native?'Native Android':'Android web/PWA')+' '+theme+' '+width+'px';
      const mobile=await browser.newPage({viewport:{width,height:640},deviceScaleFactor:1,userAgent:'Mozilla/5.0 (Linux; Android 15; Mobile) AppleWebKit/537.36 Chrome/145.0.0.0 Mobile Safari/537.36'});
      await mobile.route('**/*',allowSprite);
      await mobile.emulateMedia({reducedMotion:'reduce'});
      await mobile.setContent('<!doctype html><html class="workhours-app-shell" lang="ar" dir="rtl" data-app-theme="'+theme+'" style="--wh-system-bottom:24px"><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">'+(native?'<script>window.androidBridge={};</script>':'')+platformScript+'<style>'+css+'</style></head><body><div id="appScrollRegion"><main class="container"><section class="page active" id="home"><button id="lastControl" style="display:block;margin-top:950px;height:44px">Last control</button></section></main><footer class="app-legal-footer"></footer></div>'+nav+'<button id="historyBackToTop"></button></body></html>');
      const g=await mobile.evaluate(()=>{
        const dock=document.querySelector('.app-tabs'),rect=dock.getBoundingClientRect(),container=document.querySelector('main.container'),footer=document.querySelector('.app-legal-footer'),back=document.querySelector('#historyBackToTop');
        return{native:document.documentElement.dataset.whNativeAndroid,bottom:innerHeight-rect.bottom,top:rect.top,height:rect.height,padding:parseFloat(getComputedStyle(container).paddingBottom),footerPadding:parseFloat(getComputedStyle(footer).paddingBottom),regionBottom:document.getElementById('appScrollRegion').getBoundingClientRect().bottom,backBottom:parseFloat(getComputedStyle(back).bottom)};
      });
      assert.equal(g.native,native?'true':undefined,context+': wrong platform');
      assert(Math.abs(g.bottom)<1,context+': bar must touch viewport bottom '+JSON.stringify(g));
      assert(g.padding<=1&&g.footerPadding<=12&&Math.abs(g.regionBottom-g.top)<1,context+': independent scroller must end at dock, without duplicate footer clearance '+JSON.stringify(g));
      const scrolling=await mobile.evaluate(()=>{
        const root=document.scrollingElement,html=document.documentElement,body=document.body,region=document.getElementById('appScrollRegion');
        return {rootWidth:root.scrollWidth,viewport:innerWidth,client:html.clientWidth,rootScrollbar:getComputedStyle(html).scrollbarWidth,bodyScrollbar:getComputedStyle(body).scrollbarWidth,regionScrollbar:getComputedStyle(region).scrollbarWidth,regionPseudo:getComputedStyle(region,'::-webkit-scrollbar').display,scrollRange:region.scrollHeight-region.clientHeight,regionWidth:region.scrollWidth,regionClient:region.clientWidth,rootRange:root.scrollHeight-root.clientHeight,overscroll:getComputedStyle(region).overscrollBehavior};
      });
      assert.equal(scrolling.rootScrollbar,'none',context+': root scrollbar visible');
      assert.equal(scrolling.bodyScrollbar,'none',context+': body scrollbar visible');
      assert.equal(scrolling.regionScrollbar,'none',context+': content scrollbar visible');
      assert.equal(scrolling.regionPseudo,'none',context+': WebKit content scrollbar visible');
      assert.equal(scrolling.client,scrolling.viewport,context+': scrollbar consumes viewport width');
      assert.equal(scrolling.rootWidth,scrolling.viewport,context+': horizontal root overflow');
      assert.equal(scrolling.regionWidth,scrolling.regionClient,context+': horizontal content overflow');
      assert(scrolling.rootRange<=1&&scrolling.scrollRange>0,context+': only content must be scrollable '+JSON.stringify(scrolling));
      assert.equal(scrolling.overscroll,'none',context+': overscroll may move the viewport');
      const dockBefore=await mobile.locator('.app-tabs').boundingBox();
      await mobile.mouse.move(width/2,220);
      await mobile.mouse.wheel(0,420);
      await mobile.waitForFunction(()=>document.getElementById('appScrollRegion').scrollTop>0,{},{timeout:2500});
      await mobile.mouse.wheel(1200,0);
      await mobile.evaluate(()=>{const region=document.getElementById('appScrollRegion');region.scrollTop=region.scrollHeight;window.scrollTo(1000,1000);});
      await mobile.mouse.wheel(0,1200);
      await mobile.waitForTimeout(100);
      const motion=await mobile.evaluate(()=>{const region=document.getElementById('appScrollRegion');return {x:scrollX,y:scrollY,bodyX:document.body.scrollLeft,bodyY:document.body.scrollTop,contentX:region.scrollLeft,contentY:region.scrollTop};});
      assert(motion.contentY>0,context+': natural vertical scrolling disabled');
      assert.deepEqual({...motion,contentY:0},{x:0,y:0,bodyX:0,bodyY:0,contentX:0,contentY:0},context+': viewport or content shifted sideways');
      assert.deepEqual(await mobile.locator('.app-tabs').boundingBox(),dockBefore,context+': dock moved while scrolling or overscrolling');
      const last=await mobile.locator('#lastControl').boundingBox(),bar=await mobile.locator('.app-tabs').boundingBox();
      assert(last&&bar&&last.y+last.height<=bar.y,context+': bottom control cannot scroll above nav');
      if(native)assert(g.backBottom>=g.bottom+g.height+8,context+': return-to-top overlaps dock');
      if(width===390){
        await mobile.screenshot({path:path.join(report,'dock-inset-'+(native?'native':'web')+'-'+theme+'.png'),clip:{x:0,y:460,width,height:180}});
      }
      insetChecks++;
      await mobile.close();
    }
    console.log('PASS '+insetChecks+' Android native/web inset layouts, bottom content clearance and platform detection.');
    await page.emulateMedia({media:'print'});
    assert.equal(await page.locator('.app-tabs').evaluate(el=>getComputedStyle(el).display),'none');
    console.log('PASS '+checks+' layouts (3 languages x 7 sizes x 2 themes), all 4 destinations, print visibility.');

    // Review the real History card, with sample values only. Keep the localized
    // heading, calendar icon, amount, progress and caption in one compact group.
    const panel=index.match(/<div class="panel history-summary-panel history-reference-panel">[\s\S]*?(?=\s*<div class="panel">)/)?.[0];
    const layout=index.match(/<style id="work-hours-final-layout-overrides">[\s\S]*?<\/style>/)?.[0];
    assert(panel&&layout,'History reference markup/styles not found');
    const embedded=useSprite(panel).replace(/src="(icons\/[^"]+\.png)"/g,(_,p)=>'src="data:image/png;base64,'+fs.readFileSync(path.join(root,p)).toString('base64')+'"');
    const history=await browser.newPage({deviceScaleFactor:1});
    await history.route('**/*',allowSprite);
    await history.emulateMedia({reducedMotion:'reduce'});
    let historyChecks=0;
    for(const width of [320,360,390,430,600,789,1024])for(const lang of languages)for(const theme of ['original','premium']){
      const context='History '+theme+' '+lang+' '+width+'px';
      await history.setViewportSize({width,height:640});
      await history.setContent('<!doctype html><html lang="'+lang+'" dir="'+(lang==='en'?'ltr':'rtl')+'" data-app-theme="'+theme+'"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>'+css+'</style>'+layout+'</head><body><main class="container" style="margin-top:12px"><section class="page active" id="history">'+embedded+'</section></main></body></html>');
      await history.evaluate(t=>{
        document.querySelectorAll('[data-i18n]').forEach(e=>{e.textContent=t[e.dataset.i18n]??e.textContent;});
        const put=(id,v)=>{document.getElementById(id).textContent=v;};
        put('totalDays','31');put('historyPeriodDays','31');put('totalPay','2,572.26');
        put('totalHours','361:00');put('historyRegularHours','248:00');put('historyOvertimeHours','92:00');
        put('historyCarryPay','152.42');put('historyPeriodPay','2,419.84');
        document.getElementById('historyPayBreakdown').hidden=false;
        put('historyHoursBreakdown',t['history.summary.creditedBreakdown'].replace('{regular}','248:00').replace('{overtime}','92:00').replace('{carry}','21:00'));
        put('historyDaysCaption',t['history.summary.monthCaption'].replace('{done}','31').replace('{total}','31'));
        const fill=document.getElementById('historyDaysProgressFill');fill.style.width='100%';fill.parentElement.setAttribute('aria-valuenow','100');
      },translations[lang]);
      const payAndDays=await history.locator('.history-reference-grid').evaluate(grid=>{
        const rect=selector=>grid.querySelector(selector).getBoundingClientRect().toJSON();
        return {grid:grid.getBoundingClientRect().toJSON(),pay:rect('.hr-pay'),main:rect('.hr-pay-main'),row:rect('#historyPayBreakdown'),carry:rect('#historyCarryPay'),period:rect('#historyPeriodPay'),hours:rect('.hr-hours'),regular:rect('.hr-regular'),overtime:rect('.hr-overtime'),days:rect('.hr-days')};
      });
      const p=payAndDays;
      assert([p.pay,p.hours,p.days].every(r=>Math.abs(r.width-p.grid.width)<=1),context+': full-width cards must span both columns '+JSON.stringify(p));
      assert(p.main.bottom<=p.row.top+1&&p.row.bottom<=p.pay.bottom+1&&p.pay.bottom<=p.hours.top+1&&p.regular.bottom<=p.days.top+1&&p.overtime.bottom<=p.days.top+1,context+': integrated pay breakdown and days must not overlap '+JSON.stringify(p));
      assert([p.carry,p.period].every(r=>r.left>=p.row.left-1&&r.right<=p.row.right+1),context+': pay components must fit the row '+JSON.stringify(p));
      const card=history.locator('.hr-days'),header=card.locator('.hr-days-header');
      assert.equal(await card.locator('[data-i18n="history.summary.completed"]').count(),1,context+': duplicated title');
      assert.equal(await card.locator('.history-outline-icon').count(),1,context+': duplicated or missing pictogram');
      assert.equal(await card.locator('img').count(),0,context+': unexpected separate image element');
      assert.equal(await header.locator('#totalDays').textContent(),'31',context);
      assert.equal(await header.locator('#historyPeriodDays').textContent(),'31',context);
      const g=await card.evaluate(el=>{
        const d=e=>{const r=e.getBoundingClientRect();return {x:r.x,right:r.right,y:r.y,bottom:r.bottom,w:r.width,scroll:e.scrollWidth,client:e.clientWidth};};
        return {card:d(el),header:d(el.querySelector('.hr-days-header')),label:d(el.querySelector('.hr-days-label')),count:d(el.querySelector('.hr-days-count')),track:d(el.querySelector('.history-days-progress')),fill:d(el.querySelector('#historyDaysProgressFill')),caption:d(el.querySelector('.hr-days-caption')),iconLoaded:!!el.querySelector('.history-outline-icon')&&el.querySelector('.history-outline-icon').getBoundingClientRect().width>0&&!!el.querySelector('.history-outline-icon[data-pictogram] image')};
      });
      assert(g.iconLoaded,context+': missing calendar icon');
      assert(g.header.x>=g.card.x&&g.header.right<=g.card.right+1,context+': header outside card');
      assert(g.label.scroll<=g.label.client+1&&g.count.scroll<=g.count.client+1,context+': row overflow '+JSON.stringify(g));
      assert(lang==='en'?g.label.right<=g.count.x+1:g.count.right<=g.label.x+1,context+': overlapping title and count');
      assert(g.header.bottom<=g.track.y&&g.track.bottom<=g.caption.y,context+': progress/caption overlap');
      assert(Math.abs(g.track.w-g.fill.w)<1,context+': progress not full');
      if((lang==='ar'&&[320,390,789].includes(width))||(lang==='en'&&width===320&&theme==='original')){
        await history.locator('.history-reference-panel').screenshot({path:path.join(report,'history-'+lang+'-'+theme+'-'+width+'.png')});
      }
      historyChecks++;
    }
    console.log('PASS '+historyChecks+' History layouts: one heading and icon, count, progress, caption, no overlap.');
    await history.close();

    // Exercise the real activity overlay without any account or network access.
    const loaderMarkup=index.match(/<div id="workHoursActivity"[^>]*>[\s\S]*?(?=\s*<section id="accountGate")/)?.[0];
    const loaderCSS=read('activity-overlay.css'),loaderJS=read('activity-overlay.js');
    assert(loaderMarkup,'Activity overlay markup not found');
    let loaderChecks=0;
    for(const width of [320,390,789])for(const theme of ['original','premium']){
      const context='Activity '+theme+' '+width+'px';
      const loading=await browser.newPage({viewport:{width,height:640},deviceScaleFactor:1});
      await loading.route('**/*',allowSprite);
      await loading.emulateMedia({reducedMotion:'reduce'});
      await loading.setContent('<!doctype html><html lang="ar" dir="rtl" class="license-status-pending" data-app-theme="'+theme+'"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>'+css+'\n'+loaderCSS+'</style></head><body>'+loaderMarkup+'<script>window.WorkHoursAccount={ready:Promise.resolve(true)};</script><script>'+loaderJS+'</script></body></html>');
      const overlay=loading.locator('#workHoursActivity');
      assert.equal(await overlay.count(),1,context);
      assert(await overlay.isVisible(),context+': not visible while starting');
      assert.equal((await overlay.textContent()).trim(),'',context+': unexpected visible text');
      assert.equal(await overlay.locator('.activity-check').count(),1,context);
      const g=await overlay.evaluate(el=>{
        const field=el.querySelector('.activity-field'),track=el.querySelector('.activity-track'),arc=el.querySelector('.activity-arc'),core=el.querySelector('.activity-core'),rotor=el.querySelector('.activity-rotor'),check=el.querySelector('.activity-check');
        const d=e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height};};
        return {overlay:d(el),field:d(field),core:d(core),arc:getComputedStyle(arc).backgroundImage,mask:getComputedStyle(arc).maskImage,track:getComputedStyle(track).borderTopColor,thickness:parseFloat(getComputedStyle(track).borderTopWidth),checkOpacity:getComputedStyle(check).opacity,animation:getComputedStyle(rotor).animationName,position:getComputedStyle(el).position};
      });
      assert.equal(g.position,'fixed',context);
      assert.equal(g.overlay.w,width,context);assert.equal(g.overlay.h,640,context);
      assert(Math.abs(g.field.w-g.field.h)<1,context+': not round');
      assert(Math.abs(g.field.x+g.field.w/2-width/2)<1&&Math.abs(g.field.y+g.field.h/2-320)<1,context+': ring not centered');
      assert(Math.abs(g.core.x+g.core.w/2-width/2)<1&&Math.abs(g.core.y+g.core.h/2-320)<1,context+': check not centered');
      assert(g.arc.includes('conic-gradient')&&g.mask.includes('radial-gradient'),context+': missing gradient ring');
      assert.equal(g.track,theme==='premium'?'rgb(40, 75, 88)':'rgb(203, 232, 229)',context);
      assert.equal(g.animation,'none',context+': reduced motion ignored');
      assert(g.thickness>=10&&g.thickness<=13,context+': ring is not thinner '+g.thickness);
      assert.equal(g.checkOpacity,'0',context+': check visible before completion');
      if(width===390)await loading.screenshot({path:path.join(report,'loader-'+theme+'-'+width+'.png')});
      if(width===390&&theme==='original'){
        await loading.emulateMedia({reducedMotion:'no-preference'});
        const rotor=overlay.locator('.activity-rotor'),core=overlay.locator('.activity-core');
        const r1=await rotor.evaluate(e=>getComputedStyle(e).transform),c1=await core.evaluate(e=>getComputedStyle(e).transform);
        await loading.waitForTimeout(340);
        assert.notEqual(await rotor.evaluate(e=>getComputedStyle(e).transform),r1,context+': ring does not rotate');
        assert.equal(await core.evaluate(e=>getComputedStyle(e).transform),c1,context+': center should stay still');
        await loading.emulateMedia({reducedMotion:'reduce'});
      }
      const completion=await loading.evaluate(()=>{
        window.dispatchEvent(new Event('workhours:route-ready'));window.dispatchEvent(new Event('workhours:license-ready'));
        const el=document.getElementById('workHoursActivity');
        return {state:el.dataset.activityState,hidden:el.hidden,opacity:getComputedStyle(el.querySelector('.activity-check')).opacity};
      });
      assert.deepEqual(completion,{state:'complete',hidden:false,opacity:'1'},context+': check must appear before dismissal');
      if(width===390)await loading.screenshot({path:path.join(report,'loader-complete-'+theme+'-'+width+'.png')});
      await overlay.waitFor({state:'hidden'});
      assert.equal(await overlay.getAttribute('aria-hidden'),'true');
      if(width===390&&theme==='original'){
        await loading.evaluate(()=>{window.releaseFirst=window.WorkHoursActivity.begin('sync');window.releaseSecond=window.WorkHoursActivity.begin('sync');});
        await overlay.waitFor({state:'visible'});
        assert.equal(await overlay.getAttribute('aria-hidden'),'false');
        assert.equal(await overlay.locator('.activity-check').evaluate(e=>getComputedStyle(e).opacity),'0');
        await loading.evaluate(()=>window.releaseFirst());
        await loading.waitForTimeout(250);
        assert(await overlay.isVisible(),context+': hides before overlapping task ends');
        assert.equal(await overlay.getAttribute('data-activity-state'),'loading');
        const restart=await loading.evaluate(()=>{
          const el=document.getElementById('workHoursActivity');
          window.releaseSecond();
          const complete=el.dataset.activityState;
          window.releaseThird=window.WorkHoursActivity.begin('sync');
          return {complete,state:el.dataset.activityState,hidden:el.hidden,opacity:getComputedStyle(el.querySelector('.activity-check')).opacity};
        });
        assert.deepEqual(restart,{complete:'complete',state:'loading',hidden:false,opacity:'0'},context+': new work retained stale completion');
        await loading.waitForTimeout(470);
        assert(await overlay.isVisible(),context+': cancelled timer hid a new task');
        await loading.evaluate(()=>window.releaseThird());
        await overlay.waitFor({state:'hidden'});
        assert.equal(await loading.locator('body').evaluate(e=>e.classList.contains('wh-activity-locked')),false);
        const failure=await loading.evaluate(async()=>{
          try{await window.WorkHoursActivity.run(()=>Promise.reject(new Error('test-only failure')));}catch(_){}
          const el=document.getElementById('workHoursActivity');
          return {state:el.dataset.activityState,opacity:getComputedStyle(el.querySelector('.activity-check')).opacity};
        });
        assert.deepEqual(failure,{state:'loading',opacity:'0'},context+': failure showed a completion check');
        await overlay.waitFor({state:'hidden'});
      }
      loaderChecks++;
      await loading.close();
    }
    console.log('PASS '+loaderChecks+' loader layouts: thinner ring, hidden initial check, completion hold, reduced motion, overlapping tasks, restart and failure.');
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
