FROM node:22-slim AS deps

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:22-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY public ./public
COPY admin-public ./admin-public

RUN mkdir -p /app/auth /app/tmp /app/data && chown -R node:node /app/auth /app/tmp /app/data

USER node

ENV NODE_ENV=production \
    PORT=3000 \
    ADMIN_PORT=3001 \
    HOST=0.0.0.0 \
    AUTH_DIR=/app/auth \
    TMP_DIR=/app/tmp \
    DATA_DIR=/app/data

EXPOSE 3000 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD ["node", "-e", "Promise.all([fetch('http://127.0.0.1:3000/api/health'),fetch('http://127.0.0.1:3001/api/admin/health')]).then(([a,b])=>process.exit(a.ok&&b.ok?0:1)).catch(()=>process.exit(1))"]

STOPSIGNAL SIGTERM
CMD ["node", "src/server.js"]
