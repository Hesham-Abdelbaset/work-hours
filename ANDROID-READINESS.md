# Android / Capacitor Readiness Audit

Status: Capacitor scaffolding added; native runtime integration and Android build are not complete. This branch is isolated from the web preview and production.

## Target approach

Use Capacitor 9 as the Android native runtime while retaining the existing HTML, CSS, and JavaScript interface. Capacitor is open source and does not require adopting the Ionic UI framework.

## Repository findings

- The app is a static HTML/CSS/JavaScript application; it has no frontend bundler.
- The app already has manifest.webmanifest, sw.js, welcome.html, settings.html, and icon.svg.
- The PWA service worker caches interface assets but intentionally does not cache HTML navigation, account data, API responses, or user records.
- Several clients use same-origin relative API paths, including /api/account, /api/license, /api/paddle, /api/backup, and /api/reminders.
- Google sign-in currently uses Google Identity Services web OAuth (access-token popup flow).
- Paddle checkout is loaded in the web page.
- Push reminders currently depend on the browser Service Worker and PushManager APIs.

## Changes made on this branch

- Added Capacitor 9 dependencies to package.json.
- Added capacitor.config.ts with app ID com.itsheco.workhours, app name Work Hours, and webDir www.
- Added scripts/prepare-capacitor.mjs. It creates www/ from an explicit allowlist of frontend files and public content folders. Cloudflare Functions, migrations, Wrangler configuration, admin files, and secret files are deliberately excluded.
- Added npm scripts:
  - npm run android:assets
  - npm run android:add (first-time native Android project creation)
  - npm run android:sync (after the Android project exists)

The www directory is generated locally by the script and is not a second editable source tree.

## Blocking integration work before a usable Android build

1. API origin and session handling: local Capacitor assets do not share the preview website origin. Relative /api requests would resolve locally. The app needs a deliberate remote API base URL, correct credential handling, and a narrow Cloudflare CORS/session strategy. Do not solve this by pointing the whole app at the preview website.
2. Google sign-in: the current browser popup token flow must be replaced or adapted for Android-compatible sign-in and verified on a real device.
3. Checkout and licensing: Paddle checkout, purchase claim, restore, and device transfer need Android testing and a Google Play Billing policy decision before store distribution.
4. Reminders: browser PushManager/Service Worker behavior must be tested in Android WebView; native local/push notifications may be required.
5. Navigation: verify first-run language selection, welcome slides, login routing, deep links, and legal/help pages inside the local WebView.
6. Build and QA: install dependencies, generate the Android project, build a debug APK, and test account/license flows before preparing a signed AAB.

## Safe implementation sequence

1. Keep the web preview branch and production untouched.
2. Prepare local web assets using npm run android:assets.
3. Resolve API origin, CORS, and session behavior before enabling live account access in the Android package.
4. Implement and test Android-compatible Google authentication, checkout, and notifications.
5. Run npm run android:add once the integration design is ready; use npm run android:sync for subsequent asset/plugin updates.
6. Generate a debug APK for device testing.
7. Only after successful device testing, configure signed AAB output and Play Console release preparation.

## Current status

- Created branch: feature/android-capacitor
- Capacitor configuration, package dependencies, and asset-preparation script are committed.
- No Android native project has been generated yet.
- No APK/AAB has been generated.
- No changes have been made to the preview branch, production, Cloudflare resources, or user/license data.
- Capacitor 9's official setup requires Node.js 24+ and Android Studio 2026.1.4 or newer, plus Android SDK packages. Check the installed versions before running the first native build.
