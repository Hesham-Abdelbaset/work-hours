package com.itsheco.workhours;

import android.net.Uri;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import androidx.annotation.NonNull;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.ads.mobile.sdk.MobileAds;
import com.google.android.libraries.ads.mobile.sdk.banner.AdSize;
import com.google.android.libraries.ads.mobile.sdk.banner.AdView;
import com.google.android.libraries.ads.mobile.sdk.banner.BannerAd;
import com.google.android.libraries.ads.mobile.sdk.banner.BannerAdRequest;
import com.google.android.libraries.ads.mobile.sdk.common.AdLoadCallback;
import com.google.android.libraries.ads.mobile.sdk.common.LoadAdError;
import com.google.android.libraries.ads.mobile.sdk.initialization.InitializationConfig;
import com.google.android.ump.ConsentInformation;
import com.google.android.ump.ConsentRequestParameters;
import com.google.android.ump.UserMessagingPlatform;

/** Native anchored banner. No ads on web, remote preview, or before UMP consent. */
@CapacitorPlugin(name = "WorkHoursAdMob")
public class WorkHoursAdMobPlugin extends Plugin {
    private ConsentInformation consent;
    private FrameLayout slot;
    private AdView adView;
    private WebView webView;
    private boolean wanted, consentUpdating, consentUpdated, formShowing, consentComplete;
    private boolean initializing, sdkReady, destroyed;
    private int generation;
    private int requestWidth;
    private final View.OnLayoutChangeListener resizeListener = (v, l, t, r, b, ol, ot, or, ob) -> {
        if (wanted && r - l != or - ol && r - l > 0) {
            clearAd();
            maybeLoad();
        }
    };

    private boolean allowedOrigin() {
        if (destroyed || "disabled".equals(BuildConfig.ADMOB_MODE)) return false;
        try {
            String raw = getBridge().getWebView().getUrl();
            if (raw == null) return false;
            Uri url = Uri.parse(raw);
            String path = url.getPath();
            return "https".equals(url.getScheme()) && "localhost".equals(url.getHost())
                && (url.getPort() == -1 || url.getPort() == 443)
                && ("/".equals(path) || "/index.html".equals(path));
        } catch (RuntimeException ex) {
            return false;
        }
    }

    private boolean privacyRequired() {
        return consent != null && consent.getPrivacyOptionsRequirementStatus()
            == ConsentInformation.PrivacyOptionsRequirementStatus.REQUIRED;
    }

    private JSObject state() {
        JSObject result = new JSObject();
        result.put("enabled", allowedOrigin());
        result.put("testMode", "test".equals(BuildConfig.ADMOB_MODE));
        result.put("privacyOptionsRequired", privacyRequired());
        result.put("bannerVisible", slot != null && slot.getVisibility() == View.VISIBLE && adView != null);
        return result;
    }

    private void report() {
        if (!destroyed) notifyListeners("statusChanged", state());
    }

    @PluginMethod
    public void status(PluginCall call) {
        getActivity().runOnUiThread(() -> call.resolve(state()));
    }

    @PluginMethod
    public void showHistoryBanner(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!allowedOrigin()) { call.resolve(state()); return; }
            wanted = true;
            if (webView == null) {
                webView = getBridge().getWebView();
                webView.addOnLayoutChangeListener(resizeListener);
            }
            requestConsent();
            call.resolve(state());
        });
    }

    @PluginMethod
    public void hideBanner(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            wanted = false;
            clearAd();
            call.resolve(state());
        });
    }

    private void requestConsent() {
        if (!wanted || !allowedOrigin() || consentUpdating || formShowing) return;
        if (consent == null) consent = UserMessagingPlatform.getConsentInformation(getContext());
        if (consentUpdated) { presentConsentIfNeeded(); return; }
        consentUpdating = true;
        consent.requestConsentInfoUpdate(getActivity(), new ConsentRequestParameters.Builder().build(),
            () -> getActivity().runOnUiThread(() -> {
                consentUpdating = false;
                if (destroyed) return;
                consentUpdated = true;
                report();
                presentConsentIfNeeded();
            }), error -> getActivity().runOnUiThread(() -> {
                consentUpdating = false;
                // Fail closed on update failure. App remains usable with no banner.
                if (destroyed) return;
                consentUpdated = false;
                consentComplete = false;
                clearAd();
                report();
            }));
    }

    private void presentConsentIfNeeded() {
        if (!wanted || !allowedOrigin() || formShowing) return;
        if (consentComplete) { initializeOrLoad(); return; }
        formShowing = true;
        UserMessagingPlatform.loadAndShowConsentFormIfRequired(getActivity(), error ->
            getActivity().runOnUiThread(() -> {
                formShowing = false;
                if (destroyed) return;
                consentComplete = error == null && consent.canRequestAds();
                report();
                if (consentComplete) initializeOrLoad();
            }));
    }

    @PluginMethod
    public void showPrivacyOptions(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!allowedOrigin() || !privacyRequired() || formShowing) {
                call.resolve(state()); return;
            }
            clearAd();
            formShowing = true;
            UserMessagingPlatform.showPrivacyOptionsForm(getActivity(), error ->
                getActivity().runOnUiThread(() -> {
                    formShowing = false;
                    if (destroyed) { call.reject("Activity closed"); return; }
                    consentComplete = error == null && consent.canRequestAds();
                    report();
                    if (error != null) call.reject("Privacy options unavailable");
                    else call.resolve(state());
                    if (consentComplete) initializeOrLoad();
                }));
        });
    }

    private void initializeOrLoad() {
        if (!wanted || !allowedOrigin() || !consentComplete || !consent.canRequestAds()) return;
        if (sdkReady) { maybeLoad(); return; }
        if (initializing) return;
        initializing = true;
        // The SDK may preload during initialization: never initialize before consent.
        new Thread(() -> {
            try {
                MobileAds.initialize(getActivity(), new InitializationConfig.Builder(BuildConfig.ADMOB_APP_ID).build(),
                    status -> getActivity().runOnUiThread(() -> {
                        initializing = false;
                        if (destroyed) return;
                        sdkReady = true;
                        maybeLoad();
                    }));
            } catch (RuntimeException ex) {
                getActivity().runOnUiThread(() -> { initializing = false; report(); });
            }
        }, "work-hours-admob-init").start();
    }

    private int dp(int n) {
        return Math.round(n * getContext().getResources().getDisplayMetrics().density);
    }

    // Replace the WebView in its existing parent with a weighted vertical layout.
    // The banner occupies real layout space ABOVE the WebView; it cannot overlay
    // the calculator, the fixed bottom navigation, or system gesture area.
    private boolean ensureSlot() {
        if (slot != null) return true;
        if (webView == null || !(webView.getParent() instanceof ViewGroup)) return false;
        ViewGroup parent = (ViewGroup) webView.getParent();
        int index = parent.indexOfChild(webView);
        ViewGroup.LayoutParams oldParams = webView.getLayoutParams();
        if (index < 0 || oldParams == null) return false;
        LinearLayout frame = new LinearLayout(getContext());
        frame.setOrientation(LinearLayout.VERTICAL);
        FrameLayout container = new FrameLayout(getContext());
        container.setPadding(0, dp(6), 0, dp(10));
        container.setVisibility(View.GONE);
        frame.addView(container, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        parent.removeView(webView);
        frame.addView(webView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        parent.addView(frame, index, oldParams);
        slot = container;
        return true;
    }

    private void maybeLoad() {
        if (!wanted || !allowedOrigin() || !sdkReady || !consentComplete || !consent.canRequestAds()
            || formShowing || adView != null || webView == null) return;
        int width = (int)(webView.getWidth() / getContext().getResources().getDisplayMetrics().density) - 16;
        if (width < 320 || !ensureSlot()) return;
        requestWidth = width;
        final int attempt = ++generation;
        final AdView view = new AdView(getActivity());
        adView = view;
        slot.setVisibility(View.GONE);
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        slot.addView(view, params);
        AdSize size = AdSize.getLargeAnchoredAdaptiveBannerAdSize(getActivity(), width);
        BannerAdRequest request = new BannerAdRequest.Builder(BuildConfig.ADMOB_BANNER_ID, size).build();
        view.loadAd(request, new AdLoadCallback<BannerAd>() {
            @Override public void onAdLoaded(@NonNull BannerAd ad) {
                getActivity().runOnUiThread(() -> {
                    if (attempt != generation || view != adView) return;
                    if (!wanted || !allowedOrigin() || !consent.canRequestAds()) { clearAd(); return; }
                    slot.setVisibility(View.VISIBLE);
                    report();
                });
            }
            @Override public void onAdFailedToLoad(@NonNull LoadAdError error) {
                getActivity().runOnUiThread(() -> {
                    if (attempt != generation || view != adView) return;
                    clearAd();
                    report();
                });
            }
        });
    }

    private void clearAd() {
        ++generation;
        requestWidth = 0;
        if (slot != null) {
            slot.setVisibility(View.GONE);
            slot.removeAllViews();
        }
        if (adView != null) { adView.destroy(); adView = null; }
    }

    @Override protected void handleOnPause() {
        // Consent form and ad clicks may pause the activity; do not destroy the form.
        // A route/page visibility update will request a new banner after return.
        wanted = false;
        clearAd();
        super.handleOnPause();
    }

    @Override protected void handleOnDestroy() {
        destroyed = true;
        wanted = false;
        clearAd();
        if (webView != null) webView.removeOnLayoutChangeListener(resizeListener);
        super.handleOnDestroy();
    }
}
