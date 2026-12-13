// SVProTeam TV runner: a small, locked-down HTTP API that n8n calls to run an allowlisted set of
// ADB actions on a customer's Android TV, over a private Headscale (Tailscale-protocol) network.
// ADB is never exposed publicly. Every action needs a session the customer consented to.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const registry = require('./registry');
const meta = require('./meta');

const TOKEN = process.env.RUNNER_TOKEN || '';
if (TOKEN.length < 24) { console.error('RUNNER_TOKEN (24+ chars) is required'); process.exit(1); }
const PORT = Number(process.env.PORT || 8080);
const TS_SOCK = '/tmp/tailscaled.sock';
const MAX_TTL_MIN = 60;

const sessions = new Map(); // id -> { ip, port, bridge, serial, expires, customer, installed:Set }
let nextPort = 15000;

const audit = (e) => {
  const line = JSON.stringify({ t: new Date().toISOString(), ...e });
  console.log(line);
  try { fs.appendFileSync('/data/audit.jsonl', line + '\n'); } catch {}
};

const bad = (status, msg) => Object.assign(new Error(msg), { status });
const isTailnetIp = (ip) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(ip);
const PKG = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/;
// Never touched: system core, Google services, launcher and input.
const PROTECTED = ['android', 'com.android.', 'com.google.android.gms', 'com.google.android.gsf', 'com.google.android.tvlauncher',
  'com.google.android.tvrecommendations', 'com.google.android.inputmethod', 'com.google.android.tts', 'com.google.android.webview',
  'com.android.vending', 'com.google.android.packageinstaller', 'com.nes.', 'com.mediatek', 'com.qualcomm', 'com.amlogic'];
const isProtected = (p) => PROTECTED.some((x) => p === x || (x.endsWith('.') && p.startsWith(x)) || p.startsWith(x + '.'));

const adb = (s, args, opts = {}) => run('adb', ['-s', s.serial, ...args], { timeout: opts.timeout || 60000, maxBuffer: 20 * 1024 * 1024, encoding: opts.encoding || 'utf8' });
const sh = async (s, cmd) => (await adb(s, ['shell', cmd])).stdout.trim();

function r2() {
  const { R2_ACCOUNT_ID: a, R2_ACCESS_KEY_ID: k, R2_SECRET_ACCESS_KEY: x, R2_BUCKET: b } = process.env;
  if (!a || !k || !x || !b) throw bad(503, 'R2 is not configured');
  const { S3Client } = require('@aws-sdk/client-s3');
  return { client: new S3Client({ region: 'auto', endpoint: `https://${a}.r2.cloudflarestorage.com`, credentials: { accessKeyId: k, secretAccessKey: x } }), bucket: b };
}

async function startSession({ customer, tailscaleIp, ttlMinutes }) {
  if (!customer || typeof customer !== 'string' || customer.length > 80) throw bad(400, 'customer is required');
  if (!isTailnetIp(tailscaleIp)) throw bad(400, 'tailscaleIp must be a private tailnet address (100.64.0.0/10)');
  const ttl = Math.min(Math.max(Number(ttlMinutes) || 30, 5), MAX_TTL_MIN);
  const port = nextPort++; if (nextPort > 15900) nextPort = 15000;
  const bridge = spawn('socat', [`TCP-LISTEN:${port},bind=127.0.0.1,fork,reuseaddr`, `EXEC:tailscale --socket=${TS_SOCK} nc ${tailscaleIp} 5555`], { stdio: 'ignore' });
  let bridgeErr = null; bridge.on('error', (e) => { bridgeErr = e; });
  await new Promise((r) => setTimeout(r, 400));
  if (bridgeErr) throw bad(500, 'Bridge failed to start');
  const serial = `127.0.0.1:${port}`;
  let out = '';
  try { out = (await run('adb', ['connect', serial], { timeout: 30000 })).stdout; } catch (e) { out = String(e.stdout || e.message); }
  if (!/connected to/.test(out)) { bridge.kill(); throw bad(502, 'Could not reach the TV: ' + out.trim().slice(0, 200)); }
  const id = crypto.randomUUID();
  const s = { id, customer, ip: tailscaleIp, port, serial, bridge, expires: Date.now() + ttl * 60000, installed: new Set(), undo: registry.undoStack(customer) }; // undo log is persisted per customer, so a rollback still works after the session or the runner restarted
  sessions.set(id, s);
  audit({ ev: 'session_start', id, customer, ip: tailscaleIp, ttl });
  // "unauthorized" means the TV is still waiting for the customer to tap Allow on the screen.
  const state = (await adb(s, ['get-state']).then((r) => r.stdout.trim(), (e) => String(e.stderr || e.message).trim())) || 'unknown';
  return { sessionId: id, expiresAt: new Date(s.expires).toISOString(), adbState: state, note: /unauthorized/.test(out + state) ? 'TV shows an "Allow USB debugging" prompt: customer must accept it.' : undefined };
}

async function endSession(id, why = 'ended') {
  const s = sessions.get(id); if (!s) return;
  sessions.delete(id);
  try { await run('adb', ['disconnect', s.serial], { timeout: 10000 }); } catch {}
  try { s.bridge.kill(); } catch {}
  audit({ ev: 'session_end', id, customer: s.customer, why });
}
setInterval(() => { for (const [id, s] of sessions) if (s.expires < Date.now()) endSession(id, 'expired'); }, 30000).unref();

// Read-only diagnostics need the customer's 'diagnose' consent; anything that changes the TV (or looks at its screen) needs 'fix'.
const READ_ONLY = new Set(['info', 'baseline', 'list_apps', 'net_diag', 'speed_test', 'stream_diag', 'perf_diag', 'app_diag', 'report', 'rollback']);

const ACTIONS = {
  async info(s) {
    const p = async (k) => sh(s, `getprop ${k}`);
    const [model, brand, rel, sdk, abi] = await Promise.all([p('ro.product.model'), p('ro.product.brand'), p('ro.build.version.release'), p('ro.build.version.sdk'), p('ro.product.cpu.abi')]);
    const mem = await sh(s, 'head -3 /proc/meminfo');
    const disk = await sh(s, 'df /data | tail -1');
    return { model, brand, android: rel, sdk: Number(sdk), abi, meminfo: mem, dataPartition: disk };
  },
  async baseline(s) {
    const info = await ACTIONS.info(s);
    const anim = await sh(s, 'settings get global window_animation_scale; settings get global transition_animation_scale; settings get global animator_duration_scale');
    const thirdParty = (await sh(s, 'pm list packages -3')).split('\n').filter(Boolean).length;
    const disabled = (await sh(s, 'pm list packages -d')).split('\n').filter(Boolean).length;
    const top = await sh(s, 'top -b -n 1 -m 8 2>/dev/null | head -16');
    return { ...info, animationScales: anim.split('\n'), thirdPartyApps: thirdParty, disabledApps: disabled, top };
  },
  async clear_cache(s) { await sh(s, 'pm trim-caches 999999999999'); return { ok: true }; },
  async animations(s, { scale }) {
    const v = Number(scale); if (!(v >= 0 && v <= 1)) throw bad(400, 'scale must be between 0 and 1');
    for (const k of ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale']) {
      const prev = await sh(s, `settings get global ${k}`);
      s.undo.push({ type: 'setting', key: k, value: prev === 'null' ? '1.0' : prev });
      await sh(s, `settings put global ${k} ${v}`);
    }
    return { ok: true, scale: v };
  },
  async list_apps(s, { disabled } = {}) { return { packages: (await sh(s, disabled ? 'pm list packages -d' : 'pm list packages -3')).split('\n').map((l) => l.replace('package:', '')).filter(Boolean) }; },
  async disable_app(s, { package: pkg }) {
    if (!PKG.test(pkg || '') || isProtected(pkg)) throw bad(400, 'Package is invalid or protected');
    s.undo.push({ type: 'enable', package: pkg });
    return { ok: true, out: await sh(s, `pm disable-user --user 0 ${pkg}`) }; // reversible with enable_app / rollback
  },
  async enable_app(s, { package: pkg }) {
    if (!PKG.test(pkg || '')) throw bad(400, 'Invalid package');
    return { ok: true, out: await sh(s, `pm enable ${pkg}`) };
  },
  async launch(s, { package: pkg }) {
    if (!PKG.test(pkg || '')) throw bad(400, 'Invalid package');
    return { ok: true, out: await sh(s, `monkey -p ${pkg} -c android.intent.category.LAUNCHER 1`) };
  },
  async install_apk(s, { key, package: pkg }) {
    if (!/^[\w./-]{1,200}\.apk$/.test(key || '') || key.includes('..')) throw bad(400, 'key must be an .apk path in the R2 bucket');
    const { client, bucket } = r2();
    const { GetObjectCommand } = require('@aws-sdk/client-s3');
    const obj = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const tmp = `/tmp/${crypto.randomUUID()}.apk`;
    await new Promise((res, rej) => obj.Body.pipe(fs.createWriteStream(tmp)).on('finish', res).on('error', rej));
    try {
      const sha = crypto.createHash('sha256').update(fs.readFileSync(tmp)).digest('hex');
      const out = (await adb(s, ['install', '-r', '-d', tmp], { timeout: 240000 })).stdout.trim();
      if (!/Success/.test(out)) throw bad(502, 'Install failed: ' + out.slice(0, 200));
      if (pkg && PKG.test(pkg)) { s.installed.add(pkg); s.undo.push({ type: 'uninstall', package: pkg }); }
      return { ok: true, sha256: sha };
    } finally { fs.rm(tmp, () => {}); }
  },
  async uninstall_app(s, { package: pkg }) {
    if (!s.installed.has(pkg)) throw bad(400, 'Only apps installed in this session can be removed');
    return { ok: true, out: (await adb(s, ['uninstall', pkg])).stdout.trim() };
  },
  async rollback(s) {
    const done = [];
    while (s.undo.length) {
      const u = s.undo.pop();
      try {
        if (u.type === 'setting') await sh(s, `settings put global ${u.key} ${u.value}`);
        else if (u.type === 'enable') await sh(s, `pm enable ${u.package}`);
        else if (u.type === 'uninstall') await adb(s, ['uninstall', u.package]);
        done.push(u);
      } catch (e) { done.push({ ...u, error: String(e.message).slice(0, 120) }); }
    }
    return { ok: true, reverted: done };
  },
  async net_diag(s) {
    const ping = async (host, n = 10) => {
      const out = await sh(s, `ping -c ${n} -W 2 ${host} 2>&1 | tail -3`).catch((e) => String(e.message));
      const loss = (out.match(/(\d+)% packet loss/) || [])[1];
      const rtt = out.match(/= ([\d.]+)\/([\d.]+)\/([\d.]+)/);
      return { host, lossPct: loss === undefined ? null : Number(loss), minMs: rtt ? +rtt[1] : null, avgMs: rtt ? +rtt[2] : null, maxMs: rtt ? +rtt[3] : null };
    };
    const wifi = await sh(s, 'dumpsys wifi | grep -m1 "mWifiInfo"').catch(() => '');
    const rssi = (wifi.match(/RSSI: (-?\d+)/) || [])[1];
    const link = (wifi.match(/Link speed: (\d+)/) || [])[1];
    const freq = (wifi.match(/Frequency: (\d+)/) || [])[1];
    const gw = (await sh(s, "ip route | grep default | head -1").catch(() => '')).match(/via ([\d.]+)/);
    const dnsBefore = Date.now();
    const dnsOut = await sh(s, 'ping -c 1 -W 3 www.google.com 2>&1 | head -2').catch((e) => String(e.message));
    const dnsOk = !/unknown host|bad address/i.test(dnsOut);
    return {
      wifi: { rssi: rssi ? Number(rssi) : null, linkMbps: link ? Number(link) : null, freqMHz: freq ? Number(freq) : null, band: freq ? (Number(freq) > 4000 ? '5GHz' : '2.4GHz') : null },
      gateway: gw ? await ping(gw[1], 8) : null,
      internet: await ping('1.1.1.1', 10),
      dns: { resolves: dnsOk, ms: dnsOk ? Date.now() - dnsBefore : null },
    };
  },
  async speed_test(s, { mb } = {}) {
    const size = Math.min(Math.max(Number(mb) || 10, 2), 50) * 1e6;
    const url = `https://speed.cloudflare.com/__down?bytes=${size}`;
    const t0 = Date.now();
    const out = await sh(s, `(curl -sL -o /dev/null ${url} || toybox wget -qO /dev/null ${url} || wget -qO /dev/null ${url}) 2>&1; echo rc=$?`).catch((e) => String(e.message));
    const sec = (Date.now() - t0) / 1000;
    if (!/rc=0/.test(out)) return { ok: false, note: 'This TV has no usable https download tool for the speed test', out: out.slice(-120) };
    return { ok: true, downloadMbps: Math.round(((size * 8) / sec / 1e6) * 10) / 10, seconds: Math.round(sec * 10) / 10 };
  },
  async stream_diag(s) {
    const hosts = ['www.netflix.com', 'www.youtube.com', 'cloudflare.com', 'fast.com', 'dazn.com'];
    const results = [];
    for (const h of hosts) {
      const out = await sh(s, `ping -c 5 -W 2 ${h} 2>&1 | tail -2`).catch((e) => String(e.message));
      const loss = (out.match(/(\d+)% packet loss/) || [])[1];
      const rtt = out.match(/= ([\d.]+)\/([\d.]+)\/([\d.]+)\/([\d.]+)/);
      results.push({ host: h, lossPct: loss === undefined ? null : Number(loss), avgMs: rtt ? +rtt[2] : null, jitterMs: rtt ? +rtt[4] : null });
    }
    return { hosts: results };
  },
  async perf_diag(s) {
    const mem = await sh(s, 'cat /proc/meminfo | head -4');
    const num = (k) => Number((mem.match(new RegExp(k + ':\\s+(\\d+)')) || [])[1] || 0);
    const df = (await sh(s, 'df /data | tail -1')).split(/\s+/);
    const load = await sh(s, 'cat /proc/loadavg');
    const therm = await sh(s, 'dumpsys thermalservice 2>/dev/null | grep -m3 -i "temperature\\|status"').catch(() => '');
    const heavy = await sh(s, "dumpsys cpuinfo 2>/dev/null | head -8").catch(() => '');
    return {
      ramTotalMb: Math.round(num('MemTotal') / 1024), ramAvailableMb: Math.round(num('MemAvailable') / 1024),
      dataTotalMb: Math.round(Number(df[1]) / 1024), dataFreeMb: Math.round(Number(df[3]) / 1024), dataUsedPct: df[4],
      load, thermal: therm, topCpu: heavy,
    };
  },
  async app_diag(s, { package: pkg }) {
    if (!PKG.test(pkg || '')) throw bad(400, 'Invalid package');
    const crashes = await sh(s, `logcat -b crash -d -t 200 2>/dev/null | grep -c "${pkg}"`).catch(() => '0');
    const anr = await sh(s, `logcat -b events -d -t 500 2>/dev/null | grep -c "am_anr.*${pkg}"`).catch(() => '0');
    const mem = await sh(s, `dumpsys meminfo ${pkg} 2>/dev/null | grep -m2 "TOTAL"`).catch(() => '');
    const ver = await sh(s, `dumpsys package ${pkg} 2>/dev/null | grep -m1 versionName`).catch(() => '');
    return { package: pkg, recentCrashLines: Number(crashes) || 0, recentAnr: Number(anr) || 0, memory: mem, version: ver.trim() };
  },
  async force_stop(s, { package: pkg }) {
    if (!PKG.test(pkg || '') || isProtected(pkg)) throw bad(400, 'Package is invalid or protected');
    return { ok: true, out: await sh(s, `am force-stop ${pkg}`) };
  },
  async report(s, params = {}) {
    const [info, perf, net, stream] = [await ACTIONS.info(s), await ACTIONS.perf_diag(s), await ACTIONS.net_diag(s), await ACTIONS.stream_diag(s)];
    const speed = params.speed === false ? null : await ACTIONS.speed_test(s, { mb: 10 });
    const findings = [];
    const add = (sev, area, issue, fix) => findings.push({ severity: sev, area, issue, recommendation: fix });
    if (net.wifi.rssi !== null && net.wifi.rssi < -70) add('high', 'wifi', `Weak Wi-Fi signal (${net.wifi.rssi} dBm)`, 'Ilapit ang router o gumamit ng LAN cable / mesh extender.');
    if (net.wifi.band === '2.4GHz') add('medium', 'wifi', 'TV is on 2.4GHz', 'Lumipat sa 5GHz kung kaya ng router para sa HD/4K streaming.');
    if (net.internet.lossPct > 2) add('high', 'network', `Packet loss ${net.internet.lossPct}%`, 'I-restart ang router/modem; kung tuloy-tuloy, ireklamo sa ISP.');
    if (net.internet.avgMs > 120) add('medium', 'network', `High latency ${net.internet.avgMs} ms`, 'Subukan ang ibang DNS (1.1.1.1 / 8.8.8.8) o ayusin ang Wi-Fi.');
    if (net.gateway && net.gateway.avgMs > 30) add('medium', 'wifi', `Slow link to router (${net.gateway.avgMs} ms)`, 'Problema ang Wi-Fi sa loob ng bahay, hindi ang ISP.');
    if (!net.dns.resolves) add('high', 'dns', 'DNS lookup failed', 'Palitan ang DNS sa router (1.1.1.1 / 8.8.8.8).');
    if (speed && speed.ok && speed.downloadMbps < 15) add('high', 'speed', `Download only ${speed.downloadMbps} Mbps`, 'Kulang para sa HD streaming; i-check ang plan o ang Wi-Fi.');
    const worstStream = stream.hosts.filter((h) => h.lossPct > 5 || h.avgMs > 200);
    if (worstStream.length) add('medium', 'streaming', `Unstable route to ${worstStream.map((h) => h.host).join(', ')}`, 'Posibleng ISP routing issue; subukan sa ibang oras o gumamit ng DNS.');
    if (perf.ramAvailableMb < 250) add('high', 'ram', `Low free RAM (${perf.ramAvailableMb} MB)`, 'I-disable ang bloatware at i-clear ang cache; i-restart ang TV.');
    if (perf.dataFreeMb < 500) add('high', 'storage', `Low storage (${perf.dataFreeMb} MB free)`, 'Mag-uninstall ng hindi ginagamit na apps at i-clear ang cache.');
    if (!findings.length) add('info', 'overall', 'No problems found', 'Maayos ang TV at koneksyon.');
    return { generatedAt: new Date().toISOString(), device: info, performance: perf, network: net, streaming: stream, speed, findings };
  },
  async screenshot(s) {
    const r = await adb(s, ['exec-out', 'screencap', '-p'], { encoding: 'buffer', timeout: 30000 });
    const key = `screenshots/${s.customer.replace(/[^\w-]/g, '_')}/${Date.now()}.png`;
    try { const { client, bucket } = r2(); const { PutObjectCommand } = require('@aws-sdk/client-s3'); await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: r.stdout, ContentType: 'image/png' })); return { ok: true, key }; }
    catch (e) { if (e.status === 503) return { ok: true, bytes: r.stdout.length, note: 'R2 not configured, screenshot not stored' }; throw e; }
  },
};

const STUDIO_NAME = /^[a-z0-9][a-z0-9-]{0,60}\.mp4$/;
// Loads a studio video for posting: R2 copy first (survives editor restarts), then the editor itself.
async function studioLoad(name) {
  if (!STUDIO_NAME.test(String(name || ''))) return undefined;
  try {
    const { client, bucket } = r2(); const { GetObjectCommand } = require('@aws-sdk/client-s3');
    const o = await client.send(new GetObjectCommand({ Bucket: bucket, Key: 'svpt/studio/' + name }));
    return Buffer.from(await o.Body.transformToByteArray());
  } catch (e) { return undefined; }
}

async function route(req, res, body) {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/health') return [200, { ok: true, sessions: sessions.size }];
  const got = Buffer.from((req.headers.authorization || '').replace(/^Bearer /i, ''));
  const want = Buffer.from(TOKEN);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return [401, { error: 'Unauthorized' }];
  if (req.method === 'GET' && url.pathname === '/status') {
    let ts = ''; try { ts = (await run('tailscale', ['--socket=' + TS_SOCK, 'status'], { timeout: 8000 })).stdout.split('\n').slice(0, 20).join('\n'); } catch (e) { ts = String(e.message); }
    return [200, { tailscale: ts, actions: Object.keys(ACTIONS), sessions: [...sessions.values()].map((s) => ({ id: s.id, customer: s.customer, expires: new Date(s.expires).toISOString() })) }];
  }
  // Technician side: customers are enrolled here; a session only opens for a Support ID with live consent.
  // Messenger bridge (called by n8n only; Meta secrets stay in this service's variables).
  if (url.pathname.startsWith('/meta/')) {
    const k = url.pathname.slice(6);
    if (req.method === 'GET' && k === 'status') return [200, meta.status()];
    if (req.method === 'GET' && k === 'validate') return [200, await meta.validate()];
    if (req.method === 'GET' && k === 'health') return [200, await meta.health()];
    if (req.method === 'GET' && k === 'reel-status') return [200, await meta.reelStatus({ id: url.searchParams.get('id') })];
    if (req.method === 'POST' && k === 'reel') return [200, await meta.reel({ ...body, buffer: await studioLoad(body.video) })];
    if (req.method === 'POST' && ['challenge', 'verify', 'send', 'typing', 'setup', 'subscribe'].includes(k)) return [200, await meta[k](body)];
    return [404, { error: 'Not found' }];
  }
  // Boss Choyakz Studio: copy a finished video from the private editor to R2 so it survives until its scheduled post.
  if (req.method === 'POST' && url.pathname === '/studio/save') {
    const name = String(body.video || '');
    if (!STUDIO_NAME.test(name)) throw bad(400, 'video must be a studio file name like script-12.mp4');
    const vr = await fetch(meta.STUDIO() + name, { headers: { authorization: 'Bearer ' + TOKEN }, signal: AbortSignal.timeout(120000) });
    if (!vr.ok) throw bad(404, 'Studio video not found (' + vr.status + ')');
    const buf = Buffer.from(await vr.arrayBuffer());
    const { client, bucket } = r2(); const { PutObjectCommand } = require('@aws-sdk/client-s3');
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: 'svpt/studio/' + name, Body: buf, ContentType: 'video/mp4' }));
    return [200, { ok: true, bytes: buf.length, key: 'svpt/studio/' + name }];
  }
  // Static assets for the launcher app (wallpapers, APK), read from R2 so the app never needs R2 keys.
  const am = url.pathname.match(/^\/assets\/(wallpapers|apk)\/([a-z0-9][a-z0-9._-]{0,60})$/);
  if (req.method === 'GET' && am) {
    const { client, bucket } = r2(); const { GetObjectCommand } = require('@aws-sdk/client-s3');
    const o = await client.send(new GetObjectCommand({ Bucket: bucket, Key: `svpt/${am[1]}/${am[2]}` })).catch((e) => { throw bad(e.name === 'NoSuchKey' ? 404 : 502, 'Asset unavailable'); });
    const type = am[2].endsWith('.jpg') ? 'image/jpeg' : am[2].endsWith('.json') ? 'application/json' : am[2].endsWith('.apk') ? 'application/vnd.android.package-archive' : 'application/octet-stream';
    return [200, Buffer.from(await o.Body.transformToByteArray()), type];
  }
  if (req.method === 'POST' && url.pathname === '/customers') return [201, await registry.enroll(body, audit)];
  if (req.method === 'POST' && url.pathname === '/customers/erase') {
    const id = registry.normId(body.supportId);
    for (const x of [...sessions.values()]) if (x.customer === id) await endSession(x.id, 'customer_erased');
    return [200, await registry.erase({ supportId: id }, audit)];
  }
  if (req.method === 'GET' && url.pathname === '/customers') return [200, { customers: registry.list() }];
  if (req.method === 'POST' && url.pathname === '/support/session') {
    const a = registry.authorize(body.supportId, 'diagnose');
    const left = Math.max(1, Math.floor((a.until - Date.now()) / 60000));
    return [201, { ...(await startSession({ customer: a.supportId, tailscaleIp: a.ip, ttlMinutes: Math.min(Number(body.ttlMinutes) || 30, left) })), level: a.level }];
  }
  // Device side (forwarded by n8n): the TV registers itself, grants/revokes consent, asks for a rollback.
  if (req.method === 'POST' && url.pathname === '/device/register') return [200, await registry.register(body, audit)];
  if (req.method === 'POST' && url.pathname === '/device/revoke') {
    const out = registry.revoke(body, audit);
    for (const x of [...sessions.values()]) if (x.customer === registry.normId(body.supportId)) await endSession(x.id, 'consent_revoked');
    return [200, out];
  }
  if (req.method === 'POST' && url.pathname === '/device/rollback') {
    const ip = registry.nodeIp(body.supportId);
    const t = await startSession({ customer: registry.normId(body.supportId), tailscaleIp: ip, ttlMinutes: 5 });
    try { audit({ ev: 'customer_rollback', supportId: registry.normId(body.supportId) }); return [200, await ACTIONS.rollback(sessions.get(t.sessionId), {}) ]; }
    finally { registry.persist(); await endSession(t.sessionId, 'rollback_done'); }
  }
  const m = url.pathname.match(/^\/sessions\/([0-9a-f-]{36})(\/actions)?$/);
  if (m) {
    const s = sessions.get(m[1]); if (!s || s.expires < Date.now()) throw bad(404, 'Session not found or expired');
    if (req.method === 'DELETE' && !m[2]) { await endSession(s.id, 'closed'); return [200, { ok: true }]; }
    if (req.method === 'POST' && m[2]) {
      const fn = ACTIONS[body.action]; if (!fn) throw bad(400, 'Unknown action. Allowed: ' + Object.keys(ACTIONS).join(', '));
      try { registry.authorize(s.customer, READ_ONLY.has(body.action) ? 'diagnose' : 'fix'); }
      catch (e) { if (body.action !== 'rollback') { if (e.status === 403) await endSession(s.id, 'consent_missing'); throw e; } }
      audit({ ev: 'action', id: s.id, customer: s.customer, action: body.action, params: body.params });
      try { return [200, await fn(s, body.params || {})]; } finally { registry.persist(); }
    }
  }
  return [404, { error: 'Not found' }];
}

http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
  req.on('end', async () => {
    let out;
    try { out = await route(req, res, raw ? JSON.parse(raw) : {}); }
    catch (e) { out = [e.status || 500, { error: e.status ? e.message : 'Internal error' }]; if (!e.status) console.error(e); }
    res.writeHead(out[0], { 'content-type': out[2] || 'application/json' }).end(Buffer.isBuffer(out[1]) ? out[1] : JSON.stringify(out[1]));
  });
}).listen(PORT, '::', () => console.log('tv-runner listening on', PORT));
