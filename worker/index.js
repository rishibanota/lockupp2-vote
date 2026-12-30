// Cloudflare Worker + D1 adapter — deploy via dash.cloudflare.com (rishibanota2 web UI ONLY, NEVER wrangler!)
// Required D1 binding: DB
// Required env vars: CHALLENGE_SECRET, IP_SALT, ALLOWED_ORIGINS (comma-separated, no trailing slash)

const EVENTS = {
  "lockupp-s2": new Set(["faisu", "uorfi", "rajat", "abhishek", "siwet", "avinash", "rakhi", "kashish"]),
  "lockupp-s2-evict": new Set(["faisu", "uorfi", "rajat", "abhishek", "siwet", "avinash", "rakhi", "kashish"]),
  "lockupp-s2-battle": new Set(["faisu", "uorfi", "rajat", "abhishek", "siwet", "avinash", "rakhi", "kashish"])
};
const DEFAULT_EVENT = "lockupp-s2";
const MAX_BATCH = 10;
const POW_DIFFICULTY = 2;
const CHALLENGE_TTL_MS = 30000;
const BOT_UAS = /curl|wget|python-requests|python-urllib|urllib|go-http-client|httpie|scrapy|headlesschrome|phantomjs|playwright|puppeteer|selenium|postman|insomnia|nikto|sqlmap|masscan|zgrab|axios|node-fetch|undici/i;

const usedNonces = new Map();
const buckets = new Map();

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function hmacHex(secret, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

function challengeOrigin(req) {
  const origin = (req.headers.get("origin") || "").replace(/\/+$/, "");
  if (origin) return origin;
  const referer = req.headers.get("referer") || "";
  if (referer) {
    try { return new URL(referer).origin; } catch {}
  }
  return new URL(req.url).origin;
}

function allowedOrigins(env) {
  return new Set(String(env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim().replace(/\/+$/, "")).filter(Boolean));
}

function corsHeaders(req, env) {
  const origin = (req.headers.get("origin") || "").replace(/\/+$/, "");
  const h = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "strict-origin-when-cross-origin"
  };
  if (origin && allowedOrigins(env).has(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Vary"] = "Origin";
    h["Access-Control-Allow-Methods"] = "GET,POST,OPTIONS";
    h["Access-Control-Allow-Headers"] = "Content-Type";
    h["Access-Control-Max-Age"] = "86400";
  }
  return h;
}

function json(data, status, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...headers }
  });
}

function checkOrigin(req, env) {
  const ua = req.headers.get("user-agent") || "";
  if (!ua || ua.length < 15 || BOT_UAS.test(ua)) return false;
  const origin = (req.headers.get("origin") || "").replace(/\/+$/, "");
  const referer = req.headers.get("referer") || "";
  const sfs = req.headers.get("sec-fetch-site") || "";
  const sfm = req.headers.get("sec-fetch-mode") || "";
  const allowed = allowedOrigins(env);
  const sameOriginGetOk = !origin && req.method === "GET" && (
    sfs === "same-origin" || (referer && [...allowed].some(o => referer === o || referer.startsWith(o + "/")))
  );
  if (!allowed.has(origin) && !sameOriginGetOk) return false;
  if (referer && ![...allowed].some(o => referer === o || referer.startsWith(o + "/"))) return false;
  if (sfm && sfm !== "cors") return false;
  return true;
}

function takeTokens(ip, count, now) {
  let b = buckets.get(ip);
  if (!b) { b = { tokens: 12, last: now }; buckets.set(ip, b); }
  b.tokens = Math.min(12, b.tokens + Math.max(0, (now - b.last) / 1000) * 5);
  b.last = now;
  if (buckets.size > 10000) for (const [k, v] of buckets) if (now - v.last > 120000) buckets.delete(k);
  if (b.tokens < count) return false;
  b.tokens -= count;
  return true;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const baseHeaders = corsHeaders(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: baseHeaders });

    if (url.pathname === "/api/health" && req.method === "GET") {
      return json({ ok: true, db: !!env.DB }, 200, { ...baseHeaders, "Cache-Control": "no-store" });
    }

    if (url.pathname === "/api/results" && req.method === "GET") {
      const evParam = url.searchParams.get("event");
      const cache = { ...baseHeaders, "Cache-Control": "public, max-age=10, s-maxage=15" };
      if (evParam === "all") {
        const { results } = await env.DB.prepare("SELECT event_slug, contestant_id, votes FROM vote_tally").all();
        const events = {};
        for (const s of Object.keys(EVENTS)) {
          events[s] = {};
          for (const id of EVENTS[s]) events[s][id] = 0;
        }
        for (const r of results || []) {
          if (events[r.event_slug] && EVENTS[r.event_slug].has(r.contestant_id)) {
            events[r.event_slug][r.contestant_id] = Number(r.votes);
          }
        }
        return json({ events }, 200, cache);
      }
      const slug = evParam || DEFAULT_EVENT;
      if (!Object.prototype.hasOwnProperty.call(EVENTS, slug)) return json({ error: "Unknown event" }, 400, { ...baseHeaders, "Cache-Control": "no-store" });
      const { results } = await env.DB.prepare("SELECT contestant_id, votes FROM vote_tally WHERE event_slug = ?").bind(slug).all();
      const counts = {};
      for (const id of EVENTS[slug]) counts[id] = 0;
      for (const r of results || []) if (EVENTS[slug].has(r.contestant_id)) counts[r.contestant_id] = Number(r.votes);
      return json({ event: slug, counts }, 200, cache);
    }

    if (url.pathname === "/api/challenge" && req.method === "GET") {
      const ns = { ...baseHeaders, "Cache-Control": "no-store" };
      if (!checkOrigin(req, env)) return json({ error: "Vote directly from the website" }, 403, ns);
      const ip = req.headers.get("cf-connecting-ip") || "unknown";
      const uaH = (await sha256Hex(req.headers.get("user-agent") || "")).slice(0, 16);
      const origin = challengeOrigin(req);
      const nonceBytes = new Uint8Array(10);
      crypto.getRandomValues(nonceBytes);
      const nonce = [...nonceBytes].map(b => b.toString(16).padStart(2, "0")).join("");
      const exp = Date.now() + CHALLENGE_TTL_MS;
      const sig = await hmacHex(env.CHALLENGE_SECRET, `${ip}|${uaH}|${origin}|${nonce}|${exp}|${POW_DIFFICULTY}`);
      return json({ nonce, exp, difficulty: POW_DIFFICULTY, sig }, 200, ns);
    }

    if (url.pathname === "/api/vote" && req.method === "POST") {
      const ns = { ...baseHeaders, "Cache-Control": "no-store" };
      if (!checkOrigin(req, env)) return json({ error: "Vote directly from the website" }, 403, ns);
      if (!(req.headers.get("content-type") || "").toLowerCase().includes("application/json")) return json({ error: "Invalid request format" }, 415, ns);
      const raw = await req.text();
      if (raw.length > 1024) return json({ error: "Payload too large" }, 413, ns);
      let body;
      try { body = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400, ns); }
      if (!body || typeof body !== "object" || body.website) return json({ error: "Invalid submission" }, 400, ns);
      if (typeof body.voterToken !== "string" || body.voterToken.length < 8 || body.voterToken.length > 80) return json({ error: "Invalid voter token" }, 400, ns);

      const slug = body.event === undefined ? DEFAULT_EVENT : body.event;
      if (typeof slug !== "string" || !Object.prototype.hasOwnProperty.call(EVENTS, slug)) return json({ error: "Unknown event" }, 400, ns);
      const allowedIds = EVENTS[slug];
      const entries = [];
      if (body.votes && typeof body.votes === "object" && !Array.isArray(body.votes)) {
        const keys = Object.keys(body.votes);
        if (!keys.length || keys.length > MAX_BATCH) return json({ error: "Invalid batch" }, 400, ns);
        for (const id of keys) {
          const n = body.votes[id];
          if (!allowedIds.has(id) || typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAX_BATCH) return json({ error: "Invalid vote entry" }, 400, ns);
          entries.push([id, n]);
        }
      } else {
        return json({ error: "Invalid vote entry" }, 400, ns);
      }
      const total = entries.reduce((s, [, n]) => s + n, 0);
      if (total < 1 || total > MAX_BATCH) return json({ error: "Invalid batch total" }, 400, ns);

      const now = Date.now();
      const ip = req.headers.get("cf-connecting-ip") || "unknown";
      if (!takeTokens(ip, total, now)) return json({ error: "Too fast — max ~5 votes/sec" }, 429, ns);

      const ch = body.challenge;
      if (!ch || typeof ch.nonce !== "string" || !/^[a-f0-9]{16,32}$/.test(ch.nonce) || !ch.exp || !ch.sig) return json({ error: "Please retry" }, 403, ns);
      const exp = Number(ch.exp);
      if (!Number.isFinite(exp) || exp < now || exp > now + CHALLENGE_TTL_MS + 5000) return json({ error: "Please retry" }, 403, ns);
      if (usedNonces.size > 5000) for (const [k, v] of usedNonces) if (v < now) usedNonces.delete(k);
      if (usedNonces.has(ch.nonce)) return json({ error: "Please retry" }, 403, ns);
      const uaH = (await sha256Hex(req.headers.get("user-agent") || "")).slice(0, 16);
      const origin = challengeOrigin(req);
      const expected = await hmacHex(env.CHALLENGE_SECRET, `${ip}|${uaH}|${origin}|${ch.nonce}|${exp}|${POW_DIFFICULTY}`);
      if (!timingSafeEqual(String(ch.sig), expected)) return json({ error: "Please retry" }, 403, ns);
      if (!(await sha256Hex(`${ch.nonce}:${ch.solution}`)).startsWith("0".repeat(POW_DIFFICULTY))) return json({ error: "Please retry" }, 403, ns);
      usedNonces.set(ch.nonce, exp + 5000);

      const voterHash = await sha256Hex(body.voterToken);
      const ipHash = await sha256Hex(ip + (env.IP_SALT || ""));
      const uaFullHash = await sha256Hex(req.headers.get("user-agent") || "");

      const stmts = [];
      for (const [id, amt] of entries) {
        stmts.push(env.DB.prepare("UPDATE vote_tally SET votes = votes + ? WHERE event_slug = ? AND contestant_id = ?").bind(amt, slug, id));
        stmts.push(env.DB.prepare("INSERT INTO votes_log (event_slug, contestant_id, voter_token, ip_hash, ua_hash, amount, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(slug, id, voterHash, ipHash, uaFullHash, amt, now));
      }
      await env.DB.batch(stmts);
      const { results } = await env.DB.prepare("SELECT contestant_id, votes FROM vote_tally WHERE event_slug = ?").bind(slug).all();
      const counts = {};
      for (const id of allowedIds) counts[id] = 0;
      for (const r of results || []) if (allowedIds.has(r.contestant_id)) counts[r.contestant_id] = Number(r.votes);
      return json({ ok: true, event: slug, accepted: total, counts }, 200, ns);
    }

    return json({ error: "Not found" }, 404, baseHeaders);
  }
};
