'use strict';
// Facebook Page / Messenger bridge. n8n runs the AI conversation; this module holds the Meta secrets
// (Railway variables, never n8n nodes) so n8n only ever sees redacted results.
const crypto = require('node:crypto');
const bad = (status, msg) => Object.assign(new Error(msg), { status });
const GRAPH = () => (process.env.META_GRAPH_URL || 'https://graph.facebook.com/v21.0').replace(/\/$/, '');
const PORTAL = () => process.env.PORTAL_URL || 'https://n8n-production-48a2b784.up.railway.app/webhook/svpt-portal';
const ALLOWED_PREFIX = () => new URL(PORTAL()).origin + '/';
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

const status = () => ({ pageToken: !!process.env.META_PAGE_ACCESS_TOKEN, systemUserToken: !!process.env.META_SYSTEM_USER_TOKEN, appSecret: !!process.env.META_APP_SECRET, verifyToken: !!process.env.META_VERIFY_TOKEN, pageId: !!process.env.META_PAGE_ID, portalUrl: PORTAL() });

function challenge({ mode, token, challenge: ch }) {
  const v = process.env.META_VERIFY_TOKEN; if (!v) throw bad(503, 'META_VERIFY_TOKEN is not set');
  if (mode !== 'subscribe' || !token || !safeEq(token, v)) throw bad(403, 'Verify token mismatch');
  return { challenge: String(ch || '').slice(0, 200) };
}

// Meta signs the exact request body with the App Secret: X-Hub-Signature-256: sha256=<hex>.
function verify({ raw, signature }) {
  const s = process.env.META_APP_SECRET; if (!s) throw bad(503, 'META_APP_SECRET is not set');
  const m = /^sha256=([0-9a-f]{64})$/i.exec(String(signature || '')); if (typeof raw !== 'string' || !m) throw bad(403, 'Bad signature');
  const want = crypto.createHmac('sha256', s).update(Buffer.from(raw, 'utf8')).digest('hex');
  if (!safeEq(m[1].toLowerCase(), want)) throw bad(403, 'Bad signature');
  return { ok: true };
}

// Page token: prefer one derived from a never-expiring System User token (META_SYSTEM_USER_TOKEN) so the bot does not
// stop when a hand-generated Page token expires; fall back to META_PAGE_ACCESS_TOKEN.
const cache = { token: '', at: 0, src: '' };
const hash = (v) => require('crypto').createHash('sha256').update(String(v)).digest('hex');
async function pageToken(force) {
  const su = process.env.META_SYSTEM_USER_TOKEN, direct = process.env.META_PAGE_ACCESS_TOKEN;
  if (!su) {
    if (!direct) throw bad(503, 'META_PAGE_ACCESS_TOKEN is not set');
    if (!process.env.META_APP_SECRET) return direct;
    // If the pasted token is a USER token, exchange it (official fb_exchange_token) and derive the never-expiring Page token.
    if (!force && cache.token && cache.src === direct) return cache.token;
    const file = (process.env.DATA_DIR || '/data') + '/meta-page-token.json';
    try { const f = JSON.parse(require('fs').readFileSync(file, 'utf8')); if (f.src === hash(direct) && f.token && !force) { cache.token = f.token; cache.src = direct; return f.token; } } catch {}
    try {
      const x = await (await fetch(GRAPH() + '/oauth/access_token?' + new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: process.env.META_APP_ID || '4883908755222525', client_secret: process.env.META_APP_SECRET, fb_exchange_token: direct }), { signal: AbortSignal.timeout(15000) })).json();
      if (!x.access_token) return direct;
      const j = await (await fetch(GRAPH() + '/me/accounts?fields=id,access_token&limit=100', { headers: { authorization: 'Bearer ' + x.access_token }, signal: AbortSignal.timeout(15000) })).json();
      const p = ((j && j.data) || []).find((q) => String(q.id) === String(process.env.META_PAGE_ID));
      if (!p || !p.access_token) return direct;
      cache.token = p.access_token; cache.src = direct;
      try { require('fs').writeFileSync(file, JSON.stringify({ src: hash(direct), token: p.access_token }), { mode: 0o600 }); } catch {}
      return cache.token;
    } catch { return direct; }
  }
  if (!force && cache.token && Date.now() - cache.at < 6 * 36e5) return cache.token;
  try {
    const r = await fetch(GRAPH() + '/me/accounts?fields=id,access_token&limit=100', { headers: { authorization: 'Bearer ' + su }, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({}));
    const p = ((j && j.data) || []).find((x) => String(x.id) === String(process.env.META_PAGE_ID));
    if (!r.ok || !p || !p.access_token) throw new Error(String((j.error && j.error.message) || 'Page not found for this System User').slice(0, 160));
    cache.token = p.access_token; cache.at = Date.now(); return cache.token;
  } catch (e) { if (direct) return direct; throw bad(502, 'Could not get a Page token from META_SYSTEM_USER_TOKEN: ' + e.message); }
}
async function graph(path, body, method = 'POST', retried = false) {
  const t = await pageToken(retried);
  const r = await fetch(GRAPH() + path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok && !retried && process.env.META_SYSTEM_USER_TOKEN && j.error && j.error.code === 190) return graph(path, body, method, true);
  if (!r.ok) throw bad(502, 'Meta rejected the request: ' + String((j.error && j.error.message) || r.status).slice(0, 400));
  return j;
}
const psidOk = (p) => /^\d{5,30}$/.test(String(p || ''));

async function send({ psid, text, buttons }) {
  if (!psidOk(psid)) throw bad(400, 'psid is invalid');
  const t = String(text || '').trim().slice(0, 1900); if (!t) throw bad(400, 'text is required');
  const btn = (Array.isArray(buttons) ? buttons : []).slice(0, 3).map((b) => {
    const url = String(b && b.url || ''); if (!url.startsWith(ALLOWED_PREFIX())) throw bad(400, 'Button url must point to the SVProTeam portal');
    return { type: 'web_url', url, title: String(b.title || 'Buksan').slice(0, 20) };
  });
  const message = btn.length ? { attachment: { type: 'template', payload: { template_type: 'button', text: t.slice(0, 640), buttons: btn } } } : { text: t };
  const out = await graph('/me/messages', { messaging_type: 'RESPONSE', recipient: { id: String(psid) }, message });
  return { ok: true, messageId: out.message_id };
}
async function typing({ psid }) { if (!psidOk(psid)) throw bad(400, 'psid is invalid'); await graph('/me/messages', { recipient: { id: String(psid) }, sender_action: 'typing_on' }); return { ok: true }; }

// One-time page setup: Get Started button, greeting and a persistent menu that opens the portal.
async function setup() {
  await graph('/me/messenger_profile', {
    get_started: { payload: 'GET_STARTED' },
    greeting: [{ locale: 'default', text: 'Kumusta! Ako ang SVProTeam assistant. Mag-message ka para sa tulong sa TV, setup o renewal.' }],
    persistent_menu: [{ locale: 'default', composer_input_disabled: false, call_to_actions: [
      { type: 'web_url', title: 'Humingi ng tulong sa TV', url: PORTAL() },
      { type: 'postback', title: 'Kausapin ang staff', payload: 'TALK_STAFF' },
      { type: 'postback', title: 'Burahin ang data ko', payload: 'DELETE_DATA' }] }],
  });
  return { ok: true };
}

// Read-only check that the stored Page token belongs to META_PAGE_ID and the app is subscribed to the two fields we use.
async function validate() {
  const out = { tokenValid: false };
  const id = process.env.META_PAGE_ID;
  const me = await graph('/me?fields=id', undefined, 'GET');
  Object.assign(out, { tokenValid: true, pageIdMatches: !id || String(me.id) === String(id) });
  try {
    const prof = await graph('/me/messenger_profile?fields=get_started,persistent_menu,greeting', undefined, 'GET');
    const p = (prof.data && prof.data[0]) || {};
    out.menu = { getStarted: !!p.get_started, greeting: !!(p.greeting && p.greeting.length), items: ((p.persistent_menu && p.persistent_menu[0] && p.persistent_menu[0].call_to_actions) || []).map((c) => c.title) };
  } catch (e) { out.menuError = e.message; }
  try {
    const subs = await graph('/' + encodeURIComponent(id || 'me') + '/subscribed_apps', undefined, 'GET');
    const fields = [...new Set(((subs.data || []).flatMap((x) => x.subscribed_fields || [])))];
    Object.assign(out, { subscribedFields: fields, messages: fields.includes('messages'), messaging_postbacks: fields.includes('messaging_postbacks') });
  } catch (e) { out.subscriptionError = e.message; }
  return out;
}
// Subscribes the Page to the messages and messaging_postbacks webhook fields.
async function subscribe() { await graph('/' + encodeURIComponent(process.env.META_PAGE_ID || 'me') + '/subscribed_apps', { subscribed_fields: ['messages', 'messaging_postbacks'] }); return validate(); }
// Token health for monitoring: what Meta's /debug_token says about the token used to send messages (never returns the token).
// critical = Messenger is, or is about to be, down; warning = act soon. Marketing scopes are reported for information only.
const MESSENGER_SCOPES = ['pages_messaging'];
const MARKETING_SCOPES = ['pages_manage_posts', 'pages_read_engagement', 'publish_video', 'pages_show_list'];
async function health() {
  const out = { level: 'ok', valid: false, problems: [], warnings: [], checkedAt: new Date().toISOString() };
  const fail = (msg) => { out.level = 'critical'; out.problems.push(msg); return out; };
  const secret = process.env.META_APP_SECRET, appId = process.env.META_APP_ID || '4883908755222525';
  if (!secret) return fail('META_APP_SECRET is not set');
  let token; try { token = await pageToken(); } catch (e) { return fail('No Page token: ' + String(e.message).slice(0, 120)); }
  let d, j;
  try {
    const r = await fetch(GRAPH() + '/debug_token?' + new URLSearchParams({ input_token: token, access_token: appId + '|' + secret }), { signal: AbortSignal.timeout(15000) });
    j = await r.json().catch(() => ({})); d = j.data;
  } catch (e) { return fail('Could not reach Meta: ' + String(e.message).slice(0, 80)); }
  if (!d) return fail('Meta debug_token failed: ' + String((j.error && j.error.message) || 'no data').slice(0, 160));
  const now = Date.now() / 1000, days = (t) => (t ? Math.floor((t - now) / 86400) : null);
  const scopes = d.scopes || [];
  Object.assign(out, { valid: d.is_valid === true, type: d.type, appId: d.app_id, appName: d.application, scopes,
    neverExpires: !d.expires_at, expiresAt: d.expires_at || 0, daysLeft: days(d.expires_at), dataAccessDaysLeft: days(d.data_access_expires_at),
    messenger: { granted: MESSENGER_SCOPES.filter((x) => scopes.includes(x)), missing: MESSENGER_SCOPES.filter((x) => !scopes.includes(x)) },
    marketing: { granted: MARKETING_SCOPES.filter((x) => scopes.includes(x)), missing: MARKETING_SCOPES.filter((x) => !scopes.includes(x)) } });
  if (!out.valid) fail('Token is invalid or expired' + (d.error && d.error.message ? ': ' + String(d.error.message).slice(0, 140) : ''));
  if (out.messenger.missing.length) fail('Missing Messenger permission: ' + out.messenger.missing.join(', '));
  if (process.env.META_PAGE_ID && d.profile_id && String(d.profile_id) !== String(process.env.META_PAGE_ID)) fail('Token belongs to a different Page than META_PAGE_ID');
  if (out.valid && out.daysLeft !== null) (out.daysLeft <= 7 ? out.problems : out.daysLeft <= 14 ? out.warnings : []).push(`Token expires in ${out.daysLeft} day(s)`);
  if (out.valid && out.dataAccessDaysLeft !== null) (out.dataAccessDaysLeft <= 14 ? out.problems : out.dataAccessDaysLeft <= 30 ? out.warnings : []).push(`Data access window ends in ${out.dataAccessDaysLeft} day(s)`);
  if (String(d.app_id) !== String(appId)) out.warnings.push('META_APP_ID does not match the app that issued the token');
  if (d.type && d.type !== 'PAGE') out.warnings.push('Token type is ' + d.type + ', a Page token is expected');
  if (out.problems.length) out.level = 'critical'; else if (out.warnings.length) out.level = 'warning';
  return out;
}
// Facebook Reels publishing for the Boss Choyakz Studio. The video comes only from the private studio editor
// (STUDIO_VIDEO_BASE, Railway private network); the Page token never leaves this service.
const STUDIO = () => (process.env.STUDIO_VIDEO_BASE || 'http://studio-editor.railway.internal:8080/videos/').replace(/\/?$/, '/');
async function reel({ video, description, scheduledTime, buffer }) {
  const page = process.env.META_PAGE_ID; if (!page) throw bad(503, 'META_PAGE_ID is not set');
  if (!/^[a-z0-9][a-z0-9-]{0,60}\.mp4$/.test(String(video || ''))) throw bad(400, 'video must be a studio file name like script-12.mp4');
  const desc = String(description || '').slice(0, 2200);
  const when = Number(scheduledTime || 0);
  const now = Math.floor(Date.now() / 1000);
  if (when && (when < now + 15 * 60 || when > now + 29 * 86400)) throw bad(400, 'scheduledTime must be 15 minutes to 29 days from now');
  let buf = buffer;
  if (!buf) {
    const vr = await fetch(STUDIO() + video, { headers: { authorization: 'Bearer ' + process.env.RUNNER_TOKEN }, signal: AbortSignal.timeout(120000) });
    if (!vr.ok) throw bad(404, 'Studio video not found (' + vr.status + ')');
    buf = Buffer.from(await vr.arrayBuffer());
  }
  if (buf.length < 50000 || buf.length > 1024 * 1024 * 1024) throw bad(400, 'Video size is not valid');
  const start = await graph('/' + encodeURIComponent(page) + '/video_reels', { upload_phase: 'start' });
  if (!start.video_id) throw bad(502, 'Meta did not return a video id');
  const t = await pageToken();
  const up = await fetch(start.upload_url || ('https://rupload.facebook.com/video-upload/' + GRAPH().split('/').pop() + '/' + start.video_id), {
    method: 'POST', headers: { authorization: 'OAuth ' + t, offset: '0', file_size: String(buf.length), 'content-type': 'application/octet-stream' }, body: buf, signal: AbortSignal.timeout(300000) });
  const uj = await up.json().catch(() => ({}));
  if (!up.ok || uj.success === false) throw bad(502, 'Video upload to Meta failed: ' + String((uj.error && (uj.error.message || uj.debug_info && uj.debug_info.message)) || up.status).slice(0, 200));
  const fin = { upload_phase: 'finish', video_id: start.video_id, description: desc, video_state: when ? 'SCHEDULED' : 'PUBLISHED' };
  if (when) fin.scheduled_publish_time = when;
  const done = await graph('/' + encodeURIComponent(page) + '/video_reels', fin);
  return { ok: done.success !== false, videoId: start.video_id, state: fin.video_state, scheduledTime: when || null, bytes: buf.length };
}
async function reelStatus({ id }) {
  if (!/^\d{5,30}$/.test(String(id || ''))) throw bad(400, 'id is invalid');
  return graph('/' + id + '?fields=status,permalink_url,published,scheduled_publish_time', undefined, 'GET');
}
module.exports = { status, challenge, verify, send, typing, setup, validate, subscribe, health, reel, reelStatus, STUDIO, bad };
