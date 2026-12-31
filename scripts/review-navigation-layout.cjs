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
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
