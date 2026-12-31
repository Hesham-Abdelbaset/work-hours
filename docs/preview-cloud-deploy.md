# Work Hours — GitHub-only unified Preview release

**Source of truth:** GitHub.
**Release branch:** `preview`.
**Release workflow:** `.github/workflows/release-preview.yml`.
**Destination:** https://work-hours-preview.itsheco3.workers.dev.

The setup branch holds the prepared workflow; the latest application and native
Android sources have not yet been synchronized. Do not deploy the setup branch.

## One-time migration

1. Recover and verify the complete v226+ source and native Android project at
   `D:\WorkHoursRelease`. Compare it with the last verified Preview deployment.
   Preserve the existing backup and any uncommitted changes until the imported
   GitHub snapshot is checked file-for-file.
2. Review and import the complete current app source to the canonical GitHub
   repository. Include the **real** Android Gradle wrapper, app configuration,
   native source, resources, and plugin wiring. Do not regenerate the Android
   project from scratch. Do not upload credentials, real user records, private
   keys, private backups, dependencies, or generated web/Android build output.
   The repository is public, so review staged paths and secret-scan them.
3. Integrate the new release workflow and the source-control ignore rules from
   the setup branch into that verified snapshot. Keep the local deployment
   script retired and remove the `release:preview` npm command from the
   migrated package file without discarding newer package changes.
4. In GitHub Settings → Environments, configure an environment called
   `preview`, restricted to deployments from the `preview` branch.
   Configure the existing authorized Cloudflare credentials as **environment**
   secrets:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`

   Configure the existing stable Android Preview signing key as environment
   secrets (never put the key or its passwords in chat or the repository):
   - `ANDROID_KEYSTORE_BASE64`
   - `ANDROID_KEYSTORE_PASSWORD`
   - `ANDROID_KEY_ALIAS`
   - `ANDROID_KEY_PASSWORD`

   Record the matching public certificate SHA-256 digest in the repository
   Actions variable `PREVIEW_ANDROID_CERT_SHA256`. Reuse the key that signed
   the installed Preview APK where available; a different signing key does not
   permit an in-place update of that installed app.
5. Disable the **old** `deploy-preview.yml` workflow in GitHub Actions and
   disconnect any obsolete Cloudflare Workers Builds branch mapping that could
   publish stale source. Once environment credentials are verified, retire old
   repository-level deployment credentials if they were only for the obsolete
   workflow. Do not change the production Worker or production credentials.
   Do not push changes to historical branches simply to disable their workflows:
   they may have external automatic build hooks.
6. Create `preview` from the reviewed current snapshot. Only after the
   baseline and environment are safe, set the repository Actions variable
   `PREVIEW_DEPLOY_ENABLED` to `true` and push a reviewed release commit to
   `preview`. Inspect the resulting run and verify all stages.
7. After successful cloud release and recovery validation, redundant local
   working copies may be removed with the owner's approval. Keep the verified
   Git history and recovery points. Never delete unsynchronized source or
   application/account data as part of cleanup.

## Every release

A push to `preview` is the only authorized release trigger. GitHub's
temporary runner checks out the exact commit, validates the isolated Preview
configuration and version, installs locked dependencies, checks i18n and the
application/API syntax, runs tests, prepares web assets, syncs the real Android
project, compares shared assets, builds the APK with JDK 21, signs it with the
stable Preview key, and validates the signing certificate. It then publishes
the Preview Worker, verifies the bytes served by the Worker, runs the exact
Preview smoke tests, and makes the matching signed APK and SHA-256 manifest
available in the same successful GitHub Actions run.

The workflow refuses older releases, wrong Worker/D1/R2 targets, missing native
project files, mismatched web/Android files, missing signing configuration,
incorrect signing certificates, and unactivated deployment configuration.
There is no separate local deployment command in the canonical release branch.

Update the service-worker cache version when changing interface assets. Database
migrations are reviewed and applied to the isolated Preview D1 separately;
they are not automatically applied to any database by this workflow.

### Android delivery

A Preview build whose Capacitor configuration uses the shared **Preview**
URL receives web-interface changes on restart/reload. A bundled build needs
the matching APK installed. Native changes always require installing the
properly signed new APK or using an authorized Android distribution channel.
An Actions artifact does **not** silently install an APK on a phone; automatic
store distribution is a separate future integration. Do not deliver or install
an APK until its matching Preview deployment is verified.

This rule concerns project source storage and release infrastructure. It does
not disable local application data, offline calculation, or cloud
synchronization features.
