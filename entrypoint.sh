#!/bin/sh
# Starts tailscaled in userspace mode (no TUN needed on Railway), joins the private Headscale network in the background,
# and always starts the API so the healthcheck passes even if the VPN join is slow.
mkdir -p /data/ts /data/.android
tailscaled --tun=userspace-networking --state=/data/ts/state --socket=/tmp/tailscaled.sock 2>&1 | sed 's/^/[tailscaled] /' &
(
  for i in $(seq 1 20); do [ -S /tmp/tailscaled.sock ] && break; sleep 1; done
  # Already registered (state on the volume): tailscaled reconnects by itself. Re-running `up --authkey`
  # on a registered node breaks the control dial on the custom Headscale port, so only fall back to it
  # if the saved node never reaches Running.
  RUNNING=""
  if [ -s /data/ts/state ]; then
    for i in $(seq 1 45); do
      if tailscale --socket=/tmp/tailscaled.sock status --json 2>/dev/null | grep -q '"BackendState": "Running"'; then RUNNING=1; break; fi
      sleep 2
    done
  fi
  if [ -n "$RUNNING" ]; then
    echo "[tailscale] existing node state is Running, skipping up"
  elif [ -n "$HEADSCALE_URL" ] && [ -n "$TS_AUTHKEY" ]; then
    timeout 120 tailscale --socket=/tmp/tailscaled.sock up --login-server="$HEADSCALE_URL" --authkey="$TS_AUTHKEY" --hostname="${TS_HOSTNAME:-svpt-runner}" --accept-dns=false 2>&1 | sed 's/^/[tailscale-up] /'
    tailscale --socket=/tmp/tailscaled.sock status 2>&1 | head -5 | sed 's/^/[tailscale-status] /'
  else
    echo "[tailscale] HEADSCALE_URL or TS_AUTHKEY missing"
  fi
) &
adb start-server 2>&1 | sed 's/^/[adb] /' || true
exec node server.js
