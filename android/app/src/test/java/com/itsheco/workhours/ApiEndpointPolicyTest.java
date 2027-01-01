package com.itsheco.workhours;

public final class ApiEndpointPolicyTest {
    private static int checks;
    private static void check(boolean valid, String label) {
        checks++;
        if (!valid) throw new AssertionError(label);
    }
    public static void main(String[] args) {
        check(ApiEndpointPolicy.validOrigin("preview", ApiEndpointPolicy.PREVIEW), "preview");
        check(ApiEndpointPolicy.validOrigin("production", ApiEndpointPolicy.PRODUCTION), "production");
        check(!ApiEndpointPolicy.validOrigin("production", ApiEndpointPolicy.PREVIEW), "separate environments");
        check(!ApiEndpointPolicy.validOrigin("preview", ApiEndpointPolicy.PRODUCTION), "no production in QA");
        check(!ApiEndpointPolicy.validOrigin("disabled", ApiEndpointPolicy.PREVIEW), "disabled");
        check(!ApiEndpointPolicy.validOrigin("preview", ApiEndpointPolicy.PREVIEW + "/"), "exact origin");
        check(ApiEndpointPolicy.isLocalDocument("https://localhost/index.html?debug=1"), "bundle");
        check(ApiEndpointPolicy.isLocalDocument("https://localhost/settings.html"), "settings");
        for (String bad : new String[]{"https://localhost.evil/index.html", "http://localhost/index.html", "https://localhost:443/index.html", "https://x@localhost/index.html", "https://localhost/admin/index.html", "https://workhours.itsheco.com/"}) {
            check(!ApiEndpointPolicy.isLocalDocument(bad), "bad local origin " + bad);
        }
        for (String route : new String[]{"/api/account/me", "/api/account/sync", "/api/license/status?deviceId=abc-123"}) {
            check(ApiEndpointPolicy.allowed("GET", route), "GET " + route);
        }
        for (String route : new String[]{"/api/account/request-code", "/api/account/verify-code", "/api/account/google", "/api/account/sync", "/api/account/logout", "/api/account/transfer-device", "/api/account/request-delete-code", "/api/account/delete-account", "/api/license/activate", "/api/license/trial", "/api/license/status", "/api/license/heartbeat", "/api/backup"}) {
            check(ApiEndpointPolicy.allowed("POST", route), "POST " + route);
        }
        for (String route : new String[]{"https://evil.test/api/account/me", "//evil.test/api/account/me", "/api/admin/users", "/api/paddle/claim", "/api/reminders/subscribe", "/api/account/me?x=1", "/api/license/status?deviceId=x&x=1", "/api/account/%6de", "/api/account/../account/me", "/api/account/me#x", "/api/license/status"}) {
            check(!ApiEndpointPolicy.allowed("GET", route), "deny " + route);
        }
        check(!ApiEndpointPolicy.allowed("POST", "/api/account/me"), "bad method");
        check(!ApiEndpointPolicy.allowed("DELETE", "/api/account/sync"), "bad method");
        check(!ApiEndpointPolicy.allowed("POST", "/api/paddle/claim"), "no native Paddle");
        String token = "a".repeat(64);
        String session = "wh_account_session=" + token;
        String secure = session + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure";
        check(ApiEndpointPolicy.sessionCookie("other=anything; " + session).equals(session), "cookie filtered");
        check(ApiEndpointPolicy.sessionCookie("wh_account_session=bad").isEmpty(), "bad token");
        check(ApiEndpointPolicy.acceptedSessionCookie(secure).startsWith(session + ";"), "secure cookie");
        check(ApiEndpointPolicy.acceptedSessionCookie(secure + "; Domain=evil.test").isEmpty(), "domain");
        check(ApiEndpointPolicy.acceptedSessionCookie(secure.replace("; Secure", "")).isEmpty(), "require Secure");
        check(ApiEndpointPolicy.acceptedSessionCookie(secure.replace("; HttpOnly", "")).isEmpty(), "require HttpOnly");
        check(ApiEndpointPolicy.acceptedSessionCookie(secure.replace("2592000", "99999999")).isEmpty(), "expiry");
        check(ApiEndpointPolicy.deviceId(session + "; work-hours-license-device-v1=1234567890123456").equals("1234567890123456"), "device identity");
        check(ApiEndpointPolicy.deviceId("work-hours-license-device-v1=1234567890123456").isEmpty(), "no session");
        System.out.println("All " + checks + " native API policy checks passed.");
    }
}
