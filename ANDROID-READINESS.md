# Android / Capacitor Readiness Audit

Status: initial audit only. This branch is isolated from the web preview and production.

## Target approach

Use Capacitor 9 as the Android native runtime while retaining the existing HTML, CSS, and JavaScript interface. Capacitor is open source and supports adding native Android APIs without adopting the Ionic UI framework.

## Repository findings

- The app is a static HTML/CSS/JavaScript application; the root package.json currently has no build tool or dependencies.
- The app already has manifest.webmanifest, sw.js, install.js, and icon.svg.
- The PWA service worker caches interface assets but intentionally does not cache HTML navigation, account data, API responses, or user records.
- Several clients use same-origin relative API paths, including /api/account, /api/license, /api/paddle, /api/backup, and /api/reminders.
- Google sign-in currently uses Google Identity Services web OAuth (access-token popup flow).
- Paddle checkout is loaded in the web page.
- Push reminders currently depend on the browser Service Worker and PushManager APIs.

## Important architecture blockers before packaging

A local Capacitor WebView does not share the production website's origin. Therefore, relative API paths such as /api/account would resolve against the local app origin unless an explicit remote API base URL is introduced. The Cloudflare API also needs an intentional CORS policy for the native app origin.

Google's current web popup OAuth flow must be tested and likely adapted for Android native sign-in; it must not be assumed to work unchanged inside the WebView.

Paddle checkout, account recovery, device transfer, and push reminders must each be tested in the native runtime. Web Push support inside Android WebView must not be assumed to match Chrome/PWA behavior.

## Safe implementation sequence

1. Keep the web preview branch and production untouched.
2. Introduce a separate static web asset directory for Capacitor and a repeatable copy step that excludes Cloudflare backend files and secrets.
3. Add Capacitor core/CLI/Android configuration on this branch only.
4. Add an explicit environment-based API origin and configure Cloudflare CORS narrowly for the native app.
5. Implement and test Android-compatible Google authentication and external checkout handling.
6. Decide whether reminders use local notifications, native push, or retain web push where supported.
7. Generate the native Android project and build a debug APK for device testing.
8. Only after successful device testing, configure signed AAB output and Play Console release preparation.

## Current status

- Created branch: feature/android-capacitor
- No changes have been made to the preview branch, production, Cloudflare resources, or user/license data.
- No APK/AAB has been generated yet.
- Capacitor 9's official setup currently requires Node.js 24+ and Android Studio 2026.1.4 or newer for native Android development. The Android SDK is also required.
