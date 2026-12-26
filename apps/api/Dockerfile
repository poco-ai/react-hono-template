FROM oven/bun:1.5.0-slim AS deps

WORKDIR /app

COPY package.json bun.lock tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY packages/create-app/package.json packages/create-app/package.json
COPY presets/package.json presets/package.json

# Skip root `prepare` (husky is a devDependency excluded by --production).
RUN bun install --frozen-lockfile --production --ignore-scripts

FROM oven/bun:1.5.0-slim AS runner

WORKDIR /app
ENV NODE_ENV=production

COPY --from=deps --chown=bun:bun /app /app
COPY --chown=bun:bun packages/shared/src packages/shared/src
COPY --chown=bun:bun apps/api/src apps/api/src
COPY --chown=bun:bun apps/api/drizzle apps/api/drizzle
COPY --chown=bun:bun apps/api/drizzle-pg apps/api/drizzle-pg
COPY --chown=bun:bun apps/api/tsconfig.json apps/api/tsconfig.json

RUN mkdir -p /app/apps/api/data && chown bun:bun /app/apps/api/data

WORKDIR /app/apps/api

USER bun
EXPOSE 8787
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=3 \
	CMD ["bun", "-e", "if (!(await fetch('http://127.0.0.1:8787/healthz')).ok) process.exit(1)"]

CMD ["bun", "src/server.ts"]
