require("dotenv").config();
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

const EVENTS_CFG = JSON.parse(fs.readFileSync(path.join(__dirname, "events.json"), "utf8"));
const EVENT_MAP = new Map();
for (const [slug, ev] of Object.entries(EVENTS_CFG.events)) {
  EVENT_MAP.set(slug, new Set(ev.ids));
}
const DEFAULT_EVENT = EVENTS_CFG.defaultEvent;

const app = express();
const PORT = Number(process.env.PORT || 8765);

// ---------- Config ----------
const VOTES_PER_SEC_PER_IP = Number(process.env.VOTES_PER_SEC_PER_IP || 5);
const VOTE_BURST_PER_IP = Number(process.env.VOTE_BURST_PER_IP || 12);
const VOTES_PER_MIN_PER_IP = Number(process.env.VOTES_PER_MIN_PER_IP || 300);
const REQS_PER_MIN_PER_IP = Number(process.env.REQS_PER_MIN_PER_IP || 240);
const GLOBAL_VOTES_PER_MIN = Number(process.env.GLOBAL_VOTES_PER_MIN || 20000);
const MAX_BATCH_VOTES = 10;
const FLUSH_INTERVAL_MS = 2000;
const DB_SYNC_MS = 15000;
const LOG_RETENTION_DAYS = Number(process.env.LOG_RETENTION_DAYS || 7);
const PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const POW_DIFFICULTY = Number(process.env.POW_DIFFICULTY || 2);
const CHALLENGE_TTL_MS = 30_000;
const CHALLENGE_SECRET = process.env.CHALLENGE_SECRET || crypto.randomBytes(32).toString("hex");
const IP_SALT = process.env.IP_SALT || crypto.randomBytes(16).toString("hex");
const IS_PROD = process.env.NODE_ENV === "production";
const BOT_UAS = /curl|wget|python-requests|python-urllib|urllib|go-http-client|httpie|scrapy|headlesschrome|phantomjs|playwright|puppeteer|selenium|postman|insomnia|nikto|sqlmap|masscan|zgrab|axios|node-fetch|undici/i;

const ALLOWED_ORIGINS = new Set(
  [process.env.PUBLIC_ORIGIN, ...(process.env.ALLOWED_ORIGINS || "").split(",")]
    .map(s => (s || "").trim().replace(/\/+$/, ""))
    .filter(Boolean)
);

// ---------- Postgres Store (valid TLS, multi-event composite PK) ----------
const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: true },
      max: 5,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30_000
    })
  : null;

function emptyEventCounts(slug) {
  const ids = EVENT_MAP.get(slug);
  const obj = Object.create(null);
  if (ids) for (const id of ids) obj[id] = 0;
  return obj;
}

const memory = {
  counts: Object.fromEntries([...EVENT_MAP.keys()].map(s => [s, emptyEventCounts(s)])),
  pendingCounts: Object.fromEntries([...EVENT_MAP.keys()].map(s => [s, emptyEventCounts(s)])),
  pendingLogs: [], // { eventSlug, contestantId, amount, voterToken, ipHash, uaHash }
  flushTimer: null,
  activeFlush: null,
  lastDbSync: 0,
  lastPrune: 0
};

async function initDb() {
  if (!pool) {
    console.log("[db] no DATABASE_URL — running in memory mode");
    return;
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vote_tally (
      event_slug TEXT NOT NULL,
      contestant_id TEXT NOT NULL,
      votes BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (event_slug, contestant_id)
    );
    CREATE TABLE IF NOT EXISTS votes_log (
      id BIGSERIAL PRIMARY KEY,
      event_slug TEXT NOT NULL,
      contestant_id TEXT NOT NULL,
      voter_token TEXT NOT NULL,
      ip_hash TEXT NOT NULL,
      ua_hash TEXT NOT NULL,
      amount INT NOT NULL DEFAULT 1,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS votes_log_event_created_idx ON votes_log (event_slug, created_at DESC);
    CREATE INDEX IF NOT EXISTS votes_log_ip_idx ON votes_log (ip_hash, created_at DESC);
  `);

  const slugs = [];
  const ids = [];
  for (const [slug, idSet] of EVENT_MAP.entries()) {
    for (const id of idSet) {
      slugs.push(slug);
      ids.push(id);
    }
  }
  if (slugs.length) {
    await pool.query(
      `INSERT INTO vote_tally (event_slug, contestant_id, votes)
       SELECT s, c, 0 FROM unnest($1::text[], $2::text[]) AS t(s, c)
       ON CONFLICT (event_slug, contestant_id) DO NOTHING`,
      [slugs, ids]
    );
  }
  await syncCountsFromDb();
  console.log("[db] Postgres connected (multi-event schema ready)");
}

function hasPendingForAny() {
  for (const slug of EVENT_MAP.keys()) {
    const p = memory.pendingCounts[slug];
    for (const id of Object.keys(p)) if (p[id] > 0) return true;
  }
  return false;
}

async function syncCountsFromDb() {
  if (!pool) return;
  const { rows } = await pool.query("SELECT event_slug, contestant_id, votes FROM vote_tally");
  const next = Object.fromEntries([...EVENT_MAP.keys()].map(s => [s, emptyEventCounts(s)]));
  for (const r of rows) {
    if (EVENT_MAP.has(r.event_slug) && EVENT_MAP.get(r.event_slug).has(r.contestant_id)) {
      next[r.event_slug][r.contestant_id] = Number(r.votes);
    }
  }
  for (const [slug, idSet] of EVENT_MAP.entries()) {
    for (const id of idSet) {
      next[slug][id] += memory.pendingCounts[slug][id] || 0;
    }
  }
  memory.counts = next;
  memory.lastDbSync = Date.now();
}

async function getEventCounts(slug) {
  if (!pool) return { ...memory.counts[slug] };
  const now = Date.now();
  const pending = hasPendingForAny();
  if ((!pending && !memory.activeFlush && now - memory.lastDbSync > DB_SYNC_MS) || now - memory.lastDbSync > 60_000) {
    try { await syncCountsFromDb(); } catch (e) { console.error("[db] sync error:", e.message); }
  }
  return { ...memory.counts[slug] };
}

async function getAllCounts() {
  if (pool) {
    const now = Date.now();
    const pending = hasPendingForAny();
    if ((!pending && !memory.activeFlush && now - memory.lastDbSync > DB_SYNC_MS) || now - memory.lastDbSync > 60_000) {
      try { await syncCountsFromDb(); } catch (e) { console.error("[db] sync error:", e.message); }
    }
  }
  const out = {};
  for (const slug of EVENT_MAP.keys()) out[slug] = { ...memory.counts[slug] };
  return out;
}

function flushVotes() {
  if (memory.activeFlush) return memory.activeFlush;
  if (!memory.pendingLogs.length) return Promise.resolve();
  if (!pool) {
    memory.pendingLogs.length = 0;
    for (const slug of EVENT_MAP.keys()) memory.pendingCounts[slug] = emptyEventCounts(slug);
    return Promise.resolve();
  }

  const run = (async () => {
    const logs = memory.pendingLogs.splice(0, memory.pendingLogs.length);
    const deltaMap = new Map(); // "slug|id" -> { slug, id, delta }
    for (const l of logs) {
      const k = `${l.eventSlug}|${l.contestantId}`;
      const cur = deltaMap.get(k) || { slug: l.eventSlug, id: l.contestantId, delta: 0 };
      cur.delta += l.amount;
      deltaMap.set(k, cur);
      memory.pendingCounts[l.eventSlug][l.contestantId] = Math.max(
        0,
        (memory.pendingCounts[l.eventSlug][l.contestantId] || 0) - l.amount
      );
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Single multi-row INSERT via unnest (avoids N round-trips over TLS!)
      await client.query(
        `INSERT INTO votes_log (event_slug, contestant_id, voter_token, ip_hash, ua_hash, amount)
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::int[])`,
        [
          logs.map(l => l.eventSlug),
          logs.map(l => l.contestantId),
          logs.map(l => l.voterToken),
          logs.map(l => l.ipHash),
          logs.map(l => l.uaHash),
          logs.map(l => l.amount)
        ]
      );
      const deltas = [...deltaMap.values()];
      await client.query(
        `UPDATE vote_tally vt
         SET votes = vt.votes + d.delta
         FROM unnest($1::text[], $2::text[], $3::bigint[]) AS d(slug, id, delta)
         WHERE vt.event_slug = d.slug AND vt.contestant_id = d.id`,
        [deltas.map(d => d.slug), deltas.map(d => d.id), deltas.map(d => d.delta)]
      );
      // Opportunistic retention cleanup so Neon stays well below 1 GB
      if (LOG_RETENTION_DAYS > 0 && Date.now() - memory.lastPrune > PRUNE_INTERVAL_MS) {
        memory.lastPrune = Date.now();
        await client.query(
          "DELETE FROM votes_log WHERE created_at < now() - ($1::int * INTERVAL '1 day')",
          [LOG_RETENTION_DAYS]
        );
      }
      await client.query("COMMIT");
      memory.lastDbSync = Date.now();
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      memory.pendingLogs.unshift(...logs);
      for (const d of deltaMap.values()) {
        memory.pendingCounts[d.slug][d.id] = (memory.pendingCounts[d.slug][d.id] || 0) + d.delta;
      }
      console.error("[db] flush error:", e.message);
    } finally {
      client.release();
    }
  })();

  memory.activeFlush = run.finally(() => {
    memory.activeFlush = null;
    if (memory.pendingLogs.length) scheduleFlush();
  });
  return memory.activeFlush;
}

function scheduleFlush() {
  if (memory.flushTimer) return;
  memory.flushTimer = setTimeout(() => {
    memory.flushTimer = null;
    flushVotes().catch(() => {});
  }, FLUSH_INTERVAL_MS);
}

// Wait for in-flight flush before exiting so Render restarts never drop votes
let shuttingDown = false;
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearTimeout(memory.flushTimer);
    memory.flushTimer = null;
    try {
      if (memory.activeFlush) await memory.activeFlush;
      if (memory.pendingLogs.length) await flushVotes();
    } catch {}
    if (pool) await pool.end().catch(() => {});
    process.exit(0);
  });
}

// ---------- Anti-bot, CORS, Trusted Proxy IP, Nonce Expiry ----------
const windows = new Map();
function hit(key, now, maxReqs, voteDelta = 0) {
  let w = windows.get(key);
  if (!w || now - w.start > 60_000) {
    w = { start: now, reqs: 0, votes: 0 };
    windows.set(key, w);
  }
  if (w.reqs + 1 > maxReqs) return false;
  if (voteDelta > 0 && w.votes + voteDelta > VOTES_PER_MIN_PER_IP) return false;
  w.reqs++;
  w.votes += voteDelta;
  if (windows.size > 20_000) {
    for (const [k, v] of windows) if (now - v.start > 60_000) windows.delete(k);
  }
  return true;
}

const buckets = new Map();
function takeVoteTokens(ip, count, now) {
  let b = buckets.get(ip);
  if (!b) {
    b = { tokens: VOTE_BURST_PER_IP, last: now };
    buckets.set(ip, b);
  }
  const elapsedSec = Math.max(0, (now - b.last) / 1000);
  b.tokens = Math.min(VOTE_BURST_PER_IP, b.tokens + elapsedSec * VOTES_PER_SEC_PER_IP);
  b.last = now;
  if (buckets.size > 20_000) {
    for (const [k, v] of buckets) if (now - v.last > 120_000) buckets.delete(k);
  }
  if (b.tokens < count) return false;
  b.tokens -= count;
  return true;
}

let globalVotes = { start: Date.now(), count: 0 };
const hash = s => crypto.createHash("sha256").update(String(s)).digest("hex");
const sign = data => crypto.createHmac("sha256", CHALLENGE_SECRET).update(data).digest("hex");

// Use platform-verified client IP instead of spoofable leftmost X-Forwarded-For[0]
function clientIp(req) {
  const cf = req.headers["cf-connecting-ip"];
  if (cf && typeof cf === "string") return cf.trim();
  const trueIp = req.headers["true-client-ip"];
  if (trueIp && typeof trueIp === "string") return trueIp.trim();
  const xff = String(req.headers["x-forwarded-for"] || "").split(",").map(s => s.trim()).filter(Boolean);
  // Render appends the real client IP at the rightmost hop (not leftmost!)
  if (xff.length > 0) return xff[xff.length - 1];
  return req.socket.remoteAddress || "unknown";
}

function isAllowedOrigin(origin) {
  if (!origin) return false;
  const localOrigin = `http://localhost:${PORT}`;
  if (origin === localOrigin) return true;
  if (!IS_PROD && origin === `http://127.0.0.1:${PORT}`) return true;
  return ALLOWED_ORIGINS.has(origin);
}

function isWebsiteRequest(req, requireOrigin = true) {
  const ua = String(req.headers["user-agent"] || "");
  if (!ua || ua.length < 15 || BOT_UAS.test(ua)) {
    return { ok: false, reason: "Automated clients are not allowed" };
  }
  const origin = String(req.headers.origin || "").replace(/\/+$/, "");
  const referer = String(req.headers.referer || "");
  const secFetchSite = String(req.headers["sec-fetch-site"] || "");
  const secFetchMode = String(req.headers["sec-fetch-mode"] || "");
  const localOrigins = [`http://localhost:${PORT}`, ...(IS_PROD ? [] : [`http://127.0.0.1:${PORT}`])];
  const trustedPrefixes = [...ALLOWED_ORIGINS, ...localOrigins];
  const originAllowed = isAllowedOrigin(origin);
  // Allow empty Referer for privacy browsers (Brave/DuckDuckGo/WebViews) when Origin is valid!
  const refererAllowed = !referer || trustedPrefixes.some(o => referer === o || referer.startsWith(o + "/"));
  // Browsers omit Origin on same-origin GET fetch(); trust same-origin via Sec-Fetch-Site or Referer!
  const sameOriginGetOk = !origin && req.method === "GET" && (
    secFetchSite === "same-origin" ||
    (referer && trustedPrefixes.some(o => referer === o || referer.startsWith(o + "/")))
  );

  if (IS_PROD) {
    if (requireOrigin && !originAllowed && !sameOriginGetOk) return { ok: false, reason: "Vote directly from the website" };
    if (!refererAllowed) return { ok: false, reason: "Vote directly from the website" };
    if (secFetchMode && secFetchMode !== "cors") return { ok: false, reason: "Vote directly from the website" };
    if (secFetchSite && !["cross-site", "same-origin", "same-site"].includes(secFetchSite)) {
      return { ok: false, reason: "Vote directly from the website" };
    }
  } else {
    if (origin && !originAllowed) return { ok: false, reason: "Invalid origin" };
    if (!refererAllowed) return { ok: false, reason: "Invalid referer" };
  }
  return { ok: true, origin: origin || localOrigins[0] };
}

// Replay map: nonce -> expMs (evict ONLY expired entries, never .clear()!)
const usedNonces = new Map();
function evictExpiredNonces(now) {
  for (const [n, exp] of usedNonces) {
    if (exp < now) usedNonces.delete(n);
  }
}

function challengeOrigin(req) {
  const origin = String(req.headers.origin || "").replace(/\/+$/, "");
  if (origin) return origin;
  const referer = String(req.headers.referer || "");
  if (referer) {
    try { return new URL(referer).origin; } catch {}
  }
  const host = String(req.headers.host || "");
  if (host) return `${req.headers["x-forwarded-proto"] === "https" || IS_PROD ? "https" : "http"}://${host}`;
  return [...ALLOWED_ORIGINS][0] || `http://localhost:${PORT}`;
}

function makeChallenge(req) {
  const ip = clientIp(req);
  const uaH = hash(String(req.headers["user-agent"] || "")).slice(0, 16);
  const origin = challengeOrigin(req);
  const nonce = crypto.randomBytes(10).toString("hex");
  const exp = Date.now() + CHALLENGE_TTL_MS;
  const payload = `${ip}|${uaH}|${origin}|${nonce}|${exp}|${POW_DIFFICULTY}`;
  return { nonce, exp, difficulty: POW_DIFFICULTY, sig: sign(payload) };
}

function verifyChallenge(ch, req) {
  if (!ch || typeof ch.nonce !== "string" || !/^[a-f0-9]{16,32}$/.test(ch.nonce) || !ch.exp || !ch.sig) return false;
  const now = Date.now();
  const exp = Number(ch.exp);
  if (!Number.isFinite(exp) || exp < now || exp > now + CHALLENGE_TTL_MS + 5000) return false;
  if (usedNonces.size > 5000) evictExpiredNonces(now);
  if (usedNonces.has(ch.nonce)) return false;
  if (typeof ch.solution !== "string" && typeof ch.solution !== "number") return false;
  const uaH = hash(String(req.headers["user-agent"] || "")).slice(0, 16);
  const origin = challengeOrigin(req);
  const payload = `${clientIp(req)}|${uaH}|${origin}|${ch.nonce}|${exp}|${POW_DIFFICULTY}`;
  const a = Buffer.from(String(ch.sig));
  const b = Buffer.from(sign(payload));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  const prefix = "0".repeat(POW_DIFFICULTY);
  if (!hash(`${ch.nonce}:${ch.solution}`).startsWith(prefix)) return false;
  usedNonces.set(ch.nonce, exp + 5000);
  return true;
}

// ---------- Middleware ----------
app.disable("x-powered-by");
app.use((req, res, next) => {
  const origin = String(req.headers.origin || "").replace(/\/+$/, "");
  if (isAllowedOrigin(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

// Strict JSON limit (only on /api routes)
app.use("/api", express.json({ limit: "1kb" }));

// Block direct static access to backend source files BEFORE express.static!
app.use(["/server.js", "/build.js", "/test-smoke.js", "/package.json", "/package-lock.json", "/worker", "/dist", "/blogger-theme.xml", "/.env"], (_req, res) => {
  res.sendStatus(404);
});

// Static assets: long-lived immutable cache for images, short cache for HTML/JS/CSS
app.use("/assets", express.static(path.join(__dirname, "assets"), {
  maxAge: "7d",
  immutable: true,
  setHeaders: res => res.setHeader("Cache-Control", "public, max-age=604800, immutable")
}));
app.use(express.static(__dirname, {
  maxAge: "5m",
  dotfiles: "ignore",
  index: "index.html"
}));

// ---------- API Routes ----------
// Zero DB query on /api/health so Neon scales to zero!
app.get("/api/health", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ ok: true, db: !!pool });
});

app.get("/api/challenge", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const check = isWebsiteRequest(req, true);
  if (!check.ok) return res.status(403).json({ error: check.reason });
  if (!hit("r:" + clientIp(req), Date.now(), REQS_PER_MIN_PER_IP)) {
    return res.status(429).json({ error: "Too many requests" });
  }
  res.json(makeChallenge(req));
});

// NO Set-Cookie anywhere → CDN/edge caching works cleanly!
app.get("/api/results", async (req, res) => {
  const ip = clientIp(req);
  if (!hit("r:" + ip, Date.now(), REQS_PER_MIN_PER_IP)) {
    return res.status(429).json({ error: "Too many requests" });
  }
  const eventParam = req.query.event;
  try {
    res.setHeader("Cache-Control", "public, max-age=10, s-maxage=15");
    if (eventParam === "all") {
      return res.json({ events: await getAllCounts() });
    }
    const slug = typeof eventParam === "string" && eventParam.length ? eventParam : DEFAULT_EVENT;
    if (!EVENT_MAP.has(slug)) {
      return res.status(400).json({ error: "Unknown event" });
    }
    return res.json({ event: slug, counts: await getEventCounts(slug) });
  } catch {
    res.status(500).json({ error: "Temporarily unavailable" });
  }
});

app.post("/api/vote", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const now = Date.now();
  const ip = clientIp(req);
  const ua = String(req.headers["user-agent"] || "");

  const check = isWebsiteRequest(req, true);
  if (!check.ok) return res.status(403).json({ error: check.reason });
  if (!String(req.headers["content-type"] || "").toLowerCase().includes("application/json")) {
    return res.status(415).json({ error: "Invalid request format" });
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  if (body.website) return res.status(400).json({ error: "Invalid submission" });
  if (typeof body.voterToken !== "string" || body.voterToken.length < 8 || body.voterToken.length > 80) {
    return res.status(400).json({ error: "Invalid voter token" });
  }

  const eventSlug = body.event === undefined ? DEFAULT_EVENT : body.event;
  if (typeof eventSlug !== "string" || !EVENT_MAP.has(eventSlug)) {
    return res.status(400).json({ error: "Unknown event" });
  }
  const allowedIds = EVENT_MAP.get(eventSlug);

  // Strict allowlist validation — reject junk IDs or invalid numbers immediately
  const batchEntries = [];
  if (body.votes && typeof body.votes === "object" && !Array.isArray(body.votes)) {
    const keys = Object.keys(body.votes);
    if (keys.length === 0 || keys.length > MAX_BATCH_VOTES) {
      return res.status(400).json({ error: `Batch must contain 1-${MAX_BATCH_VOTES} votes` });
    }
    for (const id of keys) {
      const val = body.votes[id];
      if (!allowedIds.has(id) || typeof val !== "number" || !Number.isInteger(val) || val < 1 || val > MAX_BATCH_VOTES) {
        return res.status(400).json({ error: "Invalid vote entry" });
      }
      batchEntries.push([id, val]);
    }
  } else if (typeof body.contestantId === "string" && allowedIds.has(body.contestantId)) {
    const n = body.count === undefined ? 1 : body.count;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAX_BATCH_VOTES) {
      return res.status(400).json({ error: "Invalid vote count" });
    }
    batchEntries.push([body.contestantId, n]);
  } else {
    return res.status(400).json({ error: "Invalid vote entry" });
  }

  const totalVotes = batchEntries.reduce((s, [, n]) => s + n, 0);
  if (totalVotes < 1 || totalVotes > MAX_BATCH_VOTES) {
    return res.status(400).json({ error: `Batch must contain 1-${MAX_BATCH_VOTES} votes` });
  }

  if (!hit("r:" + ip, now, REQS_PER_MIN_PER_IP)) {
    return res.status(429).json({ error: "Too many requests. Slow down." });
  }
  if (!takeVoteTokens(ip, totalVotes, now)) {
    return res.status(429).json({ error: `Too fast — max ~${VOTES_PER_SEC_PER_IP} votes/sec` });
  }
  if (!hit("v:" + ip, now, REQS_PER_MIN_PER_IP, totalVotes)) {
    return res.status(429).json({ error: "Vote rate limit reached. Try again shortly." });
  }
  if (now - globalVotes.start > 60_000) globalVotes = { start: now, count: 0 };
  if (globalVotes.count + totalVotes > GLOBAL_VOTES_PER_MIN) {
    return res.status(429).json({ error: "Site busy. Please retry shortly." });
  }
  globalVotes.count += totalVotes;

  if (!verifyChallenge(body.challenge, req)) {
    return res.status(403).json({ error: "Please retry" });
  }

  const voterHash = hash(body.voterToken);
  const ipHash = hash(ip + IP_SALT);
  const uaHash = hash(ua);
  for (const [id, amount] of batchEntries) {
    memory.counts[eventSlug][id] = (memory.counts[eventSlug][id] || 0) + amount;
    memory.pendingCounts[eventSlug][id] = (memory.pendingCounts[eventSlug][id] || 0) + amount;
    memory.pendingLogs.push({ eventSlug, contestantId: id, amount, voterToken: voterHash, ipHash, uaHash });
  }
  scheduleFlush();
  res.json({ ok: true, event: eventSlug, accepted: totalVotes, counts: { ...memory.counts[eventSlug] } });
});

// Malformed JSON / oversized body error handler
app.use((err, _req, res, next) => {
  if (err && err.type === "entity.too.large") return res.status(413).json({ error: "Payload too large" });
  if (err && err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
  return next(err);
});

initDb()
  .then(() => app.listen(PORT, "0.0.0.0", () => console.log(`[lockupp2] listening on :${PORT}`)))
  .catch(e => {
    console.error("[db] init failed:", e.message);
    app.listen(PORT, "0.0.0.0", () => console.log(`[lockupp2] degraded memory mode on :${PORT}`));
  });
