# CloudNotes on your own server. Build: docker compose build   Run: docker compose up -d   (see docs/DOCKER.md)

# ---- build the web app and the server ----
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npx vite build && node scripts/build-docker.mjs

# ---- what actually runs: Node plus two things, the built app and one server file ----
FROM node:24-slim
ENV NODE_ENV=production \
    DATA_DIR=/data \
    STATIC_DIR=/app/dist \
    PORT=8787 \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/docker/dist/server.mjs ./server.mjs
COPY --from=build /app/docker/dist/reset.mjs ./reset.mjs
# `docker exec cloudnotes reset 2fa` and friends (see docs/DOCKER.md)
RUN printf '#!/bin/sh\nexec node /app/reset.mjs "$@"\n' > /usr/local/bin/reset && chmod 755 /usr/local/bin/reset
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]
