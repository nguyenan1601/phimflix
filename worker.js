// Cloudflare Worker: D1-backed auth + per-user movie state, plus static assets.
// ponytail: chưa có xác thực email, quên mật khẩu, rate limit.
// Thêm Rate Limiting rule cho /api/login trên dashboard trước khi mở công khai.
const SESSION_COOKIE = 'nf_session';
const SESSION_TTL = 30 * 24 * 60 * 60; // 30 ngày
const PBKDF2_ITERATIONS = 100000; // ponytail: hạ xuống nếu chạm CPU limit của free plan
const MAX_BODY = 128 * 1024;
const MAX_DATA = 100 * 1024;
const DUMMY_SALT = new Uint8Array(16);
const enc = new TextEncoder();

const nowSec = () => Math.floor(Date.now() / 1000);
const b64encode = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const b64decode = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

function getCookie(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return '';
}

const sessionCookie = (token, maxAge = SESSION_TTL) =>
  `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;

function randomToken() {
  return b64encode(crypto.getRandomValues(new Uint8Array(32)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function sha256Hex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value)));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function derivePassword(password, salt, iterations = PBKDF2_ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return b64encode(bits);
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = parseInt(parts[1], 10);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1000000) return false;
  try {
    return safeEqual(await derivePassword(password, b64decode(parts[2]), iterations), parts[3]);
  } catch {
    return false;
  }
}

async function readJson(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) throw httpError(413, 'Dữ liệu quá lớn');
  try {
    const body = JSON.parse(text || '{}');
    if (!body || typeof body !== 'object') throw new Error();
    return body;
  } catch {
    throw httpError(400, 'JSON không hợp lệ');
  }
}

// Giữ nguyên object phim (đã render bằng textContent nên không XSS được), chỉ chặn kích thước.
function sanitizeState(input) {
  const entries = (value, max) =>
    (Array.isArray(value) ? value : [])
      .filter((item) => item && typeof item === 'object' && typeof item.slug === 'string' && item.slug.length <= 200)
      .slice(0, max);
  const state = {
    mylist: entries(input?.mylist, 100),
    history: entries(input?.history, 20),
    source: input?.source === 'kk' ? 'kk' : 'nguonc',
  };
  const serialized = JSON.stringify(state);
  if (serialized.length > MAX_DATA) throw httpError(413, 'Dữ liệu quá lớn');
  return serialized;
}

async function issueSession(env, userId) {
  const token = randomToken();
  const now = nowSec();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(
      await sha256Hex(token),
      userId,
      now + SESSION_TTL
    ),
  ]);
  return token;
}

async function requireUser(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) throw httpError(401, 'Chưa đăng nhập');
  const row = await env.DB.prepare(
    'SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?'
  )
    .bind(await sha256Hex(token), nowSec())
    .first();
  if (!row) throw httpError(401, 'Phiên đăng nhập đã hết hạn');
  return { id: row.id, username: row.username };
}

function normalizeCredentials(body) {
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  return { username, password };
}

async function register(request, env) {
  const { username, password } = normalizeCredentials(await readJson(request));
  if (!/^\S{3,254}$/.test(username)) {
    throw httpError(400, 'Tên đăng nhập từ 3 ký tự, không dấu cách');
  }
  if (password.length < 4) throw httpError(400, 'Mật khẩu tối thiểu 4 ký tự');
  if (password.length > 200) throw httpError(400, 'Mật khẩu quá dài');

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const passwordHash = `pbkdf2$${PBKDF2_ITERATIONS}$${b64encode(salt)}$${await derivePassword(password, salt)}`;
  let result;
  try {
    result = await env.DB.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
      .bind(username, passwordHash, nowSec())
      .run();
  } catch (err) {
    if (/UNIQUE/i.test(String(err.message))) throw httpError(409, 'Tên đăng nhập đã tồn tại');
    throw err;
  }

  const user = { id: Number(result.meta.last_row_id), username };
  const token = await issueSession(env, user.id);
  return json({ user }, 200, { 'Set-Cookie': sessionCookie(token) });
}

async function login(request, env) {
  const { username, password } = normalizeCredentials(await readJson(request));
  const row = username
    ? await env.DB.prepare('SELECT id, username, password_hash FROM users WHERE username = ?').bind(username).first()
    : null;
  if (!row) {
    // Cùng chi phí PBKDF2 để không lộ tên đăng nhập nào đã tồn tại qua thời gian phản hồi.
    await derivePassword(password, DUMMY_SALT);
    throw httpError(401, 'Tên đăng nhập hoặc mật khẩu không đúng');
  }
  if (!(await verifyPassword(password, row.password_hash))) {
    throw httpError(401, 'Tên đăng nhập hoặc mật khẩu không đúng');
  }

  const token = await issueSession(env, row.id);
  return json({ user: { id: row.id, username: row.username } }, 200, { 'Set-Cookie': sessionCookie(token) });
}

async function logout(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (token) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  }
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
}

async function getData(request, env) {
  const user = await requireUser(request, env);
  const row = await env.DB.prepare('SELECT data FROM user_data WHERE user_id = ?').bind(user.id).first();
  if (!row) return json({ data: null });
  try {
    return json({ data: JSON.parse(row.data) });
  } catch {
    return json({ data: null });
  }
}

async function putData(request, env) {
  const user = await requireUser(request, env);
  const data = sanitizeState(await readJson(request));
  await env.DB.prepare(
    'INSERT INTO user_data (user_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at'
  )
    .bind(user.id, data, nowSec())
    .run();
  return json({ ok: true });
}

async function handleApi(request, env, pathname) {
  const key = `${request.method} ${pathname}`;
  if (key === 'POST /api/register') return register(request, env);
  if (key === 'POST /api/login') return login(request, env);
  if (key === 'POST /api/logout') return logout(request, env);
  if (key === 'GET /api/me') return json({ user: await requireUser(request, env) });
  if (key === 'GET /api/data') return getData(request, env);
  if (key === 'PUT /api/data') return putData(request, env);
  return json({ error: 'Không tìm thấy API' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // workers.dev cũng trả HTTP; ép HTTPS để cookie Secure không bị gửi qua kênh thường.
    if (url.protocol === 'http:' && url.hostname.endsWith('.workers.dev')) {
      url.protocol = 'https:';
      return Response.redirect(url.href, 301);
    }
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await handleApi(request, env, url.pathname);
    } catch (err) {
      if (err.status) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Lỗi máy chủ' }, 500);
    }
  },
};
