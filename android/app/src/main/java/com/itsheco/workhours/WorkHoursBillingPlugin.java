package com.itsheco.workhours;

import com.android.billingclient.api.*;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Collections;
import java.util.List;

/** Read-only product discovery. Real checkout is deliberately unavailable until
 * the authenticated server can verify, attach, acknowledge and revoke purchases. */
@CapacitorPlugin(name = "WorkHoursBilling")
public class WorkHoursBillingPlugin extends Plugin {
    private static final String PRODUCT_ID = "work_hours_lifetime";
    private BillingClient client;

    @PluginMethod
    public void getLifetimeProduct(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (client == null) {
                client = BillingClient.newBuilder(getContext())
                    .setListener((result, purchases) -> { /* checkout not enabled */ })
                    .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
                    .build();
            }
            if (client.isReady()) {
                query(call);
            } else {
                client.startConnection(new BillingClientStateListener() {
                    @Override public void onBillingSetupFinished(BillingResult result) {
                        if (result.getResponseCode() == BillingClient.BillingResponseCode.OK) query(call);
                        else call.reject("Google Play Billing unavailable", "BILLING_UNAVAILABLE");
                    }
                    @Override public void onBillingServiceDisconnected() {
                        // Never infer entitlement from a disconnected billing service.
                    }
                });
            }
        });
    }

    private void query(PluginCall call) {
        QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
            .setProductList(Collections.singletonList(QueryProductDetailsParams.Product.newBuilder()
                .setProductId(PRODUCT_ID)
                .setProductType(BillingClient.ProductType.INAPP).build())).build();
        client.queryProductDetailsAsync(params, (result, details) -> {
            if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                call.reject("Unable to query Google Play product", "PRODUCT_QUERY_FAILED");
                return;
            }
            List<ProductDetails> products = details.getProductDetailsList();
            JSObject response = new JSObject();
            response.put("available", false);
            response.put("checkoutEnabled", false);
            for (ProductDetails product : products) {
                if (!PRODUCT_ID.equals(product.getProductId())) continue;
                ProductDetails.OneTimePurchaseOfferDetails offer = product.getOneTimePurchaseOfferDetails();
                if (offer == null) continue;
                response.put("available", true);
                response.put("productId", PRODUCT_ID);
                response.put("formattedPrice", offer.getFormattedPrice());
                response.put("currency", offer.getPriceCurrencyCode());
                break;
            }
            call.resolve(response);
        });
    }

    @Override protected void handleOnDestroy() {
        if (client != null) client.endConnection();
        client = null;
        super.handleOnDestroy();
    }
}
