const API_BASE = 'https://phim.nguonc.com/api';
const FALLBACK_IMG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 450"><rect width="300" height="450" fill="#222"/><text x="50%" y="50%" fill="#666" font-family="sans-serif" font-size="18" text-anchor="middle">No Image</text></svg>'
  );

const HOME_ROWS = [
  { title: 'Phim mới cập nhật', path: 'phim-moi-cap-nhat' },
  { title: 'Phim lẻ mới', path: 'danh-sach/phim-le' },
  { title: 'Phim bộ nổi bật', path: 'danh-sach/phim-bo' },
  { title: 'Hành động kịch tính', path: 'the-loai/hanh-dong' },
  { title: 'Phim Hàn Quốc', path: 'quoc-gia/han-quoc' },
  { title: 'Phim Trung Quốc', path: 'quoc-gia/trung-quoc' },
  { title: 'Hoạt hình & Anime', path: 'danh-sach/hoat-hinh' },
  { title: 'Tình cảm lãng mạn', path: 'the-loai/tinh-cam' },
  { title: 'Kinh dị & Giật gân', path: 'the-loai/kinh-di' },
];

const SLUG_ALIAS = { 'hai-huoc': 'phim-hai', 'vien-tuong': 'khoa-hoc-vien-tuong' };
const STORAGE_KEYS = { myList: 'nguonflix_mylist', history: 'nguonflix_history', historyRemoved: 'nguonflix_history_removed', source: 'nguonflix_source' };
const UI_PAGE_SIZE = 12;
const API_PAGE_SIZE = 10; // NguonC luôn trả 10 phim/trang

// ponytail: in-memory cache without TTL; upgrade to SW/proxy if API rate-limits or blocks CORS.
const cache = new Map();

function safeUrl(raw, { httpsOnly = false } = {}) {
  if (!raw || typeof raw !== 'string') return '';
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:') return u.href;
    if (!httpsOnly && u.protocol === 'http:') return u.href;
    return '';
  } catch {
    return '';
  }
}

function slugifyVi(text) {
  const s = String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return SLUG_ALIAS[s] || s;
}

function proxyNguonCImg(url) {
  if (!url) return url;
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && u.hostname === 'img.nguonc.com') return `/api/nc-img?url=${encodeURIComponent(u.href)}`;
  } catch {
    // Giữ nguyên URL không parse được để img onerror dùng ảnh fallback.
  }
  return url;
}

function pickCardImg(item) {
  // NguonC: thumb_* is 2:3 portrait (336x504), poster_* is 16:9 landscape (1280x720).
  return proxyNguonCImg(
    safeUrl(item?.thumb_url_webp) ||
      safeUrl(item?.thumb_url) ||
      safeUrl(item?.poster_url_webp) ||
      safeUrl(item?.poster_url)
  ) || FALLBACK_IMG;
}

function pickHeroImg(item) {
  return proxyNguonCImg(
    safeUrl(item?.poster_url_webp) ||
      safeUrl(item?.poster_url) ||
      safeUrl(item?.thumb_url_webp) ||
      safeUrl(item?.thumb_url)
  ) || FALLBACK_IMG;
}

function buildListUrl(path, page = 1) {
  const clean = String(path || 'phim-moi-cap-nhat').replace(/^\/+|\/+$/g, '');
  const p = Math.max(1, parseInt(page, 10) || 1);
  return `${API_BASE}/films/${clean}?page=${p}`;
}

function buildSearchUrl(keyword, page = 1) {
  const q = encodeURIComponent(String(keyword || '').trim());
  const p = Math.max(1, parseInt(page, 10) || 1);
  return `${API_BASE}/films/search?keyword=${q}&page=${p}`;
}

function buildFilmUrl(slug) {
  return `${API_BASE}/film/${encodeURIComponent(String(slug || '').trim())}`;
}

const KK_BASE = 'https://phimapi.com';

function buildKkFilmUrl(slug) {
  return `${KK_BASE}/phim/${encodeURIComponent(String(slug || '').trim())}`;
}

function buildKkTmdbUrl(type, id) {
  return `${KK_BASE}/tmdb/${encodeURIComponent(String(type || 'movie').trim())}/${encodeURIComponent(String(id).trim())}`;
}

function buildKkSearchUrl(keyword, limit = 5) {
  return `${KK_BASE}/v1/api/tim-kiem?keyword=${encodeURIComponent(String(keyword || '').trim())}&limit=${limit}`;
}

function normalizeEpKey(name, slug) {
  const src = String(name || '').toLowerCase();
  if (/full/.test(src) || /full/.test(String(slug || ''))) return 'full';
  const m = String(name || slug || '').match(/(\d+)/);
  return m ? String(parseInt(m[1], 10)) : src.trim();
}

function normalizeKkEpisodes(episodes) {
  if (!Array.isArray(episodes)) return [];
  return episodes
    .map((srv) => ({
      server_name: `KKPhim · ${srv.server_name || 'Vietsub'}`,
      items: (Array.isArray(srv.server_data) ? srv.server_data : [])
        .map((ep) => {
          const embed = safeUrl(ep.link_embed, { httpsOnly: true });
          if (!embed) return null;
          const name = String(ep.name || '').replace(/^\s*t[ậa]p\s*/i, '').trim() || ep.slug || 'FULL';
          return { name, slug: ep.slug || `tap-${normalizeEpKey(ep.name, ep.slug)}`, embed };
        })
        .filter(Boolean),
    }))
    .filter((srv) => srv.items.length);
}

function pickMappedEpisode(items, key) {
  if (!Array.isArray(items) || !items.length) return { ep: null, exact: false };
  const exact = items.find((e) => normalizeEpKey(e.name, e.slug) === key);
  if (exact) return { ep: exact, exact: true };
  const num = parseInt(key, 10);
  if (!Number.isNaN(num)) {
    const candidates = items
      .map((e) => ({ e, n: parseInt(normalizeEpKey(e.name, e.slug), 10) }))
      .filter((x) => !Number.isNaN(x.n) && x.n <= num)
      .sort((a, b) => b.n - a.n);
    if (candidates.length) return { ep: candidates[0].e, exact: false };
  }
  return { ep: items[0], exact: false };
}

function isSameMovie(kk, movie) {
  if (!kk || !movie) return false;
  const a = String(kk.tmdb?.id ?? '');
  const b = String(movie.tmdb?.id ?? '');
  if (a && b) return a === b;
  if (kk.slug && movie.slug && kk.slug === movie.slug) return true;
  return Boolean(kk.name && movie.name) && slugifyVi(kk.name) === slugifyVi(movie.name);
}

function parseRoute(hash) {
  const raw = String(hash || '').replace(/^#\/?/, '');
  if (!raw || raw === 'home') return { view: 'home' };
  if (raw === 'mylist') return { view: 'mylist' };
  if (raw === 'leaderboard') return { view: 'leaderboard' };
  if (raw.startsWith('film/')) {
    return { view: 'film', slug: decodeURIComponent(raw.slice(5)) };
  }
  if (raw.startsWith('search/')) {
    const rest = raw.slice(7);
    const parts = rest.split('/');
    const lastNum = parts.length > 1 && /^\d+$/.test(parts[parts.length - 1]);
    const page = lastNum ? parseInt(parts.pop(), 10) : 1;
    return { view: 'search', keyword: decodeURIComponent(parts.join('/')), page };
  }
  if (raw.startsWith('list/')) {
    const parts = raw.slice(5).split('/').filter(Boolean);
    const minSegs = parts[0] === 'phim-moi-cap-nhat' ? 1 : 2;
    const lastNum = parts.length > minSegs && /^\d+$/.test(parts[parts.length - 1]);
    const page = lastNum ? parseInt(parts.pop(), 10) : 1;
    return { view: 'list', path: parts.join('/'), page };
  }
  return { view: 'home' };
}

function extractCategories(categoryObj) {
  const out = { formats: [], genres: [], years: [], countries: [] };
  if (!categoryObj || typeof categoryObj !== 'object') return out;
  for (const entry of Object.values(categoryObj)) {
    const gName = entry?.group?.name || '';
    const list = Array.isArray(entry?.list) ? entry.list.map((x) => x.name).filter(Boolean) : [];
    if (gName.includes('Định dạng')) out.formats = list;
    else if (gName.includes('Thể loại')) out.genres = list;
    else if (gName.includes('Năm')) out.years = list;
    else if (gName.includes('Quốc gia')) out.countries = list;
  }
  return out;
}

// ponytail: single-browser localStorage (ceiling ~500 items); upgrade to user backend if cross-device sync needed.
// Cửa sổ số trang cho pager: 1 … 49 50 51 … 1448
function pageItems(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const wanted = [1, current - 1, current, current + 1, total]
    .filter((n) => n >= 1 && n <= total)
    .sort((a, b) => a - b);
  const nums = [...new Set(wanted)];
  const out = [];
  nums.forEach((n, i) => {
    if (i && n - nums[i - 1] > 1) out.push('…');
    out.push(n);
  });
  return out;
}

// Trang UI 12 phim nhưng API chỉ 10/trang: mỗi trang UI cần 2 trang API liền nhau.
function pageOffset(page, perPage = UI_PAGE_SIZE, apiPerPage = API_PAGE_SIZE) {
  const start = (Math.max(1, parseInt(page, 10) || 1) - 1) * perPage;
  return { apiPage: Math.floor(start / apiPerPage) + 1, offset: start % apiPerPage };
}

function readStore(key) {
  try {
    const data = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function removeBySlug(list, slug) {
  return Array.isArray(list) ? list.filter((x) => x?.slug !== slug) : [];
}

function writeStore(key, arr) {
  try {
    localStorage.setItem(key, JSON.stringify(arr));
  } catch {
    // Ignore quota errors in private browsing.
  }
}

async function apiFetch(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

const asArray = (value) => (Array.isArray(value) ? value : []);

// Đếm request tới phim/nguồn cho dashboard /admin: gộp 1.5s thành 1 beacon, không chặn luồng tải.
const eventQueue = [];
let eventTimer = 0;

function track(kind, target, ok = true) {
  eventQueue.push({ kind, target: String(target).slice(0, 200), ok: ok ? 1 : 0 });
  clearTimeout(eventTimer);
  eventTimer = setTimeout(flushEvents, 1500);
}

function flushEvents() {
  if (!eventQueue.length) return;
  // keepalive: vẫn gửi được khi rời trang, không chặn luồng tải.
  // (sendBeacon nuốt im lặng với Content-Type application/json trên Chrome.)
  fetch('/api/events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ events: eventQueue.splice(0, 20) }),
    keepalive: true,
  }).catch(() => {});
}

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return String(url).slice(0, 60);
  }
};

// Điểm thành viên: mỗi lượt phát +1 (server chặn tối đa 10/ngày), xem nhiều lên hạng.
const DAILY_POINT_CAP = 10;
const POINT_COOLDOWN = 20 * 60;
const RANKS = [
  [500, 'Kim cương', 'diamond'],
  [200, 'Vàng', 'gold'],
  [50, 'Bạc', 'silver'],
  [0, 'Thường', 'member'],
];
function rankOf(points) {
  const p = Math.max(0, Number(points) || 0);
  const hit = RANKS.find(([min]) => p >= min);
  return { label: hit[1], key: hit[2], min: hit[0], next: RANKS[RANKS.indexOf(hit) - 1]?.[0] ?? null };
}

// Local thắng server khi trùng slug: dữ liệu trên máy vừa được thêm/sửa.
function mergeUserData(server, local) {
  const remote = server && typeof server === 'object' ? server : {};
  const mine = local && typeof local === 'object' ? local : {};

  const mylist = [];
  const seen = new Set();
  for (const item of [...asArray(mine.mylist), ...asArray(remote.mylist)]) {
    if (!item?.slug || seen.has(item.slug)) continue;
    seen.add(item.slug);
    mylist.push(item);
  }

  const removed = new Map();
  for (const item of [...asArray(mine.historyRemoved), ...asArray(remote.historyRemoved)]) {
    if (item?.slug && Number.isSafeInteger(item.updatedAt) && item.updatedAt > (removed.get(item.slug) || 0)) {
      removed.set(item.slug, item.updatedAt);
    }
  }
  const bySlug = new Map();
  for (const item of [...asArray(mine.history), ...asArray(remote.history)]) {
    if (!item?.slug) continue;
    if (removed.get(item.slug) >= (Number(item.updatedAt) || 0)) continue;
    const previous = bySlug.get(item.slug);
    if (!previous || (Number(item.updatedAt) || 0) >= (Number(previous.updatedAt) || 0)) {
      bySlug.set(item.slug, item);
    }
  }
  const history = [...bySlug.values()]
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
    .slice(0, 20);

  return {
    mylist: mylist.slice(0, 100),
    history,
    // ponytail: giữ 100 lần xoá gần nhất; cần bảng riêng nếu hỗ trợ thiết bị ngoại tuyến lâu hơn.
    historyRemoved: [...removed].sort((a, b) => b[1] - a[1]).slice(0, 100).map(([slug, updatedAt]) => ({ slug, updatedAt })),
    source:
      remote.source === 'kk' || remote.source === 'nguonc'
        ? remote.source
        : mine.source === 'kk'
          ? 'kk'
          : 'nguonc',
  };
}

async function fetchJson(url) {
  if (cache.has(url)) return cache.get(url);
  const parsed = new URL(url);
  const kind = parsed.hostname.endsWith('phimapi.com') ? 'kk' : 'api';
  const target = parsed.pathname.replace(/^\/api\//, '').replace(/^\//, '');
  const endpoint = parsed.hostname === 'phim.nguonc.com' ? `/api/nc${parsed.pathname.slice('/api'.length)}${parsed.search}` : url;
  try {
    const res = await fetch(endpoint);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data && data.status !== undefined && data.status !== 'success' && data.status !== true) {
      throw new Error(data.message || data.msg || 'API error');
    }
    cache.set(url, data);
    track(kind, target);
    return data;
  } catch (err) {
    track(kind, target, false);
    throw err;
  }
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'className') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'dataset' && typeof v === 'object') Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return node;
}

// Lucide Icons (https://lucide.dev, ISC License) — viewBox 0 0 24 24
const ICONS = {
  play: {
    fill: true,
    paths: ['M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z'],
  },
  info: {
    circles: [[12, 12, 10]],
    paths: ['M12 16v-4', 'M12 8h.01'],
  },
  bookmark: {
    paths: ['M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z'],
  },
  bookmarkFill: {
    fill: true,
    stroke: true,
    paths: ['M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z'],
  },
  plus: { paths: ['M5 12h14', 'M12 5v14'] },
  check: { paths: ['M20 6 9 17l-5-5'] },
  chevL: { paths: ['m15 18-6-6 6-6'] },
  chevR: { paths: ['m9 18 6-6-6-6'] },
  reload: { paths: ['M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8', 'M21 3v5h-5'] },
  ext: { paths: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'] },
  x: { paths: ['M18 6 6 18', 'm6 6 12 12'] },
};

function icon(name, size = 16) {
  const def = ICONS[name];
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', def.fill ? 'currentColor' : 'none');
  if (!def.fill || def.stroke) {
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
  }
  for (const [cx, cy, r] of def.circles || []) {
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', String(cx));
    c.setAttribute('cy', String(cy));
    c.setAttribute('r', String(r));
    svg.append(c);
  }
  for (const d of def.paths || []) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

async function initApp() {
  addEventListener('pagehide', flushEvents);
  const appEl = document.getElementById('app');
  const navEl = document.getElementById('nav');
  const searchToggle = document.getElementById('searchToggle');
  const searchForm = document.getElementById('searchForm');
  const searchInput = document.getElementById('searchInput');
  const searchClear = document.getElementById('searchClear');
  const filterBar = document.getElementById('filterBar');
  const tabSearch = document.getElementById('tabSearch');
  const tabs = Array.from(document.querySelectorAll('.tab'));
  const filterSelects = ['genreSelect', 'countrySelect', 'yearSelect', 'langSelect'].map((id) =>
    document.getElementById(id)
  );
  const authBtn = document.getElementById('authBtn');
  const authDialog = document.getElementById('authDialog');
  const authForm = document.getElementById('authForm');
  const authTitle = document.getElementById('authTitle');
  const authSub = document.getElementById('authSub');
  const authName = document.getElementById('authName');
  const authPassword = document.getElementById('authPassword');
  const authError = document.getElementById('authError');
  const authSubmit = document.getElementById('authSubmit');
  const authSwitch = document.getElementById('authSwitch');
  const authAccount = document.getElementById('authAccount');
  const authAccountName = document.getElementById('authAccountName');
  const authRankBadge = document.getElementById('authRankBadge');
  const authRank = document.getElementById('authRank');
  const authAdmin = document.getElementById('authAdmin');
  const authForgot = document.getElementById('authForgot');
  const authPasswordLabel = document.getElementById('authPasswordLabel');
  const passwordForm = document.getElementById('passwordForm');
  const currentPassword = document.getElementById('currentPassword');
  const newPassword = document.getElementById('newPassword');
  const passwordError = document.getElementById('passwordError');
  const passwordSubmit = document.getElementById('passwordSubmit');

  let lastNonFilmHash = '#home';
  let searchTimer = null;
  let authUser = null;
  let authMode = 'login';
  let pushTimer = null;
  let filmControls = null;
  let prevView = null;
  let savedScrollY = 0;
  let lastRenderedHash = null;
  let scrollTopNext = false;

  // Toast: lỗi không chặn luồng, tự biến mất.
  const toastWrap = el('div', { className: 'toast-wrap', 'aria-live': 'polite' });
  document.body.append(toastWrap);
  function toast(text) {
    const node = el('div', { className: 'toast' }, text);
    toastWrap.append(node);
    setTimeout(() => {
      node.classList.add('is-out');
      setTimeout(() => node.remove(), 260);
    }, 3800);
  }

  const isInMyList = (slug) => readStore(STORAGE_KEYS.myList).some((x) => x.slug === slug);

  const readSourcePref = () => {
    try {
      return localStorage.getItem(STORAGE_KEYS.source) === 'kk' ? 'kk' : 'nguonc';
    } catch {
      return 'nguonc';
    }
  };
  const writeSourcePref = (value) => {
    try {
      localStorage.setItem(STORAGE_KEYS.source, value);
    } catch {
      // Private mode: keep the in-memory choice only.
    }
    schedulePush();
  };

  const currentState = () => ({
    mylist: readStore(STORAGE_KEYS.myList),
    history: readStore(STORAGE_KEYS.history),
    historyRemoved: readStore(STORAGE_KEYS.historyRemoved),
    source: readSourcePref(),
  });

  function schedulePush() {
    if (!authUser) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      if (authUser) apiFetch('/api/data', { method: 'PUT', body: currentState() }).catch(() => {});
    }, 800);
  }

  async function syncFromServer() {
    const { data } = await apiFetch('/api/data');
    const merged = mergeUserData(data, currentState());
    writeStore(STORAGE_KEYS.myList, merged.mylist);
    writeStore(STORAGE_KEYS.history, merged.history);
    writeStore(STORAGE_KEYS.historyRemoved, merged.historyRemoved);
    try {
      localStorage.setItem(STORAGE_KEYS.source, merged.source);
    } catch {
      // Ignore private-mode storage errors.
    }
    await apiFetch('/api/data', { method: 'PUT', body: merged });
  }

  // Tránh trộn dữ liệu local của tài khoản trước vào tài khoản mới trên cùng máy.
  function resetLocalForOtherUser(username) {
    try {
      const previous = localStorage.getItem('nguonflix_user');
      if (previous && previous !== username) {
        writeStore(STORAGE_KEYS.myList, []);
        writeStore(STORAGE_KEYS.history, []);
        writeStore(STORAGE_KEYS.historyRemoved, []);
      }
      localStorage.setItem('nguonflix_user', username);
    } catch {
      // Ignore private-mode storage errors.
    }
  }

  const RANK_CLASS = { member: 'rank-member', silver: 'rank-silver', gold: 'rank-gold', diamond: 'rank-diamond' };
  function rankBadge(rank, withLabel = false) {
    const node = el(
      'span',
      { className: 'rank-badge', role: 'img', 'aria-label': `Hạng ${rank.label}`, title: `Hạng ${rank.label}` },
      el('span', { className: 'rank-gem', 'aria-hidden': 'true' })
    );
    node.classList.add(RANK_CLASS[rank.key] || 'rank-member');
    if (withLabel) node.append(el('span', { className: 'rank-label' }, rank.label));
    return node;
  }

  function renderAuthButton() {
    authBtn.classList.toggle('signed-in', Boolean(authUser));
    if (authUser) {
      const rank = rankOf(authUser.points);
      authBtn.replaceChildren(
        el('span', { className: 'auth-name' }, authUser.username),
        rankBadge(rank)
      );
      authBtn.title = `Tài khoản ${authUser.username} · ${Number(authUser.points) || 0} điểm · Hạng ${rank.label}`;
    } else {
      authBtn.textContent = 'Đăng nhập';
      authBtn.title = 'Đăng nhập / Đăng ký';
    }
  }

  function renderPoints() {
    if (!authUser) return;
    const points = Number(authUser.points) || 0;
    const today = Number(authUser.today) || 0;
    const cap = Number(authUser.cap) || DAILY_POINT_CAP;
    const rank = rankOf(points);
    authRankBadge.replaceChildren(rankBadge(rank, true));
    authRank.textContent = `${points} điểm · ${
      rank.next ? `còn ${rank.next - points} điểm lên ${rankOf(rank.next).label}` : 'hạng cao nhất'
    } · hôm nay +${today}/${cap}`;
  }

  let pointsBusy = false;
  function creditPlay() {
    if (!authUser || pointsBusy) return;
    if ((Number(authUser.today) || 0) >= (Number(authUser.cap) || DAILY_POINT_CAP)) return;
    if (Date.now() / 1000 - (Number(authUser.lastAt) || 0) < POINT_COOLDOWN) return;
    pointsBusy = true;
    const before = rankOf(authUser.points);
    apiFetch('/api/points', { method: 'POST' })
      .then((info) => {
        if (!authUser) return;
        authUser = { ...authUser, ...info };
        if (authDialog.open) renderPoints();
        renderAuthButton();
        const after = rankOf(authUser.points);
        if (after.key !== before.key) toast(`Chúc mừng! Bạn đã lên hạng ${after.label}`);
      })
      .catch(() => {})
      .finally(() => {
        pointsBusy = false;
      });
  }

  function setAuthMode(mode) {
    authMode = mode;
    const signup = mode === 'register';
    const reset = mode === 'reset';
    authTitle.textContent = reset ? 'Quên mật khẩu' : signup ? 'Đăng ký' : 'Đăng nhập';
    authSub.textContent = reset
      ? 'Nhập tên đăng nhập, quản trị viên sẽ đặt lại mật khẩu cho bạn.'
      : 'Đồng bộ tủ phim và lịch sử xem giữa các thiết bị.';
    authSubmit.textContent = reset ? 'Gửi yêu cầu' : signup ? 'Tạo tài khoản' : 'Đăng nhập';
    authSwitch.textContent = signup ? 'Đã có tài khoản? Đăng nhập' : 'Chưa có tài khoản? Đăng ký';
    authForgot.textContent = reset ? 'Quay lại đăng nhập' : 'Quên mật khẩu?';
    authPasswordLabel.hidden = reset;
    authPassword.hidden = reset;
    authPassword.required = !reset;
    authPassword.autocomplete = signup ? 'new-password' : 'current-password';
    authError.hidden = true;
    authError.classList.remove('ok');
  }

  function openAuthDialog() {
    if (authDialog.open) return;
    const signedIn = Boolean(authUser);
    authForm.hidden = signedIn;
    authSwitch.hidden = signedIn;
    authForgot.hidden = signedIn;
    authAccount.hidden = !signedIn;
    authSub.hidden = signedIn;
    authError.hidden = true;
    passwordError.hidden = true;
    if (signedIn) {
      authTitle.textContent = 'Tài khoản';
      authAccountName.textContent = authUser.username;
      renderPoints();
      authAdmin.hidden = !authUser.admin;
    } else {
      setAuthMode('login');
    }
    authDialog.showModal();
  }

  function toggleMyList(movie) {
    const list = readStore(STORAGE_KEYS.myList);
    const exists = list.some((x) => x.slug === movie.slug);
    const next = exists
      ? list.filter((x) => x.slug !== movie.slug)
      : [
          {
            slug: movie.slug,
            name: movie.name,
            original_name: movie.original_name,
            thumb_url_webp: movie.thumb_url_webp,
            thumb_url: movie.thumb_url,
            poster_url_webp: movie.poster_url_webp,
            poster_url: movie.poster_url,
            current_episode: movie.current_episode,
            quality: movie.quality,
            year: movie.year,
          },
          ...list,
        ].slice(0, 100);
    writeStore(STORAGE_KEYS.myList, next);
    schedulePush();
    return !exists;
  }

  function saveHistory(movie, serverName, epSlug, epName) {
    const list = readStore(STORAGE_KEYS.history).filter((x) => x.slug !== movie.slug);
    list.unshift({
      slug: movie.slug,
      name: movie.name,
      original_name: movie.original_name,
      thumb_url_webp: movie.thumb_url_webp,
      thumb_url: movie.thumb_url,
      poster_url_webp: movie.poster_url_webp,
      poster_url: movie.poster_url,
      current_episode: epName === 'FULL' ? 'Đang xem phim' : `Đang xem: Tập ${epName}`,
      quality: movie.quality,
      year: movie.year,
      serverName,
      epSlug,
      epName,
      epKey: normalizeEpKey(epName, epSlug),
      updatedAt: Date.now(),
    });
    writeStore(STORAGE_KEYS.history, list.slice(0, 20));
    schedulePush();
  }

  function getHistoryEntry(slug) {
    return readStore(STORAGE_KEYS.history).find((x) => x.slug === slug);
  }

  function removeFromStore(key, slug) {
    if (key === STORAGE_KEYS.history) {
      const removed = removeBySlug(readStore(STORAGE_KEYS.historyRemoved), slug);
      writeStore(STORAGE_KEYS.historyRemoved, [{ slug, updatedAt: Date.now() }, ...removed].slice(0, 100));
    }
    writeStore(key, removeBySlug(readStore(key), slug));
    schedulePush();
  }

  // Row reveal khi cuộn tới + kéo ngang rail bằng chuột.
  const revealIO =
    typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(
          (entries) => {
            entries.forEach((entry) => {
              if (!entry.isIntersecting) return;
              entry.target.classList.add('is-in');
              revealIO.unobserve(entry.target);
            });
          },
          { rootMargin: '0px 0px -6% 0px' }
        )
      : null;

  function observeReveal(row) {
    row.dataset.reveal = '';
    if (!revealIO) {
      row.classList.add('is-in');
      return;
    }
    revealIO.observe(row);
  }

  function enableDrag(rail) {
    let down = false;
    let moved = false;
    let startX = 0;
    let startLeft = 0;
    rail.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.target.closest('.card-act')) return;
      down = true;
      moved = false;
      startX = e.clientX;
      startLeft = rail.scrollLeft;
      rail.classList.add('is-dragging');
    });
    rail.addEventListener('pointermove', (e) => {
      if (!down) return;
      const dx = e.clientX - startX;
      if (Math.abs(dx) > 4) moved = true;
      rail.scrollLeft = startLeft - dx;
    });
    const stop = () => {
      down = false;
      rail.classList.remove('is-dragging');
    };
    rail.addEventListener('pointerup', stop);
    rail.addEventListener('pointerleave', stop);
    // Kéo xong thì chặn cú click mở phim, nhưng vẫn cho click thường.
    rail.addEventListener(
      'click',
      (e) => {
        if (!moved) return;
        e.preventDefault();
        e.stopPropagation();
        moved = false;
      },
      true
    );
  }

  function createCard(item, { autoPlay = true, index = 0, onRemove = null, removeLabel = 'Xóa phim', historyEntry = null, hideSave = false } = {}) {
    const img = el('img', {
      src: pickCardImg(item),
      alt: item.name || 'Poster phim',
      loading: 'lazy',
      decoding: 'async',
      width: 300,
      height: 450,
    });
    img.addEventListener('error', () => {
      if (img.src !== FALLBACK_IMG) img.src = FALLBACK_IMG;
    });

    const epLabel = historyEntry?.epName ? `Tập ${historyEntry.epName}` : item.current_episode;
    const subParts = [item.year, item.language].filter(Boolean).join(' • ');

    const card = el(
      'a',
      {
        className: 'card',
        href: `#film/${encodeURIComponent(item.slug || '')}`,
        'aria-label': `Xem ${item.name || 'phim'}`,
        onclick: (e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey) return;
          e.preventDefault();
          openFilm(item.slug, { autoPlay });
        },
      },
      el(
        'div',
        { className: 'card-poster' },
        img,
        epLabel ? el('span', { className: 'card-ep' }, epLabel) : null,
        el('span', { className: 'card-play', 'aria-hidden': 'true' }, icon('play', 20))
      ),
      el(
        'div',
        { className: 'card-body' },
        el('p', { className: 'card-title' }, item.name || 'Không rõ tên'),
        el('p', { className: 'card-sub' }, subParts || item.original_name || '')
      )
    );

    const wrap = el('div', { className: 'card-wrap', style: `--i:${Math.min(index, 11)}` }, card);

    if (!hideSave) {
      const title = item.name || 'phim';
      const saveBtn = el('button', { type: 'button', className: 'card-act card-save' });
      const paintSave = (added) => {
        saveBtn.replaceChildren(icon(added ? 'bookmarkFill' : 'bookmark', 15));
        saveBtn.classList.toggle('is-saved', added);
        saveBtn.setAttribute('aria-pressed', String(added));
        saveBtn.setAttribute('aria-label', added ? `Bỏ ${title} khỏi tủ phim` : `Lưu ${title} vào tủ phim`);
        saveBtn.title = added ? 'Bỏ khỏi tủ phim' : 'Lưu vào tủ phim';
      };
      paintSave(isInMyList(item.slug));
      saveBtn.addEventListener('click', () => {
        const added = toggleMyList(item);
        paintSave(added);
        toast(added ? 'Đã thêm vào tủ phim' : 'Đã xóa khỏi tủ phim');
      });
      wrap.append(saveBtn);
    }
    wrap.append(
      el(
        'button',
        { type: 'button', className: 'card-act card-info', 'aria-label': `Chi tiết ${item.name || 'phim'}`, title: 'Chi tiết', onclick: () => openFilm(item.slug, { autoPlay: false }) },
        icon('info', 15)
      )
    );

    if (onRemove) {
      wrap.append(
        el(
          'button',
          {
            type: 'button',
            className: 'card-act card-remove',
            title: removeLabel,
            'aria-label': `${removeLabel}: ${item.name || ''}`.trim(),
            onclick: () => onRemove(item, wrap),
          },
          icon('x', 15)
        )
      );
    }
    return wrap;
  }

  function createRow(title, items, moreHash, { autoPlay = true, onRemove = null, removeLabel, history = false } = {}) {
    if (!items || !items.length) return null;
    const rail = el('div', { className: 'rail' });
    const row = el(
      'section',
      { className: 'row' },
      el(
        'div',
        { className: 'row-head' },
        el('h2', {}, title),
        moreHash ? el('a', { className: 'row-more', href: moreHash }, 'Xem tất cả', icon('chevR', 14)) : null
      ),
      el(
        'div',
        { className: 'rail-wrap' },
        el(
          'button',
          { type: 'button', className: 'rail-btn prev', 'aria-label': 'Cuộn trái', onclick: () => rail.scrollBy({ left: -Math.max(rail.clientWidth * 0.8, 320), behavior: 'smooth' }) },
          icon('chevL', 20)
        ),
        rail,
        el(
          'button',
          { type: 'button', className: 'rail-btn next', 'aria-label': 'Cuộn phải', onclick: () => rail.scrollBy({ left: Math.max(rail.clientWidth * 0.8, 320), behavior: 'smooth' }) },
          icon('chevR', 20)
        )
      )
    );
    items.forEach((it, i) => {
      rail.append(
        createCard(it, {
          autoPlay,
          index: i,
          removeLabel,
          historyEntry: history ? it : null,
          onRemove: onRemove
            ? (item, wrap) => {
                onRemove(item);
                wrap.remove();
                if (!rail.childElementCount) row.remove();
              }
            : null,
        })
      );
    });
    observeReveal(row);
    enableDrag(rail);
    return row;
  }

  function setListBtnContent(btn, added) {
    btn.setAttribute('aria-pressed', String(added));
    btn.replaceChildren(icon(added ? 'bookmarkFill' : 'bookmark', 15), added ? 'Đã lưu' : 'Tủ phim');
  }

  function createHero(movie) {
    const heroImg = pickHeroImg(movie);
    const img = el('img', {
      className: 'hero-img',
      src: heroImg,
      alt: '',
      'aria-hidden': 'true',
      loading: 'eager',
      fetchpriority: 'high',
      decoding: 'async',
    });
    img.addEventListener('error', () => {
      img.hidden = true;
    });

    const media = el('div', { className: 'hero-media' }, img);
    // Ảnh dọc hoặc quá nhỏ không gánh được nền 16:9 → dùng làm nền mờ + poster sắc nét.
    const poster = el('img', {
      className: 'hero-poster',
      src: heroImg,
      alt: '',
      'aria-hidden': 'true',
      decoding: 'async',
    });
    media.append(poster);
    img.addEventListener('load', () => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (w && h && (h > w * 1.15 || w < 900)) media.classList.add('is-portrait');
    });

    const myBtn = el('button', {
      type: 'button',
      className: 'btn btn-ghost',
      onclick: () => setListBtnContent(myBtn, toggleMyList(movie)),
    });
    setListBtnContent(myBtn, isInMyList(movie.slug));

    const genres = extractCategories(movie.category || {}).genres.slice(0, 2);
    const eyebrowText = ['Phim mới', genres.slice(0, 2).join(' · ')].filter(Boolean).join(' · ');

    return el(
      'section',
      { className: 'hero' },
      media,
      el(
        'div',
        { className: 'hero-inner' },
        el(
          'div',
          { className: 'hero-content' },
          el('p', { className: 'eyebrow' }, eyebrowText),
          el('h1', {}, movie.name || ''),
          el(
            'div',
            { className: 'hero-meta' },
            movie.quality ? el('span', { className: 'badge accent' }, movie.quality) : null,
            movie.year ? el('span', { className: 'badge' }, movie.year) : null,
            movie.current_episode ? el('span', { className: 'badge live' }, movie.current_episode) : null,
            movie.time ? el('span', {}, movie.time) : null,
            movie.language ? el('span', {}, movie.language) : null
          ),
          movie.description ? el('p', { className: 'hero-desc' }, movie.description) : null,
          el(
            'div',
            { className: 'hero-actions' },
            el('button', { type: 'button', className: 'btn btn-primary', onclick: () => openFilm(movie.slug, { autoPlay: true }) }, icon('play', 15), 'Xem ngay'),
            el('button', { type: 'button', className: 'btn btn-ghost', onclick: () => openFilm(movie.slug, { autoPlay: false }) }, icon('info', 15), 'Chi tiết'),
            myBtn
          )
        )
      )
    );
  }

  function renderSkeleton(isHome) {
    appEl.replaceChildren();
    if (isHome) {
      appEl.append(
        el('div', { className: 'hero skeleton' }),
        el(
          'div',
          { className: 'rows' },
          el('div', { className: 'skeleton', style: 'height:210px;margin:0 var(--pad-x) var(--s5)' }),
          el('div', { className: 'skeleton', style: 'height:210px;margin:0 var(--pad-x)' })
        )
      );
      return;
    }
    const cards = Array.from({ length: 10 }, () => el('div', { className: 'skeleton skeleton-card' }));
    appEl.append(
      el(
        'section',
        { className: 'grid-page' },
        el('div', { className: 'skeleton skeleton-line', style: 'width:180px;margin-bottom:var(--s4)' }),
        el('div', { className: 'movie-grid' }, ...cards)
      )
    );
  }

  async function renderHome() {
    navEl.classList.add('over-hero');
    renderSkeleton(true);

    const results = await Promise.allSettled(HOME_ROWS.map((r) => fetchJson(buildListUrl(r.path, 1))));
    const firstOk = results[0]?.status === 'fulfilled' ? results[0].value.items || [] : [];
    const featured = firstOk.find((m) => safeUrl(m.poster_url_webp) || safeUrl(m.poster_url)) || firstOk[0];

    appEl.replaceChildren();
    if (featured) appEl.append(createHero(featured));

    const rowsWrap = el('div', { className: 'rows' });
    const history = readStore(STORAGE_KEYS.history);
    if (history.length) {
      rowsWrap.append(
        createRow('Tiếp tục xem', history, null, {
          autoPlay: true,
          history: true,
          removeLabel: 'Xóa khỏi lịch sử xem',
          onRemove: (item) => removeFromStore(STORAGE_KEYS.history, item.slug),
        })
      );
    }

    let failed = 0;
    results.forEach((res, idx) => {
      if (res.status !== 'fulfilled') {
        failed += 1;
        return;
      }
      const items = res.value?.items || [];
      const row = createRow(HOME_ROWS[idx].title, items, `#list/${HOME_ROWS[idx].path}/1`);
      if (row) rowsWrap.append(row);
    });

    if (!rowsWrap.childElementCount) {
      rowsWrap.append(
        el(
          'div',
          { className: 'state' },
          el('span', { className: 'state-icon' }, icon('reload', 20)),
          el('strong', {}, 'Không tải được dữ liệu'),
          el('span', {}, 'Nguồn phim.nguonc.com không phản hồi.'),
          el(
            'button',
            { type: 'button', className: 'btn btn-primary', onclick: () => { cache.clear(); handleRoute(); } },
            'Thử lại'
          )
        )
      );
    } else if (failed) {
      toast(`${failed} hàng phim không tải được từ nguồn`);
    }
    appEl.append(rowsWrap);
  }

  async function fetchGridPage(makeUrl, page) {
    const { apiPage, offset } = pageOffset(page);
    const first = await fetchJson(makeUrl(apiPage));
    const apiTotal = first?.paginate?.total_page || 1;
    let items = Array.isArray(first?.items) ? first.items.slice() : [];
    if (apiPage < apiTotal) {
      const next = await fetchJson(makeUrl(apiPage + 1));
      items = items.concat(Array.isArray(next?.items) ? next.items : []);
    }
    const totalItems = first?.paginate?.total_items || items.length;
    return {
      cat: first?.cat,
      items: items.slice(offset, offset + UI_PAGE_SIZE),
      paginate: {
        current_page: Math.max(1, parseInt(page, 10) || 1),
        total_page: Math.max(1, Math.ceil(totalItems / UI_PAGE_SIZE)),
        total_items: totalItems,
      },
    };
  }

  async function renderGrid({ title, makeUrl, page, makePageHash, eyebrow = 'Thư viện' }) {
    navEl.classList.remove('over-hero');
    renderSkeleton(false);

    try {
      const data = await fetchGridPage(makeUrl, page || 1);
      const items = data.items || [];
      const pg = data.paginate || { current_page: 1, total_page: 1, total_items: items.length };
      const resolvedTitle = title || data.cat?.name || 'Danh sách phim';

      appEl.replaceChildren();
      const pageEl = el(
        'section',
        { className: 'grid-page' },
        el(
          'div',
          { className: 'grid-head' },
          el(
            'div',
            { className: 'grid-title' },
            el('p', { className: 'eyebrow' }, eyebrow),
            el('h1', {}, resolvedTitle)
          ),
          el('span', { className: 'grid-count' }, `${(pg.total_items || items.length).toLocaleString('vi-VN')} phim`)
        )
      );

      if (!items.length) {
        pageEl.append(el('div', { className: 'empty-state' }, 'Không tìm thấy phim phù hợp.'));
      } else {
        pageEl.append(el('div', { className: 'movie-grid' }, ...items.map((it, i) => createCard(it, { index: i }))));
        if (pg.total_page > 1) {
          const go = (p) => {
            if (p < 1 || p > pg.total_page || p === pg.current_page) return;
            scrollTopNext = true;
            location.hash = makePageHash(p);
          };
          const jump = el('input', {
            type: 'number',
            className: 'pager-input',
            min: 1,
            max: pg.total_page,
            inputmode: 'numeric',
            'aria-label': `Tới trang (1 đến ${pg.total_page})`,
            placeholder: String(pg.current_page),
            onkeydown: (e) => {
              if (e.key === 'Enter') jumpGo();
            },
          });
          const jumpGo = () => {
            const p = Number(jump.value);
            if (p) go(Math.min(Math.max(Math.round(p), 1), pg.total_page));
          };

          pageEl.append(
            el(
              'nav',
              { className: 'pager', 'aria-label': 'Phân trang' },
              el(
                'button',
                { type: 'button', disabled: pg.current_page <= 1, onclick: () => go(pg.current_page - 1) },
                icon('chevL', 16),
                el('span', { className: 'pager-text' }, 'Trước')
              ),
              ...pageItems(pg.current_page, pg.total_page).map((n) =>
                n === '…'
                  ? el('span', { className: 'pager-gap', 'aria-hidden': 'true' }, '…')
                  : el(
                      'button',
                      {
                        type: 'button',
                        className: 'pager-num',
                        'aria-current': n === pg.current_page ? 'page' : null,
                        onclick: () => go(n),
                      },
                      String(n)
                    )
              ),
              el(
                'button',
                { type: 'button', disabled: pg.current_page >= pg.total_page, onclick: () => go(pg.current_page + 1) },
                el('span', { className: 'pager-text' }, 'Sau'),
                icon('chevR', 16)
              ),
              el(
                'div',
                { className: 'pager-jump' },
                el('span', {}, 'Tới trang'),
                jump,
                el('button', { type: 'button', onclick: jumpGo }, 'Đi')
              )
            )
          );
        }
      }
      appEl.append(pageEl);
    } catch (err) {
      appEl.replaceChildren(
        el(
          'section',
          { className: 'grid-page' },
          el(
            'div',
            { className: 'state' },
            el('span', { className: 'state-icon' }, icon('reload', 20)),
            el('strong', {}, 'Lỗi tải danh sách'),
            el('span', {}, err.message),
            el('button', { type: 'button', className: 'btn btn-primary', onclick: () => { cache.clear(); handleRoute(); } }, 'Thử lại')
          )
        )
      );
    }
  }

  function renderMyList() {
    navEl.classList.remove('over-hero');
    const items = readStore(STORAGE_KEYS.myList);
    appEl.replaceChildren(
      el(
        'section',
        { className: 'grid-page' },
        el(
          'div',
          { className: 'grid-head' },
          el(
            'div',
            { className: 'grid-title' },
            el('p', { className: 'eyebrow' }, 'Bộ sưu tập'),
            el('h1', {}, 'Tủ phim')
          ),
          el('span', { className: 'grid-count' }, `${items.length} phim`)
        ),
        items.length
          ? el(
              'div',
              { className: 'movie-grid' },
              ...items.map((it, i) =>
                createCard(it, {
                  index: i,
                  hideSave: true,
                  removeLabel: 'Xóa khỏi tủ phim',
                  onRemove: (item) => {
                    removeFromStore(STORAGE_KEYS.myList, item.slug);
                    renderMyList();
                  },
                })
              )
            )
          : el(
              'div',
              { className: 'state' },
              el('span', { className: 'state-icon' }, icon('bookmark', 20)),
              el('strong', {}, 'Tủ phim đang trống'),
              el('span', {}, 'Bấm biểu tượng lưu trên poster hoặc trong trang phim để lưu lại xem sau.'),
              el('a', { className: 'btn btn-primary', href: '#list/danh-sach/phim-le' }, 'Khám phá phim')
            )
      )
    );
  }

  async function renderLeaderboard() {
    navEl.classList.remove('over-hero');
    const list = el('div', { className: 'lb-list' }, el('div', { className: 'lb-row' }, el('span', { className: 'lb-points' }, 'Đang tải…')));
    appEl.replaceChildren(
      el(
        'section',
        { className: 'grid-page' },
        el(
          'div',
          { className: 'grid-head' },
          el('div', { className: 'grid-title' }, el('p', { className: 'eyebrow' }, 'Cộng đồng'), el('h1', {}, 'Bảng xếp hạng')),
          el('span', { className: 'grid-count' }, 'Top 50')
        ),
        list,
        el('p', { className: 'lb-hint' }, 'Mỗi lượt phát phim được +1 điểm, tối đa 10 điểm/ngày. Xếp hạng theo tổng điểm.')
      )
    );
    const makeRow = (item, isMe = false) => {
      const node = el(
        'div',
        { className: 'lb-row' },
        el('span', { className: 'lb-rank' }, `#${item.rank}`),
        el(
          'span',
          { className: 'lb-user' },
          el('span', { className: 'lb-name' }, item.username),
          rankBadge(rankOf(item.points), true),
          isMe ? el('span', { className: 'lb-tag' }, 'Bạn') : null
        ),
        el('span', { className: 'lb-points' }, `${item.points} điểm`)
      );
      if (isMe) node.classList.add('lb-me');
      return node;
    };
    try {
      const { leaders, me } = await apiFetch('/api/leaderboard');
      const mine = authUser?.username;
      const rows = leaders.map((item) => makeRow(item, item.username === mine));
      if (me && mine && me.points > 0 && !leaders.some((l) => l.username === mine)) {
        rows.push(makeRow({ ...me, username: mine }, true));
      }
      list.replaceChildren(
        ...(rows.length
          ? rows
          : [
              el(
                'div',
                { className: 'state' },
                el('span', { className: 'state-icon' }, icon('check', 20)),
                el('strong', {}, 'Bảng xếp hạng đang trống'),
                el('span', {}, authUser ? 'Phát phim để tích điểm và lên hạng đầu tiên.' : 'Đăng nhập và phát phim để tích điểm.')
              ),
            ])
      );
    } catch (err) {
      list.replaceChildren(
        el(
          'div',
          { className: 'state' },
          el('span', { className: 'state-icon' }, icon('reload', 20)),
          el('strong', {}, 'Không tải được bảng xếp hạng'),
          el('span', {}, err.message),
          el('button', { type: 'button', className: 'btn btn-primary', onclick: () => renderLeaderboard() }, 'Thử lại')
        )
      );
    }
  }

  async function openFilm(slug, { autoPlay = false, pushHash = true } = {}) {
    if (!slug) return;
    if (pushHash && location.hash !== `#film/${encodeURIComponent(slug)}`) {
      if (!location.hash.startsWith('#film/')) lastNonFilmHash = location.hash || '#home';
      // Ghi vị trí cuộn vào entry hiện tại để history.back() trả đúng chỗ.
      history.replaceState({ scrollY: window.scrollY }, '', location.href);
      history.pushState(null, '', `#film/${encodeURIComponent(slug)}`);
      lastRenderedHash = location.hash;
    }
    navEl.classList.remove('over-hero');
    if (prevView !== 'film') savedScrollY = window.scrollY;
    prevView = 'film';
    window.scrollTo({ top: 0 });

    appEl.replaceChildren(
      el(
        'section',
        { className: 'film-page' },
        el('div', { className: 'player-stage skeleton' }),
        el(
          'div',
          { className: 'modal-info' },
          el('div', { className: 'skeleton skeleton-line', style: 'width:60%;height:24px;margin-bottom:var(--s3)' }),
          el('div', { className: 'skeleton skeleton-line', style: 'width:35%' })
        )
      )
    );

    try {
      const { movie } = await fetchJson(buildFilmUrl(slug));
      if (!movie) throw new Error('Không tìm thấy phim');
      track('view', movie.slug || slug);
      renderModalContent(movie, autoPlay);
    } catch (err) {
      track('view', slug, false);
      appEl.replaceChildren(
        el(
          'section',
          { className: 'film-page' },
          el(
            'div',
            { className: 'state' },
            el('span', { className: 'state-icon' }, icon('reload', 20)),
            el('strong', {}, 'Không tải được phim'),
            el('span', {}, err.message),
            el('button', { type: 'button', className: 'btn btn-primary', onclick: () => { cache.clear(); openFilm(slug, { autoPlay, pushHash: false }); } }, 'Thử lại'),
            el('a', { className: 'btn btn-ghost', href: lastNonFilmHash || '#home' }, 'Quay lại')
          )
        )
      );
    }
  }

  async function resolveKkMovie(movie) {
    const urls = [];
    if (movie.tmdb?.id && movie.tmdb?.type) urls.push(buildKkTmdbUrl(movie.tmdb.type, movie.tmdb.id));
    if (movie.slug) urls.push(buildKkFilmUrl(movie.slug));
    for (const url of urls) {
      try {
        const data = await fetchJson(url);
        if (data?.movie && isSameMovie(data.movie, movie)) return data;
      } catch {
        // Try the next lookup strategy.
      }
    }
    if (!movie.name) return null;
    try {
      const search = await fetchJson(buildKkSearchUrl(movie.name));
      for (const item of (search?.data?.items || []).slice(0, 3)) {
        if (!item?.slug) continue;
        try {
          const data = await fetchJson(buildKkFilmUrl(item.slug));
          if (data?.movie && isSameMovie(data.movie, movie)) return data;
        } catch {
          // Ignore candidate failures.
        }
      }
    } catch {
      // No KKPhim match available.
    }
    return null;
  }

  function renderModalContent(movie, autoPlay) {
    const servers = Array.isArray(movie.episodes) ? movie.episodes.filter((s) => s.items?.length) : [];
    const epKey = (ep) => normalizeEpKey(ep?.name, ep?.slug);
    const saved = getHistoryEntry(movie.slug);
    let serverIdx = 0;
    let currentEp = null;

    if (saved) {
      const savedName = saved.serverName || servers[saved.serverIdx]?.server_name;
      const byName = servers.findIndex((s) => s.server_name === savedName);
      serverIdx = byName >= 0 ? byName : servers[saved.serverIdx] ? saved.serverIdx : 0;
    }
    if (servers.length) {
      const items = servers[serverIdx].items;
      currentEp =
        (saved &&
          (items.find((e) => epKey(e) === (saved.epKey || normalizeEpKey(saved.epName, saved.epSlug))) ||
            items.find((e) => e.slug === saved.epSlug))) ||
        items[0];
    }

    const stage = el('div', { className: 'player-stage' });
    const playerNote = el('p', { className: 'player-note', hidden: true, 'aria-live': 'polite' });
    const sourceBar = el('div', { className: 'source-bar', role: 'group', 'aria-label': 'Chọn nguồn phim' });
    const serverBar = el('div', { className: 'server-bar' });
    const epGrid = el('div', { className: 'ep-grid' });
    const epJump = el('div', { className: 'ep-jump' });
    let loadTimer = null;
    let autoKk = false;
    let noteTimer = null;
    let kkServers = [];
    let kkState = 'idle';
    const isKkServer = (srv) => Boolean(srv?.server_name?.startsWith('KKPhim'));
    const sourceOf = (idx) => (isKkServer(servers[idx]) ? 'kk' : 'nguonc');
    const kkActive = () => isKkServer(servers[serverIdx]);
    const epLabel = (ep) => (ep?.name === 'FULL' ? 'bản FULL' : `Tập ${ep?.name}`);

    function showNote(text) {
      clearTimeout(noteTimer);
      playerNote.textContent = text;
      playerNote.hidden = false;
      noteTimer = setTimeout(() => {
        playerNote.hidden = true;
      }, 9000);
    }

    function hideNote() {
      clearTimeout(noteTimer);
      playerNote.hidden = true;
    }

    function switchTo(idx) {
      const target = servers[idx];
      if (!target || idx === serverIdx) return null;
      const from = servers[serverIdx];
      const fromLabel = epLabel(currentEp);
      const mapped = pickMappedEpisode(target.items, epKey(currentEp));
      if (!mapped.ep) return null;
      serverIdx = idx;
      playEpisode(mapped.ep);
      if (!mapped.exact) {
        showNote(
          `${target.server_name} có ${target.items.length} tập, không khớp ${fromLabel} (nguồn ${from.server_name} có ${from.items.length} tập) — đã chuyển tới ${epLabel(mapped.ep)}.`
        );
      }
      return mapped;
    }

    function syncFallbackBtn(btn) {
      if (!btn) return;
      btn.hidden = !(kkState === 'ready' && !kkActive());
    }

    function tryAutoKk() {
      if (kkActive()) return;
      if (kkState === 'ready') playKk(currentEp);
      else if (kkState === 'loading') autoKk = true;
    }

    function playKk(ep) {
      selectSource('kk');
    }

    function selectSource(kind) {
      if (kind === 'kk' && kkState !== 'ready') return;
      const targetIdx = servers.findIndex((s) => isKkServer(s) === (kind === 'kk'));
      if (targetIdx < 0) return;
      writeSourcePref(kind);
      if (targetIdx === serverIdx) {
        renderControls();
        return;
      }
      switchTo(targetIdx);
      renderControls();
    }

    async function loadKkFallback() {
      if (kkState !== 'idle') return kkState;
      kkState = 'loading';
      renderControls();
      const data = await resolveKkMovie(movie);
      if (!data) {
        kkState = 'none';
      } else {
        kkServers = normalizeKkEpisodes(data.episodes);
        kkServers.forEach((srv) => servers.push(srv));
        kkState = kkServers.length ? 'ready' : 'none';
        syncFallbackBtn(stage.querySelector('.js-kk-fallback'));
        const wantKk = autoKk || readSourcePref() === 'kk' || Boolean(saved?.serverName?.startsWith('KKPhim'));
        const kkIdx = servers.findIndex(isKkServer);
        if (kkState === 'ready' && wantKk && kkIdx >= 0 && !kkActive()) {
          const fromLabel = epLabel(currentEp);
          const mapped = pickMappedEpisode(servers[kkIdx].items, epKey(currentEp));
          serverIdx = kkIdx;
          if (mapped.ep) {
            if (stage.querySelector('iframe')) {
              playEpisode(mapped.ep);
              if (!mapped.exact) {
                showNote(`KKPhim có ${servers[kkIdx].items.length} tập, không khớp ${fromLabel} — đã chuyển tới ${epLabel(mapped.ep)}.`);
              }
            } else {
              currentEp = mapped.ep;
            }
          }
        }
      }
      renderControls();
      return kkState;
    }

    function playEpisode(ep) {
      if (!ep) return;
      clearTimeout(loadTimer);
      autoKk = false;
      hideNote();
      currentEp = ep;
      const embedUrl = safeUrl(ep.embed, { httpsOnly: true });
      stage.replaceChildren();
      if (!embedUrl) {
        stage.append(el('div', { className: 'empty-state' }, 'Link phát không hợp lệ hoặc không hỗ trợ HTTPS.'));
      } else {
        track('play', movie.slug);
        creditPlay();
        const statusText = el('span', { className: 'player-overlay-text' }, 'Đang tải trình phát embed…');
        const fallbackBtn = el(
          'button',
          { type: 'button', className: 'pill js-kk-fallback', onclick: () => playKk(currentEp) },
          'Chuyển KKPhim'
        );
        syncFallbackBtn(fallbackBtn);
        const overlay = el(
          'div',
          { className: 'player-overlay' },
          el('span', { className: 'spinner', 'aria-hidden': 'true' }),
          statusText,
          el(
            'div',
            { className: 'player-overlay-actions' },
            fallbackBtn,
            el('button', { type: 'button', className: 'pill', onclick: () => playEpisode(ep) }, icon('reload', 14), 'Thử tải lại'),
            el('a', { className: 'pill active', href: embedUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Mở tab mới', icon('ext', 14))
          )
        );
        // ponytail: embeds streamc.xyz player with origin referrer to match phim.nguonc.com; switch to hls.js if API exposes m3u8.
        const frame = el('iframe', {
          src: embedUrl,
          title: `${movie.name} - Tập ${ep.name}`,
          allowfullscreen: true,
          webkitallowfullscreen: true,
          allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen',
          referrerpolicy: 'origin',
        });
        frame.addEventListener('load', () => {
          clearTimeout(loadTimer);
          overlay.remove();
        });
        // ponytail: cross-origin iframes fire `load` even for network error pages, so probe the embed host; abort at 2s = fallback.
        if (!isKkServer(servers[serverIdx])) {
          fetch(embedUrl, { mode: 'no-cors', signal: AbortSignal.timeout?.(2000) }).catch(() => {
            track('fail', hostOf(embedUrl), false);
            if (frame.isConnected) tryAutoKk();
          });
        }
        loadTimer = setTimeout(() => {
          statusText.replaceChildren(
            el('strong', {}, 'Trình phát tải lâu'),
            el(
              'span',
              {},
              kkState === 'ready'
                ? 'Nguồn NguonC có thể đang bị chặn. Bấm "Chuyển KKPhim" để xem bằng nguồn dự phòng, hoặc mở tab mới để kiểm tra trực tiếp.'
                : kkState === 'loading'
                  ? 'Đang tự tìm nguồn dự phòng KKPhim…'
                  : 'Nguồn phát có thể đang bị chặn theo nhà mạng hoặc tạm lỗi. Hãy thử tải lại, đổi DNS sang 1.1.1.1 / 8.8.8.8, bật VPN, hoặc mở tab mới.'
            )
          );
        }, 9000);
        stage.append(frame, overlay);
        saveHistory(movie, servers[serverIdx].server_name, ep.slug, ep.name);
      }
      renderControls();
    }

    function showBackdrop() {
      const backdrop = el('div', { className: 'player-backdrop' });
      const bg = pickHeroImg(movie);
      if (bg) backdrop.style.backgroundImage = `url("${bg.replace(/"/g, '%22')}")`;
      backdrop.append(
        servers.length
          ? el(
              'button',
              { type: 'button', className: 'btn btn-primary', onclick: () => playEpisode(currentEp) },
              icon('play', 15),
              saved ? `Tiếp tục Tập ${saved.epName}` : `Phát ${currentEp?.name === 'FULL' ? 'Phim' : `Tập ${currentEp?.name}`}`
            )
          : el('span', { className: 'badge' }, 'Chưa có tập phát')
      );
      stage.replaceChildren(backdrop);
    }

    function renderControls() {
      serverBar.replaceChildren();
      epGrid.replaceChildren();
      if (!servers.length) return;

      const curSource = sourceOf(serverIdx);
      sourceBar.replaceChildren(
        ...[
          el('span', { className: 'source-label' }, 'Nguồn phim'),
          el(
            'button',
            {
              type: 'button',
              className: `source-btn${curSource === 'nguonc' ? ' active' : ''}`,
              'aria-pressed': String(curSource === 'nguonc'),
              onclick: () => selectSource('nguonc'),
            },
            'NguonC'
          ),
          el(
            'button',
            {
              type: 'button',
              className: `source-btn${curSource === 'kk' ? ' active' : ''}`,
              'aria-pressed': String(curSource === 'kk'),
              disabled: kkState !== 'ready',
              title: kkState === 'none' ? 'Không tìm thấy phim này trên KKPhim' : undefined,
              onclick: () => selectSource('kk'),
            },
            kkState === 'loading' ? 'KKPhim…' : 'KKPhim'
          ),
          kkState === 'none' ? el('span', { className: 'source-hint' }, 'phim này chưa có trên KKPhim') : null,
        ].filter(Boolean)
      );

      servers.forEach((srv, idx) => {
        if (isKkServer(srv) !== (curSource === 'kk')) return;
        serverBar.append(
          el(
            'button',
            {
              type: 'button',
              className: `pill${idx === serverIdx ? ' active' : ''}`,
              onclick: () => switchTo(idx),
            },
            srv.server_name || `Server ${idx + 1}`
          )
        );
      });

      const eps = servers[serverIdx].items;
      const curKey = epKey(currentEp);
      const curIdx = eps.findIndex((e) => epKey(e) === curKey);
      const curEmbed = safeUrl(currentEp?.embed, { httpsOnly: true });
      serverBar.append(
        el(
          'div',
          { className: 'ep-nav' },
          eps.length > 1
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'pill',
                  disabled: curIdx <= 0,
                  onclick: () => playEpisode(eps[curIdx - 1]),
                },
                icon('chevL', 14),
                'Tập trước'
              )
            : null,
          eps.length > 1
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'pill',
                  disabled: curIdx < 0 || curIdx >= eps.length - 1,
                  onclick: () => playEpisode(eps[curIdx + 1]),
                },
                'Tập sau',
                icon('chevR', 14)
              )
            : null,
          currentEp ? el('button', { type: 'button', className: 'pill', onclick: () => playEpisode(currentEp) }, icon('reload', 14), 'Tải lại') : null,
          curEmbed ? el('a', { className: 'pill', href: curEmbed, target: '_blank', rel: 'noopener noreferrer' }, 'Tab mới', icon('ext', 14)) : null
        )
      );

      eps.forEach((ep) => {
        epGrid.append(
          el(
            'button',
            {
              type: 'button',
              className: `ep-btn${epKey(ep) === curKey ? ' active' : ''}`,
              onclick: () => playEpisode(ep),
            },
            ep.name === 'FULL' ? 'FULL' : `Tập ${ep.name}`
          )
        );
      });

      epJump.replaceChildren();
      if (eps.length > 20) {
        const input = el('input', {
          type: 'number',
          min: 1,
          max: eps.length,
          inputmode: 'numeric',
          'aria-label': `Nhảy tới tập (1 đến ${eps.length})`,
          placeholder: `1–${eps.length}`,
          onkeydown: (ev) => {
            if (ev.key === 'Enter') go();
          },
        });
        const go = () => {
          const ep = eps.find((x) => epKey(x) === normalizeEpKey(input.value));
          if (ep) playEpisode(ep);
          else input.value = '';
        };
        epJump.append(el('span', {}, 'Tới tập'), input, el('button', { type: 'button', className: 'pill', onclick: go }, 'Đi'));
      }
    }

    function stepEpisode(dir) {
      const eps = servers[serverIdx]?.items || [];
      if (eps.length < 2) return;
      const idx = eps.findIndex((e) => epKey(e) === epKey(currentEp));
      const target = eps[idx + dir];
      if (target) playEpisode(target);
    }

    const cats = extractCategories(movie.category);
    const myBtn = el('button', {
      type: 'button',
      className: 'btn btn-ghost',
      onclick: () => setListBtnContent(myBtn, toggleMyList(movie)),
    });
    setListBtnContent(myBtn, isInMyList(movie.slug));

    const makeTagLinks = (names, prefix) =>
      names.map((n) =>
        el(
          'a',
          {
            className: 'tag-link',
            href: `#list/${prefix}/${slugifyVi(n)}/1`,
          },
          n
        )
      );

    const extLinks = [];
    if (safeUrl(movie.imdb?.url, { httpsOnly: true })) {
      extLinks.push(el('a', { className: 'tag-link', href: safeUrl(movie.imdb.url, { httpsOnly: true }), target: '_blank', rel: 'noopener noreferrer' }, 'IMDb'));
    }
    if (safeUrl(movie.tmdb?.url, { httpsOnly: true })) {
      extLinks.push(el('a', { className: 'tag-link', href: safeUrl(movie.tmdb.url, { httpsOnly: true }), target: '_blank', rel: 'noopener noreferrer' }, 'TMDB'));
    }

    appEl.replaceChildren(
      el(
        'section',
        { className: 'film-page' },
        el('a', { className: 'film-back', href: lastNonFilmHash || '#home' }, icon('chevL', 14), 'Quay lại'),
        el(
          'div',
          { className: 'film-grid' },
          el(
            'div',
            { className: 'film-main' },
            stage,
            el(
              'div',
              { className: 'modal-info' },
              el(
                'div',
                { className: 'modal-header' },
                el(
                  'div',
                  {},
                  el('h1', { className: 'modal-title' }, movie.name || ''),
                  movie.original_name ? el('p', { className: 'modal-orig' }, movie.original_name) : null
                ),
                myBtn
              ),
              el(
                'div',
                { className: 'modal-meta' },
                movie.quality ? el('span', { className: 'badge accent' }, movie.quality) : null,
                movie.year ? el('span', { className: 'badge' }, movie.year) : null,
                movie.current_episode ? el('span', { className: 'badge live' }, movie.current_episode) : null,
                movie.time ? el('span', {}, movie.time) : null,
                movie.language ? el('span', {}, movie.language) : null,
                ...extLinks
              ),
              movie.description ? el('p', { className: 'modal-desc' }, movie.description) : null,
              el(
                'div',
                { className: 'detail-grid' },
                cats.genres.length ? el('div', {}, el('strong', {}, 'Thể loại: '), ...makeTagLinks(cats.genres, 'the-loai')) : null,
                cats.countries.length ? el('div', {}, el('strong', {}, 'Quốc gia: '), ...makeTagLinks(cats.countries, 'quoc-gia')) : null,
                movie.director ? el('div', {}, el('strong', {}, 'Đạo diễn: '), movie.director) : null,
                movie.casts ? el('div', {}, el('strong', {}, 'Diễn viên: '), movie.casts) : null
              )
            )
          ),
          el(
            'aside',
            { className: 'film-side', 'aria-label': 'Nguồn phát và danh sách tập' },
            playerNote,
            sourceBar,
            serverBar,
            epGrid,
            epJump
          )
        )
      )
    );

    filmControls = {
      step: stepEpisode,
      fullscreen: () => stage.requestFullscreen?.().catch(() => {}),
    };
    renderControls();
    if (autoPlay && currentEp) playEpisode(currentEp);
    else showBackdrop();
    loadKkFallback();
  }

  function syncNavActive(route) {
    document.querySelectorAll('.nav-links a').forEach((a) => {
      const target = a.dataset.route;
      const isMatch =
        (route.view === 'home' && target === 'home') ||
        (route.view === 'mylist' && target === 'mylist') ||
        (route.view === 'leaderboard' && target === 'leaderboard') ||
        (route.view === 'list' && target === `list/${route.path}`);
      a.classList.toggle('active', isMatch);
    });
    tabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === route.view));
    filterBar.hidden = !(route.view === 'list' || route.view === 'search');
    if (route.view === 'search') navEl.classList.add('search-open');
    filterSelects.forEach((sel) => {
      sel.value = route.view === 'list' && [...sel.options].some((o) => o.value === route.path) ? route.path : '';
    });
  }

  // Route change: move focus to the new page heading instead of re-announcing #app.
  function focusHeading() {
    const heading = appEl.querySelector('h1');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  async function handleRoute() {
    const route = parseRoute(location.hash);
    lastRenderedHash = location.hash;
    syncNavActive(route);
    if (route.view !== 'film') filmControls = null;

    const cameFromFilm = prevView === 'film';
    if (route.view === 'film' && !cameFromFilm) savedScrollY = window.scrollY;
    prevView = route.view;

    const render = async () => {
      try {
        if (route.view === 'film') {
          openFilm(route.slug, { autoPlay: true, pushHash: false });
          return;
        }

        lastNonFilmHash = location.hash || '#home';

        if (route.view === 'home') {
          await renderHome();
        } else if (route.view === 'mylist') {
          renderMyList();
        } else if (route.view === 'leaderboard') {
          await renderLeaderboard();
        } else if (route.view === 'search') {
          searchInput.value = route.keyword;
          searchClear.hidden = !route.keyword;
          if (!route.keyword.trim()) {
            location.hash = '#home';
            return;
          }
          await renderGrid({
            title: `Kết quả cho "${route.keyword}"`,
            eyebrow: 'Tìm kiếm',
            makeUrl: (p) => buildSearchUrl(route.keyword, p),
            page: route.page,
            makePageHash: (p) => `#search/${encodeURIComponent(route.keyword)}/${p}`,
          });
        } else if (route.view === 'list') {
          const known = HOME_ROWS.find((r) => r.path === route.path);
          await renderGrid({
            title: known?.title || '',
            makeUrl: (p) => buildListUrl(route.path, p),
            page: route.page,
            makePageHash: (p) => `#list/${route.path}/${p}`,
          });
        }
      } finally {
        focusHeading();
      }
    };

    document.documentElement.classList.add('is-loading');
    appEl.setAttribute('aria-busy', 'true');
    try {
      await render();
      // Fade nhẹ nội dung mới; không dùng View Transitions vì nó khoá input khi chờ fetch.
      appEl.classList.remove('is-enter');
      void appEl.offsetWidth;
      appEl.classList.add('is-enter');
    } finally {
      document.documentElement.classList.remove('is-loading');
      appEl.removeAttribute('aria-busy');
    }

    if (route.view !== 'film' && cameFromFilm) {
      scrollTopNext = false;
      const target = Number(history.state?.scrollY) || savedScrollY;
      if (target > 0) window.scrollTo({ top: target });
    } else if (scrollTopNext) {
      scrollTopNext = false;
      // instant: ảnh trong grid load xong sẽ hủy smooth scroll giữa đường.
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }

  // Search: overlay trên mobile, live debounce, không rác history khi đang gõ.
  const openSearch = () => {
    navEl.classList.add('search-open');
    searchToggle?.setAttribute('aria-expanded', 'true');
    searchInput.focus();
  };
  const closeSearch = () => {
    navEl.classList.remove('search-open');
    searchToggle?.setAttribute('aria-expanded', 'false');
  };
  searchToggle?.addEventListener('click', () => {
    if (navEl.classList.contains('search-open')) closeSearch();
    else openSearch();
  });
  tabSearch?.addEventListener('click', openSearch);
  searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(searchTimer);
    const kw = searchInput.value.trim();
    location.hash = kw ? `#search/${encodeURIComponent(kw)}/1` : '#home';
  });
  searchClear.addEventListener('click', () => {
    searchInput.value = '';
    searchClear.hidden = true;
    searchInput.focus();
  });
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchClear.hidden = !searchInput.value;
    const kw = searchInput.value.trim();
    if (kw.length < 2) return;
    searchTimer = setTimeout(() => {
      const next = `#search/${encodeURIComponent(kw)}/1`;
      if (location.hash.startsWith('#search/')) {
        history.replaceState(null, '', next);
        handleRoute();
      } else {
        location.hash = next;
      }
    }, 300);
  });

  // Filter dropdowns.
  filterSelects.forEach((sel) => {
    sel.addEventListener('change', () => {
      if (sel.value) location.hash = `#list/${sel.value}/1`;
    });
  });

  // Navbar solid background on scroll.
  const onScroll = () => navEl.classList.toggle('scrolled', window.scrollY > 24);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  window.addEventListener('offline', () => toast('Mất kết nối mạng. Kiểm tra lại đường truyền.'));
  window.addEventListener('online', () => toast('Đã có kết nối lại.'));

  // Phím tắt: / tìm, Esc đóng, ←/→ đổi tập, f toàn màn hình (chỉ trang phim).
  document.addEventListener('keydown', (e) => {
    const active = document.activeElement;
    const typing =
      active &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable);
    if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      openSearch();
      return;
    }
    if (e.key === 'Escape' && navEl.classList.contains('search-open')) {
      closeSearch();
      return;
    }
    if (typing || !filmControls) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      filmControls.step(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      filmControls.step(1);
    } else if (e.key === 'f' || e.key === 'F') {
      filmControls.fullscreen();
    }
  });

  // Auth: đăng nhập/đăng ký + đồng bộ dữ liệu phim qua Cloudflare D1.
  authBtn.addEventListener('click', openAuthDialog);
  document.getElementById('authClose').addEventListener('click', () => authDialog.close());
  authDialog.addEventListener('click', (e) => {
    if (e.target === authDialog) authDialog.close();
  });
  authDialog.addEventListener('close', () => authBtn.focus());
  authSwitch.addEventListener('click', () => setAuthMode(authMode === 'login' ? 'register' : 'login'));
  authForgot.addEventListener('click', () => {
    if (!authUser) setAuthMode(authMode === 'reset' ? 'login' : 'reset');
  });

  authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    authError.hidden = true;
    authError.classList.remove('ok');
    authSubmit.disabled = true;
    try {
      if (authMode === 'reset') {
        await apiFetch('/api/password-request', { method: 'POST', body: { username: authName.value.trim() } });
        authError.textContent = 'Đã gửi yêu cầu. Quản trị viên sẽ đặt lại mật khẩu cho bạn.';
        authError.classList.add('ok');
        authError.hidden = false;
        return;
      }
      const { user } = await apiFetch(authMode === 'register' ? '/api/register' : '/api/login', {
        method: 'POST',
        body: { username: authName.value.trim(), password: authPassword.value },
      });
      authUser = user;
      if (user.admin) {
        location.replace('/admin');
        return;
      }
      resetLocalForOtherUser(user.username);
      authPassword.value = '';
      authDialog.close();
      renderAuthButton();
      try {
        await syncFromServer();
      } catch {
        // Giữ dữ liệu local và thử lại ở lần thay đổi sau.
      }
      const route = parseRoute(location.hash);
      if (route.view === 'home' || route.view === 'mylist' || route.view === 'leaderboard') handleRoute();
    } catch (err) {
      authError.textContent = err.message;
      authError.hidden = false;
    } finally {
      authSubmit.disabled = false;
    }
  });

  passwordForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    passwordError.hidden = true;
    passwordSubmit.disabled = true;
    try {
      await apiFetch('/api/password', {
        method: 'POST',
        body: { current: currentPassword.value, new: newPassword.value },
      });
      // Server đã xoá mọi phiên của tài khoản → quay về màn đăng nhập.
      authUser = null;
      clearTimeout(pushTimer);
      currentPassword.value = '';
      newPassword.value = '';
      renderAuthButton();
      authDialog.close();
      openAuthDialog();
      authError.textContent = 'Đã đổi mật khẩu. Hãy đăng nhập lại.';
      authError.classList.add('ok');
      authError.hidden = false;
    } catch (err) {
      passwordError.textContent = err.message;
      passwordError.hidden = false;
    } finally {
      passwordSubmit.disabled = false;
    }
  });

  document.getElementById('authLogout').addEventListener('click', async () => {
    clearTimeout(pushTimer);
    try {
      await apiFetch('/api/logout', { method: 'POST' });
    } catch {
      // Cookie có thể đã hết hạn; dữ liệu local vẫn giữ nguyên.
    }
    authUser = null;
    authDialog.close();
    renderAuthButton();
    const route = parseRoute(location.hash);
    if (route.view === 'home' || route.view === 'mylist' || route.view === 'leaderboard') handleRoute();
  });

  renderAuthButton();
  try {
    const { user } = await apiFetch('/api/me');
    authUser = user;
    renderAuthButton();
    await syncFromServer();
  } catch {
    // Chưa đăng nhập hoặc API lỗi: chạy local-only như trước.
  }

  // hashchange cho link thường, popstate cho history.back() sau pushState ở trang phim.
  const onRouteChange = () => {
    if (location.hash === lastRenderedHash) return;
    handleRoute();
  };
  window.addEventListener('hashchange', onRouteChange);
  window.addEventListener('popstate', onRouteChange);
  await handleRoute();
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', initApp);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    safeUrl,
    slugifyVi,
    pickCardImg,
    pickHeroImg,
    buildListUrl,
    buildSearchUrl,
    buildFilmUrl,
    parseRoute,
    pageItems,
    pageOffset,
    extractCategories,
    removeBySlug,
    buildKkFilmUrl,
    buildKkTmdbUrl,
    buildKkSearchUrl,
    normalizeEpKey,
    normalizeKkEpisodes,
    isSameMovie,
    pickMappedEpisode,
    mergeUserData,
    rankOf,
  };
}
