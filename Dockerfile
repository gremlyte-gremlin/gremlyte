# Pinned to a specific Node 22 release (node:sqlite needs >= 22.13). Bump deliberately; add a digest (@sha256:...) to pin harder.
FROM node:22.23.4-slim AS base

FROM base AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci

FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM base AS runner
WORKDIR /app
# Shown by /api/version and in the header tooltip: docker build --build-arg BUILD_TIME=$(date -u +%FT%TZ) .
ARG BUILD_TIME=
ENV BUILD_TIME=$BUILD_TIME
ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
# SQLite lives here: mount a volume (docker-compose.yml does).
ENV SQLITE_DATA_DIR=/data

RUN groupadd --gid 1001 nextjs \
  && useradd --uid 1001 --gid nextjs --shell /bin/bash --create-home nextjs \
  && mkdir -p /data && chown nextjs:nextjs /data

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nextjs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nextjs /app/.next/static ./.next/static

USER nextjs
VOLUME /data
EXPOSE 3000
# /api/health answers 200 even before auth is configured, so this only checks the process is serving.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT||3000}/api/health`).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.js"]
