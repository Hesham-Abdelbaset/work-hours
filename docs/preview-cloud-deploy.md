# Work Hours: Cloudflare Preview deployment

## Current state

This setup branch contains a prepared deployment workflow, **not** the latest
application source. Its source baseline predates the verified Preview release.
Do not deploy this branch. The `preview` release branch must be created from
the complete, reviewed v226-or-newer source snapshot.

## Safe one-time activation

1. Recover the current project at `D:\WorkHoursRelease`. Confirm the working
   source and the published Preview version. Preserve the last verified
   deployment and local backup before changing anything.
2. Review and commit the complete current source, including newly required
   interface files, localization files, migrations, tests and build scripts.
   Do not include `.env`, API tokens, Wrangler credentials, private keys,
   local backups, `node_modules`, or generated Android/Preview build folders.
   This GitHub repository is public: review the exact staged changes for
   credentials, real user records, and unrelated personal files before pushing.
3. Integrate the guarded workflow in
   `.github/workflows/deploy-preview.yml` into that reviewed snapshot, and
   create/push branch `preview` from the reviewed snapshot only. Do not push a
   stale copy to `feature/android-capacitor`, whose historical workflow
   targets Preview.
4. In GitHub Settings → Environments, configure `preview`. Restrict its
   deployment branch to `preview`. Use the existing authorized deployment
   credentials if available; otherwise store the minimum-scope Cloudflare
   deployment credentials as GitHub Actions secrets named
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
   Never put credential values in a commit, a workflow, or chat.
5. Only after the current source is safely synchronized and reviewed, create the
   repository Actions variable `PREVIEW_DEPLOY_ENABLED` with value `true`.
   Keep it unset or false while recovering the baseline.
6. Push a reviewed release commit to `preview`, then inspect GitHub Actions.
   A successful deployment must pass the local checks, anti-rollback guard,
   Cloudflare deployment, served-file comparison, and Preview smoke tests.

## Future releases

- Work on a feature branch; review changes before integrating into `preview`.
- Bump the service worker cache version when publishing changed interface files.
- Each push to `preview` triggers the worker's guarded deployment workflow.
- If the live service worker is newer than the candidate, deployment fails.
- A same-version release can proceed only if the served interface matches the
  candidate; a conflicting release must be reviewed and versioned again.
- The workflow never targets the production Worker or production D1/R2 resources.
  Database migrations are **not automatically applied** by this workflow:
  review and apply any required migration to the isolated Preview D1 separately.
- Do not treat an Actions run as a verified release until all workflow checks
  complete successfully. Do not install/send an Android APK until Preview
  compatibility is verified.

Preview: https://work-hours-preview.itsheco3.workers.dev
