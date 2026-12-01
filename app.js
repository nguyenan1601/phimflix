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
  { title: 'Hoạt hình & Anime', path: 'danh-sach/hoat-hinh' },
  { title: 'Tình cảm lãng mạn', path: 'the-loai/tinh-cam' },
  { title: 'Kinh dị & Giật gân', path: 'the-loai/kinh-di' },
];

const SLUG_ALIAS = { 'hai-huoc': 'phim-hai', 'vien-tuong': 'khoa-hoc-vien-tuong' };
const STORAGE_KEYS = { myList: 'nguonflix_mylist', history: 'nguonflix_history', source: 'nguonflix_source' };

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

function pickCardImg(item) {
  // NguonC: thumb_* is 2:3 portrait (336x504), poster_* is 16:9 landscape (1280x720).
  return (
    safeUrl(item?.thumb_url_webp) ||
    safeUrl(item?.thumb_url) ||
    safeUrl(item?.poster_url_webp) ||
    safeUrl(item?.poster_url) ||
    FALLBACK_IMG
  );
}

function pickHeroImg(item) {
  return (
    safeUrl(item?.poster_url_webp) ||
    safeUrl(item?.poster_url) ||
    safeUrl(item?.thumb_url_webp) ||
    safeUrl(item?.thumb_url) ||
    FALLBACK_IMG
  );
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

async function fetchJson(url) {
  if (cache.has(url)) return cache.get(url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (data && data.status !== undefined && data.status !== 'success' && data.status !== true) {
    throw new Error(data.message || data.msg || 'API error');
  }
  cache.set(url, data);
  return data;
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

const ICONS = {
  play: { d: 'M6 4l14 8-14 8z', fill: true },
  info: { d: 'M12 16v-4m0-4h.01M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z' },
  plus: { d: 'M12 5v14M5 12h14' },
  check: { d: 'M5 13l4 4L19 7' },
  chevL: { d: 'M15 6l-6 6 6 6' },
  chevR: { d: 'M9 6l6 6-6 6' },
  reload: { d: 'M21 12a9 9 0 1 1-2.64-6.36L21 8m0-5v5h-5' },
  ext: { d: 'M14 5h5v5m0-5-8 8M10 6H6a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-4' },
  x: { d: 'M18 6 6 18M6 6l12 12' },
};

function icon(name, size = 15) {
  const def = ICONS[name];
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', def.fill ? 'currentColor' : 'none');
  if (!def.fill) {
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
  }
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', def.d);
  svg.append(p);
  return svg;
}

function initApp() {
  const appEl = document.getElementById('app');
  const navEl = document.getElementById('nav');
  const modal = document.getElementById('movieModal');
  const modalBody = document.getElementById('modalBody');
  const modalClose = document.getElementById('modalClose');
  const searchToggle = document.getElementById('searchToggle');
  const searchForm = document.getElementById('searchForm');
  const searchInput = document.getElementById('searchInput');
  const filterSelects = ['genreSelect', 'countrySelect', 'yearSelect', 'langSelect'].map((id) =>
    document.getElementById(id)
  );

  let lastNonFilmHash = '#home';
  let hasRenderedMain = false;
  let searchTimer = null;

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
  };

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
  }

  function getHistoryEntry(slug) {
    return readStore(STORAGE_KEYS.history).find((x) => x.slug === slug);
  }

  function removeFromStore(key, slug) {
    writeStore(key, removeBySlug(readStore(key), slug));
  }

  function createCard(item, { autoPlay = true, onRemove = null, removeLabel = 'Xóa phim' } = {}) {
    const img = el('img', {
      src: pickCardImg(item),
      alt: item.name || 'Poster phim',
      loading: 'lazy',
      decoding: 'async',
    });
    img.addEventListener('error', () => {
      if (img.src !== FALLBACK_IMG) img.src = FALLBACK_IMG;
    });

    const subParts = [item.year, item.language].filter(Boolean).join(' • ');
    const card = el(
      'button',
      {
        type: 'button',
        className: 'card',
        'aria-label': item.name || 'Xem phim',
        onclick: () => openFilm(item.slug, { autoPlay }),
      },
      el(
        'div',
        { className: 'card-poster' },
        img,
        item.current_episode ? el('span', { className: 'card-ep' }, item.current_episode) : null
      ),
      el(
        'div',
        { className: 'card-body' },
        el('p', { className: 'card-title', title: item.name || '' }, item.name || 'Không rõ tên'),
        el('p', { className: 'card-sub', title: subParts }, subParts || item.original_name || '')
      )
    );

    if (!onRemove) return card;
    const wrap = el(
      'div',
      { className: 'card-wrap' },
      card,
      el(
        'button',
        {
          type: 'button',
          className: 'card-remove',
          title: removeLabel,
          'aria-label': `${removeLabel}: ${item.name || ''}`.trim(),
          onclick: () => onRemove(item, wrap),
        },
        icon('x', 14)
      )
    );
    return wrap;
  }

  function createRow(title, items, moreHash, { autoPlay = true, onRemove = null, removeLabel } = {}) {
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
        el('button', { type: 'button', className: 'rail-btn prev', 'aria-label': 'Cuộn trái', onclick: () => rail.scrollBy({ left: -Math.max(rail.clientWidth * 0.8, 320), behavior: 'smooth' }) }, icon('chevL', 20)),
        rail,
        el('button', { type: 'button', className: 'rail-btn next', 'aria-label': 'Cuộn phải', onclick: () => rail.scrollBy({ left: Math.max(rail.clientWidth * 0.8, 320), behavior: 'smooth' }) }, icon('chevR', 20))
      )
    );
    items.forEach((it) => {
      rail.append(
        createCard(it, {
          autoPlay,
          removeLabel,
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
    return row;
  }

  function setListBtnContent(btn, added) {
    btn.replaceChildren(icon(added ? 'check' : 'plus', 15), added ? 'Đã lưu' : 'Danh sách');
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

    const myBtn = el('button', {
      type: 'button',
      className: 'btn btn-ghost',
      onclick: () => setListBtnContent(myBtn, toggleMyList(movie)),
    });
    setListBtnContent(myBtn, isInMyList(movie.slug));

    return el(
      'section',
      { className: 'hero' },
      el('div', { className: 'hero-media' }, img),
      el(
        'div',
        { className: 'hero-inner' },
        el(
          'div',
          { className: 'hero-content' },
          el('h1', {}, movie.name || ''),
          el(
            'div',
            { className: 'hero-meta' },
            movie.quality ? el('span', { className: 'badge red' }, movie.quality) : null,
            movie.year ? el('span', { className: 'badge' }, movie.year) : null,
            movie.current_episode ? el('span', { className: 'badge green' }, movie.current_episode) : null,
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
          { className: 'rows', style: 'padding: 20px var(--pad-x)' },
          el('div', { className: 'skeleton', style: 'height:220px;margin-bottom:24px' }),
          el('div', { className: 'skeleton', style: 'height:220px' })
        )
      );
    } else {
      const cards = Array.from({ length: 10 }, () => el('div', { className: 'skeleton', style: 'aspect-ratio:2/3' }));
      appEl.append(el('section', { className: 'grid-page' }, el('div', { className: 'movie-grid' }, ...cards)));
    }
  }

  async function renderHome() {
    navEl.classList.add('over-hero');
    renderSkeleton(true);
    hasRenderedMain = true;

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
          removeLabel: 'Xóa khỏi lịch sử xem',
          onRemove: (item) => removeFromStore(STORAGE_KEYS.history, item.slug),
        })
      );
    }

    results.forEach((res, idx) => {
      if (res.status !== 'fulfilled') return;
      const items = res.value?.items || [];
      const row = createRow(HOME_ROWS[idx].title, items, `#list/${HOME_ROWS[idx].path}/1`);
      if (row) rowsWrap.append(row);
    });

    if (!rowsWrap.childElementCount) {
      rowsWrap.append(el('div', { className: 'empty-state' }, 'Không tải được dữ liệu từ phim.nguonc.com. Vui lòng thử lại.'));
    }
    appEl.append(rowsWrap);
  }

  async function renderGrid({ title, url, makePageHash }) {
    navEl.classList.remove('over-hero');
    renderSkeleton(false);
    hasRenderedMain = true;

    try {
      const data = await fetchJson(url);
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
          el('h1', {}, resolvedTitle),
          el('span', { className: 'grid-count' }, `${(pg.total_items || items.length).toLocaleString('vi-VN')} phim`)
        )
      );

      if (!items.length) {
        pageEl.append(el('div', { className: 'empty-state' }, 'Không tìm thấy phim phù hợp.'));
      } else {
        pageEl.append(el('div', { className: 'movie-grid' }, ...items.map((it) => createCard(it))));
        if (pg.total_page > 1) {
          pageEl.append(
            el(
              'nav',
              { className: 'pager', 'aria-label': 'Phân trang' },
              el(
                'button',
                {
                  type: 'button',
                  disabled: pg.current_page <= 1,
                  onclick: () => {
                    location.hash = makePageHash(pg.current_page - 1);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  },
                },
                'Trang trước'
              ),
              el('span', {}, `Trang ${pg.current_page} / ${pg.total_page}`),
              el(
                'button',
                {
                  type: 'button',
                  disabled: pg.current_page >= pg.total_page,
                  onclick: () => {
                    location.hash = makePageHash(pg.current_page + 1);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  },
                },
                'Trang sau'
              )
            )
          );
        }
      }
      appEl.append(pageEl);
    } catch (err) {
      appEl.replaceChildren(
        el('section', { className: 'grid-page' }, el('div', { className: 'empty-state' }, `Lỗi tải danh sách: ${err.message}`))
      );
    }
  }

  function renderMyList() {
    navEl.classList.remove('over-hero');
    hasRenderedMain = true;
    const items = readStore(STORAGE_KEYS.myList);
    appEl.replaceChildren(
      el(
        'section',
        { className: 'grid-page' },
        el(
          'div',
          { className: 'grid-head' },
          el('h1', {}, 'Danh sách của tôi'),
          el('span', { className: 'grid-count' }, `${items.length} phim`)
        ),
        items.length
          ? el(
              'div',
              { className: 'movie-grid' },
              ...items.map((it) =>
                createCard(it, {
                  removeLabel: 'Xóa khỏi danh sách',
                  onRemove: (item) => {
                    removeFromStore(STORAGE_KEYS.myList, item.slug);
                    renderMyList();
                  },
                })
              )
            )
          : el('div', { className: 'empty-state' }, 'Chưa có phim nào. Bấm "+ Danh sách" trong chi tiết phim để lưu.')
      )
    );
  }

  async function openFilm(slug, { autoPlay = false, pushHash = true } = {}) {
    if (!slug) return;
    if (pushHash && location.hash !== `#film/${encodeURIComponent(slug)}`) {
      if (!location.hash.startsWith('#film/')) lastNonFilmHash = location.hash || '#home';
      history.replaceState(null, '', `#film/${encodeURIComponent(slug)}`);
    }

    modalBody.replaceChildren(
      el('div', { className: 'player-stage skeleton' }),
      el('div', { className: 'modal-info' }, el('p', {}, 'Đang tải thông tin phim...'))
    );
    if (!modal.open) modal.showModal();

    try {
      const { movie } = await fetchJson(buildFilmUrl(slug));
      if (!movie) throw new Error('Không tìm thấy phim');
      renderModalContent(movie, autoPlay);
    } catch (err) {
      modalBody.replaceChildren(el('div', { className: 'empty-state' }, `Không tải được phim: ${err.message}`));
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
              { type: 'button', className: 'btn btn-red', onclick: () => playEpisode(currentEp) },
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
            onclick: () => modal.close(),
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

    modalBody.replaceChildren(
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
            el('h2', { className: 'modal-title', id: 'modalTitle' }, movie.name || ''),
            movie.original_name ? el('p', { className: 'modal-orig' }, movie.original_name) : null
          ),
          myBtn
        ),
        el(
          'div',
          { className: 'modal-meta' },
          movie.quality ? el('span', { className: 'badge red' }, movie.quality) : null,
          movie.year ? el('span', { className: 'badge' }, movie.year) : null,
          movie.current_episode ? el('span', { className: 'badge green' }, movie.current_episode) : null,
          movie.time ? el('span', {}, movie.time) : null,
          movie.language ? el('span', {}, movie.language) : null,
          ...extLinks
        ),
        movie.description ? el('p', { className: 'modal-desc' }, movie.description) : null,
        playerNote,
        sourceBar,
        serverBar,
        epGrid,
        el(
          'div',
          { className: 'detail-grid' },
          cats.genres.length ? el('div', {}, el('strong', {}, 'Thể loại: '), ...makeTagLinks(cats.genres, 'the-loai')) : null,
          cats.countries.length ? el('div', {}, el('strong', {}, 'Quốc gia: '), ...makeTagLinks(cats.countries, 'quoc-gia')) : null,
          movie.director ? el('div', {}, el('strong', {}, 'Đạo diễn: '), movie.director) : null,
          movie.casts ? el('div', {}, el('strong', {}, 'Diễn viên: '), movie.casts) : null
        )
      )
    );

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
        (route.view === 'list' && target === `list/${route.path}`);
      a.classList.toggle('active', isMatch);
    });
    filterSelects.forEach((sel) => {
      sel.value = route.view === 'list' && [...sel.options].some((o) => o.value === route.path) ? route.path : '';
    });
  }

  async function handleRoute() {
    const route = parseRoute(location.hash);
    syncNavActive(route);

    if (route.view === 'film') {
      if (!hasRenderedMain) await renderHome();
      openFilm(route.slug, { autoPlay: true, pushHash: false });
      return;
    }

    if (modal.open) modal.close();
    lastNonFilmHash = location.hash || '#home';

    if (route.view === 'home') {
      await renderHome();
    } else if (route.view === 'mylist') {
      renderMyList();
    } else if (route.view === 'search') {
      searchInput.value = route.keyword;
      if (!route.keyword.trim()) {
        location.hash = '#home';
        return;
      }
      await renderGrid({
        title: `Kết quả cho "${route.keyword}"`,
        url: buildSearchUrl(route.keyword, route.page),
        makePageHash: (p) => `#search/${encodeURIComponent(route.keyword)}/${p}`,
      });
    } else if (route.view === 'list') {
      const known = HOME_ROWS.find((r) => r.path === route.path);
      await renderGrid({
        title: known?.title || '',
        url: buildListUrl(route.path, route.page),
        makePageHash: (p) => `#list/${route.path}/${p}`,
      });
    }
  }

  // Close modal: clear iframe so audio stops immediately and restore non-film hash.
  modal.addEventListener('close', () => {
    modalBody.replaceChildren();
    clearTimeout(loadTimer);
    autoKk = false;
    if (location.hash.startsWith('#film/')) {
      history.replaceState(null, '', lastNonFilmHash || '#home');
    }
    if (location.hash === '#mylist') renderMyList();
  });
  modalClose.addEventListener('click', () => modal.close());
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.close();
  });

  // Search toggle on mobile + live debounce + submit.
  searchToggle?.addEventListener('click', () => {
    const open = navEl.classList.toggle('search-open');
    searchToggle.setAttribute('aria-expanded', String(open));
    if (open) searchInput.focus();
  });
  searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(searchTimer);
    const kw = searchInput.value.trim();
    location.hash = kw ? `#search/${encodeURIComponent(kw)}/1` : '#home';
  });
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const kw = searchInput.value.trim();
    if (!kw) return;
    searchTimer = setTimeout(() => {
      location.hash = `#search/${encodeURIComponent(kw)}/1`;
    }, 450);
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

  window.addEventListener('hashchange', handleRoute);
  handleRoute();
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
    extractCategories,
    removeBySlug,
    buildKkFilmUrl,
    buildKkTmdbUrl,
    buildKkSearchUrl,
    normalizeEpKey,
    normalizeKkEpisodes,
    isSameMovie,
    pickMappedEpisode,
  };
}
