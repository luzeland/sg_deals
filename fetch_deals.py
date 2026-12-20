"""Daily Singapore food deals fetcher & Telegram notifier (pure Python stdlib)."""
from __future__ import annotations

import hashlib
import html
import json
import os
import random
import re
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
SOURCES_FILE = BASE_DIR / "sources.json"
CONFIG_FILE = BASE_DIR / "config.json"
SEEN_FILE = BASE_DIR / "seen_deals.json"
SGT = timezone(timedelta(hours=8))
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
KNOWN_BANKS = ["DBS", "POSB", "UOB", "OCBC", "Citi", "Citibank", "HSBC", "AMEX", "Trust", "Maybank"]
CUISINE_KEYWORDS = {
    "japanese": ["japanese", "sushi", "ramen", "donburi", "izakaya", "yakitori", "sashimi", "matcha", "omakase", "udon", "tonkatsu", "yakiniku"],
    "korean": ["korean", "kbbq", "kimchi", "bibimbap", "tteokbokki", "k-food", "korean fried chicken"],
    "chinese": ["chinese", "dim sum", "mala", "zi char", "tze char", "roast", "cantonese", "sichuan", "szechuan", "bak kut teh", "noodle"],
    "western": ["western", "steak", "burger", "pasta", "pizza", "fries", "fish & chips", "ribs", "grill"],
    "italian": ["italian", "pasta", "pizza", "risotto", "gelato", "trattoria", "tiramisu"],
    "malay": ["malay", "nasi lemak", "nasi padang", "satay", "rendang", "mee rebus", "ayam"],
    "halal": ["halal", "muslim-owned", "muis"],
    "indian": ["indian", "prata", "biryani", "briyani", "curry", "naan", "tandoori", "thosai"],
    "thai": ["thai", "tom yum", "mookata", "pad thai", "boat noodle"],
    "vietnamese": ["vietnamese", "pho", "banh mi"],
    "buffet": ["buffet", "free-flow", "all-you-can-eat", "ayce"],
    "hotpot": ["hotpot", "hot pot", "steamboat", "shabu", "haidilao"],
    "cafe": ["cafe", "coffee", "brunch", "croissant", "bakery", "pastry", "shio pan"],
    "dessert": ["dessert", "ice cream", "acai", "froyo", "cake", "waffle", "bingsu", "gelato"],
    "bubbletea": ["bubble tea", "bbt", "boba", "milk tea", "koi", "liho", "chicha", "chagee", "gong cha", "the alley"],
    "fastfood": ["mcdonald", "kfc", "burger king", "subway", "popeyes", "jollibee", "texas chicken", "pizza hut", "domino"],
    "hawker": ["hawker", "kopitiam", "food court", "cai png", "economy rice", "chicken rice", "laksa", "hokkien mee", "char kway teow"],
    "seafood": ["seafood", "crab", "prawn", "oyster", "lobster", "fish"],
}


def detect_cuisines(text: str) -> list[str]:
    t = text.lower()
    found = []
    for cuisine, kws in CUISINE_KEYWORDS.items():
        if any(kw in t for kw in kws):
            found.append(cuisine)
    return found


def load_json(path: Path, default):
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def save_json(path: Path, data) -> None:
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def fetch_url(url: str, timeout: int = 8) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def strip_html(text: str) -> str:
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    return re.sub(r"[ \t]+", " ", text).strip()


def extract_price(text: str) -> float | None:
    matches = re.findall(r"(?:S\$|\$)\s?(\d+(?:\.\d{1,2})?)", text)
    if not matches:
        return None
    prices = [float(m) for m in matches if 0 < float(m) < 500]
    return min(prices) if prices else None


def detect_group_size(text: str) -> str:
    t = text.lower()
    if any(k in t for k in ["1-for-1", "1 for 1", "1f1", "bogo", "buy 1 get 1", "buy one get one", "2 pax", "for 2", "couple", "duo"]):
        return "double"
    if any(k in t for k in ["family", "bundle", "party", "feast", "platter", "4 pax", "for 4", "sharing", "set for 3", "set for 4", "box of"]):
        return "family"
    return "single"


def detect_time_slot(text: str) -> str:
    t = text.lower()
    if any(k in t for k in ["breakfast", "morning", "am only", "before 11"]):
        return "breakfast"
    if any(k in t for k in ["lunch", "12pm", "11am", "weekday lunch"]):
        return "lunch"
    if any(k in t for k in ["tea time", "afternoon", "hi-tea", "high tea", "2pm", "3pm", "4pm"]):
        return "tea"
    if any(k in t for k in ["supper", "late night", "midnight", "10pm", "11pm"]):
        return "supper"
    if any(k in t for k in ["dinner", "evening", "5pm", "6pm", "7pm", "8pm"]):
        return "dinner"
    return "all-day"


def detect_banks(text: str) -> list[str]:
    found = []
    for bank in KNOWN_BANKS:
        if re.search(rf"\b{re.escape(bank)}\b", text, flags=re.IGNORECASE):
            normalized = "Citi" if bank.lower() == "citibank" else bank
            if normalized not in found:
                found.append(normalized)
    return found


STUDENT_KEYWORDS = [
    "student", "student pass", "student card", "student id", "student meal",
    "student deal", "student promo", "student discount", "undergrad", "poly", "jc", "ite",
]

CLEARANCE_KEYWORDS = [
    "fairprice", "ntuc", "sheng siong", "cold storage", "giant", "don don donki", "donki",
    "closing", "clearance", "markdown", "50% off", "bakery", "last hour", "warehouse sale",
    "frozen food", "grocery", "supermarket", "cheer", "7-eleven",
]


def detect_expiry_badge(text: str) -> str:
    t = text.lower()
    today = datetime.now(SGT).date()
    tmr = today + timedelta(days=1)
    t_day, t_mon = today.day, today.strftime("%b").lower()
    tm_day, tm_mon = tmr.day, tmr.strftime("%b").lower()

    if any(k in t for k in ["last day", "ends today", "today only", "final day", "flash deal"]):
        return "⏰ Ends Today!"
    if re.search(rf"(?:till|until|ends|valid to)\s+0?{t_day}\s+{t_mon}", t):
        return "⏰ Ends Today!"
    if any(k in t for k in ["ends tomorrow", "ends tmr", "tomorrow only"]):
        return "⏰ Ends Tomorrow!"
    if re.search(rf"(?:till|until|ends|valid to)\s+0?{tm_day}\s+{tm_mon}", t):
        return "⏰ Ends Tomorrow!"
    return ""


def add_source_to_file(new_source: str) -> str:
    src = new_source.strip()
    sources = load_json(SOURCES_FILE, {"telegram_channels": [], "rss_feeds": []})
    if src.startswith("http://") or src.startswith("https://"):
        feeds = sources.setdefault("rss_feeds", [])
        if src in feeds:
            return f"Already watching RSS: {src}"
        feeds.append(src)
        save_json(SOURCES_FILE, sources)
        return f"✅ Added RSS feed: {src}"
    # Treat as Telegram channel username
    ch = src.replace("https://t.me/s/", "").replace("https://t.me/", "").lstrip("@").strip("/")
    channels = sources.setdefault("telegram_channels", [])
    if ch.lower() in [c.lower() for c in channels]:
        return f"Already watching @{ch}"
    channels.append(ch)
    save_json(SOURCES_FILE, sources)
    return f"✅ Added Telegram channel: @{ch}"


def make_id(source: str, title: str, link: str) -> str:
    raw = f"{source}|{link}|{title[:120]}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def dedupe_key(title: str) -> str:
    # Keep alphanumeric words of length >= 3 to match near-duplicate titles across channels
    words = re.findall(r"[a-z0-9]{3,}", title.lower())
    stop = {"the", "and", "for", "with", "from", "this", "that", "your", "new", "deal", "deals", "free", "off", "best", "guide"}
    core = [w for w in words if w not in stop]
    return " ".join(core[:3]) if core else title.lower()[:30]


def parse_date_window(raw_date: str | None) -> tuple[datetime.date | None, datetime.date | None, str]:
    """Return (start_date, end_date, label) in SGT."""
    today = datetime.now(SGT).date()
    if not raw_date or raw_date.strip().lower() == "all":
        return None, None, today.strftime("%a, %d %b %Y")
    val = raw_date.strip().lower()
    if val == "today":
        return today, today, f"Today ({today.strftime('%a, %d %b')})"
    if val in ("tmr", "tomorrow"):
        d = today + timedelta(days=1)
        return d, d, f"Tomorrow ({d.strftime('%a, %d %b')})"
    if val in ("this_week", "week"):
        end = today + timedelta(days=6 - today.weekday())
        return today, end, f"This Week ({today.strftime('%d %b')}–{end.strftime('%d %b')})"
    if val == "next_week":
        start = today + timedelta(days=7 - today.weekday())
        end = start + timedelta(days=6)
        return start, end, f"Next Week ({start.strftime('%d %b')}–{end.strftime('%d %b')})"
    # Range format: YYYY-MM-DD..YYYY-MM-DD
    if ".." in val:
        a, b = val.split("..", 1)
        start = datetime.strptime(a.strip(), "%Y-%m-%d").date()
        end = datetime.strptime(b.strip(), "%Y-%m-%d").date()
        return start, end, f"{start.strftime('%d %b')}–{end.strftime('%d %b %Y')}"
    d = datetime.strptime(val, "%Y-%m-%d").date()
    return d, d, d.strftime("%a, %d %b %Y")


def matches_date_window(deal: dict, start_date, end_date) -> bool:
    if start_date is None or end_date is None:
        return True
    posted_dt = deal.get("posted_dt")
    if posted_dt is not None and start_date <= posted_dt.astimezone(SGT).date() <= end_date:
        return True
    body = deal["body"].lower()
    today = datetime.now(SGT).date()
    cur = start_date
    while cur <= end_date:
        day = cur.day
        mon_short = cur.strftime("%b").lower()
        if re.search(rf"\b0?{day}\s+{mon_short}\b|\b{mon_short}\s+0?{day}\b", body):
            return True
        if cur == today and "today" in body:
            return True
        if cur == today + timedelta(days=1) and ("tomorrow" in body or "tmr" in body):
            return True
        cur += timedelta(days=1)
    return False


def parse_telegram_channel(channel: str) -> list[dict]:
    url = f"https://t.me/s/{channel}"
    try:
        page = fetch_url(url)
    except Exception as exc:
        print(f"[WARN] Failed to fetch @{channel}: {exc}")
        return []

    deals = []
    # Match each message wrapper up to next message
    chunks = re.split(r'(?=data-post=")', page)
    for chunk in chunks[-14:]:
        post_match = re.search(r'data-post="([^"]+)"', chunk)
        text_match = re.search(r'class="tgme_widget_message_text[^"]*"[^>]*>(.*?)</div>', chunk, flags=re.DOTALL)
        if not post_match or not text_match:
            continue
        post_id = post_match.group(1)
        text = strip_html(text_match.group(1))
        if len(text) < 20:
            continue

        dt_match = re.search(r'<time[^>]+datetime="([^"]+)"', chunk)
        posted_dt = None
        if dt_match:
            try:
                posted_dt = datetime.fromisoformat(dt_match.group(1).replace("Z", "+00:00"))
            except ValueError:
                pass

        link = f"https://t.me/{post_id}"
        title = text.splitlines()[0][:110].strip()
        deals.append(
            {
                "id": make_id(f"@{channel}", title, link),
                "source": f"@{channel}",
                "title": title,
                "body": text,
                "link": link,
                "posted_dt": posted_dt,
            }
        )
    return deals


def parse_misstamchiak(limit: int = 8) -> list[dict]:
    """Scrape latest article links directly from Miss Tam Chiak's homepage (Gatsby relative URLs)."""
    url = "https://www.misstamchiak.com/"
    try:
        page = fetch_url(url, timeout=8)
    except Exception as exc:
        print(f"[WARN] Failed to fetch misstamchiak.com: {exc}")
        return []

    matches = re.findall(r'<a[^>]+href="(/[^"#?]+/)"[^>]*>(.*?)</a>', page, flags=re.DOTALL | re.IGNORECASE)
    skip = ("/contact/", "/about/", "/privacy", "/terms", "/category/", "/tag/", "/author/", "/page/", "/search/", "/reviews/", "/guides/", "/featured/", "/videos/")
    seen_urls: set[str] = set()
    deals = []
    for rel, inner in matches:
        if rel == "/" or any(rel.startswith(sk) for sk in skip):
            continue
        title = re.sub(r"\s+", " ", strip_html(inner)).strip()
        title = re.sub(r"\s*Read More\s*$", "", title, flags=re.IGNORECASE).strip()
        if len(title) < 18 or rel in seen_urls:
            continue
        seen_urls.add(rel)
        full_url = "https://www.misstamchiak.com" + rel
        deals.append(
            {
                "id": make_id("misstamchiak.com", title, full_url),
                "source": "misstamchiak.com",
                "title": title[:120],
                "body": title,
                "link": full_url,
                "posted_dt": None,
            }
        )
        if len(deals) >= limit:
            break
    return deals


def parse_rss_feed(feed_url: str) -> list[dict]:
    try:
        xml_text = fetch_url(feed_url)
        root = ET.fromstring(xml_text)
    except Exception as exc:
        print(f"[WARN] Failed to fetch RSS {feed_url}: {exc}")
        return []

    domain = urllib.parse.urlparse(feed_url).netloc.replace("www.", "")
    deals = []
    for item in root.findall(".//item")[:10]:
        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        desc = strip_html(item.findtext("description") or "")
        pub_raw = (item.findtext("pubDate") or "").strip()
        posted_dt = None
        if pub_raw:
            try:
                posted_dt = parsedate_to_datetime(pub_raw)
            except Exception:
                pass
        if not title:
            continue
        deals.append(
            {
                "id": make_id(domain, title, link),
                "source": domain,
                "title": title[:120],
                "body": f"{title}\n{desc}",
                "link": link,
                "posted_dt": posted_dt,
            }
        )
    return deals


def round_robin(deals: list[dict], limit: int) -> list[dict]:
    buckets: dict[str, list[dict]] = defaultdict(list)
    for d in deals:
        buckets[d["source"]].append(d)
    picked = []
    keys = list(buckets.keys())
    while len(picked) < limit and any(buckets[k] for k in keys):
        for k in keys:
            if buckets[k] and len(picked) < limit:
                picked.append(buckets[k].pop(0))
    return picked


def resolve_sg_postal(query: str) -> str:
    """Resolve a 6-digit Singapore postal code to an area name using free OpenStreetMap Nominatim (no key needed)."""
    q = query.strip()
    if not re.fullmatch(r"\d{6}", q):
        return q
    url = f"https://nominatim.openstreetmap.org/search?postalcode={q}&country=sg&format=json&addressdetails=1&limit=1"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "sg-deals-bot/1.0"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            results = json.loads(resp.read().decode("utf-8", errors="replace"))
        if results:
            addr = results[0].get("address") or {}
            for key in ("neighbourhood", "suburb", "quarter", "road", "town", "borough"):
                val = (addr.get(key) or "").strip()
                if val and val.lower() != "singapore":
                    return val
    except Exception as exc:
        print(f"[WARN] Postal lookup failed for {q}: {exc}")
    return q

def fetch_popular_food_for_region(region: str, limit: int = 5) -> list[dict]:
    """Pull popular SG food guides for a region using free RSS search (no Google Maps key needed)."""
    if not region.strip():
        return []
    q = urllib.parse.quote(region.strip())
    search_feeds = [
        ("eatbook.sg", f"https://eatbook.sg/?s={q}&feed=rss2"),
        ("sethlui.com", f"https://sethlui.com/?s={q}&feed=rss2"),
    ]
    def _load(pair):
        domain, url = pair
        try:
            xml_text = fetch_url(url, timeout=7)
            root = ET.fromstring(xml_text)
            out = []
            for item in root.findall(".//item")[:limit]:
                title = (item.findtext("title") or "").strip()
                link = (item.findtext("link") or "").strip()
                if title and link:
                    out.append({"source": domain, "title": title[:110], "link": link})
            return out
        except Exception:
            return []

    items = []
    with ThreadPoolExecutor(max_workers=2) as pool:
        for batch in pool.map(_load, search_feeds):
            items.extend(batch)
            if len(items) >= limit:
                return items[:limit]
    return items[:limit]


def filter_and_tag(deals: list[dict], config: dict, seen: set[str], start_date, end_date) -> list[dict]:
    min_p = float(config.get("min_price", 0))
    max_p = float(config.get("max_price", 999))
    include_unpriced = bool(config.get("include_unpriced", True))
    allowed_groups = set(config.get("group_sizes", ["single", "double", "family"]))
    allowed_times = set(config.get("time_slots", ["breakfast", "lunch", "tea", "dinner", "supper", "all-day"]))
    includes = [k.lower() for k in config.get("keywords_include", [])]
    excludes = [k.lower() for k in config.get("keywords_exclude", [])]
    mrt_filters = [m.lower() for m in config.get("mrt_locations", [])]
    bank_filters = [b.lower() for b in config.get("bank_cards", [])]
    cuisine_filter = (config.get("cuisine") or "").strip().lower()
    watch_kws = [w.lower() for w in config.get("watch_keywords", [])]
    special_mode = (config.get("mode") or "").strip().lower()
    do_dedupe = bool(config.get("dedupe_across_channels", True))
    do_rr = bool(config.get("round_robin_sources", True))
    limit = int(config.get("max_deals_per_digest", 15))

    seen_keys: set[str] = set()
    results = []
    for d in deals:
        if d["id"] in seen:
            continue
        blob = d["body"].lower()
        if any(ex in blob for ex in excludes):
            continue
        if includes and not any(inc in blob for inc in includes):
            continue
        if not matches_date_window(d, start_date, end_date):
            continue
        if mrt_filters and not any(m in blob for m in mrt_filters):
            continue

        banks = detect_banks(d["body"])
        if bank_filters and not any(b.lower() in bank_filters for b in banks):
            continue

        cuisines = detect_cuisines(d["body"])
        if cuisine_filter:
            if cuisine_filter not in cuisines and cuisine_filter not in blob:
                continue

        if special_mode == "clearance":
            if not any(kw in blob for kw in CLEARANCE_KEYWORDS):
                continue
        elif special_mode == "weekend":
            if not any(k in blob for k in ["1-for-1", "1 for 1", "buffet", "family", "bundle", "feast", "platter", "set for", "50% off", "brunch", "free-flow"]):
                continue
        elif special_mode == "watch" and watch_kws:
            if not any(kw in blob for kw in watch_kws):
                continue
        elif special_mode == "student":
            if d["source"] != "@sgstudentpromos" and not any(kw in blob for kw in STUDENT_KEYWORDS):
                continue

        price = extract_price(d["body"])
        if price is None and not include_unpriced:
            continue
        if price is not None and not (min_p <= price <= max_p):
            continue

        group = detect_group_size(d["body"])
        slot = detect_time_slot(d["body"])
        if group not in allowed_groups or slot not in allowed_times:
            continue

        if do_dedupe:
            key = dedupe_key(d["title"])
            if key in seen_keys:
                continue
            seen_keys.add(key)

        d["price"] = price
        d["group"] = group
        d["slot"] = slot
        d["banks"] = banks
        d["cuisines"] = cuisines
        d["expiry"] = detect_expiry_badge(d["body"])
        d["watch_hit"] = any(kw in blob for kw in watch_kws) if watch_kws else False
        results.append(d)

    sort_by = (config.get("sort_by") or "balanced").strip().lower()
    if sort_by == "cheapest":
        results.sort(key=lambda x: (x["price"] is None, x["price"] if x["price"] is not None else 999999))
        return results[:limit]
    if do_rr:
        return round_robin(results, limit)
    return results[:limit]


def format_digest(deals: list[dict], date_label: str, region: str = "", popular_food: list[dict] | None = None) -> str:
    group_icon = {"single": "👤 Single", "double": "👥 1-for-1 / 2 pax", "family": "👨‍👩‍👧 Family"}

    lines = [f"<b>🍽️ SG Food Deals — {html.escape(date_label)}</b>", f"Found {len(deals)} new deals:\n"]
    for i, d in enumerate(deals, 1):
        price_str = f"💵 ${d['price']:.2f}" if d["price"] is not None else "💵 See link"
        bank_str = f" | 💳 {'/'.join(d['banks'])}" if d.get("banks") else ""
        cuisine_str = f" | 🍴 {d['cuisines'][0].title()}" if d.get("cuisines") else ""
        badges = []
        if d.get("watch_hit"):
            badges.append("🔔 WATCH")
        if d.get("expiry"):
            badges.append(d["expiry"])
        badge_str = (" " + " ".join(badges)) if badges else ""
        safe_title = html.escape(d["title"])
        safe_src = html.escape(d["source"])
        safe_link = html.escape(d["link"], quote=True)
        lines.append(
            f"{i}. <a href=\"{safe_link}\">{safe_title}</a>{badge_str}\n"
            f"   {group_icon[d['group']]} | 🕒 {d['slot'].title()} | {price_str}{bank_str}{cuisine_str} | <i>{safe_src}</i>"
        )

    if popular_food:
        lines.append(f"\n<b>📍 Popular Food Near {html.escape(region)}</b>")
        for j, p in enumerate(popular_food, 1):
            lines.append(f"{j}. <a href=\"{html.escape(p['link'], quote=True)}\">{html.escape(p['title'])}</a> <i>({html.escape(p['source'])})</i>")

    return "\n\n".join(lines)


def send_telegram(token: str, chat_id: str, message: str) -> None:
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    reply_markup = json.dumps(
        {
            "inline_keyboard": [
                [
                    {"text": "🌐 SingPromos Food", "url": "https://singpromos.com/dining-restaurants-food/"},
                    {"text": "✨ Spill 1-for-1", "url": "https://spill.sg/"},
                ],
                [
                    {"text": "🍱 LunchSet.sg", "url": "https://lunchset.sg/"},
                    {"text": "📍 Eatbook Guides", "url": "https://eatbook.sg/"},
                ],
                [
                    {"text": "🔎 Find More Options", "callback_data": "more_options"},
                    {"text": "⚙️ GitHub Actions", "url": "https://github.com/luzeland/sg_deals/actions"},
                ],
            ]
        }
    )
    payload = urllib.parse.urlencode(
        {
            "chat_id": chat_id,
            "text": message,
            "parse_mode": "HTML",
            "disable_web_page_preview": "true",
            "reply_markup": reply_markup,
        }
    ).encode("utf-8")
    req = urllib.request.Request(url, data=payload, method="POST")
    with urllib.request.urlopen(req, timeout=15) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        if not data.get("ok"):
            raise RuntimeError(f"Telegram API error: {data}")


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    dry_run = "--dry-run" in sys.argv
    cli_date = None
    if "--date" in sys.argv:
        idx = sys.argv.index("--date")
        if idx + 1 < len(sys.argv):
            cli_date = sys.argv[idx + 1]


    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.environ.get("TELEGRAM_CHAT_ID", "").strip()

    env_add_source_early = os.environ.get("ADD_SOURCE", "").strip()
    if env_add_source_early:
        result_msg = add_source_to_file(env_add_source_early)
        print(result_msg)
        if not dry_run and token and chat_id:
            send_telegram(token, chat_id, f"<b>{html.escape(result_msg)}</b>")
        return

    sources = load_json(SOURCES_FILE, {})
    config = load_json(CONFIG_FILE, {})
    seen_list = load_json(SEEN_FILE, [])
    seen = set(seen_list)

    # Optional env overrides from GitHub Actions workflow_dispatch inputs
    env_date = os.environ.get("DEALS_DATE", "").strip()
    env_region = os.environ.get("DEALS_REGION", "").strip()
    env_group = os.environ.get("DEALS_GROUP", "").strip().lower()
    env_max_price = os.environ.get("DEALS_MAX_PRICE", "").strip()
    env_popular = os.environ.get("INCLUDE_POPULAR_FOOD", "").strip().lower() in ("true", "1", "yes")
    env_cuisine = os.environ.get("DEALS_CUISINE", "").strip().lower()
    env_mode = os.environ.get("DEALS_MODE", "").strip().lower()
    env_watch = os.environ.get("DEALS_WATCH", "").strip()
    env_add_source = os.environ.get("ADD_SOURCE", "").strip()
    env_sort = os.environ.get("DEALS_SORT", "").strip().lower()

    if env_cuisine:
        config["cuisine"] = env_cuisine
    if env_mode:
        config["mode"] = env_mode
    if env_watch:
        config["watch_keywords"] = [w.strip() for w in env_watch.split(",") if w.strip()]
    if env_sort in ("balanced", "cheapest"):
        config["sort_by"] = env_sort
    if env_region:
        resolved = resolve_sg_postal(env_region)
        if resolved != env_region:
            print(f"[INFO] Resolved postal {env_region} -> {resolved}")
            env_region = resolved
        config["mrt_locations"] = [env_region]
    if env_group and env_group != "all":
        config["group_sizes"] = [env_group]
    if env_max_price:
        try:
            config["max_price"] = float(env_max_price)
        except ValueError:
            pass

    is_manual_override = bool(env_date or env_region or env_cuisine or env_mode or env_watch or env_sort == "cheapest" or (env_group and env_group != "all") or env_max_price)
    if is_manual_override:
        seen = set()  # Don't hide matching deals on manual/custom searches

    start_date, end_date, date_label = parse_date_window(cli_date or env_date or config.get("date_filter", "all"))

    tasks = []
    with ThreadPoolExecutor(max_workers=12) as pool:
        for ch in sources.get("telegram_channels", []):
            tasks.append(pool.submit(parse_telegram_channel, ch.lstrip("@")))
        for feed in sources.get("rss_feeds", []):
            tasks.append(pool.submit(parse_rss_feed, feed))
        tasks.append(pool.submit(parse_misstamchiak))
        all_deals: list[dict] = []
        for fut in as_completed(tasks):
            try:
                all_deals.extend(fut.result())
            except Exception as exc:
                print(f"[WARN] Source fetch error: {exc}")

    picked = filter_and_tag(all_deals, config, seen, start_date, end_date)
    if env_mode == "random" and picked:
        picked = random.sample(picked, min(3, len(picked)))
        date_label = "🎲 Surprise Me!"
    elif env_mode == "clearance":
        date_label = "🛒 Supermarket & Clearance Deals"
    elif env_mode == "weekend":
        date_label = "🎉 Weekend Planner (1-for-1s, Buffets & Bundles)"
    elif env_mode == "watch":
        date_label = f"🔔 Watch Alert: {env_watch or 'Your Keywords'}"
    elif env_mode == "student":
        date_label = "🎓 Student Meal Deals"
    if env_sort == "cheapest" and not env_mode:
        date_label = f"💸 Cheapest First — {date_label}"
    popular_query = " ".join(x for x in [env_cuisine, env_region] if x).strip()
    popular_food = fetch_popular_food_for_region(popular_query, limit=5) if (env_popular and popular_query) else []

    if not picked and not popular_food:
        print("No new matching food deals found.")
        return

    digest = format_digest(picked, date_label, region=popular_query.title(), popular_food=popular_food)

    if dry_run or not token or not chat_id:
        print("--- PREVIEW (set TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID to send) ---")
        print(strip_html(digest))
        return

    send_telegram(token, chat_id, digest)
    print(f"Sent {len(picked)} deals to Telegram.")

    if not is_manual_override:
        updated_seen = (seen_list + [d["id"] for d in picked])[-500:]
        save_json(SEEN_FILE, updated_seen)


if __name__ == "__main__":
    main()
