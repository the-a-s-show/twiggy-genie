# syntax=docker/dockerfile:1
# Twiggy Genie in ONE container, for hosting platforms (Railway, Fly.io,
# Render...): the API + MCP server also serves the built web app, so one URL
# answers the app, /api, /mcp and /.well-known. Build from the repo root:
#   docker build -t twiggy-genie .
# Local multi-container setup (nginx + server): docker-compose.yml instead.
#
# Needs: JWT_SECRET (and GEMINI_API_KEY for chat). Mount a persistent disk at
# /var/lib/twiggy so users, carts and orders survive restarts. The platform's
# PORT is honoured.

FROM node:22-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
RUN npm ci -w apps/web --no-audit --no-fund
COPY apps/web apps/web
# The optional OTP badge stays hidden unless this is "true" (see README).
ARG VITE_OTP_ENABLED=false
RUN VITE_OTP_ENABLED=$VITE_OTP_ENABLED npm run build -w apps/web

FROM node:22-bookworm-slim AS server
WORKDIR /app
# Prisma's query engine needs OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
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
    DATA_DIR=/app/data \
    WEB_DIST_DIR=/app/web \
    TRUST_PROXY=1
WORKDIR /app
COPY --from=server /app/package.json /app/package-lock.json ./
COPY --from=server /app/node_modules ./node_modules
COPY --from=server /app/apps/server/package.json apps/server/
COPY --from=server /app/apps/server/prisma apps/server/prisma
COPY --from=server /app/apps/server/dist apps/server/dist
COPY --from=web /app/apps/web/dist /app/web
# The catalog is part of the image and upserted on every start.
COPY data /app/data
COPY apps/server/docker-entrypoint.sh /usr/local/bin/twiggy-entrypoint
COPY deploy-entrypoint.sh /usr/local/bin/twiggy-deploy-entrypoint
RUN chmod +x /usr/local/bin/twiggy-entrypoint /usr/local/bin/twiggy-deploy-entrypoint \
 && mkdir -p /var/lib/twiggy \
 && chown -R node:node /var/lib/twiggy /app/apps/server
# Starts as root only to make a freshly mounted disk writable, then runs the
# server as the unprivileged "node" user (see deploy-entrypoint.sh).
EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["twiggy-deploy-entrypoint"]
