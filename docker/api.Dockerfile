# syntax=docker/dockerfile:1.7
#
# TalentFlow API image: the `api` and `worker` services run this same image
# (PROCESS_ROLE=api | worker), and the `migrate` target is the one-off job that
# applies migrations and RLS policies before a release goes live.
#
#   docker build -f docker/api.Dockerfile --target api     -t talentflow-api .
#   docker build -f docker/api.Dockerfile --target migrate -t talentflow-migrate .
#
# No secret is baked in: every value arrives as an environment variable at run
# time and is validated by the API's Zod schema at boot.

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true \
    NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app

# ---- dependencies (cached until a manifest or the lockfile changes) ----------
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/config/package.json packages/config/
COPY packages/types/package.json packages/types/
COPY packages/ui/package.json packages/ui/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @talentflow/api... --filter @talentflow/config

# ---- build -------------------------------------------------------------------
FROM deps AS build
COPY packages packages
COPY apps/api apps/api
COPY turbo.json ./
RUN pnpm --filter @talentflow/api exec prisma generate \
 && pnpm --filter @talentflow/types build \
 && pnpm --filter @talentflow/api build

# ---- migrate: `prisma migrate deploy` + rls.sql as the migrator role --------
# Needs DATABASE_MIGRATION_URL (owner) and DATABASE_URL / DATABASE_SYSTEM_URL
# (the runtime roles the policy check inspects).
FROM build AS migrate
WORKDIR /app/apps/api
USER node
CMD ["sh", "-c", "pnpm prisma:deploy && pnpm prisma:rls && pnpm db:check-rls"]

# ---- runtime: api / worker ----------------------------------------------------
FROM build AS prune
# Development dependencies (Nest CLI, Jest, ESLint, tsx…) are not shipped.
# `pnpm deploy` copies the package with production dependencies only (workspace
# packages included, built `dist` and all); the Prisma client is then generated
# against the same version the lockfile pinned.
RUN pnpm --filter @talentflow/api --prod deploy /out \
 && rm -rf /out/src /out/test \
 && cp -r apps/api/dist /out/dist \
 && cd /out \
 && npx --yes "prisma@$(node -p "require('@prisma/client/package.json').version")" generate --schema prisma/schema.prisma

FROM node:${NODE_VERSION}-bookworm-slim AS api
# Chromium renders PDFs (branded resumes, invoices, reports) for the worker.
# Fonts cover Latin, Devanagari and the other Indic scripts in candidate names.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-core tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=4000 \
    CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium \
    LOG_FORMAT=json
WORKDIR /app
COPY --from=prune --chown=node:node /out ./
USER node
EXPOSE 4000
# The worker role answers /health on WORKER_HEALTH_PORT (set it to 4000 there).
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.WORKER_HEALTH_PORT||process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
