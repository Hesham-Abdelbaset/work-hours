import { cp, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'preview-dist');
const files = ['index.html','activity-overlay.js','activity-overlay.css','welcome.html','settings.html','styles.css','legal.css','legal.js','app.js','account-client.js','native-api.js','play-billing-client.js','onboarding-policy.js','i18n.js','license-client.js','work-hours-core.js','install.js','manifest.webmanifest','icon.svg','my-photo.jpg','sw.js','_headers','app-ads.txt'];
const optionalFiles = new Set(['my-photo.jpg']);
const directories = ['locales','fonts','icons','about','admin','contact','cookies','delete-account','faq','guide','privacy','terms','work-hours','vendor'];
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of files) {
 const source = path.join(root, file);
 try { await stat(source); } catch { if (optionalFiles.has(file)) continue; throw new Error('Required Preview asset is missing: ' + file); }
 await cp(source, path.join(output, file));
}
for (const directory of directories) {
 const source = path.join(root, directory);
 try { await stat(source); } catch { throw new Error('Required Preview asset directory is missing: ' + directory); }
 await cp(source, path.join(output, directory), { recursive: true });
}
console.log('Prepared Cloudflare Preview assets in preview-dist.');


