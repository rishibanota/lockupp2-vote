# Lock Upp 2 · Fans ka Kalesh (`lockupp2-vote`)

Unofficial, mobile-first, multi-page fan voting hub for **Lock Upp 2: Control Ya Kalesh** (premieres 16 Jan 2027 on Netflix), built with a reusable multi-event `event_slug` architecture so future trending shows/matches can reuse the exact same backend and database.

## Routes
- `/` — Most Wanted Inmate (pre-premiere rumor shortlist poll)
- `/eviction/` — First Lock-Out Prediction (`event_slug: lockupp-s2-evict`)
- `/battle/` — Head-to-Head Kalesh Battles (`event_slug: lockupp-s2-battle`)
- `/results/` — Live Standings + client-side `1080×1350` PNG share card
- `/about/` — Unofficial disclaimer, privacy policy, and contact notice

## Architecture Options (Both Supported, Zero Shared Production Accounts)
1. **Cloudflare Pages + Workers + D1** (`worker/index.js` + `worker/schema.sql` + `dist/`). Deploy via `dash.cloudflare.com` under `rishibanota2@gmail.com` (**never** local `wrangler`).
2. **Render Free + Neon Free + Blogger** (`server.js` + `blogger-theme.xml`). Keep max 1 warm Render free service per workspace (health ping targets `/api/health` only, zero DB query!).

## Build & Verify
```bash
npm install
SITE_URL=https://YOUR-SITE API_BASE=https://YOUR-API ASSET_BASE=https://YOUR-SITE node build.js
node test-smoke.js
```

Never commit `.env`, database URLs, cookies, or API secrets.
