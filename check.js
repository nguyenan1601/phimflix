const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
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
  roomPlayback,
  roomCardMovie,
  movieTraits,
  rankMovies,
  isSameMovie,
  pickMappedEpisode,
  mergeUserData,
  rankOf,
} = require('./app.js');

// ---------------------------------------------------------------------------
// Design-system guards: no build step, so lint the two source files here.
// ---------------------------------------------------------------------------
const readSrc = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const baseCss = readSrc('style.css');
const watchCss = readSrc('watch.css');
const cssSrc = baseCss + '\n' + watchCss;
const jsSrc = readSrc('app.js');

assert.ok(Buffer.byteLength(watchCss) < 12 * 1024, 'watch.css vượt 12KB');
const rootEnd = cssSrc.indexOf('\n}', cssSrc.indexOf(':root')) + 2;
const rootBlock = cssSrc.slice(0, rootEnd);
const cssBody = cssSrc.slice(rootEnd);

const defined = new Set([...rootBlock.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]));
const used = new Set([...cssSrc.matchAll(/var\(--([\w-]+)/g)].map((m) => m[1]));
const undef = [...used].filter((v) => !defined.has(v));
assert.deepEqual(undef, [], `style.css dùng token chưa định nghĩa: ${undef.join(', ')}`);

const strayColors = cssBody.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) || [];
assert.deepEqual(strayColors, [], `style.css còn màu hardcode ngoài :root: ${strayColors.join(', ')}`);

const jsNoInlineSvg = jsSrc.replace(/<svg[\s\S]*?<\/svg>/g, '');
const jsHex = jsNoInlineSvg.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
assert.deepEqual(jsHex, [], `app.js còn mã màu hardcode: ${jsHex.join(', ')}`);

const styled = new Set([...cssSrc.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]));
const jsOnlyHooks = new Set(['js-kk-fallback']);
const classLits = new Set();
for (const m of jsSrc.matchAll(/className:\s*(?:`([^`]+)`|'([^']+)'|"([^"]+)")/g)) {
  (m[1] || m[2] || m[3])
    .replace(/\$\{[^}]*\}/g, ' ')
    .split(/\s+/)
    .forEach((c) => c && classLits.add(c));
}
const unstyled = [...classLits].filter((c) => !styled.has(c) && !jsOnlyHooks.has(c));
assert.deepEqual(unstyled, [], `class sinh ra trong app.js chưa có CSS: ${unstyled.join(', ')}`);

assert.ok(!/\binnerHTML\b/.test(jsSrc), 'app.js không được dùng innerHTML');
assert.ok(Buffer.byteLength(baseCss) < 40960, `style.css vượt 40KB (${Buffer.byteLength(baseCss)}B)`);

// ---------------------------------------------------------------------------

// Member ranks by points
assert.deepEqual(rankOf(0), { label: 'Thường', key: 'member', min: 0, next: 50 });
assert.deepEqual(rankOf(49).label, 'Thường');
assert.deepEqual(rankOf(50), { label: 'Bạc', key: 'silver', min: 50, next: 200 });
assert.deepEqual(rankOf(200).label, 'Vàng');
assert.deepEqual(rankOf(500), { label: 'Kim cương', key: 'diamond', min: 500, next: null });
assert.equal(rankOf(-5).label, 'Thường');
assert.equal(rankOf('abc').label, 'Thường');
assert.equal(rankOf(999).key, 'diamond');

// URL security validation
assert.equal(safeUrl('https://embed10.streamc.xyz/embed.php?hash=abc', { httpsOnly: true }), 'https://embed10.streamc.xyz/embed.php?hash=abc');
assert.equal(safeUrl('javascript:alert(1)', { httpsOnly: true }), '');
assert.equal(safeUrl('http://insecure.example/x', { httpsOnly: true }), '');
assert.equal(safeUrl('http://ok.example/img.png'), 'http://ok.example/img.png');
assert.equal(safeUrl(''), '');

// Vietnamese slugify + NguonC aliases
assert.equal(slugifyVi('Hành động'), 'hanh-dong');
assert.equal(slugifyVi('Hàn Quốc'), 'han-quoc');
assert.equal(slugifyVi('Hài hước'), 'phim-hai');
assert.equal(slugifyVi('Định dạng'), 'dinh-dang');

// Image selection & fallback (NguonC: thumb = 2:3 portrait, poster = 16:9 landscape)
assert.equal(
  pickCardImg({ thumb_url_webp: 'https://img.nguonc.com/t.webp', poster_url_webp: 'https://img.nguonc.com/p.webp' }),
  '/api/nc-img?url=https%3A%2F%2Fimg.nguonc.com%2Ft.webp'
);
assert.equal(
  pickHeroImg({ poster_url: '', poster_url_webp: 'https://img.nguonc.com/p.webp', thumb_url: 'https://img.nguonc.com/t.png' }),
  '/api/nc-img?url=https%3A%2F%2Fimg.nguonc.com%2Fp.webp'
);
assert.equal(pickCardImg({ thumb_url_webp: 'https://cdn.khac.example/t.webp' }), 'https://cdn.khac.example/t.webp');
assert.ok(pickCardImg({}).startsWith('data:image/svg+xml'));

// Endpoint builders
assert.equal(buildListUrl('danh-sach/phim-le', 2), 'https://phim.nguonc.com/api/films/danh-sach/phim-le?page=2');
assert.equal(buildListUrl('/phim-moi-cap-nhat/', -5), 'https://phim.nguonc.com/api/films/phim-moi-cap-nhat?page=1');
assert.equal(buildSearchUrl('lạc lối', 3), 'https://phim.nguonc.com/api/films/search?keyword=l%E1%BA%A1c%20l%E1%BB%91i&page=3');
assert.equal(buildFilmUrl('van-vu-vuong'), 'https://phim.nguonc.com/api/film/van-vu-vuong');

// Hash route parsing
assert.deepEqual(parseRoute(''), { view: 'home' });
assert.deepEqual(parseRoute('#mylist'), { view: 'mylist' });
assert.deepEqual(parseRoute('#leaderboard'), { view: 'leaderboard' });
assert.deepEqual(parseRoute('#film/van-vu-vuong'), { view: 'film', slug: 'van-vu-vuong' });
assert.deepEqual(parseRoute('#list/danh-sach/phim-le/4'), { view: 'list', path: 'danh-sach/phim-le', page: 4 });
assert.deepEqual(parseRoute('#list/the-loai/hanh-dong'), { view: 'list', path: 'the-loai/hanh-dong', page: 1 });
assert.deepEqual(parseRoute('#list/nam-phat-hanh/2026'), { view: 'list', path: 'nam-phat-hanh/2026', page: 1 });
assert.deepEqual(parseRoute('#list/nam-phat-hanh/2026/3'), { view: 'list', path: 'nam-phat-hanh/2026', page: 3 });
assert.deepEqual(parseRoute('#list/phim-moi-cap-nhat/2'), { view: 'list', path: 'phim-moi-cap-nhat', page: 2 });
assert.deepEqual(parseRoute('#search/tokyo%20revengers/2'), { view: 'search', keyword: 'tokyo revengers', page: 2 });

// Pagination window
assert.deepEqual(pageItems(1, 5), [1, 2, 3, 4, 5]);
assert.deepEqual(pageItems(1, 100), [1, 2, '…', 100]);
assert.deepEqual(pageItems(50, 100), [1, '…', 49, 50, 51, '…', 100]);
assert.deepEqual(pageItems(100, 100), [1, '…', 99, 100]);
assert.deepEqual(pageItems(3, 7), [1, 2, 3, 4, 5, 6, 7]);
assert.deepEqual(pageItems(4, 8), [1, '…', 3, 4, 5, '…', 8]);

// 12 phim/trang UI trên nền API 10 phim/trang: mỗi trang UI lấy 2 trang API liền nhau
assert.deepEqual(pageOffset(0), { apiPage: 1, offset: 0 });
assert.deepEqual(pageOffset(1), { apiPage: 1, offset: 0 });
assert.deepEqual(pageOffset(2), { apiPage: 2, offset: 2 });
assert.deepEqual(pageOffset(3), { apiPage: 3, offset: 4 });
assert.deepEqual(pageOffset(5), { apiPage: 5, offset: 8 });
assert.deepEqual(pageOffset(6), { apiPage: 7, offset: 0 });

// Category extraction
assert.deepEqual(
  extractCategories({
    1: { group: { name: 'Định dạng' }, list: [{ name: 'Phim bộ' }] },
    2: { group: { name: 'Thể loại' }, list: [{ name: 'Hành động' }, { name: 'Cổ trang' }] },
    4: { group: { name: 'Quốc gia' }, list: [{ name: 'Hàn Quốc' }] },
  }),
  { formats: ['Phim bộ'], genres: ['Hành động', 'Cổ trang'], years: [], countries: ['Hàn Quốc'] }
);

// Remove by slug (history / my list)
assert.deepEqual(
  removeBySlug([{ slug: 'a' }, { slug: 'b' }, { slug: 'c' }], 'b'),
  [{ slug: 'a' }, { slug: 'c' }]
);
assert.deepEqual(removeBySlug(null, 'a'), []);

// KKPhim fallback source
assert.equal(buildKkFilmUrl('van-vu-vuong'), 'https://phimapi.com/phim/van-vu-vuong');
assert.equal(buildKkTmdbUrl('tv', 301354), 'https://phimapi.com/tmdb/tv/301354');
assert.equal(buildKkSearchUrl('lạc lối', 3), 'https://phimapi.com/v1/api/tim-kiem?keyword=l%E1%BA%A1c%20l%E1%BB%91i&limit=3');

assert.equal(normalizeEpKey('Tập 04', 'tap-04'), '4');
assert.equal(normalizeEpKey('5', 'tap-5'), '5');
assert.equal(normalizeEpKey('FULL', 'full'), 'full');
assert.equal(normalizeEpKey('Hoàn tất (12/12)', 'tap-12'), '12');

const kkServers = normalizeKkEpisodes([
  {
    server_name: 'Vietsub',
    server_data: [
      { name: 'Tập 01', slug: 'tap-01', link_embed: 'https://player.phimapi.com/player/?url=a', link_m3u8: 'https://a.kvp726.com/a.m3u8' },
      { name: 'Tập 02', slug: 'tap-02', link_embed: 'http://insecure.example/x' },
    ],
  },
  { server_name: '', server_data: [] },
]);
assert.equal(kkServers.length, 1);
assert.equal(kkServers[0].server_name, 'KKPhim · Vietsub');
assert.deepEqual(kkServers[0].items.map((e) => e.name), ['01']);
assert.equal(kkServers[0].items[0].hls, 'https://a.kvp726.com/a.m3u8');
const roomId = '81d29fd8-72dc-4d5a-a905-ba5f5d20c830';
const now = Date.UTC(2026, 11, 30);
const picks = [
  { slug: 'a', category: [{ name: 'Tình Cảm' }], country: [{ name: 'Hàn Quốc' }], actor: ['Kim'], plays: 1 },
  { slug: 'b', category: [{ name: 'Hành Động' }], country: [{ name: 'Mỹ' }], actor: ['Sam'], plays: 100 },
];
const taste = movieTraits({
  category: {
    1: { group: { name: 'Thể loại' }, list: [{ name: 'Tình cảm' }] },
    2: { group: { name: 'Quốc gia' }, list: [{ name: 'Hàn Quốc' }] },
  },
  casts: 'Kim, Lee',
});
assert.deepEqual(taste, { genres: ['tinh-cam'], countries: ['han-quoc'], actors: ['kim', 'lee'] });
const recentWatch = { ...taste, slug: 'old', updatedAt: now };
const olderWatch = { ...movieTraits(picks[1]), updatedAt: now - 90 * 86400000 };
assert.equal(rankMovies(picks, [], [])[0].slug, 'b');
assert.equal(rankMovies(picks, [], [taste])[0].slug, 'a');
assert.equal(rankMovies(picks, [recentWatch, olderWatch], [], [], now)[0].slug, 'a');
assert.deepEqual(rankMovies(picks, [recentWatch], [], ['a']).map((m) => m.slug), ['b']);
assert.deepEqual(parseRoute('#watch'), { view: 'watch' });
assert.deepEqual(parseRoute('#room/' + roomId), { view: 'room', id: roomId });
assert.notEqual(parseRoute('#room/not-a-room').view, 'room');
const roomEpisodes = normalizeKkEpisodes([{ server_name: 'A', server_data: [
  { slug: 'one', link_m3u8: 'https://example.org/one.m3u8' },
  { slug: 'two', link_embed: 'https://example.org/two', link_m3u8: 'http://example.org/two.m3u8' },
] }], { forRoom: true });
assert.deepEqual(roomEpisodes[0].items.map((e) => e.slug), ['one']);
const playing = { playing: 1, now: 3000, updated: 1000, position: 5 };
assert.deepEqual(roomPlayback(playing, 500), { playing: true, position: 7.5, offline: false });
assert.deepEqual(roomPlayback(playing, 28000), { playing: false, position: 35, offline: true });
assert.equal(roomPlayback({ ...playing, playing: 0 }, 900).position, 5);
assert.equal(roomCardMovie({ name: 'KK', slug: 'kk', tmdb: { id: 1 } },
  [{ name: 'NC', slug: 'nc', tmdb: { id: 1 } }]).slug, 'kk');

assert.equal(isSameMovie({ tmdb: { id: '301354' } }, { tmdb: { id: 301354 } }), true);
assert.equal(isSameMovie({ slug: 'phim-a' }, { slug: 'phim-a' }), true);
assert.equal(isSameMovie({ name: 'Văn Vũ Vương' }, { name: 'van vu vuong' }), true);
assert.equal(isSameMovie({ tmdb: { id: '1' } }, { tmdb: { id: 2 } }), false);

// Episode mapping across sources with different episode counts
const ncEps = [
  { name: '1', slug: 'tap-1' },
  { name: '5', slug: 'tap-5' },
  { name: '12', slug: 'tap-12' },
];
const kkEps = [
  { name: '01', slug: 'tap-01' },
  { name: '02', slug: 'tap-02' },
  { name: '03', slug: 'tap-03' },
  { name: '04', slug: 'tap-04' },
];
assert.deepEqual(pickMappedEpisode(ncEps, '1'), { ep: ncEps[0], exact: true });
assert.deepEqual(pickMappedEpisode(kkEps, '12'), { ep: kkEps[3], exact: false });
assert.deepEqual(pickMappedEpisode(ncEps, '5'), { ep: ncEps[1], exact: true });
assert.deepEqual(pickMappedEpisode(kkEps, '0'), { ep: kkEps[0], exact: false });
assert.deepEqual(pickMappedEpisode([], '1'), { ep: null, exact: false });

// Merge local + cloud state: union my list, newest history wins, source fallback
const merged = mergeUserData(
  {
    mylist: [{ slug: 'a' }, { slug: 'b' }],
    history: [{ slug: 'a', updatedAt: 5 }],
    source: 'kk',
  },
  {
    mylist: [{ slug: 'b' }, { slug: 'c' }],
    history: [{ slug: 'a', updatedAt: 9 }, { slug: 'd', updatedAt: 1 }],
    source: 'nguonc',
  }
);
assert.deepEqual(merged.mylist, [{ slug: 'b' }, { slug: 'c' }, { slug: 'a' }]);
assert.deepEqual(merged.history, [{ slug: 'a', updatedAt: 9 }, { slug: 'd', updatedAt: 1 }]);
assert.equal(merged.source, 'kk');
assert.deepEqual(mergeUserData(null, { mylist: [{ slug: 'x' }] }).mylist, [{ slug: 'x' }]);
assert.deepEqual(mergeUserData({ history: [{ slug: 'no-date' }] }, null).history, [{ slug: 'no-date' }]);
const stale = { history: [{ slug: 'signal', updatedAt: 1 }, { slug: 'keep' }] };
const removed = mergeUserData(stale, { historyRemoved: [{ slug: 'signal', updatedAt: 2 }] });
assert.deepEqual(removed.history, [{ slug: 'keep' }]);
assert.deepEqual(mergeUserData(removed, stale).history, removed.history);
const replay = { slug: 'signal', updatedAt: 3 };
assert.deepEqual(mergeUserData(removed, { history: [replay] }).history, [replay, { slug: 'keep' }]);

// Dashboard quản trị: chặn người lạ, chỉ admin có phiên mới thấy số liệu; /api/events gộp theo ngày.
(async () => {
  const { default: worker, roomRanking } = await import('./worker.js');
  const ballots = [
    { sender: 'first', picks: '{"a":100,"b":57}' },
    { sender: 'second', picks: '{"a":20,"b":57}' },
    { sender: 'guest', picks: null, vote: null },
  ];
  assert.equal(roomRanking(ballots, 'first').choices[0].slug, 'b');
  ballots[2].vote = 'a';
  assert.deepEqual(roomRanking(ballots, 'guest'), {
    choices: [{ slug: 'a', votes: 1 }, { slug: 'b', votes: 0 }], myVote: 'a',
  });
  assert.equal(roomRanking(ballots, 'first').myVote, null);
  const activity = { username: 'user1', updated_at: 1700000000, data: '{"mylist":[{"slug":"a","name":"Phim A"}],"history":[{"slug":"a"}],"source":"kk"}' };
  const batches = [];
  const runs = [];
  const env = {
    ASSETS: { fetch: () => new Response('asset') },
    DB: {
      prepare: (sql) => ({
        sql,
        bind: (...args) => ({
          sql,
          args,
          first: async () => ({ id: 1, username: 'admin' }),
          run: async () => {
            runs.push({ sql, args });
            return { meta: {} };
          },
        }),
      }),
      batch: async (statements) => {
        batches.push(statements);
        return [
          { results: [{ n: 2 }] },
          { results: [{ n: 1 }] },
          { results: [{ n: 3 }] },
          { results: [activity] },
          {
            results: [
              { id: 2, username: 'user1', created_at: 1700000000, updated_at: 1700000100, data: '{"mylist":[{"slug":"a"}],"history":[]}', sessions: 2 },
              { id: 1, username: 'admin', created_at: 1700000000, updated_at: null, data: null, sessions: 1 },
            ],
          },
          { results: [{ kind: 'play', hits: 9, fails: 2 }] },
          { results: [{ kind: 'play', target: 'phim-a', hits: 9, fails: 2, last_at: 1700000000 }] },
          { results: [{ username: 'user1', requested_at: 1700000000, hits: 3 }] },
        ];
      },
    },
  };
  const get = (cookie) => worker.fetch(new Request('https://x.dev/admin', { headers: cookie ? { Cookie: cookie } : {} }), env);

  const anonymous = await get('');
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get('location'), 'https://x.dev/');

  const rooms = 'https://x.dev/api/rooms';
  assert.equal((await worker.fetch(new Request(rooms, { method: 'POST' }), env)).status, 401);
  const join = new Request(rooms + '/' + roomId, { method: 'PUT', headers: { Origin: 'https://other.dev' } });
  assert.equal((await worker.fetch(join, env)).status, 403);
  const invalidRoom = new Request(rooms, {
    method: 'POST', headers: { Cookie: 'nf_session=ok' },
    body: JSON.stringify({ slug: '../wrong', server: 'A', episode: '1' }),
  });
  assert.equal((await worker.fetch(invalidRoom, env)).status, 400);

  // Trang lỗi HTML cho người xem: 403/404/500 và lỗi asset không xác định.
  for (const [status, text] of [[403, 'Không có quyền truy cập'], [404, 'Không tìm thấy trang'], [500, 'Lỗi máy chủ']]) {
    const res = await worker.fetch(new Request('https://x.dev/khong-ton-tai'), {
      ASSETS: { fetch: async () => new Response('', { status }) },
    });
    assert.equal(res.status, status);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok((await res.text()).includes(text));
  }
  const logError = console.error;
  console.error = () => {};
  const crashed = await worker.fetch(new Request('https://x.dev/'), {
    ASSETS: { fetch: async () => { throw new Error('boom'); } },
  });
  console.error = logError;
  assert.equal(crashed.status, 500);
  assert.match(await crashed.text(), /Lỗi máy chủ/);

  // Proxy NguonC qua Worker: API cùng domain app và ảnh chỉ cho phép host img.nguonc.com.
  const realFetch = globalThis.fetch;
  const proxied = [];
  globalThis.fetch = async (input) => {
    const href = typeof input === 'string' ? input : input.url;
    proxied.push(href);
    if (href.includes('img.nguonc.com')) return new Response('img', { status: 200, headers: { 'Content-Type': 'image/webp' } });
    return new Response('{"status":"success","items":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const apiRes = await worker.fetch(new Request('https://x.dev/api/nc/films/phim-le?page=2'), {});
    assert.equal(apiRes.status, 200);
    assert.equal(proxied.at(-1), 'https://phim.nguonc.com/api/films/phim-le?page=2');
    assert.equal(apiRes.headers.get('cache-control'), 'public, max-age=60');

    const imgRes = await worker.fetch(
      new Request('https://x.dev/api/nc-img?url=' + encodeURIComponent('https://img.nguonc.com/a.webp')),
      {}
    );
    assert.equal(imgRes.status, 200);
    assert.equal(await imgRes.text(), 'img');
    assert.match(imgRes.headers.get('cache-control'), /immutable/);

    const badImg = await worker.fetch(
      new Request('https://x.dev/api/nc-img?url=' + encodeURIComponent('https://evil.example/a.webp')),
      {}
    );
    assert.equal(badImg.status, 400);
    assert.equal((await worker.fetch(new Request('https://x.dev/api/nc/films/phim-le', { method: 'POST' }), {})).status, 405);
  } finally {
    globalThis.fetch = realFetch;
  }

  const html = await (await get('nf_session=ok')).text();
  assert.match(html, /Phim A/);
  assert.match(html, /<strong>3<\/strong>/); // phiên hoạt động
  assert.match(html, /<strong>1<\/strong><\/div>\s*<div class="card"><span>Phim đã lưu/);
  assert.match(html, /Request tới phim \(7 ngày\)/);
  assert.match(html, /<td>Phát tập<\/td><td>phim-a<\/td><td>9<\/td><td>2<\/td>/);

  // Quản lý tài khoản: chỉ admin, xoá tài khoản thì dọn phiên + dữ liệu + user.
  const form = (fields) => {
    const body = new FormData();
    for (const [k, v] of Object.entries(fields)) body.set(k, v);
    return body;
  };
  const post = (fields, cookie = 'nf_session=ok') =>
    worker.fetch(new Request('https://x.dev/admin/users', { method: 'POST', body: form(fields), headers: cookie ? { Cookie: cookie } : {} }), env);

  assert.match(html, /<td>user1<\/td>/);
  assert.match(html, /name="action" value="delete"/);
  assert.match(html, /<span class="tag">quản trị<\/span>/); // không có nút xoá cho chính admin
  const accountsTable = html.slice(html.indexOf('Tài khoản ('));
  assert.ok(accountsTable.indexOf('<td>admin</td>') < accountsTable.indexOf('<td>user1</td>'), 'admin luôn đứng đầu');

  assert.equal((await post({ username: 'user1', action: 'delete' }, '')).status, 302); // người lạ không vào được
  const deleted = await post({ username: 'user1', action: 'delete' });
  assert.equal(deleted.status, 303);
  assert.equal(deleted.headers.get('location'), 'https://x.dev/admin');
  assert.deepEqual(
    batches.at(-1).map((s) => s.sql.match(/FROM (\w+)/)?.[1]),
    ['sessions', 'user_data', 'user_points', 'watch_rooms', 'users']
  );

  const selfDelete = await post({ username: 'admin', action: 'delete' });
  assert.equal(selfDelete.status, 303);
  assert.match(selfDelete.headers.get('location'), /^https:\/\/x\.dev\/admin\?e=/);

  // /api/me phải nói rõ đây là admin để app.js hiện nút "Trang quản trị", kèm điểm/hạng.
  const me = await worker.fetch(new Request('https://x.dev/api/me', { headers: { Cookie: 'nf_session=ok' } }), env);
  const meUser = (await me.json()).user;
  assert.equal(meUser.id, 1);
  assert.equal(meUser.username, 'admin');
  assert.equal(meUser.admin, true);
  assert.equal(meUser.cap, 10);
  assert.equal(typeof meUser.points, 'number');

  // /api/points: +1 điểm/lượt phát, câu UPDATE tự chặn ở 10 điểm/ngày.
  const pointWrites = [];
  const pointsEnv = {
    ASSETS: env.ASSETS,
    DB: {
      prepare: (sql) => ({
        sql,
        bind: (...args) => ({
          sql,
          args,
          first: async () => ({ id: 9, username: 'user1' }),
          run: async () => {
            pointWrites.push({ sql, args });
            return { meta: {} };
          },
        }),
      }),
      batch: async () => [{ results: [{ n: 12 }] }, { results: [{ points: 3, last_at: 1700000000 }] }],
    },
  };
  const pointRes = await worker.fetch(
    new Request('https://x.dev/api/points', { method: 'POST', headers: { Cookie: 'nf_session=ok' } }),
    pointsEnv
  );
  assert.equal(pointRes.status, 200);
  assert.deepEqual(await pointRes.json(), { points: 12, today: 3, lastAt: 1700000000, cap: 10 });
  assert.match(pointWrites.at(-1).sql, /INSERT INTO user_points .* DO UPDATE SET points = points \+ 1, last_at = excluded\.last_at WHERE points < \? AND \(last_at IS NULL OR last_at <= \?\)/);
  assert.equal(pointWrites.at(-1).args.at(-2), 10);
  assert.equal(pointWrites.at(-1).args.at(-1), pointWrites.at(-1).args[2] - 1200);

  // /api/leaderboard: công khai, xếp theo tổng điểm (kể cả admin), đồng hạng cùng bậc, kèm thứ hạng người đang đăng nhập.
  const lbSql = [];
  const lbEnv = {
    ASSETS: env.ASSETS,
    DB: {
      prepare: (sql) => ({
        sql,
        bind: (...args) => ({
          sql,
          args,
          first: async () => ({ id: 9, username: 'user1' }),
          run: async () => ({ meta: {} }),
        }),
      }),
      batch: async (statements) => {
        lbSql.push(statements.map((s) => s.sql));
        return [
          { results: [{ username: 'alice', points: 12 }, { username: 'bob', points: 12 }, { username: 'user1', points: 5 }] },
          { results: [{ points: 5, higher: 2 }] },
        ];
      },
    },
  };
  const lbRes = await worker.fetch(
    new Request('https://x.dev/api/leaderboard', { headers: { Cookie: 'nf_session=ok' } }),
    lbEnv
  );
  assert.equal(lbRes.status, 200);
  assert.deepEqual(await lbRes.json(), {
    leaders: [
      { rank: 1, username: 'alice', points: 12 },
      { rank: 1, username: 'bob', points: 12 },
      { rank: 3, username: 'user1', points: 5 },
    ],
    me: { rank: 3, points: 5 },
  });
  assert.doesNotMatch(lbSql.at(-1)[0], /u\.username <>/);
  assert.match(lbSql.at(-1)[0], /ORDER BY points DESC, u\.username ASC/);
  assert.match(lbSql.at(-1)[0], /HAVING SUM\(p\.points\) > 0/);

  // Khách chưa đăng nhập: chỉ 1 truy vấn, không có me.
  let anonStatements = 0;
  const lbAnonEnv = {
    ASSETS: env.ASSETS,
    DB: {
      prepare: () => ({ bind: () => ({ first: async () => null, run: async () => ({ meta: {} }) }) }),
      batch: async (statements) => {
        anonStatements = statements.length;
        return [{ results: [{ username: 'alice', points: 12 }] }];
      },
    },
  };
  const lbAnon = await worker.fetch(new Request('https://x.dev/api/leaderboard'), lbAnonEnv);
  assert.deepEqual(await lbAnon.json(), { leaders: [{ rank: 1, username: 'alice', points: 12 }], me: null });
  assert.equal(anonStatements, 1);

  // Admin có điểm thì đứng đúng thứ hạng (10 điểm trên dendi 3 điểm), không bị đẩy xuống cuối.
  let adminStatements = 0;
  const lbAdminEnv = {
    ASSETS: env.ASSETS,
    DB: {
      prepare: () => ({ bind: () => ({ first: async () => ({ id: 1, username: 'admin' }), run: async () => ({ meta: {} }) }) }),
      batch: async (statements) => {
        adminStatements = statements.length;
        return [
          { results: [{ username: 'dungph', points: 18 }, { username: 'admin', points: 10 }, { username: 'dendi', points: 3 }] },
          { results: [{ points: 10, higher: 1 }] },
        ];
      },
    },
  };
  const lbAdmin = await worker.fetch(
    new Request('https://x.dev/api/leaderboard', { headers: { Cookie: 'nf_session=ok' } }),
    lbAdminEnv
  );
  assert.deepEqual(await lbAdmin.json(), {
    leaders: [
      { rank: 1, username: 'dungph', points: 18 },
      { rank: 2, username: 'admin', points: 10 },
      { rank: 3, username: 'dendi', points: 3 },
    ],
    me: { rank: 2, points: 10 },
  });
  assert.equal(adminStatements, 2);

  // Quên mật khẩu → tạo yêu cầu cho admin (hiện trong dashboard), không lộ tài khoản có tồn tại hay không.
  const forgot = (username) =>
    worker.fetch(
      new Request('https://x.dev/api/password-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username }),
      }),
      env
    );
  assert.equal((await forgot('user1')).status, 200);
  assert.match(runs.at(-1).sql, /INSERT INTO reset_requests/);
  assert.equal(runs.at(-1).args[0], 'user1');
  assert.match(html, /Yêu cầu cấp lại mật khẩu \(1\)/);

  // Đổi mật khẩu: phải đúng mật khẩu hiện tại và xoá TOÀN BỘ phiên (kể cả phiên đang dùng).
  const { pbkdf2Sync } = require('node:crypto');
  const salt = Buffer.from('0123456789abcdef');
  const stored = `pbkdf2$100000$${salt.toString('base64')}$${pbkdf2Sync('oldpass', salt, 100000, 32, 'sha256').toString('base64')}`;
  const writes = [];
  const memberEnv = {
    ASSETS: env.ASSETS,
    DB: {
      prepare: (sql) => ({
        sql,
        bind: (...args) => ({
          sql,
          args,
          first: async () => (sql.includes('password_hash') ? { password_hash: stored } : { id: 9, username: 'user1' }),
          run: async () => ({ meta: {} }),
        }),
      }),
      batch: async (statements) => {
        writes.push(statements);
        return [];
      },
    },
  };
  const changePassword = (body) =>
    worker.fetch(
      new Request('https://x.dev/api/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: 'nf_session=ok' },
        body: JSON.stringify(body),
      }),
      memberEnv
    );

  assert.equal((await changePassword({ current: 'sai', new: 'newpass' })).status, 401);
  assert.equal((await changePassword({ current: 'oldpass', new: 'abc' })).status, 400); // ngắn hơn 4 ký tự
  const changed = await changePassword({ current: 'oldpass', new: 'newpass' });
  assert.equal(changed.status, 200);
  assert.match(changed.headers.get('set-cookie'), /nf_session=;.*Max-Age=0/);
  assert.deepEqual(
    writes.at(-1).map((s) => s.sql.match(/^(?:UPDATE|DELETE FROM) (\w+)/)?.[1]),
    ['users', 'sessions']
  );
  assert.equal(writes.at(-1)[1].args.length, 1); // xoá mọi phiên của user, không giữ lại phiên nào

  // /api/events: chỉ nhận kind trong whitelist, target rỗng bị bỏ, gộp vào (day, kind, target, ok).
  const posted = await worker.fetch(
    new Request('https://x.dev/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [{ kind: 'play', target: 'phim-a' }, { kind: 'hack', target: 'x' }, { kind: 'view', target: '' }] }),
    }),
    env
  );
  assert.equal(posted.status, 204);
  const eventBatch = batches.at(-1);
  assert.equal(eventBatch.length, 2); // 1 DELETE dọn cũ + 1 event hợp lệ
  assert.match(eventBatch[1].sql, /INSERT INTO film_events/);
  assert.equal(eventBatch[1].args[1], 'play');
  assert.equal(eventBatch[1].args[2], 'phim-a');
  assert.equal(eventBatch[1].args[3], 1);

  console.log('All checks passed.');
})();
