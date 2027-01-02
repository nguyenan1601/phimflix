# PhimFlix

Zero-build movie streaming SPA (Vietnamese UI) for the NguonC catalog. Metadata comes from [phim.nguonc.com](https://phim.nguonc.com) (proxied through the Worker), with [phimapi.com](https://phimapi.com) (KKPhim) as playback fallback and [TMDB](https://www.themoviedb.org) for release schedules.

## Features

- Browse, search, filter (genre / country / year / language on list and search views) and paginate the catalog
- Home rails per category (incl. Phim Hàn Quốc / Phim Trung Quốc), "Tiếp tục xem", "Lịch chiếu hôm nay", hero billboard
- Film page: 16:9 player, source picker (**NguonC** / **KKPhim**), server pills, episode grid, jump-to-episode for long series
- Automatic fallback: if the NguonC embed host is unreachable, the app probes it and switches to KKPhim after 2s
- Episode-number mapping when the two sources have different episode counts
- **Lịch chiếu (`#schedule`, `#schedule/upcoming`)**: 7-day airing schedule (Vietnam time, UTC+7) powered by TMDB and matched against ongoing series on NguonC, with a saved-only ("Chỉ tủ phim") filter and upcoming theatrical releases in Vietnam
- **Xem chung (`#watch`, `#room/<id>`)**: signed-in hosts can create a waiting room (with personalized suggestions and group voting) or start a synced KKPhim HLS episode. Guests can join via invite link without an account, chat, vote and follow playback. Rooms expire after 6 hours of inactivity
- **Tủ phim, history & ranking (`#mylist`, `#leaderboard`)**: local + cloud-synced library and watch history, hash routing (`#film/…`, `#list/…`, `#search/…`, `#schedule`), keyboard shortcuts (`/`, `←`/`→`, `f`, `Esc`), member points (+1/play, max 10/day UTC, 20-minute cooldown), ranks and Top 50 leaderboard
- **Accounts & Admin**: optional PBKDF2 password auth with HttpOnly session cookie, password change and reset requests, Cloudflare D1 sync, `/admin` dashboard and branded HTML error pages

## Stack

Plain HTML, CSS and JavaScript served by a Cloudflare Worker (`worker.js`) that also exposes `/api/*` on D1, proxies NguonC API/images (`/api/nc/*`, `/api/nc-img`) and caches TMDB schedule lookups (`/api/schedule`). No build step. Solo playback uses an iframe; shared rooms use a `<video>` element with native HLS or `hls.js` loaded on demand.

## Local development

```sh
npx wrangler d1 migrations apply phimflix --local   # once
npx wrangler dev
```

Static files and `/api/*` share http://localhost:8787. Do **not** open `index.html` via `file://` — embeds and the API need an HTTP origin.

To enable the **Lịch chiếu** (`/api/schedule`) endpoint locally, create `.dev.vars` (gitignored) with a free TMDB Read Access Token or API Key from [themoviedb.org/settings/api](https://www.themoviedb.org/settings/api):

```ini
TMDB_TOKEN=your_tmdb_token_here
```

## Checks

```sh
node check.js
```

Assertions for the pure helpers in `app.js` and Worker handlers in `worker.js` (routing, URL sanitising, image picking, episode mapping, merge, rooms, leaderboard, schedule/TMDB, auth/admin) plus a no-dependency lint pass: undefined `var(--token)`, raw colors outside `:root`, `className` literals without a CSS rule, `innerHTML`, and CSS size budgets (`style.css` < 40 KB; `watch.css`, `schedule.css` and `tv.css` < 12 KB).

## Deploy

```sh
node check.js
npx wrangler d1 migrations apply phimflix --remote
npx wrangler secret put TMDB_TOKEN                 # once, for /api/schedule
npx wrangler secret put ADMIN_PASSWORD             # once, admin login stays disabled until set
npx wrangler deploy
```

Live: https://app.phimflix.workers.dev. `.assetsignore` keeps `worker.js`, `migrations/`, `.dev.vars`, config and tests out of the public assets.

## Structure

| File | Purpose |
| --- | --- |
| `index.html` | App shell: header + filter bar, bottom tab bar, auth dialog |
| `style.css` | Design tokens in `:root`, core layout, components, motion (no raw colors outside `:root`) |
| `watch.css` | Watch-together lobby and room styles (loaded on demand) |
| `schedule.css` | Release schedule page styles (loaded on demand) |
| `tv.css` | TV layout overrides (loaded only on TV devices) |
| `android/` | Android phone + Android TV app: a WebView shell around the live site (see `AGENTS.md`) |
| `app.js` | API calls, routing, cards/rails, film page, player/fallback, watch rooms, schedule, leaderboard |
| `worker.js` | Static asset server, NguonC proxy, TMDB schedule API, D1 auth/sync/rooms/points, `/admin`, error pages |
| `migrations/` | D1 schema migrations |
| `check.js` | Self-check suite + design-system guards |
| `AGENTS.md` | Repo conventions for coding agents |
