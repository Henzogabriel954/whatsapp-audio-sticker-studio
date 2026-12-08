#!/bin/sh
set -eu

# Generate an ephemeral shared token if not explicitly provided
if [ -z "${WA_BRIDGE_TOKEN:-}" ]; then
  if [ -r /proc/sys/kernel/random/uuid ]; then
    WA_BRIDGE_TOKEN="$(cat /proc/sys/kernel/random/uuid)"
  else
    WA_BRIDGE_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")"
  fi
  export WA_BRIDGE_TOKEN
fi

export WA_BRIDGE_PORT="${WA_BRIDGE_PORT:-3099}"
export WA_BRIDGE_URL="${WA_BRIDGE_URL:-http://127.0.0.1:${WA_BRIDGE_PORT}}"

BRIDGE_PID=""
RUST_PID=""

shutdown() {
  if [ -n "$RUST_PID" ]; then
    kill -TERM "$RUST_PID" 2>/dev/null || true
  fi
  if [ -n "$BRIDGE_PID" ]; then
    kill -TERM "$BRIDGE_PID" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
  exit 0
}

trap shutdown INT TERM

node /app/wa-bridge/server.js &
BRIDGE_PID=$!

/app/hstick-backend &
RUST_PID=$!

# Wait for Rust backend; if it exits, stop bridge as well
set +e
wait "$RUST_PID"
EXIT_CODE=$?
kill -TERM "$BRIDGE_PID" 2>/dev/null || true
wait "$BRIDGE_PID" 2>/dev/null || true
exit "$EXIT_CODE"
