# SVProTeam TV: implementation notes

Flow: n8n webhook -> consent check -> runner (Railway, private network) -> tailscale nc over Headscale -> TV adb :5555 -> report -> AI summary -> session closed.

- Isolation: tvs get tag:tv, the runner tag:runner. headscale-policy.json lets only the runner reach tv port 5555; TVs cannot reach each other. Use one pre-auth key per customer (single-use, 1h expiry, tagged tag:tv).
- Safety: no root, no firmware, no factory reset, no free shell. Protected packages cannot be disabled. disable-user is reversible; `rollback` reverts every change made in a session (settings, disabled apps, installed apps). Sessions expire in max 60 min. Audit log: /data/audit.jsonl.
- Actions: info, baseline, clear_cache, animations, list_apps, disable_app, enable_app, launch, install_apk (from R2), uninstall_app (session-installed only), rollback, net_diag, speed_test, stream_diag, perf_diag, app_diag, force_stop, report, screenshot.
- Launcher prototype: prototype/index.html (D-pad: arrows, OK, Back = switch to original UI).
