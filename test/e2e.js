// Run: node test/e2e.js  (spawns a mock Headscale and the runner; needs fake adb/tailscale/socat on PATH, see docs)
const http = require('node:http'); const { spawn } = require('node:child_process'); const assert = require('node:assert');
const nodes = [{ id: '5', ipAddresses: ['100.64.0.5'], tags: ['tag:tv'], preAuthKey: { id: '11' } }, { id: '6', ipAddresses: ['100.64.0.6'], tags: ['tag:tv'], preAuthKey: { id: '99' } }];
const hs = http.createServer((req, res) => { res.setHeader('content-type', 'application/json');
  if (req.method === 'POST' && req.url === '/api/v1/preauthkey') return res.end(JSON.stringify({ preAuthKey: { id: '11', key: 'hskey-auth-test' } }));
  if (req.url === '/api/v1/node') return res.end(JSON.stringify({ nodes })); res.statusCode = 404; res.end('{}'); }).listen(19999);
const env = { ...process.env, RUNNER_TOKEN: 'x'.repeat(32), PORT: '18080', REGISTRY_FILE: '/tmp/e2e-customers.json', HEADSCALE_API_URL: 'http://127.0.0.1:19999', HEADSCALE_API_KEY: 'k' };
require('node:fs').rmSync(env.REGISTRY_FILE, { force: true });
const srv = spawn('node', ['server.js'], { env, stdio: 'ignore' });
const call = async (m, p, b) => { const r = await fetch('http://127.0.0.1:18080' + p, { method: m, headers: { authorization: 'Bearer ' + env.RUNNER_TOKEN, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return [r.status, await r.json()]; };
(async () => {
  await new Promise((r) => setTimeout(r, 800));
  let [st, e] = await call('POST', '/customers', { label: 'test' }); assert.equal(st, 201); assert.match(e.supportId, /^SVPT-[A-Z0-9]{4}-[A-Z0-9]{4}$/); const id = e.supportId;
  [st] = await call('POST', '/support/session', { supportId: id }); assert.equal(st, 409, 'no node bound yet');
  [st] = await call('POST', '/device/register', { supportId: id, tsIp: '100.64.0.6', level: 'diagnose' }); assert.equal(st, 409, "another customer's node must be refused");
  [st] = await call('POST', '/device/register', { supportId: id, tsIp: '100.64.0.5', level: 'diagnose', minutes: 30 }); assert.equal(st, 200);
  [st, e] = await call('POST', '/support/session', { supportId: id }); assert.equal(st, 201, JSON.stringify(e)); const sid = e.sessionId; assert.equal(e.level, 'diagnose');
  [st] = await call('POST', `/sessions/${sid}/actions`, { action: 'info' }); assert.equal(st, 200, 'read-only action allowed');
  [st] = await call('POST', `/sessions/${sid}/actions`, { action: 'clear_cache' }); assert.equal(st, 403, 'fix action needs fix consent');
  [st] = await call('POST', '/device/register', { supportId: id, tsIp: '100.64.0.5', level: 'fix' }); assert.equal(st, 200);
  [st, e] = await call("POST", "/support/session", { supportId: id }); const sid2 = e.sessionId;
  [st] = await call('POST', `/sessions/${sid2}/actions`, { action: 'clear_cache' }); assert.equal(st, 200, 'fix allowed after fix consent');
  [st] = await call('POST', '/device/revoke', { supportId: id }); assert.equal(st, 200);
  [st] = await call('POST', `/sessions/${sid2}/actions`, { action: 'info' }); assert.equal(st, 404, 'session closed on revoke');
  [st] = await call('POST', '/support/session', { supportId: id }); assert.equal(st, 403, 'no consent');
  [st] = await call('POST', '/sessions', { customer: 'x', tailscaleIp: '100.64.0.5', consent: true }); assert.equal(st, 404, 'old self-attested route is gone');
  console.log('ALL OK');
})().catch((e) => { console.error('FAIL', e.message); process.exitCode = 1; }).finally(() => { srv.kill(); hs.close(); });
