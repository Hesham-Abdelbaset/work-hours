// Visual regression review of actual navigation markup and routing.
// No accounts, user records, authentication, or external requests are used.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..'),read=p=>fs.readFileSync(path.join(root,p),'utf8');
const css=read('styles.css'),index=read('index.html'),app=read('app.js');
const nav=index.match(/<nav class="tabs app-tabs"[\s\S]*?<\/nav>/)?.[0];
const route=app.match(/const VALID_TABS=new Set\([^\n]+\);\s*function showTab\(tab\)\{[\s\S]*?\n\}/)?.[0];
const listener=app.match(/document\.querySelectorAll\("\.tab"\)\.forEach\(b=>b\.addEventListener\("click",\(\)=>showTab\(b\.dataset\.tab\)\)\);/)?.[0];
assert(nav&&route&&listener,'Navigation markup/routing not found');
const report=process.env.NAV_REVIEW_DIR||path.join(require('os').tmpdir(),'work-hours-nav-review');
fs.mkdirSync(report,{recursive:true});
const languages=['ar','en','ur'],destinations=['home','history','account','settings','contact'];
const translations=Object.fromEntries(languages.map(lang=>[lang,JSON.parse(read('locales/'+lang+'.json'))]));
(async()=>{
  const opts={headless:true,args:['--no-sandbox']};
  if(process.env.BROWSER_EXECUTABLE)opts.executablePath=process.env.BROWSER_EXECUTABLE;
  const browser=await chromium.launch(opts);
  try{
    const page=await browser.newPage({deviceScaleFactor:1});
    await page.route('**/*',route=>route.abort());
    await page.emulateMedia({reducedMotion:'reduce'});
    let checks=0;
    for(const width of [320,360,390,430,600,789,1024])for(const lang of languages)for(const theme of ['original','premium']){
      const context=theme+' '+lang+' '+width+'px';
      await page.setViewportSize({width,height:640});
      const sections=destinations.map(k=>'<section class="page'+(k==='home'?' active':'')+'" id="'+k+'"></section>').join('');
      await page.setContent('<!doctype html><html lang="'+lang+'" dir="'+(lang==='en'?'ltr':'rtl')+'" data-app-theme="'+theme+'"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>'+css+'</style></head><body><main class="container">'+nav+sections+'</main><script>(()=>{function renderHistory(){} function fillSettings(){} '+route+'\n'+listener+'\n})();</script></body></html>');
      await page.evaluate(translation=>document.querySelectorAll('[data-i18n]').forEach(e=>{e.textContent=translation[e.dataset.i18n]??e.textContent;}),translations[lang]);
      await page.locator('[data-tab=history]').click();
      await page.waitForTimeout(280);
      const g=await page.evaluate(()=>{
        const bar=document.querySelector('.app-tabs'),tabs=[...bar.querySelectorAll('.tab')];
        const d=el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return{x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom,bg:s.backgroundColor,bgi:s.backgroundImage,position:s.position,top:s.top,raisedTop:s.getPropertyValue('--dock-raised-top'),color:s.color,scroll:el.scrollWidth,client:el.clientWidth}};
        return{bar:d(bar),tabs:tabs.map(b=>({id:b.dataset.tab,active:b.classList.contains('active'),button:d(b),icon:d(b.querySelector('svg')),label:d(b.querySelector('span')),aria:b.getAttribute('aria-current')})),width:document.documentElement.scrollWidth};
      });
      assert.equal(g.bar.position,'fixed',context);
      assert(g.bar.x>=0&&g.bar.right<=width+1,context+': dock outside viewport');
      assert.equal(g.width,width,context+': horizontal overflow');
      assert.deepEqual(g.tabs.map(t=>t.id),destinations);
      assert.equal(g.tabs.filter(t=>t.active).length,1);
      const s=g.tabs[1];
      if(s.aria!=='page'){console.error('ROUTE GEOMETRY',context,JSON.stringify(g));await page.screenshot({path:path.join(report,'failure-route-'+lang+'-'+theme+'-'+width+'.png'),clip:{x:0,y:480,width,height:160}});}
      assert.equal(s.aria,'page',context);
      if(!(s.icon.y<g.bar.y)){
        console.error('RAISE GEOMETRY',context,JSON.stringify({bar:g.bar,button:s.button,icon:s.icon}));
        await page.screenshot({path:path.join(report,'failure-'+lang+'-'+theme+'-'+width+'.png'),clip:{x:0,y:480,width,height:160}});
      }
      assert(s.icon.y<g.bar.y,context+': selected icon not raised');
      assert(Math.abs(s.icon.h-s.icon.w)<1,context+': selected icon not round');
      assert(s.icon.bgi.includes('linear-gradient'),context+': missing gradient');
      assert.equal(s.icon.color,'rgb(255, 255, 255)',context);
      for(const v of g.tabs){
        assert(v.label.scroll<=v.label.client+1,context+': label clipped '+v.id);
        assert(v.label.y>=v.icon.bottom-1,context+': label overlaps icon '+v.id);
        if(!v.active){assert.equal(v.icon.bgi,'none',context);assert(v.icon.y>=g.bar.y,context);}
      }
      assert(lang==='en'?g.tabs[0].button.x<g.tabs[4].button.x:g.tabs[0].button.x>g.tabs[4].button.x,context+': invalid reading direction');
      assert.equal(g.bar.bg,theme==='premium'?'rgb(23, 46, 64)':'rgb(255, 255, 255)',context);
      assert.equal(await page.locator('.page.active').getAttribute('id'),'history');
      if((lang==='ar'&&[360,390,789].includes(width))||(lang!=='ar'&&width===390&&theme==='original')){
        await page.screenshot({path:path.join(report,lang+'-'+theme+'-'+width+'.png'),clip:{x:0,y:480,width,height:160}});
      }
      for(const id of destinations){
        await page.locator('[data-tab='+id+']').click();
        assert.equal(await page.locator('.tab.active').getAttribute('data-tab'),id,context);
        assert.equal(await page.locator('.page.active').getAttribute('id'),id,context);
        await page.waitForFunction(()=>document.querySelector('.tab.active svg').getBoundingClientRect().top<document.querySelector('.app-tabs').getBoundingClientRect().top,{},{timeout:2500});
      }
      checks++;
    }
    await page.emulateMedia({media:'print'});
    assert.equal(await page.locator('.app-tabs').evaluate(el=>getComputedStyle(el).display),'none');
    console.log('PASS '+checks+' layouts (3 languages x 7 sizes x 2 themes), all 5 destinations, print visibility.');

    // Review the real History card, with sample values only. Keep the localized
    // heading, calendar icon, amount, progress and caption in one compact group.
    const panel=index.match(/<div class="panel history-summary-panel history-reference-panel">[\s\S]*?(?=\s*<div class="panel">)/)?.[0];
    const layout=index.match(/<style id="work-hours-final-layout-overrides">[\s\S]*?<\/style>/)?.[0];
    assert(panel&&layout,'History reference markup/styles not found');
    const embedded=panel.replace(/src="(icons\/[^"]+\.png)"/g,(_,p)=>'src="data:image/png;base64,'+fs.readFileSync(path.join(root,p)).toString('base64')+'"');
    const history=await browser.newPage({deviceScaleFactor:1});
    await history.route('**/*',route=>route.abort());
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
        put('totalHours','340:00');put('historyRegularHours','248:00');put('historyOvertimeHours','92:00');
        put('historyHoursBreakdown',t['history.summary.breakdown'].replace('{regular}','248:00').replace('{overtime}','92:00'));
        put('historyDaysCaption',t['history.summary.monthCaption'].replace('{done}','31').replace('{total}','31'));
        const fill=document.getElementById('historyDaysProgressFill');fill.style.width='100%';fill.parentElement.setAttribute('aria-valuenow','100');
      },translations[lang]);
      const card=history.locator('.hr-days'),header=card.locator('.hr-days-header');
      assert.equal(await card.locator('[data-i18n="history.summary.completed"]').count(),1,context+': duplicated title');
      assert.equal(await card.locator('img').count(),1,context+': duplicated icon');
      assert.equal(await header.locator('#totalDays').textContent(),'31',context);
      assert.equal(await header.locator('#historyPeriodDays').textContent(),'31',context);
      const g=await card.evaluate(el=>{
        const d=e=>{const r=e.getBoundingClientRect();return {x:r.x,right:r.right,y:r.y,bottom:r.bottom,w:r.width,scroll:e.scrollWidth,client:e.clientWidth};};
        return {card:d(el),header:d(el.querySelector('.hr-days-header')),label:d(el.querySelector('.hr-days-label')),count:d(el.querySelector('.hr-days-count')),track:d(el.querySelector('.history-days-progress')),fill:d(el.querySelector('#historyDaysProgressFill')),caption:d(el.querySelector('.hr-days-caption')),iconLoaded:el.querySelector('img').complete&&el.querySelector('img').naturalWidth>0};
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
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
