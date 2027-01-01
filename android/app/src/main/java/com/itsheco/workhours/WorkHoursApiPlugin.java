package com.itsheco.workhours;

import android.webkit.CookieManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

/**
 * Native first-party HTTPS transport. Never expose HttpOnly session tokens to JS,
 * follow redirects, accept arbitrary hosts, or weaken the server CSRF rules.
 */
@CapacitorPlugin(name = "WorkHoursApi")
public final class WorkHoursApiPlugin extends Plugin {
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private volatile boolean destroyed;

    @PluginMethod
    public void getSessionDeviceId(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (destroyed || !ApiEndpointPolicy.isLocalDocument(getBridge().getWebView().getUrl()) ||
                !ApiEndpointPolicy.validOrigin(BuildConfig.API_MODE, BuildConfig.API_ORIGIN)) {
                call.reject("Android API unavailable", "API_ORIGIN_DENIED"); return;
            }
            try {
                network.execute(() -> {
                    try {
                        JSObject result = new JSObject();
                        result.put("qaInstall", BuildConfig.QA_INSTALL);
                        result.put("deviceId", ApiEndpointPolicy.deviceId(CookieManager.getInstance().getCookie(BuildConfig.API_ORIGIN)));
                        call.resolve(result);
                    } catch (RuntimeException unavailable) { call.reject("Android API unavailable", "API_UNAVAILABLE"); }
                });
            } catch (RuntimeException rejected) { call.reject("Android API unavailable", "API_UNAVAILABLE"); }
        });
    }

    @PluginMethod
    public void request(PluginCall call) {
        final String path = call.getString("path");
        final String method = call.getString("method");
        final Object input = call.getData().opt("body");
        if ((input != null && input != JSONObject.NULL && !(input instanceof String)) ||
            !ApiEndpointPolicy.allowed(method, path) ||
            !ApiEndpointPolicy.validOrigin(BuildConfig.API_MODE, BuildConfig.API_ORIGIN)) {
            call.reject("Android API route or environment is unavailable", "API_NOT_ALLOWED");
            return;
        }
        final String body = input instanceof String ? (String) input : null;
        if (("GET".equals(method) && body != null) || ("POST".equals(method) && body == null)) {
            call.reject("Invalid API request", "API_BAD_REQUEST"); return;
        }
        final byte[] bytes = body == null ? null : body.getBytes(StandardCharsets.UTF_8);
        if (bytes != null && bytes.length > ApiEndpointPolicy.MAX_REQUEST_BYTES) {
            call.reject("API request too large", "API_TOO_LARGE"); return;
        }

        getActivity().runOnUiThread(() -> {
            if (destroyed || !ApiEndpointPolicy.isLocalDocument(getBridge().getWebView().getUrl())) {
                call.reject("Android API requires the packaged app", "API_ORIGIN_DENIED"); return;
            }
            // Serial execution prevents a late login response from overwriting a later logout.
            try { network.execute(() -> execute(call, method, path, bytes)); }
            catch (RuntimeException rejected) { call.reject("Android API unavailable", "API_UNAVAILABLE"); }
        });
    }

    private void execute(PluginCall call, String method, String path, byte[] bytes) {
        if (destroyed) { call.reject("Android API unavailable", "API_UNAVAILABLE"); return; }
        final String origin = BuildConfig.API_ORIGIN;
        HttpsURLConnection connection = null;
        try {
            CookieManager cookies = CookieManager.getInstance();
            String session = ApiEndpointPolicy.sessionCookie(cookies.getCookie(origin));
            connection = (HttpsURLConnection) new URL(origin + path).openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(12000);
            connection.setReadTimeout(20000);
            connection.setUseCaches(false);
            connection.setRequestMethod(method);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Cache-Control", "no-store");
            connection.setRequestProperty("Origin", origin);
            connection.setRequestProperty("User-Agent", "WorkHours-Android/" + BuildConfig.VERSION_NAME);
            if (!session.isEmpty()) connection.setRequestProperty("Cookie", session);
            if (bytes != null) {
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream stream = connection.getOutputStream()) { stream.write(bytes); }
            }

            int status = connection.getResponseCode();
            if (status < 200 || status >= 600 || (status >= 300 && status < 400)) {
                call.reject("Unexpected API response", "API_RESPONSE_INVALID"); return;
            }
            String contentType = connection.getContentType();
            if (contentType == null || !contentType.toLowerCase(java.util.Locale.ROOT).startsWith("application/json")) {
                call.reject("Unexpected API response", "API_RESPONSE_INVALID"); return;
            }
            String responseBody = readBody(status >= 400 ? connection.getErrorStream() : connection.getInputStream());
            // All existing account and license endpoints return JSON. Do not hand
            // arbitrary HTML or credentials from headers to the WebView.
            new JSONObject(responseBody);
            if (destroyed) { call.reject("Android API unavailable", "API_UNAVAILABLE"); return; }
            if (status >= 200 && status < 300 && ApiEndpointPolicy.login(path)) {
                String cookie = "";
                for (Map.Entry<String, List<String>> header : connection.getHeaderFields().entrySet()) {
                    if (header.getKey() == null || !header.getKey().equalsIgnoreCase("Set-Cookie")) continue;
                    for (String value : header.getValue()) {
                        String candidate = ApiEndpointPolicy.acceptedSessionCookie(value);
                        if (!candidate.isEmpty()) cookie = candidate;
                    }
                }
                if (cookie.isEmpty()) { call.reject("Missing account session", "API_SESSION_INVALID"); return; }
                // Preserve the device identifier for a session created by this app;
                // the same-origin legacy Preview cookie can identify an existing binding.
                String device = new JSONObject(new String(bytes, StandardCharsets.UTF_8)).optString("deviceId", "");
                if (device.length() < 16 || device.length() > 100) {
                    call.reject("Invalid session device", "API_SESSION_INVALID"); return;
                }
                storeCookie(cookies, origin, cookie);
                storeCookie(cookies, origin, "work-hours-license-device-v1=" +
                    java.net.URLEncoder.encode(device, "UTF-8") + "; Path=/; Max-Age=31536000; Secure; SameSite=Lax");
                cookies.flush();
                if (!ApiEndpointPolicy.sessionCookie(cookies.getCookie(origin)).equals(cookie.split(";")[0])) {
                    call.reject("Could not establish secure account session", "API_SESSION_INVALID"); return;
                }
            }
            if ((status >= 200 && status < 300 && ApiEndpointPolicy.logout(path)) ||
                (status == 401 && "/api/account/me".equals(path))) {
                storeCookie(cookies, origin, ApiEndpointPolicy.SESSION + "=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax");
                cookies.flush();
            }
            JSObject result = new JSObject();
            result.put("status", status);
            result.put("body", responseBody);
            call.resolve(result);
        } catch (Exception invalid) {
            // No request URLs, credentials, server response bodies, or exception details in logs.
            call.reject("Android API connection failed", "API_CONNECTION_FAILED");
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    // CookieManager writes with a completion callback on the main Looper.
    // Await it from the serial network thread before the next authenticated API call.
    private void storeCookie(CookieManager cookies, String origin, String cookie) throws Exception {
        java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.atomic.AtomicBoolean accepted = new java.util.concurrent.atomic.AtomicBoolean();
        getActivity().runOnUiThread(() -> {
            try {
                if (destroyed) { latch.countDown(); return; }
                cookies.setCookie(origin, cookie, result -> { accepted.set(Boolean.TRUE.equals(result)); latch.countDown(); });
            } catch (RuntimeException invalid) { latch.countDown(); }
        });
        if (!latch.await(5, java.util.concurrent.TimeUnit.SECONDS) || !accepted.get()) {
            throw new IllegalStateException("Could not persist session state");
        }
    }

    private static String readBody(InputStream stream) throws Exception {
        if (stream == null) throw new IllegalArgumentException("Missing response");
        try (InputStream in = stream; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int size;
            while ((size = in.read(buffer)) != -1) {
                if (out.size() + size > ApiEndpointPolicy.MAX_RESPONSE_BYTES) throw new IllegalArgumentException("Response too large");
                out.write(buffer, 0, size);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    @Override protected void handleOnDestroy() {
        destroyed = true;
        network.shutdownNow();
        super.handleOnDestroy();
    }
}
