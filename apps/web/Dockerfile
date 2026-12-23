# syntax=docker/dockerfile:1
# Twiggy Genie web app, served by nginx, which also proxies /api, /mcp and
# /.well-known to the server container. Build from the repo root:
#   docker build -f apps/web/Dockerfile -t twiggy-web .
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
RUN npm ci -w apps/web --no-audit --no-fund
COPY apps/web apps/web
# The OTP badge is left out unless this is "true": a production server has no
# SMS or email provider and answers code requests with 503. Set it together
# with NODE_ENV=development on the server for the local OTP demo.
ARG VITE_OTP_ENABLED=false
RUN VITE_OTP_ENABLED=$VITE_OTP_ENABLED npm run build -w apps/web

FROM nginx:1.27-alpine
# The nginx image renders templates with envsubst at start (only defined vars).
ENV TWIGGY_API_HOST=server:3001
COPY apps/web/nginx.conf /etc/nginx/templates/default.conf.template
COPY apps/web/proxy.inc apps/web/headers.inc /etc/nginx/conf.d/
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
