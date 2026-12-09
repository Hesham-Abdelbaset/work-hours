import { generateKeyPairSync } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateDer = privateKey.export({ format: "der", type: "pkcs8" });
const jwk = publicKey.export({ format: "jwk" });
const rawPublic = Buffer.concat([
  Buffer.from([4]),
  Buffer.from(jwk.x, "base64url"),
  Buffer.from(jwk.y, "base64url")
]);
console.log("VAPID_PRIVATE_KEY (paste this into: npx wrangler secret put VAPID_PRIVATE_KEY --config wrangler.preview.toml)");
console.log(privateDer.toString("base64"));
console.log("");
console.log("VAPID_PUBLIC_KEY (put this value in wrangler.preview.toml):");
console.log(rawPublic.toString("base64url"));
