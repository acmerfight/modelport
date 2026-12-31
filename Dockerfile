FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS edge
FROM node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/gateway/package.json ./apps/gateway/
COPY packages/contracts/package.json ./packages/contracts/
RUN --mount=type=cache,target=/root/.npm npm ci --workspace apps/gateway --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:26.13.1-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5
WORKDIR /app
RUN apk add --no-cache su-exec tini
COPY --from=edge /usr/bin/caddy /usr/bin/caddy
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/gateway/node_modules ./apps/gateway/node_modules
COPY --chown=node:node packages/contracts/ ./packages/contracts/
COPY apps/gateway/package.json ./apps/gateway/
COPY --chown=node:node apps/gateway/src/ ./apps/gateway/src/
RUN ln -s /data/modelport /app/apps/gateway/.local
COPY --chown=node:node deploy/fly/ ./deploy/fly/
RUN caddy validate --config deploy/fly/Caddyfile && MODE=bootstrap caddy validate --config deploy/fly/Caddyfile
WORKDIR /app/apps/gateway
RUN sh -n /app/deploy/fly/start.sh && node --input-type=module -e 'import "./src/main.ts"'
ENTRYPOINT ["/sbin/tini", "-s", "-g", "--", "/bin/sh", "/app/deploy/fly/start.sh"]

# Exercise the unprivileged gateway image check in the same disposable PR.
