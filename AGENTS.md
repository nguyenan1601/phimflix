# AGENTS.md

This file provides guidance to coding agents when working with code in this repository.

## Commands

This is a zero-dependency static web app (`index.html`, `style.css`, `app.js`) with no build step, package manager, or linter.

- **Run tests:** `node check.js` (uses Node's built-in `node:assert/strict` against pure helpers exported from `app.js`).
- **Serve locally:** any static server at the repo root (e.g. `python -m http.server 8080` or `npx serve .`).
- **Deploy (Fly.io):**
  1. `node check.js` — verify tests pass.
  2. `flyctl auth whoami` — if not logged in, run `flyctl auth login` (WinGet installs `flyctl`, not `fly`).
  3. `flyctl deploy` — builds `Dockerfile` (`pierrezemb/gostatic` on port `8080`) and rolling-updates `phimflix` per `fly.toml`.
  4. `flyctl status` (or `flyctl logs` on error) — verify live at `https://phimflix.fly.dev/`.
  - `.dockerignore` excludes tooling files (`AGENTS.md`, `check.js`, `Dockerfile`, `fly.toml`, `.vercelignore`, `.git`); `.vercelignore` excludes `AGENTS.md`, `Dockerfile`, `fly.toml`, `.dockerignore`.

## Architecture

### Dual-Runtime Single-File App (`app.js`)

`app.js` is both the browser bundle and a CommonJS test target:

- Top-level pure functions (URL builders, route parsing, Vietnamese slugify/aliases, category parsing, KKPhim normalization and episode mapping) are exported via `if (typeof module !== 'undefined' && module.exports)` for `node check.js`.
- Browser bootstrap (`initApp`) is guarded by `if (typeof document !== 'undefined')` on `DOMContentLoaded`.
- All dynamic UI is constructed through the `el()` helper (using `createElement`/`createTextNode`, never `innerHTML`) and inline SVG paths from `ICONS`.

### Routing & Layout (`index.html`, `style.css`, `app.js`)

- Hash-based SPA routing in `parseRoute()` / `handleRoute()`: `#home`, `#mylist`, `#list/<path>[/<page>]`, `#search/<keyword>[/<page>]`, `#film/<slug>`.
- `#film/<slug>` opens the native `<dialog id="movieModal">` on top of the active view (rendering `#home` underneath on direct deep-link) and restores `lastNonFilmHash` via `history.replaceState` on close. Closing clears `#modalBody` immediately to stop iframe audio.
- Header switches between sticky (`.header`) and transparent fixed-over-hero (`.header.over-hero`, toggled by `renderHome` vs `renderGrid`/`renderMyList`), gaining `.scrolled` when `window.scrollY > 24`.
- `style.css` is mobile-first with breakpoints at `640px` and `1024px`, plus pointer-capability media queries (`hover: hover` / `pointer: coarse`).

### Data Sources & Fallback Player

- **Primary source (NguonC):** `https://phim.nguonc.com/api` supplies all catalog lists, search, movie details, and primary embed streams.
- **Fallback source (KKPhim):** `https://phimapi.com` is queried asynchronously in the background whenever a film modal opens (`resolveKkMovie()`). Lookup order is TMDB type/id → slug → top 3 search results, verified with `isSameMovie()` (TMDB ID, slug, or accent-stripped title match).
- KKPhim servers are normalized (`normalizeKkEpisodes`) into the same `{ server_name, items: [{ name, slug, embed }] }` shape with `KKPhim · ` prefixes and appended to the modal's `servers` list.
- Switching between `NguonC` and `KKPhim` persists the user's choice (`nguonflix_source`) and maps episodes across differing episode counts via `normalizeEpKey()` + `pickMappedEpisode()` (exact number/key match, else nearest lower episode, else first).
- **Auto fallback:** `playEpisode()` probes a NguonC embed with `fetch(..., { mode: 'no-cors', signal: AbortSignal.timeout(2000) })` because cross-origin iframes fire `load` even on browser network-error pages; an unreachable host switches playback to KKPhim (waiting for `resolveKkMovie()` if it is still in flight).

### Domain Quirks & Constraints

- **NguonC image fields:** `thumb_url*` is 2:3 portrait (cards via `pickCardImg`), while `poster_url*` is 16:9 landscape (hero/modal backdrops via `pickHeroImg`).
- **Slug aliases:** `SLUG_ALIAS` maps accent-stripped Vietnamese category labels whose NguonC API slugs differ (`hai-huoc` → `phim-hai`, `vien-tuong` → `khoa-hoc-vien-tuong`).
- **URL & embed handling:** All external URLs go through `safeUrl()` (`httpsOnly: true` for embeds and IMDb/TMDB links). Embed iframes intentionally set `referrerpolicy="origin"` to match `phim.nguonc.com` playback requirements.
- **Caching & storage:** `fetchJson()` caches responses in an in-memory `Map` for the session (no TTL). Persistent state lives in `localStorage`: `nguonflix_mylist` (max 100), `nguonflix_history` (max 20), and `nguonflix_source` (`nguonc` | `kk`).
