import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateVerifiedPlayPurchase as evaluate, PLAY_LIFETIME_PRODUCT } from "../functions/api/google-play/purchase-policy.mjs";

const account = "a".repeat(64);
const sample = () => ({
  purchaseStateContext: { purchaseState: "PURCHASED" },
  obfuscatedExternalAccountId: account,
  productLineItem: [{ productId: PLAY_LIFETIME_PRODUCT, productOfferDetails: { quantity: 1, refundableQuantity: 1, consumptionState: "CONSUMPTION_STATE_YET_TO_BE_CONSUMED" } }],
  acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING"
});
test("eligible purchase requires backend commit before acknowledgement", () => {
  assert.deepEqual(evaluate(sample(), account), { eligible: true, acknowledgeAfterCommit: true });
  const p = sample(); p.acknowledgementState = "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED";
  assert.deepEqual(evaluate(p, account), { eligible: true, acknowledgeAfterCommit: false });
});
test("reject pending, cancelled and wrong account", () => {
  for (const state of ["PENDING", "CANCELLED", undefined]) {
    const p = sample(); p.purchaseStateContext.purchaseState = state;
    assert.equal(evaluate(p, account).eligible, false);
  }
  assert.equal(evaluate(sample(), "b".repeat(64)).reason, "wrong_account");
});
test("reject wrong SKU, quantity, refunded, consumed and unknown states", () => {
  const wrong = sample(); wrong.productLineItem[0].productId = "other";
  assert.equal(evaluate(wrong, account).eligible, false);
  for (const changes of [{quantity: 2}, {refundableQuantity: 0}, {consumptionState: "CONSUMPTION_STATE_CONSUMED"}, {consumptionState: undefined}, {rentOfferDetails: {}}]) {
    const p = sample(); Object.assign(p.productLineItem[0].productOfferDetails, changes);
    assert.equal(evaluate(p, account).eligible, false);
  }
});
test("test purchases fail closed unless explicitly authorized in an isolated test", () => {
  const p = sample(); p.testPurchaseContext = {};
  assert.equal(evaluate(p, account).eligible, false);
  assert.equal(evaluate(p, account, {allowTest:true}).eligible, true);
});
test("malformed and unbound purchases never qualify", () => {
  assert.equal(evaluate(null, account).eligible, false);
  assert.equal(evaluate(sample(), "").eligible, false);
  const p = sample(); delete p.obfuscatedExternalAccountId;
  assert.equal(evaluate(p, account).eligible, false);
});
