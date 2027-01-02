package com.itsheco.workhours;

import android.app.Activity;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.FrameLayout;
import com.getcapacitor.PluginCall;
import com.google.android.gms.ads.AdListener;
import com.google.android.gms.ads.AdRequest;
import com.google.android.gms.ads.AdSize;
import com.google.android.gms.ads.AdView;
import com.google.android.gms.ads.LoadAdError;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.BooleanSupplier;

/**
 * Native AdViews positioned within the three reserved History slots.
 * Only an entirely visible, settled slot may receive an ad. The WebView
 * renews a short geometry lease; navigation, scrolling, dialogs, printing,
 * lifecycle changes and missing leases hide the overlay instead of covering UI.
 */
final class HistoryBannerController {
    static final String TEST_UNIT = "ca-app-pub-3940256099942544/9214589741";
    private static final long LEASE_MS = 850;
    private static final long RETRY_MS = 60_000;
    private static final int MAX_HEIGHT_DP = 60;
    private final Activity activity;
    private final WebView web;
    private final BooleanSupplier allowed;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, Slot> slots = new LinkedHashMap<>();
    private FrameLayout overlay;
    private Candidate candidate;
    private long leaseUntil;
    private double latestRevision;
    private boolean destroyed;
    private final Runnable expiry = () -> {
        if (SystemClock.elapsedRealtime() >= leaseUntil) hide();
    };

    private static final class Slot {
        final String unit;
        FrameLayout host;
        AdView view;
        int widthDp, heightDp;
        boolean loaded;
        long attemptedAt = -RETRY_MS;
        Slot(String unit) { this.unit = BuildConfig.DEBUG ? TEST_UNIT : unit; }
    }

    private static final class Candidate {
        final Slot slot;
        final double x, y, w, h, vw, vh;
        Candidate(Slot slot, double x, double y, double w, double h, double vw, double vh) {
            this.slot = slot; this.x = x; this.y = y; this.w = w; this.h = h;
            this.vw = vw; this.vh = vh;
        }
    }

    HistoryBannerController(Activity activity, WebView web, BooleanSupplier allowed) {
        this.activity = activity;
        this.web = web;
        this.allowed = allowed;
        slots.put("history-summary", new Slot("ca-app-pub-9574674842807392/1243341897"));
        slots.put("history-weekly", new Slot("ca-app-pub-9574674842807392/2388902607"));
        slots.put("history-records", new Slot("ca-app-pub-9574674842807392/4802624590"));
    }

    void update(PluginCall call) {
        if (!acceptRevision(call)) return;
        Slot slot = slots.get(call.getString("placement"));
        double x = number(call, "x"), y = number(call, "y");
        double w = number(call, "width"), h = number(call, "height");
        double vw = number(call, "viewportWidth"), vh = number(call, "viewportHeight");
        if (slot == null || !BannerGeometry.validCssRect(x, y, w, h, vw, vh)) {
            hide(); return;
        }
        candidate = new Candidate(slot, x, y, w, h, vw, vh);
        leaseUntil = SystemClock.elapsedRealtime() + LEASE_MS;
        main.removeCallbacks(expiry);
        main.postDelayed(expiry, LEASE_MS + 10);
        render();
    }

    void hideFromWeb(PluginCall call) {
        if (acceptRevision(call)) hide();
    }

    private boolean acceptRevision(PluginCall call) {
        double revision = number(call, "revision");
        if (!Double.isFinite(revision) || revision <= latestRevision || destroyed) return false;
        latestRevision = revision;
        return true;
    }

    private static double number(PluginCall call, String key) {
        // JSON encodes epoch-sized revisions as Long; PluginCall.getDouble()
        // does not accept Long on all Capacitor versions.
        Object value = call.getData().opt(key);
        return value instanceof Number ? ((Number)value).doubleValue() : Double.NaN;
    }

    private void ensureOverlay() {
        if (overlay != null) return;
        overlay = new FrameLayout(activity);
        overlay.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        overlay.setClickable(false);
        overlay.setFocusable(false);
        overlay.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        activity.addContentView(overlay, new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        // No ad is allowed until the overlay itself has received its final bounds.
        overlay.addOnLayoutChangeListener((v, l, t, r, b, oldL, oldT, oldR, oldB) -> {
            if (l != oldL || t != oldT || r != oldR || b != oldB) hideViews();
        });
    }

    private void render() {
        Candidate c = candidate;
        if (destroyed || c == null || !allowed.getAsBoolean()
            || SystemClock.elapsedRealtime() >= leaseUntil
            || !web.isShown() || web.getWidth() <= 0 || web.getHeight() <= 0) {
            hideViews();
            return;
        }
        ensureOverlay();
        if (overlay.getWidth() <= 0 || overlay.getHeight() <= 0) { hideViews(); return; }
        double scale = web.getWidth() / c.vw;
        // The coordinate system must match a normal, unzoomed WebView.
        if (!BannerGeometry.matchesViewport(scale, c.vh, web.getHeight())) {
            hideViews(); return;
        }
        int[] webLocation = new int[2], overlayLocation = new int[2];
        web.getLocationOnScreen(webLocation);
        overlay.getLocationOnScreen(overlayLocation);
        int x = webLocation[0] - overlayLocation[0] + (int)Math.ceil(c.x * scale);
        int y = webLocation[1] - overlayLocation[1] + (int)Math.ceil(c.y * scale);
        int w = (int)Math.floor(c.w * scale) - 2;
        int h = (int)Math.floor(c.h * scale) - 2;
        if (!BannerGeometry.fitsPixels(x, y, w, h, overlay.getWidth(), overlay.getHeight())) {
            hideViews(); return;
        }
        float density = activity.getResources().getDisplayMetrics().density;
        // A four-dp bucket prevents redundant ad requests from fractional rounding.
        int widthDp = ((int)Math.floor(w / density) / 4) * 4;
        int heightDp = Math.min(MAX_HEIGHT_DP, (int)Math.floor(h / density));
        if (widthDp < 120 || heightDp < 32) { hideViews(); return; }

        Slot s = c.slot;
        for (Slot other : slots.values()) {
            if (other != s && other.host != null) other.host.setVisibility(View.INVISIBLE);
        }
        if (s.view != null && (s.widthDp != widthDp || s.heightDp != heightDp)) destroySlot(s, true);
        if (s.view == null && SystemClock.elapsedRealtime() - s.attemptedAt >= RETRY_MS) {
            createSlot(s, widthDp, heightDp);
        }
        if (s.host == null) return;
        FrameLayout.LayoutParams layout = (FrameLayout.LayoutParams) s.host.getLayoutParams();
        if (layout.width != w || layout.height != h || layout.leftMargin != x || layout.topMargin != y) {
            layout = new FrameLayout.LayoutParams(w, h, Gravity.TOP | Gravity.LEFT);
            layout.leftMargin = x;
            layout.topMargin = y;
            s.host.setLayoutParams(layout);
        }
        // Never display an unfilled view. The SDK determines the adaptive creative height.
        s.host.setVisibility(s.loaded ? View.VISIBLE : View.INVISIBLE);
    }

    private void createSlot(Slot s, int widthDp, int heightDp) {
        s.attemptedAt = SystemClock.elapsedRealtime();
        s.widthDp = widthDp;
        s.heightDp = heightDp;
        s.loaded = false;
        FrameLayout host = new FrameLayout(activity);
        host.setVisibility(View.INVISIBLE);
        host.setClickable(false);
        host.setFocusable(false);
        overlay.addView(host, new FrameLayout.LayoutParams(1, 1, Gravity.TOP | Gravity.LEFT));
        s.host = host;
        AdView ad = new AdView(activity);
        s.view = ad;
        try {
            ad.setAdUnitId(s.unit);
            ad.setAdSize(AdSize.getInlineAdaptiveBannerAdSize(widthDp, heightDp));
            ad.setAdListener(new AdListener() {
                @Override public void onAdLoaded() {
                    if (destroyed || s.view != ad) return;
                    s.loaded = true;
                    // Recheck the lease and current screen before revealing a late response.
                    try { render(); } catch (RuntimeException error) { hide(); }
                }
                @Override public void onAdFailedToLoad(LoadAdError error) {
                    if (s.view != ad) return;
                    destroySlot(s, false);
                }
            });
            host.addView(ad, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
            ad.loadAd(new AdRequest.Builder().build());
        } catch (RuntimeException error) {
            destroySlot(s, false);
        }
    }

    private void hideViews() {
        for (Slot slot : slots.values()) {
            if (slot.host != null) slot.host.setVisibility(View.INVISIBLE);
        }
    }

    void hide() {
        candidate = null;
        leaseUntil = 0;
        main.removeCallbacks(expiry);
        hideViews();
    }

    private void destroySlot(Slot slot, boolean allowResizeRequest) {
        slot.loaded = false;
        AdView ad = slot.view;
        slot.view = null;
        if (slot.host != null) {
            if (overlay != null) overlay.removeView(slot.host);
            slot.host = null;
        }
        if (ad != null) {
            try { ad.setAdListener(null); ad.destroy(); } catch (RuntimeException ignored) { }
        }
        if (allowResizeRequest) slot.attemptedAt = -RETRY_MS;
    }

    void pause() {
        hide();
        for (Slot slot : slots.values()) if (slot.view != null) {
            try { slot.view.pause(); } catch (RuntimeException ignored) { }
        }
    }

    void resume() {
        for (Slot slot : slots.values()) if (slot.view != null) {
            try { slot.view.resume(); } catch (RuntimeException ignored) { }
        }
    }

    void clearForPrivacyChange() {
        hide();
        for (Slot slot : slots.values()) destroySlot(slot, true);
    }

    void destroy() {
        destroyed = true;
        clearForPrivacyChange();
        main.removeCallbacksAndMessages(null);
        if (overlay != null) {
            if (overlay.getParent() instanceof ViewGroup parent) parent.removeView(overlay);
            overlay = null;
        }
    }
}
