package com.itsheco.workhours;

import android.graphics.Color;
import android.os.Bundle;
import android.content.SharedPreferences;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.EdgeToEdge;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;
import org.json.JSONTokener;

public class MainActivity extends BridgeActivity {
    private final String launchId = java.util.UUID.randomUUID().toString();
    private static final String LEGACY_ORIGIN = "https://work-hours-preview.itsheco3.workers.dev";
    private static final String MIGRATION_PREFS = "work_hours_native_migration";
    private static final String DEVICE_ID_KEY = "work-hours-license-device-v1";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        if (BuildConfig.DEBUG) upgradeLegacySessionCookie(cookies);

        registerPlugin(WorkHoursFeedbackPlugin.class);
        registerPlugin(WorkHoursAdsPlugin.class);
        registerPlugin(WorkHoursApiPlugin.class);
        registerPlugin(WorkHoursBillingPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        android.view.View decorView = getWindow().getDecorView();
        decorView.setBackgroundColor(Color.rgb(12, 15, 20));
        getWindow().setStatusBarColor(Color.rgb(18, 100, 232));
        new WindowInsetsControllerCompat(getWindow(), decorView).setAppearanceLightStatusBars(false);
        ViewCompat.setOnApplyWindowInsetsListener(decorView, (view, windowInsets) -> {
            androidx.core.graphics.Insets systemBars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            view.setPadding(systemBars.left, systemBars.top, systemBars.right, systemBars.bottom);
            return windowInsets;
        });
        ViewCompat.requestApplyInsets(decorView);

        WebView webView = getBridge().getWebView();
        webView.setBackgroundColor(Color.rgb(12, 15, 20));
        // Hide Android's viewport indicators without disabling touch scrolling.
        webView.setHorizontalScrollBarEnabled(false);
        webView.setVerticalScrollBarEnabled(false);
        // Stop the native edge stretch/bounce from moving the fixed app shell.
        webView.setOverScrollMode(android.view.View.OVER_SCROLL_NEVER);
        cookies.setAcceptThirdPartyCookies(webView, BuildConfig.DEBUG);
        // This bridge is exposed only to the packaged https://localhost app.
        // The old Preview origin is inspected in a separate hidden WebView.
        if (BuildConfig.DEBUG) webView.addJavascriptInterface(new LegacyStorageBridge(), "WorkHoursNativeMigration");
    }

    private void upgradeLegacySessionCookie(CookieManager cookies) {
        try {
            String current = cookies.getCookie(LEGACY_ORIGIN);
            if (current == null) return;
            for (String part : current.split(";")) {
                String value = part.trim();
                if (value.startsWith("wh_account_session=")) {
                    cookies.setCookie(LEGACY_ORIGIN,
                        value + "; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=None");
                    cookies.flush();
                    return;
                }
            }
        } catch (Exception error) {
            android.util.Log.w("WorkHours", "Legacy session cookie migration could not be prepared.");
        }
    }

    private final class LegacyStorageBridge {
        @JavascriptInterface
        public String getLaunchId() {
            return launchId;
        }

        @JavascriptInterface
        public String getLegacyStorage() {
            SharedPreferences preferences = getSharedPreferences(MIGRATION_PREFS, MODE_PRIVATE);
            if (preferences.getBoolean("complete", false)) {
                String savedDeviceId = preferences.getString("device_id", null);
                String legacyCookieDeviceId = getLegacyDeviceIdFromCookie();
                if (hasLegacySessionCookie() && isValidDeviceId(legacyCookieDeviceId)) savedDeviceId = legacyCookieDeviceId;
                if (!isValidDeviceId(savedDeviceId)) savedDeviceId = legacyCookieDeviceId;
                if (!isValidDeviceId(savedDeviceId)) savedDeviceId = getLegacyDeviceIdFromCookie();
                JSONObject saved = new JSONObject();
                try {
                    if (isValidDeviceId(savedDeviceId)) saved.put(DEVICE_ID_KEY, savedDeviceId);
                } catch (Exception ignored) {}
                return readyMigrationSnapshot(saved);
            }
            String cached = preferences.getString("snapshot", null);
            if (cached != null) {
                try {
                    JSONObject saved = new JSONObject(cached);
                    String cookieDeviceId = getLegacyDeviceIdFromCookie();
                    if (isValidDeviceId(cookieDeviceId) && (hasLegacySessionCookie() || !isValidDeviceId(saved.optString(DEVICE_ID_KEY, "")))) {
                        saved.put(DEVICE_ID_KEY, cookieDeviceId);
                    }
                    return readyMigrationSnapshot(saved);
                } catch (Exception ignored) {
                    // Re-read the legacy profile if a previous snapshot was incomplete.
                }
            }

            CountDownLatch latch = new CountDownLatch(1);
            AtomicReference<String> result = new AtomicReference<>(null);
            runOnUiThread(() -> {
                final WebView probe = new WebView(MainActivity.this);
                probe.getSettings().setJavaScriptEnabled(true);
                probe.getSettings().setDomStorageEnabled(true);
                probe.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageFinished(WebView view, String url) {
                        if (!url.startsWith(LEGACY_ORIGIN + "/")) {
                            view.destroy();
                            latch.countDown();
                            return;
                        }
                        view.evaluateJavascript(
                            "(function(){var v={};for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);v[k]=localStorage.getItem(k);}return JSON.stringify(v);})()",
                            encoded -> {
                                try {
                                    Object decoded = new JSONTokener(encoded).nextValue();
                                    String json = decoded instanceof String ? (String) decoded : "{}";
                                    JSONObject checked = new JSONObject(json);
                                    String cookieDeviceId = getLegacyDeviceIdFromCookie();
                                    if (isValidDeviceId(cookieDeviceId) && (hasLegacySessionCookie() || !isValidDeviceId(checked.optString(DEVICE_ID_KEY, "")))) {
                                        checked.put(DEVICE_ID_KEY, cookieDeviceId);
                                    }
                                    String safeJson = checked.toString();
                                    preferences.edit().putString("snapshot", safeJson).apply();
                                    result.set(readyMigrationSnapshot(checked));
                                } catch (Exception error) {
                                    android.util.Log.w("WorkHours", "Legacy local data could not be decoded.");
                                } finally {
                                    view.stopLoading();
                                    view.destroy();
                                    latch.countDown();
                                }
                            }
                        );
                    }
                });
                probe.loadUrl(LEGACY_ORIGIN + "/icon.svg");
            });

            try {
                if (!latch.await(12, TimeUnit.SECONDS)) {
                    JSONObject fallback = new JSONObject();
                    String cookieDeviceId = getLegacyDeviceIdFromCookie();
                    try { if (isValidDeviceId(cookieDeviceId)) fallback.put(DEVICE_ID_KEY, cookieDeviceId); } catch (Exception ignored) {}
                    return isValidDeviceId(cookieDeviceId) ? readyMigrationSnapshot(fallback) : null;
                }
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                return null;
            }
            return result.get();
        }

        private String readyMigrationSnapshot(JSONObject values) {
            try { values.put("__workHoursMigrationReady", true); } catch (Exception ignored) {}
            return values.toString();
        }

        private boolean hasLegacySessionCookie() {
            try {
                String all = CookieManager.getInstance().getCookie(LEGACY_ORIGIN);
                if (all == null) return false;
                for (String part : all.split(";")) {
                    if (part.trim().startsWith("wh_account_session=")) return true;
                }
            } catch (Exception ignored) {}
            return false;
        }

        private boolean isValidDeviceId(String value) {
            return value != null && value.length() >= 16 && value.length() <= 100;
        }

        private String getLegacyDeviceIdFromCookie() {
            try {
                String all = CookieManager.getInstance().getCookie(LEGACY_ORIGIN);
                if (all == null) return null;
                for (String part : all.split(";")) {
                    String item = part.trim();
                    String prefix = DEVICE_ID_KEY + "=";
                    if (item.startsWith(prefix)) {
                        String value = java.net.URLDecoder.decode(item.substring(prefix.length()), "UTF-8");
                        if (isValidDeviceId(value)) return value;
                    }
                }
            } catch (Exception ignored) {}
            return null;
        }

        @JavascriptInterface
        public void markMigrationComplete(String deviceId) {
            SharedPreferences.Editor editor = getSharedPreferences(MIGRATION_PREFS, MODE_PRIVATE).edit()
                .putBoolean("complete", true)
                .remove("snapshot");
            if (isValidDeviceId(deviceId)) editor.putString("device_id", deviceId);
            editor.apply();
        }

        @JavascriptInterface
        public void markMigrationComplete() {
            markMigrationComplete(getLegacyDeviceIdFromCookie());
        }
    }
}

