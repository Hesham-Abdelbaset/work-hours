package com.itsheco.workhours;

import java.net.URI;
import java.util.Set;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;

/** Requests from packaged JS may reach only the exact application API routes. */
final class ApiEndpointPolicy {
    static final String PREVIEW = "https://work-hours-preview.itsheco3.workers.dev";
    static final String PRODUCTION = "https://workhours.itsheco.com";
    static final String SESSION = "wh_account_session";
    static final int MAX_REQUEST_BYTES = 3 * 1024 * 1024;
    static final int MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
    private static final Set<String> GET = new HashSet<>(Arrays.asList("/api/account/me", "/api/account/sync", "/api/license/status"));
    private static final Set<String> POST = new HashSet<>(Arrays.asList(
        "/api/account/request-code", "/api/account/verify-code", "/api/account/google",
        "/api/account/transfer-device", "/api/account/sync", "/api/account/migrate",
        "/api/account/logout", "/api/account/request-delete-code", "/api/account/delete-account",
        "/api/license/status", "/api/license/trial", "/api/license/activate", "/api/license/heartbeat",
        "/api/backup"
    ));

    private ApiEndpointPolicy() {}

    static boolean validOrigin(String mode, String origin) {
        return ("preview".equals(mode) && PREVIEW.equals(origin)) ||
            ("production".equals(mode) && PRODUCTION.equals(origin));
    }

    static boolean isLocalDocument(String url) {
        try {
            URI uri = URI.create(url);
            return "https".equals(uri.getScheme()) && "localhost".equals(uri.getHost()) &&
                uri.getPort() == -1 && uri.getRawUserInfo() == null &&
                Arrays.asList("/", "/index.html", "/welcome.html", "/settings.html").contains(uri.getPath());
        } catch (RuntimeException invalid) { return false; }
    }

    static boolean allowed(String method, String path) {
        if (path == null || path.length() > 1024 || method == null) return false;
        try {
            URI uri = URI.create(path);
            if (uri.isAbsolute() || uri.getRawAuthority() != null || uri.getRawFragment() != null) return false;
            String route = uri.getRawPath();
            if (route == null || !route.equals(uri.getPath())) return false;
            String query = uri.getRawQuery();
            if ("GET".equals(method)) {
                if (!GET.contains(route)) return false;
                if ("/api/license/status".equals(route)) {
                    return query != null && query.matches("deviceId=[A-Za-z0-9%._~!()*'-]{1,400}");
                }
                return query == null;
            }
            return "POST".equals(method) && query == null && POST.contains(route);
        } catch (RuntimeException invalid) { return false; }
    }

    static String sessionCookie(String all) {
        if (all == null) return "";
        for (String item : all.split(";")) {
            String part = item.trim();
            if (part.matches(SESSION + "=[a-f0-9]{64}")) return part;
        }
        return "";
    }

    static String deviceId(String all) {
        if (sessionCookie(all).isEmpty()) return "";
        for (String item : all.split(";")) {
            final String prefix = "work-hours-license-device-v1=";
            if (!item.trim().startsWith(prefix)) continue;
            try {
                String id = java.net.URLDecoder.decode(item.trim().substring(prefix.length()), "UTF-8");
                if (id.length() >= 16 && id.length() <= 100 && !id.matches(".*[\\p{Cntrl}].*")) return id;
            } catch (Exception ignored) {}
        }
        return "";
    }

    static boolean login(String path) {
        return "/api/account/verify-code".equals(path) || "/api/account/google".equals(path);
    }

    static boolean logout(String path) {
        return "/api/account/logout".equals(path) || "/api/account/delete-account".equals(path);
    }

    /** Reject unrelated or weakened Set-Cookie values; do not propagate Domain or attributes supplied by JS. */
    static String acceptedSessionCookie(String header) {
        if (header == null) return "";
        String[] fields = header.split(";");
        String value = fields[0].trim();
        if (!value.matches(SESSION + "=[a-f0-9]{64}")) return "";
        boolean secure = false, httpOnly = false, path = false, maxAge = false;
        for (int i = 1; i < fields.length; i++) {
            String field = fields[i].trim().toLowerCase(Locale.ROOT);
            if (field.equals("secure")) secure = true;
            if (field.equals("httponly")) httpOnly = true;
            if (field.equals("path=/")) path = true;
            if (field.equals("max-age=2592000")) maxAge = true;
            if (field.startsWith("domain=")) return "";
        }
        if (!secure || !httpOnly || !path || !maxAge) return "";
        return value + "; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax";
    }
}
