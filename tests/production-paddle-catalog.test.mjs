import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
const catalog=JSON.parse(await readFile(new URL('../config/production-paddle-catalog.json',import.meta.url),'utf8'));
const template=await readFile(new URL('../wrangler.production.toml.example',import.meta.url),'utf8');
test('owner supplied catalog identifiers and release template match; actual checkout is not configured',()=>{
  assert.equal(catalog.environment,'production');
  assert.match(catalog.productId,/^pro_[a-z0-9]{26}$/);
  assert.match(catalog.priceId,/^pri_[a-z0-9]{26}$/);
  assert.deepEqual([catalog.currency,catalog.unitAmountMinor,catalog.taxMode,catalog.billingCycle,catalog.appTrialDays,catalog.checkoutEnabled,catalog.catalogVerifiedViaApi],['USD',599,'internal',null,7,false,false]);
  assert.deepEqual(catalog.quantity,{minimum:1,maximum:1});
  assert(template.includes('PADDLE_PRODUCT_ID = "'+catalog.productId+'"'));
  assert(template.includes('PADDLE_PRICE_ID = "'+catalog.priceId+'"'));
  assert.match(template,/^PADDLE_CLIENT_TOKEN = "REPLACE_WITH_LIVE_PUBLIC_CLIENT_TOKEN"$/m);
  assert.match(template,/^database_id = "REPLACE_WITH_VERIFIED_PRODUCTION_D1_ID"$/m);
});
