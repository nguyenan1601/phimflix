const assert = require('node:assert/strict');
const {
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
} = require('./app.js');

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
  'https://img.nguonc.com/t.webp'
);
assert.equal(
  pickHeroImg({ poster_url: '', poster_url_webp: 'https://img.nguonc.com/p.webp', thumb_url: 'https://img.nguonc.com/t.png' }),
  'https://img.nguonc.com/p.webp'
);
assert.ok(pickCardImg({}).startsWith('data:image/svg+xml'));

// Endpoint builders
assert.equal(buildListUrl('danh-sach/phim-le', 2), 'https://phim.nguonc.com/api/films/danh-sach/phim-le?page=2');
assert.equal(buildListUrl('/phim-moi-cap-nhat/', -5), 'https://phim.nguonc.com/api/films/phim-moi-cap-nhat?page=1');
assert.equal(buildSearchUrl('lạc lối', 3), 'https://phim.nguonc.com/api/films/search?keyword=l%E1%BA%A1c%20l%E1%BB%91i&page=3');
assert.equal(buildFilmUrl('van-vu-vuong'), 'https://phim.nguonc.com/api/film/van-vu-vuong');

// Hash route parsing
assert.deepEqual(parseRoute(''), { view: 'home' });
assert.deepEqual(parseRoute('#mylist'), { view: 'mylist' });
assert.deepEqual(parseRoute('#film/van-vu-vuong'), { view: 'film', slug: 'van-vu-vuong' });
assert.deepEqual(parseRoute('#list/danh-sach/phim-le/4'), { view: 'list', path: 'danh-sach/phim-le', page: 4 });
assert.deepEqual(parseRoute('#list/the-loai/hanh-dong'), { view: 'list', path: 'the-loai/hanh-dong', page: 1 });
assert.deepEqual(parseRoute('#list/nam-phat-hanh/2026'), { view: 'list', path: 'nam-phat-hanh/2026', page: 1 });
assert.deepEqual(parseRoute('#list/nam-phat-hanh/2026/3'), { view: 'list', path: 'nam-phat-hanh/2026', page: 3 });
assert.deepEqual(parseRoute('#list/phim-moi-cap-nhat/2'), { view: 'list', path: 'phim-moi-cap-nhat', page: 2 });
assert.deepEqual(parseRoute('#search/tokyo%20revengers/2'), { view: 'search', keyword: 'tokyo revengers', page: 2 });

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

console.log('All checks passed.');
