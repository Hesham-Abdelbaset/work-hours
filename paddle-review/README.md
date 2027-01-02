# Work Hours — Paddle Live domain review (draft)

Owner approval is required before this information site is published. No purchase
or account is offered here. The independent Worker uses static assets only and
has no D1, R2, Durable Object, API, payment credentials, account functions or
external scripts. The English landing and Arabic landing describe the real
product with a clearly labeled illustrative example rather than a screenshot.
The policies are drafts based on the existing app policies, for the owner's
review before publication; they are not a legal compliance determination.

## Catalog reference
The owner supplied the Live product and price identifiers; see
`config/production-paddle-catalog.json` and the non-deployable production
configuration example. The expected price is USD 5.99 total (tax inclusive),
quantity one, no recurring billing; free trial lasts seven days in Work Hours,
not in Paddle. These values have not yet been verified by an authenticated
Paddle API read. `checkoutEnabled:false` in the JSON is a preparation status,
not a runtime setting.

## Review locally
From the repository root:
```
node --test tests/paddle-live-preparation.test.mjs
python3 -m http.server 8080 --directory paddle-review/public
```

## Production safety
- This draft is not the production app. Do not add its files to the production
  or Preview app asset bundles.
- Do not publish a workers.dev or preview URL, attach the official hostname,
  edit DNS, or enable purchases as part of preparing this draft.
- On the owner's explicit approval, audit the Cloudflare inventory, deploy only
  the separate `work-hours-review` Worker in private mode, and verify isolation
  before attaching `workhours.itsheco.com` to that Worker alone. No route goes
  to the production app until separate approval. Existing Preview is untouched.
- When the site is public and reviewed, submit its hostname to Paddle Website
  Approval. Verify identity/account information directly in Paddle.
- Before enabling the actual checkout, verify the live product/price association,
  quantity, one-time price, tax mode and amount; provision the public live
  client token and narrowly scoped live API key, configure a signed webhook,
  retain the issuance secret, and exercise transaction completion, claim,
  replay, renewal prevention, refund/chargeback handling and reconciliation.
  Confirm the developer's desired entitlement behavior for approved refunds
  before launch: the existing webhook records adjustment events but does not
  automatically revoke a license. Test the review-site to full-app hostname
  handover and retain a rollback plan.
- Google Play payments remain separate; live Paddle is only for web purchases.
