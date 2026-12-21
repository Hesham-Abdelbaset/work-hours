import { readFileSync } from "node:fs";
import { readdirSync } from "node:fs";
const dir = new URL("../locales/", import.meta.url);
const files = readdirSync(dir).filter(name => name.endsWith(".json")).sort();
if (files.length !== 3) throw new Error(`Expected exactly 3 locale files, found ${files.length}`);
const locales = files.map(file => ({file, data:JSON.parse(readFileSync(new URL(file,dir),"utf8"))}));
const expected = Object.keys(locales[0].data).sort();
let failed = false;
for (const locale of locales.slice(1)) {
  const keys = Object.keys(locale.data).sort();
  const missing = expected.filter(key => !keys.includes(key));
  const extra = keys.filter(key => !expected.includes(key));
  if (missing.length || extra.length) {
    failed = true;
    console.error(`${locale.file}: missing=[${missing.join(", ")}] extra=[${extra.join(", ")}]`);
  }
}
if (failed) process.exit(1);
console.log(`PASS: ${expected.length} translation keys are present in all ${files.length} locales.`);
