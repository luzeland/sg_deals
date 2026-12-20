"""Daily Singapore food deals fetcher & Telegram notifier (pure Python stdlib)."""
from __future__ import annotations

import hashlib
import html
import json
import os
import re
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import defaultdict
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


def load_json(path: Path, default):
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def save_json(path: Path, data) -> None:
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def fetch_url(url: str, timeout: int = 15) -> str:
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


def make_id(source: str, title: str, link: str) -> str:
    raw = f"{source}|{link}|{title[:120]}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def dedupe_key(title: str) -> str:
    # Keep alphanumeric words of length >= 3 to match near-duplicate titles across channels
    words = re.findall(r"[a-z0-9]{3,}", title.lower())
    stop = {"the", "and", "for", "with", "from", "this", "that", "your", "new", "deal", "deals", "free", "off", "best", "guide"}
    core = [w for w in words if w not in stop]
    return " ".join(core[:3]) if core else title.lower()[:30]


def parse_target_date(raw_date: str | None):
    if not raw_date or raw_date.lower() == "all":
        return None
    val = raw_date.strip().lower()
    today = datetime.now(SGT).date()
    if val == "today":
        return today
    if val in ("tmr", "tomorrow"):
        return today + timedelta(days=1)
    return datetime.strptime(val, "%Y-%m-%d").date()


def matches_date_filter(deal: dict, target_date) -> bool:
    if target_date is None:
        return True
    posted_dt = deal.get("posted_dt")
    if posted_dt is not None and posted_dt.astimezone(SGT).date() == target_date:
        return True
    # Also check explicit date mentions like "20 Dec", "21 Dec", or "Dec 20"
    day = target_date.day
    mon_short = target_date.strftime("%b").lower()
    body = deal["body"].lower()
    if re.search(rf"\b0?{day}\s+{mon_short}\b|\b{mon_short}\s+0?{day}\b", body):
        return True
    if target_date == datetime.now(SGT).date() and "today" in body:
        return True
    if target_date == datetime.now(SGT).date() + timedelta(days=1) and ("tomorrow" in body or "tmr" in body):
        return True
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


def filter_and_tag(deals: list[dict], config: dict, seen: set[str], target_date) -> list[dict]:
    min_p = float(config.get("min_price", 0))
    max_p = float(config.get("max_price", 999))
    include_unpriced = bool(config.get("include_unpriced", True))
    allowed_groups = set(config.get("group_sizes", ["single", "double", "family"]))
    allowed_times = set(config.get("time_slots", ["breakfast", "lunch", "tea", "dinner", "supper", "all-day"]))
    includes = [k.lower() for k in config.get("keywords_include", [])]
    excludes = [k.lower() for k in config.get("keywords_exclude", [])]
    mrt_filters = [m.lower() for m in config.get("mrt_locations", [])]
    bank_filters = [b.lower() for b in config.get("bank_cards", [])]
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
        if not matches_date_filter(d, target_date):
            continue
        if mrt_filters and not any(m in blob for m in mrt_filters):
            continue

        banks = detect_banks(d["body"])
        if bank_filters and not any(b.lower() in bank_filters for b in banks):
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
        results.append(d)

    if do_rr:
        return round_robin(results, limit)
    return results[:limit]


def format_digest(deals: list[dict], target_date) -> str:
    label = target_date.strftime("%a, %d %b %Y") if target_date else datetime.now(SGT).strftime("%a, %d %b %Y")
    group_icon = {"single": "👤 Single", "double": "👥 1-for-1 / 2 pax", "family": "👨‍👩‍👧 Family"}

    lines = [f"<b>🍽️ SG Food Deals — {label}</b>", f"Found {len(deals)} new deals:\n"]
    for i, d in enumerate(deals, 1):
        price_str = f"💵 ${d['price']:.2f}" if d["price"] is not None else "💵 See link"
        bank_str = f" | 💳 {'/'.join(d['banks'])}" if d.get("banks") else ""
        safe_title = html.escape(d["title"])
        safe_src = html.escape(d["source"])
        safe_link = html.escape(d["link"], quote=True)
        lines.append(
            f"{i}. <a href=\"{safe_link}\">{safe_title}</a>\n"
            f"   {group_icon[d['group']]} | 🕒 {d['slot'].title()} | {price_str}{bank_str} | <i>{safe_src}</i>"
        )
    return "\n\n".join(lines)


def send_telegram(token: str, chat_id: str, message: str) -> None:
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    payload = urllib.parse.urlencode(
        {
            "chat_id": chat_id,
            "text": message,
            "parse_mode": "HTML",
            "disable_web_page_preview": "true",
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

    sources = load_json(SOURCES_FILE, {})
    config = load_json(CONFIG_FILE, {})
    seen_list = load_json(SEEN_FILE, [])
    seen = set(seen_list)

    target_date = parse_target_date(cli_date or config.get("date_filter", "all"))

    all_deals: list[dict] = []
    for ch in sources.get("telegram_channels", []):
        all_deals.extend(parse_telegram_channel(ch.lstrip("@")))
    for feed in sources.get("rss_feeds", []):
        all_deals.extend(parse_rss_feed(feed))

    picked = filter_and_tag(all_deals, config, seen, target_date)
    if not picked:
        print("No new matching food deals found.")
        return

    digest = format_digest(picked, target_date)
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.environ.get("TELEGRAM_CHAT_ID", "").strip()

    if dry_run or not token or not chat_id:
        print("--- PREVIEW (set TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID to send) ---")
        print(strip_html(digest))
        return

    send_telegram(token, chat_id, digest)
    print(f"Sent {len(picked)} deals to Telegram.")

    updated_seen = (seen_list + [d["id"] for d in picked])[-500:]
    save_json(SEEN_FILE, updated_seen)


if __name__ == "__main__":
    main()
