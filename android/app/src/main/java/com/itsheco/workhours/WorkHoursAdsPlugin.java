package com.itsheco.workhours;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.print.PrintAttributes;
import android.print.PrintJob;
import android.print.PrintManager;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.ads.AdError;
import com.google.android.gms.ads.AdRequest;
import com.google.android.gms.ads.FullScreenContentCallback;
import com.google.android.gms.ads.LoadAdError;
import com.google.android.gms.ads.MobileAds;
import com.google.android.gms.ads.interstitial.InterstitialAd;
import com.google.android.gms.ads.interstitial.InterstitialAdLoadCallback;
import com.google.android.ump.ConsentInformation;
import com.google.android.ump.ConsentRequestParameters;
import com.google.android.ump.UserMessagingPlatform;

/** Native-only interstitials at completed operations, never a prerequisite for saving/printing. */
@CapacitorPlugin(name = "WorkHoursAds")
public class WorkHoursAdsPlugin extends Plugin {
    private static final String TAG = "WorkHoursAds";
    private static final String TEST_UNIT = "ca-app-pub-3940256099942544/1033173712";
    private static final String SAVE_UNIT = "ca-app-pub-9574674842807392/6311911724";
    private static final String PRINT_UNIT = "ca-app-pub-9574674842807392/5053548213";
    private static final long MAX_AD_AGE = 50 * 60 * 1000L;
    private static final long RETRY_DELAY = 30_000L;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Slot save = new Slot(BuildConfig.DEBUG ? TEST_UNIT : SAVE_UNIT);
    private final Slot print = new Slot(BuildConfig.DEBUG ? TEST_UNIT : PRINT_UNIT);
    private ConsentInformation consent;
    private boolean consentStarted, consentFinished, consentForm, initializing, initialized, showing, destroyed;
    private int generation;
    private PrintJob activePrint;
    private boolean printPaused;
    private boolean printReturning;
    private HistoryBannerController historyBanners;

    private static final class Slot {
        final String unitId;
        InterstitialAd ad;
        long loadedAt, attemptedAt = -RETRY_DELAY;
        boolean loading;
        Slot(String id) { unitId = id; }
    }

    private boolean available() {
        Activity activity = getActivity();
        return !destroyed && activity != null && !activity.isFinishing() && !activity.isDestroyed();
    }
    private boolean foreground() {
        return available() && getActivity().hasWindowFocus();
    }
    private boolean canRequest() {
        return !destroyed && !consentForm && (BuildConfig.DEBUG
            || (consentFinished && consent != null && consent.canRequestAds()));
    }

    private boolean canDisplayHistoryBanner() {
        return foreground() && initialized && canRequest() && !showing
            && activePrint == null && !printReturning;
    }

    @PluginMethod
    public void syncHistoryBanner(PluginCall call) {
        main.post(() -> {
            try {
                if (available()) {
                    if (historyBanners == null) historyBanners = new HistoryBannerController(
                        getActivity(), getBridge().getWebView(), this::canDisplayHistoryBanner);
                    historyBanners.update(call);
                }
            } catch (RuntimeException error) {
                hideHistoryBanners();
                Log.w(TAG, "History banner unavailable", error);
            } finally { call.resolve(); }
        });
    }

    @PluginMethod
    public void hideHistoryBanner(PluginCall call) {
        main.post(() -> {
            if (historyBanners != null) historyBanners.hideFromWeb(call);
            call.resolve();
        });
    }

    private void hideHistoryBanners() {
        if (historyBanners != null) historyBanners.hide();
    }

    @PluginMethod
    public void prepare(PluginCall call) {
        main.post(() -> {
            if (available()) prepareAds();
            call.resolve(privacyStatus());
        });
    }

    private void prepareAds() {
        if (BuildConfig.DEBUG) {
            initializeIfAllowed();
            return;
        }
        if (consentStarted) {
            initializeIfAllowed();
            return;
        }
        consentStarted = true;
        try {
            consent = UserMessagingPlatform.getConsentInformation(getContext());
            consent.requestConsentInfoUpdate(getActivity(), new ConsentRequestParameters.Builder().build(),
                () -> {
                    if (!available()) return;
                    consentForm = true;
                    hideHistoryBanners();
                    UserMessagingPlatform.loadAndShowConsentFormIfRequired(getActivity(), error -> {
                        consentForm = false;
                        consentFinished = true;
                        notifyListeners("privacyStatusChanged", privacyStatus());
                        initializeIfAllowed();
                    });
                },
                error -> {
                    // UMP can retain a previous valid decision; otherwise ads remain disabled.
                    consentFinished = true;
                    notifyListeners("privacyStatusChanged", privacyStatus());
                    initializeIfAllowed();
                });
        } catch (RuntimeException failure) {
            Log.w(TAG, "Consent setup unavailable", failure);
        }
    }

    private JSObject privacyStatus() {
        JSObject result = new JSObject();
        result.put("required", !BuildConfig.DEBUG && consent != null
            && consent.getPrivacyOptionsRequirementStatus()
                == ConsentInformation.PrivacyOptionsRequirementStatus.REQUIRED);
        return result;
    }

    @PluginMethod
    public void getPrivacyStatus(PluginCall call) {
        main.post(() -> call.resolve(privacyStatus()));
    }

    @PluginMethod
    public void showPrivacyOptions(PluginCall call) {
        main.post(() -> {
            if (!foreground() || consentForm || showing || activePrint != null
                || BuildConfig.DEBUG || consent == null
                || consent.getPrivacyOptionsRequirementStatus()
                    != ConsentInformation.PrivacyOptionsRequirementStatus.REQUIRED) {
                call.resolve(privacyStatus());
                return;
            }
            consentForm = true;
            if (historyBanners != null) historyBanners.clearForPrivacyChange();
            // Never retain ads requested using the old privacy selection.
            generation++;
            for (Slot slot : new Slot[]{save, print}) {
                slot.ad = null;
                slot.loading = false;
                slot.attemptedAt = -RETRY_DELAY;
            }
            try {
                UserMessagingPlatform.showPrivacyOptionsForm(getActivity(), error -> {
                    consentForm = false;
                    notifyListeners("privacyStatusChanged", privacyStatus());
                    initializeIfAllowed();
                    call.resolve(privacyStatus());
                });
            } catch (RuntimeException failure) {
                consentForm = false;
                call.resolve(privacyStatus());
            }
        });
    }

    private void initializeIfAllowed() {
        if (!available() || !canRequest()) return;
        if (initialized) { preload(); return; }
        if (initializing) return;
        initializing = true;
        Activity activity = getActivity();
        new Thread(() -> {
            try {
                MobileAds.initialize(activity.getApplicationContext(), status -> main.post(() -> {
                    initializing = false;
                    initialized = true;
                    preload();
                }));
            } catch (RuntimeException failure) {
                main.post(() -> initializing = false);
                Log.w(TAG, "Ad SDK unavailable", failure);
            }
        }, "work-hours-ads-init").start();
    }

    private void preload() {
        if (!available() || !initialized || !canRequest() || showing) return;
        loadSlot(save);
        loadSlot(print);
    }

    private boolean fresh(Slot slot) {
        return slot.ad != null && SystemClock.elapsedRealtime() - slot.loadedAt < MAX_AD_AGE;
    }

    private void loadSlot(Slot slot) {
        if (fresh(slot) || slot.loading) return;
        slot.ad = null;
        long now = SystemClock.elapsedRealtime();
        if (now - slot.attemptedAt < RETRY_DELAY) return;
        slot.attemptedAt = now;
        slot.loading = true;
        final int requestGeneration = generation;
        try {
            InterstitialAd.load(getActivity(), slot.unitId, new AdRequest.Builder().build(),
                new InterstitialAdLoadCallback() {
                    @Override public void onAdLoaded(InterstitialAd ad) {
                        if (requestGeneration != generation || destroyed) return;
                        slot.loading = false;
                        if (!canRequest()) return;
                        slot.ad = ad;
                        slot.loadedAt = SystemClock.elapsedRealtime();
                    }
                    @Override public void onAdFailedToLoad(LoadAdError error) {
                        if (requestGeneration == generation) slot.loading = false;
                    }
                });
        } catch (RuntimeException failure) {
            slot.loading = false;
            Log.w(TAG, "Ad load unavailable", failure);
        }
    }

    @PluginMethod
    public void afterSave(PluginCall call) {
        main.post(() -> {
            boolean displayed = false;
            if (available()) {
                try { displayed = completedAction(save); }
                catch (RuntimeException failure) { Log.w(TAG, "Save ad skipped", failure); }
            }
            JSObject result = new JSObject();
            result.put("shown", displayed);
            call.resolve(result);
        });
    }

    private boolean completedAction(Slot slot) {
        if (!foreground() || showing || consentForm || activePrint != null || printReturning) return false;
        SharedPreferences prefs = getContext().getSharedPreferences("work_hours_ad_frequency", Context.MODE_PRIVATE);
        long lastShown = prefs.getLong("lastShown", 0);
        int actions = Math.min(2, prefs.getInt("actionsSinceShown", 0) + 1);
        prefs.edit().putInt("actionsSinceShown", actions).apply();
        long now = System.currentTimeMillis();
        // If the ad was not already loaded, do not wait or show a delayed surprise.
        if (!canRequest() || !fresh(slot) || !AdFrequencyGate.canShow(lastShown, actions, now)) {
            prepareAds();
            return false;
        }
        InterstitialAd ad = slot.ad;
        slot.ad = null;
        showing = true;
        hideHistoryBanners();
        try {
            ad.setFullScreenContentCallback(new FullScreenContentCallback() {
                @Override public void onAdShowedFullScreenContent() {
                    prefs.edit().putLong("lastShown", System.currentTimeMillis())
                        .putInt("actionsSinceShown", 0).apply();
                }
                @Override public void onAdDismissedFullScreenContent() {
                    showing = false;
                    preload();
                }
                @Override public void onAdFailedToShowFullScreenContent(AdError error) {
                    showing = false;
                    preload();
                }
            });
            ad.show(getActivity());
            return true;
        } catch (RuntimeException failure) {
            showing = false;
            preload();
            return false;
        }
    }

    /** Android's native print sheet, using the existing history document and print styles. */
    @PluginMethod
    public void printReport(PluginCall call) {
        main.post(() -> {
            if (!foreground() || activePrint != null || printReturning || showing || consentForm) {
                JSObject result = new JSObject();
                result.put("started", false);
                call.resolve(result);
                return;
            }
            try {
                PrintManager manager = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                if (manager == null) throw new IllegalStateException("No print service");
                hideHistoryBanners();
                printPaused = false;
                activePrint = manager.print("Work Hours",
                    getBridge().getWebView().createPrintDocumentAdapter("Work Hours"),
                    new PrintAttributes.Builder().build());
                if (activePrint == null) throw new IllegalStateException("Unable to start print job");
                JSObject result = new JSObject();
                result.put("started", true);
                call.resolve(result);
            } catch (RuntimeException failure) {
                activePrint = null;
                printPaused = false;
                call.reject("Unable to start printing", failure);
            }
        });
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        if (historyBanners != null) historyBanners.pause();
        if (activePrint != null) printPaused = true;
        // If the app leaves the foreground again, abandon this return opportunity.
        if (printReturning) printReturning = false;
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (historyBanners != null) historyBanners.resume();
        if (activePrint != null && printPaused) {
            final PrintJob job = activePrint;
            activePrint = null;
            printPaused = false;
            printReturning = true;
            // Android restores focus after onResume. Only a submitted print job
            // qualifies; cancellation, failures and uncertain state are skipped.
            main.postDelayed(() -> {
                if (!printReturning) return;
                printReturning = false;
                if (!foreground()) return;
                try {
                    if (job.isQueued() || job.isStarted() || job.isCompleted()) completedAction(print);
                } catch (RuntimeException ignored) { }
            }, 350);
        } else {
            preload();
        }
    }

    @Override
    protected void handleOnDestroy() {
        destroyed = true;
        generation++;
        main.removeCallbacksAndMessages(null);
        if (historyBanners != null) { historyBanners.destroy(); historyBanners = null; }
        save.ad = null;
        print.ad = null;
        activePrint = null;
        super.handleOnDestroy();
    }
}
