package com.itsheco.workhours;

import com.android.billingclient.api.*;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URI;
import java.util.Collections;
import java.util.List;

@CapacitorPlugin(name="WorkHoursBilling")
public class WorkHoursBillingPlugin extends Plugin implements PurchasesUpdatedListener {
    private static final String SKU="work_hours_lifetime";
    private BillingClient client;
    private boolean purchasing=false;

    private boolean trusted() {
        try {
            URI uri=URI.create(getBridge().getWebView().getUrl());
            return !BuildConfig.DEBUG && "https".equals(uri.getScheme()) && "localhost".equals(uri.getHost()) && uri.getPort()==-1;
        }catch(Exception e){return false;}
    }
    private void ready(PluginCall call,Runnable task) {
        getActivity().runOnUiThread(()->{
            if(!trusted()){call.reject("Play release required");return;}
            if(client==null)client=BillingClient.newBuilder(getActivity()).setListener(this)
                .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
                .enableAutoServiceReconnection().build();
            if(client.isReady()){task.run();return;}
            client.startConnection(new BillingClientStateListener(){
                @Override public void onBillingSetupFinished(BillingResult result){
                    getActivity().runOnUiThread(()->{
                        if(result.getResponseCode()==BillingClient.BillingResponseCode.OK)task.run();
                        else call.reject("Google Play billing unavailable");
                    });
                }
                @Override public void onBillingServiceDisconnected(){}
            });
        });
    }
    private interface ProductCallback{void receive(ProductDetails product,ProductDetails.OneTimePurchaseOfferDetails offer);}
    private void product(PluginCall call,ProductCallback callback) {
        QueryProductDetailsParams params=QueryProductDetailsParams.newBuilder().setProductList(Collections.singletonList(
            QueryProductDetailsParams.Product.newBuilder().setProductId(SKU).setProductType(BillingClient.ProductType.INAPP).build())).build();
        client.queryProductDetailsAsync(params,(result,details)->getActivity().runOnUiThread(()->{
            if(result.getResponseCode()!=BillingClient.BillingResponseCode.OK||details.getProductDetailsList().size()!=1){
                call.reject("Lifetime product unavailable");return;
            }
            ProductDetails item=details.getProductDetailsList().get(0);
            List<ProductDetails.OneTimePurchaseOfferDetails> offers=item.getOneTimePurchaseOfferDetailsList();
            if(offers==null||offers.size()!=1){call.reject("Configure one lifetime purchase option");return;}
            callback.receive(item,offers.get(0));
        }));
    }
    @PluginMethod public void getProduct(PluginCall call){
        ready(call,()->product(call,(item,offer)->{
            JSObject result=new JSObject();result.put("productId",SKU);result.put("price",offer.getFormattedPrice());call.resolve(result);
        }));
    }
    @PluginMethod public void purchase(PluginCall call){
        String key=call.getString("accountKey","");
        if(!key.matches("[a-f0-9]{64}")){call.reject("Verified account required");return;}
        ready(call,()->product(call,(item,offer)->{
            if(purchasing){call.reject("Purchase already open");return;}
            BillingFlowParams.ProductDetailsParams.Builder itemParams=BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(item);
            if(offer.getOfferToken()!=null&&!offer.getOfferToken().isEmpty())itemParams.setOfferToken(offer.getOfferToken());
            purchasing=true;
            BillingResult result=client.launchBillingFlow(getActivity(),BillingFlowParams.newBuilder().setObfuscatedAccountId(key)
                .setProductDetailsParamsList(Collections.singletonList(itemParams.build())).build());
            if(result.getResponseCode()!=BillingClient.BillingResponseCode.OK)purchasing=false;
            JSObject data=new JSObject();data.put("code",result.getResponseCode());call.resolve(data);
        }));
    }
    @PluginMethod public void owned(PluginCall call){
        ready(call,()->client.queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.INAPP).build(),(result,purchases)->{
            if(result.getResponseCode()!=BillingClient.BillingResponseCode.OK){call.reject("Unable to restore purchases");return;}
            JSArray items=new JSArray();
            for(Purchase purchase:purchases)if(purchase.getProducts().contains(SKU)){
                JSObject row=new JSObject();row.put("pending",purchase.getPurchaseState()==Purchase.PurchaseState.PENDING);
                if(purchase.getPurchaseState()==Purchase.PurchaseState.PURCHASED)row.put("token",purchase.getPurchaseToken());
                items.put(row);
            }
            JSObject data=new JSObject();data.put("purchases",items);call.resolve(data);
        }));
    }
    @Override public void onPurchasesUpdated(BillingResult result,List<Purchase> purchases){
        purchasing=false;
        JSObject event=new JSObject();event.put("code",result.getResponseCode());notifyListeners("purchaseUpdated",event);
    }
    @Override protected void handleOnDestroy(){
        if(client!=null)client.endConnection();
        super.handleOnDestroy();
    }
}
