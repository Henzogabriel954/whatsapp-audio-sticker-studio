FROM rust:1-slim-bookworm AS rust-builder

WORKDIR /build
COPY backend-rs/Cargo.toml ./Cargo.toml
COPY backend-rs/src ./src
RUN cargo build --release

FROM node:22-slim AS node-deps

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:22-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=rust-builder /build/target/release/hstick-backend /app/hstick-backend
COPY --from=node-deps /app/node_modules ./node_modules
COPY package.json ./
COPY wa-bridge ./wa-bridge
COPY src ./src
COPY public ./public
COPY admin-public ./admin-public
COPY docker-entrypoint.sh /app/docker-entrypoint.sh

RUN chmod +x /app/hstick-backend /app/docker-entrypoint.sh \
  && mkdir -p /app/auth /app/tmp /app/data \
  && chown -R node:node /app/auth /app/tmp /app/data

USER node

ENV NODE_ENV=production \
    PORT=3000 \
    ADMIN_PORT=3001 \
    HOST=0.0.0.0 \
    AUTH_DIR=/app/auth \
    TMP_DIR=/app/tmp \
    DATA_DIR=/app/data \
    PUBLIC_DIR=/app/public \
    ADMIN_PUBLIC_DIR=/app/admin-public \
    WA_BRIDGE_PORT=3099 \
    WA_BRIDGE_URL=http://127.0.0.1:3099 \
    MAX_CONCURRENT_CONVERSIONS=2 \
    MAX_QUEUE_DEPTH=20

EXPOSE 3000 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD ["node", "-e", "Promise.all([fetch('http://127.0.0.1:3000/api/health'),fetch('http://127.0.0.1:3001/api/admin/health')]).then(([a,b])=>process.exit(a.ok&&b.ok?0:1)).catch(()=>process.exit(1))"]

STOPSIGNAL SIGTERM
CMD ["/app/docker-entrypoint.sh"]
