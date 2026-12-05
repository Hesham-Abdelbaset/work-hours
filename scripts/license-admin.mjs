#!/usr/bin/env node
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";

const command = process.argv[2];

if (command === "keygen") {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  console.log("Add this as Cloudflare Worker secret LICENSE_PRIVATE_KEY_PKCS8:");
  console.log(privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"));
  console.log("\nSet this value in license-client.js as PUBLIC_KEY_SPKI_BASE64:");
  console.log(publicKey.export({ type: "spki", format: "der" }).toString("base64"));
} else if (command === "issue") {
  const key = randomBytes(24).toString("hex").toUpperCase();
  const hash = createHash("sha256").update(key).digest("hex");
  console.log("Give this key to the customer (shown only once):");
  console.log(key);
  console.log("\nRun this SQL against your D1 database:");
  console.log("INSERT INTO licenses (license_hash, status, max_devices, created_at, note) VALUES ('" + hash + "', 'active', 1, " + Date.now() + ", 'Lifetime customer');");
} else {
  console.log("Usage: node scripts/license-admin.mjs keygen | issue");
  process.exitCode = 1;
}
