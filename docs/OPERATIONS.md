# TalentFlow — Operations runbook

Day-2 procedures for staging and production. Deployment and configuration are in
[DEPLOYMENT.md](./DEPLOYMENT.md). Every procedure says what to check before you act and what
"done" looks like.

---

## 1. Service map

| Service | Health | Logs (AWS) | Scales with |
|---|---|---|---|
| web | `GET /login` | `/talentflow/<env>/web` | page traffic |
| api (`PROCESS_ROLE=api`) | `GET /health` (live), `GET /health/ready` (Postgres + Redis) | `/talentflow/<env>/api` | CPU (autoscaling 2→8 in production) |
| worker (`PROCESS_ROLE=worker`) | `GET /health` on `WORKER_HEALTH_PORT` | `/talentflow/<env>/worker` | queue depth (scaled by hand) |
| migrate (one-off) | exit code | `/talentflow/<env>/migrate` | n/a |
| backup (nightly) | the "backup finished" log line | `/talentflow/<env>/backup` | n/a |

Queues: see the platform console → **Queues** (`/admin/queues`) for waiting / active / failed
counts per queue. **Failed jobs** (`/admin/failed-jobs`) lists permanent failures, with retry.

## 2. Alarms → first response

| Alarm | Likely cause | First steps |
|---|---|---|
| `alb-5xx` | bad release; database or Redis unreachable | Sentry and `api` logs for the error. If it started with a deploy, roll back (DEPLOYMENT.md §6). Check `api-unhealthy` and RDS/Redis alarms |
| `api-p95` | slow query; noisy tenant; CPU | RDS Performance Insights, top SQL. `log_min_duration_statement=500` puts slow statements in the RDS log. Scale `api` if CPU-bound |
| `api-unhealthy` | `/health/ready` failing | readiness reports which dependency is down; check RDS / ElastiCache status and security groups |
| `worker-down` | crash loop (often memory: Chromium) | worker logs for the exit reason; raise `worker_memory`; `aws ecs update-service --force-new-deployment` |
| `redis-memory` | queue backlog (worker down or slow); `noeviction` will refuse new jobs at 100% | fix the worker first; console → **Queues** shows which queue is backing up, and pausing it stops new work being picked up while you drain the rest; raise `redis_node_type` if the baseline has grown |
| `db-cpu` / `db-free-storage` | heavy reports; growth | storage autoscaling raises the limit up to 4×; a sustained climb needs a class change (`db_instance_class`, apply in a quiet hour) |
| `ses-bounce-rate` (> 4%) / `ses-complaint-rate` (> 0.1%) | a tenant mailing an old list | console → **Deliverability**: find the workspace; pause its bulk email (suspend if abusive); SES reviews accounts at 5% bounces / 0.5% complaints |
| `error-logs` | error burst | Sentry for the grouped error; logs filtered by `requestId` |
| `backup-missing` | backup task failed or not scheduled | backup logs; run it by hand (§4); PITR still covers you on RDS |

## 3. Maintenance mode

Use the platform console → **Maintenance** (`/admin/maintenance`):

- **Read-only:** the API refuses writes with 503 `MAINTENANCE`. Use it for risky migrations and data
  repairs.
- **Full:** everything except sign-in, health, webhooks and the console answers 503.

Both modes show a banner in the app. Set an end time so the mode switches itself off. Mirror the
message on the status page.

## 4. Backups

| Layer | What | Retention | Restore granularity |
|---|---|---|---|
| RDS automated backups | snapshots + WAL | 30 days (prod), 7 (staging) | any second in the window (PITR) |
| Logical dump (`scripts/backup.sh`) | `pg_dump -Fc`, AES-256 encrypted, SHA-256 checksum, to `s3://talentflow-<env>-backups/postgres/` | 365 days (prod); Infrequent Access after 30 | the nightly dump |
| S3 files | object versioning | 30 days of previous versions | per object |

The logical dump runs at 02:00 IST. On the VPS it is the only database backup, so it must have
`BACKUP_S3_URI` set. To run it by hand:

```bash
# VPS
docker compose -f deploy/vps/compose.prod.yml --env-file deploy/vps/.env exec backup backup.sh
# ECS
aws ecs run-task --cluster talentflow-<env> --task-definition talentflow-<env>-backup --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[<private subnets>],securityGroups=[<app sg>]}"
```

`BACKUP_PASSPHRASE` is the only way to read a dump. It lives in the app secret. Keep a copy
offline, in the company password manager.

## 5. Restore drill (monthly, and before launch)

`scripts/restore-drill.sh` does the following:

1. downloads the newest dump and verifies its checksum;
2. decrypts it;
3. restores it into a scratch database (`talentflow_restore_drill`) on the same server;
4. compares the row counts of the main tables with the live database;
5. prints a JSON summary with the restore time;
6. drops the scratch database.

It never writes to the live database.

```bash
# VPS
docker compose -f deploy/vps/compose.prod.yml --env-file deploy/vps/.env exec backup restore-drill.sh
# Anywhere with psql 16 + the AWS CLI
PGURL=<admin url> BACKUP_S3_URI=s3://talentflow-<env>-backups/postgres BACKUP_PASSPHRASE=… scripts/restore-drill.sh
```

`ok: true` means every table restored, and none has more rows than live. The copy may trail live
by a day of writes.

Record each run below. Targets:

- **RPO:** 24 h with the dump; about 5 min with PITR.
- **RTO:** under 1 h for a full restore.

| Date | Environment | Backup | Restore time | Result | By |
|---|---|---|---|---|---|
| | | | | | |

### Real recovery

1. Put the platform in **full maintenance** (§3).
2. Choose the recovery source:
   - **RDS PITR** for anything recent: restore to a new instance at the chosen time;
   - **the logical dump** for anything else: `pg_restore` into a new database.
3. Point the new database at the app:
   1. run `pnpm db:roles` against it using the migrate task with `DATABASE_ADMIN_URL` (this
      recreates the role grants a dump does not carry);
   2. run the migrate task;
   3. update the `DATABASE_*` URLs in the secret.
4. Roll the services.
5. Turn maintenance off.
6. Write up what was lost (the window since the recovery point) and tell the affected workspaces.

## 6. Releases

- Staging deploys itself from `main`. Production ships when a `v*` tag is pushed and a reviewer
  approves the deployment.
- Before tagging: CI is green on the commit, staging has been smoke-tested, and the migration
  section of the PR states whether the change is additive.
- Rollback means redeploying the previous tag (DEPLOYMENT.md §6).

## 7. Secrets rotation

| Secret | How |
|---|---|
| JWT access / refresh | Change in the secret, roll the services. Everyone signs in again. |
| Database role passwords | `ALTER ROLE … PASSWORD` as admin, update the three URLs in the secret, roll. |
| Payment webhook secrets | Add the new one comma-separated (`old,new`), roll, switch the provider, then remove the old one. |
| `SECURITY_ENCRYPTION_KEY` | **Do not rotate in place.** It encrypts stored 2FA secrets; rotation needs a re-encryption job (not yet built), so treat it like a root key. |
| `BACKUP_PASSPHRASE` | New dumps use the new value; keep the old one for as long as old dumps are retained. |

## 8. Incidents

1. Acknowledge the alarm, and open an incident note with times in UTC and IST.
2. Stop the bleeding: roll back, scale, or turn on maintenance.
3. Update the status page within 15 minutes of customer impact, then every 30 minutes.
4. Afterwards, write up the timeline, cause, impact (workspaces, duration) and follow-ups within
   5 working days.
5. If personal data may have been exposed, follow the breach-response plan (owner item in
   LAUNCH-CHECKLIST → Infrastructure: who decides, who notifies the Data Protection Board and the
   affected workspaces, and in what time).
