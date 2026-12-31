const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.join(__dirname,"..");
const read=file=>fs.readFileSync(path.join(root,file),"utf8");
test("fresh activity overlay replaces all legacy loader markup and assets",()=>{
  for(const file of ["index.html","settings.html"]){
    const html=read(file);
    assert.match(html,/id="workHoursActivity"/);
    assert.doesNotMatch(html,/workHoursProgress|wh-progress|whProgressTitle|whProgressRetry/);
    assert.match(html,/activity-overlay\.css/);
    assert.match(html,/activity-overlay\.js/);
  }
  assert.equal(fs.existsSync(path.join(root,"progress-loader.js")),false);
  assert.equal(fs.existsSync(path.join(root,"progress-loader.css")),false);
});
test("new activity visual contains no text, brand image, or legacy progress bar",()=>{
  const html=read("index.html");
  const start=html.indexOf('id="workHoursActivity"');
  const end=html.indexOf("</div></div>",start)+12;
  const visual=html.slice(start,end);
  assert.doesNotMatch(visual,/<(img|svg|progress|button|p|strong)\b/i);
  assert.doesNotMatch(visual,/wh-loader|work hours|loading|progress/i);
});
test("new activity runtime preserves account, license, route, and reload lifecycle hooks",()=>{
  const js=read("activity-overlay.js");
  for(const event of ["workhours:login-complete","workhours:license-ready","workhours:route-ready"])assert.ok(js.includes(event));
  for(const api of ["begin","run","finishBoot","isBooting"])assert.ok(js.includes(api));
});
test("reload keeps one continuous boot overlay without session carry duplication",()=>{
  const js=read("activity-overlay.js");
  assert.doesNotMatch(js,/whActivityReloadCarry|reloadToken/);
  assert.match(js,/addEventListener\("beforeunload"/);
  assert.match(js,/Array\.from\(active\.values\(\)\)\.includes\("reload"\)/);
  assert.match(js,/const active=new Map\(\)/);
  assert.match(js,/bootActive=true/);
});
test("welcome startup retains its original branded loader before intro slides",()=>{
  const welcome=read("welcome.html");
  assert.match(welcome,/id="whStartupLoader"[^>]*role="status"/);
  assert.match(welcome,/<img src="icons\/wh-loader\.svg"/);
  assert.equal(fs.existsSync(path.join(root,"icons","wh-loader.svg")),true);
  const sw=read("sw.js");
  assert.match(sw,/icons\/wh-loader\.svg/);
  assert.match(sw,/activity-overlay\.js/);
});
