const test=require('node:test'); const assert=require('node:assert/strict'); const fs=require('node:fs'); const source=fs.readFileSync('i18n.js','utf8');
test('language menu is portaled above the fixed bottom navigation',()=>{
 assert.match(source,/function openLanguageMenu\(\)[\s\S]*?document\.body\.appendChild\(menu\)/);
 assert.match(source,/menu\.classList\.add\("is-portaled"\)/);
 assert.match(source,/menu\.style\.top = Math\.min\(window\.innerHeight - 8, rect\.bottom \+ 8\)/);
 assert.match(source,/!wrap\.contains\(event\.target\) && !menu\.contains\(event\.target\)/);
 assert.match(source,/if \(menu\.parentElement !== wrap\) wrap\.appendChild\(menu\)/);
});
