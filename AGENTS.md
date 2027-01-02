# AGENTS.md

This file provides guidance to coding agents when working with code in this repository.

## Commands

This is a static frontend (`index.html`, `style.css`, `app.js`) served by a Cloudflare Worker (`worker.js`) that also exposes `/api/*` backed by D1. No build step, package manager, or linter.

- **Run tests:** `node check.js` (uses Node's built-in `node:assert/strict` against pure helpers exported from `app.js`, plus a no-dependency lint pass: undefined `var(--token)`, raw hex/rgba outside `:root`, `className` literals in `app.js` with no CSS rule, `innerHTML`, and a 40 KB size budget).
- **Local dev:** `npx wrangler d1 migrations apply phimflix --local` (once), then `npx wrangler dev` — static files and `/api/*` share the same origin.
- **Deploy (Cloudflare):**
  1. `node check.js` — verify tests pass.
  2. `npx wrangler login` — once per machine.
  3. `npx wrangler d1 create phimflix` — once; copy the returned `database_id` into `wrangler.jsonc`.
  4. `npx wrangler d1 migrations apply phimflix --remote`.
  5. `npx wrangler deploy`.
  - Live: `https://app.phimflix.workers.dev`.
  - `.assetsignore` keeps `worker.js`, `migrations/`, config and tests out of the public static assets.

### Auth & Cloud Sync (`worker.js`, `migrations/`)

- API: `POST /api/register`, `POST /api/login`, `POST /api/logout`, `GET /api/me`, `GET|PUT /api/data`. Same-origin only, so no CORS.
- Login identifier is a username or email entered as-is (lowercased, no verification); password minimum 4 characters.
- Passwords: PBKDF2-SHA-256 (100k iterations, per-user salt) stored as `pbkdf2$iterations$salt$hash`.
- Sessions: 32-byte random token in an `HttpOnly; Secure; SameSite=Lax` cookie (`nf_session`, 30 days); D1 stores only its SHA-256 hash.
- `user_data.data` holds the whole synced state (`mylist`, `mylistRemoved`, `history`, `historyRemoved`, `source`, max 100 KB). On login the client merges local + server via `mergeUserData()` (mylist by `addedAt`, history by `updatedAt`; deletions travel as `mylistRemoved`/`historyRemoved` tombstones), writes back to localStorage, then PUTs the merged state. Every list/history/source change repeats that GET → merge → PUT (debounced 800 ms), so a long-open tab never overwrites another device.
- Switching to a different account in the same browser clears local stores first (`nguonflix_user`); logging out keeps them.
- No rate limiting / email verification / password reset. Add a Cloudflare Rate Limiting rule for `POST /api/login` before public launch.

### Points & ranks (`worker.js`, `app.js`, `migrations/0004`)

- `POST /api/points` (logged in) adds 1 point per episode play, capped at 10/day UTC and at most once per 20 minutes (`POINT_COOLDOWN`), enforced inside the SQL upsert via `user_points.last_at`; total is `SUM(points)`.
- `GET /api/me` and login/register responses include `{ points, today, cap }`; `rankOf(points)` maps 0 Thường / 50 Bạc / 200 Vàng / 500 Kim cương.
- `app.js` calls `/api/points` from `playEpisode()` when signed in, updates the account dialog badge/progress, toasts on rank-up. `/admin` shows each user's points/rank; deleting a user also removes `user_points`.

### Passwords (`worker.js`, `app.js`, `migrations/0003`)

- `POST /api/password` `{ current, new }` (logged in): verifies the current password, then updates the hash **and deletes every session of that user**, returning `Set-Cookie` cleared. So any password change — self-service or an admin reset — forces a fresh login on every device. `admin` cannot use this endpoint (its password comes from the `ADMIN_PASSWORD` secret).
- `POST /api/password-request` `{ username }`: no email in this app, so it only records the request in `reset_requests` (upsert, `hits` counts repeats) for the admin to act on. Always answers `{ ok: true }` so it can't be used to probe which accounts exist.
- UI: the signed-out dialog has "Quên mật khẩu?" (reuses `authForm` in `reset` mode — hides the password field), the signed-in dialog has a change-password form; on success the client drops to the login view with a green message.
- Admin resets land in the dashboard's "Yêu cầu cấp lại mật khẩu" section with an inline reset form; resolving a request deletes its row.

### Admin dashboard (`worker.js`)

- `GET /admin` is server-rendered inside the Worker (no static file, nothing in `index.html` links to it). Non-admin or anonymous → `302 /`, so the page is invisible from the public site.
- Logging in as `admin` with the `ADMIN_PASSWORD` Worker secret (`npx wrangler secret put ADMIN_PASSWORD`; `.dev.vars` locally) makes `/api/login` return `user.admin`, and `app.js` does `location.replace('/admin')` instead of loading the app. `GET /api/me` also reports `admin`, so the signed-in account dialog shows an extra "Trang quản trị" link (`#authAdmin`, hidden for everyone else). Registration of the username `admin` is blocked; the admin row's password hash is rewritten on each admin login.
- Stats come from one `DB.batch()`: user counts, active sessions, per-user mylist/history sizes, top films saved, newest accounts. Meta refresh every 60 s.
- **Request tracking:** `app.js` `track(kind, target, ok)` queues events and flushes them (1.5 s debounce, `keepalive` fetch — `sendBeacon` silently drops `application/json`) to `POST /api/events`. Kinds: `view` (film page opened, `target` = slug), `play` (episode played), `api` (NguonC path), `kk` (KKPhim path), `fail` (embed host that failed the 2 s probe). Rows are counters keyed `(day, kind, target, ok)` in `film_events`, pruned to 8 days on write, so the table stays small. The endpoint is public and unauthenticated: numbers are observational only.
- Dashboard sections: request totals per kind + a per-target table over the last 7 days.
- **Account management** lives on the same page: full user table (created, mylist/history counts, live sessions, last update) with three `POST /admin/users` forms — `reset` (new password, kills all sessions), `logout` (kills sessions), `delete` (removes sessions + `user_data` + user; D1 does not enforce FKs, so all three are explicit). The `admin` row has no actions. Protection: admin session + `Origin` check + `SameSite=Lax`; results come back as a `303 /admin` (errors as `/admin?e=…`).

## Architecture

### Dual-Runtime Single-File App (`app.js`)

`app.js` is both the browser bundle and a CommonJS test target:

- Top-level pure functions (URL builders, route parsing, Vietnamese slugify/aliases, category parsing, KKPhim normalization and episode mapping) are exported via `if (typeof module !== 'undefined' && module.exports)` for `node check.js`.
- Browser bootstrap (`initApp`) is guarded by `if (typeof document !== 'undefined')` on `DOMContentLoaded`.
- All dynamic UI is constructed through the `el()` helper (using `createElement`/`createTextNode`, never `innerHTML`) and inline SVG paths from `ICONS`.

### Routing & Layout (`index.html`, `style.css`, `app.js`)

- Hash-based SPA routing in `parseRoute()` / `handleRoute()`: `#home`, `#mylist`, `#list/<path>[/<page>]`, `#search/<keyword>[/<page>]`, `#film/<slug>`.
- `#film/<slug>` renders a standalone `.film-page` into `#app` (no dialog). On mobile the order is player → nguồn/tập → thông tin; at `≥1024px` it becomes two columns (player + info left, sticky 380px source/episode panel right). Card clicks `history.pushState` the hash so browser Back returns to the origin view; the page's "Quay lại" link points at `lastNonFilmHash` (falling back to `#home`). Replacing `#app` unmounts the iframe and stops audio.
- Header switches between sticky (`.header`) and transparent fixed-over-hero (`.header.over-hero`, toggled by `renderHome` vs `renderGrid`/`renderMyList`/film page), gaining `.scrolled` when `window.scrollY > 24`.
- Mobile/tablet (`<1024px`) navigates through the fixed bottom `.tabbar` (Trang chủ / Danh sách / Tủ phim / Tìm; the last one opens the header search overlay). `≥1024px` hides the tab bar and shows `.nav-links` in the header instead.
- Each route change focuses the new `h1` (never re-announces `#app`), and coming back from `#film/<slug>` restores the previous scroll position stored in `history.state`.
- `style.css` is mobile-first with breakpoints at `480px` (3-col grid), `640px`, `768px` (4-col), `1024px` (5-col + desktop nav), `1440px` (6-col), plus pointer-capability media queries (`hover: hover` / `pointer: coarse`) and `prefers-reduced-motion`.
- Design tokens live in `:root` (palette, `--s1..--s8` spacing, `--fs-*` type, `--r*` radii, shadows, `--t1..--t3` + `--ease`). Visual language: "Cinema Noir Editorial" (Stitch project `14634030262560468934`) — ink-black canvas (`--bg #0a0b0d`), elevated `#14161b` surfaces, hairline `rgba(255,255,255,0.08)` borders, crimson accent (`--accent #f1403a`), typeface Be Vietnam Pro. Components use `color-mix(in srgb, var(--token) N%, transparent)` for tints, so **no raw hex/rgba outside `:root`** (enforced by `check.js`).
- Animations are CSS-only and `transform`/`opacity` only: card stagger via the `--i` custom property, row reveal via `IntersectionObserver` → `.is-in`, `#app.is-enter` fade, toast slide, ken-burns hero, press scale. All disabled under `prefers-reduced-motion`.

### Data Sources & Fallback Player

- **Primary source (NguonC):** `https://phim.nguonc.com/api` supplies all catalog lists, search, movie details, and primary embed streams.
- **Fallback source (KKPhim):** `https://phimapi.com` is queried asynchronously in the background whenever a film page opens (`resolveKkMovie()`). Lookup order is TMDB type/id → slug → top 3 search results, verified with `isSameMovie()` (TMDB ID, slug, or accent-stripped title match).
- KKPhim servers are normalized (`normalizeKkEpisodes`) into the same `{ server_name, items: [{ name, slug, embed }] }` shape with `KKPhim · ` prefixes and appended to the film page's `servers` list.
- Switching between `NguonC` and `KKPhim` persists the user's choice (`nguonflix_source`) and maps episodes across differing episode counts via `normalizeEpKey()` + `pickMappedEpisode()` (exact number/key match, else nearest lower episode, else first).
- **Auto fallback:** `playEpisode()` probes a NguonC embed with `fetch(..., { mode: 'no-cors', signal: AbortSignal.timeout(2000) })` because cross-origin iframes fire `load` even on browser network-error pages; an unreachable host switches playback to KKPhim (waiting for `resolveKkMovie()` if it is still in flight).

### Domain Quirks & Constraints

- **NguonC image fields:** `thumb_url*` is 2:3 portrait (cards via `pickCardImg`), while `poster_url*` is 16:9 landscape (hero/modal backdrops via `pickHeroImg`).
- **Slug aliases:** `SLUG_ALIAS` maps accent-stripped Vietnamese category labels whose NguonC API slugs differ (`hai-huoc` → `phim-hai`, `vien-tuong` → `khoa-hoc-vien-tuong`).
- **URL & embed handling:** All external URLs go through `safeUrl()` (`httpsOnly: true` for embeds and IMDb/TMDB links). Embed iframes intentionally set `referrerpolicy="origin"` to match `phim.nguonc.com` playback requirements.
- **Caching & storage:** `fetchJson()` caches responses in an in-memory `Map` for the session (no TTL). Persistent state lives in `localStorage`: `nguonflix_mylist` (max 100), `nguonflix_history` (max 20), `nguonflix_source` (`nguonc` | `kk`), and `nguonflix_user` (last signed-in email). When signed in, the first three sync to D1 through `/api/data`.

### Android app (`android/`)

- Thin native shell (one Java `Activity`, no dependencies) whose WebView loads the live site, so every web deploy reaches the app without a new APK. Only changes inside `android/` need a rebuild.
- Build: `cd android && ./gradlew assembleRelease` (needs the Android SDK via `ANDROID_HOME` or `android/local.properties`) → `android/app/build/outputs/apk/release/app-release.apk`. Bump `versionCode` for each APK handed out.
- The web app only syncs D1 and drops its in-memory cache on page load, so the shell reloads when it returns after more than 5 minutes away (`STALE_MS`), except on `#film/` and `#room/`. Renaming those routes means updating `isWatching()`.
- The live host is hardcoded (`HOST` in `MainActivity.java`); main-frame navigation to any other host is blocked. `target="_blank"` links open in the system browser, script-opened popups are dropped.
- Release builds are signed with this machine's debug key. An APK signed with another key cannot update an installed one, so Google Play needs a dedicated keystore.
- `android` must stay in `.assetsignore`: the Worker serves the repo root.

### TV mode (`tv.css`, `app.js`)

- `isTvDevice(userAgent)` turns it on: adds `html.tv`, loads `tv.css` and forces `viewport` to `width=1280` (a 1080p Android TV reports 960px, which would select the tablet layout). TV browsers that ignore the viewport are covered by the `min-width: 1600px` block in `tv.css`. The Android shell appends `PhimFlixTV` to its user agent on leanback devices.
- Remote navigation is `setupTv()` + the pure `pickSpatial()` (tested in `check.js`): arrows move focus to the nearest visible control, left/right stay in the same row. Controls placed on top of another focusable element cannot be reached, so lay them out separately on TV.
- `focusFirstTv()` keeps something focused after each route or player re-render. `window.tvBack()` is called by the Android shell on Back to leave the embedded player or a dialog before navigating.
