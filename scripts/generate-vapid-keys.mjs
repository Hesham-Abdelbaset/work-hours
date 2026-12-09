import { generateKeyPairSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const configPath = "wrangler.preview.toml";
let config = readFileSync(configPath, "utf8");
const existing = config.match(/^VAPID_PUBLIC_KEY\s*=\s*"([^"]*)"/m)?.[1] || "";
if (existing && !process.argv.includes("--force")) {
  console.error("A VAPID public key is already configured. Use --force only when intentionally rotating the key.");
  process.exit(1);
}
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateDer = privateKey.export({ format: "der", type: "pkcs8" });
const jwk = publicKey.export({ format: "jwk" });
const rawPublic = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]);
const publicValue = rawPublic.toString("base64url");
if (/^VAPID_PUBLIC_KEY\s*=/m.test(config)) {
  config = config.replace(/^VAPID_PUBLIC_KEY\s*=.*$/m, 'VAPID_PUBLIC_KEY = "' + publicValue + '"');
} else {
  config = config.replace(/(\[vars\]\s*)/, '$1VAPID_PUBLIC_KEY = "' + publicValue + '"\n');
}
writeFileSync(configPath, config);
console.log("تم إنشاء مفاتيح VAPID وتحديث wrangler.preview.toml بالمفتاح العام.");
console.log("الآن انسخ السطر التالي بالكامل كقيمة سر VAPID_PRIVATE_KEY:");
console.log(privateDer.toString("base64"));
console.log("لا تشارك المفتاح الخاص ولا تحفظه في GitHub. لا تشغّل هذا السكربت مرة أخرى بعد إعداد المفتاح إلا إذا كنت تريد تدويره.");
