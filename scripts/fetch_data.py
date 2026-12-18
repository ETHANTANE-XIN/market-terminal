#!/usr/bin/env python3
"""Fetch free public market data into data.json for the Market Terminal.

Standard library only — no pip installs, no API keys.
Each source runs in its own try/except. If a source fails, the previous
data for that section (from the existing data.json) is kept and the error
is recorded in meta.sources. Nothing is ever fabricated: a section is
either real fetched data, previous real data, or empty with an error note.
"""
import json
import math
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone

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
    ("QQQ", "QQQ (Nasdaq-100 ETF)"), ("GLD", "GLD (gold proxy)"),
    ("NVDA", "NVIDIA"), ("AAPL", "Apple"), ("TSLA", "Tesla"),
    ("EURUSD=X", "EUR/USD"), ("GBPUSD=X", "GBP/USD"),
    ("USDJPY=X", "USD/JPY"), ("USDSGD=X", "USD/SGD"),
    ("AUDUSD=X", "AUD/USD"), ("DX-Y.NYB", "US Dollar Index"),
    ("BTC-USD", "Bitcoin"), ("ETH-USD", "Ethereum"),
    ("^VIX", "VIX"), ("^TNX", "US 10Y yield"),
]


def fetch_quotes(previous=None):
    quotes = []
    errors = []
    cached = {q["symbol"]: q for q in previous or []}
    kept = []
    for symbol, label in QUOTE_SYMBOLS:
        url = ("https://query1.finance.yahoo.com/v8/finance/chart/"
               + urllib.parse.quote(symbol) + "?range=1y&interval=1d")
        try:
            data = fetch_json(url, HEADERS_BROWSER)
            result = data["chart"]["result"][0]
            meta = result["meta"]
            stamps = result.get("timestamp") or []
            closes = (result.get("indicators", {}).get("quote", [{}])[0]
                      .get("close") or [])
            history = []
            for ts, close in zip(stamps, closes):
                if close is None:
                    continue
                day = datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%d")
                history.append([day, round(float(close), 4)])
            price = num(meta.get("regularMarketPrice"))
            if price is None and history:
                price = history[-1][1]
            if price is None:
                raise RuntimeError("no price")
            # Day change vs the prior daily close. (meta.chartPreviousClose
            # is the close before the 1y window, not yesterday — don't use
            # it.) If the last history bar is today's price, yesterday is
            # the bar before it; otherwise the last bar is yesterday.
            prev = None
            if len(history) > 1 and price is not None:
                if abs(history[-1][1] - price) <= max(0.01, abs(price) * 0.001):
                    prev = history[-2][1]
                else:
                    prev = history[-1][1]
            change_pct = None
            if price is not None and prev:
                change_pct = round((price / prev - 1) * 100, 2)
            as_of = None
            if meta.get("regularMarketTime"):
                as_of = datetime.fromtimestamp(
                    meta["regularMarketTime"], timezone.utc).strftime(
                        "%Y-%m-%dT%H:%M:%SZ")
            quotes.append({
                "symbol": symbol, "label": label, "price": price,
                "change_pct": change_pct,
                "currency": meta.get("currency", ""),
                "as_of": as_of, "history": history,
            })
        except Exception as exc:  # keep going; other symbols may succeed
            errors.append(f"{symbol}: {exc}")
            if symbol in cached:
                quotes.append(cached[symbol])
                kept.append(symbol)
        time.sleep(0.15)
    fresh = len(quotes) - len(kept)
    if not fresh:
        raise RuntimeError("all quote symbols failed: " + "; ".join(errors[:3]))
    detail = f"{fresh} symbols from Yahoo Finance chart API"
    return section_result(quotes, detail, errors, kept)


# ---------------------------------------------------------------- news
NEWS_FEEDS = [
    ("MarketWatch", "https://feeds.marketwatch.com/marketwatch/topstories/"),
    ("CNBC", "https://www.cnbc.com/id/100003114/device/rss/rss.html"),
    ("Investing.com", "https://www.investing.com/rss/news_25.rss"),
    ("FXStreet", "https://www.fxstreet.com/rss/news"),
]
CATEGORY_RULES = [
    ("Commodities", r"gold|silver|oil|crude|opec|copper|commodit"),
    ("Macro", r"fed|federal reserve|inflation|cpi|gdp|jobs|payroll|"
              r"interest rate|central bank|ecb|treasury|yield"),
    ("Companies", r"earnings|shares|stock|apple|nvidia|tesla|microsoft|"
                  r"amazon|alphabet|meta|profit|revenue"),
]


def categorise(title):
    low = title.lower()
    for name, pattern in CATEGORY_RULES:
        if re.search(pattern, low):
            return name
    return "Markets"


def fetch_news(previous=None):
    items = []
    seen = set()
    errors = []
    for source, url in NEWS_FEEDS:
        try:
            raw = fetch(url, HEADERS_BROWSER)
            root = ET.fromstring(raw)
            count = 0
            for item in root.iter("item"):
                title = (item.findtext("title") or "").strip()
                link = (item.findtext("link") or "").strip()
                if not title or not link or title in seen:
                    continue
                seen.add(title)
                items.append({
                    "title": title, "link": link, "source": source,
                    "published": (item.findtext("pubDate") or "").strip(),
                    "category": categorise(title),
                })
                count += 1
                if count >= 15:
                    break
        except Exception as exc:
            errors.append(f"{source}: {exc}")
    if not items:
        raise RuntimeError("all RSS feeds failed: " + "; ".join(errors))
    detail = f"{len(items)} headlines from RSS"
    return section_result(items[:60], detail, errors)


# ---------------------------------------------------------------- sentiment
def fetch_polymarket():
    url = ("https://gamma-api.polymarket.com/events?limit=40&active=true"
           "&closed=false&order=volume24hr&ascending=false")
    events = fetch_json(url)
    out = []
    for ev in events:
        markets = ev.get("markets") or []
        best = None
        for m in markets:
            prices = m.get("outcomePrices")
            if isinstance(prices, str):
                try:
                    prices = json.loads(prices)
                except ValueError:
                    prices = None
            if prices:
                prob = num(prices[0])
                if prob is not None and (best is None or
                                         num(m.get("volume24hr"), 0) >
                                         num(best.get("volume24hr"), 0)):
                    best = dict(m, _prob=prob)
        if best is None:
            continue
        out.append({
            "title": ev.get("title", ""),
            "market": best.get("question", ""),
            "probability_pct": round(best["_prob"] * 100, 1),
            "volume_24h": num(ev.get("volume24hr"), num(best.get("volume24hr"))),
            "end_date": ev.get("endDate", ""),
            "url": "https://polymarket.com/event/" + (ev.get("slug") or ""),
        })
        if len(out) >= 12:
            break
    if not out:
        raise RuntimeError("Polymarket returned no usable events")
    return out, f"{len(out)} Polymarket events (Gamma API)"


KALSHI_SERIES = ["KXFED", "KXCPI", "KXRECSSNBER", "KXBTC", "KXINX",
                 "KXNASDAQ100", "KXWTI", "KXGOLDW"]


def fetch_kalshi():
    out = []
    errors = []
    for series in KALSHI_SERIES:
        url = ("https://api.elections.kalshi.com/trade-api/v2/markets"
               f"?limit=100&status=open&series_ticker={series}")
        try:
            data = fetch_json(url)
            markets = data.get("markets") or []
            # Most-traded in the last 24h first; skip illiquid extremes.
            markets.sort(key=lambda m: num(m.get("volume_24h_fp"), 0),
                         reverse=True)
            added = 0
            for m in markets:
                bid = num(m.get("yes_bid_dollars"))
                ask = num(m.get("yes_ask_dollars"))
                if bid is None or ask is None or ask <= 0:
                    continue
                out.append({
                    "series": series,
                    "title": m.get("title", ""),
                    "subtitle": m.get("yes_sub_title") or m.get("subtitle", ""),
                    "probability_pct": round((bid + ask) / 2 * 100, 1),
                    "yes_bid": bid, "yes_ask": ask,
                    "volume_24h": num(m.get("volume_24h_fp")),
                    "close_time": m.get("close_time", ""),
                    "url": "https://kalshi.com/markets/" + series.lower(),
                })
                added += 1
                if added >= 3:
                    break
        except Exception as exc:
            errors.append(f"{series}: {exc}")
        time.sleep(0.15)
    if not out:
        raise RuntimeError("Kalshi returned no markets: " + "; ".join(errors))
    detail = f"{len(out)} Kalshi markets (public API)"
    if errors:
        detail += f" (failed series: {'; '.join(errors)})"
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
    from email.utils import parsedate_to_datetime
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
        except Exception as exc:
            errors.append(f"{key}: {exc}")
            if previous.get(key):
                result[key] = previous[key]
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
    ("Natural Gas", "Metals & Energy", "023651"),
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
    ("Bitcoin", "Crypto", "133741"),
    ("Ether", "Crypto", "146021"),
    ("10Y T-Note", "Rates", "043602"),
    ("30Y T-Bond", "Rates", "020601"),
    ("2Y T-Note", "Rates", "042601"),
    ("Corn", "Agriculture", "002602"),
    ("Wheat", "Agriculture", "001602"),
    ("Soybeans", "Agriculture", "005602"),
]


def fetch_cot(previous=None):
    out = []
    errors = []
    cached = {row["name"]: row for row in previous or []}
    kept = []
    for name, group, code in COT_MARKETS:
        query = urllib.parse.urlencode({
            "$limit": 53,
            "$order": "report_date_as_yyyy_mm_dd DESC",
            "cftc_contract_market_code": code,
        })
        url = "https://publicreporting.cftc.gov/resource/6dca-aqww.json?" + query
        try:
            rows = fetch_json(url)
            if not rows:
                raise RuntimeError("no rows")
            latest = rows[0]
            oi = num(latest.get("open_interest_all"), 0)
            spec_net = (num(latest.get("noncomm_positions_long_all"), 0)
                        - num(latest.get("noncomm_positions_short_all"), 0))
            comm_net = (num(latest.get("comm_positions_long_all"), 0)
                        - num(latest.get("comm_positions_short_all"), 0))
            small_net = (num(latest.get("nonrept_positions_long_all"), 0)
                         - num(latest.get("nonrept_positions_short_all"), 0))
            change = (num(latest.get("change_in_noncomm_long_all"), 0)
                      - num(latest.get("change_in_noncomm_short_all"), 0))
            history = []
            nets = []
            for row in reversed(rows):
                net = (num(row.get("noncomm_positions_long_all"), 0)
                       - num(row.get("noncomm_positions_short_all"), 0))
                nets.append(net)
                history.append([(row.get("report_date_as_yyyy_mm_dd") or "")[:10],
                                int(net)])
            cot_index = None
            if nets and max(nets) > min(nets):
                cot_index = round((spec_net - min(nets)) /
                                  (max(nets) - min(nets)) * 100)
            out.append({
                "name": name, "group": group,
                "report_date": (latest.get("report_date_as_yyyy_mm_dd") or "")[:10],
                "open_interest": int(oi),
                "spec_net": int(spec_net),
                "spec_net_pct_oi": round(spec_net / oi * 100, 1) if oi else None,
                "spec_change_wow": int(change),
                "comm_net": int(comm_net),
                "small_net": int(small_net),
                "cot_index": cot_index,
                "history": history,
            })
        except Exception as exc:
            errors.append(f"{name}: {exc}")
            if name in cached:
                out.append(cached[name])
                kept.append(name)
        time.sleep(0.1)
    fresh = len(out) - len(kept)
    if not fresh:
        raise RuntimeError("CFTC returned nothing: " + "; ".join(errors[:3]))
    detail = f"{fresh} COT markets (CFTC Socrata, legacy report)"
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
                    if key:
                        ratios[key] = num(entry.get("value"))
                if ratios:
                    history.append(dict(date=day.isoformat(), **ratios))
            except Exception:
                pass  # holiday / not published yet — try the day before
        day -= timedelta(days=1)
    history.reverse()
    return history


def fetch_index_quote(symbol):
    url = f"https://cdn.cboe.com/api/global/delayed_quotes/quotes/{symbol}.json"
    data = fetch_json(url, HEADERS_CBOE)
    d = data.get("data", {})
    return {
        "price": num(d.get("current_price")),
        "change_pct": num(d.get("price_change_percent")),
        "prev_close": num(d.get("prev_day_close")),
        "as_of": data.get("timestamp", ""),
    }


def analyse_chain(symbol, label):
    url = f"https://cdn.cboe.com/api/global/delayed_quotes/options/{symbol}.json"
    data = fetch_json(url, HEADERS_CBOE, timeout=60)
    d = data.get("data", {})
    spot = num(d.get("current_price"))
    contracts = []
    for opt in d.get("options", []):
        m = OPT_RE.match(opt.get("option", ""))
        if not m:
            continue
        expiry = "20" + m.group(2)[:2] + "-" + m.group(2)[2:4] + "-" + m.group(2)[4:]
        contracts.append({
            "expiry": expiry, "type": m.group(3),
            "strike": int(m.group(4)) / 1000.0,
            "bid": num(opt.get("bid"), 0), "ask": num(opt.get("ask"), 0),
            "iv": num(opt.get("iv"), 0), "oi": num(opt.get("open_interest"), 0),
            "volume": num(opt.get("volume"), 0),
            "delta": num(opt.get("delta"), 0), "gamma": num(opt.get("gamma"), 0),
        })
    if not contracts or not spot:
        raise RuntimeError(f"empty chain for {symbol}")
    today = datetime.now(timezone.utc).date()
    expiries = sorted({c["expiry"] for c in contracts
                       if c["expiry"] >= today.isoformat()})[:6]

    def max_pain(expiry):
        chain = [c for c in contracts if c["expiry"] == expiry]
        strikes = sorted({c["strike"] for c in chain})
        best, best_pain = None, None
        for settle in strikes:
            pain = 0.0
            for c in chain:
                if c["type"] == "C" and settle > c["strike"]:
                    pain += (settle - c["strike"]) * c["oi"]
                elif c["type"] == "P" and settle < c["strike"]:
                    pain += (c["strike"] - settle) * c["oi"]
            if best_pain is None or pain < best_pain:
                best, best_pain = settle, pain
        return best

    def expected_move(expiry):
        chain = [c for c in contracts if c["expiry"] == expiry]
        strikes = sorted({c["strike"] for c in chain})
        atm = min(strikes, key=lambda s: abs(s - spot))
        total = 0.0
        for c in chain:
            if c["strike"] == atm and c["ask"] > 0:
                total += (c["bid"] + c["ask"]) / 2
        return round(total, 2) if total else None

    expiry_rows = []
    for expiry in expiries:
        chain = [c for c in contracts if c["expiry"] == expiry]
        expiry_rows.append({
            "expiry": expiry,
            "max_pain": max_pain(expiry),
            "expected_move": expected_move(expiry),
            "call_oi": int(sum(c["oi"] for c in chain if c["type"] == "C")),
            "put_oi": int(sum(c["oi"] for c in chain if c["type"] == "P")),
            "call_volume": int(sum(c["volume"] for c in chain if c["type"] == "C")),
            "put_volume": int(sum(c["volume"] for c in chain if c["type"] == "P")),
        })

    # Modelled GEX: assume dealers long calls / short puts (common
    # convention). Exact dealer positions are not public — estimate only.
    cutoff = (today + timedelta(days=45)).isoformat()
    gex_by_strike = {}
    for c in contracts:
        if c["expiry"] > cutoff or abs(c["strike"] / spot - 1) > 0.15:
            continue
        sign = 1 if c["type"] == "C" else -1
        gex = sign * c["gamma"] * c["oi"] * 100 * spot * spot * 0.01
        gex_by_strike[c["strike"]] = gex_by_strike.get(c["strike"], 0) + gex
    gex_rows = [{"strike": s, "gex": round(v)}
                for s, v in sorted(gex_by_strike.items()) if abs(v) > 0]
    call_wall = max(gex_rows, key=lambda r: r["gex"], default=None)
    put_wall = min(gex_rows, key=lambda r: r["gex"], default=None)

    # 25-delta skew on the first expiry at least 7 days out.
    skew = None
    for expiry in expiries:
        if expiry < (today + timedelta(days=7)).isoformat():
            continue
        chain = [c for c in contracts if c["expiry"] == expiry and c["iv"] > 0]
        calls = [c for c in chain if c["type"] == "C"]
        puts = [c for c in chain if c["type"] == "P"]
        if calls and puts:
            call25 = min(calls, key=lambda c: abs(c["delta"] - 0.25))
            put25 = min(puts, key=lambda c: abs(c["delta"] + 0.25))
            skew = {
                "expiry": expiry,
                "put_iv": round(put25["iv"] * 100, 1),
                "call_iv": round(call25["iv"] * 100, 1),
                "skew_vol_pts": round((put25["iv"] - call25["iv"]) * 100, 1),
            }
        break

    # Delta chain around spot for the nearest expiry.
    delta_rows = []
    if expiries:
        chain = [c for c in contracts if c["expiry"] == expiries[0]]
        strikes = sorted({c["strike"] for c in chain},
                         key=lambda s: abs(s - spot))[:11]
        for strike in sorted(strikes):
            row = {"strike": strike}
            for typ, prefix in (("C", "call"), ("P", "put")):
                match = [c for c in chain
                         if c["strike"] == strike and c["type"] == typ]
                if match:
                    c = match[0]
                    row[prefix + "_delta"] = round(c["delta"], 3)
                    row[prefix + "_iv"] = round(c["iv"] * 100, 1) if c["iv"] else None
                    row[prefix + "_oi"] = int(c["oi"])
                    row[prefix + "_volume"] = int(c["volume"])
            delta_rows.append(row)

    unusual = sorted(
        [c for c in contracts if c["volume"] > 500 and c["volume"] > c["oi"]],
        key=lambda c: c["volume"], reverse=True)[:10]
    total_call_vol = sum(c["volume"] for c in contracts if c["type"] == "C")
    total_put_vol = sum(c["volume"] for c in contracts if c["type"] == "P")
    total_call_oi = sum(c["oi"] for c in contracts if c["type"] == "C")
    total_put_oi = sum(c["oi"] for c in contracts if c["type"] == "P")
    return {
        "symbol": symbol.lstrip("_"), "label": label, "spot": spot,
        "iv30": num(d.get("iv30")),
        "as_of": data.get("timestamp", ""),
        "pcr_volume": round(total_put_vol / total_call_vol, 2) if total_call_vol else None,
        "pcr_oi": round(total_put_oi / total_call_oi, 2) if total_call_oi else None,
        "expiries": expiry_rows,
        "gex_by_strike": gex_rows,
        "net_gex": int(sum(r["gex"] for r in gex_rows)),
        "call_wall": call_wall["strike"] if call_wall else None,
        "put_wall": put_wall["strike"] if put_wall else None,
        "skew": skew,
        "delta_chain": {"expiry": expiries[0] if expiries else None,
                        "rows": delta_rows},
        "unusual_volume": [{
            "expiry": c["expiry"], "type": "Call" if c["type"] == "C" else "Put",
            "strike": c["strike"], "volume": int(c["volume"]),
            "open_interest": int(c["oi"]),
            "iv": round(c["iv"] * 100, 1) if c["iv"] else None,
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
        if cached_market.get("pcr_history"):
            pcr_history = cached_market["pcr_history"]
            kept.append("put/call history")
    market = {
        "pcr_history": pcr_history,
        "pcr_latest": pcr_history[-1] if pcr_history else None,
        "vix": fetch_index_quote("_VIX"),
        "skew": fetch_index_quote("_SKEW"),
        "vvix": fetch_index_quote("_VVIX"),
    }
    # VIX 90-session history + 1y percentile from Cboe's free CSV.
    try:
        raw = fetch("https://cdn.cboe.com/api/global/us_indices/daily_prices/"
                    "VIX_History.csv", HEADERS_CBOE).decode("utf-8", "ignore")
        closes = []
        for line in raw.strip().splitlines()[1:]:
            parts = line.split(",")
            if len(parts) >= 5 and num(parts[4]) is not None:
                closes.append((parts[0], num(parts[4])))
        if not closes:
            raise RuntimeError("no closes")
        market["vix_history"] = [[d, c] for d, c in closes[-90:]]
        last_year = [c for _, c in closes[-252:]]
        if last_year and market["vix"]["price"] is not None:
            below = sum(1 for c in last_year if c < market["vix"]["price"])
            market["vix_percentile_1y"] = round(below / len(last_year) * 100)
    except Exception as exc:
        errors.append(f"VIX history: {exc}")
        market["vix_history"] = cached_market.get("vix_history") or []
        market["vix_percentile_1y"] = cached_market.get("vix_percentile_1y")
        if market["vix_history"]:
            kept.append("VIX history")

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
                chains[key] = cached_chains[key]
                kept.append(key)
        time.sleep(0.2)
    if not fresh_chains and not fresh_pcr:
        raise RuntimeError("Cboe options failed: " + "; ".join(errors))
    detail = (f"Cboe PCR {fresh_pcr} sessions, VIX "
              f"{market['vix']['price']}, {fresh_chains} delayed chains")
    return section_result({"market": market, "chains": chains}, detail, errors, kept)


# ---------------------------------------------------------------- calendar
def fetch_calendar(previous=None):
    events = []
    errors = []
    for name in ("ff_calendar_thisweek.json", "ff_calendar_nextweek.json"):
        try:
            rows = fetch_json("https://nfs.faireconomy.media/" + name,
                              HEADERS_BROWSER)
            for row in rows:
                events.append({
                    "title": row.get("title", ""),
                    "country": row.get("country", ""),
                    "date": row.get("date", ""),  # ISO with US Eastern offset
                    "impact": row.get("impact", ""),
                    "forecast": row.get("forecast", ""),
                    "previous": row.get("previous", ""),
                    "actual": "",
                })
        except Exception as exc:
            errors.append(f"{name}: {exc}")
    if not events:
        raise RuntimeError("Forex Factory feed failed: " + "; ".join(errors))

    # The free Forex Factory feed has no actuals. Unofficial free source
    # tested live 2026-12-17: PipAtlas publishes actuals at
    # pipatlas.com/api/actuals (no key; personal/non-commercial terms),
    # keyed "<unix epoch>|<lowercase event name>". If it fails, fall back
    # to actuals already in the previous data.json so released values
    # never blank out.
    actuals = {}
    actuals_note = ""
    try:
        payload = fetch_json("https://pipatlas.com/api/actuals",
                             HEADERS_BROWSER)
        actuals = payload.get("actuals") or {}
        actuals_note = f"PipAtlas actuals updated {payload.get('updated', '')}"
    except Exception as exc:
        errors.append(f"pipatlas actuals: {exc}")
    prev_actuals = {}
    for e in (previous or []):
        if e.get("actual"):
            prev_actuals[(e.get("date", ""), e.get("title", ""))] = e["actual"]
    matched = 0
    for e in events:
        value = ""
        try:
            epoch = int(datetime.fromisoformat(e["date"]).timestamp())
            value = actuals.get(f"{epoch}|{e['title'].lower()}", "")
        except Exception:
            value = ""
        if not value:
            value = prev_actuals.get((e["date"], e["title"]), "")
        e["actual"] = value or ""
        if e["actual"]:
            matched += 1
    events.sort(key=lambda e: e["date"])
    detail = (f"{len(events)} calendar events (Forex Factory feed), "
              f"{matched} with actuals")
    if actuals_note:
        detail += f" ({actuals_note})"
    return section_result(events, detail, errors)


# ---------------------------------------------------------------- main
SECTIONS = [
    ("quotes", fetch_quotes),
    ("news", fetch_news),
    ("sentiment", fetch_sentiment),
    ("cot", fetch_cot),
    ("options", fetch_options),
    ("calendar", fetch_calendar),
]


def main():
    previous = {}
    if os.path.exists(DATA_PATH):
        try:
            with open(DATA_PATH, encoding="utf-8") as fh:
                previous = json.load(fh)
        except (ValueError, OSError):
            previous = {}

    data = {"meta": {"generated_at": now_iso(), "sources": {}}}
    failures = 0
    for key, fn in SECTIONS:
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
                data[key] = previous[key]
                status = "stale (kept previous data)"
            else:
                data[key] = [] if key not in ("sentiment", "options") else {}
                status = "failed (no previous data)"
            old = previous.get("meta", {}).get("sources", {}).get(key, {})
            data["meta"]["sources"][key] = {
                "status": status, "detail": str(exc),
                "updated_at": old.get("updated_at")}
            print(f"[fail] {key}: {exc} -> {status}", file=sys.stderr)

    # Only replace the last known snapshot after writing a valid JSON file.
    payload = json.dumps(data, separators=(",", ":"), allow_nan=False)
    temporary_path = f"{DATA_PATH}.tmp"
    with open(temporary_path, "w", encoding="utf-8") as fh:
        fh.write(payload)
    os.replace(temporary_path, DATA_PATH)
    size_kb = os.path.getsize(DATA_PATH) / 1024
    print(f"Wrote {DATA_PATH} ({size_kb:.0f} KB), {failures} source(s) failed")
    # Succeed if at least half the sections are fresh, so one blocked
    # source does not turn the whole hourly run red.
    return 0 if failures <= len(SECTIONS) // 2 else 1


if __name__ == "__main__":
    sys.exit(main())
