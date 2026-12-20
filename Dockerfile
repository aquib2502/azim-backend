FROM node:22-bookworm-slim AS base
# Prisma picks its migration engine by the installed OpenSSL, which the slim image lacks.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS build
# These come first because `npm ci` generates the client. Without tsconfig.json the generator writes
# imports ending in .ts, which the compiled server cannot load.
COPY package.json package-lock.json prisma.config.ts tsconfig.json ./
COPY prisma/schema.prisma prisma/schema.prisma
RUN npm ci
COPY tsconfig.build.json ./
COPY src src
RUN npm run build && npm prune --omit=dev

FROM base
ENV NODE_ENV=production \
  PORT=4000 \
  UPLOAD_DIR=/data/uploads \
  CHECKPOINT_DISABLE=1 \
  NPM_CONFIG_UPDATE_NOTIFIER=false
# The server runs from dist. The command line tools (admin:create, seed) run from the sources with tsx.
COPY package.json prisma.config.ts ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY --from=build /app/src src
COPY prisma prisma
COPY scripts/create-admin.ts scripts/seed.ts scripts/import-catalog.ts scripts/
# A new volume mounted here takes this owner.
RUN mkdir -p /data/uploads && chown node:node /data/uploads
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/v1/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# exec, so the server receives the stop signal itself.
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && exec node dist/server.js"]
