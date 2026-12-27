FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS edge
FROM node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# The server does not run the DSH desktop client.
RUN npm pkg delete 'dependencies.@deepseek-ai/dsh' && npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5
WORKDIR /app
RUN apk add --no-cache su-exec tini && ln -s /data/modelport /app/.local
COPY --from=edge /usr/bin/caddy /usr/bin/caddy
COPY --from=deps /app/node_modules ./node_modules
COPY --chown=node:node src ./src
COPY --chown=node:node deploy/fly/ ./deploy/fly/
RUN caddy validate --config deploy/fly/Caddyfile && MODE=bootstrap caddy validate --config deploy/fly/Caddyfile
ENTRYPOINT ["/sbin/tini", "-s", "-g", "--", "/bin/sh", "/app/deploy/fly/start.sh"]
