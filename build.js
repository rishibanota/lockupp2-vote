const fs = require("fs");
const path = require("path");

const root = __dirname;
const cfg = JSON.parse(fs.readFileSync(path.join(root, "events.json"), "utf8"));
const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const appJs = fs.readFileSync(path.join(root, "app.js"), "utf8");

const SITE_URL = (process.env.SITE_URL || "https://lockupp2-vote.blogspot.com").replace(/\/+$/, "");
const API_BASE = (process.env.API_BASE || "").replace(/\/+$/, ""); // "" = same origin
const ASSET_BASE = (process.env.ASSET_BASE || SITE_URL).replace(/\/+$/, "");

// Optional Adsterra scripts (mobile-first ONLY — NO 728x90!)
const ADS = {
  popunder: (process.env.ADSTERRA_POPUNDER || "").trim(),
  top320: (process.env.ADSTERRA_TOP_320_KEY || "").trim(),
  top320Src: (process.env.ADSTERRA_TOP_320_SRC || "").trim(),
  nativeKey: (process.env.ADSTERRA_NATIVE_KEY || "").trim(),
  nativeSrc: (process.env.ADSTERRA_NATIVE_SRC || "").trim(),
  mid300Key: (process.env.ADSTERRA_MID_300_KEY || "").trim(),
  mid300Src: (process.env.ADSTERRA_MID_300_SRC || "").trim(),
  bot320Key: (process.env.ADSTERRA_BOT_320_KEY || "").trim(),
  bot320Src: (process.env.ADSTERRA_BOT_320_SRC || "").trim(),
  socialBar: (process.env.ADSTERRA_SOCIAL_BAR || "").trim()
};

// Standard synchronous Adsterra snippet (preserves real location.href & referrer)
// Note: each banner uses a distinct placement key; sequential sync execution avoids atOptions races.
function bannerSlot(id, cls, key, src, width, height, isXml = false) {
  if (!key || !src) return "";
  const safeSrc = src.replace(/"/g, "&quot;");
  const safeKey = key.replace(/[^a-f0-9]/gi, "");
  const code = `if(!/^(localhost|127\\.0\\.0\\.1)$/.test(location.hostname)){var atOptions={'key':'${safeKey}','format':'iframe','height':${height},'width':${width},'params':{}};document.write('<scr'+'ipt data-cfasync="false" src="${safeSrc}"></scr'+'ipt>');}`;
  const wrapped = isXml ? `//<![CDATA[\n${code}\n//]]>` : code;
  return `<div class="ad-wrap" data-slot="${id}"><div class="ad-label">Advertisement</div><div class="ad-slot ${cls}" id="${id}"><script>${wrapped}</script></div></div>`;
}

function nativeSlot(isXml = false) {
  if (!ADS.nativeKey || !ADS.nativeSrc) return "";
  const code = `if(!/^(localhost|127\\.0\\.0\\.1)$/.test(location.hostname)){var s=document.createElement('script');s.async=true;s.setAttribute('data-cfasync','false');s.src='${ADS.nativeSrc}';document.currentScript.parentNode.appendChild(s);}`;
  const wrapped = isXml ? `//<![CDATA[\n${code}\n//]]>` : code;
  return `<div class="ad-wrap" data-slot="ad-native"><div class="ad-label">Sponsored</div><div class="ad-slot ad-native" id="ad-native"><div id="container-${ADS.nativeKey}"></div><script>${wrapped}</script></div></div>`;
}

function cfgForAssets(prefix) {
  const copy = JSON.parse(JSON.stringify(cfg));
  copy.contestants = copy.contestants.map(c => ({ ...c, photo: `${prefix}${c.photo}?v=3` }));
  return copy;
}

const PAGES = [
  {
    key: "vote",
    outPath: "index.html",
    canonical: `${SITE_URL}/`,
    event: "lockupp-s2",
    prefix: "",
    title: "Lock Upp 2 Voting Poll Live · Control Ya Kalesh | Unofficial Fan Poll",
    desc: "Vote live in the unofficial Lock Upp 2: Control Ya Kalesh fan poll! Which rumored star (Mr Faisu, Uorfi Javed, Rajat Dalal, Abhishek Malhan, Siwet, Avinash, Rakhi, Kashish) MUST enter?",
    kicker: "CONTROL YA KALESH · PREMIERES 16 JAN 2027",
    h1: "Most Wanted Inmate",
    sub: "Unofficial pre-premiere rumor poll · Tap +1 to push your favourite to #1"
  },
  {
    key: "eviction",
    outPath: "eviction/index.html",
    canonical: `${SITE_URL}/eviction/`,
    event: "lockupp-s2-evict",
    prefix: "../",
    title: "Lock Upp 2 First Lock-Out Prediction Poll | Fans ka Kalesh",
    desc: "Who gets locked out FIRST in Lock Upp 2: Control Ya Kalesh Week 1? Cast your prediction vote and check the live unofficial trend.",
    kicker: "WEEK 1 PREDICTION · LOCK-OUT POLL",
    h1: "First Lock-Out Prediction",
    sub: "Who gets locked out FIRST in Week 1? Tap to predict!"
  },
  {
    key: "battle",
    outPath: "battle/index.html",
    canonical: `${SITE_URL}/battle/`,
    event: "lockupp-s2-battle",
    prefix: "../",
    title: "Lock Upp 2 Head-to-Head Kalesh Battles | Live Fan Vote",
    desc: "Rajat Dalal vs Siwet Tomar, Uorfi Javed vs Rakhi Sawant, Mr Faisu vs Abhishek Malhan — vote in live Lock Upp 2 rivalry battles!",
    kicker: "RIVALRY ARENA · HEAD-TO-HEAD",
    h1: "Kalesh Battles",
    sub: "Pick who dominates each rivalry matchup inside the lock upp."
  },
  {
    key: "results",
    outPath: "results/index.html",
    canonical: `${SITE_URL}/results/`,
    event: "lockupp-s2",
    prefix: "../",
    title: "Lock Upp 2 Live Standings & Share Card PNG | Fans ka Kalesh",
    desc: "Download a crisp 1080x1350 live standings PNG card for Lock Upp 2: Control Ya Kalesh to share on X, Instagram Stories, and WhatsApp.",
    kicker: "LIVE LEADERBOARD · SHAREABLE CARD",
    h1: "Live Standings Card",
    sub: "Save this crisp PNG for X replies, IG Stories & WhatsApp Status."
  },
  {
    key: "about",
    outPath: "about/index.html",
    canonical: `${SITE_URL}/about/`,
    event: "lockupp-s2",
    prefix: "../",
    title: "About, Privacy & Disclaimer | Lock Upp 2 Fans ka Kalesh",
    desc: "Privacy policy, disclaimer, and contact details for Fans ka Kalesh unofficial Lock Upp 2 fan poll.",
    kicker: "TRANSPARENCY & PRIVACY",
    h1: "About & Privacy",
    sub: "Clear unofficial poll disclaimer, privacy note, and contact details."
  }
];

function navHtml(activeKey, prefix) {
  const items = [
    ["vote", `${prefix || "./"}`, "Ballot"],
    ["eviction", `${prefix}eviction/`, "Lock-Out"],
    ["battle", `${prefix}battle/`, "Versus"],
    ["results", `${prefix}results/`, "Poster"]
  ];
  return items.map(([k, href, label]) =>
    `<a class="nav-tab${k === activeKey ? " active" : ""}" href="${href}">${label}</a>`
  ).join("");
}

function pageMain(p) {
  if (p.key === "about") {
    return `<section class="about-card">
      <h2>Unofficial Fan Poll Disclaimer</h2>
      <p><strong>Kalesh Patrika — Lock Upp 2</strong> is an independent, unofficial entertainment poll created by fans. It is <strong>not affiliated with, endorsed by, or sponsored by Netflix, Balaji Telefilms, or the creators of Lock Upp</strong>.</p>
      <p>Pre-premiere names listed before 16 January 2027 reflect publicly reported rumors and media shortlists and will be updated once the official cast is announced. Official show voting, whenever active, takes place exclusively on the official broadcaster/streaming platform.</p>
      <h2>Privacy Policy</h2>
      <p>We do not require login, email, phone number, or personal details. To deter automated spam, the backend stores a salted SHA-256 hash of the request IP, user-agent, and a random browser-local voter token. Logs are pruned automatically after 7 days.</p>
      <p>Third-party advertising partners (such as Adsterra) may set cookies or use device signals to serve relevant ads according to their own privacy policies.</p>
      <h2>Image Credits (CC BY 3.0)</h2>
      <p>Portraits for <strong>Mr Faisu</strong>, <strong>Uorfi Javed</strong>, <strong>Avinash Mishra</strong>, and <strong>Rakhi Sawant</strong> via Wikimedia Commons, courtesy of <strong>Bollywood Hungama</strong> (CC BY 3.0, cropped to head &amp; shoulders). Portrait for <strong>Abhishek Malhan</strong> via Wikimedia Commons, courtesy of <strong>BTown Ki Billi</strong> (CC BY 3.0, cropped). Stylized dossier plates are used for Rajat Dalal, Siwet Tomar, and Kashish Kapoor pending freely licensed photos.</p>
      <h2>Contact</h2>
      <p>For takedowns, corrections, or cast updates once the official lineup drops, reach out via the social account sharing this poll.</p>
    </section>`;
  }

  const shareBox = `<section class="share-coupon" aria-label="Share this ballot">
    <p class="share-title" id="share-title">Send this ballot to your fan club</p>
    <div class="share-btns">
      <a class="sbtn" id="share-wa" rel="noopener noreferrer" target="_blank">WhatsApp</a>
      <a class="sbtn" id="share-x" rel="noopener noreferrer" target="_blank">Post on X</a>
      <button class="sbtn primary" id="share-copy" type="button">Copy Link</button>
    </div>
  </section>`;

  const midAds = `${nativeSlot(false)}${bannerSlot("ad-mid", "ad-300x250", ADS.mid300Key, ADS.mid300Src, 300, 250, false)}`;

  if (p.key === "battle") {
    return `<div class="status-banner" id="status-banner" hidden></div>
    <section class="battle-list" id="battle-list" aria-label="Head to head battles"></section>
    ${midAds}${shareBox}`;
  }
  if (p.key === "results") {
    return `<div class="status-banner" id="status-banner" hidden></div>
    <div class="results-canvas-wrap">
      <canvas id="share-canvas" width="1080" height="1350" aria-label="Live standings poster"></canvas>
    </div>
    <div style="text-align:center;margin-bottom:14px">
      <button class="sbtn primary" id="dl-card" type="button" style="padding:12px 24px">Download PNG Poster</button>
    </div>
    ${midAds}${shareBox}`;
  }

  return `<div class="lead-line" id="momentum">Loading live ballot…</div>
  <div class="status-banner" id="status-banner" hidden></div>
  <div class="board-head"><span>NO. · Dossier</span><span>Cast Ballot</span></div>
  <section class="board${p.key === "eviction" ? " evict" : ""}" id="board" aria-label="Live ballot"></section>
  ${midAds}
  ${shareBox}
  <section class="seo-copy">
    <h2>Lock Upp 2: Control Ya Kalesh — Pre-Premiere Ballot</h2>
    <p><strong>Lock Upp 2 (Control Ya Kalesh)</strong> premieres on <strong>16 January 2027</strong> on Netflix. Cast your unofficial +1 vote on rumored names widely discussed across X and Instagram: <strong>Mr Faisu, Uorfi Javed, Rajat Dalal, Abhishek Malhan, Siwet Tomar, Avinash Mishra, Rakhi Sawant,</strong> and <strong>Kashish Kapoor</strong>.</p>
    <p>Bookmark this broadsheet — the roster swaps over immediately once Netflix locks the official cast. Entertainment poll only; not official show voting.</p>
  </section>`;
}

function buildStaticPage(p) {
  const ogImg = `${ASSET_BASE}/assets/og-image.png?v=3`;
  const popTag = ADS.popunder ? `<script data-cfasync="false" src="${ADS.popunder}"></script>` : "";
  const socialTag = ADS.socialBar ? `<script>if(!/^(localhost|127\\.0\\.0\\.1)$/.test(location.hostname)){var sb=document.createElement('script');sb.setAttribute('data-cfasync','false');sb.src='${ADS.socialBar}';document.body.appendChild(sb);}</script>` : "";
  const inlinedCfg = JSON.stringify(cfgForAssets(p.prefix));

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebSite", name: cfg.siteName, url: `${SITE_URL}/`, description: p.desc },
      {
        "@type": "Event",
        name: "Lock Upp 2: Control Ya Kalesh Premiere",
        startDate: cfg.premiereIso,
        eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode",
        eventStatus: "https://schema.org/EventScheduled",
        location: { "@type": "VirtualLocation", url: `${SITE_URL}/` }
      }
    ]
  };

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${p.title}</title>
  <meta name="description" content="${p.desc}" />
  <meta name="robots" content="index, follow, max-image-preview:large" />
  <meta name="theme-color" content="#f3efe6" />
  <link rel="canonical" href="${p.canonical}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="${cfg.siteName}" />
  <meta property="og:title" content="${p.title}" />
  <meta property="og:description" content="${p.desc}" />
  <meta property="og:url" content="${p.canonical}" />
  <meta property="og:image" content="${ogImg}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${p.title}" />
  <meta name="twitter:description" content="${p.desc}" />
  <meta name="twitter:image" content="${ogImg}" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Anton&family=IBM+Plex+Mono:wght@500;600;700&family=Space+Grotesk:wght@500;700&display=swap" />
  <script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
  ${popTag}
  <link rel="stylesheet" href="${p.prefix}styles.css?v=2" />
</head>
<body data-page="${p.key}" data-event="${p.event}">
  <div class="masthead">
    <div class="mast-top">
      <span class="mast-left">VOL. 02 · IST <span class="mast-stamp">UNOFFICIAL</span></span>
      <button class="lang-btn" id="lang-toggle" type="button">हिं</button>
    </div>
    <div class="mast-brand-row">
      <a class="mast-brand" href="${p.prefix || "./"}">Kalesh Patrika</a>
      <span class="mast-tag">Not Netflix · Fan Ballot</span>
    </div>
    <div class="ticker">
      <span>PREMIERE IN <strong class="ticker-accent" id="countdown">--D --H --M</strong></span>
      <span><strong id="total-votes">0</strong> BALLOTS CAST</span>
    </div>
    <nav class="nav-tabs" aria-label="Poll sections">${navHtml(p.key, p.prefix)}</nav>
  </div>
  ${bannerSlot("ad-top", "ad-320x50", ADS.top320, ADS.top320Src, 320, 50, false)}
  <main class="wrap">
    <header class="hero">
      <div class="kicker">${p.kicker}</div>
      <h1 id="page-title">${p.h1}</h1>
      <p class="sub">${p.sub}</p>
    </header>
    ${pageMain(p)}
  </main>
  ${bannerSlot("ad-bottom", "ad-320x50", ADS.bot320Key, ADS.bot320Src, 320, 50, false)}
  <footer>
    <div class="footer-links">
      <a href="${p.prefix || "./"}">Ballot</a>
      <a href="${p.prefix}eviction/">Lock-Out</a>
      <a href="${p.prefix}battle/">Versus</a>
      <a href="${p.prefix}results/">Poster</a>
      <a href="${p.prefix}about/">About &amp; Privacy</a>
    </div>
    <div>Kalesh Patrika · Unofficial fan poll · Lock Upp 2: Control Ya Kalesh</div>
  </footer>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>
  <script>
    window.POLL_CONFIG = ${inlinedCfg};
    window.POLL_API_BASE = ${JSON.stringify(API_BASE)};
    window.POLL_SHARE_URL = ${JSON.stringify(SITE_URL + "/")};
  </script>
  <script src="${p.prefix}app.js?v=2" defer></script>
  ${socialTag}
</body>
</html>
`;
}

// 1. Write standalone multi-page HTML + copy dist/ for Cloudflare Pages
const distDir = path.join(root, "dist");
fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

for (const p of PAGES) {
  const html = buildStaticPage(p);
  const target = path.join(root, p.outPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, html);

  const distTarget = path.join(distDir, p.outPath);
  fs.mkdirSync(path.dirname(distTarget), { recursive: true });
  fs.writeFileSync(distTarget, html);
}
fs.copyFileSync(path.join(root, "styles.css"), path.join(distDir, "styles.css"));
fs.copyFileSync(path.join(root, "app.js"), path.join(distDir, "app.js"));
fs.cpSync(path.join(root, "assets"), path.join(distDir, "assets"), { recursive: true });
fs.writeFileSync(path.join(distDir, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/sitemap.xml\n`);
fs.writeFileSync(
  path.join(distDir, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${PAGES.map(p => `<url><loc>${p.canonical}</loc></url>`).join("")}</urlset>`
);
fs.writeFileSync(
  path.join(distDir, "_headers"),
  `/assets/*\n  Cache-Control: public, max-age=604800, immutable\n/*.css\n  Cache-Control: public, max-age=300\n/*.js\n  Cache-Control: public, max-age=300\n`
);

// 2. Also build a Blogger v2 XML theme WITH conditional <b:widget type='Blog'/> so future posts render!
const bloggerCfg = cfgForAssets(`${ASSET_BASE}/`);
const bloggerXml = `<?xml version="1.0" encoding="UTF-8" ?>
<!DOCTYPE html>
<html b:version='2' class='v2' expr:dir='data:blog.languageDirection' xmlns='http://www.w3.org/1999/xhtml' xmlns:b='http://www.google.com/2005/gml/b' xmlns:data='http://www.google.com/2005/gml/data' xmlns:expr='http://www.google.com/2005/gml/expr'>
<head>
<meta charset='UTF-8'/>
<meta content='width=device-width, initial-scale=1' name='viewport'/>
<b:include data='blog' name='all-head-content'/>
<title>Kalesh Patrika · Lock Upp 2 Voting Poll Live | Control Ya Kalesh</title>
<meta content='Vote live in the unofficial Lock Upp 2: Control Ya Kalesh fan poll! Which rumored star MUST enter on 16 Jan 2027?' name='description'/>
<meta content='#f3efe6' name='theme-color'/>
<meta content='website' property='og:type'/>
<meta content='Kalesh Patrika · Lock Upp 2 Live Fan Ballot' property='og:title'/>
<meta content='Tap +1 for Mr Faisu, Uorfi Javed, Rajat Dalal, Abhishek Malhan, Siwet, Avinash, Rakhi or Kashish!' property='og:description'/>
<meta expr:content='&quot;${ASSET_BASE}/assets/og-image.png?v=3&quot;' property='og:image'/>
<meta content='summary_large_image' name='twitter:card'/>
<meta expr:content='&quot;${ASSET_BASE}/assets/og-image.png?v=3&quot;' name='twitter:image'/>
<link href='https://fonts.googleapis.com/css2?family=Anton&amp;family=IBM+Plex+Mono:wght@500;600;700&amp;family=Space+Grotesk:wght@500;700&amp;display=swap' rel='stylesheet'/>
${ADS.popunder ? `<script data-cfasync='false' src='${ADS.popunder}'></script>` : ""}
<b:skin><![CDATA[
${css}
.blogger-posts{max-width:760px;margin:20px auto;padding:0 12px;color:var(--ink)}
.blogger-posts article{background:var(--white);border:2px solid var(--rule);padding:16px;margin-bottom:14px}
]]></b:skin>
</head>
<body data-event='lockupp-s2' data-page='vote'>
<div class='masthead'>
  <div class='mast-top'>
    <span class='mast-left'>VOL. 02 · IST <span class='mast-stamp'>UNOFFICIAL</span></span>
    <button class='lang-btn' id='lang-toggle' type='button'>हिं</button>
  </div>
  <div class='mast-brand-row'>
    <a class='mast-brand' href='/'>Kalesh Patrika</a>
    <span class='mast-tag'>Not Netflix · Fan Ballot</span>
  </div>
  <div class='ticker'>
    <span>PREMIERE IN <strong class='ticker-accent' id='countdown'>--D --H --M</strong></span>
    <span><strong id='total-votes'>0</strong> BALLOTS CAST</span>
  </div>
</div>
${bannerSlot("ad-top", "ad-320x50", ADS.top320, ADS.top320Src, 320, 50, true)}
<b:if cond='data:view.isHomepage'>
<main class='wrap'>
  <header class='hero'>
    <div class='kicker'>CONTROL YA KALESH · PREMIERES 16 JAN 2027</div>
    <h1 id='page-title'>Most Wanted Inmate</h1>
    <p class='sub'>Unofficial pre-premiere rumor poll · Tap +1 to push your favourite to #1</p>
  </header>
  <div class='lead-line' id='momentum'>Loading live ballot…</div>
  <div class='status-banner' hidden='hidden' id='status-banner'></div>
  <div class='board-head'><span>NO. · Dossier</span><span>Cast Ballot</span></div>
  <section aria-label='Live ballot' class='board' id='board'></section>
  ${nativeSlot(true)}
  ${bannerSlot("ad-mid", "ad-300x250", ADS.mid300Key, ADS.mid300Src, 300, 250, true)}
  <section class='share-coupon'>
    <p class='share-title' id='share-title'>Send this ballot to your fan club</p>
    <div class='share-btns'>
      <a class='sbtn' id='share-wa' rel='noopener noreferrer' target='_blank'>WhatsApp</a>
      <a class='sbtn' id='share-x' rel='noopener noreferrer' target='_blank'>Post on X</a>
      <button class='sbtn primary' id='share-copy' type='button'>Copy Link</button>
    </div>
  </section>
</main>
</b:if>
<div class='blogger-posts'>
  <b:section id='main-blog' showaddelement='yes'>
    <b:widget id='Blog1' locked='true' title='Updates' type='Blog' version='1'/>
  </b:section>
</div>
${bannerSlot("ad-bottom", "ad-320x50", ADS.bot320Key, ADS.bot320Src, 320, 50, true)}
<footer><div>Unofficial entertainment fan poll for Lock Upp 2: Control Ya Kalesh.</div></footer>
<div aria-live='polite' class='toast' id='toast' role='status'></div>
<script>//<![CDATA[
window.POLL_CONFIG = ${JSON.stringify(bloggerCfg)};
window.POLL_API_BASE = ${JSON.stringify(API_BASE)};
window.POLL_SHARE_URL = ${JSON.stringify(SITE_URL + "/")};
${appJs}
//]]></script>
${ADS.socialBar ? `<script data-cfasync='false' src='${ADS.socialBar}'></script>` : ""}
</body>
</html>
`;
fs.writeFileSync(path.join(root, "blogger-theme.xml"), bloggerXml);
console.log("Built 5 multi-page HTML routes, dist/ bundle, and blogger-theme.xml");
