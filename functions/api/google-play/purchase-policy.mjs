// Contract for a trusted Android Publisher API response. Not an HTTP endpoint.
// A client-supplied purchase JSON must NEVER be passed to this function as evidence.
export const PLAY_PACKAGE_ID = "com.itsheco.workhours";
export const PLAY_LIFETIME_PRODUCT = "work_hours_lifetime";

const reject = reason => ({ eligible: false, reason });

export function evaluateVerifiedPlayPurchase(purchase, expectedAccountId, { allowTest = false } = {}) {
  if (!/^[a-f0-9]{64}$/.test(expectedAccountId || "")) return reject("invalid_account");
  if (!purchase || typeof purchase !== "object") return reject("invalid_response");
  if (purchase.purchaseStateContext?.purchaseState !== "PURCHASED") return reject("not_purchased");
  if (purchase.obfuscatedExternalAccountId !== expectedAccountId) return reject("wrong_account");
  if (purchase.testPurchaseContext != null && !allowTest) return reject("test_purchase");
  if (!Array.isArray(purchase.productLineItem) || purchase.productLineItem.length !== 1) return reject("invalid_items");
  const line = purchase.productLineItem[0];
  if (line?.productId !== PLAY_LIFETIME_PRODUCT) return reject("wrong_product");
  const offer = line.productOfferDetails;
  if (!offer || offer.quantity !== 1 || offer.refundableQuantity !== 1) return reject("invalid_quantity_or_refund");
  if (offer.rentOfferDetails || offer.preorderOfferDetails) return reject("not_lifetime");
  if (offer.consumptionState !== "CONSUMPTION_STATE_YET_TO_BE_CONSUMED") return reject("consumed_or_unknown");
  const acknowledgement = purchase.acknowledgementState;
  if (!["ACKNOWLEDGEMENT_STATE_PENDING", "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED"].includes(acknowledgement)) return reject("invalid_acknowledgement");
  // Eligible is NOT a license grant. Persist the purchase token hash and account entitlement
  // atomically, reject ownership changes, then acknowledge on the authenticated backend.
  return { eligible: true, acknowledgeAfterCommit: acknowledgement === "ACKNOWLEDGEMENT_STATE_PENDING" };
}
