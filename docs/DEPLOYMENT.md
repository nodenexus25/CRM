# TalentFlow — Deployment

How TalentFlow is built, configured and released. Day-2 work (alerts, backups, restore drills,
incidents) is in [OPERATIONS.md](./OPERATIONS.md); the architecture diagram is in
[PHASE-5-PLAN.md §6](./PHASE-5-PLAN.md#6-deployment-architecture).

There are two supported targets. Both run the same images with the same environment contract, so
you can start on one and move to the other without code changes:

| Profile | What runs where | When |
|---|---|---|
| **Single VPS** (`deploy/vps`) | One 4 vCPU / 8 GB machine: Caddy, web, api, worker, Postgres, Redis, backups in Docker Compose; files in S3 or any S3-compatible store | First customers; cheapest start |
| **AWS** (`deploy/terraform`) | `ap-south-1`. `profile = "ecs"`: Fargate services web / api / worker behind an ALB + WAF, RDS PostgreSQL 16, ElastiCache Redis 7, S3, SES, Secrets Manager, CloudWatch. `profile = "ec2"`: one Graviton instance running the Compose file against managed RDS / ElastiCache / S3 | Growth; Multi-AZ; managed backups |

---

## 1. Images

| Image | Dockerfile | Runs |
|---|---|---|
| `talentflow-api` | `docker/api.Dockerfile` (target `api`) | the `api` **and** `worker` services (`PROCESS_ROLE=api` / `worker`). Includes Chromium for PDFs |
| `talentflow-migrate` | `docker/api.Dockerfile` (target `migrate`) | one-off: `prisma migrate deploy`, then `rls.sql`, then the RLS coverage check |
| `talentflow-web` | `docker/web.Dockerfile` | the Next.js standalone server |
| `talentflow-backup` | `deploy/vps/backup.Dockerfile` | nightly `scripts/backup.sh` (daemon on the VPS, scheduled task on ECS) |

```bash
docker build -f docker/api.Dockerfile --target api     -t talentflow-api .
docker build -f docker/api.Dockerfile --target migrate -t talentflow-migrate .
docker build -f docker/web.Dockerfile \
  --build-arg NEXT_PUBLIC_API_URL=https://app.talentflow.app \
  --build-arg NEXT_PUBLIC_APP_URL=https://app.talentflow.app \
  --build-arg NEXT_PUBLIC_ROOT_DOMAIN=talentflow.app \
  -t talentflow-web .
```

- **No secret is baked into any image.** Everything arrives as environment variables at run time and
  is validated by the API's Zod schema at boot (`apps/api/src/config/validation.ts`). A missing or
  development-placeholder secret stops the process before it serves a request.
- `NEXT_PUBLIC_*` values are inlined into the browser bundle when the web image is built, so each
  environment gets its own web image. They are public by definition.
- The deploy workflow builds `linux/arm64` (Fargate Graviton, `t4g` hosts). For an x86 VPS, build
  with `--platform linux/amd64`.
- Containers run as the unprivileged `node` user under `tini`, and have a `HEALTHCHECK`.

### Process roles

| `PROCESS_ROLE` | HTTP | BullMQ workers + schedulers | Use |
|---|---|---|---|
| `all` (default) | yes | yes | local development, tests |
| `api` | yes | no: queues are registered so the API can enqueue, but no worker consumes | the `api` service; scale on CPU |
| `worker` | `/health` only (on `WORKER_HEALTH_PORT`) | yes | the `worker` service; Chromium lives here |

Scale the two independently: a slow PDF or a burst of bulk email never takes HTTP capacity.

---

## 2. Environment contract

`.env.example` documents every variable. These are the ones that change for a deployment:

| Variable | Production value |
|---|---|
| `NODE_ENV` | `production` |
| `APP_URL`, `API_URL` | `https://app.<domain>` (the API is served under `/api/*` on the same host) |
| `WEB_ORIGIN` | `https://app.<domain>,https://*.<domain>`: one leading wildcard label is allowed, for workspace subdomains |
| `ROOT_DOMAIN`, `NEXT_PUBLIC_ROOT_DOMAIN` | `<domain>` |
| `COOKIE_DOMAIN` | `.<domain>`: shared by `app.` and every `<slug>.` subdomain |
| `COOKIE_SECURE` | `true` (production refuses to boot otherwise) |
| `DATABASE_URL` / `DATABASE_SYSTEM_URL` / `DATABASE_MIGRATION_URL` | the three roles of [SECURITY.md §2](./SECURITY.md#2-database-roles) |
| `REDIS_URL` | `rediss://:<token>@<host>:6379` on ElastiCache (TLS); `redis://:<password>@redis:6379` on the VPS |
| `S3_*` | AWS: endpoint `https://s3.<region>.amazonaws.com`, `S3_FORCE_PATH_STYLE=false`, both keys **empty** to use the task role |
| `SMTP_*`, `MAIL_FROM` | SES SMTP credentials; `SES_CONFIGURATION_SET`, `SES_SNS_TOPIC_ARNS` (§5) |
| `MAIL_COMPANY_ADDRESS` | the postal address printed in every email footer (one line) |
| `LOG_FORMAT`, `LOG_LEVEL` | `json` (the default in production), `info` |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_TRACES_SAMPLE_RATE` | optional; `0.05` traces in production |
| `TURNSTILE_SECRET_KEY` + `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Cloudflare Turnstile on signup, forgot-password and the careers application form |
| `API_INTERNAL_URL` | optional: how the web server reaches the API for server-rendered careers pages (e.g. `http://api:4000`); defaults to `NEXT_PUBLIC_API_URL` |
| `NAUKRI_API_URL` + `NAUKRI_API_KEY`, `DICE_API_URL` + `DICE_API_KEY` | job-board posting APIs (Phase 6 / Module 3); a board stays off until both are set. Confirm the request mapping with the partner before turning one on |
| `INTEGRATIONS_FAKE_ENABLED` | ignored in production (partner test doubles never run there); on by default elsewhere |
| `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` | Gmail and Google Calendar sync (Phase 6 / Module 5). OAuth client of type *Web application*, redirect URI `<API_URL>/api/v1/integrations/oauth/callback`, Gmail and Calendar APIs enabled, scopes `gmail.readonly`, `gmail.send`, `calendar.events`. Google requires app verification for these scopes before external users can connect |
| `MICROSOFT_CLIENT_ID` + `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT` | Outlook mail and calendar sync. Entra app registration with the same redirect URI and delegated Graph permissions `Mail.Read`, `Mail.Send`, `Calendars.ReadWrite`, `User.Read`, `offline_access`; `MICROSOFT_TENANT` defaults to `common` (work and personal accounts) |
| `API_RATE_LIMIT_PER_MINUTE` | requests a minute per public API key (Phase 6 / Module 4); default 300. Monthly volume is the plan's `apiCallsPerMonth` |
| `WEBHOOK_TIMEOUT_MS` | how long a webhook receiver has to answer; default 10000 |
| `WEBHOOK_ALLOW_PRIVATE_TARGETS` | development and tests only: lets webhooks go to http and private / loopback addresses. Ignored in production |
| `APP_VERSION` | the image tag (set by the workflow) |

**Secrets.** On AWS everything secret lives in one Secrets Manager secret, `talentflow-<env>/app`.
Terraform generates the database role passwords, JWT secrets, the encryption key and the backup
passphrase. An operator fills in the provider keys: SES SMTP, Razorpay / Stripe, Sentry, Turnstile
and the LLM key. ECS injects the secret's keys as environment variables at task start. On the VPS
the same keys go in `deploy/vps/.env` (`chmod 600`, never committed).

**Rotation.** Every secret is read at boot, so rotating one means updating the secret, then
re-running `scripts/ecs-deploy.sh` or `docker compose up -d`. Payment webhook secrets accept a
comma-separated list, so the old and new values can overlap.

---

## 3. Single VPS

Prerequisites:

- a 4 vCPU / 8 GB Linux host with Docker Engine and Compose v2;
- DNS for `<domain>` on Cloudflare (needed for the wildcard certificate over DNS-01; for another
  provider, swap the module in `deploy/vps/caddy.Dockerfile`);
- an S3 bucket (or R2 / MinIO) for files and one for backups;
- SES, or any SMTP provider.

```bash
git clone … /opt/talentflow && cd /opt/talentflow
cp deploy/vps/.env.example deploy/vps/.env && chmod 600 deploy/vps/.env   # fill every <…>
C="docker compose -f deploy/vps/compose.prod.yml --env-file deploy/vps/.env"

$C up -d postgres redis
$C run --rm migrate pnpm db:roles        # creates the migrator / app / system roles
$C run --rm migrate                      # migrations + RLS + policy check
$C up -d                                 # caddy, web, api, worker, backup
```

DNS records:

- `A <domain>` → host IP;
- `A *.<domain>` → host IP (covers `app.` and every workspace);
- the SES records (§5).

Caddy fetches the wildcard certificate on first start.

**Release:** set `IMAGE_TAG` in `.env`, then `$C pull && $C run --rm migrate && $C up -d`.

Compose recreates only the services whose image changed. On a single host that is a short
restart, not a rolling deploy. Schedule releases outside Indian working hours, or move to the ECS
profile.

**Edge rate limits:**

- Caddy allows 30 requests/min per IP to `/api/v1/auth/*` and 600 requests/min per IP to the rest
  of `/api/*`.
- Signed provider webhooks are exempt.
- Behind those, the API applies its own per-route Redis limiter (`THROTTLE_*`).

## 4. AWS (Terraform)

```bash
cd deploy/terraform
terraform init -backend-config="key=talentflow/staging.tfstate"
terraform apply -var-file=envs/staging.tfvars -var image_tag=bootstrap
```

**Before the first apply:**

- Create the state bucket `talentflow-terraform-state` and the lock table
  `talentflow-terraform-locks` (once per account).
- Build and push a first set of images tagged `bootstrap`; `scripts/ecs-deploy.sh` handles later
  releases.
- With DNS outside Route 53, leave `route53_zone_id` empty. Then:
  1. create the records from the `acm_validation_records` and `ses_dns_records` outputs;
  2. point `app.<domain>` and `*.<domain>` at `load_balancer_dns`;
  3. apply again.

**After the first apply:**

1. Fill in the operator keys in the `app_secret_arn` secret.
2. Provision the database roles once, using the admin URL in the secret:
   `aws ecs run-task … --overrides '{"containerOverrides":[{"name":"migrate","command":["pnpm","db:roles"]}]}'`
   with the migrate task definition from the outputs.
3. Run a normal release (§6).

| Resource | Staging | Production |
|---|---|---|
| RDS PostgreSQL 16 | `db.t4g.small`, single AZ, 7-day PITR | `db.m7g.large`, Multi-AZ, 30-day PITR, deletion protection |
| ElastiCache Redis 7 | 1 node | 2 nodes, automatic failover |
| ECS web / api / worker | 1 / 1 / 1 | 2 / 2 (autoscaling to 8 on CPU) / 2 |
| NAT | one gateway | one per AZ |

**Other resources:**

- **WAF:** AWS common and known-bad-inputs rule sets; per-IP limits of 100 requests / 5 min on
  `/api/v1/auth/*` and 3000 requests / 5 min overall. Webhooks are exempt.
- **ALB:** TLS 1.3 policy. `/health*` is not exposed publicly.
- **S3:** versioned, encrypted and private. Lifecycle: exports expire after 7 days; backups move to
  Infrequent Access after 30 days.

**Single EC2** (`envs/single-ec2.tfvars`):

- One `t4g.xlarge` runs `compose.prod.yml` without the `postgres`, `redis` and `backup` services.
  Point `DATABASE_*` and `REDIS_URL` at the managed endpoints.
- Shell access is through Session Manager; no SSH port is open.
- Moving up later: `profile = "ecs"` and apply.

## 5. Email deliverability (SES)

1. Terraform creates:
   - the SES domain identity: DKIM, a custom MAIL FROM `mail.<domain>`, SPF and DMARC;
   - the `…-transactional` configuration set (TLS required; bounced and complaining addresses are
     suppressed at the configuration-set level);
   - an SNS topic subscribed to `https://app.<domain>/api/v1/email/webhooks/ses`.
2. The API:
   - tags every message with `X-SES-CONFIGURATION-SET`;
   - stores the SES message id from the SMTP `250 Ok <id>` reply.
3. The webhook endpoint:
   - accepts only topics listed in `SES_SNS_TOPIC_ARNS`;
   - verifies the SNS signature: the certificate must come from `https://sns.<region>.amazonaws.com`,
     signatures v1 and v2 are supported;
   - confirms the subscription itself;
   - records each bounced recipient. Permanent bounces and complaints suppress the address for the
     workspace that sent it; transient bounces are only recorded.
4. Request production access (leave the SES sandbox) and keep DMARC at `p=none` until the reports
   are clean. See LAUNCH-CHECKLIST → Infrastructure.

## 6. CI/CD

`.github/workflows/ci.yml` runs on every pull request and every push to `main`:

- typecheck, lint, unit tests, build and audit;
- gitleaks;
- API e2e as the restricted role with RLS on;
- the images job: hadolint, `docker compose config`, building the api and web images, a boot
  check of the api image, and Terraform fmt + validate.

`.github/workflows/deploy.yml`:

| Trigger | Environment | Image tag |
|---|---|---|
| CI succeeded on `main` | `staging` (automatic) | `sha-<12>` |
| tag `v*` pushed | `production`: the GitHub environment requires a reviewer's approval | the tag, e.g. `v1.0.0` |
| manual dispatch | chosen | `sha-<12>-manual` |

Each deploy:

1. builds the four images for `linux/arm64` and pushes them to ECR (immutable tags);
2. runs `scripts/ecs-deploy.sh`, which:
   - registers new task definitions;
   - runs the **migrate task and stops if it fails**: services keep the old version;
   - updates web, api and worker and waits for them to stabilise. The ECS deployment circuit
     breaker rolls back a service whose new tasks fail their health checks;
3. smoke-tests `/api/v1/status`.

GitHub setup, per environment (`staging`, `production`):

- **Variables:**
  - `AWS_DEPLOY_ROLE_ARN`: an IAM role trusted for this repository's OIDC tokens;
  - `AWS_REGION`;
  - `ROOT_DOMAIN`;
  - `TURNSTILE_SITE_KEY`;
  - `ECS_SUBNETS`: comma-separated, from the `private_subnets` output;
  - `ECS_SECURITY_GROUP`: from the `app_security_group` output.
- **Production:** add required reviewers, and allow deployments only from `v*` tags.

No AWS keys are stored in GitHub.

**Rollback:** re-run the deploy workflow for the previous tag (*Re-run all jobs* on that run, or
dispatch it). Migrations are forward-only and additive by convention (new columns nullable or with
defaults; destructive changes ship in a later release), so the previous image runs against the
newer schema.

## 7. Observability

- **Logs:** one JSON object per line (pino).
  - Every request line carries `requestId`, `tenantId` and `userId`.
  - Query strings are stripped and `/health` is not logged.
  - Passwords, tokens, cookies, authorisation headers, secrets and card-like numbers are redacted
    (`apps/api/src/runtime/scrub.ts`).
  - On AWS, logs go to CloudWatch `/talentflow/<env>/<service>`.
- **Errors:** set `SENTRY_DSN` to report unexpected errors from the API and the worker: 5xx
  responses, jobs that fail for good, and boot failures.
  - Events are scrubbed the same way, carry no user, cookie or body data, and are tagged with
    request id, tenant and route.
  - `SENTRY_TRACES_SAMPLE_RATE` turns on performance tracing (the SDK is OpenTelemetry-based).
- **Alarms** (CloudWatch → SNS email; add Slack or PagerDuty to the topic):
  - ALB 5xx above 1%;
  - API p95 above 1.5 s;
  - an unhealthy API task;
  - no running worker;
  - RDS CPU and free storage;
  - Redis memory (`noeviction`);
  - SES bounce rate above 4% and complaint rate above 0.1%;
  - error-log bursts;
  - no successful backup in 24 h.
- **Uptime and status page:** point an external checker (Better Stack, UptimeRobot, …) at
  `https://app.<domain>/api/v1/status` and `https://app.<domain>/login`, and publish its status page
  at `status.<domain>`. `/status` also reports maintenance mode.

## 8. Load testing

```bash
k6 run -e PROFILE=smoke perf/k6/recruiter-day.js                                      # local, 1 VU
k6 run -e BASE_URL=https://app.staging.<domain> -e EMAIL=… -e PASSWORD=… perf/k6/recruiter-day.js
k6 run -e BASE_URL=https://app.staging.<domain> perf/k6/smoke-public.js
```

`recruiter-day.js` ramps to 100 virtual recruiters over 9 minutes. Each recruiter:

- loads the home dashboard;
- lists and opens candidates;
- runs searches;
- opens pipeline boards;
- writes an occasional note.

The thresholds fail the run on any of:

- an error rate of 1% or more;
- read p95 of 500 ms or more;
- search p95 of 800 ms or more;
- write p95 of 800 ms or more.

`PROFILE=stress` goes to 300 users. Run it against staging seeded with `pnpm db:seed:load`, using
a user without enforced 2FA. Record the results in `PHASE-5-VERIFICATION.md`.

## 9. Marketing site

`apps/marketing` is a Next.js **static export**: `pnpm --filter @talentflow/marketing build` writes
plain files to `apps/marketing/out` (every page as `path/index.html`, plus `404.html`,
`sitemap.xml`, `robots.txt`, `blog/feed.xml` and `og.png`). It needs no server.

Build-time settings (one build per environment):

| Variable | Production value | Notes |
|---|---|---|
| `NEXT_PUBLIC_SITE_URL` | `https://<domain>` | canonical URLs, sitemap, Open Graph |
| `NEXT_PUBLIC_APP_URL` | `https://app.<domain>` | sign-in and signup links |
| `NEXT_PUBLIC_API_URL` | `https://app.<domain>` | live pricing and the demo form (the API's `WEB_ORIGIN` must include `https://<domain>`) |
| `MARKETING_API_URL` | `https://app.<domain>` | prices read at build time; if unreachable, `content/plans.snapshot.json` is used and the build logs a warning |
| `MARKETING_INDEXABLE` | `true` | anything else → `robots.txt` says `Disallow: /` (staging, previews) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | the widget key | add the apex to the widget's hostnames |
| `NEXT_PUBLIC_PLAUSIBLE_DOMAIN` | `<domain>` or empty | empty = no analytics and no consent banner |
| `NEXT_PUBLIC_SALES_EMAIL`, `NEXT_PUBLIC_SUPPORT_EMAIL` | inboxes | shown on contact pages |

The pricing page also refetches `GET /plans` in the browser, so a price change in the catalogue
shows without rebuilding the site. Content (blog, changelog, legal) changes need a rebuild.

**Publishing** (`scripts/marketing-publish.sh`):

- **AWS** (`deploy/terraform/marketing.tf`, ecs profile): a private S3 bucket behind CloudFront
  with Origin Access Control, a us-east-1 certificate for the apex and `www`, a CloudFront
  Function that maps `/x/` to `/x/index.html`, adds the trailing slash and sends `www` to the apex,
  and the 404 page for unknown keys. The deploy workflow's `marketing` job builds and runs
  `marketing-publish.sh s3 "$MARKETING_BUCKET" "$MARKETING_DISTRIBUTION_ID"` after the app has
  rolled out, then smoke-tests `/`, `/pricing/` and `/sitemap.xml`. Hashed `_next/static` files are
  cached for a year; everything else is revalidated on each request, and the distribution is
  invalidated. The deploy role needs `s3:ListBucket`, `s3:PutObject`, `s3:DeleteObject` on the
  bucket and `cloudfront:CreateInvalidation` on the distribution.
- **Single VPS**: Caddy serves `deploy/vps/marketing` (mounted at `/srv/marketing`) on the apex.
  Build with the production variables (in CI or locally), then
  `scripts/marketing-publish.sh rsync deploy@<host>:/opt/talentflow/deploy/vps/marketing`. No
  restart is needed.

**Content workflow:**

- Blog posts: `content/blog/*.mdx` (front matter `title`, `description`, `date`, `author`,
  optional `draft: true`, hidden unless `MARKETING_SHOW_DRAFTS=true`).
- Changelog: `content/changelog/*.mdx`, newest first by `date`.
- Legal: `content/legal/*.mdx` with `status: "draft" | "reviewed"`. Drafts show a banner, are
  `noindex` and stay out of the sitemap until reviewed (LAUNCH-CHECKLIST §Marketing).
- Comparisons and switch pages: `src/lib/competitors.ts`; the switch steps come from the import
  presets in `packages/types/src/onboarding.ts`, so the site and the importer cannot disagree.
- After changing plan prices: `pnpm --filter @talentflow/marketing plans:snapshot` and commit the
  snapshot.

**Locally:** `pnpm --filter @talentflow/marketing dev` (port 3001), or build and
`node apps/marketing/scripts/serve-out.mjs` to see the export exactly as Caddy serves it.


## 10. Sourcing extension (Chrome)

The extension (`apps/extension`, Phase 6 / Module 7) is not deployed with the stack: it is
a client that each recruiter installs, pointed at the API's public address.

- Build: `NODE_ENV=production pnpm --filter @talentflow/extension build`, then zip the
  contents of `apps/extension/dist` for the Chrome Web Store (or distribute it to managed
  browsers with an enterprise policy). The manifest version follows `apps/extension/package.json`.
- The API needs nothing extra: requests come from the extension with a host permission, so CORS
  allow-lists do not apply. Keys need a plan with API calls (Growth and up), and every call counts
  towards `apiCallsPerMonth` and the per-key rate limit.
- Store listing: the extension asks for `activeTab`, `scripting`, `storage` and one host
  permission chosen by the user; declare in the privacy section that it reads the active page only on
  click and sends it only to the user's own TalentFlow API.
