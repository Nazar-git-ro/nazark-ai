import http from 'node:http';
import { randomBytes, randomUUID, createHash, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { readFile, mkdir, access, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const scrypt = promisify(scryptCb);
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(ROOT, 'data');
await mkdir(DATA_DIR, { recursive: true });

function loadEnv() {
  const p = path.join(ROOT, '.env');
  if (!existsSync(p)) return;
  for (const line of requireLines(readFileSyncSafe(p))) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const i = trimmed.indexOf('='); if (i < 1) continue;
    const key = trimmed.slice(0, i).trim();
    const value = trimmed.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    if (!(key in process.env)) process.env[key] = value;
  }
}
function readFileSyncSafe(p) { return globalThis.__envCache ?? ''; }
function requireLines(s) { return String(s).split(/\r?\n/); }
// Load .env without external dependencies.
if (existsSync(path.join(ROOT, '.env'))) {
  const envText = await readFile(path.join(ROOT, '.env'), 'utf8');
  for (const line of envText.split(/\r?\n/)) {
    const t = line.trim(); if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('='); if (i < 1) continue;
    const k = t.slice(0, i).trim(); const v = t.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

const PORT = Number(process.env.PORT || 8787);
const OLLAMA_URL = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN || 'http://127.0.0.1:5500').replace(/\/$/, '');
const COOKIE_SECURE = process.env.COOKIE_SECURE !== '0';
const SECRET_FILE = path.join(DATA_DIR, '.app-secret');
let APP_SECRET = process.env.APP_SECRET;
if (!APP_SECRET) {
  try { APP_SECRET = await readFile(SECRET_FILE, 'utf8'); }
  catch { APP_SECRET = randomBytes(48).toString('hex'); await writeFile(SECRET_FILE, APP_SECRET, { mode: 0o600 }); }
}

const db = new DatabaseSync(path.join(DATA_DIR, 'nazark.sqlite'));
db.exec(`PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, username TEXT NOT NULL UNIQUE,
 password_hash TEXT NOT NULL, salt TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, disabled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS invites (
 id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, created_by TEXT NOT NULL,
 expires_at INTEGER NOT NULL, used_at INTEGER, used_by TEXT,
 FOREIGN KEY(created_by) REFERENCES users(id), FOREIGN KEY(used_by) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS chats (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS messages (
 id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(chat_id) REFERENCES chats(id) ON DELETE CASCADE
);`);

const sha = (s) => createHash('sha256').update(s).digest('hex');
const safeEqual = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const json = (res, status, data) => { const body = JSON.stringify(data); res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(body); };
const fail = (res, status, error) => json(res, status, { error });
const clean = (s, max = 4000) => String(s ?? '').trim().slice(0, max);

async function readBody(req, limit = 1024 * 1024) {
  let body = ''; for await (const chunk of req) { body += chunk; if (body.length > limit) throw new Error('Request is too large'); }
  try { return body ? JSON.parse(body) : {}; } catch { throw new Error('Invalid JSON body'); }
}
async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const derived = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return { salt, hash: Buffer.from(derived).toString('hex') };
}
async function verifyPassword(password, salt, expected) {
  const got = await hashPassword(password, salt);
  return safeEqual(got.hash, expected);
}
function authUser(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7); if (token.length < 40) return null;
  const row = db.prepare(`SELECT users.id, users.email, users.username, users.role, users.disabled
    FROM sessions JOIN users ON users.id=sessions.user_id
    WHERE sessions.token_hash=? AND sessions.expires_at>?`).get(sha(token), Date.now());
  return row && !row.disabled ? row : null;
}
function requireAuth(req, res) { const user = authUser(req); if (!user) { fail(res, 401, 'Потрібно увійти в акаунт.'); return null; } return user; }
function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && (origin === PUBLIC_ORIGIN || origin === 'http://127.0.0.1:8787' || origin === 'http://localhost:8787')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  }
}
const rate = new Map();
function rateAllowed(key, max = 30, windowMs = 60_000) {
  const now = Date.now(); let x = rate.get(key);
  if (!x || now - x.start > windowMs) { x = { start: now, count: 0 }; rate.set(key, x); }
  x.count++; return x.count <= max;
}
function newInviteCode() { return randomBytes(9).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12); }

async function cli() {
  const command = process.argv[2];
  if (command !== 'create-admin') return false;
  if (db.prepare('SELECT COUNT(*) AS n FROM users WHERE role=\'admin\'').get().n) {
    console.log('An admin account already exists.'); process.exit(0);
  }
  const rl = readline.createInterface({ input, output });
  const email = clean(await rl.question('Admin email: '), 254).toLowerCase();
  const username = clean(await rl.question('Admin username: '), 32);
  const password = await rl.question('Admin password (at least 4 characters): ');
  rl.close();
  if (!/^\S+@\S+\.\S+$/.test(email) || !/^[\p{L}\p{N}_-]{3,32}$/u.test(username) || password.length < 4 || password.length > 200) {
    console.error('Invalid email/username or password (minimum 4 characters, maximum 200).'); process.exit(1);
  }
  const { salt, hash } = await hashPassword(password);
  db.prepare('INSERT INTO users(id,email,username,password_hash,salt,role) VALUES(?,?,?,?,?,?)').run(randomUUID(), email, username, hash, salt, 'admin');
  console.log('Admin created. Open the site and sign in.'); process.exit(0);
}
if (await cli()) process.exit(0);

async function route(req, res) {
  cors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  if (req.method === 'GET' && p === '/api/health') {
    let ollama = false; try { const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(2500) }); ollama = r.ok; } catch {}
    return json(res, 200, { ok: true, ollama, service: 'Nazark AI API' });
  }
  if (p.startsWith('/api/')) {
    const ip = req.socket.remoteAddress || 'unknown';
    if (!rateAllowed(ip, 100)) return fail(res, 429, 'Забагато запитів. Спробуй пізніше.');
  }
  if (req.method === 'POST' && p === '/api/auth/check-invite') {
    if (!rateAllowed(`invite-check:${req.socket.remoteAddress}`, 20)) return fail(res, 429, 'Забагато перевірок коду. Спробуй пізніше.');
    let b; try { b = await readBody(req); } catch (e) { return fail(res, 400, e.message); }
    const code = clean(b.code, 40).toUpperCase();
    if (!code) return fail(res, 400, 'Введи код запрошення.');
    const invite = db.prepare('SELECT id FROM invites WHERE code_hash=? AND used_at IS NULL AND expires_at>?').get(sha(code), Date.now());
    if (!invite) return fail(res, 400, 'Код неправильний, уже використаний або прострочений.');
    return json(res, 200, { ok: true, valid: true });
  }
  if (req.method === 'POST' && p === '/api/auth/register') {
    if (!rateAllowed(`register:${req.socket.remoteAddress}`, 8)) return fail(res, 429, 'Забагато спроб реєстрації.');
    let b; try { b = await readBody(req); } catch (e) { return fail(res, 400, e.message); }
    const code = clean(b.code, 40).toUpperCase(); const email = clean(b.email, 254).toLowerCase();
    const username = clean(b.username, 32); const password = String(b.password || '');
    if (!code || !/^\S+@\S+\.\S+$/.test(email) || !/^[\p{L}\p{N}_-]{3,32}$/u.test(username) || password.length < 4 || password.length > 200)
      return fail(res, 400, 'Перевір код, електронну пошту, ім’я (3–32 символи) та пароль (мінімум 4 символи).');
    const invite = db.prepare('SELECT * FROM invites WHERE code_hash=? AND used_at IS NULL AND expires_at>?').get(sha(code), Date.now());
    if (!invite) return fail(res, 400, 'Код запрошення неправильний, уже використаний або прострочений.');
    const { salt, hash } = await hashPassword(password);
    const id = randomUUID();
    try {
      db.prepare('INSERT INTO users(id,email,username,password_hash,salt) VALUES(?,?,?,?,?)').run(id, email, username, hash, salt);
      db.prepare('UPDATE invites SET used_at=?, used_by=? WHERE id=? AND used_at IS NULL').run(Date.now(), id, invite.id);
    } catch (e) { return fail(res, 409, 'Ця електронна пошта або ім’я вже використовуються.'); }
    return json(res, 201, { ok: true, message: 'Акаунт створено. Тепер увійди.' });
  }
  if (req.method === 'POST' && p === '/api/auth/login') {
    if (!rateAllowed(`login:${req.socket.remoteAddress}`, 10)) return fail(res, 429, 'Забагато спроб входу.');
    let b; try { b = await readBody(req); } catch (e) { return fail(res, 400, e.message); }
    const login = clean(b.login, 254).toLowerCase(); const password = String(b.password || '');
    const user = db.prepare('SELECT * FROM users WHERE email=? OR lower(username)=?').get(login, login);
    if (!user || user.disabled || !(await verifyPassword(password, user.salt, user.password_hash))) return fail(res, 401, 'Неправильний логін або пароль.');
    const token = randomBytes(48).toString('base64url');
    db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(sha(token), user.id, Date.now() + 30 * 24 * 60 * 60 * 1000);
    return json(res, 200, { token, user: { id: user.id, email: user.email, username: user.username, role: user.role } });
  }
  if (req.method === 'GET' && p === '/api/auth/me') {
    const u = requireAuth(req, res); if (!u) return; return json(res, 200, { user: u });
  }
  if (req.method === 'POST' && p === '/api/auth/logout') {
    const h = req.headers.authorization || ''; if (h.startsWith('Bearer ')) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(h.slice(7)));
    return json(res, 200, { ok: true });
  }
  if (req.method === 'GET' && p === '/api/models') {
    const u = requireAuth(req, res); if (!u) return;
    try { const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error('Ollama error'); const data = await r.json(); return json(res, 200, { models: (data.models || []).map(m => ({ name: m.name, size: m.size, parameter_size: m.details?.parameter_size })) }); }
    catch { return fail(res, 503, 'Ollama зараз недоступна на сервері.'); }
  }
  if (req.method === 'GET' && p === '/api/chats') {
    const u = requireAuth(req, res); if (!u) return;
    return json(res, 200, { chats: db.prepare('SELECT id,title,created_at,updated_at FROM chats WHERE user_id=? ORDER BY updated_at DESC').all(u.id) });
  }
  if (req.method === 'POST' && p === '/api/chats') {
    const u = requireAuth(req, res); if (!u) return; const id = randomUUID();
    db.prepare('INSERT INTO chats(id,user_id,title) VALUES(?,?,?)').run(id, u.id, 'Новий чат');
    return json(res, 201, { chat: { id, title: 'Новий чат' } });
  }
  const chatMatch = p.match(/^\/api\/chats\/([a-f0-9-]+)$/);
  if (chatMatch && req.method === 'PATCH') {
    const u = requireAuth(req, res); if (!u) return; let b; try { b = await readBody(req); } catch (e) { return fail(res, 400, e.message); }
    const title = clean(b.title, 80); if (!title) return fail(res, 400, 'Назва не може бути порожньою.');
    const result = db.prepare('UPDATE chats SET title=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?').run(title, chatMatch[1], u.id);
    return result.changes ? json(res, 200, { ok: true }) : fail(res, 404, 'Чат не знайдено.');
  }
  if (chatMatch && req.method === 'DELETE') {
    const u = requireAuth(req, res); if (!u) return; const result = db.prepare('DELETE FROM chats WHERE id=? AND user_id=?').run(chatMatch[1], u.id);
    return result.changes ? json(res, 200, { ok: true }) : fail(res, 404, 'Чат не знайдено.');
  }
  const messagesMatch = p.match(/^\/api\/chats\/([a-f0-9-]+)\/messages$/);
  if (messagesMatch && req.method === 'GET') {
    const u = requireAuth(req, res); if (!u) return;
    const chat = db.prepare('SELECT id FROM chats WHERE id=? AND user_id=?').get(messagesMatch[1], u.id); if (!chat) return fail(res, 404, 'Чат не знайдено.');
    return json(res, 200, { messages: db.prepare('SELECT id,role,content,created_at FROM messages WHERE chat_id=? ORDER BY created_at,id').all(chat.id) });
  }
  if (messagesMatch && req.method === 'POST') {
    const u = requireAuth(req, res); if (!u) return;
    let b; try { b = await readBody(req, 64 * 1024); } catch (e) { return fail(res, 400, e.message); }
    const content = clean(b.content, 12000); const model = clean(b.model, 100);
    if (!content) return fail(res, 400, 'Повідомлення порожнє.');
    const chatId = messagesMatch[1]; const chat = db.prepare('SELECT id FROM chats WHERE id=? AND user_id=?').get(chatId, u.id); if (!chat) return fail(res, 404, 'Чат не знайдено.');
    const count = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE chat_id=?').get(chatId).n;
    if (count > 0 && count % 2 === 0) { /* continue normal history */ }
    const history = db.prepare('SELECT role,content FROM messages WHERE chat_id=? ORDER BY created_at,id LIMIT 40').all(chatId);
    const userMsg = { role: 'user', content };
    db.prepare('INSERT INTO messages(id,chat_id,role,content) VALUES(?,?,?,?)').run(randomUUID(), chatId, 'user', content);
    db.prepare("UPDATE chats SET updated_at=CURRENT_TIMESTAMP, title=CASE WHEN title='Новий чат' THEN ? ELSE title END WHERE id=?").run(content.slice(0, 42), chatId);
    try {
      const ollama = await fetch(`${OLLAMA_URL}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: model || 'qwen2.5:1.5b', messages: [...history, userMsg], stream: false }), signal: AbortSignal.timeout(180000) });
      if (!ollama.ok) throw new Error(`Ollama returned ${ollama.status}`);
      const data = await ollama.json(); const answer = clean(data.message?.content, 30000);
      if (!answer) throw new Error('Модель повернула порожню відповідь.');
      db.prepare('INSERT INTO messages(id,chat_id,role,content) VALUES(?,?,?,?)').run(randomUUID(), chatId, 'assistant', answer);
      db.prepare('UPDATE chats SET updated_at=CURRENT_TIMESTAMP WHERE id=?').run(chatId);
      return json(res, 200, { message: { role: 'assistant', content: answer }, model: data.model });
    } catch (e) { return fail(res, 502, `Не вдалося отримати відповідь від Ollama: ${e.message}`); }
  }
  if (req.method === 'POST' && p === '/api/admin/invites') {
    const u = requireAuth(req, res); if (!u) return; if (u.role !== 'admin') return fail(res, 403, 'Недостатньо прав.');
    const code = newInviteCode(); const id = randomUUID(); const expires = Date.now() + 7 * 24 * 60 * 60 * 1000;
    db.prepare('INSERT INTO invites(id,code_hash,created_by,expires_at) VALUES(?,?,?,?)').run(id, sha(code), u.id, expires);
    return json(res, 201, { code, expiresAt: new Date(expires).toISOString(), note: 'Код показується лише один раз. Передай його особисто запрошеній людині.' });
  }
  if (req.method === 'GET' && p === '/api/admin/users') {
    const u = requireAuth(req, res); if (!u) return; if (u.role !== 'admin') return fail(res, 403, 'Недостатньо прав.');
    return json(res, 200, { users: db.prepare('SELECT id,email,username,role,created_at,disabled FROM users ORDER BY created_at DESC').all() });
  }
  const userMatch = p.match(/^\/api\/admin\/users\/([a-f0-9-]+)\/disable$/);
  if (userMatch && req.method === 'POST') {
    const u = requireAuth(req, res); if (!u) return; if (u.role !== 'admin') return fail(res, 403, 'Недостатньо прав.');
    if (userMatch[1] === u.id) return fail(res, 400, 'Не можна вимкнути власний акаунт.');
    db.prepare('UPDATE users SET disabled=CASE WHEN disabled=1 THEN 0 ELSE 1 END WHERE id=?').run(userMatch[1]);
    return json(res, 200, { ok: true });
  }
  return fail(res, 404, 'Маршрут не знайдено.');
}

const server = http.createServer(async (req, res) => {
  try { await route(req, res); } catch (e) { console.error(e); if (!res.headersSent) fail(res, 500, 'Внутрішня помилка сервера.'); else res.end(); }
});
server.listen(PORT, '127.0.0.1', () => console.log(`Nazark AI API listening on http://127.0.0.1:${PORT}\nOllama: ${OLLAMA_URL}\nAllowed website origin: ${PUBLIC_ORIGIN}\nKeep this terminal open while the server is running.`));
