# NGUONFLIX

Static, zero-build movie streaming SPA for Vietnamese films. Metadata comes from [phim.nguonc.com](https://phim.nguonc.com) (NguonC) with [phimapi.com](https://phimapi.com) (KKPhim) as playback fallback.

## Features

- Browse, search, filter (genre / country / year / language) and paginate NguonC catalog
- Movie modal with hero backdrop, episode grid and multiple servers
- Explicit source picker: **NguonC** or **KKPhim**; the choice is remembered in `localStorage`
- Automatic fallback: if the NguonC embed host is unreachable, the app probes it and switches to KKPhim after 2s
- Episode-number mapping when the two sources have different episode counts
- My list, watch history and hash-based routing (`#film/…`, `#list/…`, `#search/…`)

## Stack

Plain HTML + CSS + ES2019 JavaScript. No bundler, no dependencies, no build step. The player is an embed iframe (HLS provided by the upstream player); `hls.js` can replace it later if the API exposes `.m3u8` directly.

## Local development

Serve the repo root over HTTP (the player iframes need an HTTP(S) origin):

```sh
python -m http.server 8080
# or: npx serve .
```

Open http://localhost:8080. Do **not** use `file://`.

## Checks

```sh
node check.js
```

Zero-dependency assertion suite for the pure helpers in `app.js` (routing, URL sanitising, ID/slug selection, episode mapping, …). Run it before every deploy.

## Deploy

### Fly.io (production: https://phimflix.fly.dev)

```sh
node check.js
fly deploy
fly status
```

`Dockerfile` serves the repo root with `pierrezemb/gostatic` on port 8080; machines scale to zero when idle.

### Vercel

Import the repo as a static site; `.vercelignore` keeps tooling files out of the deployment.

## Structure

| File | Purpose |
| --- | --- |
| `index.html` | App shell, header, filters, movie `<dialog>` |
| `style.css` | Mobile-first styles (640px / 1024px breakpoints) |
| `app.js` | API calls, routing, movie modal, player and source fallback |
| `check.js` | Self-check suite |
| `AGENTS.md` | Repo conventions for coding agents |
