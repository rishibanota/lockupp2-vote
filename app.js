(function () {
  "use strict";

  const CFG = window.POLL_CONFIG || {};
  const API_BASE = (window.POLL_API_BASE || "").replace(/\/+$/, "");
  const PAGE = document.body.dataset.page || "vote";
  const EVENT_SLUG = document.body.dataset.event || CFG.defaultEvent || "lockupp-s2";
  const CONTESTANTS = Array.isArray(CFG.contestants) ? CFG.contestants : [];
  const C_MAP = new Map(CONTESTANTS.map(c => [c.id, c]));
  const BATTLES = Array.isArray(CFG.battles) ? CFG.battles : [];
  const EV_CFG = (CFG.events && CFG.events[EVENT_SLUG]) || { slug: EVENT_SLUG, cta: "Vote +1", ctaHi: "सपोर्ट +1", ids: CONTESTANTS.map(c => c.id) };
  const HASHTAGS = CFG.hashtags || "#LockUpp2 #LockUppControlYaKalesh";
  const SHARE_URL = (window.POLL_SHARE_URL || location.origin + "/").replace(/\?.*$/, "");
  const PREMIERE_MS = Date.parse(CFG.premiereIso || "2027-01-16T00:00:00+05:30");

  // Hide ads on localhost / preview builds so dev reloads never skew Adsterra stats
  const IS_DEV = /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/.test(location.hostname) || location.protocol === "file:";
  if (IS_DEV) {
    document.querySelectorAll(".ad-wrap").forEach(el => el.setAttribute("data-dev-hidden", "1"));
  }

  const POLL_MS = 45_000;
  const FLUSH_DEBOUNCE_MS = 750;
  const MAX_BATCH = 10;
  const MIN_CLICK_GAP_MS = 180;
  const VOTER_KEY = "lk2-voter-id";
  const MY_KEY = `lk2-my-${EVENT_SLUG}`;
  const LANG_KEY = "lk2-lang";

  const makeUuid = () => {
    try { if (crypto && crypto.randomUUID) return crypto.randomUUID(); } catch {}
    return "v-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
  };
  let voterToken = (() => {
    try {
      let v = localStorage.getItem(VOTER_KEY);
      if (!v || v.length < 8) { v = makeUuid(); localStorage.setItem(VOTER_KEY, v); }
      return v;
    } catch { return makeUuid(); }
  })();
  let lang = (() => { try { return localStorage.getItem(LANG_KEY) === "hi" ? "hi" : "en"; } catch { return "en"; } })();
  let myVotes = (() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(MY_KEY) || "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  })();

  let serverCounts = Object.fromEntries(EV_CFG.ids.map(id => [id, 0]));
  let pendingDelta = Object.fromEntries(EV_CFG.ids.map(id => [id, 0]));
  let inFlightDelta = Object.fromEntries(EV_CFG.ids.map(id => [id, 0]));
  let apiOnline = false;
  let flushing = false;
  let flushTimer = null;
  let saveTimer = null;
  let retryTimer = null;
  let retryCount = 0;
  let loadBackoffMs = 2000;
  let nextChallenge = null;
  let lastOrder = "";
  let lastTapAt = 0;
  let rateLimitedUntil = 0;
  let toastTimer = null;
  const prevRanks = new Map();
  const rowEls = new Map();

  // Pure-JS SHA-256 fallback for older Android WebViews / HTTP contexts without crypto.subtle
  function sha256Fallback(ascii) {
    function rightRotate(v, amt) { return (v >>> amt) | (v << (32 - amt)); }
    const maxWord = Math.pow(2, 32);
    const words = [];
    const asciiBitLength = ascii.length * 8;
    const hash = [];
    const k = [];
    let primeCounter = 0;
    const isComposite = {};
    for (let candidate = 2; primeCounter < 64; candidate++) {
      if (!isComposite[candidate]) {
        for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
        hash[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
        k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
      }
    }
    ascii += "\x80";
    while ((ascii.length % 64) - 56) ascii += "\x00";
    for (let i = 0; i < ascii.length; i++) {
      const j = ascii.charCodeAt(i);
      if (j >> 8) throw new Error("non-ascii");
      words[i >> 2] |= j << (((3 - i) % 4) * 8);
    }
    words[words.length] = (asciiBitLength / maxWord) | 0;
    words[words.length] = asciiBitLength;
    for (let j = 0; j < words.length; ) {
      const w = words.slice(j, (j += 16));
      const oldHash = hash.slice(0);
      for (let i = 0; i < 64; i++) {
        const w15 = w[i - 15], w2 = w[i - 2];
        const a = hash[0], e = hash[4];
        const temp1 = hash[7] + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) + ((e & hash[5]) ^ (~e & hash[6])) + k[i] +
          (w[i] = i < 16 ? w[i] : (w[i - 16] + (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) + w[i - 7] + (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) | 0);
        const temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
        hash.unshift((temp1 + temp2) | 0);
        hash[4] = (hash[4] + temp1) | 0;
        hash.pop();
      }
      for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
    }
    let out = "";
    for (let i = 0; i < 8; i++) {
      for (let j = 3; j >= 0; j--) out += ((hash[i] >> (j * 8)) & 255).toString(16).padStart(2, "0");
    }
    return out;
  }

  async function sha256Hex(str) {
    if (window.crypto && window.crypto.subtle && typeof TextEncoder !== "undefined") {
      try {
        const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
        return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
      } catch {}
    }
    return sha256Fallback(str);
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function toast(msg) {
    const node = document.getElementById("toast");
    if (!node) return;
    node.textContent = msg;
    node.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove("show"), 1900);
  }

  function setStatus(msg) {
    const node = document.getElementById("status-banner");
    if (!node) return;
    if (!msg) { node.hidden = true; node.textContent = ""; return; }
    node.hidden = false;
    node.textContent = msg;
  }

  function displayCount(id) {
    return (serverCounts[id] || 0) + (pendingDelta[id] || 0) + (inFlightDelta[id] || 0);
  }
  function totalPending() {
    return EV_CFG.ids.reduce((s, id) => s + (pendingDelta[id] || 0), 0);
  }

  function sortedRows() {
    return EV_CFG.ids
      .map((id, idx) => {
        const c = C_MAP.get(id) || { id, name: id, hi: "", role: "", status: "Rumored", photo: "", accent: "#f59e0b" };
        return { ...c, idx, votes: displayCount(id) };
      })
      .sort((a, b) => b.votes - a.votes || a.idx - b.idx);
  }

  function updateCountdown() {
    const node = document.getElementById("countdown");
    if (!node) return;
    const diff = PREMIERE_MS - Date.now();
    if (diff <= 0) {
      node.textContent = lang === "hi" ? "शो शुरू" : "AIRING NOW";
      return;
    }
    const d = Math.floor(diff / 86_400_000);
    const h = Math.floor((diff % 86_400_000) / 3_600_000);
    const m = Math.floor((diff % 3_600_000) / 60_000);
    node.textContent = `${d}D ${String(h).padStart(2, "0")}H ${String(m).padStart(2, "0")}M`;
  }

  function updateLangUI() {
    const btn = document.getElementById("lang-toggle");
    if (btn) btn.textContent = lang === "hi" ? "EN" : "हिं";
    const h1 = document.getElementById("page-title");
    if (h1 && EV_CFG.title && EV_CFG.titleHi) h1.textContent = lang === "hi" ? EV_CFG.titleHi : EV_CFG.title;
    const ctaText = lang === "hi" ? (EV_CFG.ctaHi || EV_CFG.cta) : EV_CFG.cta;
    document.querySelectorAll(".vote-btn[data-id]").forEach(b => {
      b.textContent = ctaText;
    });
  }

  function shareMessage() {
    const rows = sortedRows();
    const top = rows[0];
    const second = rows[1];
    const gap = Math.max(0, top.votes - second.votes);
    if (PAGE === "eviction") {
      return `${top.name} leads the Lock Upp 2 First Lock-Out poll (${top.votes.toLocaleString("en-IN")} votes)! Who do you think leaves first? ${HASHTAGS}`;
    }
    if (top.votes > 0 && gap > 0) {
      return `${top.name} leads #LockUpp2 poll by ${gap.toLocaleString("en-IN")} votes! Push ${second.name} up now ${HASHTAGS}`;
    }
    return `Who MUST enter Lock Upp 2: Control Ya Kalesh? Vote live & see the real-time leaderboard! ${HASHTAGS}`;
  }

  function updateShareLinks() {
    const titleEl = document.getElementById("share-title");
    const rows = sortedRows();
    if (titleEl && rows.length >= 2) {
      const gap = Math.max(0, rows[0].votes - rows[1].votes);
      titleEl.textContent = rows[0].votes > 0
        ? (lang === "hi"
          ? `${rows[0].name} ${gap.toLocaleString("en-IN")} वोट से आगे! शेयर करके अपनी पसंद को #1 बनाओ`
          : `${rows[0].name} leads by ${gap.toLocaleString("en-IN")} votes! Challenge rival fans:`)
        : (lang === "hi" ? "अपने फैन ग्रुप में शेयर करो!" : "Share with your fan club to push your pick #1");
    }
    const pagePath = PAGE === "vote" ? "" : `${PAGE}/`;
    const linkWa = `${SHARE_URL}${pagePath}?utm_source=wa&utm_medium=share`;
    const linkX = `${SHARE_URL}${pagePath}?utm_source=x&utm_medium=share`;
    const msg = shareMessage();

    const waBtn = document.getElementById("share-wa");
    if (waBtn) waBtn.href = `https://wa.me/?text=${encodeURIComponent(msg + " " + linkWa)}`;
    const xBtn = document.getElementById("share-x");
    if (xBtn) xBtn.href = `https://x.com/intent/tweet?text=${encodeURIComponent(msg)}&url=${encodeURIComponent(linkX)}`;
  }

  function copyShareLink() {
    const pagePath = PAGE === "vote" ? "" : `${PAGE}/`;
    const link = `${SHARE_URL}${pagePath}?utm_source=copy&utm_medium=share`;
    const text = `${shareMessage()} ${link}`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast(lang === "hi" ? "लिंक कॉपी हो गया!" : "Poll link copied!")).catch(() => toast(link));
    } else {
      toast(link);
    }
  }

  // ---------- Network & PoW ----------
  async function getChallenge() {
    if (nextChallenge && nextChallenge.exp - Date.now() > 8000) {
      const ch = nextChallenge;
      nextChallenge = null;
      return ch;
    }
    const res = await fetch(`${API_BASE}/api/challenge`, { cache: "no-store" });
    if (!res.ok) throw new Error("challenge");
    return await res.json();
  }

  function prefetchChallenge() {
    if (!apiOnline || nextChallenge) return;
    fetch(`${API_BASE}/api/challenge`, { cache: "no-store" })
      .then(r => (r.ok ? r.json() : null))
      .then(ch => { if (ch) nextChallenge = ch; })
      .catch(() => {});
  }

  async function solve(ch) {
    const prefix = "0".repeat(ch.difficulty || 2);
    for (let i = 0; i < 200_000; i++) {
      const solution = String(i);
      if ((await sha256Hex(`${ch.nonce}:${solution}`)).startsWith(prefix)) return { ...ch, solution };
    }
    throw new Error("pow");
  }

  async function loadResults() {
    if (!API_BASE && IS_DEV && !location.port) {
      // Static file:// preview
      apiOnline = false;
      setStatus("Preview mode — connect API to enable live global votes.");
      renderCurrent();
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/results?event=${encodeURIComponent(EVENT_SLUG)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data && data.counts) {
        serverCounts = data.counts;
        apiOnline = true;
        loadBackoffMs = 2000;
        setStatus("");
        prefetchChallenge();
      }
    } catch {
      apiOnline = false;
      setStatus(lang === "hi" ? "सर्वर से फिर जुड़ रहा है… कुछ सेकंड में लाइव होगा" : "Reconnecting to live tally… retrying automatically");
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => { loadResults(); }, loadBackoffMs);
      loadBackoffMs = Math.min(30_000, loadBackoffMs * 2);
    }
    renderCurrent(true);
  }

  function persistMyVotes() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      try { localStorage.setItem(MY_KEY, JSON.stringify(myVotes)); } catch {}
    }, 500);
  }

  function scheduleFlush(immediate = false) {
    if (immediate || totalPending() >= MAX_BATCH) {
      clearTimeout(flushTimer);
      flushTimer = null;
      flush();
      return;
    }
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush();
    }, FLUSH_DEBOUNCE_MS);
  }

  async function flush() {
    if (flushing || !totalPending()) return;
    if (!apiOnline) {
      setStatus(lang === "hi" ? "ऑफ़लाइन — जुड़ने पर वोट भेजे जाएंगे" : "Reconnecting… votes queued until server responds");
      return;
    }
    flushing = true;

    const batch = {};
    let batchTotal = 0;
    let lastId = null;
    for (const id of EV_CFG.ids) {
      const avail = pendingDelta[id] || 0;
      if (!avail) continue;
      const take = Math.min(avail, MAX_BATCH - batchTotal);
      if (take <= 0) break;
      batch[id] = take;
      pendingDelta[id] -= take;
      inFlightDelta[id] += take;
      batchTotal += take;
      lastId = id;
    }

    try {
      const ch = await solve(await getChallenge());
      const res = await fetch(`${API_BASE}/api/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: EVENT_SLUG, votes: batch, voterToken, challenge: ch, website: "" })
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        for (const [id, n] of Object.entries(batch)) {
          myVotes[id] = Math.max(0, (myVotes[id] || 0) - n);
        }
        toast(err.error || "Slow down — please try again");
        if (res.status === 429) {
          nextChallenge = null;
          rateLimitedUntil = Date.now() + 1800;
        }
        if (res.status === 403) nextChallenge = null;
        return;
      }
      const data = await res.json();
      if (data.counts) serverCounts = data.counts;
      retryCount = 0;
      setStatus("");
      prefetchChallenge();
      if (lastId) {
        const c = C_MAP.get(lastId);
        const top = sortedRows()[0];
        toast(`${c ? c.name : lastId} +${batchTotal} · ${top.name} #1`);
      }
    } catch {
      // Exponential backoff retry (max 5 attempts — NO tight infinite loop!)
      if (retryCount < 5) {
        retryCount++;
        for (const [id, n] of Object.entries(batch)) pendingDelta[id] += n;
        const delay = Math.min(8000, 1000 * Math.pow(2, retryCount - 1));
        setStatus(`Connection blip — retrying in ${Math.round(delay / 1000)}s (${retryCount}/5)`);
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => { flush(); }, delay);
      } else {
        for (const [id, n] of Object.entries(batch)) {
          myVotes[id] = Math.max(0, (myVotes[id] || 0) - n);
        }
        retryCount = 0;
        setStatus("Could not reach live server. Please refresh and try again.");
      }
    } finally {
      for (const [id, n] of Object.entries(batch)) {
        inFlightDelta[id] = Math.max(0, inFlightDelta[id] - n);
      }
      flushing = false;
      persistMyVotes();
      renderCurrent(true);
    }
  }

  function queueVote(id, btn) {
    const now = Date.now();
    if (now < rateLimitedUntil) return;
    if (now - lastTapAt < MIN_CLICK_GAP_MS) return;
    if (!C_MAP.has(id)) return;
    lastTapAt = now;
    pendingDelta[id] = (pendingDelta[id] || 0) + 1;
    myVotes[id] = (myVotes[id] || 0) + 1;
    if (btn) {
      btn.classList.add("tap");
      setTimeout(() => btn.classList.remove("tap"), 95);
    }
    renderCurrent(true);
    persistMyVotes();
    scheduleFlush();
  }

  // ---------- Renderers (strictly textContent — zero untrusted innerHTML) ----------
  function ensureBoardRow(board, c) {
    let refs = rowEls.get(c.id);
    if (refs) return refs;
    const row = el("div", "row");
    row.dataset.rowId = c.id;

    const rank = el("div", "rank", "01");
    const img = document.createElement("img");
    img.src = c.photo;
    img.alt = c.name;
    img.width = 54;
    img.height = 63;
    img.loading = "lazy";
    img.decoding = "async";

    const info = el("div", "info");
    const nameLine = el("div", "name-line");
    const name = el("span", "name", c.name);
    const hi = el("span", "hi-name", c.hi || "");
    const pill = el("span", "pill", "");
    pill.hidden = true;
    nameLine.append(name, hi, pill);

    const roleLine = el("div", "role-line", `${c.role || "Contestant"} · ${c.status || "Rumored"}`);

    const meta = el("div", "meta-line");
    const countB = el("b", "", "0");
    const metaRest = document.createTextNode(" votes · 0.0%");
    meta.append(countB, metaRest);

    const track = el("div", "bar-track");
    const fill = el("div", "bar-fill");
    fill.style.width = "0%";
    track.appendChild(fill);
    info.append(nameLine, roleLine, meta, track);

    const btn = el("button", "vote-btn", lang === "hi" ? (EV_CFG.ctaHi || EV_CFG.cta) : EV_CFG.cta);
    btn.type = "button";
    btn.dataset.id = c.id;

    row.append(rank, img, info, btn);
    board.appendChild(row);
    refs = { row, rank, pill, countB, metaRest, fill, btn };
    rowEls.set(c.id, refs);
    return refs;
  }

  function renderBoard(allowAnimate) {
    const board = document.getElementById("board");
    if (!board) return;
    const rows = sortedRows();
    const total = rows.reduce((s, r) => s + r.votes, 0);
    const maxVotes = Math.max(1, rows[0] ? rows[0].votes : 1);
    const orderKey = rows.map(r => r.id).join(",");
    const orderChanged = lastOrder !== "" && orderKey !== lastOrder;

    let firstTop = null;
    if (allowAnimate && orderChanged) {
      firstTop = new Map();
      for (const r of rows) {
        const refs = rowEls.get(r.id);
        if (refs) firstTop.set(r.id, refs.row.getBoundingClientRect().top);
      }
    }

    const moved = [];
    rows.forEach((c, i) => {
      const n = myVotes[c.id] || 0;
      const refs = ensureBoardRow(board, c);
      const oldRank = prevRanks.has(c.id) ? prevRanks.get(c.id) : i;
      prevRanks.set(c.id, i);
      const movedUp = orderChanged && i < oldRank;

      refs.row.className = `row${i === 0 ? " leader" : ""}${n ? " yours" : ""}${movedUp ? " moved-up" : ""}`;
      refs.rank.textContent = String(i + 1).padStart(2, "0");
      if (n) { refs.pill.hidden = false; refs.pill.textContent = `+${n}`; }
      else { refs.pill.hidden = true; }
      refs.countB.textContent = c.votes.toLocaleString("en-IN");
      const pct = total > 0 ? ((c.votes / total) * 100).toFixed(1) : "0.0";
      refs.metaRest.textContent = ` vote${c.votes === 1 ? "" : "s"} · ${pct}%`;
      refs.fill.style.width = `${total > 0 ? (c.votes / maxVotes) * 100 : 0}%`;

      if (orderChanged || lastOrder === "") board.appendChild(refs.row);
      if (movedUp) moved.push(refs.row);
    });
    lastOrder = orderKey;

    if (firstTop && firstTop.size) {
      const anim = [];
      for (const r of rows) {
        const prev = firstTop.get(r.id);
        const refs = rowEls.get(r.id);
        if (prev === undefined || !refs) continue;
        const dy = prev - refs.row.getBoundingClientRect().top;
        if (Math.abs(dy) > 1) {
          refs.row.style.transition = "none";
          refs.row.style.transform = `translateY(${dy}px)`;
          anim.push(refs.row);
        }
      }
      if (anim.length) {
        void board.offsetHeight;
        requestAnimationFrame(() => {
          for (const elNode of anim) {
            elNode.style.transition = "transform 320ms cubic-bezier(.22, 1, .36, 1), background .2s ease";
            elNode.style.transform = "translateY(0)";
          }
          setTimeout(() => {
            for (const elNode of anim) { elNode.style.transition = ""; elNode.style.transform = ""; }
            for (const elNode of moved) elNode.classList.remove("moved-up");
          }, 380);
        });
      }
    }

    const totEl = document.getElementById("total-votes");
    if (totEl) totEl.textContent = total.toLocaleString("en-IN");

    const momEl = document.getElementById("momentum");
    if (momEl && rows.length >= 2) {
      const gap = rows[0].votes - rows[1].votes;
      if (total === 0) {
        momEl.textContent = lang === "hi"
          ? "पहले वोट से लीडरबोर्ड शुरू करो! हर टैप +1 जोड़ता है"
          : "Be first to set the trend! Every tap adds +1 instantly.";
      } else if (gap === 0) {
        momEl.textContent = `TIE! ${rows[0].name} & ${rows[1].name} are dead even at ${rows[0].votes.toLocaleString("en-IN")}!`;
      } else {
        momEl.textContent = lang === "hi"
          ? `${rows[0].name} आगे है · ${rows[1].name} सिर्फ ${gap.toLocaleString("en-IN")} वोट पीछे!`
          : `${rows[0].name} leads · ${rows[1].name} is only ${gap.toLocaleString("en-IN")} votes behind!`;
      }
    }
    updateShareLinks();
  }

  function renderBattles() {
    const wrap = document.getElementById("battle-list");
    if (!wrap) return;
    wrap.textContent = "";
    const totalAll = Object.values(serverCounts).reduce((a, b) => a + b, 0) + totalPending();
    const totEl = document.getElementById("total-votes");
    if (totEl) totEl.textContent = totalAll.toLocaleString("en-IN");

    for (const b of BATTLES) {
      const l = C_MAP.get(b.left);
      const r = C_MAP.get(b.right);
      if (!l || !r) continue;
      const lv = displayCount(l.id);
      const rv = displayCount(r.id);
      const sum = lv + rv;
      const lp = sum > 0 ? (lv / sum) * 100 : 50;
      const rp = sum > 0 ? 100 - lp : 50;

      const card = el("div", "battle-card");
      card.appendChild(el("div", "battle-label", b.label));
      const grid = el("div", "battle-grid");

      const makeSide = (c, votes, pct) => {
        const side = el("div", "fighter");
        const img = document.createElement("img");
        img.src = c.photo; img.alt = c.name; img.loading = "lazy";
        side.appendChild(img);
        side.appendChild(el("div", "fighter-name", c.name));
        side.appendChild(el("div", "fighter-hi", c.hi || ""));
        side.appendChild(el("div", "fighter-pct", `${pct.toFixed(1)}% (${votes.toLocaleString("en-IN")})`));
        const btn = el("button", "vote-btn", lang === "hi" ? "जिताओ +1" : "Back +1");
        btn.type = "button";
        btn.dataset.id = c.id;
        side.appendChild(btn);
        return side;
      };

      const vsCol = el("div", "vs-col");
      vsCol.appendChild(el("div", "vs-badge", "VS"));
      grid.append(makeSide(l, lv, lp), vsCol, makeSide(r, rv, rp));
      card.appendChild(grid);
      const bar = el("div", "battle-bar");
      const bl = el("div", "battle-bar-l"); bl.style.width = `${lp}%`;
      const br = el("div", "battle-bar-r"); br.style.width = `${rp}%`;
      bar.append(bl, br);
      card.appendChild(bar);
      wrap.appendChild(card);
    }
    updateShareLinks();
  }

  function renderShareCanvas() {
    const canvas = document.getElementById("share-canvas");
    if (!canvas) return;
    const rows = sortedRows();
    const total = rows.reduce((s, r) => s + r.votes, 0);
    const totEl = document.getElementById("total-votes");
    if (totEl) totEl.textContent = total.toLocaleString("en-IN");

    const ctx = canvas.getContext("2d");
    const W = 1080, H = 1350;
    canvas.width = W; canvas.height = H;

    // Warm newsprint background
    ctx.fillStyle = "#f3efe6";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "rgba(17,16,14,0.06)";
    for (let y = 12; y < H; y += 22) {
      for (let x = 12; x < W; x += 22) ctx.fillRect(x, y, 2, 2);
    }

    // Double broadsheet frame
    ctx.strokeStyle = "#11100e";
    ctx.lineWidth = 10;
    ctx.strokeRect(24, 24, W - 48, H - 48);
    ctx.lineWidth = 3;
    ctx.strokeRect(40, 40, W - 80, H - 80);

    // Top masthead bar
    ctx.fillStyle = "#11100e";
    ctx.fillRect(40, 40, W - 80, 90);
    ctx.fillStyle = "#f3efe6";
    ctx.font = "900 44px Anton, Impact, sans-serif";
    ctx.fillText("KALESH PATRIKA", 72, 102);
    ctx.fillStyle = "#ffe500";
    ctx.font = "700 24px 'IBM Plex Mono', monospace";
    ctx.textAlign = "right";
    ctx.fillText("UNOFFICIAL FAN BALLOT", W - 72, 95);
    ctx.textAlign = "left";

    // Headline
    ctx.fillStyle = "#c4161c";
    ctx.font = "700 24px 'IBM Plex Mono', monospace";
    ctx.fillText("LOCK UPP 2: CONTROL YA KALESH", 76, 190);
    ctx.fillStyle = "#11100e";
    ctx.font = "900 84px Anton, Impact, sans-serif";
    ctx.fillText("TOP 5 STANDINGS", 76, 276);
    ctx.fillStyle = "#11100e";
    ctx.fillRect(76, 298, W - 152, 6);

    const top5 = rows.slice(0, 5);
    const maxV = Math.max(1, top5[0] ? top5[0].votes : 1);
    top5.forEach((c, i) => {
      const y = 336 + i * 162;
      ctx.fillStyle = i === 0 ? "#fff8c4" : "#fcfaf4";
      ctx.fillRect(76, y, W - 152, 138);
      ctx.strokeStyle = "#11100e";
      ctx.lineWidth = 4;
      ctx.strokeRect(76, y, W - 152, 138);
      // Hard offset stamp shadow
      ctx.fillStyle = "#11100e";
      ctx.fillRect(84, y + 138, W - 152, 8);
      ctx.fillRect(W - 76, y + 8, 8, 138);

      ctx.fillStyle = i === 0 ? "#c4161c" : "#4e493f";
      ctx.font = "900 58px Anton, Impact, sans-serif";
      ctx.fillText(String(i + 1).padStart(2, "0"), 104, y + 88);

      ctx.fillStyle = "#11100e";
      ctx.font = "700 44px 'Space Grotesk', system-ui, sans-serif";
      ctx.fillText(c.name, 198, y + 62);

      const pct = total > 0 ? ((c.votes / total) * 100).toFixed(1) : "0.0";
      ctx.fillStyle = i === 0 ? "#c4161c" : "#11100e";
      ctx.font = "700 32px 'IBM Plex Mono', monospace";
      ctx.textAlign = "right";
      ctx.fillText(`${pct}%`, W - 108, y + 58);
      ctx.fillStyle = "#4e493f";
      ctx.font = "600 22px 'IBM Plex Mono', monospace";
      ctx.fillText(`${c.votes.toLocaleString("en-IN")} VOTES`, W - 108, y + 94);
      ctx.textAlign = "left";

      // Sharp bar
      const bx = 198, bw = W - 450;
      ctx.fillStyle = "#e7e0d2";
      ctx.fillRect(bx, y + 88, bw, 20);
      ctx.strokeStyle = "#11100e";
      ctx.lineWidth = 2;
      ctx.strokeRect(bx, y + 88, bw, 20);
      if (total > 0 && c.votes > 0) {
        ctx.fillStyle = i === 0 ? "#c4161c" : "#11100e";
        ctx.fillRect(bx, y + 88, bw * (c.votes / maxV), 20);
      }
    });

    // Footer tear-sheet strip
    const ist = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
    ctx.fillStyle = "#ffe500";
    ctx.fillRect(76, 1178, W - 152, 76);
    ctx.strokeStyle = "#11100e";
    ctx.lineWidth = 4;
    ctx.strokeRect(76, 1178, W - 152, 76);
    ctx.fillStyle = "#11100e";
    ctx.font = "700 28px 'IBM Plex Mono', monospace";
    ctx.textAlign = "center";
    ctx.fillText(`VOTE: ${SHARE_URL.replace(/^https?:\/\//, "").replace(/\/$/, "")}`, W / 2, 1226);
    ctx.fillStyle = "#4e493f";
    ctx.font = "600 20px 'IBM Plex Mono', monospace";
    ctx.fillText(`UPDATED ${ist.toUpperCase()} IST  ·  TOTAL ${total.toLocaleString("en-IN")} VOTES`, W / 2, 1286);
    ctx.textAlign = "left";
    updateShareLinks();
  }

  function renderCurrent(allowAnimate = false) {
    if (PAGE === "vote" || PAGE === "eviction") renderBoard(allowAnimate);
    else if (PAGE === "battle") renderBattles();
    else if (PAGE === "results") renderShareCanvas();
  }

  // ---------- Event Wiring ----------
  const langBtn = document.getElementById("lang-toggle");
  if (langBtn) {
    langBtn.addEventListener("click", () => {
      lang = lang === "hi" ? "en" : "hi";
      try { localStorage.setItem(LANG_KEY, lang); } catch {}
      updateLangUI();
      updateCountdown();
      renderCurrent(false);
    });
  }

  const copyBtn = document.getElementById("share-copy");
  if (copyBtn) copyBtn.addEventListener("click", copyShareLink);

  const dlBtn = document.getElementById("dl-card");
  if (dlBtn) {
    dlBtn.addEventListener("click", () => {
      const canvas = document.getElementById("share-canvas");
      if (!canvas) return;
      const a = document.createElement("a");
      a.download = "lockupp2-live-standings.png";
      a.href = canvas.toDataURL("image/png");
      a.click();
      toast("Standings PNG saved — post it on X/IG Story!");
    });
  }

  document.addEventListener("click", e => {
    const btn = e.target.closest(".vote-btn[data-id]");
    if (!btn) return;
    queueVote(btn.dataset.id, btn);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && totalPending()) scheduleFlush(true);
  });

  updateLangUI();
  updateCountdown();
  setInterval(updateCountdown, 1000);

  if (PAGE === "about") {
    renderCurrent(false);
  } else {
    renderCurrent(false);
    loadResults();
    setInterval(() => {
      if (apiOnline && !flushing && !totalPending() && document.visibilityState === "visible") loadResults();
    }, POLL_MS);
  }
})();
