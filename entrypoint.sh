#!/bin/sh
# Starts tailscaled in userspace mode (no TUN needed on Railway), joins the private Headscale network, then the API.
set -e
mkdir -p /data/ts /data/.android
tailscaled --tun=userspace-networking --state=/data/ts/state --socket=/tmp/tailscaled.sock >/tmp/tailscaled.log 2>&1 &
for i in 1 2 3 4 5 6 7 8 9 10; do [ -S /tmp/tailscaled.sock ] && break; sleep 1; done
if [ -n "$HEADSCALE_URL" ] && [ -n "$TS_AUTHKEY" ]; then
  tailscale --socket=/tmp/tailscaled.sock up --login-server="$HEADSCALE_URL" --authkey="$TS_AUTHKEY" --hostname="${TS_HOSTNAME:-svpt-runner}" --accept-dns=false || echo "tailscale up failed (API still starts)"
fi
adb start-server || true
exec node server.js
