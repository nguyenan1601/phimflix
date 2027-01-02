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
// Tài khoản quản trị: mật khẩu chỉ nằm trong secret ADMIN_PASSWORD; chưa đặt secret thì không ai vào được.
// ponytail: chưa có rate limit/2FA — thêm Cloudflare Access khi mở cho nhiều người.
const ADMIN_USER = 'admin';
// Điểm thành viên: mỗi lượt phát +1, tối đa 10 điểm/ngày (UTC); xem nhiều lên hạng.
const DAILY_POINT_CAP = 10;
const POINT_COOLDOWN = 20 * 60; // giây giữa 2 lần cộng điểm
const RANKS = [
  [500, 'Kim cương', 'diamond'],
  [200, 'Vàng', 'gold'],
  [50, 'Bạc', 'silver'],
  [0, 'Thường', 'member'],
];
const todayUtc = () => new Date(nowSec() * 1000).toISOString().slice(0, 10);
function rankOf(points) {
  const p = Math.max(0, Number(points) || 0);
  const hit = RANKS.find(([min]) => p >= min);
  return { label: hit[1], key: hit[2], min: hit[0], next: RANKS[RANKS.indexOf(hit) - 1]?.[0] ?? null };
}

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

const ERROR_PAGES = {
  400: ['Yêu cầu không hợp lệ', 'Yêu cầu bạn gửi chưa đúng định dạng.'],
  401: ['Cần đăng nhập', 'Vui lòng đăng nhập để tiếp tục.'],
  403: ['Không có quyền truy cập', 'Bạn không được phép xem trang này.'],
  404: ['Không tìm thấy trang', 'Trang này không tồn tại hoặc đã bị di chuyển.'],
  405: ['Phương thức không được hỗ trợ', 'Trang này không hỗ trợ thao tác bạn vừa thực hiện.'],
  413: ['Nội dung quá lớn', 'Dữ liệu gửi lên vượt quá giới hạn cho phép.'],
  429: ['Quá nhiều yêu cầu', 'Bạn thao tác hơi nhanh, vui lòng thử lại sau ít phút.'],
  500: ['Lỗi máy chủ', 'Hệ thống gặp sự cố. Vui lòng thử lại sau.'],
  502: ['Cổng kết nối lỗi', 'Máy chủ trung gian gặp sự cố. Vui lòng thử lại sau.'],
  503: ['Tạm thời không khả dụng', 'Dịch vụ đang bảo trì hoặc quá tải. Vui lòng thử lại sau.'],
};

function errorPage(status) {
  const [title, message] = ERROR_PAGES[status] || ['Đã xảy ra lỗi', 'Không thể xử lý yêu cầu của bạn.'];
  const html = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0a0b0d">
<title>${status} — ${title} | PhimFlix</title>
<style>
:root{color-scheme:dark;--bg:#0a0b0d;--surface:#14161b;--text:#f2f4f7;--muted:#9098a6;--accent:#f1403a;--border:rgba(255,255,255,.1)}
*{box-sizing:border-box}
body{min-height:100vh;margin:0;display:grid;place-items:center;padding:24px;background:radial-gradient(circle at 50% 20%,rgba(241,64,58,.14),transparent 55%),var(--bg);color:var(--text);font-family:"Be Vietnam Pro",system-ui,sans-serif;text-align:center}
main{max-width:520px}
.code{font-size:clamp(72px,16vw,128px);font-weight:800;line-height:1;color:var(--accent);letter-spacing:-.04em}
h1{margin:16px 0 8px;font-size:clamp(22px,4vw,30px)}
p{margin:0 0 28px;color:var(--muted);line-height:1.6}
.actions{display:flex;flex-wrap:wrap;justify-content:center;gap:12px}
a,button{display:inline-flex;align-items:center;justify-content:center;min-height:42px;padding:0 20px;border-radius:999px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
a{border:0;background:var(--accent);color:#fff}
button{border:1px solid var(--border);background:var(--surface);color:var(--text)}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
</style>
</head>
<body>
<main>
<div class="code">${status}</div>
<h1>${title}</h1>
<p>${message}</p>
<div class="actions">
<a href="/">Về trang chủ</a>
<button type="button" onclick="location.reload()">Thử lại</button>
</div>
</main>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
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

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64encode(salt)}$${await derivePassword(password, salt)}`;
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
  const removals = (value) =>
    entries(value, 100)
      .filter(({ updatedAt }) => Number.isSafeInteger(updatedAt) && updatedAt > 0)
      .map(({ slug, updatedAt }) => ({ slug, updatedAt }));
  const state = {
    mylist: entries(input?.mylist, 100),
    mylistRemoved: removals(input?.mylistRemoved),
    history: entries(input?.history, 20),
    historyRemoved: removals(input?.historyRemoved),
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

async function pointsInfo(env, userId) {
  const [total, today] = await env.DB.batch([
    env.DB.prepare('SELECT COALESCE(SUM(points), 0) AS n FROM user_points WHERE user_id = ?').bind(userId),
    env.DB.prepare('SELECT points, last_at FROM user_points WHERE user_id = ? AND day = ?').bind(userId, todayUtc()),
  ]);
  return {
    points: Number(total.results[0]?.n) || 0,
    today: Number(today.results[0]?.points) || 0,
    lastAt: Number(today.results[0]?.last_at) || 0,
  };
}

// +1 điểm cho lượt phát: tối đa 10/ngày và cách nhau ít nhất 20 phút, D1 tự chặn ở WHERE.
async function addPoint(request, env) {
  const user = await requireUser(request, env);
  const now = nowSec();
  await env.DB.prepare(
    'INSERT INTO user_points (user_id, day, points, last_at) VALUES (?, ?, 1, ?) ON CONFLICT(user_id, day) DO UPDATE SET points = points + 1, last_at = excluded.last_at WHERE points < ? AND (last_at IS NULL OR last_at <= ?)'
  )
    .bind(user.id, todayUtc(), now, DAILY_POINT_CAP, now - POINT_COOLDOWN)
    .run();
  return json({ ...(await pointsInfo(env, user.id)), cap: DAILY_POINT_CAP });
}

const LEADERBOARD_LIMIT = 50;

// Bảng xếp hạng công khai: chỉ tên + tổng điểm, bỏ người 0 điểm; mọi tài khoản (kể cả admin) xếp theo điểm.
async function leaderboard(request, env) {
  let user = null;
  try {
    user = await requireUser(request, env);
  } catch {
    user = null;
  }
  const statements = [
    env.DB.prepare(
      `SELECT u.username, SUM(p.points) AS points
       FROM users u JOIN user_points p ON p.user_id = u.id
       GROUP BY u.id
       HAVING SUM(p.points) > 0
       ORDER BY points DESC, u.username ASC
       LIMIT ?`
    ).bind(LEADERBOARD_LIMIT),
  ];
  if (user) {
    statements.push(
      env.DB.prepare(
        `SELECT
           (SELECT COALESCE(SUM(points), 0) FROM user_points WHERE user_id = ?) AS points,
           (SELECT COUNT(*) FROM (
              SELECT p.user_id FROM user_points p GROUP BY p.user_id
              HAVING SUM(p.points) > (SELECT COALESCE(SUM(points), 0) FROM user_points WHERE user_id = ?)
            )) AS higher`
      ).bind(user.id, user.id)
    );
  }
  const results = (await env.DB.batch(statements)).map((r) => r.results || []);
  let rank = 0;
  const leaders = results[0].map((row, i) => {
    const points = Number(row.points) || 0;
    if (i === 0 || points < (Number(results[0][i - 1].points) || 0)) rank = i + 1;
    return { rank, username: row.username, points };
  });
  const own = results[1]?.[0];
  const me = own ? { rank: (Number(own.higher) || 0) + 1, points: Number(own.points) || 0 } : null;
  return json({ leaders, me });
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
  if (username === ADMIN_USER) throw httpError(409, 'Tên đăng nhập đã tồn tại');
  if (password.length < 4) throw httpError(400, 'Mật khẩu tối thiểu 4 ký tự');
  if (password.length > 200) throw httpError(400, 'Mật khẩu quá dài');

  const passwordHash = await hashPassword(password);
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
  return json({ user: { ...user, ...(await pointsInfo(env, user.id)), cap: DAILY_POINT_CAP } }, 200, {
    'Set-Cookie': sessionCookie(token),
  });
}

async function login(request, env) {
  const { username, password } = normalizeCredentials(await readJson(request));

  // Admin chỉ so với secret, không bao giờ rơi xuống nhánh hash trong D1 (có thể còn hash của mật khẩu cũ).
  if (username === ADMIN_USER) {
    if (!env.ADMIN_PASSWORD || !safeEqual(password, env.ADMIN_PASSWORD)) {
      throw httpError(401, 'Tên đăng nhập hoặc mật khẩu không đúng');
    }
    const passwordHash = await hashPassword(password);
    await env.DB.prepare(
      'INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?) ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash'
    )
      .bind(username, passwordHash, nowSec())
      .run();
    const admin = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
    const token = await issueSession(env, admin.id);
    return json({ user: { id: admin.id, username, admin: true } }, 200, { 'Set-Cookie': sessionCookie(token) });
  }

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
  return json(
    { user: { id: row.id, username: row.username, ...(await pointsInfo(env, row.id)), cap: DAILY_POINT_CAP } },
    200,
    { 'Set-Cookie': sessionCookie(token) }
  );
}

// Đổi mật khẩu khi đang đăng nhập: xoá toàn bộ phiên (kể cả phiên hiện tại) → phải đăng nhập lại.
async function changePassword(request, env) {
  const user = await requireUser(request, env);
  if (user.username === ADMIN_USER) throw httpError(400, 'Tài khoản quản trị không đổi mật khẩu ở đây');
  const body = await readJson(request);
  const current = String(body.current || '');
  const next = String(body.new || '');
  if (next.length < 4 || next.length > 200) throw httpError(400, 'Mật khẩu mới từ 4 đến 200 ký tự');
  const row = await env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first();
  if (!row || !(await verifyPassword(current, row.password_hash))) throw httpError(401, 'Mật khẩu hiện tại không đúng');
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(next), user.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
  ]);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
}

// Quên mật khẩu: ghi yêu cầu cho quản trị viên. Không có email nên không tự xác thực được;
// luôn trả ok để không tiết lộ tài khoản nào tồn tại.
async function requestReset(request, env) {
  const { username } = normalizeCredentials(await readJson(request));
  if (!username) throw httpError(400, 'Nhập tên đăng nhập hoặc email');
  const exists = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
  if (exists) {
    await env.DB.prepare(
      'INSERT INTO reset_requests (username, requested_at, hits) VALUES (?, ?, 1) ON CONFLICT(username) DO UPDATE SET requested_at = excluded.requested_at, hits = hits + 1'
    )
      .bind(username, nowSec())
      .run();
  }
  return json({ ok: true });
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

const NGUONC_API = 'https://phim.nguonc.com/api';
const TMDB_API = 'https://api.themoviedb.org/3';
const TMDB_IMG = 'https://image.tmdb.org/t/p/w342';
const VN_OFFSET_MS = 7 * 3600_000;
const SCHEDULE_DAYS = 7;
const SCHEDULE_MAX_LOOKUP = 28;
const SCHEDULE_FEEDS = [
  '/films/danh-sach/phim-bo?page=1',
  '/films/danh-sach/phim-bo?page=2',
  '/films/danh-sach/phim-bo?page=3',
  '/films/danh-sach/hoat-hinh?page=1',
  '/films/danh-sach/hoat-hinh?page=2',
  '/films/danh-sach/tv-shows?page=1',
];

export function vnDateKey(tsMs = Date.now()) {
  return new Date(tsMs + VN_OFFSET_MS).toISOString().slice(0, 10);
}

export function scheduleWeekKeys(nowMs = Date.now()) {
  const base = Date.parse(`${vnDateKey(nowMs)}T00:00:00Z`);
  return Array.from({ length: SCHEDULE_DAYS }, (_, i) =>
    new Date(base + i * 86400_000).toISOString().slice(0, 10)
  );
}

export function isOngoingItem(item) {
  if (!item || typeof item !== 'object') return false;
  const tmdbId = Number(item.tmdb?.id);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) return false;
  const ep = String(item.current_episode || '').trim();
  if (/ho[àa]n\s*t[ấa]t|\bfull\b/i.test(ep)) return false;
  return true;
}

export function extractScheduleEntries(item, tv, daySet, today) {
  if (!item || !tv || typeof tv !== 'object') return [];
  const entries = [];
  const seenDates = new Set();
  const network = Array.isArray(tv.networks) && tv.networks[0]?.name ? String(tv.networks[0].name) : '';
  const rating = Number(tv.vote_average) > 0 ? Math.round(Number(tv.vote_average) * 10) / 10 : 0;
  const make = (ep, airedToday) => ({
    slug: item.slug,
    name: item.name || tv.name || '',
    original_name: item.original_name || tv.original_name || '',
    thumb_url: item.thumb_url || '',
    thumb_url_webp: item.thumb_url_webp || '',
    poster_url: item.poster_url || '',
    poster_url_webp: item.poster_url_webp || '',
    year: item.year || '',
    language: item.language || '',
    current_episode: item.current_episode || '',
    total_episodes: Number(item.total_episodes) || 0,
    tmdbId: Number(item.tmdb?.id) || Number(tv.id) || 0,
    airDate: ep.air_date,
    season: Number(ep.season_number) || 1,
    episode: Number(ep.episode_number) || 0,
    episodeName: typeof ep.name === 'string' ? ep.name.trim() : '',
    airedToday,
    network,
    rating,
  });
  const next = tv.next_episode_to_air;
  const last = tv.last_episode_to_air;
  if (next?.air_date && daySet.has(next.air_date)) {
    seenDates.add(next.air_date);
    entries.push(make(next, false));
  }
  if (last?.air_date === today && !seenDates.has(today)) {
    seenDates.add(today);
    entries.push(make(last, true));
  }
  return entries;
}

async function tmdbFetch(path, token, params = {}) {
  const url = new URL(TMDB_API + path);
  url.searchParams.set('language', 'vi-VN');
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  const headers = { Accept: 'application/json' };
  const isBearer = token.includes('.') || token.length > 40;
  if (isBearer) headers.Authorization = `Bearer ${token}`;
  else url.searchParams.set('api_key', token);

  const res = await fetch(url.href, { headers, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw Object.assign(new Error(`TMDB HTTP ${res.status}`), { tmdbStatus: res.status });
  return res.json();
}

async function getSchedule(request, env) {
  const token = String(env?.TMDB_TOKEN || '').trim();
  if (!token) {
    return json(
      { error: 'Chưa cấu hình TMDB_TOKEN để tải lịch chiếu từ TMDB.', missingKey: true },
      503
    );
  }

  const reqUrl = new URL(request.url);
  const refresh = reqUrl.searchParams.get('refresh') === '1';
  const nowMs = Date.now();
  const weekKeys = scheduleWeekKeys(nowMs);
  const today = weekKeys[0];
  const daySet = new Set(weekKeys);
  const cacheStore = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = new Request(new URL(`/api/schedule?d=${today}`, reqUrl).href);

  if (cacheStore && !refresh) {
    try {
      const hit = await cacheStore.match(cacheKey);
      if (hit) return hit;
    } catch {
      // Bỏ qua lỗi cache cục bộ.
    }
  }

  // Lấy ứng viên phim đang chiếu từ NguonC + lịch phim sắp ra rạp từ TMDB song song.
  const [feedResults, upcomingRes] = await Promise.all([
    Promise.allSettled(
      SCHEDULE_FEEDS.map((p) =>
        fetch(NGUONC_API + p, { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : null))
      )
    ),
    tmdbFetch('/movie/upcoming', token, { region: 'VN', page: 1 }).catch((err) => ({ __err: err })),
  ]);

  if (upcomingRes?.__err?.tmdbStatus === 401) {
    return json({ error: 'TMDB_TOKEN không hợp lệ hoặc đã hết hạn.', invalidKey: true }, 502);
  }

  const candidates = [];
  const seenTmdb = new Set();
  for (const res of feedResults) {
    if (res.status !== 'fulfilled' || !Array.isArray(res.value?.items)) continue;
    for (const item of res.value.items) {
      if (!isOngoingItem(item)) continue;
      const tid = Number(item.tmdb.id);
      if (seenTmdb.has(tid)) continue;
      seenTmdb.add(tid);
      candidates.push(item);
      if (candidates.length >= SCHEDULE_MAX_LOOKUP) break;
    }
    if (candidates.length >= SCHEDULE_MAX_LOOKUP) break;
  }

  const tvResults = await Promise.allSettled(
    candidates.map((item) => tmdbFetch(`/tv/${Number(item.tmdb.id)}`, token))
  );

  let authFailed = 0;
  const byDay = new Map(weekKeys.map((d) => [d, []]));
  tvResults.forEach((res, idx) => {
    if (res.status !== 'fulfilled') {
      if (res.reason?.tmdbStatus === 401) authFailed += 1;
      return;
    }
    const entries = extractScheduleEntries(candidates[idx], res.value, daySet, today);
    for (const entry of entries) {
      byDay.get(entry.airDate)?.push(entry);
    }
  });

  if (candidates.length && authFailed === candidates.length) {
    return json({ error: 'TMDB_TOKEN không hợp lệ hoặc đã hết hạn.', invalidKey: true }, 502);
  }

  const days = weekKeys.map((date) => ({
    date,
    items: (byDay.get(date) || []).sort(
      (a, b) => Number(b.airedToday) - Number(a.airedToday) || b.rating - a.rating || a.name.localeCompare(b.name, 'vi')
    ),
  }));

  const upcomingRaw = Array.isArray(upcomingRes?.results) ? upcomingRes.results : [];
  const upcoming = upcomingRaw
    .filter((m) => m && typeof m.release_date === 'string' && m.release_date >= today)
    .sort((a, b) => a.release_date.localeCompare(b.release_date) || (b.popularity || 0) - (a.popularity || 0))
    .slice(0, 16)
    .map((m) => ({
      tmdbId: Number(m.id) || 0,
      title: String(m.title || m.original_title || '').trim(),
      originalTitle: String(m.original_title || '').trim(),
      releaseDate: m.release_date,
      poster: m.poster_path ? `${TMDB_IMG}${m.poster_path}` : '',
      overview: String(m.overview || '').trim(),
      rating: Number(m.vote_average) > 0 ? Math.round(Number(m.vote_average) * 10) / 10 : 0,
    }));

  const response = json(
    { today, updatedAt: nowMs, checkedCount: candidates.length, days, upcoming, source: 'tmdb' },
    200,
    { 'Cache-Control': 'public, max-age=900' }
  );

  if (cacheStore) {
    try {
      await cacheStore.put(cacheKey, response.clone());
    } catch {
      // Bỏ qua lỗi ghi cache.
    }
  }
  return response;
}

async function proxyNguonC(request, url) {
  if (request.method !== 'GET') throw httpError(405, 'Phương thức không được hỗ trợ');
  const suffix = url.pathname.slice('/api/nc'.length) + url.search;
  let target;
  try {
    target = new URL(NGUONC_API + suffix);
  } catch {
    throw httpError(400, 'Địa chỉ NguonC không hợp lệ');
  }
  let upstream;
  try {
    upstream = await fetch(target.href, { signal: AbortSignal.timeout(15000) });
  } catch {
    throw httpError(502, 'Nguồn NguonC không phản hồi');
  }
  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=60' },
  });
}

async function proxyNguonCImage(request, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') throw httpError(405, 'Phương thức không được hỗ trợ');
  let target;
  try {
    target = new URL(url.searchParams.get('url') || '');
  } catch {
    throw httpError(400, 'Địa chỉ ảnh không hợp lệ');
  }
  if (target.protocol !== 'https:' || target.hostname !== 'img.nguonc.com') {
    throw httpError(400, 'Host ảnh không hợp lệ');
  }
  let upstream;
  try {
    upstream = await fetch(target.href, { signal: AbortSignal.timeout(15000), headers: { Accept: 'image/*' } });
  } catch {
    throw httpError(502, 'Nguồn ảnh NguonC không phản hồi');
  }
  if (!upstream.ok) throw httpError(upstream.status, 'Không tải được ảnh NguonC');
  const headers = new Headers(upstream.headers);
  headers.set('Cache-Control', 'public, max-age=604800, immutable');
  headers.delete('Set-Cookie');
  return new Response(request.method === 'HEAD' ? null : upstream.body, { status: 200, headers });
}

async function roomIdentity(request, id, user) {
  const headers = {};
  let token = getCookie(request, 'nf_guest');
  if (!user && !/^[\w-]{43}$/.test(token)) {
    token = randomToken();
    headers['Set-Cookie'] = `nf_guest=${token}; HttpOnly; Secure; SameSite=Lax; Path=/api/rooms; Max-Age=86400`;
  }
  const sender = await sha256Hex(id + (user ? ':user:' + user.id : ':guest:' + token));
  const animals = ['Mèo', 'Gấu', 'Cáo', 'Thỏ', 'Sóc', 'Hươu', 'Cú', 'Cún'];
  const alias = animals[parseInt(sender[0], 16) % animals.length] + ' #' + sender.slice(1, 5).toUpperCase();
  const name = !user ? 'Khách · ' + alias : user.username.includes('@') ? alias : user.username;
  return { sender, name, headers };
}

// One ballot per active viewer. Never return individual scores or sender identifiers.
export function roomRanking(rows, sender) {
  const profiles = rows.filter((row) => row.picks).map((row) => JSON.parse(row.picks));
  const slugs = new Set(profiles.flatMap(Object.keys));
  const votes = new Map();
  for (const row of rows) {
    if (row.vote) votes.set(row.vote, (votes.get(row.vote) || 0) + 1);
  }
  const choices = [...slugs].map((slug) => {
    // Absence from a shortlist is a weak preference, not a veto.
    const points = profiles.map((profile) => Object.hasOwn(profile, slug) ? profile[slug] : 10);
    const average = points.reduce((a, b) => a + b, 0) / points.length;
    const score = Math.round(.7 * average + .3 * Math.min(...points));
    return { slug, score, votes: votes.get(slug) || 0 };
  }).sort((a, b) => b.votes - a.votes || b.score - a.score || a.slug.localeCompare(b.slug));
  return {
    choices: choices.slice(0, 4).map(({ slug, votes }) => ({ slug, votes })),
    myVote: rows.find((row) => row.sender === sender)?.vote || null,
  };
}

async function watchRoom(request, env, id, action) {
  const { method } = request;
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) throw httpError(403, 'Sai nguồn yêu cầu');
  const publicAccess = id && (method === 'GET' || (action && method === 'POST'));
  const user = await requireUser(request, env).catch((err) => {
    if (publicAccess && err.status === 401) return null;
    throw err;
  });
  const db = env.DB;
  const now = Date.now();
  const cutoff = now - 6 * 3600_000;
  const valid = (s) => typeof s === 'string' && s.trim() && s.length <= 200;
  if ((!id && method === 'POST') || (id && !action && method === 'PATCH')) {
    const body = await readJson(request);
    const waiting = !id && body.waiting === true;
    const { slug, server, episode } = waiting ? { slug: '', server: '', episode: '' } : body;
    if (!waiting && (!valid(slug) || !/^[a-z0-9_-]+$/i.test(slug) || !valid(server) || !valid(episode)))
      throw httpError(400, 'Thông tin phim không hợp lệ');
    if (id) {
      const result = await db.prepare(
        "UPDATE watch_rooms SET slug = ?, server = ?, episode = ?, updated = ? WHERE id = ? AND host_id = ? AND slug = '' AND updated >= ?"
      ).bind(slug, server, episode, now, id, user.id, cutoff).run();
      if (!result.meta.changes) throw httpError(403, 'Phòng không còn chờ chọn phim hoặc bạn không phải chủ phòng');
      return json({ ok: true });
    }
    id = crypto.randomUUID();
    await db.batch([
      db.prepare('DELETE FROM watch_rooms WHERE updated < ?').bind(cutoff),
      db.prepare('INSERT INTO watch_rooms (id, host_id, slug, server, episode, updated) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, user.id, slug, server, episode, now),
    ]);
    return json({ id }, 201);
  }
  if (action && method !== 'POST') throw httpError(405, 'Phương thức không hợp lệ');
  if (publicAccess) {
    const room = await db.prepare('SELECT * FROM watch_rooms WHERE id = ? AND updated >= ?').bind(id, cutoff).first();
    if (!room) throw httpError(404, 'Phòng đã đóng hoặc hết hạn');
    const { host_id, ...state } = room;
    const host = host_id === user?.id;
    const { sender, name, headers } = await roomIdentity(request, id, user);
    if (action === 'picks' || action === 'vote') {
      if (room.slug) throw httpError(409, 'Phòng đã bắt đầu phát.');
      const { scores, slug } = await readJson(request);
      const validSlug = (key) => typeof key === 'string' && /^[a-z0-9][a-z0-9_-]{0,199}$/.test(key);
      let statement;
      const active = " WHERE room_id = ? AND sender = ? AND last_seen > ? AND EXISTS (SELECT 1 FROM watch_rooms WHERE id = ? AND slug = '')";
      if (action === 'picks') {
        if (!user) throw httpError(401, 'Chưa đăng nhập');
        if (!scores || typeof scores !== 'object' || Array.isArray(scores) || Object.keys(scores).length > 16 ||
            Object.entries(scores).some(([key, n]) => !validSlug(key) || !Number.isInteger(n) || n < 0 || n > 100))
          throw httpError(400, 'Điểm đề xuất không hợp lệ');
        statement = db.prepare('UPDATE room_viewers SET picks = ?' + active)
          .bind(Object.keys(scores).length ? JSON.stringify(scores) : null, id, sender, now - 12000, id);
      } else {
        if (slug !== null && !validSlug(slug)) throw httpError(400, 'Phim không hợp lệ');
        statement = db.prepare('UPDATE room_viewers SET vote = ?' + active +
          ' AND (? IS NULL OR EXISTS (SELECT 1 FROM room_viewers v, json_each(v.picks) p WHERE v.room_id = ? AND v.last_seen > ? AND p.key = ?))')
          .bind(slug, id, sender, now - 12000, id, slug, id, now - 12000, slug);
      }
      const result = await statement.run();
      if (!result.meta.changes) throw httpError(409, 'Danh sách đã thay đổi. Vui lòng thử lại.');
      return json({ ok: true });
    }
    if (action === 'chat') {
      const { message } = await readJson(request);
      if (typeof message !== 'string' || !message.trim() || message.length > 300)
        throw httpError(400, 'Tin nhắn cần có từ 1 đến 300 ký tự');
      const result = await db.prepare(
        `INSERT INTO room_messages (room_id, sender, name, host, message, sent)
         SELECT id, ?, ?, ?, ?, ? FROM watch_rooms WHERE id = ? AND NOT EXISTS (
           SELECT 1 FROM room_messages WHERE room_id = ? AND sender = ? AND sent > ?
         )`
      ).bind(sender, name, Number(host), message.trim(), now, id, id, sender, now - 1000).run();
      if (!result.meta.changes) throw httpError(429, 'Vui lòng chờ một giây rồi gửi tiếp.');
      return json({ ok: true }, 201, headers);
    }
    const after = Number(new URL(request.url).searchParams.get('after'));
    // Reuse room polling, refreshing each viewer at most once every four seconds.
    const [, { results: active }, { results: messages }] = await db.batch([
      db.prepare(`INSERT INTO room_viewers (room_id, sender, last_seen)
        SELECT id, ?, ? FROM watch_rooms WHERE id = ?
        ON CONFLICT(room_id, sender) DO UPDATE SET last_seen = excluded.last_seen
        WHERE room_viewers.last_seen <= excluded.last_seen - 4000`).bind(sender, now, id),
      db.prepare((room.slug ? 'SELECT COUNT(*) AS viewers' : 'SELECT sender, picks, vote') +
        ' FROM room_viewers WHERE room_id = ? AND last_seen > ?')
        .bind(id, now - 12000),
      db.prepare('SELECT id, name, host, message FROM room_messages WHERE room_id = ? AND id > ? ORDER BY id LIMIT 50')
        .bind(id, Number.isSafeInteger(after) ? after : 0),
    ]);
    const ballot = room.slug ? {} : roomRanking(active, sender);
    return json({ ...state, host, name, viewers: room.slug ? active[0].viewers : active.length, ...ballot, messages, now: Date.now() }, 200, headers);
  }
  if (id && (method === 'PUT' || method === 'DELETE')) {
    let query;
    if (method === 'DELETE') {
      query = db.prepare('DELETE FROM watch_rooms WHERE id = ? AND host_id = ?').bind(id, user.id);
    } else {
      const { episode, position, playing } = await readJson(request);
      if (!valid(episode) || !Number.isFinite(position) || position < 0 || typeof playing !== 'boolean')
        throw httpError(400, 'Trạng thái phát không hợp lệ');
      query = db.prepare("UPDATE watch_rooms SET episode = ?, position = ?, playing = ?, updated = ? WHERE id = ? AND host_id = ? AND slug <> '' AND updated >= ?")
        .bind(episode, position, Number(playing), now, id, user.id, cutoff);
    }
    const result = await query.run();
    if (!result.meta.changes) throw httpError(403, 'Phòng đã đóng hoặc bạn không phải chủ phòng');
    return json({ ok: true });
  }
  throw httpError(405, 'Phương thức không hợp lệ');
}

async function handleApi(request, env, pathname) {
  const room = pathname.match(/^\/api\/rooms(?:\/([a-f0-9-]{36})(?:\/(chat|picks|vote))?)?$/);
  if (room) return watchRoom(request, env, room[1], room[2]);
  const key = `${request.method} ${pathname}`;
  if (key === 'GET /api/trending') {
    const since = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
    const { results } = await env.DB.prepare(
      "SELECT target AS slug, SUM(hits) AS plays FROM film_events WHERE kind = 'play' AND ok = 1 AND day >= ? GROUP BY target ORDER BY plays DESC, target LIMIT 12"
    ).bind(since).all();
    return json({ items: results.filter((m) => /^[a-z0-9][a-z0-9_-]{0,199}$/.test(m.slug)) });
  }
  if (key === 'POST /api/register') return register(request, env);
  if (key === 'POST /api/login') return login(request, env);
  if (key === 'POST /api/logout') return logout(request, env);
  if (key === 'POST /api/events') return postEvents(request, env);
  if (key === 'POST /api/points') return addPoint(request, env);
  if (key === 'GET /api/leaderboard') return leaderboard(request, env);
  if (key === 'GET /api/schedule') return getSchedule(request, env);
  if (key === 'POST /api/password') return changePassword(request, env);
  if (key === 'POST /api/password-request') return requestReset(request, env);
  if (key === 'GET /api/me') {
    const user = await requireUser(request, env);
    return json({
      user: { ...user, admin: user.username === ADMIN_USER, ...(await pointsInfo(env, user.id)), cap: DAILY_POINT_CAP },
    });
  }
  if (key === 'GET /api/data') return getData(request, env);
  if (key === 'PUT /api/data') return putData(request, env);
  return json({ error: 'Không tìm thấy API' }, 404);
}

// Nhật ký request tới phim/nguồn do trình duyệt bắn lên (sendBeacon), gộp theo ngày.
// ponytail: endpoint công khai nên số liệu có thể bị thổi; chỉ dùng để quan sát, không tính quota.
const EVENT_KINDS = new Set(['view', 'play', 'api', 'kk', 'fail']);
const EVENT_RETENTION_DAYS = 8;

async function postEvents(request, env) {
  const body = await readJson(request);
  const events = (Array.isArray(body.events) ? body.events : []).slice(0, 20);
  const day = new Date().toISOString().slice(0, 10);
  const now = nowSec();
  const statements = [
    env.DB.prepare('DELETE FROM film_events WHERE day < ?').bind(
      new Date(now * 1000 - EVENT_RETENTION_DAYS * 86400 * 1000).toISOString().slice(0, 10)
    ),
  ];
  for (const event of events) {
    const kind = String(event?.kind || '');
    const target = String(event?.target || '').slice(0, 200);
    if (!EVENT_KINDS.has(kind) || !target) continue;
    statements.push(
      env.DB.prepare(
        'INSERT INTO film_events (day, kind, target, ok, hits, last_at) VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT(day, kind, target, ok) DO UPDATE SET hits = hits + 1, last_at = excluded.last_at'
      ).bind(day, kind, target, event.ok === 0 || event.ok === false ? 0 : 1, now)
    );
  }
  await env.DB.batch(statements);
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const fmtTime = (sec) => (sec ? new Date(sec * 1000).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : '—');

// Dashboard quản trị dựng ngay trong Worker: không có file tĩnh nào lộ đường dẫn,
// và chỉ tài khoản admin có phiên hợp lệ mới xem được (người khác bị đá về trang chủ).
async function adminPage(env, errorMessage = '') {
  const now = nowSec();
  const sinceDay = new Date(now * 1000 - 7 * 86400 * 1000).toISOString().slice(0, 10);
  const [users, week, live, activity, userList, eventTotals, eventRows, resetRequests] = (
    await env.DB.batch([
      env.DB.prepare('SELECT COUNT(*) AS n FROM users'),
      env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE created_at > ?').bind(now - 7 * 86400),
      env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?').bind(now),
      env.DB.prepare(
        'SELECT u.username, d.updated_at, d.data FROM user_data d JOIN users u ON u.id = d.user_id ORDER BY d.updated_at DESC LIMIT 500'
      ),
      env.DB.prepare(
        `SELECT u.id, u.username, u.created_at, d.updated_at, d.data,
                (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS sessions,
                (SELECT COALESCE(SUM(points), 0) FROM user_points p WHERE p.user_id = u.id) AS points
         FROM users u LEFT JOIN user_data d ON d.user_id = u.id
         ORDER BY u.id DESC LIMIT 200`
      ).bind(now),
      env.DB.prepare(
        'SELECT kind, SUM(hits) AS hits, SUM(CASE WHEN ok = 0 THEN hits ELSE 0 END) AS fails FROM film_events WHERE day >= ? GROUP BY kind'
      ).bind(sinceDay),
      env.DB.prepare(
        'SELECT kind, target, SUM(hits) AS hits, SUM(CASE WHEN ok = 0 THEN hits ELSE 0 END) AS fails, MAX(last_at) AS last_at FROM film_events WHERE day >= ? GROUP BY kind, target ORDER BY hits DESC LIMIT 40'
      ).bind(sinceDay),
      env.DB.prepare('SELECT username, requested_at, hits FROM reset_requests ORDER BY requested_at DESC LIMIT 50'),
    ])
  ).map((r) => r.results);

  // Tài khoản admin luôn đứng đầu bảng.
  userList.sort((a, b) => (b.username === ADMIN_USER) - (a.username === ADMIN_USER));

  const films = new Map();
  const records = [];
  let listItems = 0;
  let historyItems = 0;
  let kk = 0;
  for (const row of activity) {
    let data = {};
    try {
      data = JSON.parse(row.data) || {};
    } catch {
      data = {};
    }
    const mylist = Array.isArray(data.mylist) ? data.mylist : [];
    const history = Array.isArray(data.history) ? data.history : [];
    listItems += mylist.length;
    historyItems += history.length;
    if (data.source === 'kk') kk++;
    for (const item of mylist) {
      if (!item?.slug) continue;
      const entry = films.get(item.slug) || { name: item.name || item.slug, count: 0 };
      entry.count++;
      films.set(item.slug, entry);
    }
    records.push({ user: row.username, mylist: mylist.length, history: history.length, source: data.source === 'kk' ? 'KKPhim' : 'NguonC', updated: row.updated_at });
  }
  const top = [...films.values()].sort((a, b) => b.count - a.count).slice(0, 10);

  const kindLabel = { view: 'Mở trang phim', play: 'Phát tập', api: 'API NguonC', kk: 'API KKPhim', fail: 'Lỗi nguồn phát' };
  const hitsOf = (kind) => eventTotals.find((k) => k.kind === kind)?.hits ?? 0;
  const totalHits = eventTotals.reduce((sum, k) => sum + k.hits, 0);
  const totalFails = eventTotals.reduce((sum, k) => sum + (k.fails || 0), 0);

  const card = (label, value) => `<div class="card"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`;
  const rows = (list, cells) => list.map((item) => `<tr>${cells(item).map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');

  // Quản lý tài khoản: 3 form POST, mỗi form 1 hành động (SameSite=Lax + kiểm tra Origin ở handleAdmin).
  const userRow = (user) => {
    let data = {};
    try {
      data = JSON.parse(user.data) || {};
    } catch {
      data = {};
    }
    const listCount = Array.isArray(data.mylist) ? data.mylist.length : 0;
    const historyCount = Array.isArray(data.history) ? data.history.length : 0;
    const form = (action, controls) =>
      `<form method="post" action="/admin/users"><input type="hidden" name="username" value="${esc(user.username)}"><input type="hidden" name="action" value="${action}">${controls}</form>`;
    const actions =
      user.username === ADMIN_USER
        ? '<span class="tag">quản trị</span>'
        : form('reset', '<input name="password" required minlength="4" maxlength="200" size="11" placeholder="Mật khẩu mới"><button>Đặt lại</button>') +
          form('logout', '<button>Đăng xuất</button>') +
          form('delete', '<button class="danger" onclick="return confirm(\'Xoá tài khoản này?\')">Xoá</button>');
    const points = Number(user.points) || 0;
    return `<tr><td>${esc(user.username)}</td><td>${esc(fmtTime(user.created_at))}</td><td>${listCount} / ${historyCount}</td><td>${points} · ${esc(rankOf(points).label)}</td><td>${user.sessions || 0}</td><td>${esc(fmtTime(user.updated_at))}</td><td class="acts">${actions}</td></tr>`;
  };

  return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta http-equiv="refresh" content="60">
<title>Quản trị · PhimFlix</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;padding:24px;background:#0a0b0d;color:#e8e9ec;font:15px/1.55 "Be Vietnam Pro",system-ui,sans-serif}
h1{font-size:20px;margin:0 0 4px}
h2{font-size:14px;text-transform:uppercase;letter-spacing:.08em;color:#9aa0aa;margin:32px 0 10px}
p.sub{margin:0;color:#9aa0aa;font-size:13px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-top:20px}
.card{background:#14161b;border:1px solid rgba(255,255,255,.08);border-radius:12px;padding:14px}
.card span{display:block;font-size:12px;color:#9aa0aa}
.card strong{font-size:24px;font-weight:600}
table{width:100%;border-collapse:collapse;background:#14161b;border:1px solid rgba(255,255,255,.08);border-radius:12px;overflow:hidden}
th,td{text-align:left;padding:9px 12px;font-size:13px;border-bottom:1px solid rgba(255,255,255,.06)}
th{color:#9aa0aa;font-weight:500;font-size:12px;text-transform:uppercase;letter-spacing:.06em}
tr:last-child td{border-bottom:0}
a{color:#f1403a}
.acts{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.acts form{display:inline-flex;gap:4px;margin:0}
input,button{font:inherit;font-size:12px;border-radius:7px;border:1px solid rgba(255,255,255,.14);background:#0f1116;color:#e8e9ec;padding:4px 8px}
button{cursor:pointer;background:rgba(255,255,255,.06)}
button:hover{background:rgba(255,255,255,.12)}
button.danger{color:#f1403a;border-color:rgba(241,64,58,.4)}
.tag{font-size:11px;color:#9aa0aa;border:1px solid rgba(255,255,255,.14);border-radius:999px;padding:2px 8px}
.err{background:rgba(241,64,58,.12);border:1px solid rgba(241,64,58,.4);color:#ffb4b1;padding:9px 12px;border-radius:10px;margin-top:16px;font-size:13px}
</style></head><body>
<h1>Bảng điều khiển</h1>
<p class="sub">Cập nhật ${esc(fmtTime(now))} · tự làm mới mỗi 60 giây · <a href="/">về trang phim</a></p>
${errorMessage ? `<div class="err">${esc(errorMessage)}</div>` : ''}
<div class="grid">
${card('Tài khoản', users[0]?.n ?? 0)}
${card('Mới trong 7 ngày', week[0]?.n ?? 0)}
${card('Phiên đang hoạt động', live[0]?.n ?? 0)}
${card('Người dùng có dữ liệu', records.length)}
${card('Phim đã lưu', listItems)}
${card('Lượt xem gần đây', historyItems)}
${card('Dùng KKPhim', kk)}
${card('Chờ cấp lại mật khẩu', resetRequests.length)}
</div>
<h2>Request tới phim (7 ngày)</h2>
<div class="grid">
${card('Tổng request', totalHits)}
${card('Mở trang phim', hitsOf('view'))}
${card('Lượt phát', hitsOf('play'))}
${card('Lỗi nguồn phát', totalFails)}
</div>
<table><thead><tr><th>Loại</th><th>Đích</th><th>Request</th><th>Lỗi</th><th>Gần nhất</th></tr></thead>
<tbody>${rows(eventRows, (r) => [kindLabel[r.kind] || r.kind, r.target, r.hits, r.fails || 0, fmtTime(r.last_at)])}</tbody></table>
<h2>Hoạt động gần đây</h2>
<table><thead><tr><th>Người dùng</th><th>Tủ phim</th><th>Lịch sử</th><th>Nguồn</th><th>Cập nhật</th></tr></thead>
<tbody>${rows(records.slice(0, 20), (r) => [r.user, r.mylist, r.history, r.source, fmtTime(r.updated)])}</tbody></table>
<h2>Phim được lưu nhiều nhất</h2>
<table><thead><tr><th>Phim</th><th>Số người lưu</th></tr></thead>
<tbody>${rows(top, (f) => [f.name, f.count])}</tbody></table>
${resetRequests.length ? `<h2>Yêu cầu cấp lại mật khẩu (${resetRequests.length})</h2>
<table><thead><tr><th>Tên đăng nhập</th><th>Số lần</th><th>Gần nhất</th><th>Đặt mật khẩu mới</th></tr></thead>
<tbody>${resetRequests
    .map(
      (r) =>
        `<tr><td>${esc(r.username)}</td><td>${r.hits}</td><td>${esc(fmtTime(r.requested_at))}</td><td class="acts"><form method="post" action="/admin/users"><input type="hidden" name="username" value="${esc(r.username)}"><input type="hidden" name="action" value="reset"><input name="password" required minlength="4" maxlength="200" size="11" placeholder="Mật khẩu mới"><button>Đặt lại</button></form></td></tr>`
    )
    .join('')}</tbody></table>` : ''}
<h2>Tài khoản (${userList.length})</h2>
<table><thead><tr><th>Tên đăng nhập</th><th>Ngày tạo</th><th>Tủ / lịch sử</th><th>Điểm / hạng</th><th>Phiên</th><th>Cập nhật</th><th>Thao tác</th></tr></thead>
<tbody>${userList.map(userRow).join('')}</tbody></table>
</body></html>`;
}

async function adminUserAction(request, env) {
  const url = new URL(request.url);
  // SameSite=Lax đã chặn form POST chéo site; kiểm tra Origin cho chắc.
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return new Response('Forbidden', { status: 403 });

  const form = await request.formData();
  const username = String(form.get('username') || '');
  const action = String(form.get('action') || '');
  if (!username || username === ADMIN_USER) throw httpError(400, 'Không thể thao tác trên tài khoản này');
  const user = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
  if (!user) throw httpError(404, 'Không tìm thấy tài khoản');

  if (action === 'logout') {
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id).run();
  } else if (action === 'delete') {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM user_data WHERE user_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM user_points WHERE user_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM watch_rooms WHERE host_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
    ]);
  } else if (action === 'reset') {
    const password = String(form.get('password') || '');
    if (password.length < 4 || password.length > 200) throw httpError(400, 'Mật khẩu từ 4 đến 200 ký tự');
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(password), user.id),
      // Đổi mật khẩu (kể cả admin đặt lại hộ) → mọi phiên cũ mất hiệu lực, phải đăng nhập lại.
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM reset_requests WHERE username = ?').bind(username),
    ]);
  } else {
    throw httpError(400, 'Thao tác không hợp lệ');
  }
  return Response.redirect(new URL('/admin', url).href, 303);
}

async function handleAdmin(request, env) {
  const url = new URL(request.url);
  let user = null;
  try {
    user = await requireUser(request, env);
  } catch {
    user = null;
  }
  if (user?.username !== ADMIN_USER) return Response.redirect(new URL('/', url).href, 302);

  if (url.pathname === '/admin/users') {
    if (request.method !== 'POST') return errorPage(405);
    try {
      return await adminUserAction(request, env);
    } catch (err) {
      if (!err.status) throw err;
      return Response.redirect(new URL(`/admin?e=${encodeURIComponent(err.message)}`, url).href, 303);
    }
  }
  return new Response(await adminPage(env, url.searchParams.get('e') || ''), {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // workers.dev cũng trả HTTP; ép HTTPS để cookie Secure không bị gửi qua kênh thường.
    if (url.protocol === 'http:' && url.hostname.endsWith('.workers.dev')) {
      url.protocol = 'https:';
      return Response.redirect(url.href, 301);
    }
    if (url.pathname === '/admin' || url.pathname === '/admin/' || url.pathname === '/admin/users') {
      try {
        return await handleAdmin(request, env);
      } catch (err) {
        console.error(err);
        return errorPage(500);
      }
    }
    if (!url.pathname.startsWith('/api/')) {
      try {
        const res = await env.ASSETS.fetch(request);
        return res.status < 400 ? res : errorPage(res.status);
      } catch (err) {
        console.error(err);
        return errorPage(500);
      }
    }
    try {
      if (url.pathname.startsWith('/api/nc/')) return await proxyNguonC(request, url);
      if (url.pathname === '/api/nc-img') return await proxyNguonCImage(request, url);
      return await handleApi(request, env, url.pathname);
    } catch (err) {
      if (err.status) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Lỗi máy chủ' }, 500);
    }
  },
};
