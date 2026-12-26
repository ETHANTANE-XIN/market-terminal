#!/usr/bin/env python3
"""Fetch free public market data into data.json for the Market Terminal.

Standard library only — no pip installs, no API keys.
Manual runs refresh every section. Pass --scheduled to reuse recent sections.
Each source runs in its own try/except. If a source fails, the previous
data for that section (from the existing data.json) is kept and the error
is recorded in meta.sources. Nothing is ever fabricated: a section is
either real fetched data, previous real data, or empty with an error note.
"""
import argparse
import json
import math
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_PATH = os.path.join(ROOT, "data.json")

UA_BROWSER = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")
HEADERS_PLAIN = {"User-Agent": "Mozilla/5.0", "Accept": "application/json"}
HEADERS_BROWSER = {"User-Agent": UA_BROWSER, "Accept": "*/*"}
HEADERS_CBOE = dict(HEADERS_BROWSER, Referer="https://www.cboe.com/")


def fetch(url, headers=HEADERS_PLAIN, timeout=30):
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def fetch_json(url, headers=HEADERS_PLAIN, timeout=30):
    return json.loads(fetch(url, headers, timeout).decode("utf-8", "ignore"))


def num(v, default=None):
    try:
        if v is None or v == "":
            return default
        n = float(v)
        return n if math.isfinite(n) else default
    except (TypeError, ValueError):
        return default


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def section_result(value, detail, errors, kept=()):
    """Report partial refreshes separately from complete source failures."""
    status = "ok"
    if errors:
        status = "partial"
        detail += "; failed: " + "; ".join(errors)
    if kept:
        status = "partial (kept previous data)"
        detail += "; kept previous: " + ", ".join(kept)
    return value, detail, status


# ---------------------------------------------------------------- quotes
QUOTE_SYMBOLS = [
    ("GC=F", "Gold futures"), ("SI=F", "Silver futures"),
    ("CL=F", "WTI crude futures"), ("^GSPC", "S&P 500"),
    ("^IXIC", "Nasdaq Composite"), ("^DJI", "Dow Jones"),
    ("^STI", "STI (Singapore)"), ("SPY", "SPY (S&P 500 ETF)"),
    ("QQQ", "QQQ (Nasdaq-100 ETF)"), ("IWM", "IWM (Russell 2000 ETF)"),
    ("GLD", "GLD (gold proxy)"),
    ("NVDA", "NVIDIA"), ("AAPL", "Apple"), ("TSLA", "Tesla"),
    ("EURUSD=X", "EUR/USD"), ("GBPUSD=X", "GBP/USD"),
    ("USDJPY=X", "USD/JPY"), ("USDSGD=X", "USD/SGD"),
    ("AUDUSD=X", "AUD/USD"), ("DX-Y.NYB", "US Dollar Index"),
    ("BTC-USD", "Bitcoin"), ("ETH-USD", "Ethereum"),
    ("^VIX", "VIX"), ("^TNX", "US 10Y yield"),
]


def _year_before(day):
    """Calendar anniversary, clamping February 29 to February 28."""
    try:
        return day.replace(year=day.year - 1)
    except ValueError:
        return day.replace(year=day.year - 1, day=28)


def _session_day(zone):
    """Convert each UTC instant to its exchange date, including DST."""
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
    try:
        tz = ZoneInfo(zone)
    except ZoneInfoNotFoundError:
        # Windows may have no IANA database. Current rules for the exchanges
        # in QUOTE_SYMBOLS cover the rolling year without requiring tzdata.
        if zone in ("UTC", "Asia/Singapore"):
            tz = timezone(timedelta(hours=8 if zone == "Asia/Singapore" else 0))
        elif zone in ("Europe/London", "America/New_York", "America/Chicago"):
            def local_date(stamp):
                t = datetime.fromtimestamp(stamp, timezone.utc)
                def sunday(month, day, hour):
                    end = datetime(t.year, month, day, hour, tzinfo=timezone.utc)
                    return end - timedelta(days=(end.weekday() + 1) % 7)
                if zone == "Europe/London":
                    offset = 0
                    start, end = sunday(3, 31, 1), sunday(10, 31, 1)
                else:
                    offset = -5 if zone == "America/New_York" else -6
                    start, end = sunday(3, 14, 2 - offset), sunday(11, 7, 1 - offset)
                return (t + timedelta(hours=offset + int(start <= t < end))).date()
            return local_date
        else:
            raise
    return lambda stamp: datetime.fromtimestamp(stamp, tz).date()


def _daily_prices(result, symbol, session_day):
    stamps = result.get("timestamp") or []
    closes = result["indicators"]["quote"][0].get("close") or []
    days = [session_day(t) for t in stamps]
    prices = {day: round(price, 4) for day, close in zip(days, closes)
              if (price := num(close)) is not None}
    if not prices:
        raise RuntimeError("no usable price history")
    gaps = []
    if symbol in ("BTC-USD", "ETH-USD"):
        # These trade daily, including holidays. Never fill an absent close
        # with the last trade from another venue or an incomplete hourly bar.
        start, end = min(days), max(days)
        latest = result.get("meta", {}).get("regularMarketTime")
        if latest:
            end = max(end, session_day(latest))
        if (end - start).days > 370:
            raise RuntimeError("invalid daily history span")
        for i in range((end - start).days + 1):
            day = start + timedelta(days=i)
            if day not in prices:
                gaps.append(day.isoformat())
    return [[d.isoformat(), prices[d]] for d in sorted(prices)], gaps


def _apply_vix_history(quote, session):
    """Use official session closes, keeping the separately timed quote."""
    official = fetch_vix_history()
    if len(official) < 2:
        raise ValueError("insufficient official history")
    last, close = official[-1]
    if last < quote["history"][-1][0] and len(quote["history"]) > 1:
        # An intraday Yahoo observation may be one session ahead of Cboe.
        if last < quote["history"][-2][0]:
            raise ValueError("official history is behind the previous session")
    start = _year_before(datetime.fromisoformat(last).date()).isoformat()
    quote["history"] = [point for point in official if point[0] >= start]
    quote["history_source"] = "Cboe"
    # Yahoo can report a zero change on the holiday after a real move.
    # Only replace its percentage if this is the same closing observation.
    if session == last and abs(quote["price"] - close) < 0.005 and official[-2][1] > 0:
        quote["change_pct"] = round((close / official[-2][1] - 1) * 100, 2)
        quote["change_source"] = "Cboe"


def _coinbase_history(symbol, today, previous=None):
    """Return one complete calendar year of closed UTC sessions from one venue."""
    first = _year_before(today - timedelta(days=1))
    days = [(first + timedelta(days=i)).isoformat() for i in range((today - first).days)]
    # A scheduled run only needs new daily candles after the UTC rollover.
    if previous and previous.get("history_source") == "Coinbase":
        old = previous.get("history") or []
        if len(old) == len(days) and all(
                d == day and num(price, 0) > 0 for (d, price), day in zip(old, days)):
            return old

    closes = {}
    # Coinbase limits one request to 300 buckets. The endpoint may return
    # boundary rows twice and include the current, still-forming candle.
    start = first
    while start < today:
        end = min(start + timedelta(days=200), today)
        query = urllib.parse.urlencode({"granularity": 86400,
                                        "start": f"{start}T00:00:00Z",
                                        "end": f"{end}T00:00:00Z"})
        rows = fetch_json(f"https://api.exchange.coinbase.com/products/{symbol}/candles?{query}",
                          timeout=12)
        for row in rows:
            stamp = row[0]
            if not isinstance(stamp, int) or stamp % 86400:
                raise ValueError("invalid daily timestamp")
            day = datetime.fromtimestamp(stamp, timezone.utc).date()
            if not start <= day < end:
                continue
            low, high, opening, close = map(num, row[1:5])
            if (None in (low, high, opening, close) or not 0 < low <= close <= high
                    or not low <= opening <= high):
                raise ValueError("invalid daily prices")
            key = day.isoformat()
            if key in closes and closes[key] != close:
                raise ValueError("conflicting daily closes")
            closes[key] = close
        start = end
    if len(closes) != len(days):
        raise ValueError("incomplete daily history")
    return [[day, closes[day]] for day in days]


def fetch_quotes(previous=None):
    quotes = []
    errors = []
    cached = {q["symbol"]: q for q in previous or []}
    kept = []
    today = datetime.now(timezone.utc).date()
    for symbol, label in QUOTE_SYMBOLS:
        url = ("https://query1.finance.yahoo.com/v8/finance/chart/"
               + urllib.parse.quote(symbol) + "?range=1y&interval=1d")
        try:
            data = fetch_json(url, HEADERS_BROWSER)
            result = data["chart"]["result"][0]
            meta = result["meta"]
            if meta.get("symbol", symbol) != symbol:
                # Yahoo may canonicalize USD/JPY and USD/SGD to JPY=X or
                # SGD=X. Confirm the pair direction before accepting either.
                if not (symbol in ("USDJPY=X", "USDSGD=X")
                        and meta["symbol"] == symbol[3:]
                        and meta.get("currency") == symbol[3:6]
                        and meta.get("shortName") == label):
                    raise ValueError("unexpected quote symbol")
            zone = meta.get("exchangeTimezoneName") or (
                "Europe/London" if symbol.endswith("=X") else "UTC")
            session_day = _session_day(zone)
            history, gaps = _daily_prices(result, symbol, session_day)
            price = num(meta.get("regularMarketPrice"))
            if price is None:
                raise RuntimeError("no price")
            # A daily bar can lag the quote or refer to a different session.
            # chartPreviousClose refers to the start of the one-year window.
            change_pct = num(meta.get("regularMarketChangePercent"))
            prev = num(meta.get("previousClose"))
            if change_pct is None and prev:
                change_pct = (price / prev - 1) * 100
            if change_pct is not None:
                change_pct = round(change_pct, 2)
            as_of = None
            if meta.get("regularMarketTime"):
                as_of = datetime.fromtimestamp(
                    meta["regularMarketTime"], timezone.utc).strftime(
                        "%Y-%m-%dT%H:%M:%SZ")
            quote = {
                "symbol": symbol, "label": label, "price": price,
                "change_pct": change_pct,
                "currency": meta.get("currency", ""),
                "as_of": as_of, "history": history,
                "history_source": "Yahoo Finance", "history_gaps": gaps,
            }
            if symbol == "^VIX":
                try:
                    session = session_day(meta["regularMarketTime"]).isoformat() if as_of else None
                    _apply_vix_history(quote, session)
                except Exception as exc:
                    errors.append(f"Cboe VIX history: {exc}")
            elif symbol in ("BTC-USD", "ETH-USD"):
                try:
                    daily = _coinbase_history(symbol, today, cached.get(symbol))
                    quote.update(history=daily, history_source="Coinbase", history_gaps=[])
                except Exception as exc:
                    # Keep the Yahoo series as supplied, with any
                    # gaps identified. Never splice prices between venues.
                    errors.append(f"Coinbase {symbol} history: {exc}")
            quotes.append(quote)
        except Exception as exc:  # keep going; other symbols may succeed
            errors.append(f"{symbol}: {exc}")
            if symbol in cached:
                quotes.append({**cached[symbol], "cached": True})
                kept.append(symbol)
        time.sleep(0.15)
    fresh = len(quotes) - len(kept)
    if not fresh:
        raise RuntimeError("all quote symbols failed: " + "; ".join(errors[:3]))
    detail = f"{fresh} symbols from Yahoo Finance chart API"
    if any(q.get("history_source") == "Cboe" for q in quotes):
        detail += " with Cboe VIX closes"
    if any(q.get("history_source") == "Coinbase" for q in quotes):
        detail += " and Coinbase daily crypto closes"
    missing = [q["symbol"] for q in quotes if q.get("history_gaps")]
    if missing:
        detail += ". Missing daily closes for " + ", ".join(missing)
        if not errors:
            return quotes, detail, "partial"
    return section_result(quotes, detail, errors, kept)


# ---------------------------------------------------------------- news
NEWS_FEEDS = [
    ("MarketWatch", "https://feeds.marketwatch.com/marketwatch/topstories/"),
    ("CNBC", "https://www.cnbc.com/id/100003114/device/rss/rss.html"),
    ("Investing.com", "https://www.investing.com/rss/news_25.rss"),
    ("Investing.com FX", "https://www.investing.com/rss/news_1.rss"),
]
CATEGORY_RULES = [
    ("Markets", r"(?:stocks|shares) (?:higher|lower) at close of trade|stock markets?"),
    ("Commodities", r"gold|silver|oil|crude|opec|copper|diamonds?|commodit(?:y|ies)"),
    ("Macro", r"fed|federal reserve|inflation|cpi|gdp|jobs|payrolls?|trade balance|"
              r"interest rates?|central banks?|ecb|treasur(?:y|ies)|yields?"),
    ("Companies", r"earnings|shares|company|apple|nvidia|tesla|microsoft|"
                  r"amazon|alphabet|meta|profits?|revenues?|openai|merchants bank|kkr"),
    ("Personal finance", r"retirement|life savings|rent-free|rental income|"
                         r"529 plan|family member|insurance gap"),
    ("Markets", r"markets?|stocks?|currenc(?:y|ies)|forex|dollar|yuan|sterling|"
                r"loonie|crypto|ipos?|risk|kospi|nikkei|bonds?"),
]


def categorise(title):
    low = title.lower()
    for name, pattern in CATEGORY_RULES:
        if re.search(r"\b(?:" + pattern + r")\b", low):
            return name
    return "Other"


def headline_time(item):
    """Sort zoned dates in UTC and zone-less entries by their supplied clock."""
    stamp = item.get("published", "")
    try:
        dt = parsedate_to_datetime(stamp)
    except (ValueError, TypeError, OverflowError):
        try:
            dt = datetime.fromisoformat(stamp)
        except (ValueError, TypeError):
            return datetime.min
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def fetch_news(previous=None):
    items = []
    errors = []
    kept = []
    cached = []
    for source, url in NEWS_FEEDS:
        try:
            raw = fetch(url, HEADERS_BROWSER)
            root = ET.fromstring(raw)
            stories = []
            for item in root.iter("item"):
                title = (item.findtext("title") or "").strip()
                link = (item.findtext("link") or "").strip()
                try:
                    url = urllib.parse.urlsplit(link)
                except ValueError:
                    continue
                if (not title or url.scheme not in ("https", "http") or
                        not url.hostname or url.username is not None):
                    continue
                stories.append({
                    "title": title, "link": link, "source": source,
                    "published": (item.findtext("pubDate") or "").strip(),
                    "category": categorise(title),
                })
            if not stories:
                raise RuntimeError("no usable stories")
            items.extend(sorted(stories, key=headline_time, reverse=True)[:15])
        except Exception as exc:
            errors.append(f"{source}: {exc}")
            prior = [dict(n, cached=True, category=categorise(n["title"]))
                     for n in previous or [] if n.get("source") == source]
            if prior:
                cached.extend(prior[:15])
                kept.append(source)
    if not items:
        raise RuntimeError("all RSS feeds failed: " + "; ".join(errors))
    # Fresh headlines always take priority over a failed feed's cached copy.
    headlines = []
    seen, links = set(), set()
    for story in sorted(items, key=headline_time, reverse=True) + cached:
        title = story["title"].casefold()
        link = story.get("link", "").split("#", 1)[0]
        if title not in seen and (not link or link not in links):
            seen.add(title)
            links.add(link)
            headlines.append(story)
    headlines = headlines[:60]
    return section_result(headlines, f"{len(headlines)} headlines from RSS", errors, kept)


# ---------------------------------------------------------------- sentiment
def future_time(value, now):
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")) > now
    except (AttributeError, TypeError, ValueError):
        return False


def market_array(value):
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return []
    return value if isinstance(value, list) else []


def market_flags(volume, bid, ask):
    # Display the exact thresholds as screening rules, never directional signals.
    flags = []
    if volume is None:
        flags.append("Volume unavailable")
    elif volume < 10:
        flags.append("24h volume below 10")
    if bid is None or ask is None or not 0 < bid < ask < 1:
        flags.append("No two-sided quote")
    elif round(ask - bid, 6) >= 0.1:
        flags.append("Spread ≥ 10¢")
    return flags


def fetch_polymarket():
    url = ("https://gamma-api.polymarket.com/events?limit=40&active=true"
           "&closed=false&order=volume24hr&ascending=false")
    events = fetch_json(url)
    now = datetime.now(timezone.utc)
    out, seen = [], set()
    for ev in events:
        if (not ev.get("slug") or not ev.get("title") or ev.get("closed")
                or ev.get("archived") or ev.get("active") is not True):
            continue
        candidates = []
        for m in ev.get("markets") or []:
            # An open event may contain already settled markets with identical questions.
            contract_id = str(m.get("id") or "")
            if (not contract_id or contract_id in seen or not m.get("slug")
                    or not m.get("question") or m.get("active") is not True
                    or m.get("acceptingOrders") is not True or m.get("closed") is not False
                    or m.get("archived") or m.get("umaResolutionStatus") in ("resolved", "disputed", "proposed")
                    or not future_time(m.get("endDate"), now)):
                continue
            names = market_array(m.get("outcomes"))
            prices = [num(s) for s in market_array(m.get("outcomePrices"))]
            if (len(names) != 2 or len(prices) != 2 or not all(isinstance(s, str) and s.strip() for s in names)
                    or any(p is None or not 0 < p < 1 for p in prices)
                    or abs(sum(prices) - 1) > 0.001):
                continue
            vol = num(m.get("volume24hr"))
            if vol is None or vol < 0:
                continue
            bid, ask = num(m.get("bestBid")), num(m.get("bestAsk"))
            if bid is None or ask is None or not 0 < bid < ask < 1:
                continue
            candidates.append({
                "title": ev["title"], "market": m["question"], "market_id": contract_id,
                "outcome": names[0], "outcome_price": prices[0],
                "probability_pct": round(prices[0] * 100, 4),
                "volume_24h": vol, "event_volume_24h": num(ev.get("volume24hr")),
                "bid": bid, "ask": ask, "flags": market_flags(vol, bid, ask),
                "end_date": m["endDate"], "provider_updated": m.get("updatedAt"),
                "url": "https://polymarket.com/event/" + ev["slug"] + "/" + m["slug"],
            })
        if candidates:
            selected = max(candidates, key=lambda item: item["volume_24h"])
            out.append(selected)
            seen.add(selected["market_id"])
        if len(out) >= 12:
            break
    if not out:
        raise RuntimeError("Polymarket returned no qualifying open contracts")
    return out, f"{len(out)} Polymarket events with eligible contracts (Gamma API)"


KALSHI_SERIES = ["KXFED", "KXCPI", "KXRECSSNBER", "KXBTC", "KXINX",
                 "KXNASDAQ100", "KXWTI", "KXGOLDW"]


def kalshi_contracts(series):
    markets, cursors = {}, set()
    cursor = ""
    while True:
        params = {"limit": 1000, "status": "open", "series_ticker": series}
        if cursor:
            params["cursor"] = cursor
        payload = fetch_json("https://api.elections.kalshi.com/trade-api/v2/markets?"
                             + urllib.parse.urlencode(params))
        if not isinstance(payload.get("markets"), list):
            raise ValueError("missing markets")
        for item in payload["markets"]:
            ticker = item.get("ticker")
            if ticker and ticker.startswith(series + "-"):
                markets[ticker] = item
        cursor = payload.get("cursor")
        if not cursor:
            return markets.values()
        if cursor in cursors or len(cursors) >= 49:
            raise ValueError("incomplete pagination")
        cursors.add(cursor)


def fetch_kalshi():
    out, failures = [], []
    examined = 0
    for series in KALSHI_SERIES:
        try:
            markets = kalshi_contracts(series)
            examined += len(markets)
            now = datetime.now(timezone.utc)
            usable = []
            for m in markets:
                bid, ask = num(m.get("yes_bid_dollars")), num(m.get("yes_ask_dollars"))
                vol = num(m.get("volume_24h_fp"))
                if (m.get("status") != "active" or m.get("result") or not m.get("title")
                        or not future_time(m.get("close_time"), now)
                        or bid is None or ask is None or not 0 < bid < ask < 1
                        or num(m.get("yes_bid_size_fp"), 0) <= 0
                        or num(m.get("yes_ask_size_fp"), 0) <= 0
                        or vol is None or vol < 0):
                    continue
                usable.append({
                    "series": series, "ticker": m["ticker"], "title": m["title"],
                    "subtitle": m.get("yes_sub_title") or m.get("subtitle", ""),
                    "probability_pct": round((bid + ask) * 50, 4),
                    "yes_bid": bid, "yes_ask": ask, "volume_24h": vol,
                    "flags": market_flags(vol, bid, ask), "close_time": m["close_time"],
                    "url": "https://kalshi.com/markets/" + series.lower(),
                })
            out.extend(sorted(usable, key=lambda m: -m["volume_24h"])[:3])
        except Exception as exc:
            failures.append(f"{series}: {exc}")
        time.sleep(0.15)
    if not out:
        raise RuntimeError("No qualifying Kalshi markets. " + ", ".join(failures))
    detail = f"{len(out)} Kalshi contracts displayed from {examined} scanned"
    if failures:
        detail += " (failed series: " + ", ".join(failures) + ")"
    return out, detail


# X/Twitter has no free official API. Unofficial route that works
# unauthenticated from a plain script: Nitter RSS mirrors of public
# accounts (tested live 2026-12-17: xcopy.uk and ruf.st returned real
# RSS; most other instances returned 403/429/451 bot walls). Instances
# can disappear or start blocking datacenter IPs, so we try two mirrors
# per account and keep the last good posts if both fail. Posts are shown
# as-is — no invented sentiment score.
X_INSTANCES = ["https://xcopy.uk", "https://ruf.st"]
X_ACCOUNTS = [
    ("DeItaone", "Walter Bloomberg"),
    ("LiveSquawk", "LiveSquawk"),
    ("FxStreetNews", "FXStreet News"),
    ("KitcoNewsNOW", "Kitco News (gold)"),
    ("Reuters", "Reuters"),
    ("unusual_whales", "Unusual Whales"),
]


def fetch_x_posts():
    posts = []
    errors = []
    for handle, label in X_ACCOUNTS:
        got = None
        for base in X_INSTANCES:
            try:
                raw = fetch(f"{base}/{handle}/rss", HEADERS_BROWSER, timeout=25)
                root = ET.fromstring(raw)
                items = []
                for item in root.iter("item"):
                    title = (item.findtext("title") or "").strip()
                    link = (item.findtext("link") or "").strip()
                    if not title or title.startswith(("R to @", "RT by")):
                        continue
                    m = re.search(r"/status/(\d+)", link)
                    if m:
                        link = f"https://x.com/{handle}/status/{m.group(1)}"
                    published = (item.findtext("pubDate") or "").strip()
                    try:
                        iso = parsedate_to_datetime(published).astimezone(
                            timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
                    except Exception:
                        iso = ""
                    items.append({
                        "account": handle, "label": label, "text": title,
                        "link": link, "published": iso,
                    })
                    if len(items) >= 3:
                        break
                if items:
                    got = items
                    break
                errors.append(f"{handle}@{base}: empty feed")
            except Exception as exc:
                errors.append(f"{handle}@{base}: {exc}")
            time.sleep(0.3)
        if got:
            posts.extend(got)
        time.sleep(0.3)
    if not posts:
        raise RuntimeError("X mirrors returned nothing: " + "; ".join(errors[:4]))
    posts.sort(key=lambda p: p["published"], reverse=True)
    detail = f"{len(posts)} X posts via unofficial Nitter RSS mirrors"
    if errors:
        detail += f" ({len(errors)} mirror attempts failed)"
    return posts, detail


def fetch_sentiment(previous=None):
    previous = previous or {}
    result = {"polymarket": [], "kalshi": [],
              "x": {"status": "unavailable", "posts": []}}
    details = []
    errors = []
    kept = []
    for key, fn in (("polymarket", fetch_polymarket), ("kalshi", fetch_kalshi)):
        try:
            result[key], detail = fn()
            details.append(detail)
            if 'failed series:' in detail:
                errors.append('Kalshi series unavailable')
        except Exception as exc:
            errors.append(f"{key}: {exc}")
            if previous.get(key):
                result[key] = [dict(row, cached=True) for row in previous[key]
                               if future_time(row.get("close_time") or row.get("end_date"), datetime.now(timezone.utc))
                               and (row.get("ticker") or row.get("market_id"))]
                if result[key]:
                    kept.append(key)
    try:
        posts, detail = fetch_x_posts()
        result["x"] = {"status": "ok", "posts": posts}
        details.append(detail)
    except Exception as exc:
        errors.append(f"x: {exc}")
        prev_posts = (previous.get("x") or {}).get("posts") or []
        if prev_posts:
            result["x"] = {"status": "stale (kept previous posts)",
                           "posts": prev_posts}
            kept.append("x")
    if not details:
        raise RuntimeError("; ".join(errors))
    return section_result(result, "; ".join(details), errors, kept)


# ---------------------------------------------------------------- COT
COT_MARKETS = [
    ("Gold", "Metals & Energy", "088691"),
    ("Silver", "Metals & Energy", "084691"),
    ("Copper", "Metals & Energy", "085692"),
    ("WTI Crude", "Metals & Energy", "067651"),
    ("NYMEX Natural Gas", "Metals & Energy", "023651"),
    ("S&P 500 E-mini", "Indices", "13874A"),
    ("Nasdaq-100 E-mini", "Indices", "209742"),
    ("Dow E-mini", "Indices", "124603"),
    ("Russell 2000 E-mini", "Indices", "239742"),
    ("Euro FX", "FX", "099741"),
    ("British Pound", "FX", "096742"),
    ("Japanese Yen", "FX", "097741"),
    ("Australian Dollar", "FX", "232741"),
    ("Canadian Dollar", "FX", "090741"),
    ("Swiss Franc", "FX", "092741"),
    ("US Dollar Index", "FX", "098662"),
    ("CME Bitcoin", "Crypto", "133741"),
    ("CME Ether", "Crypto", "146021"),
    ("10Y T-Note", "Rates", "043602"),
    ("US Treasury Bond", "Rates", "020601"),
    ("2Y T-Note", "Rates", "042601"),
    ("Corn", "Agriculture", "002602"),
    ("Chicago SRW Wheat", "Agriculture", "001602"),
    ("Soybeans", "Agriculture", "005602"),
]


def _contracts(row, field):
    count = num(row.get(field))
    return int(count) if count is not None and count >= 0 and count.is_integer() else None


def _position_net(row, category):
    long = _contracts(row, f"{category}_positions_long_all")
    short = _contracts(row, f"{category}_positions_short_all")
    return long - short if long is not None and short is not None else None


def _cot_market(name, group, code, rows):
    if not rows:
        raise ValueError("no reports")
    reports = {}
    for row in rows:
        if row.get("cftc_contract_market_code", code) != code:
            raise ValueError("unexpected CFTC contract code")
        day = datetime.fromisoformat(row["report_date_as_yyyy_mm_dd"]).date()
        if day in reports:
            raise ValueError("duplicate report date")
        # In the Legacy report, spreading contributes equally to both sides.
        # The field spelling below follows CFTC's public API.
        spread = _contracts(row, "noncomm_postions_spread_all")
        interest = _contracts(row, "open_interest_all")
        if spread is not None and interest is not None:
            for side in ("long", "short"):
                counts = [_contracts(row, f"{group}_positions_{side}_all")
                          for group in ("noncomm", "comm", "nonrept")]
                if None not in counts and spread + sum(counts) != interest:
                    raise ValueError(f"{day} {side} positions do not reconcile to open interest")
        reports[day] = row

    dates = sorted(reports)
    as_of = dates[-1]
    latest = reports[as_of]
    start = _year_before(as_of)
    previous = dates[-2] if len(dates) > 1 else None
    week_ago = as_of - timedelta(days=7)
    nets = {d: _position_net(reports[d], "noncomm") for d in dates if d >= start}
    spec_net = nets[as_of]
    comm_net = _position_net(latest, "comm")
    small_net = _position_net(latest, "nonrept")
    oi = _contracts(latest, "open_interest_all")

    def change_since(day):
        if spec_net is not None and nets.get(day) is not None:
            return spec_net - nets[day]
        return None

    # Report spacing can vary. Include the calendar anniversary when present
    # and retain a pre-window observation only to verify coverage.
    history = [[d.isoformat(), n] for d, n in nets.items() if n is not None]
    complete = dates[0] <= start and len(history) == len(nets)
    index = None
    if complete:
        low, high = min(nets.values()), max(nets.values())
        if high != low:
            index = 100 * (spec_net - low) / (high - low)
    return {
        "name": name, "group": group, "contract_code": code,
        "contract_market": latest.get("market_and_exchange_names"),
        "report_date": as_of.isoformat(),
        "previous_report_date": previous.isoformat() if previous else None,
        "week_ago_date": week_ago.isoformat() if week_ago in reports else None,
        "open_interest": oi, "spec_net": spec_net,
        "spec_net_pct_oi": round(100 * spec_net / oi, 1) if oi and spec_net is not None else None,
        "spec_change_since_prior": change_since(previous),
        "spec_change_wow": change_since(week_ago),
        "comm_net": comm_net, "small_net": small_net, "cot_index": index,
        "history": history, "history_complete": complete,
    }


def fetch_cot(previous=None):
    out = []
    errors = []
    cached = {row["contract_code"]: row for row in previous or [] if row.get("contract_code")}
    kept = []
    # Fetch the markets together so they share a release cutoff. The extra
    # rows cover changes to release spacing and the pre-window observation.
    codes = ",".join(f"'{code}'" for _, _, code in COT_MARKETS)
    query = urllib.parse.urlencode({
        "$limit": 120 * len(COT_MARKETS),
        "$select": ("cftc_contract_market_code,market_and_exchange_names,"
                    "report_date_as_yyyy_mm_dd,open_interest_all,"
                    "noncomm_positions_long_all,noncomm_positions_short_all,"
                    "noncomm_postions_spread_all,"
                    "comm_positions_long_all,comm_positions_short_all,"
                    "nonrept_positions_long_all,nonrept_positions_short_all"),
        "$order": "report_date_as_yyyy_mm_dd DESC",
        "$where": f"cftc_contract_market_code in ({codes})",
    })
    rows = fetch_json("https://publicreporting.cftc.gov/resource/6dca-aqww.json?" + query)
    by_code = {}
    for row in rows:
        by_code.setdefault(row["cftc_contract_market_code"], []).append(row)
    for name, group, code in COT_MARKETS:
        try:
            market = _cot_market(name, group, code, by_code.get(code))
            if not market["history_complete"] or any(
                    market[field] is None for field in ("comm_net", "small_net", "open_interest")):
                errors.append(f"{name}: incomplete CFTC data")
            out.append(market)
        except Exception as exc:
            errors.append(f"{name}: {exc}")
            if code in cached:
                out.append({**cached[code], "cached": True})
                kept.append(name)
    fresh = len(out) - len(kept)
    if not fresh:
        raise RuntimeError("CFTC returned nothing: " + "; ".join(errors[:3]))
    detail = f"{fresh} COT markets (CFTC Legacy Futures Only)"
    return section_result(out, detail, errors, kept)


# ---------------------------------------------------------------- options
OPTION_TICKERS = [
    ("SPY", "SPY — S&P 500 ETF"), ("GLD", "GLD — gold proxy"),
    ("QQQ", "QQQ — Nasdaq-100 ETF"), ("IWM", "IWM — Russell 2000 ETF"),
    ("_SPX", "SPX — S&P 500 index"), ("NVDA", "NVDA — NVIDIA"),
    ("AAPL", "AAPL — Apple"), ("TSLA", "TSLA — Tesla"),
]
OPT_RE = re.compile(r"^(.+?)(\d{6})([CP])(\d{8})$")
PCR_KEYS = {
    "TOTAL PUT/CALL RATIO": "total",
    "INDEX PUT/CALL RATIO": "index",
    "EXCHANGE TRADED PRODUCTS PUT/CALL RATIO": "etp",
    "EQUITY PUT/CALL RATIO": "equity",
    "CBOE VOLATILITY INDEX (VIX) PUT/CALL RATIO": "vix",
    "SPX + SPXW + SPXO PUT/CALL RATIO": "spx",
}


def fetch_pcr_history(days=15):
    history = []
    day = datetime.now(timezone.utc).date()
    tried = 0
    while len(history) < days and tried < 30:
        tried += 1
        if day.weekday() < 5:
            url = ("https://cdn.cboe.com/data/us/options/market_statistics/"
                   f"daily/{day.isoformat()}_daily_options")
            try:
                data = fetch_json(url, HEADERS_CBOE)
                ratios = {}
                for entry in data.get("ratios", []):
                    key = PCR_KEYS.get(entry.get("name", ""))
                    value = num(entry.get("value"))
                    if key and value is not None and value >= 0:
                        ratios[key] = value
                if "total" in ratios:
                    history.append(dict(date=day.isoformat(), **ratios))
            except Exception:
                pass  # holiday / not published yet — try the day before
        day -= timedelta(days=1)
    history.reverse()
    return history


_VIX_CACHE = {}


def _index_history(symbol):
    """Read Cboe's daily files. VIX is OHLC, SKEW and VVIX are close only."""
    url = f"https://cdn.cboe.com/api/global/us_indices/daily_prices/{symbol}_History.csv"
    lines = fetch(url, HEADERS_CBOE).decode("utf-8-sig").strip().splitlines()
    columns = lines[0].upper().split(",")
    column = columns.index("CLOSE" if symbol == "VIX" else symbol)
    closes = {}
    for line in lines[1:]:
        parts = line.split(",")
        value = num(parts[column]) if len(parts) > column else None
        if value is not None and value > 0:
            session = datetime.strptime(parts[0], "%m/%d/%Y").date().isoformat()
            closes[session] = value
    if not closes:
        raise ValueError(f"empty {symbol} history")
    return [[day, closes[day]] for day in sorted(closes)]


def fetch_vix_history():
    """Share the complete ascending ISO-date series with the quote fetcher."""
    if (_VIX_CACHE.get("provider") is not fetch or
            time.monotonic() - _VIX_CACHE["checked"] > 60):
        rows = _index_history("VIX")
        _VIX_CACHE.update(provider=fetch, checked=time.monotonic(), rows=rows)
    return _VIX_CACHE["rows"]


def _cboe_time(data):
    # Cboe reports the last trade in exchange time. The outer JSON timestamp
    # can advance for days while the market is closed.
    try:
        return datetime.fromisoformat(data.get("last_trade_time")).isoformat()
    except (TypeError, ValueError):
        return None


def fetch_index_quote(symbol):
    url = f"https://cdn.cboe.com/api/global/delayed_quotes/quotes/{symbol}.json"
    d = fetch_json(url, HEADERS_CBOE).get("data", {})
    return {"price": num(d.get("current_price")), "as_of": _cboe_time(d),
            "prev_close": None, "change_pct": None}


def _index_change(quote, history):
    """Use the published close strictly before the observed session."""
    stamp = (quote.get("as_of") or "")[:10]
    if not stamp:
        return
    day, close = history[-1]
    if day >= stamp:
        # Once the daily file has that session, use its official close.
        quote.update(price=close, as_of=day)
        stamp = day
    previous = next((v for d, v in reversed(history) if d < stamp), None)
    if previous:
        quote.update(prev_close=previous,
                     change_pct=round((quote["price"] / previous - 1) * 100, 4))


# Scheduled early closes in Cboe's 2026 and 2027 U.S. options calendars.
# https://www.cboe.com/about/hours/us-options/
# https://www.cboe.com/tradable-products/sp-500/spx-options/spx-specifications
# These cutoffs estimate settlement eligibility only. Individual series can
# stop trading earlier or continue trading beyond the underlying market close.
_CBOE_EARLY_CLOSES = {
    2026: {(11, 27), (12, 24)},
    2027: {(11, 26)},
}


def _exchange_now():
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

    now = datetime.now(timezone.utc)
    try:
        return now.astimezone(ZoneInfo("America/New_York"))
    except ZoneInfoNotFoundError:
        # Windows without an IANA time-zone database. US DST since 2007
        # starts on March's second Sunday and ends on November's first.
        march = datetime(now.year, 3, 8, 7, tzinfo=timezone.utc)
        nov = datetime(now.year, 11, 1, 6, tzinfo=timezone.utc)
        start = march + timedelta(days=(6 - march.weekday()) % 7)
        end = nov + timedelta(days=(6 - nov.weekday()) % 7)
        offset = -4 if start <= now < end else -5
        return now.astimezone(timezone(timedelta(hours=offset)))


def _contract_total(rows, side, field):
    values = [r[field] for r in rows if r["type"] == side]
    if not values or None in values:
        return None
    return int(sum(values))


def _expiry_stats(chain, spot):
    strikes = sorted({r["strike"] for r in chain})
    atm = min(strikes, key=lambda k: abs(k - spot))
    sides = {r["type"]: r for r in chain if r["strike"] == atm}
    mids = [(r["bid"] + r["ask"]) / 2 for r in sides.values()
            if r["bid"] is not None and r["ask"] is not None
            and 0 < r["bid"] <= r["ask"]]
    result = {"expiry": chain[0]["expiry"], "root": chain[0]["root"],
              "atm_strike": atm, "max_pain": None,
              "expected_move": round(sum(mids), 4) if len(mids) == 2 else None}
    for side, name in (("C", "call"), ("P", "put")):
        for field in ("oi", "volume"):
            result[f"{name}_{field}"] = _contract_total(chain, side, field)

    # The payout slope starts at minus put OI and increases by all OI
    # at each strike. A flat minimum can span multiple strikes.
    calls, puts = result["call_oi"], result["put_oi"]
    if calls is not None and puts is not None and calls + puts:
        weights = Counter()
        for r in chain:
            weights[r["strike"]] += r["oi"]
        slope = -puts
        for strike in strikes:
            slope += weights[strike]
            if slope >= 0:
                if result["max_pain"] is None:
                    result["max_pain"] = strike
                elif result["max_pain"] != strike:
                    result["max_pain_high"] = strike
                if slope > 0:
                    break
    return result


def _gamma_exposure(contracts, spot, cutoff):
    # This is a signed scenario, not an observation of dealer positioning.
    by_strike = Counter()
    for c in contracts:
        if c["expiry"] > cutoff or not 85 * spot <= 100 * c["strike"] <= 115 * spot:
            continue
        if c["oi"] == 0:
            continue
        if c["oi"] is None or c["gamma"] is None:
            # An incomplete side could reverse the sign of the estimate.
            return {"gex_by_strike": [], "net_gex": None, "call_wall": None, "put_wall": None}
        sign = 1 if c["type"] == "C" else -1
        by_strike[c["strike"]] += sign * c["gamma"] * c["oi"] * 100 * spot**2 * 0.01
    # Keep full strike precision so the chart series reconciles with the net.
    rows = [{"strike": k, "gex": amount}
            for k, amount in sorted(by_strike.items()) if amount != 0]
    positive = max((k for k in by_strike if by_strike[k] > 0), key=by_strike.get, default=None)
    negative = min((k for k in by_strike if by_strike[k] < 0), key=by_strike.get, default=None)
    return {"gex_by_strike": rows, "net_gex": round(math.fsum(by_strike.values())) if by_strike else None,
            "call_wall": positive, "put_wall": negative}


def _near_25_delta(series, earliest):
    # Search beyond the six displayed series. Never label a distant or
    # invalid Greek as a 25-delta observation.
    for (expiry, root), rows in sorted(series.items()):
        if expiry < earliest:
            continue
        legs = {}
        for side, target in (("C", 0.25), ("P", -0.25)):
            eligible = [r for r in rows if r["type"] == side and r["iv"] is not None
                        and r["delta"] is not None and 0.20 <= abs(r["delta"]) <= 0.30]
            if eligible:
                legs[side] = min(eligible, key=lambda r: abs(r["delta"] - target))
        if len(legs) == 2:
            put, call = legs["P"], legs["C"]
            return {"expiry": expiry, "root": root, "put_iv": put["iv"],
                    "call_iv": call["iv"], "put_delta": put["delta"], "call_delta": call["delta"],
                    "skew_vol_pts": round(put["iv"] - call["iv"], 4)}
    return None


def analyse_chain(symbol, label):
    url = f"https://cdn.cboe.com/api/global/delayed_quotes/options/{symbol}.json"
    d = fetch_json(url, HEADERS_CBOE, timeout=60).get("data", {})
    spot = num(d.get("current_price"))
    if not spot or spot <= 0:
        raise RuntimeError(f"no valid spot for {symbol}")

    now = _exchange_now()
    today = now.date()
    early_dates = _CBOE_EARLY_CLOSES.get(today.year)
    early_close = early_dates is not None and (today.month, today.day) in early_dates
    pm_cutoff = (13 if early_close else 16) * 60
    minutes = now.hour * 60 + now.minute
    # The file can also include fixed-payout binaries (B1...), adjusted
    # deliverables and expired contracts from the preceding session.
    roots = {"SPX", "SPXW", "SPXO"} if symbol == "_SPX" else {symbol}
    series = {}
    contracts = []
    seen = set()
    for opt in d.get("options", []):
        code = opt.get("option") or ""
        m = OPT_RE.fullmatch(code)
        if not m or m[1] not in roots or code in seen:
            continue
        root, date, side, raw_strike = m.groups()
        strike = int(raw_strike) / 1000
        if strike <= 0:
            continue
        try:
            expiry = datetime.fromisoformat(f"20{date[:2]}-{date[2:4]}-{date[4:]}").date()
        except ValueError:
            continue
        cutoff = 9 * 60 + 30 if root in ("SPX", "SPXO") else pm_cutoff
        if expiry < today or (expiry == today and minutes >= cutoff):
            continue
        seen.add(code)
        row = {"root": root, "expiry": expiry.isoformat(), "type": side, "strike": strike}
        for field in ("bid", "ask", "gamma", "volume", "open_interest"):
            value = num(opt.get(field))
            if value is not None and (value < 0 or (field in ("volume", "open_interest")
                                                   and not value.is_integer())):
                value = None
            row["oi" if field == "open_interest" else field] = value
        delta = num(opt.get("delta"))
        bounds = (0, 1) if side == "C" else (-1, 0)
        row["delta"] = delta if delta is not None and bounds[0] <= delta <= bounds[1] else None
        iv = num(opt.get("iv"))
        row["iv"] = round(iv * 100, 4) if iv and iv > 0 else None
        contracts.append(row)
        series.setdefault((row["expiry"], root), []).append(row)

    if not contracts:
        raise RuntimeError(f"no eligible standard series for {symbol}")
    selected = sorted(series)[:6]
    first = series[selected[0]]
    delta_rows = {}
    for c in first:
        row = delta_rows.setdefault(c["strike"], {"strike": c["strike"]})
        prefix = "call" if c["type"] == "C" else "put"
        for field in ("delta", "iv", "oi", "volume"):
            row[f"{prefix}_{field}"] = c[field]
    nearest = sorted(delta_rows, key=lambda k: (abs(k - spot), k))[:11]
    unusual = sorted((c for c in contracts if c["volume"] is not None and c["oi"] is not None
                      and c["volume"] > max(500, c["oi"])),
                     key=lambda c: -c["volume"])[:10]

    def ratio(field):
        puts = _contract_total(contracts, "P", field)
        calls = _contract_total(contracts, "C", field)
        return round(puts / calls, 2) if puts is not None and calls else None

    iv30 = num(d.get("iv30"))
    return {
        "symbol": symbol.lstrip("_"), "label": label, "spot": spot,
        "iv30": iv30 if iv30 and iv30 > 0 else None,
        "as_of": _cboe_time(d), "calculated_at": now.isoformat(timespec="seconds"),
        "early_close_calendar_known": early_dates is not None,
        "pcr_volume": ratio("volume"), "pcr_oi": ratio("oi"),
        "expiries": [_expiry_stats(series[key], spot) for key in selected],
        **_gamma_exposure(contracts, spot, (today + timedelta(days=45)).isoformat()),
        "skew": _near_25_delta(series, (today + timedelta(days=7)).isoformat()),
        "delta_chain": {"expiry": selected[0][0], "root": selected[0][1],
                        "rows": [delta_rows[k] for k in sorted(nearest)]},
        "unusual_volume": [{
            "expiry": c["expiry"], "root": c["root"],
            "type": "Call" if c["type"] == "C" else "Put",
            "strike": c["strike"], "volume": int(c["volume"]),
            "open_interest": int(c["oi"]), "iv": c["iv"],
        } for c in unusual],
    }


def fetch_options(previous=None):
    previous = previous or {}
    cached_market = previous.get("market") or {}
    cached_chains = previous.get("chains") or {}
    errors = []
    kept = []
    pcr_history = fetch_pcr_history()
    fresh_pcr = len(pcr_history)
    if not pcr_history:
        errors.append("no put/call history")
    # Cboe can return older sessions when a newer daily file is unavailable.
    # Preserve the latest published ratio and any gaps inside the window.
    ratios = {r["date"]: r for r in cached_market.get("pcr_history") or []}
    ratios.update({r["date"]: r for r in pcr_history})
    merged = [ratios[day] for day in sorted(ratios)[-15:]]
    if merged != pcr_history:
        pcr_history = merged
        kept.append("put/call history")
    market = {
        "pcr_history": pcr_history,
        "pcr_latest": pcr_history[-1] if pcr_history else None,
    }
    fresh_indices = 0
    market["vix_history"] = []
    market["vix_percentile_1y"] = None
    for index in ("vix", "skew", "vvix"):
        name = index.upper()
        try:
            closes = fetch_vix_history() if index == "vix" else _index_history(name)
        except Exception as exc:
            errors.append(f"{name} history: {exc}")
            closes = []
        try:
            quote = fetch_index_quote("_" + name)
            if not quote["price"] or quote["price"] <= 0:
                raise RuntimeError("no valid price")
            if closes:
                _index_change(quote, closes)
            market[index] = quote
            fresh_indices += 1
        except Exception as exc:
            errors.append(f"{name}: {exc}")
            if len(closes) >= 2:
                quote = {"price": closes[-1][1], "as_of": closes[-1][0]}
                _index_change(quote, closes)
                market[index] = quote
                fresh_indices += 1
            else:
                cached = cached_market.get(index)
                market[index] = dict(cached, cached=True) if cached else None
                if cached:
                    kept.append(name)
        if index == "vix":
            if closes:
                market["vix_history"] = closes[-90:]
            else:
                market["vix_history"] = cached_market.get("vix_history") or []
                if market["vix_history"]:
                    kept.append("VIX history")
            value = (market[index] or {}).get("price")
            if len(closes) >= 252 and value is not None:
                below = sum(close < value for _, close in closes[-252:])
                market["vix_percentile_1y"] = round(below / 252 * 100, 1)

    chains = {}
    fresh_chains = 0
    for symbol, label in OPTION_TICKERS:
        key = symbol.lstrip("_")
        try:
            chains[key] = analyse_chain(symbol, label)
            fresh_chains += 1
        except Exception as exc:
            errors.append(f"{key}: {exc}")
            if key in cached_chains:
                chains[key] = dict(cached_chains[key], cached=True)
                kept.append(key)
        time.sleep(0.2)
    if not fresh_chains and not fresh_pcr and not fresh_indices:
        raise RuntimeError("Cboe options failed: " + "; ".join(errors))
    detail = (f"Cboe PCR {fresh_pcr} sessions, {fresh_indices} volatility indices, "
              f"{fresh_chains} delayed chains")
    return section_result({"market": market, "chains": chains}, detail, errors, kept)


# ---------------------------------------------------------------- calendar
def release_key(event):
    """PipAtlas uses Unix seconds and titles like 'gdp qq' for 'GDP q/q'."""
    stamp = datetime.fromisoformat(event["date"])
    if stamp.tzinfo is None:
        raise ValueError("calendar date has no time zone")
    title = re.sub(r"[-/]", "", event["title"].lower().strip())
    return int(stamp.timestamp()), event["country"], title


def fetch_calendar(previous=None):
    events = []
    keys = []
    errors = []
    rows = fetch_json("https://nfs.faireconomy.media/ff_calendar_thisweek.json",
                      HEADERS_BROWSER)
    for row in rows:
        try:
            if not row.get("title") or not row.get("country"):
                raise ValueError("missing event name or currency")
            keys.append(release_key(row))
        except (AttributeError, KeyError, TypeError, ValueError):
            errors.append("invalid calendar event")
            continue
        events.append({key: row.get(key, "") for key in
                       ("title", "country", "date", "impact", "forecast", "previous")})
    if not events:
        raise RuntimeError("Forex Factory returned no usable events")

    # Never infer currency from the events in this week's feed. An unqualified
    # release in the legacy index can refer to a different country.
    now = datetime.now(timezone.utc)
    published = now
    actuals_note = ""
    try:
        payload = fetch_json("https://pipatlas.com/api/actuals",
                             HEADERS_BROWSER)
        by_currency = payload.get("actualsV2")
        if not isinstance(by_currency, dict):
            raise ValueError("unexpected actuals format")
        if payload.get("updated"):
            published = datetime.fromisoformat(payload["updated"])
            if published.tzinfo is None or published > now + timedelta(minutes=1):
                raise ValueError("invalid PipAtlas update time")
            actuals_note = f"PipAtlas actuals updated {payload['updated']}"
    except Exception as exc:
        by_currency = {}
        published = now
        errors.append(f"pipatlas actuals: {exc}")
    prev_actuals = {(e["date"], e["country"], e["title"]): e["actual"]
                    for e in previous or [] if e.get("actual") not in (None, "")}
    counts = Counter(keys)
    matched = 0
    reused = 0
    for e, (epoch, country, title) in zip(events, keys):
        e["actual"] = ""
        if e["impact"] == "Holiday" or epoch > now.timestamp():
            continue
        value = None
        if epoch <= published.timestamp() and counts[epoch, country, title] == 1:
            value = by_currency.get(f"{epoch}|{country}|{title}")
        if isinstance(value, str):
            value = value.strip()
        elif type(value) not in (int, float) or not math.isfinite(value):
            value = None
        if value in (None, "", "-", "—", "N/A"):
            value = prev_actuals.get((e["date"], country, e["title"]), "")
            if value != "":
                e["actual_cached"] = True
                reused += 1
        e["actual"] = str(value)
        if e["actual"]:
            matched += 1
    events.sort(key=lambda e: datetime.fromisoformat(e["date"]))
    detail = (f"{len(events)} calendar events (Forex Factory feed), "
              f"{matched} with actuals")
    if actuals_note:
        detail += f" ({actuals_note})"
    return section_result(events, detail, errors, [f"{reused} actuals"] if reused else [])


# ---------------------------------------------------------------- main
SECTIONS = [
    ("quotes", fetch_quotes),
    ("news", fetch_news),
    ("sentiment", fetch_sentiment),
    ("cot", fetch_cot),
    ("options", fetch_options),
    ("calendar", fetch_calendar),
]


def refresh_due(key, source, now):
    """Compare the last successful source refresh with its own cadence."""
    if key == "quotes":
        return True
    # This broad UTC window covers US sessions in both daylight and standard
    # time, including delayed quotes after the close. Holidays use weekday rates.
    us_day = now.weekday() < 5 and 13 <= now.hour < 22
    minutes = {"news": 10, "calendar": 10, "sentiment": 20, "cot": 360,
               "options": 15 if us_day else 180}
    try:
        age = now - datetime.fromisoformat(source.get("updated_at"))
    except (TypeError, ValueError):
        return True  # No usable timestamp, or a timestamp without a UTC offset.
    return age < timedelta(0) or age >= timedelta(minutes=minutes[key])


def main(scheduled=False):
    previous = {}
    if os.path.exists(DATA_PATH):
        try:
            with open(DATA_PATH, encoding="utf-8") as fh:
                previous = json.load(fh)
        except (ValueError, OSError):
            previous = {}

    # Never carry an incompatible legacy calculation into the new data format.
    if previous.get("meta", {}).get("format_version") != 2:
        previous = {}
    data = {"meta": {"format_version": 2, "started_at": now_iso(), "sources": {}}}
    failures = attempted = 0
    for key, fn in SECTIONS:
        old = previous.get("meta", {}).get("sources", {}).get(key, {})
        if (scheduled and previous.get(key) and old.get("status")
                and not refresh_due(key, old, datetime.now(timezone.utc))):
            data[key] = previous[key]
            data["meta"]["sources"][key] = old
            print(f"[skip] {key}: last refreshed {old['updated_at']}")
            continue
        attempted += 1
        try:
            value, detail, status = fn(previous.get(key))
            if not value:
                raise RuntimeError("empty result")
            # The browser's JSON parser rejects NaN and Infinity.
            json.dumps(value, allow_nan=False)
            data[key] = value
            data["meta"]["sources"][key] = {
                "status": status, "detail": detail, "updated_at": now_iso()}
            print(f"[{status}] {key}: {detail}")
        except Exception as exc:
            failures += 1
            if previous.get(key):
                if key in ("quotes", "cot", "news"):
                    data[key] = [dict(row, cached=True) for row in previous[key]]
                elif key == "calendar":
                    data[key] = [dict(row, actual_cached=True) for row in previous[key]]
                else:
                    data[key] = previous[key]
                status = "stale (kept previous data)"
            else:
                data[key] = [] if key not in ("sentiment", "options") else {}
                status = "failed (no previous data)"
            data["meta"]["sources"][key] = {
                "status": status, "detail": str(exc),
                "updated_at": old.get("updated_at")}
            print(f"[fail] {key}: {exc} -> {status}", file=sys.stderr)

    # A cached section is not a successful fetch. Never advance the snapshot
    # timestamp on an all-failed run, even when only quotes were due.
    if failures == attempted or failures > len(SECTIONS) // 2:
        print(f"Keeping previous snapshot: {failures}/{attempted} refreshes failed",
              file=sys.stderr)
        return 1

    # Only replace the last known snapshot after writing a valid JSON file.
    data["meta"]["generated_at"] = now_iso()
    payload = json.dumps(data, separators=(",", ":"), allow_nan=False)
    temporary_path = f"{DATA_PATH}.tmp"
    with open(temporary_path, "w", encoding="utf-8") as fh:
        fh.write(payload)
    os.replace(temporary_path, DATA_PATH)
    size_kb = os.path.getsize(DATA_PATH) / 1024
    print(f"Wrote {DATA_PATH} ({size_kb:.0f} KB), {failures} source(s) failed")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Refresh the Market Terminal snapshot.")
    parser.add_argument("--scheduled", action="store_true",
                        help="Always fetch quotes and reuse recent slower-moving sections.")
    sys.exit(main(scheduled=parser.parse_args().scheduled))
