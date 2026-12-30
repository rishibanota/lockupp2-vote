const assert = require("assert");
const crypto = require("crypto");
const { spawn } = require("child_process");

const PORT = 18765;
const BASE = `http://localhost:${PORT}`;
const ORIGIN = `http://localhost:${PORT}`;
const GOOD_UA = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36";

function sha256(s) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

function solve(ch) {
  const prefix = "0".repeat(ch.difficulty);
  for (let i = 0; i < 200_000; i++) {
    const sol = String(i);
    if (sha256(`${ch.nonce}:${sol}`).startsWith(prefix)) return { ...ch, solution: sol };
  }
  throw new Error("Could not solve PoW");
}

async function waitReady() {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error("Server failed to start");
}

async function run() {
  const proc = spawn(process.execPath, ["server.js"], {
    env: {
      ...process.env,
      PORT: String(PORT),
      NODE_ENV: "production",
      PUBLIC_ORIGIN: ORIGIN,
      ALLOWED_ORIGINS: ORIGIN,
      CHALLENGE_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
      IP_SALT: "test-salt-abcdef",
      VOTES_PER_SEC_PER_IP: "5",
      VOTE_BURST_PER_IP: "12"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  try {
    await waitReady();
    let passed = 0;
    const check = (name, cond, extra = "") => {
      assert.ok(cond, `${name} FAILED ${extra}`);
      passed++;
      console.log(`PASS  ${name}`);
    };

    // 1. Health & Results headers (no Set-Cookie, cacheable)
    const hr = await fetch(`${BASE}/api/health`);
    check("health 200", hr.status === 200);
    const rr = await fetch(`${BASE}/api/results?event=lockupp-s2`);
    check("results 200", rr.status === 200);
    check("results NO Set-Cookie", !rr.headers.get("set-cookie"), rr.headers.get("set-cookie"));
    check("results cache-control public", (rr.headers.get("cache-control") || "").includes("s-maxage=15"));
    check("results event unknown -> 400", (await fetch(`${BASE}/api/results?event=evil`)).status === 400);

    // 2. Static asset immutable cache + server files blocked
    const ar = await fetch(`${BASE}/assets/faisu.webp`);
    check("avatar 200", ar.status === 200);
    check("avatar immutable cache", (ar.headers.get("cache-control") || "").includes("immutable"));
    check("server.js blocked", (await fetch(`${BASE}/server.js`)).status === 404);
    check("package.json blocked", (await fetch(`${BASE}/package.json`)).status === 404);

    // 3. CORS preflight max-age
    const opt = await fetch(`${BASE}/api/vote`, {
      method: "OPTIONS",
      headers: { Origin: ORIGIN, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "Content-Type" }
    });
    check("OPTIONS 204", opt.status === 204);
    check("Access-Control-Max-Age 86400", opt.headers.get("access-control-max-age") === "86400");

    // 4. Rejections (bot UA, bad Origin, text/plain, oversized, honeypot, junk ID, negative, float, string)
    const badPost = (headers, body) => fetch(`${BASE}/api/vote`, { method: "POST", headers, body });
    const stdHeaders = { "User-Agent": GOOD_UA, Origin: ORIGIN, "Content-Type": "application/json" };

    check("curl UA -> 403", (await badPost({ "User-Agent": "curl/8.0.0", Origin: ORIGIN, "Content-Type": "application/json" }, JSON.stringify({ votes: { faisu: 1 }, voterToken: "tok_12345678" }))).status === 403);
    check("bad Origin -> 403", (await badPost({ ...stdHeaders, Origin: "https://evil.example" }, JSON.stringify({ votes: { faisu: 1 }, voterToken: "tok_12345678" }))).status === 403);
    check("text/plain -> 415", (await badPost({ ...stdHeaders, "Content-Type": "text/plain" }, "bad")).status === 415);
    check("oversized > 1kb -> 413", (await badPost(stdHeaders, JSON.stringify({ pad: "x".repeat(1500) }))).status === 413);
    check("honeypot -> 400", (await badPost(stdHeaders, JSON.stringify({ website: "http://spam", votes: { faisu: 1 }, voterToken: "tok_12345678" }))).status === 400);
    check("__proto__ / neg -> 400", (await badPost(stdHeaders, JSON.stringify({ votes: { __proto__: -5 }, voterToken: "tok_12345678" }))).status === 400);
    check("unknown id -> 400", (await badPost(stdHeaders, JSON.stringify({ votes: { admin: 1 }, voterToken: "tok_12345678" }))).status === 400);
    check("float -> 400", (await badPost(stdHeaders, JSON.stringify({ votes: { faisu: 1.5 }, voterToken: "tok_12345678" }))).status === 400);
    check("string count -> 400", (await badPost(stdHeaders, JSON.stringify({ votes: { faisu: "1" }, voterToken: "tok_12345678" }))).status === 400);
    check("over batch -> 400", (await badPost(stdHeaders, JSON.stringify({ votes: { faisu: 99 }, voterToken: "tok_12345678" }))).status === 400);
    check("short token -> 400", (await badPost(stdHeaders, JSON.stringify({ votes: { faisu: 1 }, voterToken: "abc" }))).status === 400);
    check("bad event -> 400", (await badPost(stdHeaders, JSON.stringify({ event: "drop table", votes: { faisu: 1 }, voterToken: "tok_12345678" }))).status === 400);

    // 5. Same-origin GET /api/challenge (no Origin!) -> POST /api/vote (with Origin!) + replay check
    const soChRes = await fetch(`${BASE}/api/challenge`, { headers: { "User-Agent": GOOD_UA, "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors", Referer: `${ORIGIN}/` } });
    check("challenge 200 (same-origin GET, no Origin)", soChRes.status === 200);
    const soCh = solve(await soChRes.json());
    const soVoteRes = await badPost(stdHeaders, JSON.stringify({ event: "lockupp-s2", votes: { uorfi: 1 }, voterToken: "tok_so_1234567", challenge: soCh, website: "" }));
    check("same-origin vote 200 (GET no-Origin -> POST with-Origin)", soVoteRes.status === 200);
    const noOrigPost = await badPost({ "User-Agent": GOOD_UA, "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, JSON.stringify({ votes: { faisu: 1 }, voterToken: "tok_12345678" }));
    check("POST without Origin -> 403", noOrigPost.status === 403);
    const chRes = await fetch(`${BASE}/api/challenge`, { headers: { "User-Agent": GOOD_UA, Origin: ORIGIN } });
    check("challenge 200 (empty Referer)", chRes.status === 200);
    const ch = solve(await chRes.json());
    const voteRes = await badPost(stdHeaders, JSON.stringify({ event: "lockupp-s2", votes: { faisu: 2 }, voterToken: "tok_valid_12345", challenge: ch, website: "" }));
    check("real vote 200 (empty Referer)", voteRes.status === 200);
    const voteData = await voteRes.json();
    check("tally incremented by +2", voteData.counts.faisu === 2);

    // 6. Replay nonce -> 403
    const replay = await badPost(stdHeaders, JSON.stringify({ event: "lockupp-s2", votes: { faisu: 1 }, voterToken: "tok_valid_12345", challenge: ch, website: "" }));
    check("replayed nonce -> 403", replay.status === 403);

    // 7. Spoofed leftmost X-Forwarded-For does NOT bypass token bucket (burst=12; already used 2 → 10 left)
    const ch2 = solve(await (await fetch(`${BASE}/api/challenge`, { headers: { "User-Agent": GOOD_UA, Origin: ORIGIN, "X-Forwarded-For": "1.1.1.1, 9.9.9.9" } })).json());
    const v2 = await badPost({ ...stdHeaders, "X-Forwarded-For": "1.1.1.1, 9.9.9.9" }, JSON.stringify({ event: "lockupp-s2", votes: { faisu: 10 }, voterToken: "tok_valid_12345", challenge: ch2, website: "" }));
    check("IP hop vote 200 (10)", v2.status === 200);
    const ch3 = solve(await (await fetch(`${BASE}/api/challenge`, { headers: { "User-Agent": GOOD_UA, Origin: ORIGIN, "X-Forwarded-For": "2.2.2.2, 9.9.9.9" } })).json());
    const v3 = await badPost({ ...stdHeaders, "X-Forwarded-For": "2.2.2.2, 9.9.9.9" }, JSON.stringify({ event: "lockupp-s2", votes: { faisu: 10 }, voterToken: "tok_valid_12345", challenge: ch3, website: "" }));
    check("spoofed leftmost XFF blocked -> 429", v3.status === 429);

    // 8. Check eviction event isolated from main event
    const evData = await (await fetch(`${BASE}/api/results?event=lockupp-s2-evict`)).json();
    check("events isolated (evict faisu=0)", evData.counts.faisu === 0);

    // 9. All 5 HTML routes render 200
    for (const p of ["/", "/eviction/", "/battle/", "/results/", "/about/"]) {
      const r = await fetch(`${BASE}${p}`);
      check(`page ${p} 200`, r.status === 200);
    }

    console.log(`\nALL ${passed} LOCAL SMOKE & SECURITY CHECKS PASSED!`);
  } finally {
    proc.kill("SIGTERM");
    await new Promise(r => setTimeout(r, 200));
  }
}

run().catch(e => {
  console.error(e);
  process.exit(1);
});
