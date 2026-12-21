/**
 * Fast Cloudflare Worker for SG Food Deals Bot (~2–3s replies, no GitHub VM wait!).
 *
 * Interactive commands run DIRECTLY at the Cloudflare edge via Promise.allSettled.
 * GitHub Actions still handles the scheduled 9am daily + Fri 5pm weekend digests,
 * and /addsource commits new sources to sources.json on GitHub.
 *
 * Secrets (Settings -> Variables and Secrets):
 *   - TELEGRAM_BOT_TOKEN  : your @BotFather token
 *   - TELEGRAM_CHAT_ID    : your numeric Telegram chat ID
 *   - GITHUB_TOKEN        : GitHub Fine-grained PAT (only needed for /addsource)
 *   - GITHUB_REPO         : optional, defaults to "luzeland/sg_deals"
 */

const TELEGRAM_CHANNELS = [
  "sgfooddeals",
  "kiasufoodies",
  "goodlobang",
  "sgcheapo",
  "sgstudentpromos",
  "sghalaldeals",
  "singaporeatriumsale",
  "eatbooksg",
];

const RSS_FEEDS = [
  "https://sethlui.com/feed/",
  "https://eatbook.sg/feed/",
  "https://www.greatdeals.com.sg/feed",
  "https://www.moneydigest.sg/feed/",
  "https://www.shout.sg/feed/",
  "https://ieatishootipost.sg/feed/",
  "https://www.ladyironchef.com/feed/",
  "https://rubbisheatrubbishgrow.com/feed/",
  "https://confirmgood.com/feed/",
  "https://thesmartlocal.com/feed/",
];

const EXCLUDE_KWS = [
  "sponsored", "travel", "flight", "hotel", "airlines", "furniture",
  "electronics", "pinned a ", "giveaway", "hair ", "water purifier", "pop mart",
];

const KNOWN_BANKS = ["DBS", "POSB", "UOB", "OCBC", "Citi", "Citibank", "HSBC", "AMEX", "Trust", "Maybank"];

const CUISINE_KEYWORDS = {
  japanese: ["japanese", "sushi", "ramen", "donburi", "izakaya", "yakitori", "sashimi", "matcha", "omakase", "udon", "tonkatsu", "yakiniku"],
  korean: ["korean", "kbbq", "kimchi", "bibimbap", "tteokbokki", "k-food", "korean fried chicken"],
  chinese: ["chinese", "dim sum", "mala", "zi char", "tze char", "roast", "cantonese", "sichuan", "szechuan", "bak kut teh", "noodle"],
  western: ["western", "steak", "burger", "pasta", "pizza", "fries", "fish & chips", "ribs", "grill"],
  italian: ["italian", "pasta", "pizza", "risotto", "gelato", "trattoria", "tiramisu"],
  malay: ["malay", "nasi lemak", "nasi padang", "satay", "rendang", "mee rebus", "ayam"],
  halal: ["halal", "muslim-owned", "muis"],
  indian: ["indian", "prata", "biryani", "briyani", "curry", "naan", "tandoori", "thosai"],
  thai: ["thai", "tom yum", "mookata", "pad thai", "boat noodle"],
  vietnamese: ["vietnamese", "pho", "banh mi"],
  buffet: ["buffet", "free-flow", "all-you-can-eat", "ayce"],
  hotpot: ["hotpot", "hot pot", "steamboat", "shabu", "haidilao"],
  cafe: ["cafe", "coffee", "brunch", "croissant", "bakery", "pastry", "shio pan"],
  dessert: ["dessert", "ice cream", "acai", "froyo", "cake", "waffle", "bingsu", "gelato"],
  bubbletea: ["bubble tea", "bbt", "boba", "milk tea", "koi", "liho", "chicha", "chagee", "gong cha", "the alley"],
  fastfood: ["mcdonald", "kfc", "burger king", "subway", "popeyes", "jollibee", "texas chicken", "pizza hut", "domino"],
  hawker: ["hawker", "kopitiam", "food court", "cai png", "economy rice", "chicken rice", "laksa", "hokkien mee", "char kway teow"],
  seafood: ["seafood", "crab", "prawn", "oyster", "lobster", "fish"],
};

const STUDENT_KWS = [
  "student", "student pass", "student card", "student id", "student meal",
  "student deal", "student promo", "student discount", "undergrad", "poly", "jc", "ite",
];

const CLEARANCE_KWS = [
  "fairprice", "ntuc", "sheng siong", "cold storage", "giant", "don don donki", "donki",
  "closing", "clearance", "markdown", "50% off", "bakery", "last hour", "warehouse sale",
  "frozen food", "grocery", "supermarket", "cheer", "7-eleven",
];

const WEEKEND_KWS = [
  "1-for-1", "1 for 1", "buffet", "family", "bundle", "feast", "platter", "set for", "50% off", "brunch", "free-flow",
];

const HELP_TEXT = [
  "<b>🍽️ SG Food Deals Bot — Commands (Fast Edge!)</b>",
  "/today — Deals for today",
  "/tmr — Deals for tomorrow",
  "/week — Deals for this week",
  "/nextweek — Deals for next week",
  "/date 2026-12-25 — Specific date (or range: 2026-12-25..2026-12-31)",
  "/near Bugis — Deals & popular food near area or 6-digit SG postal (e.g. /near 188065)",
  "/cuisine japanese — Filter by cuisine (japanese, korean, halal, cafe, buffet, hotpot, hawker, etc.)",
  "/food japanese Bugis — Cuisine + location together (or /food ramen 188065)",
  "/price 15 — Deals $15 and under",
  "/cheap — 💸 Cheapest first (also add <code>cheap</code> to any command)",
  "/group double — Filter by single, double (1-for-1), or family",
  "/student — 🎓 Student-pass deals & cheap sets",
  "/random — 🎲 Surprise me with 3 random deals",
  "/clearance — 🛒 Supermarket, Donki & late-night clearance",
  "/weekend — 🎉 Weekend planner (1-for-1s, buffets & bundles)",
  "/watch matcha — 🔔 Search deals matching your craving",
  "/grocery milo — 🛒 Compare item prices across SG supermarkets",
  "/addsource @channel — ➕ Add a new Telegram channel or RSS URL",
  "/save note — ⭐ Pin a deal note inside this chat",
  "/all — Send latest unfiltered digest",
  "/help — Show this menu",
].join("\n");

const MORE_OPTIONS_KEYBOARD = {
  inline_keyboard: [
    [
      { text: "📅 Today", callback_data: "cmd:/today" },
      { text: "⏭️ Tomorrow", callback_data: "cmd:/tmr" },
      { text: "🗓️ This Week", callback_data: "cmd:/week" },
    ],
    [
      { text: "💸 Cheapest", callback_data: "cmd:/cheap" },
      { text: "🎓 Student", callback_data: "cmd:/student" },
      { text: "🎲 Surprise Me", callback_data: "cmd:/random" },
    ],
    [
      { text: "🎉 Weekend", callback_data: "cmd:/weekend" },
      { text: "🛒 Clearance", callback_data: "cmd:/clearance" },
      { text: "👥 1-for-1", callback_data: "cmd:/group double" },
    ],
    [
      { text: "💵 Under $15", callback_data: "cmd:/price 15" },
      { text: "🍣 Japanese", callback_data: "cmd:/cuisine japanese" },
      { text: "🇰🇷 Korean", callback_data: "cmd:/cuisine korean" },
    ],
    [
      { text: "☕ Cafe", callback_data: "cmd:/cuisine cafe" },
      { text: "🍲 Buffet", callback_data: "cmd:/cuisine buffet" },
      { text: "❓ Help", callback_data: "cmd:/help" },
    ],
  ],
};

const DIGEST_FOOTER_KEYBOARD = {
  inline_keyboard: [
    [
      { text: "🌐 SingPromos Food", url: "https://singpromos.com/dining-restaurants-food/" },
      { text: "✨ Spill 1-for-1", url: "https://spill.sg/" },
    ],
    [
      { text: "🍱 LunchSet.sg", url: "https://lunchset.sg/" },
      { text: "📍 Eatbook Guides", url: "https://eatbook.sg/" },
    ],
    [
      { text: "🔎 Find More Options", callback_data: "more_options" },
    ],
  ],
};

function escHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unescapeHtml(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function stripHtml(s) {
  return unescapeHtml(
    String(s || "")
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[ \t]+/g, " ")
    .trim();
}

function sgtNow() {
  return new Date(Date.now() + 8 * 3600 * 1000);
}

function dateStr(d) {
  return d.toISOString().slice(0, 10);
}

function fmtShort(isoStr) {
  const d = new Date(`${isoStr}T00:00:00Z`);
  return d.toLocaleDateString("en-SG", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

function parseDateWindow(raw) {
  const today = sgtNow();
  const todayIso = dateStr(today);
  const val = String(raw || "all").trim().toLowerCase();
  if (!val || val === "all") return { start: null, end: null, label: fmtShort(todayIso) };
  if (val === "today") return { start: todayIso, end: todayIso, label: `Today (${fmtShort(todayIso)})` };
  if (val === "tmr" || val === "tomorrow") {
    const tmr = new Date(today.getTime() + 86400000);
    const iso = dateStr(tmr);
    return { start: iso, end: iso, label: `Tomorrow (${fmtShort(iso)})` };
  }
  if (val === "this_week" || val === "week") {
    const dow = (today.getUTCDay() + 6) % 7; // Mon=0..Sun=6
    const end = new Date(today.getTime() + (6 - dow) * 86400000);
    return { start: todayIso, end: dateStr(end), label: `This Week (${fmtShort(todayIso)}–${fmtShort(dateStr(end))})` };
  }
  if (val === "next_week") {
    const dow = (today.getUTCDay() + 6) % 7;
    const start = new Date(today.getTime() + (7 - dow) * 86400000);
    const end = new Date(start.getTime() + 6 * 86400000);
    return { start: dateStr(start), end: dateStr(end), label: `Next Week (${fmtShort(dateStr(start))}–${fmtShort(dateStr(end))})` };
  }
  if (val.includes("..")) {
    const [a, b] = val.split("..").map((x) => x.trim());
    return { start: a, end: b, label: `${a} – ${b}` };
  }
  return { start: val, end: val, label: fmtShort(val) };
}

function extractPrice(text) {
  const re = /(?:S\$|\$)\s?(\d+(?:\.\d{1,2})?)/g;
  const prices = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    const v = parseFloat(m[1]);
    if (v > 0 && v < 500) prices.push(v);
  }
  return prices.length ? Math.min(...prices) : null;
}

function detectGroup(text) {
  const t = text.toLowerCase();
  if (["1-for-1", "1 for 1", "1f1", "bogo", "buy 1 get 1", "buy one get one", "2 pax", "for 2", "couple", "duo"].some((k) => t.includes(k))) return "double";
  if (["family", "bundle", "party", "feast", "platter", "4 pax", "for 4", "sharing", "set for 3", "set for 4", "box of"].some((k) => t.includes(k))) return "family";
  return "single";
}

function detectSlot(text) {
  const t = text.toLowerCase();
  if (["breakfast", "morning", "am only", "before 11"].some((k) => t.includes(k))) return "breakfast";
  if (["lunch", "12pm", "11am", "weekday lunch"].some((k) => t.includes(k))) return "lunch";
  if (["tea time", "afternoon", "hi-tea", "high tea", "2pm", "3pm", "4pm"].some((k) => t.includes(k))) return "tea";
  if (["supper", "late night", "midnight", "10pm", "11pm"].some((k) => t.includes(k))) return "supper";
  if (["dinner", "evening", "5pm", "6pm", "7pm", "8pm"].some((k) => t.includes(k))) return "dinner";
  return "all-day";
}

function detectBanks(text) {
  const found = [];
  for (const bank of KNOWN_BANKS) {
    if (new RegExp(`\\b${bank}\\b`, "i").test(text)) {
      const n = bank.toLowerCase() === "citibank" ? "Citi" : bank;
      if (!found.includes(n)) found.push(n);
    }
  }
  return found;
}

function detectCuisines(text) {
  const t = text.toLowerCase();
  const found = [];
  for (const [c, kws] of Object.entries(CUISINE_KEYWORDS)) {
    if (kws.some((k) => t.includes(k))) found.push(c);
  }
  return found;
}

function detectExpiry(text) {
  const t = text.toLowerCase();
  if (["last day", "ends today", "today only", "final day", "flash deal"].some((k) => t.includes(k))) return "⏰ Ends Today!";
  if (["ends tomorrow", "ends tmr", "tomorrow only"].some((k) => t.includes(k))) return "⏰ Ends Tomorrow!";
  return "";
}

function dedupeKey(title) {
  const stop = new Set(["the", "and", "for", "with", "from", "this", "that", "your", "new", "deal", "deals", "free", "off", "best", "guide"]);
  const words = (title.toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((w) => !stop.has(w));
  return words.slice(0, 3).join(" ") || title.toLowerCase().slice(0, 30);
}

function matchesDate(deal, win) {
  if (!win.start || !win.end) return true;
  if (deal.postedIso && deal.postedIso >= win.start && deal.postedIso <= win.end) return true;
  const body = deal.body.toLowerCase();
  const todayIso = dateStr(sgtNow());
  const tmrIso = dateStr(new Date(sgtNow().getTime() + 86400000));
  if (win.start <= todayIso && todayIso <= win.end && body.includes("today")) return true;
  if (win.start <= tmrIso && tmrIso <= win.end && (body.includes("tomorrow") || body.includes("tmr"))) return true;
  return false;
}

async function fetchWithTimeout(url, timeoutMs = 4500, headers = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36", ...headers },
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTelegram(channel) {
  const page = await fetchWithTimeout(`https://t.me/s/${channel}`, 4500);
  const chunks = page.split(/(?=data-post=")/);
  const deals = [];
  for (const chunk of chunks.slice(-14)) {
    const postM = chunk.match(/data-post="([^"]+)"/);
    const textM = chunk.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    if (!postM || !textM) continue;
    const text = stripHtml(textM[1]);
    if (text.length < 20) continue;
    const dtM = chunk.match(/<time[^>]+datetime="([^"]+)"/);
    let postedIso = null;
    if (dtM) {
      const dt = new Date(dtM[1]);
      if (!isNaN(dt)) postedIso = dateStr(new Date(dt.getTime() + 8 * 3600 * 1000));
    }
    const title = text.split("\n")[0].slice(0, 110).trim();
    deals.push({ source: `@${channel}`, title, body: text, link: `https://t.me/${postM[1]}`, postedIso });
  }
  return deals;
}

function xmlTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m ? m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim() : "";
}

async function fetchRss(feedUrl) {
  const xml = await fetchWithTimeout(feedUrl, 4500);
  const domain = new URL(feedUrl).hostname.replace(/^www\./, "");
  const items = xml.match(/<item[\s\S]*?<\/item>/gi) || [];
  const deals = [];
  for (const item of items.slice(0, 10)) {
    const title = stripHtml(xmlTag(item, "title")).slice(0, 120);
    const link = unescapeHtml(xmlTag(item, "link"));
    const desc = stripHtml(xmlTag(item, "description"));
    const pub = xmlTag(item, "pubDate");
    let postedIso = null;
    if (pub) {
      const dt = new Date(pub);
      if (!isNaN(dt)) postedIso = dateStr(new Date(dt.getTime() + 8 * 3600 * 1000));
    }
    if (!title) continue;
    deals.push({ source: domain, title, body: `${title}\n${desc}`, link, postedIso });
  }
  return deals;
}

async function fetchMissTamChiak() {
  const page = await fetchWithTimeout("https://www.misstamchiak.com/", 4500);
  const re = /<a[^>]+href="(\/[^"#?]+\/)"[^>]*>([\s\S]*?)<\/a>/gi;
  const skip = ["/contact/", "/about/", "/privacy", "/terms", "/category/", "/tag/", "/author/", "/page/", "/search/", "/reviews/", "/guides/", "/featured/", "/videos/"];
  const seen = new Set();
  const deals = [];
  let m;
  while ((m = re.exec(page)) !== null) {
    const rel = m[1];
    if (rel === "/" || skip.some((s) => rel.startsWith(s)) || seen.has(rel)) continue;
    let title = stripHtml(m[2]).replace(/\s*Read More\s*$/i, "").replace(/\s+/g, " ").trim();
    if (title.length < 18) continue;
    seen.add(rel);
    deals.push({ source: "misstamchiak.com", title: title.slice(0, 120), body: title, link: `https://www.misstamchiak.com${rel}`, postedIso: null });
    if (deals.length >= 8) break;
  }
  return deals;
}

async function resolveSgPostal(query) {
  const q = String(query || "").trim();
  if (!/^\d{6}$/.test(q)) return q;
  try {
    const text = await fetchWithTimeout(
      `https://nominatim.openstreetmap.org/search?postalcode=${q}&country=sg&format=json&addressdetails=1&limit=1`,
      3500,
      { "User-Agent": "sg-deals-bot/1.0" }
    );
    const data = JSON.parse(text);
    const addr = data?.[0]?.address || {};
    for (const k of ["neighbourhood", "suburb", "quarter", "road", "town", "borough"]) {
      if (addr[k] && addr[k].toLowerCase() !== "singapore") return addr[k];
    }
  } catch {}
  return q;
}

async function fetchPopularFood(query, limit = 5) {
  if (!query) return [];
  const q = encodeURIComponent(query);
  const feeds = [
    `https://eatbook.sg/?s=${q}&feed=rss2`,
    `https://sethlui.com/?s=${q}&feed=rss2`,
  ];
  const settled = await Promise.allSettled(feeds.map((u) => fetchRss(u)));
  const out = [];
  for (const r of settled) {
    if (r.status === "fulfilled") out.push(...r.value.slice(0, limit));
  }
  return out.slice(0, limit);
}

function roundRobin(deals, limit) {
  const buckets = new Map();
  for (const d of deals) {
    if (!buckets.has(d.source)) buckets.set(d.source, []);
    buckets.get(d.source).push(d);
  }
  const picked = [];
  const keys = [...buckets.keys()];
  while (picked.length < limit && keys.some((k) => buckets.get(k).length > 0)) {
    for (const k of keys) {
      if (picked.length >= limit) break;
      const arr = buckets.get(k);
      if (arr.length) picked.push(arr.shift());
    }
  }
  return picked;
}

async function runFastSearch(env, chatId, opts) {
  const win = parseDateWindow(opts.dateMode || "all");
  const regionRaw = opts.region || "";
  const cuisine = (opts.cuisine || "").toLowerCase();
  const groupFilter = (opts.group || "all").toLowerCase();
  const maxPrice = opts.maxPrice ? parseFloat(opts.maxPrice) : 50;
  const sortBy = opts.sortBy || "balanced";
  const mode = opts.mode || "normal";
  const watchKws = (opts.watch || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);

  const [regionResolved, settledSources] = await Promise.all([
    resolveSgPostal(regionRaw),
    Promise.allSettled([
      ...TELEGRAM_CHANNELS.map((c) => fetchTelegram(c)),
      ...RSS_FEEDS.map((u) => fetchRss(u)),
      fetchMissTamChiak(),
    ]),
  ]);

  const popularQuery = [cuisine, regionResolved].filter(Boolean).join(" ").trim();
  const popularPromise = opts.includePopular && popularQuery ? fetchPopularFood(popularQuery, 5) : Promise.resolve([]);

  let allDeals = [];
  for (const r of settledSources) {
    if (r.status === "fulfilled") allDeals.push(...r.value);
  }

  const seenKeys = new Set();
  const filtered = [];
  const regionLower = regionResolved.toLowerCase();

  for (const d of allDeals) {
    const blob = d.body.toLowerCase();
    if (EXCLUDE_KWS.some((ex) => blob.includes(ex))) continue;
    if (!matchesDate(d, win)) continue;
    if (regionLower && !blob.includes(regionLower)) continue;

    const cuisines = detectCuisines(d.body);
    if (cuisine && !cuisines.includes(cuisine) && !blob.includes(cuisine)) continue;

    if (mode === "student" && d.source !== "@sgstudentpromos" && !STUDENT_KWS.some((k) => blob.includes(k))) continue;
    if (mode === "clearance" && !CLEARANCE_KWS.some((k) => blob.includes(k))) continue;
    if (mode === "weekend" && !WEEKEND_KWS.some((k) => blob.includes(k))) continue;
    if (mode === "watch" && watchKws.length && !watchKws.some((k) => blob.includes(k))) continue;

    const price = extractPrice(d.body);
    if (price !== null && price > maxPrice) continue;

    const group = detectGroup(d.body);
    if (groupFilter !== "all" && group !== groupFilter) continue;

    const key = dedupeKey(d.title);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    filtered.push({
      ...d,
      price,
      group,
      slot: detectSlot(d.body),
      banks: detectBanks(d.body),
      cuisines,
      expiry: detectExpiry(d.body),
      watchHit: watchKws.length > 0 && watchKws.some((k) => blob.includes(k)),
    });
  }

  let picked;
  let heading = win.label;
  if (mode === "random") {
    picked = [...filtered].sort(() => Math.random() - 0.5).slice(0, 3);
    heading = "🎲 Surprise Me!";
  } else if (mode === "student") {
    picked = sortBy === "cheapest" ? filtered.sort((a, b) => (a.price ?? 9999) - (b.price ?? 9999)).slice(0, 15) : roundRobin(filtered, 15);
    heading = "🎓 Student Meal Deals";
  } else if (mode === "clearance") {
    picked = roundRobin(filtered, 15);
    heading = "🛒 Supermarket & Clearance Deals";
  } else if (mode === "weekend") {
    picked = roundRobin(filtered, 15);
    heading = "🎉 Weekend Planner (1-for-1s, Buffets & Bundles)";
  } else if (mode === "watch") {
    picked = roundRobin(filtered, 15);
    heading = `🔔 Watch Alert: ${opts.watch}`;
  } else if (sortBy === "cheapest") {
    picked = filtered.sort((a, b) => (a.price ?? 9999) - (b.price ?? 9999)).slice(0, 15);
    heading = `💸 Cheapest First — ${win.label}`;
  } else {
    picked = roundRobin(filtered, 15);
  }

  const popularFood = await popularPromise;
  if (!picked.length && !popularFood.length) {
    await replyTelegram(env, chatId, "No matching food deals found right now — try a broader filter!", MORE_OPTIONS_KEYBOARD);
    return;
  }

  const icons = { single: "👤 Single", double: "👥 1-for-1 / 2 pax", family: "👨‍👩‍👧 Family" };
  const lines = [`<b>🍽️ SG Food Deals — ${escHtml(heading)}</b>`, `Found ${picked.length} deals:\n`];
  picked.forEach((d, i) => {
    const priceStr = d.price !== null ? `💵 $${d.price.toFixed(2)}` : "💵 See link";
    const bankStr = d.banks.length ? ` | 💳 ${d.banks.join("/")}` : "";
    const cuisStr = d.cuisines.length ? ` | 🍴 ${d.cuisines[0][0].toUpperCase() + d.cuisines[0].slice(1)}` : "";
    const badges = [d.watchHit ? "🔔 WATCH" : "", d.expiry || ""].filter(Boolean).join(" ");
    lines.push(
      `${i + 1}. <a href="${escHtml(d.link)}">${escHtml(d.title)}</a>${badges ? " " + badges : ""}\n` +
      `   ${icons[d.group]} | 🕒 ${d.slot} | ${priceStr}${bankStr}${cuisStr} | <i>${escHtml(d.source)}</i>`
    );
  });

  if (popularFood.length) {
    lines.push(`\n<b>📍 Popular Food: ${escHtml(popularQuery)}</b>`);
    popularFood.forEach((p, j) => {
      lines.push(`${j + 1}. <a href="${escHtml(p.link)}">${escHtml(p.title)}</a> <i>(${escHtml(p.source)})</i>`);
    });
  }

  await replyTelegram(env, chatId, lines.join("\n\n"), DIGEST_FOOTER_KEYBOARD);
}

async function replyTelegram(env, chatId, text, replyMarkup = null) {
  const body = { chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true };
  if (replyMarkup) body.reply_markup = replyMarkup;
  const resp = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return resp.json().catch(() => null);
}

async function pinTelegramMessage(env, chatId, messageId) {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/pinChatMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, message_id: messageId, disable_notification: true }),
  });
}

async function answerCallback(env, callbackId) {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callback_query_id: callbackId }),
  });
}

async function triggerAddSourceWorkflow(env, src) {
  const repo = env.GITHUB_REPO || "luzeland/sg_deals";
  const resp = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/daily_deals.yml/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "sg-deals-telegram-worker",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ref: "main", inputs: { add_source: src } }),
  });
  return resp.ok;
}

async function handleCommand(env, chatId, text) {
  const tokens = text.trim().split(/\s+/);
  const rawCmd = tokens.shift() || "";
  const cmd = rawCmd.toLowerCase().split("@")[0];

  let sortBy = "balanced";
  if (tokens.length > 0 && tokens[tokens.length - 1].toLowerCase() === "cheap" && !["/save", "/grocery", "/addsource"].includes(cmd)) {
    sortBy = "cheapest";
    tokens.pop();
  }
  const arg = tokens.join(" ").trim();

  if (cmd === "/start" || cmd === "/help") {
    await replyTelegram(env, chatId, HELP_TEXT, MORE_OPTIONS_KEYBOARD);
    return;
  }

  if (cmd === "/grocery" && arg) {
    const q = encodeURIComponent(arg);
    const kb = {
      inline_keyboard: [
        [
          { text: "🔵 FairPrice", url: `https://www.fairprice.com.sg/search?query=${q}` },
          { text: "🟢 Sheng Siong", url: `https://shengsiong.com.sg/search?q=${q}` },
        ],
        [
          { text: "🔴 Cold Storage", url: `https://coldstorage.com.sg/search?q=${q}` },
          { text: "🟠 Giant", url: `https://giant.sg/search?q=${q}` },
        ],
        [
          { text: "💜 RedMart", url: `https://redmart.lazada.sg/catalog/?q=${q}` },
          { text: "🛍️ Shopee", url: `https://shopee.sg/search?keyword=${q}` },
        ],
        [
          { text: "📦 Amazon Fresh", url: `https://www.amazon.sg/s?k=${q}&i=fresh` },
          { text: "📱 PriceKaki App", url: "https://pricekaki.sg/" },
        ],
      ],
    };
    await replyTelegram(env, chatId, `<b>🛒 Compare Prices for "${escHtml(arg)}"</b>\nTap any store below (or PriceKaki for unit-price history):`, kb);
    return;
  }

  if (cmd === "/save" && arg) {
    const sent = await replyTelegram(env, chatId, `<b>⭐ Saved Deal:</b>\n${escHtml(arg)}`);
    const msgId = sent?.result?.message_id;
    if (msgId) await pinTelegramMessage(env, chatId, msgId);
    return;
  }

  if (cmd === "/addsource" && arg) {
    const ok = await triggerAddSourceWorkflow(env, arg);
    await replyTelegram(env, chatId, ok ? "➕ Saving new source to sources.json on GitHub..." : "⚠️ Couldn't trigger GitHub Actions. Check GITHUB_TOKEN.");
    return;
  }

  const opts = { dateMode: "all", region: "", cuisine: "", group: "all", maxPrice: "", includePopular: false, mode: "normal", sortBy, watch: "" };
  if (cmd === "/today") opts.dateMode = "today";
  else if (cmd === "/tmr" || cmd === "/tomorrow") opts.dateMode = "tomorrow";
  else if (cmd === "/week") opts.dateMode = "this_week";
  else if (cmd === "/nextweek") opts.dateMode = "next_week";
  else if (cmd === "/date" && arg) opts.dateMode = arg;
  else if (cmd === "/near" && arg) { opts.region = arg; opts.includePopular = true; }
  else if (cmd === "/cuisine" && arg) { opts.cuisine = arg; opts.includePopular = true; }
  else if (cmd === "/food" && tokens.length >= 2) { opts.cuisine = tokens[0]; opts.region = tokens.slice(1).join(" "); opts.includePopular = true; }
  else if (cmd === "/price" && arg) opts.maxPrice = arg.replace(/[^0-9.]/g, "");
  else if (cmd === "/cheap") opts.sortBy = "cheapest";
  else if (cmd === "/group" && ["single", "double", "family"].includes(arg.toLowerCase())) opts.group = arg.toLowerCase();
  else if (cmd === "/student") opts.mode = "student";
  else if (cmd === "/random") opts.mode = "random";
  else if (cmd === "/clearance") opts.mode = "clearance";
  else if (cmd === "/weekend") opts.mode = "weekend";
  else if (cmd === "/watch" && arg) { opts.mode = "watch"; opts.watch = arg; }
  else if (cmd === "/all") opts.dateMode = "all";
  else {
    await replyTelegram(env, chatId, `Unknown command.\n\n${HELP_TEXT}`, MORE_OPTIONS_KEYBOARD);
    return;
  }

  await runFastSearch(env, chatId, opts);
}

export default {
  // Exact on-time scheduled triggers (01:00 UTC = 9:00 AM SGT daily, 09:00 UTC Fri = 5:00 PM SGT)
  async scheduled(event, env, ctx) {
    const chatId = String(env.TELEGRAM_CHAT_ID || "").trim();
    if (!chatId || !env.TELEGRAM_BOT_TOKEN) return;
    const isWeekend = event.cron === "0 9 * * 5";
    ctx.waitUntil(
      runFastSearch(env, chatId, {
        dateMode: isWeekend ? "all" : "today",
        mode: isWeekend ? "weekend" : "normal",
        includePopular: false,
        sortBy: "balanced",
      })
    );
  },

  async fetch(request, env, ctx) {
    if (request.method !== "POST") {
      return new Response("SG Deals Bot Fast Worker is running.", { status: 200 });
    }

    const update = await request.json().catch(() => null);
    const allowedId = String(env.TELEGRAM_CHAT_ID || "").trim();

    if (update?.callback_query) {
      const cq = update.callback_query;
      const chatId = String(cq.message?.chat?.id || "");
      await answerCallback(env, cq.id);
      if (!chatId || (allowedId && chatId !== allowedId)) return new Response("ok", { status: 200 });
      const data = String(cq.data || "");
      if (data === "more_options") {
        ctx.waitUntil(replyTelegram(env, chatId, "<b>🔎 Pick your next search:</b>", MORE_OPTIONS_KEYBOARD));
      } else if (data.startsWith("cmd:")) {
        ctx.waitUntil(handleCommand(env, chatId, data.slice(4)));
      }
      return new Response("ok", { status: 200 });
    }

    const msg = update?.message;
    const text = (msg?.text || "").trim();
    const chatId = String(msg?.chat?.id || "");
    if (!chatId || (allowedId && chatId !== allowedId)) return new Response("ok", { status: 200 });

    ctx.waitUntil(handleCommand(env, chatId, text));
    return new Response("ok", { status: 200 });
  },
};
