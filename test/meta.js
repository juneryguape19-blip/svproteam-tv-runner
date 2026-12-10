// node test/meta.js : runs the runner against a mock Graph API and checks the Messenger bridge.
const http = require('node:http'), crypto = require('node:crypto'), { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const T = 'x'.repeat(32), SECRET = 'app-secret-test', graphCalls = [];
let dbg = {};
const graph = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { if (!/oauth\/access_token/.test(req.url)) graphCalls.push({ url: req.url, auth: req.headers.authorization, body: b ? JSON.parse(b) : null }); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(req.method === 'GET' ? (/debug_token/.test(req.url) ? { data: dbg } : /^\/v1\/me\/accounts/.test(req.url) ? { data: [{ id: '777', access_token: 'DERIVED' }] } : /subscribed_apps/.test(req.url) ? { data: [{ subscribed_fields: ['messages', 'messaging_postbacks'] }] } : { id: '555', name: 'SVProTeam' }) : { message_id: 'm1' })); }); });
const call = (port, method, path, body, token = T) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => [r.status, await r.json()]);
graph.listen(0, async () => {
  const gp = graph.address().port, P = 18777;
  const env = { ...process.env, PORT: String(P), RUNNER_TOKEN: T, REGISTRY_FILE: '/tmp/meta-test.json', META_GRAPH_URL: `http://127.0.0.1:${gp}/v1`, PORTAL_URL: 'https://portal.example/webhook/p' };
  const run = (e) => spawn('node', ['server.js'], { env: e, stdio: 'ignore' });
  let srv = run(env); await new Promise((r) => setTimeout(r, 1200));
  try {
    assert.deepEqual((await call(P, 'GET', '/meta/status'))[1], { pageToken: false, systemUserToken: false, appSecret: false, verifyToken: false, pageId: false, portalUrl: 'https://portal.example/webhook/p' });
    assert.equal((await call(P, 'POST', '/meta/verify', { raw: '{}', signature: 'sha256=' + '0'.repeat(64) }))[0], 503, 'unconfigured must fail closed');
    assert.equal((await call(P, 'GET', '/meta/status', null, 'wrong'))[0], 401);
    srv.kill(); srv = run({ ...env, META_APP_SECRET: SECRET, META_VERIFY_TOKEN: 'vt-123', META_PAGE_ACCESS_TOKEN: 'PAGE_TOKEN' }); await new Promise((r) => setTimeout(r, 1200));
    const raw = '{"object":"page","entry":[{"messaging":[{"sender":{"id":"123456"},"message":{"text":"Kumusta \\u00e9"}}]}]}';
    const sig = 'sha256=' + crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
    assert.deepEqual((await call(P, 'POST', '/meta/verify', { raw, signature: sig }))[1], { ok: true });
    assert.equal((await call(P, 'POST', '/meta/verify', { raw: raw + ' ', signature: sig }))[0], 403, 'tampered body');
    assert.equal((await call(P, 'POST', '/meta/verify', { raw, signature: 'sha256=abc' }))[0], 403);
    assert.deepEqual((await call(P, 'POST', '/meta/challenge', { mode: 'subscribe', token: 'vt-123', challenge: '987' }))[1], { challenge: '987' });
    assert.equal((await call(P, 'POST', '/meta/challenge', { mode: 'subscribe', token: 'nope', challenge: '987' }))[0], 403);
    assert.equal((await call(P, 'POST', '/meta/send', { psid: '123456', text: 'Hello', buttons: [{ title: 'Portal', url: 'https://evil.example/x' }] }))[0], 400, 'button url allowlist');
    assert.equal((await call(P, 'POST', '/meta/send', { psid: 'abc', text: 'Hello' }))[0], 400);
    assert.equal((await call(P, 'POST', '/meta/send', { psid: '123456', text: 'Hello po', buttons: [{ title: 'Humingi ng tulong', url: 'https://portal.example/webhook/p' }] }))[0], 200);
    assert.equal((await call(P, 'POST', '/meta/typing', { psid: '123456' }))[0], 200);
    assert.equal((await call(P, 'POST', '/meta/setup', {}))[0], 200);
    const s = graphCalls[0]; assert.equal(s.url, '/v1/me/messages'); assert.equal(s.auth, 'Bearer PAGE_TOKEN');
    assert.equal(s.body.message.attachment.payload.buttons[0].url, 'https://portal.example/webhook/p');
    assert.equal(graphCalls[2].url, '/v1/me/messenger_profile'); assert.equal(graphCalls[2].body.get_started.payload, 'GET_STARTED');
    assert.equal(graphCalls[2].body.persistent_menu[0].call_to_actions[2].payload, 'DELETE_DATA');
    const val = (await call(P, 'GET', '/meta/validate'))[1]; assert.equal(val.tokenValid, true); assert.equal(val.messages, true); assert.equal(val.messaging_postbacks, true);
    assert.equal((await call(P, 'POST', '/meta/subscribe', {}))[0], 200); assert.deepEqual(graphCalls.find((c) => /subscribed_apps/.test(c.url) && c.body).body.subscribed_fields, ['messages', 'messaging_postbacks']);
    srv.kill(); srv = run({ ...env, META_APP_SECRET: SECRET, META_VERIFY_TOKEN: 'vt-123', META_PAGE_ACCESS_TOKEN: 'EXPIRING', META_SYSTEM_USER_TOKEN: 'SYSTEM', META_PAGE_ID: '777' }); await new Promise((r) => setTimeout(r, 1200));
    const n0 = graphCalls.length; assert.equal((await call(P, 'POST', '/meta/send', { psid: '123456', text: 'Hi' }))[0], 200);
    const acc = graphCalls[n0]; assert.ok(/\/me\/accounts/.test(acc.url) && acc.auth === 'Bearer SYSTEM', 'derives the Page token with the System User token');
    assert.equal(graphCalls[n0 + 1].auth, 'Bearer DERIVED', 'sends with the derived Page token, not the expiring one');
    await call(P, 'POST', '/meta/typing', { psid: '123456' }); assert.equal(graphCalls.filter((c) => /me\/accounts/.test(c.url)).length, 1, 'derived token is cached');
    // Token health: /debug_token is asked with the app access token, never leaks the token, and grades the result.
    srv.kill(); srv = run({ ...env, META_APP_ID: '42', META_APP_SECRET: SECRET, META_PAGE_ACCESS_TOKEN: 'PAGE_TOKEN', META_PAGE_ID: '777' }); await new Promise((r) => setTimeout(r, 1200));
    const day = 86400, now = Math.floor(Date.now() / 1000), health = async () => (await call(P, 'GET', '/meta/health'))[1];
    dbg = { is_valid: true, type: 'PAGE', app_id: '42', application: 'X', expires_at: 0, data_access_expires_at: now + 90 * day, scopes: ['pages_messaging'], profile_id: '777' };
    let h = await health(); assert.equal(h.level, 'ok'); assert.equal(h.neverExpires, true); assert.deepEqual(h.marketing.granted, []); assert.ok(h.marketing.missing.includes('pages_manage_posts'));
    assert.ok(!JSON.stringify(h).includes('PAGE_TOKEN'), 'never returns the token');
    const dt = graphCalls.filter((c) => /debug_token/.test(c.url)).pop(); assert.ok(dt.url.includes('access_token=42%7C' + SECRET) && dt.url.includes('input_token=PAGE_TOKEN'));
    dbg = { ...dbg, expires_at: now + 10 * day + 3600 }; h = await health(); assert.equal(h.level, "warning"); assert.equal(h.daysLeft, 10);
    dbg = { ...dbg, expires_at: now + 3 * day }; assert.equal((await health()).level, 'critical');
    dbg = { ...dbg, expires_at: 0, data_access_expires_at: now + 20 * day }; assert.equal((await health()).level, 'warning');
    dbg = { ...dbg, data_access_expires_at: now + 90 * day, is_valid: false }; assert.equal((await health()).level, 'critical');
    dbg = { ...dbg, is_valid: true, scopes: ['public_profile'] }; h = await health(); assert.equal(h.level, 'critical'); assert.match(h.problems[0], /pages_messaging/);
    dbg = { ...dbg, scopes: ['pages_messaging', 'pages_manage_posts'], profile_id: '999' }; assert.match((await health()).problems[0], /different Page/);
    dbg = { ...dbg, profile_id: '777' }; h = await health(); assert.equal(h.level, 'ok'); assert.deepEqual(h.marketing.granted, ['pages_manage_posts']);
    console.log('META ALL OK');
  } catch (e) { console.error('META FAIL', e.message); process.exitCode = 1; } finally { srv.kill(); graph.close(); }
});
