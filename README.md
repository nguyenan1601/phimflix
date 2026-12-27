# PhimFlix

Zero-build movie streaming SPA (Vietnamese UI) for the NguonC catalog. Metadata comes from [phim.nguonc.com](https://phim.nguonc.com), with [phimapi.com](https://phimapi.com) (KKPhim) as playback fallback.

## Features

- Browse, search, filter (genre / country / year / language) and paginate the catalog; filter bar also on home
- Home rails per category (incl. Phim Hàn Quốc / Phim Trung Quốc), "Tiếp tục xem", hero billboard
- Film page: 16:9 player, source picker (**NguonC** / **KKPhim**), server pills, episode grid, jump-to-episode for long series
- Automatic fallback: if the NguonC embed host is unreachable, the app probes it and switches to KKPhim after 2s
- Episode-number mapping when the two sources have different episode counts
- Xem chung (`#watch`) lets signed-in hosts create a waiting room or start a KKPhim HLS episode. Guests can open the `#room/<id>` invite without an account, chat and follow the host's playback. Rooms expire after six hours without playback updates.
- Tủ phim, watch history, hash routing (`#film/…`, `#list/…`, `#search/…`), keyboard shortcuts (`/`, `←`/`→`, `f`, `Esc`)
- Optional account: password (PBKDF2) + HttpOnly session cookie, state synced to Cloudflare D1

## Stack

Plain HTML, CSS and JavaScript served by a Cloudflare Worker (`worker.js`) that also exposes `/api/*` on D1. No build step. Solo playback uses an iframe. Shared rooms use a video element with native HLS or hls.js loaded on demand.

## Local development

```sh
npx wrangler d1 migrations apply phimflix --local   # once
npx wrangler dev
```

Static files and `/api/*` share http://localhost:8787. Do **not** open `index.html` via `file://` — embeds and the auth API need an HTTP origin.

## Checks

```sh
node check.js
```

Assertions for the pure helpers in `app.js` (routing, URL sanitising, image picking, episode mapping, merge) plus a no-dependency lint pass: undefined `var(--token)`, raw colors outside `:root`, `className` literals without a CSS rule, `innerHTML`, 40 KB CSS budget.

## Deploy

```sh
node check.js
npx wrangler d1 migrations apply phimflix --remote
npx wrangler deploy
```

Live: https://app.phimflix.workers.dev. `.assetsignore` keeps `worker.js`, `migrations/`, config and tests out of the public assets.

## Structure

| File | Purpose |
| --- | --- |
| `index.html` | App shell: header + filter bar, bottom tab bar, auth dialog |
| `style.css` | Design tokens in `:root`, components, motion (no raw colors outside `:root`) |
| `app.js` | API calls, routing, cards/rails, film page, player and source fallback |
| `worker.js` | Static asset server + `/api/*` auth and sync on D1 |
| `migrations/` | D1 schema |
| `check.js` | Self-check suite + design-system guards |
| `AGENTS.md` | Repo conventions for coding agents |
