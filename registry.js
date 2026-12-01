// Support ID registry: binds a Support ID to ONE Headscale node (via the pre-auth key it enrolled with),
// stores the customer's consent (level + expiry) and is the only place the runner learns a TV's address.
const crypto = require('node:crypto');
const fs = require('node:fs');

const FILE = process.env.REGISTRY_FILE || '/data/customers.json';
const HS_URL = (process.env.HEADSCALE_API_URL || '').replace(/\/$/, '');
const HS_KEY = process.env.HEADSCALE_API_KEY || '';
const HS_USER = process.env.HEADSCALE_USER_ID || '1';
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_CONSENT_MIN = 60;
const bad = (status, msg) => Object.assign(new Error(msg), { status });
const isTailnetIp = (ip) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(ip);

let db = {};
try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
const save = () => { const t = FILE + '.tmp'; fs.writeFileSync(t, JSON.stringify(db)); fs.renameSync(t, FILE); };

function newId() {
  for (;;) {
    const b = crypto.randomBytes(8);
    const c = [...b].map((x) => ALPHABET[x % ALPHABET.length]).join('');
    const id = `SVPT-${c.slice(0, 4)}-${c.slice(4)}`;
    if (!db[id]) return id;
  }
}
const normId = (v) => { const id = String(v || '').toUpperCase().trim(); if (!/^SVPT-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(id)) throw bad(400, 'Invalid Support ID'); return id; };

async function hs(method, path, body) {
  if (!HS_URL || !HS_KEY) throw bad(503, 'Headscale API is not configured');
  const r = await fetch(HS_URL + '/api/v1' + path, { method, headers: { authorization: 'Bearer ' + HS_KEY, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw bad(502, `Headscale ${method} ${path} -> ${r.status}`);
  return r.json();
}

// Technician: create a customer. Returns the Support ID and a single-use, 7-day, tag:tv auth key.
async function enroll({ label }, audit) {
  const id = newId();
  const exp = new Date(Date.now() + 7 * 864e5).toISOString();
  const k = (await hs('POST', '/preauthkey', { user: HS_USER, reusable: false, ephemeral: false, expiration: exp, aclTags: ['tag:tv'] })).preAuthKey;
  db[id] = { created: new Date().toISOString(), label: String(label || '').slice(0, 60), authKeyId: String(k.id), node: null, consent: null };
  save(); audit({ ev: 'enroll', supportId: id });
  return { supportId: id, authKey: k.key, authKeyExpires: exp };
}

// The node this customer enrolled with: it must carry tag:tv and have been registered with THEIR key.
async function findNode(c, ip) {
  const nodes = (await hs('GET', '/node')).nodes || [];
  const n = nodes.find((x) => (x.ipAddresses || []).includes(ip) && (x.tags || []).includes('tag:tv') && String(x.preAuthKey && x.preAuthKey.id) === c.authKeyId);
  if (!n) throw bad(409, 'Hindi nakikita ang TV na ito sa SVProTeam network. Buksan ang Tailscale sa TV at subukan ulit.');
  return n;
}

// Device (via n8n): TV announces itself and the consent the customer just gave on screen.
async function register({ supportId, tsIp, level, minutes, info }, audit) {
  const id = normId(supportId); const c = db[id]; if (!c) throw bad(404, 'Unknown Support ID');
  if (!isTailnetIp(tsIp)) throw bad(400, 'Invalid tailnet address');
  if (!['diagnose', 'fix'].includes(level)) throw bad(400, 'level must be diagnose or fix');
  if (c.node && c.node.ip !== tsIp) { const n = await findNode(c, tsIp); c.node = { id: n.id, ip: tsIp }; } // TV got a new address
  if (!c.node) { const n = await findNode(c, tsIp); c.node = { id: n.id, ip: tsIp }; }
  const min = Math.min(Math.max(Number(minutes) || 30, 5), MAX_CONSENT_MIN);
  c.consent = { level, until: Date.now() + min * 60000, given: new Date().toISOString() };
  c.info = { model: String(info && info.model || '').slice(0, 60), sdk: Number(info && info.sdk) || 0 };
  save(); audit({ ev: 'consent_given', supportId: id, level, minutes: min });
  return { ok: true, level, until: new Date(c.consent.until).toISOString() };
}

// Erases everything held for a Support ID: registry record (label, device model, consent, undo log) and the
// Headscale node or unused enrollment key. Only the Support ID stays in the audit log with the event name.
async function erase({ supportId }, audit) {
  const id = normId(supportId); const c = db[id]; if (!c) return { ok: true, existed: false };
  const failed = [];
  if (c.node && c.node.id) { try { await hs('DELETE', '/node/' + encodeURIComponent(c.node.id)); } catch (e) { failed.push('node'); } }
  else if (c.authKeyId) { try { await hs('POST', '/preauthkey/expire', { id: c.authKeyId }); } catch (e) { failed.push('key'); } }
  delete db[id]; save(); audit({ ev: 'erased', supportId: id, headscaleCleanupFailed: failed });
  return { ok: true, existed: true, headscaleCleanupFailed: failed };
}

function revoke({ supportId }, audit) {
  const id = normId(supportId); const c = db[id]; if (!c) throw bad(404, 'Unknown Support ID');
  c.consent = null; save(); audit({ ev: 'consent_revoked', supportId: id });
  return { ok: true };
}

// Resolves the address a technician session may use: needs a bound node and unexpired consent.
function authorize(supportId, needLevel) {
  const id = normId(supportId); const c = db[id]; if (!c) throw bad(404, 'Unknown Support ID');
  if (!c.node) throw bad(409, 'Hindi pa nakakonekta ang TV sa Support ID na ito');
  if (!c.consent || c.consent.until < Date.now()) throw bad(403, 'Walang aktibong pahintulot ang customer');
  if (needLevel === 'fix' && c.consent.level !== 'fix') throw bad(403, 'Diagnose lang ang pinayagan ng customer');
  return { supportId: id, ip: c.node.ip, level: c.consent.level, until: c.consent.until };
}

function nodeIp(supportId) {
  const c = db[normId(supportId)]; if (!c) throw bad(404, 'Unknown Support ID');
  if (!c.node) throw bad(409, 'Hindi pa nakakonekta ang TV sa Support ID na ito');
  return c.node.ip;
}

function undoStack(supportId) { const c = db[supportId]; if (!c) return []; return (c.undo = c.undo || []); }
const persist = () => { try { save(); } catch {} };

const list = () => Object.entries(db).map(([id, c]) => ({ supportId: id, label: c.label, created: c.created, bound: !!c.node, consent: c.consent && c.consent.until > Date.now() ? { level: c.consent.level, until: new Date(c.consent.until).toISOString() } : null, model: c.info && c.info.model }));

module.exports = { erase, undoStack, persist, nodeIp, enroll, register, revoke, authorize, list, normId, bad };
