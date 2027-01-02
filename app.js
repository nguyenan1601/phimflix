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
const STORAGE_KEYS = { myList: 'nguonflix_mylist', history: 'nguonflix_history', historyRemoved: 'nguonflix_history_removed', myListRemoved: 'nguonflix_mylist_removed', source: 'nguonflix_source' };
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

function normalizeKkEpisodes(episodes, { forRoom = false } = {}) {
  if (!Array.isArray(episodes)) return [];
  return episodes
    .map((srv) => ({
      server_name: `KKPhim · ${srv.server_name || 'Vietsub'}`,
      items: (Array.isArray(srv.server_data) ? srv.server_data : [])
        .map((ep) => {
          const embed = safeUrl(ep.link_embed, { httpsOnly: true });
          const hls = safeUrl(ep.link_m3u8, { httpsOnly: true });
          if (forRoom ? !hls : !embed) return null;
          const name = String(ep.name || '').replace(/^\s*t[ậa]p\s*/i, '').trim() || ep.slug || 'FULL';
          return { name, slug: ep.slug || `tap-${normalizeEpKey(ep.name, ep.slug)}`, embed, hls };
        })
        .filter(Boolean),
    }))
    .filter((srv) => srv.items.length);
}

async function hasPlaylist(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!response.ok) return false;
    const manifest = await response.text();
    return manifest.trimStart().startsWith('#EXTM3U') && /^#EXT(?:INF|-X-STREAM-INF):/m.test(manifest);
  } catch {
    return false;
  }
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

function sameRoomMovie(kk, source) {
  return (!source.year || !kk.year || String(source.year) === String(kk.year)) && isSameMovie(kk, source);
}

// Match NguonC history and KKPhim metadata locally. Keep the original titles off room requests.
function movieTraits(movie) {
  const categories = extractCategories(movie.category);
  const tokens = (values) => [...new Set(values.map(slugifyVi).filter(Boolean))];
  return {
    genres: tokens(Array.isArray(movie.category) ? movie.category.map((c) => c.name) : categories.genres),
    countries: tokens(movie.country?.map?.((c) => c.name) || categories.countries),
    actors: tokens(Array.isArray(movie.actor) ? movie.actor : String(movie.casts || '').split(',')),
  };
}

function rankMovies(movies, history, saved, finished = [], now = Date.now()) {
  const known = history.concat(saved).filter((m) => m.genres.length || m.countries.length || m.actors.length);
  const recent = history[0];
  // Multiple shared genres matter more than a single match in a long list.
  const match = (a, b, key) => {
    const count = a[key].filter((v) => b[key].includes(v)).length;
    if (!count) return 0;
    return key === 'genres' ? .4 + .6 * count / Math.max(a[key].length, b[key].length) : 1;
  };
  const similarity = (a, b) => match(a, b, 'genres') * .5 +
    match(a, b, 'countries') * .3 + match(a, b, 'actors') * .2;
  const age = (ts) => Math.max(0, now - ts) / 86400000;
  const weights = known.map((m) => Number.isFinite(m.updatedAt) ? .25 + .75 * Math.pow(.5, age(m.updatedAt) / 30) : .6);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const maxPlays = Math.max(1, ...movies.map((m) => m.plays || 0));
  return movies.filter((m) => !finished.includes(m.slug)).map((movie) => {
    const traits = movieTraits(movie);
    const affinity = (key) => known.reduce((sum, m, i) =>
      sum + match(traits, m, key) * weights[i], 0) / total;
    const related = recent && movie.slug !== recent.slug ? similarity(traits, recent) : 0;
    const savedMatch = Math.max(0, ...saved.map((m) => similarity(traits, m)));
    const popularity = Math.log1p(movie.plays || 0) / Math.log1p(maxPlays);
    const freshness = Math.pow(.5, age(Date.parse(movie.modified?.time) || 0) / 14);
    const score = known.length
      ? 30 * affinity('genres') + 20 * affinity('countries') + 15 * affinity('actors') +
        15 * related + 10 * savedMatch + 5 * popularity + 5 * freshness
      : 80 * popularity + 20 * freshness;
    return { ...movie, related, score: Math.round(score) };
  }).sort((a, b) => b.score - a.score);
}

async function pickDetail(slug) {
  if (!/^[a-z0-9][a-z0-9_-]{0,199}$/.test(slug)) return null;
  const detail = await fetchJson(buildKkFilmUrl(slug), { signal: AbortSignal.timeout(5500) });
  const servers = normalizeKkEpisodes(detail.episodes, { forRoom: true });
  return servers.length && detail.movie?.slug === slug ? { ...detail.movie, servers } : null;
}

async function watchSuggestions(history, saved, finished) {
  const load = async (entry) => {
    try {
      const { movie } = await fetchJson(buildFilmUrl(entry.slug), { signal: AbortSignal.timeout(3500) });
      return { ...entry, ...movieTraits(movie) };
    } catch { return null; }
  };
  const [catalog, popular, watched, favorites] = await Promise.all([
    fetchJson(KK_BASE + '/v1/api/danh-sach/phim-moi-cap-nhat?limit=48', { signal: AbortSignal.timeout(5500) })
      .then((res) => res.data?.items || []).catch(() => []),
    apiFetch('/api/trending').then((res) => res.items).catch(() => []),
    Promise.all(history.slice(0, 6).map(load)),
    Promise.all(saved.slice(0, 4).map(load)),
  ]);
  const usable = (m) => m && (m.genres.length || m.countries.length || m.actors.length);
  const previous = watched.filter(usable);
  const library = favorites.filter(usable);
  const genres = new Map();
  for (const entry of [...previous, ...library]) {
    for (const genre of entry.genres) genres.set(genre, (genres.get(genre) || 0) + 1);
  }
  const favorite = [...genres].sort((a, b) => b[1] - a[1])[0]?.[0];
  const kkGenre = { 'phim-hai': 'hai-huoc', 'khoa-hoc-vien-tuong': 'vien-tuong' }[favorite] || favorite;
  const extra = kkGenre ? await fetchJson(KK_BASE + '/v1/api/the-loai/' + kkGenre + '?limit=18',
    { signal: AbortSignal.timeout(3500) }).then((res) => res.data?.items || []).catch(() => []) : [];
  const plays = new Map(popular.map((m) => [m.slug, m.plays]));
  const score = (list) => rankMovies(list.map((m) => ({ ...m, plays: plays.get(m.slug) || 0 })),
    previous, library, finished);
  // Bound detail lookups, then re-rank with cast and confirmed HTTPS HLS links.
  const pool = score([...new Map([...extra, ...catalog].map((m) => [m.slug, m])).values()]);
  const candidates = [...new Set([...plays.keys()].slice(0, 4).concat(
    pool.slice(0, 8).map((m) => m.slug), catalog.slice(0, 4).map((m) => m.slug)))];
  const details = await Promise.all(candidates.map((slug) => pickDetail(slug).catch(() => null)));
  return { ranked: score(details.filter(Boolean)), recent: previous[0], personal: !!(previous.length || library.length) };
}

function roomCardMovie(kk, catalog) {
  const source = catalog.find((m) => sameRoomMovie(kk, m));
  const poster = safeUrl(kk.poster_url) || safeUrl(kk.thumb_url);
  return {
    slug: kk.slug, name: source?.name || kk.name, year: kk.year || source?.year,
    thumb_url: safeUrl(source?.thumb_url_webp) || safeUrl(source?.thumb_url) || poster,
    alternatePoster: poster,
    current_episode: kk.episode_current || source?.current_episode || kk.quality,
    language: [kk.quality, kk.lang || source?.language].filter(Boolean).join(' · '),
    original_name: kk.origin_name || source?.original_name,
  };
}

// Chủ phòng gửi trạng thái mỗi 10 giây. Dừng nếu mất ba lần cập nhật liên tiếp.
function roomPlayback(room, sinceReceived = 0) {
  const elapsed = Math.max(0, room.now - room.updated + sinceReceived);
  return {
    position: room.position + (room.playing ? Math.min(elapsed, 30000) / 1000 : 0),
    playing: Boolean(room.playing && elapsed < 30000),
    offline: elapsed >= 30000,
  };
}

function parseRoute(hash) {
  const raw = String(hash || '').replace(/^#\/?/, '');
  if (!raw || raw === 'home') return { view: 'home' };
  if (raw === 'mylist') return { view: 'mylist' };
  if (raw === 'leaderboard') return { view: 'leaderboard' };
  if (raw === 'schedule') return { view: 'schedule', tab: 'series' };
  if (raw === 'schedule/upcoming') return { view: 'schedule', tab: 'upcoming' };
  if (raw === 'watch') return { view: 'watch' };
  if (/^room\/[a-f0-9-]{36}$/.test(raw)) return { view: 'room', id: raw.slice(5) };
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

const VI_WEEKDAYS = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
const VI_WEEKDAYS_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

function formatViDate(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(dateStr || '');
}

function formatScheduleDay(dateStr, todayStr) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return { label: String(dateStr || ''), short: String(dateStr || ''), sub: '', isToday: false };
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const dow = new Date(ms).getUTCDay();
  const sub = `${m[3]}/${m[2]}`;
  let diff = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(todayStr || ''))) {
    const [ty, tm, td] = todayStr.split('-').map(Number);
    diff = Math.round((ms - Date.UTC(ty, tm - 1, td)) / 86400_000);
  }
  if (diff === 0) return { label: 'Hôm nay', short: 'Hôm nay', sub, isToday: true };
  if (diff === 1) return { label: 'Ngày mai', short: 'Ngày mai', sub, isToday: false };
  return { label: VI_WEEKDAYS[dow], short: VI_WEEKDAYS_SHORT[dow], sub, isToday: false };
}

function formatEpisodeTag(season, episode) {
  const ep = Number(episode) || 0;
  const s = Number(season) || 1;
  if (!ep) return 'Tập mới';
  return s > 1 ? `S${s} · Tập ${ep}` : `Tập ${ep}`;
}

async function apiFetch(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, data });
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

// Gộp dấu xoá { slug, updatedAt } của hai bên, giữ lần xoá mới nhất mỗi phim.
function mergeRemoved(a, b) {
  const removed = new Map();
  for (const item of [...asArray(a), ...asArray(b)]) {
    if (item?.slug && Number.isSafeInteger(item.updatedAt) && item.updatedAt > (removed.get(item.slug) || 0)) {
      removed.set(item.slug, item.updatedAt);
    }
  }
  return removed;
}

// ponytail: giữ 100 lần xoá gần nhất; cần bảng riêng nếu hỗ trợ thiết bị ngoại tuyến lâu hơn.
const removedList = (removed) =>
  [...removed].sort((a, b) => b[1] - a[1]).slice(0, 100).map(([slug, updatedAt]) => ({ slug, updatedAt }));

// Thứ tự tủ phim theo local; trùng slug thì bản thêm sau cùng thắng, phim bị xoá sau khi thêm thì bỏ.
function mergeUserData(server, local) {
  const remote = server && typeof server === 'object' ? server : {};
  const mine = local && typeof local === 'object' ? local : {};

  const listRemoved = mergeRemoved(mine.mylistRemoved, remote.mylistRemoved);
  const saved = new Map();
  for (const item of [...asArray(mine.mylist), ...asArray(remote.mylist)]) {
    if (!item?.slug) continue;
    const addedAt = Number(item.addedAt) || 0;
    if (listRemoved.get(item.slug) >= addedAt) continue;
    const previous = saved.get(item.slug);
    if (!previous || addedAt > (Number(previous.addedAt) || 0)) saved.set(item.slug, item);
  }

  const removed = mergeRemoved(mine.historyRemoved, remote.historyRemoved);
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
    mylist: [...saved.values()].slice(0, 100),
    mylistRemoved: removedList(listRemoved),
    history,
    historyRemoved: removedList(removed),
    source:
      remote.source === 'kk' || remote.source === 'nguonc'
        ? remote.source
        : mine.source === 'kk'
          ? 'kk'
          : 'nguonc',
  };
}

// PhimFlixTV do app Android (android/) gắn vào user agent khi chạy trên TV.
const isTvDevice = (ua) =>
  /PhimFlixTV|Android TV|Google ?TV|SMART-?TV|Tizen.*\bTV\b|Web0S|HbbTV|BRAVIA|CrKey|\bAFT[A-Z]/i.test(String(ua || ''));

// Remote: chọn ô gần nhất theo hướng bấm. Trái/phải chỉ đi trong cùng hàng; trả -1 nếu không có.
function pickSpatial(from, rects, dir) {
  const horizontal = dir === 'left' || dir === 'right';
  const [near, far, lo, hi] = horizontal ? ['left', 'right', 'top', 'bottom'] : ['top', 'bottom', 'left', 'right'];
  const forward = dir === 'right' || dir === 'down';
  let best = -1;
  let bestScore = Infinity;
  rects.forEach((r, i) => {
    const gap = forward ? r[near] - from[far] : from[near] - r[far];
    if (gap < -4) return;
    const cross = Math.max(0, r[lo] - from[hi], from[lo] - r[hi]);
    if (horizontal && cross > 0) return;
    const offset = Math.abs(r[lo] + r[hi] - from[lo] - from[hi]) / 2;
    const score = Math.max(0, gap) + cross * 2 + offset * 0.2;
    if (score < bestScore) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

async function fetchJson(url, options) {
  if (cache.has(url)) return cache.get(url);
  const parsed = new URL(url);
  const kind = parsed.hostname.endsWith('phimapi.com') ? 'kk' : 'api';
  const target = parsed.pathname.replace(/^\/api\//, '').replace(/^\//, '');
  const endpoint = parsed.hostname === 'phim.nguonc.com' ? `/api/nc${parsed.pathname.slice('/api'.length)}${parsed.search}` : url;
  try {
    const res = await fetch(endpoint, options);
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
  group: { circles: [[9,8,3.5]], paths: ['M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M16 4a4 4 0 0 1 0 8m2 3a5 5 0 0 1 4 5v1'] },
  message: { paths: ['M21 11a9 9 0 0 1-9 9 10 10 0 0 1-4-.8L3 21l1.4-5A9 9 0 1 1 21 11Z','M8 10h8m-8 4h5'] },
  link: { paths: ['M10 13a5 5 0 0 0 7 .2l4-4a5 5 0 0 0-7-7L12 4','M14 11a5 5 0 0 0-7-.2l-4 4a5 5 0 0 0 7 7l2-1.8'] },
  leave: { paths: ['M10 3H4v18h6m-1-9h12m-5-5 5 5-5 5'] },
  find: { circles: [[10,10,7]], paths: ['m15 15 6 6'] },
  send: { paths: ['M22 2 9 15m13-13-7 20-6-7-7-6Z'] },
  screen: { paths: ['M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6'] },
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
  calendar: { paths: ['M8 2v4', 'M16 2v4', 'M3 10h18', 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z'] },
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
  const isTv = isTvDevice(navigator.userAgent);
  let lastFilmSlug = '';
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
  let leaveRoom;
  let prevView = null;
  let savedScrollY = 0;
  let lastRenderedHash = null;
  let scheduleCache = null;

  async function loadSchedule(refresh = false) {
    if (!refresh && scheduleCache) return scheduleCache;
    const data = await apiFetch(refresh ? '/api/schedule?refresh=1' : '/api/schedule');
    scheduleCache = data;
    return data;
  }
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
    mylistRemoved: readStore(STORAGE_KEYS.myListRemoved),
    history: readStore(STORAGE_KEYS.history),
    historyRemoved: readStore(STORAGE_KEYS.historyRemoved),
    source: readSourcePref(),
  });

  function schedulePush() {
    if (!authUser) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      // Gộp với server trước khi ghi: tab mở lâu không được đè thay đổi của máy khác.
      if (authUser) syncFromServer(true).catch(() => {});
    }, 800);
  }

  async function syncFromServer(keepSource = false) {
    const { data } = await apiFetch('/api/data');
    const merged = mergeUserData(data, currentState());
    if (keepSource) merged.source = readSourcePref();
    writeStore(STORAGE_KEYS.myList, merged.mylist);
    writeStore(STORAGE_KEYS.myListRemoved, merged.mylistRemoved);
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
        writeStore(STORAGE_KEYS.myListRemoved, []);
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
    if (exists) {
      removeFromStore(STORAGE_KEYS.myList, movie.slug);
      return false;
    }
    const next = [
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
        addedAt: Date.now(),
      },
      ...list,
    ].slice(0, 100);
    writeStore(STORAGE_KEYS.myList, next);
    schedulePush();
    return true;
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
    const removedKey = key === STORAGE_KEYS.history ? STORAGE_KEYS.historyRemoved : STORAGE_KEYS.myListRemoved;
    writeStore(removedKey, [{ slug, updatedAt: Date.now() }, ...removeBySlug(readStore(removedKey), slug)].slice(0, 100));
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

  function cardImage(item, alternate = '') {
    const img = el('img', {
      src: pickCardImg(item),
      alt: item.name || 'Poster phim',
      loading: 'lazy',
      decoding: 'async',
      width: 300,
      height: 450,
    });
    img.addEventListener('error', () => {
      if (img.src === FALLBACK_IMG) return;
      img.src = alternate && img.src !== alternate ? alternate : FALLBACK_IMG;
    });
    return img;
  }

  function createCard(item, { autoPlay = true, index = 0, onRemove = null, removeLabel = 'Xóa phim', historyEntry = null, hideSave = false, onPick = null } = {}) {
    const img = cardImage(item, onPick ? item.alternatePoster : '');
    const epLabel = historyEntry?.epName ? `Tập ${historyEntry.epName}` : item.current_episode;
    const subParts = [item.year, item.language].filter(Boolean).join(' • ');

    const card = el(
      onPick ? 'button' : 'a',
      onPick ? {
        type: 'button', className: 'card', onclick: onPick,
        'aria-label': ['Chọn', item.name, item.year].filter(Boolean).join(' '),
      } : {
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
    if (onPick) return wrap;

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

  async function createWatchRoom(button, body) {
    if (!authUser) return openAuthDialog();
    const origin = location.hash;
    button.disabled = true;
    try {
      const { id } = await apiFetch('/api/rooms', { method: 'POST', body });
      if (location.hash === origin) location.hash = '#room/' + id;
    } catch (err) {
      toast(err.message);
    } finally {
      button.disabled = false;
    }
  }

  function recentRoomKey() {
    return 'nguonflix_room:' + (authUser ? 'user:' + authUser.username : 'guest');
  }

  function returnToRoomLink() {
    const [id] = readStore(recentRoomKey());
    if (parseRoute('#room/' + id).view !== 'room') return null;
    return el('a', { href: '#room/' + id, className: 'btn btn-ghost', style: 'grid-column:1/-1' }, 'Quay lại phòng');
  }

  function createHero(movie, roomButton) {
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
            myBtn,
            returnToRoomLink(), roomButton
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
    if (prevView !== 'home') return;
    const firstOk = results[0]?.status === 'fulfilled' ? results[0].value.items || [] : [];
    const featured = firstOk.find((m) => safeUrl(m.poster_url_webp) || safeUrl(m.poster_url)) || firstOk[0];

    appEl.replaceChildren();
    const roomButton = el('button', {
      className: 'btn btn-ghost', style: 'grid-column:1/-1',
      onclick: () => createWatchRoom(roomButton, { waiting: true }),
    }, 'Tạo phòng xem chung');
    if (featured) appEl.append(createHero(featured, roomButton));
    else appEl.append(el('div', { className: 'film-page' }, returnToRoomLink(), roomButton));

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

    loadSchedule()
      .then((sched) => {
        if (prevView !== 'home' || !sched?.days?.length) return;
        const todayItems = sched.days[0]?.items || [];
        if (!todayItems.length) return;
        const rowItems = todayItems.map((it) => ({
          ...it,
          current_episode: `${formatEpisodeTag(it.season, it.episode)} · ${it.airedToday ? 'Đã chiếu' : 'Hôm nay'}`,
        }));
        const schedRow = createRow('Lịch chiếu hôm nay', rowItems, '#schedule');
        if (!schedRow) return;
        const anchor = history.length ? rowsWrap.firstElementChild : null;
        if (anchor) anchor.after(schedRow);
        else rowsWrap.prepend(schedRow);
      })
      .catch(() => {});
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
    const hash = location.hash;
    navEl.classList.remove('over-hero');
    renderSkeleton(false);

    try {
      const data = await fetchGridPage(makeUrl, page || 1);
      if (hash !== location.hash) return;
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
      if (hash !== location.hash) return;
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

  async function renderSchedule(initialTab = 'series', refresh = false) {
    navEl.classList.remove('over-hero');
    const body = el(
      'div',
      { className: 'state' },
      el('span', { className: 'state-icon' }, icon('calendar', 20)),
      el('strong', {}, 'Đang tổng hợp lịch chiếu từ TMDB…'),
      el('span', {}, 'Đang đối chiếu ngày phát sóng tập kế tiếp của các phim đang chiếu.')
    );
    const countEl = el('span', { className: 'grid-count' }, '7 ngày tới');
    const refreshBtn = el(
      'button',
      {
        type: 'button',
        className: 'sched-refresh',
        disabled: true,
        onclick: () => renderSchedule(activeTab, true),
      },
      icon('reload', 15),
      'Làm mới'
    );
    let activeTab = initialTab === 'upcoming' ? 'upcoming' : 'series';

    const page = el(
      'section',
      { className: 'sched-page' },
      el(
        'div',
        { className: 'grid-head' },
        el(
          'div',
          { className: 'grid-title' },
          el('p', { className: 'eyebrow' }, 'TMDB · Lịch phát sóng'),
          el('h1', {}, 'Lịch chiếu phim')
        ),
        el('div', { className: 'sched-head-actions' }, countEl, refreshBtn)
      ),
      body
    );
    appEl.replaceChildren(page);

    try {
      const data = await loadSchedule(refresh);
      if (prevView !== 'schedule') return;
      refreshBtn.disabled = false;

      const days = Array.isArray(data.days) ? data.days : [];
      const upcoming = Array.isArray(data.upcoming) ? data.upcoming : [];
      const totalSeries = days.reduce((sum, d) => sum + (d.items?.length || 0), 0);
      countEl.textContent = `${totalSeries} tập · ${upcoming.length} phim sắp chiếu`;

      // Mặc định chọn hôm nay nếu có phim, không thì chọn ngày gần nhất có phim, không thì 'all'.
      let selectedDay = days[0]?.items?.length
        ? days[0].date
        : days.find((d) => d.items?.length)?.date || (days[0]?.date ?? 'all');
      let onlySaved = false;

      const makeSeriesCard = (item) => {
        const epTag = formatEpisodeTag(item.season, item.episode);
        const epFull = item.episodeName && !/^t[ậa]p\s*\d+$/i.test(item.episodeName) && !/^episode\s*\d+$/i.test(item.episodeName)
          ? `${epTag} · ${item.episodeName}`
          : epTag;
        const progress = item.current_episode
          ? `Đang có: ${item.current_episode}${item.total_episodes ? ` / ${item.total_episodes} tập` : ''}`
          : '';
        const metaParts = [item.original_name, item.year, progress].filter(Boolean).join(' • ');

        const saveBtn = el('button', { type: 'button', className: 'btn btn-ghost' });
        const paintSave = (saved) => {
          saveBtn.replaceChildren(icon(saved ? 'bookmarkFill' : 'bookmark', 15), saved ? 'Đã lưu' : 'Lưu');
          saveBtn.setAttribute('aria-pressed', String(saved));
        };
        paintSave(isInMyList(item.slug));
        saveBtn.addEventListener('click', () => {
          const saved = toggleMyList(item);
          paintSave(saved);
          toast(saved ? 'Đã thêm vào tủ phim' : 'Đã xóa khỏi tủ phim');
          if (onlySaved) paintBody();
        });

        const open = (e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey) return;
          e.preventDefault();
          openFilm(item.slug, { autoPlay: true });
        };

        return el(
          'article',
          { className: 'sched-card' },
          el(
            'a',
            { className: 'sched-poster', href: `#film/${encodeURIComponent(item.slug)}`, onclick: open },
            cardImage(item)
          ),
          el(
            'div',
            { className: 'sched-info' },
            el(
              'div',
              { className: 'sched-badges' },
              el(
                'span',
                { className: item.airedToday ? 'sched-ep is-aired' : 'sched-ep' },
                item.airedToday ? `${epFull} · Đã lên sóng` : epFull
              ),
              item.network ? el('span', { className: 'sched-net' }, item.network) : null,
              item.rating ? el('span', { className: 'sched-rate' }, `★ ${item.rating}`) : null
            ),
            el(
              'h3',
              { className: 'sched-title' },
              el('a', { href: `#film/${encodeURIComponent(item.slug)}`, onclick: open }, item.name || 'Không rõ tên')
            ),
            metaParts ? el('p', { className: 'sched-meta' }, metaParts) : null
          ),
          el(
            'div',
            { className: 'sched-actions' },
            el(
              'a',
              { className: 'btn btn-primary', href: `#film/${encodeURIComponent(item.slug)}`, onclick: open },
              icon('play', 14),
              'Xem phim'
            ),
            saveBtn
          )
        );
      };

      const makeUpcomingCard = (item) => {
        const img = el('img', {
          src: safeUrl(item.poster, { httpsOnly: true }) || FALLBACK_IMG,
          alt: item.title || 'Poster phim',
          loading: 'lazy',
          decoding: 'async',
          width: 300,
          height: 450,
        });
        img.addEventListener('error', () => {
          if (img.src !== FALLBACK_IMG) img.src = FALLBACK_IMG;
        });
        const searchHash = `#search/${encodeURIComponent(item.title || item.originalTitle || '')}/1`;
        return el(
          'article',
          { className: 'sched-up-card' },
          el('div', { className: 'sched-poster' }, img),
          el(
            'div',
            { className: 'sched-info' },
            el(
              'div',
              { className: 'sched-badges' },
              el('span', { className: 'sched-ep' }, `Khởi chiếu ${formatViDate(item.releaseDate)}`),
              item.rating ? el('span', { className: 'sched-rate' }, `★ ${item.rating}`) : null
            ),
            el('h3', { className: 'sched-title' }, item.title || item.originalTitle || 'Phim sắp chiếu'),
            item.originalTitle && item.originalTitle !== item.title
              ? el('p', { className: 'sched-meta' }, item.originalTitle)
              : null,
            item.overview ? el('p', { className: 'sched-up-overview' }, item.overview) : null,
            el(
              'div',
              { className: 'sched-actions' },
              el('a', { className: 'btn btn-ghost', href: searchHash }, icon('find', 14), 'Tìm trên PhimFlix')
            )
          )
        );
      };

      const content = el('div', { className: 'sched-content' });

      const paintBody = () => {
        const savedSet = onlySaved ? new Set(readStore(STORAGE_KEYS.myList).map((x) => x.slug)) : null;
        const filteredDays = days.map((d) => ({
          ...d,
          items: savedSet ? (d.items || []).filter((it) => savedSet.has(it.slug)) : d.items || [],
        }));
        const filteredTotal = filteredDays.reduce((s, d) => s + d.items.length, 0);

        const modeBar = el(
          'div',
          { className: 'sched-tabs' },
          el(
            'div',
            { className: 'sched-mode', role: 'tablist', 'aria-label': 'Loại lịch chiếu' },
            el(
              'button',
              {
                type: 'button',
                role: 'tab',
                className: activeTab === 'series' ? 'sched-tab is-active' : 'sched-tab',
                'aria-selected': String(activeTab === 'series'),
                onclick: () => {
                  activeTab = 'series';
                  history.replaceState(null, '', '#schedule');
                  lastRenderedHash = '#schedule';
                  paintBody();
                },
              },
              'Phim bộ 7 ngày',
              el('span', { className: 'sched-tab-count' }, String(filteredTotal))
            ),
            el(
              'button',
              {
                type: 'button',
                role: 'tab',
                className: activeTab === 'upcoming' ? 'sched-tab is-active' : 'sched-tab',
                'aria-selected': String(activeTab === 'upcoming'),
                onclick: () => {
                  activeTab = 'upcoming';
                  history.replaceState(null, '', '#schedule/upcoming');
                  lastRenderedHash = '#schedule/upcoming';
                  paintBody();
                },
              },
              'Sắp ra rạp',
              el('span', { className: 'sched-tab-count' }, String(upcoming.length))
            )
          ),
          activeTab === 'series'
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'sched-filter-btn',
                  'aria-pressed': String(onlySaved),
                  onclick: () => {
                    onlySaved = !onlySaved;
                    paintBody();
                  },
                },
                icon(onlySaved ? 'bookmarkFill' : 'bookmark', 14),
                'Chỉ tủ phim'
              )
            : null
        );

        const nodes = [modeBar];

        if (activeTab === 'upcoming') {
          if (!upcoming.length) {
            nodes.push(
              el(
                'div',
                { className: 'state' },
                el('span', { className: 'state-icon' }, icon('calendar', 20)),
                el('strong', {}, 'Chưa có lịch phim rạp sắp khởi chiếu'),
                el('span', {}, 'TMDB hiện chưa trả về lịch phát hành mới cho khu vực Việt Nam.')
              )
            );
          } else {
            nodes.push(el('div', { className: 'sched-upcoming' }, ...upcoming.map(makeUpcomingCard)));
          }
        } else {
          const dayBar = el(
            'div',
            { className: 'sched-days', role: 'tablist', 'aria-label': 'Chọn ngày phát sóng' },
            el(
              'button',
              {
                type: 'button',
                role: 'tab',
                className: selectedDay === 'all' ? 'sched-day is-active' : 'sched-day',
                'aria-selected': String(selectedDay === 'all'),
                onclick: () => {
                  selectedDay = 'all';
                  paintBody();
                },
              },
              el(
                'span',
                { className: 'sched-day-top' },
                el('span', { className: 'sched-day-name' }, 'Tất cả'),
                el('span', { className: 'sched-day-count' }, String(filteredTotal))
              ),
              el('span', { className: 'sched-day-sub' }, '7 ngày tới')
            ),
            ...filteredDays.map((d) => {
              const info = formatScheduleDay(d.date, data.today);
              const classes = ['sched-day'];
              if (info.isToday) classes.push('is-today');
              if (selectedDay === d.date) classes.push('is-active');
              if (!d.items.length) classes.push('is-empty');
              return el(
                'button',
                {
                  type: 'button',
                  role: 'tab',
                  className: classes.join(' '),
                  'aria-selected': String(selectedDay === d.date),
                  onclick: () => {
                    selectedDay = d.date;
                    paintBody();
                  },
                },
                el(
                  'span',
                  { className: 'sched-day-top' },
                  el('span', { className: 'sched-day-name' }, info.short),
                  el('span', { className: 'sched-day-count' }, String(d.items.length))
                ),
                el('span', { className: 'sched-day-sub' }, info.sub)
              );
            })
          );
          nodes.push(dayBar);

          if (selectedDay === 'all') {
            const nonEmpty = filteredDays.filter((d) => d.items.length);
            if (!nonEmpty.length) {
              nodes.push(
                el(
                  'div',
                  { className: 'state' },
                  el('span', { className: 'state-icon' }, icon('calendar', 20)),
                  el('strong', {}, onlySaved ? 'Chưa có phim trong tủ phim chiếu tuần này' : 'Chưa có tập nào lên lịch trong 7 ngày tới'),
                  el(
                    'span',
                    {},
                    onlySaved
                      ? 'Bỏ lọc "Chỉ tủ phim" để xem toàn bộ lịch phát sóng.'
                      : 'Dữ liệu được đối chiếu từ TMDB cho các phim bộ và hoạt hình đang chiếu.'
                  )
                )
              );
            } else {
              for (const d of nonEmpty) {
                const info = formatScheduleDay(d.date, data.today);
                nodes.push(
                  el(
                    'section',
                    { className: 'sched-group' },
                    el(
                      'h2',
                      { className: 'sched-group-title' },
                      info.label,
                      el('span', { className: 'sched-group-date' }, formatViDate(d.date))
                    ),
                    el('div', { className: 'sched-list' }, ...d.items.map(makeSeriesCard))
                  )
                );
              }
            }
          } else {
            const current = filteredDays.find((d) => d.date === selectedDay) || { date: selectedDay, items: [] };
            if (!current.items.length) {
              const info = formatScheduleDay(current.date, data.today);
              nodes.push(
                el(
                  'div',
                  { className: 'state' },
                  el('span', { className: 'state-icon' }, icon('calendar', 20)),
                  el('strong', {}, `Không có tập phát sóng vào ${info.label.toLowerCase()} (${info.sub})`),
                  el('span', {}, onlySaved ? 'Tắt lọc "Chỉ tủ phim" hoặc chọn ngày khác.' : 'Chọn ngày khác hoặc bấm "Tất cả" để xem lịch cả tuần.'),
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-ghost',
                      onclick: () => {
                        onlySaved = false;
                        selectedDay = 'all';
                        paintBody();
                      },
                    },
                    'Xem cả 7 ngày'
                  )
                )
              );
            } else {
              nodes.push(el('div', { className: 'sched-list' }, ...current.items.map(makeSeriesCard)));
            }
          }
        }

        nodes.push(
          el(
            'p',
            { className: 'sched-foot' },
            `Dữ liệu ngày phát sóng từ TMDB (giờ Việt Nam UTC+7), đối chiếu tự động với ${data.checkedCount || 0} phim đang chiếu gần đây trên PhimFlix. Thời điểm có bản Vietsub có thể trễ vài giờ sau giờ chiếu gốc.`
          )
        );
        content.replaceChildren(...nodes);
      };

      body.replaceWith(content);
      paintBody();
    } catch (err) {
      if (prevView !== 'schedule') return;
      refreshBtn.disabled = false;
      if (err.data?.missingKey || err.data?.invalidKey) {
        body.replaceWith(
          el(
            'div',
            { className: 'sched-setup' },
            el('h2', {}, err.data?.invalidKey ? 'TMDB_TOKEN không hợp lệ' : 'Cần cấu hình TMDB_TOKEN'),
            el(
              'p',
              {},
              'Lịch chiếu phim lấy ngày phát sóng tập kế tiếp và phim sắp ra rạp từ TMDB API (miễn phí). Lấy API Read Access Token hoặc API Key tại themoviedb.org/settings/api rồi cấu hình:'
            ),
            el(
              'pre',
              { className: 'sched-code' },
              '# Local dev (thêm vào .dev.vars)\nTMDB_TOKEN=your_tmdb_read_access_token\n\n# Production (Cloudflare Workers)\nnpx wrangler secret put TMDB_TOKEN'
            ),
            el(
              'div',
              { className: 'sched-actions' },
              el('button', { type: 'button', className: 'btn btn-primary', onclick: () => renderSchedule(activeTab, true) }, 'Kiểm tra lại')
            )
          )
        );
        return;
      }
      body.replaceChildren(
        el('span', { className: 'state-icon' }, icon('reload', 20)),
        el('strong', {}, 'Không tải được lịch chiếu'),
        el('span', {}, err.message),
        el('button', { type: 'button', className: 'btn btn-primary', onclick: () => renderSchedule(activeTab, true) }, 'Thử lại')
      );
    }
  }

  async function openFilm(slug, { autoPlay = false, pushHash = true } = {}) {
    if (!slug) return;
    closeSearch();
    leaveRoom?.();
    lastFilmSlug = slug;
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
      if (parseRoute(location.hash).view !== 'film') return;
      if (!movie) throw new Error('Không tìm thấy phim');
      track('view', movie.slug || slug);
      renderModalContent(movie, autoPlay);
    } catch (err) {
      if (parseRoute(location.hash).view !== 'film') return;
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
    let kkSlug;
    const createRoom = el('button', { className: 'btn btn-ghost', disabled: true, onclick: async () => {
      if (!authUser) return openAuthDialog();
      const server = kkActive() ? servers[serverIdx] : kkServers[0];
      const ep = kkActive() ? currentEp : server?.items.find((item) => epKey(item) === epKey(currentEp));
      if (!ep?.hls) return toast('Tập này chưa hỗ trợ xem chung. Hãy chọn tập khác trên KKPhim.');
      await createWatchRoom(createRoom, { slug: kkSlug, server: server.server_name, episode: ep.slug });
    } }, 'Xem chung · Đang tìm nguồn…');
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
        kkSlug = data.movie.slug;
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
      createRoom.disabled = !kkSlug || !kkServers.some((s) => s.items.some((ep) => ep.hls));
      createRoom.textContent = createRoom.disabled ? 'Phim này chưa hỗ trợ xem chung' : 'Tạo phòng xem chung · KKPhim';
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
          isTv && curEmbed
            ? el('button', {
                type: 'button',
                className: 'pill tv-full',
                onclick: () => {
                  filmControls?.fullscreen();
                  stage.querySelector('iframe')?.focus();
                },
              }, 'Toàn màn hình')
            : null,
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
      // Nút đang chọn vừa bị dựng lại thì focus rơi về body: chọn lại để remote không mất dấu.
      if (isTv && document.activeElement === document.body) focusFirstTv();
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
            createRoom,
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

  function watchLobby() {
    const art = el('div', { className: 'watch-art', 'aria-hidden': 'true' });
    const create = el('button', { className: 'btn btn-primary', onclick: () => createWatchRoom(create, { waiting: true }) },
      icon('plus', 19), 'Tạo phòng chờ');
    return el('section', { className: 'film-page watch-lobby' },
      el('div', { className: 'watch-banner' },
        el('div', {}, el('h1', {}, 'Xem chung'),
          el('p', {}, 'Mời bạn bè vào phòng, cùng xem phim và trò chuyện theo thời gian thực.'),
          el('div', { className: 'watch-actions' }, create, returnToRoomLink())), art),
      roomMoviePicker(null, art).picker);
  }

  function roomMoviePicker(path, art, initial) {
    const keyword = el('input', { type: 'search', required: true, placeholder: 'Tìm phim để xem chung…', 'aria-label': 'Tên phim' });
    const results = el('div', { className: 'room-results', 'aria-live': 'polite' });
    const search = el('button', { className: 'btn btn-primary' }, 'Tìm');
    const title = el('h2', {}, 'Chọn phim');
    let searched = false;
    let choosing = false;
    let group;
    let shown = [];
    let suggestions;
    let mode = 'personal';
    let signature;
    let generation = 0;
    const guest = path && !initial.host;
    const filters = el('div', { className: 'pick-filters' });
    const random = el('button', { className: 'pill', hidden: true, onclick: () => {
      const top = shown.filter((m) => !path || m.votes === shown[0].votes);
      if (top.length) chooseSuggested(top[Math.floor(Math.random() * Math.min(4, top.length))]);
    } }, icon('reload'), 'Chọn ngẫu nhiên');
    const toolbar = el('div', { className: 'pick-tools' }, filters, random);
    const hint = el('p', { className: 'pick-hint', role: 'status' }, 'Đang tìm phim hỗ trợ xem chung…');

    function chooseSuggested(movie) {
      if (guest) return vote(movie.slug);
      choose(roomCardMovie(movie, []), movie.servers);
    }

    let voting = false;
    async function vote(slug) {
      if (voting) return;
      voting = true;
      try {
        await apiFetch(path + '/vote', { method: 'POST', body: { slug: group.myVote === slug ? null : slug } });
      } catch (error) { toast(error.message); }
      finally { voting = false; }
    }

    function showMovies(list, personal) {
      if (searched || choosing) return;
      shown = list.slice(0, path ? 4 : 6);
      random.hidden = !!guest || shown.length < 2;
      if (!shown.length) {
        results.replaceChildren();
        hint.textContent = path ? 'Đang chờ đề xuất từ thành viên trong phòng.' : 'Chưa có đề xuất phù hợp. Thử tìm phim theo tên.';
        return;
      }
      hint.textContent = path ? 'Mỗi người có một phiếu. Bấm lại để bỏ phiếu. Chủ phòng chọn phim để bắt đầu.'
        : personal ? 'Điểm phù hợp dựa trên lịch sử xem và tủ phim của bạn.'
        : shown.some((m) => m.plays) ? 'Theo lượt phát trên PhimFlix trong 7 ngày qua.' : 'Phim mới cập nhật trên KKPhim.';
      const cards = shown.map((movie, index) => {
        const item = roomCardMovie(movie, []);
        const card = createCard(item, { index, onPick: () => chooseSuggested(movie) });
        if (personal && movie.score > 0) {
          card.querySelector('.card-poster').append(el('span', { className: 'pick-score' }, movie.score + '% phù hợp'));
        }
        if (path) {
          const voted = group.myVote === movie.slug;
          if (guest) card.querySelector('button').setAttribute('aria-label', 'Bình chọn ' + item.name);
          card.append(el('button', { className: 'pick-vote', 'aria-pressed': String(voted),
            'aria-label': (voted ? 'Bỏ phiếu đã chọn cho ' : 'Bình chọn ') + item.name + ', ' + movie.votes + ' phiếu',
            onclick: () => vote(movie.slug) }, icon(voted ? 'check' : 'plus', 15),
            voted ? 'Đã chọn' : 'Bình chọn', el('strong', {}, movie.votes)));
        }
        return card;
      });
      results.replaceChildren(el('div', { className: 'movie-grid' }, cards));
    }

    function showPersonal() {
      if (!suggestions) return;
      const { ranked, recent, personal } = suggestions;
      const similar = ranked.filter((movie) => movie.related).sort((a, b) => b.related - a.related);
      const tabs = [];
      if (personal) tabs.push(['personal', 'Dành riêng cho bạn']);
      if (recent && similar.length) tabs.push(['similar', 'Vì bạn đã xem ' + recent.name]);
      tabs.push(['popular', ranked.some((m) => m.plays) ? 'Đang thịnh hành' : 'Mới cập nhật']);
      if (!personal) mode = 'popular';
      filters.replaceChildren(...tabs.map(([id, label]) => el('button', {
        className: 'pill', 'aria-pressed': String(mode === id), onclick: () => {
          mode = id;
          showPersonal();
          filters.querySelector('[aria-pressed=true]')?.focus();
        },
      }, label)));
      const trending = [...ranked].sort((a, b) => b.plays - a.plays || Date.parse(b.modified?.time) - Date.parse(a.modified?.time));
      showMovies(mode === 'similar' ? similar : mode === 'popular' ? trending : ranked, mode === 'personal');
    }

    async function updatePicks(state, force = false) {
      group = state;
      if (!path || searched || choosing || state.slug) return;
      const next = JSON.stringify([state.choices, state.myVote]);
      if (!force && signature === next) return;
      signature = next;
      const token = ++generation;
      const choices = await Promise.all((state.choices || []).map(async (choice) => {
        const movie = await pickDetail(choice.slug).catch(() => null);
        return movie && { ...movie, ...choice };
      }));
      if (token !== generation || !results.isConnected) return;
      if (!choices.length && !suggestions && !guest) return;
      showMovies(choices.filter(Boolean), false);
    }

    function resetPicks() {
      searched = choosing = false;
      toolbar.hidden = hint.hidden = false;
      title.textContent = path ? 'Phù hợp với cả phòng' : 'Chọn phim';
      results.replaceChildren();
      if (path) updatePicks(group, true);
      else showPersonal();
    }
    const reset = el('button', { className: 'pill', hidden: true, onclick: () => {
      keyword.value = '';
      reset.hidden = true;
      resetPicks();
    } }, icon('chevL'), 'Về đề xuất');

    async function suggest() {
      const owner = recentRoomKey();
      // Logging out keeps local copies of the previous account's stores.
      let useLocal = !!authUser;
      try { useLocal ||= !localStorage.getItem('nguonflix_user'); } catch { /* private browsing */ }
      const history = useLocal ? readStore(STORAGE_KEYS.history) : [];
      const saved = useLocal ? readStore(STORAGE_KEYS.myList) : [];
      const completed = readStore(owner + ':finished');
      suggestions = await watchSuggestions(history, saved, completed);
      if (!results.isConnected || owner !== recentRoomKey()) return;
      const { ranked, personal } = suggestions;
      if (path) {
        if (group.slug) return;
        const scores = Object.fromEntries(ranked.map((m) => [m.slug, personal ? m.score : 25 + Math.round(m.score / 2)]));
        await apiFetch(path + '/picks', { method: 'POST', body: { scores } });
        if (!ranked.length && !group.choices?.length) hint.textContent = guest
          ? 'Đang chờ chủ phòng chọn phim.' : 'Chưa có gợi ý. Thử tìm phim theo tên.';
      } else {
        for (const movie of ranked.slice(-3)) {
          const poster = cardImage(roomCardMovie(movie, []));
          poster.alt = '';
          art.append(poster);
        }
        if (!searched) showPersonal();
      }
    }
    if (path) {
      title.textContent = 'Phù hợp với cả phòng';
      updatePicks(initial);
    }
    if (!path || authUser) suggest().catch(() => {
      if (!searched && !shown.length) hint.textContent = 'Không tải được đề xuất. Hãy thử lại sau.';
    });
    const form = el('form', { className: 'chat-form', onsubmit: async (event) => {
      event.preventDefault();
      if (search.disabled || !keyword.value.trim()) return;
      searched = true;
      choosing = false;
      toolbar.hidden = hint.hidden = true;
      reset.hidden = false;
      title.textContent = 'Kết quả tìm kiếm';
      search.disabled = true;
      results.textContent = 'Đang kiểm tra nguồn xem chung…';
      try {
        const [primary, fallback] = await Promise.allSettled([
          fetchJson(buildSearchUrl(keyword.value), { signal: AbortSignal.timeout(4000) }),
          fetchJson(buildKkSearchUrl(keyword.value, 12), { signal: AbortSignal.timeout(6000) }),
        ]);
        if (primary.status === 'rejected' && fallback.status === 'rejected') throw fallback.reason;
        const catalog = primary.value?.items || [];
        const movies = fallback.value?.data?.items || [];
        // Giữ thứ tự NguonC, dùng slug KKPhim để mở đúng nguồn HLS.
        const candidates = new Map();
        for (const source of catalog.slice(0, 12)) {
          const matched = movies.find((m) => sameRoomMovie(m, source));
          const candidate = matched || source;
          candidates.set(candidate.slug, candidate);
        }
        for (const movie of movies) candidates.set(movie.slug, movie);
        const matches = await Promise.allSettled([...candidates.values()].map(async (movie, index) => {
          if (!/^[a-z0-9_-]+$/i.test(movie.slug || '')) return null;
          const detail = await fetchJson(buildKkFilmUrl(movie.slug), { signal: AbortSignal.timeout(6000) });
          const item = roomCardMovie({ ...movie, ...detail.movie }, catalog);
          const servers = normalizeKkEpisodes(detail.episodes, { forRoom: true });
          const available = await Promise.all(servers.map((s) => hasPlaylist(s.items[0].hls)));
          const playable = servers.filter((_, index) => available[index]);
          if (!playable.length) return null;
          return createCard(item, { index, onPick: () => choose(item, playable) });
        }));
        const buttons = matches.map((result) => result.value).filter(Boolean);
        if (!searched) return;
        results.replaceChildren(el('div', { className: 'movie-grid' }, ...buttons));
        if (!buttons.length) results.textContent = 'Chưa tìm thấy phim có nguồn xem chung khả dụng. Hãy thử tên khác.';
      } catch (err) {
        if (searched) results.textContent = 'Không tìm được phim. ' + err.message;
      } finally {
        search.disabled = false;
      }
    } }, icon('find', 19), keyword, search);

    function choose(movie, servers) {
      choosing = true;
      toolbar.hidden = hint.hidden = true;
      const episodes = el('select', { className: 'pill', 'aria-label': 'Tập bắt đầu' });
      const sources = el('select', { className: 'pill', 'aria-label': 'Bản phát', onchange: showEpisodes },
        servers.map((s) => el('option', { value: s.server_name }, s.server_name)));
      function showEpisodes() {
        episodes.replaceChildren(...servers[sources.selectedIndex].items
          .map((ep) => el('option', { value: ep.slug }, 'Tập ' + ep.name)));
      }
      showEpisodes();
      const confirm = el('button', { className: 'btn btn-primary', onclick: async () => {
        if (!authUser) return openAuthDialog();
        confirm.disabled = true;
        const ep = servers[sources.selectedIndex].items[episodes.selectedIndex];
        const body = { slug: movie.slug, server: sources.value, episode: ep.slug };
        try {
          if (!await hasPlaylist(ep.hls)) throw new Error('Tập này không tải được. Hãy chọn tập hoặc bản phát khác.');
          if (!confirm.isConnected) return;
          if (!path) return await createWatchRoom(confirm, body);
          await apiFetch(path, { method: 'PATCH', body });
          confirm.textContent = 'Đang mở phim…';
        } catch (err) {
          toast(err.message);
          confirm.disabled = false;
        }
      } }, path ? 'Chọn phim này' : 'Tạo phòng xem phim này');
      const cards = results.firstElementChild;
      const back = el('button', { className: 'pill', onclick: () => {
        choosing = false;
        if (searched) results.replaceChildren(cards);
        else resetPicks();
        cards.querySelector('button')?.focus();
      } }, icon('chevL', 14), 'Đổi phim');
      results.replaceChildren(el('div', { className: 'room-choice' },
        el('div', { className: 'card-poster' }, cardImage(movie, movie.alternatePoster)),
        el('div', { className: 'modal-info' },
          el('div', { className: 'server-bar' }, back),
          el('h2', {}, movie.name),
          el('p', { className: 'modal-meta' }, [movie.year, movie.language, movie.current_episode].filter(Boolean).join(' · ')),
          el('div', { className: 'server-bar' }, sources, episodes), confirm)));
      sources.focus();
    }

    const picker = el('div', { className: 'room-picker' },
      el('div', { className: 'picker-head' }, title, guest ? null : form), reset, toolbar, hint, results);
    return { picker, updatePicks };
  }

  async function renderRoom(id) {
    const path = '/api/rooms/' + id;
    const key = recentRoomKey();
    function forgetRoom() {
      if (readStore(key)[0] === id) writeStore(key, []);
    }
    const page = el('section', { className: 'film-page' });
    const status = el('p', { role: 'status' }, 'Đang vào phòng…');
    const video = el('video', { playsinline: true });
    const stage = el('div', { className: 'player-stage' }, video);
    const heading = el('h1', { className: 'modal-title' }, 'Phòng xem chung');
    page.classList.add('watch-room');
    const waiting = el('div', { className: 'watch-wait' });
    const viewers = el('span', { className: 'room-count' });
    const actions = el('div', { className: 'watch-actions' });
    const media = el('div', { className: 'room-media' }, waiting);
    page.append(status);
    appEl.replaceChildren(page);
    let timer, hls, episode, room, items;
    let heartbeat, ballot;
    let stopped = false;
    leaveRoom = () => {
      stopped = true;
      leaveRoom = null;
      clearTimeout(timer);
      clearInterval(heartbeat);
      hls?.destroy();
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
    function fail(message) {
      if (stopped) return;
      leaveRoom();
      status.textContent = message;
      page.replaceChildren(status, el('button', { className: 'pill', onclick: handleRoute }, 'Thử lại'),
        el('a', { className: 'pill', href: '#home' }, 'Trang chủ'));
    }

    const label = el('strong');
    const grid = el('div', { className: 'ep-grid' });
    const enable = el('button', { className: 'btn btn-primary', onclick: () => {
      video.muted = false;
      if (roomPlayback(room, performance.now() - received).playing) video.play().catch(() => { enable.hidden = false; });
      enable.hidden = true;
    } }, 'Bật âm thanh');
    function selectEpisode(slug) {
      const ep = items.find((item) => item.slug === slug);
      if (!ep) return fail('Không tìm thấy nguồn xem chung cho tập này.');
      episode = slug;
      label.textContent = room.server + ' · Tập ' + ep.name;
      for (const btn of grid.children) btn.classList.toggle('active', btn.dataset.slug === slug);
      if (hls) hls.loadSource(ep.hls);
      else video.src = ep.hls;
    }

    // Serialize writes so a slow play request cannot overtake a later pause.
    let writes = Promise.resolve();
    let buffering = false;
    function publish(position = video.currentTime, playing = !video.paused && !buffering) {
      if (stopped) return;
      const body = { episode, position, playing };
      writes = writes.then(async () => {
        if (stopped) return;
        try {
          await apiFetch(path, { method: 'PUT', body });
          status.textContent = 'Bạn là chủ phòng · Chỉ bạn có thể điều khiển';
        } catch (err) {
          if (err.status === 401 || err.status === 403) fail(err.message);
          else status.textContent = 'Mất kết nối. Đang thử lại…';
        }
      });
    }

    let received;
    function follow() {
      if (stopped || video.readyState < 1) return;
      const { position, playing } = roomPlayback(room, performance.now() - received);
      if (Math.abs(video.currentTime - position) > (playing ? 1 : 0.25)) video.currentTime = position;
      if (!playing) video.pause();
      else if (video.paused && !video.ended) video.play().catch(() => {
        if (!room.host) enable.hidden = false;
      });
    }
    const log = el('div', { className: 'chat-log', role: 'log', 'aria-label': 'Tin nhắn trong phòng', tabindex: 0 });
    const identity = el('small');
    const input = el('input', { placeholder: 'Nhắn vào phòng…', 'aria-label': 'Tin nhắn', maxlength: 300, required: true, autocomplete: 'off' });
    const send = el('button', { className: 'btn btn-primary', type: 'submit', 'aria-label': 'Gửi' }, icon('send', 18), 'Gửi');
    const form = el('form', { className: 'chat-form', onsubmit: async (event) => {
      event.preventDefault();
      const message = input.value.trim();
      if (!message || send.disabled) return;
      send.disabled = true;
      try {
        await apiFetch(path + '/chat', { method: 'POST', body: { message } });
        if (input.value.trim() === message) input.value = '';
        input.focus();
      } catch (err) {
        toast(err.message);
      } finally {
        send.disabled = false;
      }
    } }, input, send);
    let lastMessage = 0;
    function updateChat(state) {
      viewers.textContent = state.viewers + (state.slug ? ' người đang xem' : ' người trong phòng');
      identity.textContent = 'Bạn là ' + state.name;
      if (!state.messages.length) return;
      const atBottom = log.scrollHeight - log.clientHeight - log.scrollTop < 32;
      for (const msg of state.messages) {
        log.append(el('div', { className: 'chat-row' },
          el('span', { 'aria-hidden': 'true' }, msg.host ? icon('play', 14) : icon('group', 16)),
          el('p', {}, el('strong', {}, msg.name, msg.host ? el('small', {}, 'Chủ phòng') : null), msg.message)));
        lastMessage = msg.id;
        if (log.childElementCount > 50) log.firstChild.remove();
      }
      if (atBottom) log.scrollTop = log.scrollHeight;
    }
    async function poll() {
      try {
        const next = await apiFetch(path + '?after=' + lastMessage);
        if (stopped) return;
        if (next.host !== room.host) return handleRoute();
        updateChat(next);
        if (!next.slug) ballot?.updatePicks(next);
        room = next;
        received = performance.now();
        if (!room.slug) {
          status.textContent = room.host ? 'Mời bạn bè vào phòng rồi chọn phim để bắt đầu.' : 'Đang chờ chủ phòng chọn phim…';
        } else if (!episode) {
          await startMovie().catch((err) => fail(err.message));
        } else if (!room.host) {
          status.textContent = roomPlayback(room).offline ? 'Đang chờ chủ phòng kết nối lại…'
            : room.playing ? 'Đang xem cùng chủ phòng' : 'Chủ phòng đang tạm dừng';
          if (room.episode !== episode) selectEpisode(room.episode);
          else follow();
        }
      } catch (err) {
        if (err.status === 404) forgetRoom();
        if (err.status === 404 || err.status === 401) return fail(err.message);
        if (!room.host) video.pause();
        status.textContent = 'Mất kết nối. Đang thử lại…';
      }
      if (!stopped) timer = setTimeout(poll, 1200);
    }

    async function startMovie() {
      const data = await fetchJson(buildKkFilmUrl(room.slug));
      if (stopped) return;
      items = normalizeKkEpisodes(data.episodes, { forRoom: true }).find((s) => s.server_name === room.server)?.items || [];
      // Chrome có thể báo "maybe" cho HLS nhưng vẫn từ chối playlist của KKPhim.
      const nativeHls = video.canPlayType('application/vnd.apple.mpegurl');
      if (window.MediaSource || !nativeHls) {
        if (!window.Hls) await new Promise((resolve, reject) => {
          document.head.append(el('script', {
            src: 'https://cdn.jsdelivr.net/npm/hls.js@1.7.5/dist/hls.min.js',
            crossorigin: 'anonymous',
            integrity: 'sha384-OYXwUsBNRex9vwWB4Qxhv5BJQXmysScivKT6Q/AC3xiCOcczxtUcVMrTZ4DbM7M2',
            onload: resolve, onerror: () => nativeHls ? resolve() : reject(new Error('Không tải được trình phát HLS.')),
          }));
        });
        if (stopped) return;
      }
      if (window.Hls?.isSupported()) {
        hls = new window.Hls();
        hls.on(window.Hls.Events.ERROR, (_, error) => {
          if (error.fatal) fail('Không tải được luồng xem chung từ KKPhim.');
        });
        hls.attachMedia(video);
      } else if (!nativeHls) {
        return fail('Trình duyệt chưa hỗ trợ HLS.');
      }
      video.onerror = () => fail('Không phát được video trên thiết bị này.');
      // An opened iframe is not evidence of completion. Only count actually played HLS ranges.
      video.addEventListener('ended', () => {
        if (stopped || !Number.isFinite(video.duration) || !video.duration) return;
        let viewed = 0;
        for (let i = 0; i < video.played.length; i++) viewed += video.played.end(i) - video.played.start(i);
        if (viewed < .9 * video.duration) return;
        const progressKey = key + ':episodes:' + room.slug;
        const seen = [...new Set([...readStore(progressKey), episode])];
        writeStore(progressKey, seen);
        const complete = data.movie.type === 'single' || (data.movie.status === 'completed' &&
          items.length >= (parseInt(data.movie.episode_total, 10) || 1) && items.every((ep) => seen.includes(ep.slug)));
        if (complete) {
          const finished = key + ':finished';
          writeStore(finished, [...new Set([room.slug, ...readStore(finished)])].slice(0, 200));
        }
      });
      heading.textContent = data.movie.name;
      status.textContent = 'Đang đồng bộ với chủ phòng…';
      waiting.replaceWith(stage);
      label.hidden = false;
      if (room.host) {
        video.controls = true;
        grid.hidden = false;
        status.textContent = 'Bạn là chủ phòng · Chỉ bạn có thể điều khiển';
        for (const ep of items) {
          grid.append(el('button', { className: 'ep-btn', dataset: { slug: ep.slug }, onclick: () => {
            if (episode === ep.slug) return;
            video.pause();
            selectEpisode(ep.slug);
            publish(0, false);
          } }, ep.name));
        }
        video.addEventListener('loadedmetadata', follow, { once: true });
        for (const event of ['playing', 'pause', 'seeked', 'waiting', 'ended']) {
          video.addEventListener(event, () => {
            if (event === 'waiting') buffering = true;
            if (event === 'playing') buffering = false;
            publish();
          });
        }
        heartbeat = setInterval(() => publish(), 10000);
      } else {
        video.muted = true;
        controls.append(enable, el('button', { className: 'pill', onclick: () => {
          if (video.requestFullscreen) video.requestFullscreen().catch(() => toast('Không thể mở toàn màn hình.'));
          else video.webkitEnterFullscreen?.();
        } }, icon('screen'), 'Toàn màn hình'));
        video.addEventListener('loadedmetadata', follow);
      }
      selectEpisode(room.episode);
    }

    const controls = el('div', { className: 'watch-actions' });
    const chat = el('section', { className: 'room-chat' },
      el('h2', {}, icon('message', 20), 'Trò chuyện'), log,
      el('div', { className: 'chat-compose' }, identity, form));
    const toggle = el('button', { className: 'pill', 'aria-expanded': 'true', onclick: () => {
      chat.hidden = !chat.hidden;
      toggle.setAttribute('aria-expanded', String(!chat.hidden));
      toggle.replaceChildren(icon('message'), chat.hidden ? 'Mở chat' : 'Ẩn chat');
    } }, icon('message'), 'Ẩn chat');
    try {
      room = await apiFetch(path).catch((err) => {
        if (err.status === 404) forgetRoom();
        throw err;
      });
      if (stopped) return;
      writeStore(key, [id]);
      received = performance.now();
      label.hidden = grid.hidden = true;
      const leave = el('a', { className: 'pill', href: '#watch' }, icon('leave'), 'Rời phòng');
      const details = el('div', { className: 'room-details' }, label, status, controls, grid);
      media.append(details);
      page.replaceChildren(el('div', { className: 'room-head' },
        el('div', {}, el('div', { className: 'room-meta' }, icon('group'), viewers, room.host ? 'Chủ phòng' : 'Khách'), heading),
        actions), el('div', { className: 'room-body' }, media, chat));
      actions.append(toggle, leave);
      if (room.host) {
        actions.prepend(el('button', { className: 'btn btn-primary', onclick: async () => {
          try {
            await navigator.clipboard.writeText(location.href);
            toast('Đã sao chép link mời');
          } catch {
            window.prompt('Sao chép link mời', location.href);
          }
        } }, icon('link'), 'Sao chép link mời'));
        details.append(el('button', { className: 'room-close', onclick: async () => {
          if (!window.confirm('Đóng phòng cho tất cả mọi người? Bạn sẽ không thể quay lại phòng này.')) return;
          try {
            await apiFetch(path, { method: 'DELETE' });
            forgetRoom();
            if (!stopped) location.hash = '#home';
          } catch (err) { toast(err.message); }
        } }, icon('x'), 'Đóng phòng'));
      }
      updateChat(room);
      if (room.slug) await startMovie();
      else {
        ballot = roomMoviePicker(path, null, room);
        waiting.append(ballot.picker);
      }
      if (!stopped) poll();
    } catch (err) {
      fail(err.message);
    }
  }

  function syncNavActive(route) {
    document.querySelectorAll('.nav-links a').forEach((a) => {
      const target = a.dataset.route;
      const isMatch =
        (route.view === 'home' && target === 'home') ||
        ((route.view === 'watch' || route.view === 'room') && target === 'watch') ||
        (route.view === 'mylist' && target === 'mylist') ||
        (route.view === 'leaderboard' && target === 'leaderboard') ||
        (route.view === 'schedule' && target === 'schedule') ||
        (route.view === 'list' && target === `list/${route.path}`);
      a.classList.toggle('active', isMatch);
    });
    filterBar.hidden = !(route.view === 'list' || route.view === 'search');
    if (route.view === 'search') setSearchOpen(true);
    else closeSearch();
    filterSelects.forEach((sel) => {
      sel.value = route.view === 'list' && [...sel.options].some((o) => o.value === route.path) ? route.path : '';
    });
  }

  // Route change: move focus to the new page heading instead of re-announcing #app.
  // TV: luôn có một ô được chọn sẵn; quay lại từ trang phim thì chọn đúng phim vừa mở.
  function focusFirstTv() {
    const opened = prevView !== 'film' && lastFilmSlug
      ? appEl.querySelector(`a.card[href="#film/${encodeURIComponent(lastFilmSlug)}"]`) : null;
    const target = opened || appEl.querySelector('.tv-full')
      || appEl.querySelector('.btn-primary, .card, .ep-btn') || appEl.querySelector('button, a[href]');
    target?.focus({ preventScroll: true });
    return Boolean(target);
  }

  function setupTv() {
    const SCOPES = 'dialog, #app, .header';
    const KEYS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
    const FOCUSABLE = 'a[href]:not(.skip-link), button:enabled, input:enabled, select:enabled, textarea:enabled, video[controls], iframe, [tabindex="0"]';
    document.addEventListener('keydown', (e) => {
      const dir = KEYS[e.key];
      if (!dir || document.fullscreenElement) return;
      const active = document.activeElement;
      const horizontal = dir === 'left' || dir === 'right';
      const keepsArrows = active.tagName === 'VIDEO' || (/^(INPUT|TEXTAREA)$/.test(active.tagName) && active.value);
      // Chặn phím tắt ←/→ đổi tập và phần cuộn mặc định.
      e.stopImmediatePropagation();
      if (horizontal && keepsArrows) return;
      e.preventDefault();
      const dialog = document.querySelector('dialog[open]');
      if (active === document.body && !dialog && focusFirstTv()) return;
      const nodes = [...(dialog || document).querySelectorAll(FOCUSABLE)].filter((n) => n !== active && n.getClientRects().length);
      const scope = active.closest(SCOPES);
      const pick = (list) => list[pickSpatial(active.getBoundingClientRect(), list.map((n) => n.getBoundingClientRect()), dir)];
      const next = pick(nodes.filter((n) => n.closest(SCOPES) === scope)) || (horizontal ? null : pick(nodes));
      if (!next) return;
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    }, true);
    // App Android gọi khi bấm Back; true = đã xử lý trong trang, không lùi lịch sử.
    window.tvBack = () => {
      const dialog = document.querySelector('dialog[open]');
      if (dialog) {
        dialog.close();
        return true;
      }
      return document.activeElement?.tagName === 'IFRAME' && focusFirstTv();
    };
  }

  function focusHeading() {
    if (document.activeElement === searchInput) return;
    if (isTv && focusFirstTv()) return;
    const heading = appEl.querySelector('h1');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  async function handleRoute() {
    leaveRoom?.();
    const route = parseRoute(location.hash);
    if (['watch', 'room'].includes(route.view) && !document.getElementById('watchStyles')) {
      document.head.append(el('link', { id: 'watchStyles', rel: 'stylesheet', href: 'watch.css' }));
    }
    if (route.view === 'schedule' && !document.getElementById('scheduleStyles')) {
      document.head.append(el('link', { id: 'scheduleStyles', rel: 'stylesheet', href: 'schedule.css' }));
    }
    lastRenderedHash = location.hash;
    syncNavActive(route);
    if (route.view !== 'film') filmControls = null;

    const cameFromFilm = prevView === 'film';
    if (route.view === 'film' && !cameFromFilm) savedScrollY = window.scrollY;
    prevView = route.view;

    const render = async () => {
      try {
        if (route.view === 'room') {
          navEl.classList.remove('over-hero');
          await renderRoom(route.id);
          return;
        }
        if (route.view === 'film') {
          openFilm(route.slug, { autoPlay: true, pushHash: false });
          return;
        }

        lastNonFilmHash = location.hash || '#home';

        if (route.view === 'home') {
          await renderHome();
        } else if (route.view === 'watch') {
          navEl.classList.remove('over-hero');
          appEl.replaceChildren(watchLobby());
        } else if (route.view === 'mylist') {
          renderMyList();
        } else if (route.view === 'leaderboard') {
          await renderLeaderboard();
        } else if (route.view === 'schedule') {
          await renderSchedule(route.tab);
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

    if (route.view === 'room') {
      window.scrollTo({ top: 0, behavior: 'instant' });
    } else if (route.view !== 'film' && cameFromFilm) {
      scrollTopNext = false;
      const target = Number(history.state?.scrollY) || savedScrollY;
      if (target > 0) window.scrollTo({ top: target });
    } else if (scrollTopNext) {
      scrollTopNext = false;
      // instant: ảnh trong grid load xong sẽ hủy smooth scroll giữa đường.
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }

  // Keep mobile search in the existing header row, including during live results.
  let searchOrigin;
  function setSearchOpen(open) {
    navEl.classList.toggle('search-open', open);
    for (const button of [searchToggle, tabSearch]) button?.setAttribute('aria-expanded', String(open));
    const active = open ? 'search' : parseRoute(location.hash).view;
    tabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === active));
  }
  const openSearch = (event) => {
    searchOrigin = event?.currentTarget || searchToggle;
    setSearchOpen(true);
    searchInput.focus();
  };
  const closeSearch = () => {
    clearTimeout(searchTimer);
    setSearchOpen(false);
  };
  function dismissSearch() {
    closeSearch();
    searchInput.blur();
    (searchOrigin || searchToggle)?.focus({ preventScroll: true });
  }
  document.getElementById('searchBack').addEventListener('click', dismissSearch);
  searchToggle?.addEventListener('click', openSearch);
  tabSearch?.addEventListener('click', openSearch);
  searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(searchTimer);
    const kw = searchInput.value.trim();
    searchInput.blur();
    location.hash = kw ? `#search/${encodeURIComponent(kw)}/1` : '#home';
  });
  searchClear.addEventListener('click', () => {
    clearTimeout(searchTimer);
    searchInput.value = '';
    searchClear.hidden = true;
    searchInput.focus();
  });
  function queueSearch(event) {
    clearTimeout(searchTimer);
    searchClear.hidden = !searchInput.value;
    const kw = searchInput.value.trim();
    if (event.isComposing || kw.length < 2) return;
    searchTimer = setTimeout(() => {
      const next = `#search/${encodeURIComponent(kw)}/1`;
      if (location.hash.startsWith('#search/')) {
        history.replaceState(null, '', next);
        handleRoute();
      } else {
        location.hash = next;
      }
    }, 300);
  }
  searchInput.addEventListener('input', queueSearch);
  searchInput.addEventListener('compositionend', queueSearch);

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

  if (isTv) setupTv();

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
      e.preventDefault();
      dismissSearch();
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
      if (['home', 'mylist', 'leaderboard', 'room', 'watch'].includes(route.view)) handleRoute();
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
      if (leaveRoom) handleRoute();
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
    if (['home', 'mylist', 'leaderboard', 'room', 'watch'].includes(route.view)) handleRoute();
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
  if (isTvDevice(navigator.userAgent)) {
    // WebView trên TV 1080p báo rộng 960px (bố cục tablet); ép 1280 để ra bố cục desktop phóng to.
    document.querySelector('meta[name=viewport]').content = 'width=1280';
    document.documentElement.classList.add('tv');
    document.head.append(el('link', { rel: 'stylesheet', href: 'tv.css' }));
  }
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
    roomPlayback,
    pageItems,
    pageOffset,
    extractCategories,
    removeBySlug,
    buildKkFilmUrl,
    buildKkTmdbUrl,
    buildKkSearchUrl,
    normalizeEpKey,
    normalizeKkEpisodes,
    roomCardMovie,
    rankMovies,
    movieTraits,
    isSameMovie,
    pickMappedEpisode,
    mergeUserData,
    isTvDevice,
    pickSpatial,
    rankOf,
    formatViDate,
    formatScheduleDay,
    formatEpisodeTag,
  };
}
