import { cp, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'www');

const files = [
  'index.html',
  'welcome.html',
  'settings.html',
  'styles.css',
  'activity-overlay.css',
  'activity-overlay.js',
  'legal.css',
  'legal.js',
  'app.js',
  'account-client.js',
  'native-api.js',
  'play-billing-client.js',
  'onboarding-policy.js',
  'i18n.js',
  'license-client.js',
  'work-hours-core.js',
  'install.js',
  'manifest.webmanifest',
  'icon.svg',
  'my-photo.jpg',
  'sw.js'
];

const directories = [
  'locales',
  'fonts',
  'icons',
  'about',
  'contact',
  'cookies',
  'delete-account',
  'faq',
  'guide',
  'privacy',
  'terms',
  'work-hours',
  'vendor'
];

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

for (const file of files) {
  const source = path.join(root, file);
  try {
    await stat(source);
  } catch {
    if (file === 'my-photo.jpg') continue;
    throw new Error(`Required Android web asset is missing: ${file}`);
  }
  await cp(source, path.join(output, file));
}

for (const directory of directories) {
  const source = path.join(root, directory);
  try {
    await stat(source);
  } catch {
    throw new Error(`Required Android asset directory is missing: ${directory}`);
  }
  await cp(source, path.join(output, directory), { recursive: true });
}

const capacitorCore = path.join(root, 'node_modules', '@capacitor', 'core', 'dist', 'capacitor.js');
await cp(capacitorCore, path.join(output, 'vendor', 'capacitor-core.js'));

console.log(`Prepared Capacitor web assets in ${path.relative(root, output)}.`);
console.log('Cloudflare Functions, migrations, Wrangler configs, admin tools, and secrets are not copied.');


