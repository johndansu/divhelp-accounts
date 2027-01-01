# syntax=docker/dockerfile:1
# The live server's images, built from the repo root:
#   docker compose -f deploy/compose.yaml build
# Three targets: api (NestJS), web (Nginx with the built app) and backup (pg_dump, age, rclone).
# Every image is an Alpine variant (CLAUDE.md).

ARG NODE_IMAGE=node:22-alpine

# ---- Build everything once -------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
RUN npm install -g pnpm@12.26.0
WORKDIR /repo
# The manifests first, so a code change does not reinstall every package.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/accounting/package.json packages/accounting/
COPY packages/reports/package.json packages/reports/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile
# Only the code, so a change under deploy/ does not rebuild the app.
COPY tsconfig.base.json turbo.json ./
COPY packages/ packages/
COPY apps/ apps/
# Builds the packages, the API and the web app (which also checks the phone bundle sizes).
RUN pnpm build

# ---- The API's packages: only what it runs with, no build or test tools ---------------
FROM ${NODE_IMAGE} AS api-packages
RUN npm install -g pnpm@12.26.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/accounting/package.json packages/accounting/
COPY packages/reports/package.json packages/reports/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --prod --frozen-lockfile --filter "@divhelp/api..."

# ---- API -------------------------------------------------------------------------------
# pnpm and its package store stay behind in api-packages.
FROM ${NODE_IMAGE} AS api
WORKDIR /app
COPY --from=api-packages /app ./
COPY --from=build /repo/packages/accounting/dist packages/accounting/dist
COPY --from=build /repo/packages/reports/dist packages/reports/dist
COPY --from=build /repo/packages/shared/dist packages/shared/dist
COPY --from=build /repo/apps/api/dist apps/api/dist
COPY --from=build /repo/apps/api/drizzle apps/api/drizzle
# Secure sign-in cookies (apps/api/src/auth/cookies.ts), and the school's own clock.
ENV NODE_ENV=production \
    TZ=Africa/Lagos \
    API_PORT=3000
WORKDIR /app/apps/api
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/health || exit 1
CMD ["node", "dist/main.js"]

# ---- Web: Nginx serves the app and passes /api to the API ------------------------------
FROM nginx:alpine AS web
# openssl makes the stand-in certificate used until Let's Encrypt has issued the real one.
RUN apk add --no-cache openssl \
  && rm -f /etc/nginx/conf.d/default.conf
COPY deploy/nginx/templates/ /etc/nginx/templates/
COPY deploy/nginx/divhelp/ /etc/nginx/divhelp/
COPY --chmod=755 deploy/nginx/40-divhelp-certificate.sh /docker-entrypoint.d/
COPY --chmod=755 deploy/nginx/divhelp-use-certificate /usr/local/bin/
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html

# ---- Backups: a daily encrypted copy that leaves the server ----------------------------
FROM postgres:16-alpine AS backup
# age encrypts each backup to the school's public key, so the server itself cannot read old
# backups; rclone copies them to the off-site store (any of the providers rclone supports).
# The off-site store is set up with RCLONE_CONFIG_* lines in backup.env; the empty file only
# stops rclone saying it has none.
RUN apk add --no-cache age rclone tzdata \
  && mkdir -p /root/.config/rclone \
  && touch /root/.config/rclone/rclone.conf
ENV TZ=Africa/Lagos
COPY --chmod=755 deploy/backup/backup.sh /usr/local/bin/divhelp-backup
COPY --chmod=755 deploy/backup/restore-check.sh /usr/local/bin/divhelp-restore-check
COPY --chmod=755 deploy/backup/restore.sh /usr/local/bin/divhelp-restore
COPY deploy/backup/crontab /etc/crontabs/root
HEALTHCHECK --interval=1h --timeout=10s --start-period=1m --retries=1 \
  CMD test -n "$(find /backups -maxdepth 1 -name last-success -mmin -1560 2>/dev/null)" || exit 1
# crond starts its jobs with an empty environment, so the settings are saved for them first
# (only root can read the file, inside the container).
ENTRYPOINT []
CMD ["sh", "-c", "umask 077 && mkdir -p /run/divhelp && export -p > /run/divhelp/env && exec crond -f -l 8"]
