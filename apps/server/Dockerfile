# syntax=docker/dockerfile:1
# Twiggy Genie API + MCP server. Build from the repo root:
#   docker build -f apps/server/Dockerfile -t twiggy-server .
FROM node:22-bookworm-slim AS build
WORKDIR /app
# Prisma's query engine needs OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

# Dependencies first, for layer caching. The schema is needed by the
# workspace's postinstall (prisma generate).
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/server/prisma apps/server/prisma
RUN npm ci -w apps/server --no-audit --no-fund

COPY apps/server apps/server
RUN npm run build -w apps/server

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    PORT=3001 \
    DATABASE_URL=file:/var/lib/twiggy/twiggy.db \
    DATA_DIR=/app/data
WORKDIR /app
# Built server, its node_modules (incl. the Prisma CLI for `db push`) and the schema.
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/server/package.json apps/server/
COPY --from=build /app/apps/server/prisma apps/server/prisma
COPY --from=build /app/apps/server/dist apps/server/dist
COPY apps/server/docker-entrypoint.sh /usr/local/bin/twiggy-entrypoint
RUN chmod +x /usr/local/bin/twiggy-entrypoint \
 && mkdir -p /var/lib/twiggy /app/data \
 && chown -R node:node /var/lib/twiggy /app/apps/server
USER node
VOLUME ["/var/lib/twiggy"]
EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["twiggy-entrypoint"]
