# TalentFlow — Launch checklist

Everything that needs an account, money, a signature or a live environment, and so cannot be
finished from the codebase. Each item names what the code already does and what the owner has to
do. Items were added module by module (docs/PHASE-5-PLAN.md §0.2); Module 8 completed the list with support, email and the launch-day runbook at the end.

Legend: `[ ]` to do · `[x]` done · **owner** = needs the business owner · **CA** = needs a chartered accountant · **eng** = engineering, once the account exists

---

## Pricing

The catalogue lives in `apps/api/src/modules/entitlements/plan-catalog.ts` and is synced to
`plans` / `plan_versions` at every boot. A changed definition becomes a new version; existing
subscribers keep the version they bought.

- [ ] **owner** Set the real prices (INR and USD, monthly; annual is derived at two months free) and the limits per plan. The current numbers are placeholders.
- [ ] **owner** Set the add-on pack prices (`ADD_ON_CATALOG`).
- [ ] **eng** Create the matching provider prices and paste their ids into `PLAN_PROVIDER_IDS` (JSON, no deploy needed), or leave it unset to use inline prices:
  - Stripe: one recurring price per plan × interval in USD (graduated: the included seats flat at the base price, then the seat price per unit).
  - Razorpay: one plan per plan × interval in INR, **GST-inclusive**. Extra seats get plans created on demand.
- [ ] **owner** Decide the coupons for launch and create them (`coupons` table), with the matching Stripe coupon / Razorpay offer ids.

## Tax (India GST)

Invoices are built by `apps/api/src/modules/billing/gst.ts` and `invoices.service.ts`. THIS IS NOT TAX ADVICE.

- [ ] **CA** Confirm the SAC code (`BILLING_SAC_CODE`, default `998314`, "IT design and development services") and the 18 % rate.
- [ ] **owner** Register for GST and set `BILLING_SELLER_GSTIN`, `BILLING_SELLER_STATE_CODE`, `BILLING_SELLER_LEGAL_NAME` and `BILLING_SELLER_ADDRESS`. Without a GSTIN no GST is charged and invoices say so.
- [ ] **owner** + **CA** File the Letter of Undertaking (LUT, form GST RFD-11) for zero-rated exports each financial year and set `BILLING_LUT_REFERENCE`.
- [ ] **CA** Review one invoice of each kind (CGST + SGST, IGST, export under LUT) rendered from staging.
- [ ] **CA** Confirm the invoice number format `TF/26-27/000001` (16 characters at most, gap-free per financial year) and `BILLING_INVOICE_PREFIX`.
- [ ] **owner** Decide whether to enable Stripe Tax for US sales tax (off by default; the code charges no US tax).

## Payments

The payment code is `apps/api/src/modules/billing/providers/*`. Locally, and in CI, the fake provider plays the hosted
page and sends signed webhooks.

- [ ] **owner** Open a Razorpay account (KYC) and enable Subscriptions, UPI AutoPay and Payment Links.
- [ ] **owner** Open a Stripe account (India entity: confirm export-of-services onboarding) and enable Billing, Checkout and the Customer Portal.
- [ ] **eng** Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_ENABLED=true` (test keys on staging, live keys in production).
- [ ] **eng** Set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_ENABLED=true`.
- [ ] **eng** Register the webhook endpoints:
  - Stripe → `https://app.talentflow.app/api/v1/billing/webhooks/stripe`. Events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`.
  - Razorpay → `…/billing/webhooks/razorpay`. Events: `subscription.authenticated`, `subscription.activated`, `subscription.charged`, `subscription.pending`, `subscription.halted`, `subscription.cancelled`, `subscription.completed`, `subscription.updated`, `payment_link.paid`.
- [ ] **eng** Test-mode run on staging, for each provider: trial → checkout → renewal → failed payment (Stripe test card `4000 0000 0000 0341`; Razorpay test UPI failure) → recovery → upgrade → downgrade at period end → cancel → reactivate → add-on.
- [ ] **eng** Configure the Stripe Customer Portal (payment method update only; plan changes stay in the app).
- [ ] **eng** Check that `BILLING_FAKE_ENABLED` is unset in staging and production. Boot refuses it in production.
- [ ] **owner** Decide the dunning windows (`BILLING_PAST_DUE_GRACE_DAYS` = 7, `BILLING_SUSPEND_AFTER_DAYS` = 30, `BILLING_DELETE_AFTER_DAYS` = 90) and put them in the terms of service.

## Onboarding & support

Code: `apps/api/src/modules/onboarding/*`, `apps/web/src/components/onboarding/*`. Wildcard sub-domains are optional
at launch: `/w/{slug}` works on any host.

- [ ] **eng** Wildcard DNS `*.talentflow.app` → the web app, and a wildcard certificate (ACM, or Caddy DNS-01). Set `NEXT_PUBLIC_ROOT_DOMAIN` / `ROOT_DOMAIN`.
- [ ] **eng** Session cookies for sub-domain sign-in: set `COOKIE_DOMAIN=.talentflow.app` so a session started on `acme.talentflow.app` also works on `app.talentflow.app`.
- [ ] **owner** Create the support inbox (`SUPPORT_EMAIL`, default `support@talentflow.app`) and decide who triages tickets and migration requests (target: first reply within one business day, the promise shown in the app).
- [ ] **owner** Assisted migration: name the owner, the price (free up to N records?) and the runbook (export checklist → test import → cut-over).
- [ ] **eng** Check the migration presets against a real export from each system (Zoho Recruit, Ceipal, Manatal, JobDiva, Bullhorn). The header names follow each vendor's default export view; adjust `MIGRATION_PRESETS` in `packages/types/src/onboarding.ts` if a vendor has renamed a column.
- [ ] **eng** Review `BLOCKED_SIGNUP_DOMAINS` monthly against signups that never verify their email.

## Account security & compliance

Code: `apps/api/src/modules/security/*`, `apps/api/src/modules/compliance/*`. Design: `docs/SECURITY.md` §4 and §9.

- [ ] **eng** Generate `SECURITY_ENCRYPTION_KEY` (`openssl rand -hex 32`) per environment and store it in the secrets manager. Production refuses to boot without it. Never rotate it casually: every enrolled authenticator would need re-enrolment, and erasure hashes would stop matching.
- [ ] **eng** Allow outbound HTTPS to `api.pwnedpasswords.com` from the API (breached-password check). If it is blocked the check fails open, so a missed firewall rule is silent: confirm with one known-breached password on staging.
- [ ] **eng** Set Express `trust proxy` to the load balancer hop count (Module 6) so IP allowlists and session IPs see the client, not the proxy.
- [ ] **eng** Confirm the nightly `compliance` schedule runs (01:45 IST) and alerts on failure: it runs workspace deletions, retention erasure, audit purges and export expiry.
- [ ] **owner** Decide how support verifies a member who lost their phone and recovery codes before an admin resets 2FA (an admin of their workspace can reset it; for a sole admin, support needs a documented identity check).
- [ ] **owner** Review the erasure scope and the 8-year invoice retention with counsel (DPDP Act 2023, GDPR, CGST Rule 56), and publish the retention periods in the privacy policy (Module 7).
- [ ] **owner** SSO: SAML/OIDC settings are stored but the sign-in flow is not built. Schedule it with the first Enterprise customer that needs it; until then the pricing page says "SSO on Enterprise, set up with you".
- [ ] **owner** Name a `security@` inbox owner; the public `/security` page promises acknowledgement within two working days.

## Platform console (super admin)

Code: `apps/api/src/modules/platform/*`, `apps/web/src/app/(app)/admin/*`. Design: `docs/SECURITY.md` §5a.

- [ ] **eng** Set `PLATFORM_ADMIN_IP_ALLOWLIST` in production to the office / VPN egress ranges. Empty means the console answers from anywhere (2FA still required).
- [ ] **eng** Create each staff account as a super admin of the platform workspace (seeded as `talentflow-platform`), have them enrol 2FA through a normal sign-in, then use `/admin/login`. Remove the seeded `superadmin@talentflow.test` account (or change its email and password) before launch.
- [ ] **eng** Confirm the nightly `platform` metrics rollup runs (02:30 IST) and alerts on failure. Run *Recompute now* once after the first deploy so the console has a current month.
- [ ] **owner** Set `PLATFORM_FX_RATES` (INR → USD) and review it each quarter; MRR in the console is reported in USD at that fixed rate. Set `AI_CREDIT_COST_USD` / `AI_PARSE_COST_USD` from the AI provider's actual bills.
- [ ] **owner** Agree when staff may suspend a workspace (abuse, legal request, fraud) and who may do it. Suspension locks every member out at once, so it needs a written reason; billing suspensions stay automatic.
- [ ] **owner** Write the maintenance announcement template and the status-page wording (Module 6) to use with read-only and full maintenance.


## Marketing site & legal

Code: `apps/marketing` (static export), `apps/api/src/modules/marketing`, `deploy/terraform/marketing.tf`, `scripts/marketing-publish.sh`. Runbook: `docs/DEPLOYMENT.md` §9.

- [ ] **owner** Legal: have a lawyer review and complete every template in `apps/marketing/content/legal/` (Terms, Privacy, DPA, Cookies, Acceptable use, Sub-processors). Fill each `[bracketed]` item (legal name, address, grievance officer, governing city, liability cap, retention periods), then set `status: "reviewed"` in its front matter. Only then is it indexed and listed in the sitemap.
- [ ] **owner** Comparison pages: check every row in `apps/marketing/src/lib/competitors.ts` against each vendor's current website, update `checked`, and set `reviewed: true`. Unreviewed pages stay `noindex` with a draft banner.
- [ ] **owner** Set real plan prices (§Pricing), then run `pnpm --filter @talentflow/marketing plans:snapshot` and commit `content/plans.snapshot.json`, so a build that cannot reach the API still shows the right prices.
- [ ] **owner** Create the sales inbox (`SALES_EMAIL` on the API, `NEXT_PUBLIC_SALES_EMAIL` / GitHub variable `SALES_EMAIL` for the site) and decide who answers demo requests (the site promises a reply within one business day). Leads appear in the console under **Leads**.
- [ ] **eng** AWS profile: apply `marketing.tf` (S3 + CloudFront + us-east-1 certificate). Add GitHub environment variables `MARKETING_BUCKET` and `MARKETING_DISTRIBUTION_ID` from the outputs, and give the deploy role `s3:ListBucket`/`PutObject`/`DeleteObject` on the bucket and `cloudfront:CreateInvalidation` on the distribution. VPS profile: publish with `scripts/marketing-publish.sh rsync`.
- [ ] **eng** DNS: apex and `www` → CloudFront (ALIAS) or the VPS. Check `https://www.<domain>/` redirects to the apex and an unknown path returns the 404 page with status 404.
- [ ] **eng** Add `https://<domain>` to the Turnstile widget's hostnames, and confirm the production API's `WEB_ORIGIN` includes the apex (it does in `compose.prod.yml` and `ecs.tf`).
- [ ] **eng** Analytics (optional): create the Plausible site and set the GitHub variable `PLAUSIBLE_DOMAIN`. Without it the site loads no analytics and shows no consent banner.
- [ ] **eng** Search: confirm production `robots.txt` allows crawling and staging's says `Disallow: /`; submit `https://<domain>/sitemap.xml` to Google Search Console and Bing Webmaster Tools; check the home, pricing and a blog post in the Rich Results test (Organization, SoftwareApplication, FAQPage, BlogPosting).
- [ ] **eng** Run Lighthouse on the production site (home, pricing, demo). Target ≥ 90 for performance, accessibility, best practices and SEO, and record the scores in `PHASE-5-VERIFICATION.md`.
- [ ] **eng** Send one real demo request on production and see the lead in the console, the sales email (reply-to the requester) and the confirmation email.

## Infrastructure

Code: `docker/`, `deploy/vps/`, `deploy/terraform/`, `.github/workflows/deploy.yml`, `scripts/`, `perf/k6/`. Runbooks: `docs/DEPLOYMENT.md`, `docs/OPERATIONS.md`.

- [ ] **owner** Choose the starting target: single VPS (`deploy/vps`), single EC2 + managed data (`envs/single-ec2.tfvars`) or ECS (`envs/production.tfvars`). Open the AWS account in `ap-south-1`, with billing alerts and MFA on the root user.
- [ ] **owner** Register the domain and put its DNS on Cloudflare or Route 53. Wildcard `*.<domain>` records must be **DNS only** (not proxied) unless `TRUST_PROXY_HOPS` is raised to 2 and the CDN's ranges are trusted at the edge.
- [ ] **eng** Create the Terraform state bucket and lock table, then apply staging. Fill the operator keys in `talentflow-staging/app`, run `db:roles` once, and release through the deploy workflow.
- [ ] **eng** In GitHub, create the environments `staging` and `production`:
  - variables `AWS_DEPLOY_ROLE_ARN`, `AWS_REGION`, `ROOT_DOMAIN`, `TURNSTILE_SITE_KEY`, `ECS_SUBNETS` and `ECS_SECURITY_GROUP`;
  - an IAM OIDC role that trusts only this repository;
  - required reviewers on production, which deploys from `v*` tags only.
- [ ] **eng** Check that the CI `images` job is green: hadolint, compose config, both images build, the api image boots to its environment check, and Terraform passes fmt and validate. None of these could run in the development environment.
- [ ] **eng** SES:
  - verify the domain (DKIM CNAMEs, MAIL FROM MX + SPF, DMARC `p=none` from the Terraform outputs);
  - request production access;
  - create SMTP credentials into the app secret;
  - confirm the SNS subscription shows *Confirmed*;
  - send to `bounce@simulator.amazonses.com` and `complaint@simulator.amazonses.com` and see the addresses appear under Settings → Email suppressions.
- [ ] **eng** Sentry: create the project, set `SENTRY_DSN` (and the environment), and trigger a test error (for example, stop Redis on staging) to see that events arrive scrubbed.
- [ ] **eng** Turnstile: create the widget for `app.<domain>` and `*.<domain>`, then set `TURNSTILE_SECRET_KEY` (secret) and `TURNSTILE_SITE_KEY` (GitHub variable, rebuilds web).
- [ ] **eng** Uptime checks on `https://app.<domain>/api/v1/status` and `/login` every minute from two regions, and the status page at `status.<domain>`. Subscribe the on-call email or chat to the `talentflow-production-alarms` SNS topic and confirm it.
- [ ] **eng** Backups:
  - confirm the first nightly logical backup lands in `s3://talentflow-production-backups/postgres/`;
  - store `BACKUP_PASSPHRASE` in the company password manager;
  - run `scripts/restore-drill.sh` on staging and record it in `OPERATIONS.md` §5. Target: RTO under 1 h.
- [ ] **eng** Run k6 `recruiter-day.js` against staging seeded with `pnpm db:seed:load`, using `PROFILE=load` and then `PROFILE=stress`. Record p95/p99 and the error rate in `PHASE-5-VERIFICATION.md`; the thresholds in the script must pass.
- [ ] **eng** Run Lighthouse on staging (login, candidates list, pipeline) and record the scores.
- [ ] **owner** Write the incident-communication and personal-data breach-response plan (DPDP Act 2023): who decides, who notifies the Data Protection Board and affected customers, and how fast. Link it from `OPERATIONS.md` §8.

## Support, help centre & email

Code: `packages/help` (articles), `apps/marketing/src/app/help`, `apps/web/src/app/(app)/help`, `apps/api/src/modules/onboarding/support*.ts`, `apps/web/src/components/admin/support-console.tsx`, `apps/api/src/infra/mail/*`.

- [ ] **owner** Read all 25 help articles (`packages/help/content/*.mdx`) against the product as it ships, with the real prices and plan limits in mind, and bump `updated` in each one you check. They avoid hard numbers that are likely to change (prices, limits), but name the 14-day trial, the 7-day payment grace period and the 7-day workspace-deletion cooling-off. Change those if the dunning or deletion windows change.
- [ ] **owner** Decide who answers support (`SUPPORT_EMAIL`), the hours, and who covers holidays. The app and the emails promise a reply within one business day. Give each person a staff account (Platform console section) so they can reply from **Console → Support**: replies there are emailed and threaded in the customer's app, internal notes are not.
- [ ] **eng** Inbound email: customers are told they can "reply to this email". Replies reach `SUPPORT_EMAIL` with `[TF-000123]` in the subject, not the ticket thread, because there is no inbound mail parser yet. Until one exists, staff paste the essentials into the console (or answer from the console, which threads it). Either set up a forwarding rule for the support inbox or drop the "reply to this email" footer line in `support-ticket.hbs`.
- [ ] **eng** Set `MAIL_COMPANY_ADDRESS` (the registered office). It appears in every email footer; commercial-email rules (CAN-SPAM, and Indian TRAI expectations for promotional mail) expect a postal address.
- [ ] **owner** Review every email in **Console → Emails** (HTML and plain text) for tone and accuracy, once with a workspace that has a logo and a light brand colour, and send one of each to Gmail, Outlook and Apple Mail from staging to check rendering and that none lands in spam (SPF/DKIM/DMARC from the Infrastructure section must be live first).
- [ ] **eng** Confirm the security emails arrive on staging: turn 2FA on and off, renew recovery codes, sign in from a second browser (expect "New sign-in to your account"), and sign in with a recovery code.
- [ ] **owner** Decide the support macros (common answers) and the escalation path to engineering for **Report a problem** tickets. Each carries the page, browser, app version and, when there was one, the request id of the last failed call: search the API logs for it (`requestId` in the JSON logs, Sentry tag `request_id`).
- [ ] **eng** Publish the help centre with the marketing site (`/help/` is in the sitemap). Check that `/help/<slug>/` pages on the apex and `/help/<slug>` inside the app render the same text.

## Launch day

Run in this order. Every earlier section must be done first, or explicitly deferred in writing by the owner.

### T-7 days: go / no-go

- [ ] **eng** Staging has run the release candidate (a `v*` tag) for at least 3 days with no error-rate alarm, and `pnpm test`, `pnpm test:e2e`, the API e2e suites and the marketing Playwright suite are green on that tag in CI.
- [ ] **eng** The restore drill has been run on staging within the last 30 days (Infrastructure section) and the result is recorded.
- [ ] **eng** k6 load and stress thresholds passed on staging; Lighthouse ≥ 90 on the recorded pages.
- [ ] **owner** Legal pages reviewed and set to `status: "reviewed"`; real prices live in the catalogue and the plans snapshot committed.
- [ ] **owner** Razorpay and Stripe in live mode, one real ₹ payment and one real $ payment made and refunded.
- [ ] **owner** Support rota, sales inbox owner and `security@` owner named.
- [ ] **owner** Go / no-go decision written down with the date.

### T-1 day

- [ ] **eng** Freeze: no merges to `main` except launch fixes.
- [ ] **eng** Production secrets checked against `.env.example`: every required variable set, `BILLING_FAKE_ENABLED` unset, `SECURITY_ENCRYPTION_KEY` stored in the password manager, `MAIL_COMPANY_ADDRESS` set.
- [ ] **eng** Seeded staff account removed or renamed; real staff accounts have 2FA; `PLATFORM_ADMIN_IP_ALLOWLIST` set.
- [ ] **eng** Status page and uptime checks green; on-call person and a backup named for the first 72 hours.
- [ ] **owner** Launch announcement, first blog post and changelog entry ready (not published).

### Launch

- [ ] **eng** Tag the release (`vX.Y.Z`), approve the production deploy, and watch the rollout to healthy.
- [ ] **eng** Smoke test on production, in a private window:
  - sign up a new workspace with a real inbox, confirm the email, run the onboarding wizard;
  - load and remove sample data;
  - open a job, upload a résumé, move the candidate, submit to a client contact (your own address);
  - start checkout on the smallest plan and cancel at the provider's page;
  - send **Report a problem**, answer it from **Console → Support**, and see the reply in the app and the inbox;
  - open `/help/`, the pricing page and the demo form on the apex.
- [ ] **eng** Set `MARKETING_INDEXABLE=true` for the production marketing build (if not already), publish, and submit the sitemap.
- [ ] **owner** Publish the announcement, blog post and changelog.

### First week

- [ ] **eng** Check daily: error rate and p95 (alarms), failed jobs and dead letters (**Console → Failed jobs**), email bounces and complaints (**Console → Deliverability**), billing drift (**Console → Webhooks & drift**).
- [ ] **owner** Read every support request and demo lead daily; note recurring questions and turn the top three into help-article changes or product fixes.
- [ ] **eng** After 7 days, run **Recompute now** on the console overview and check MRR and trial counts against the payment providers' dashboards.
- [ ] **owner** Retrospective at day 7: what broke, what confused people, what to fix first.

