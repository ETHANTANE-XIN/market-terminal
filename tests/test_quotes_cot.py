"""Offline checks for provider dates, daily observations and Legacy COT."""
import unittest
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch
from zoneinfo import ZoneInfoNotFoundError

from scripts import fetch_data as data


def stamp(instant):
    return int(datetime.fromisoformat(instant).replace(tzinfo=timezone.utc).timestamp())


class QuoteHistoryTests(unittest.TestCase):
    def test_london_midnight_uses_the_trading_date_even_without_tzdata(self):
        samples = [
            ("2026-03-28T23:00", "2026-03-28"),
            ("2026-03-29T23:00", "2026-03-30"),
            ("2026-06-23T23:00", "2026-06-24"),
            ("2026-10-24T23:00", "2026-10-25"),
            ("2026-10-25T23:00", "2026-10-25"),
        ]
        def check():
            day = data._session_day("Europe/London")
            for instant, expected in samples:
                self.assertEqual(day(stamp(instant)).isoformat(), expected)
        check()
        with patch("zoneinfo.ZoneInfo", side_effect=ZoneInfoNotFoundError()):
            check()
            ny = data._session_day("America/New_York")
            self.assertEqual(str(ny(stamp("2026-06-23T04:00"))), "2026-06-23")
            self.assertEqual(str(ny(stamp("2026-12-23T04:00"))), "2026-12-22")

    def test_crypto_flags_null_bars_and_absent_dates_without_filling_them(self):
        result = {"timestamp": [stamp(f"2026-12-{d}") for d in (23, 24, 26)],
                  "indicators": {"quote": [{"close": [100, None, 110]}]}}
        history, gaps = data._daily_prices(result, "BTC-USD", data._session_day("UTC"))
        self.assertEqual(history, [["2026-12-23", 100], ["2026-12-26", 110]])
        self.assertEqual(gaps, ["2026-12-24", "2026-12-25"])
        self.assertEqual(data._daily_prices(result, "SPY", data._session_day("UTC"))[1], [])

    def test_missing_final_crypto_day_with_or_without_a_timestamp(self):
        result = {"timestamp": [stamp("2026-12-24")],
                  "meta": {"regularMarketTime": stamp("2026-12-25T13:15")},
                  "indicators": {"quote": [{"close": [100]}]}}
        for last in (False, True):
            if last:
                result["timestamp"].append(stamp("2026-12-25"))
                result["indicators"]["quote"][0]["close"].append(None)
            history, gaps = data._daily_prices(result, "ETH-USD", data._session_day("UTC"))
            self.assertEqual(history, [["2026-12-24", 100]])
            self.assertEqual(gaps, ["2026-12-25"])

    @patch.object(data, "fetch_json")
    def test_coinbase_requires_every_completed_session_including_leap_day(self, provider):
        today = datetime(2024, 3, 1).date()
        def candles(url, **kwargs):
            params = parse_qs(urlsplit(url).query)
            self.assertEqual(params["granularity"], ["86400"])
            start = datetime.fromisoformat(params["start"][0])
            end = datetime.fromisoformat(params["end"][0])
            self.assertLess((end - start).days, 300)
            return [[int((start + timedelta(days=i)).timestamp()), 1, 3, 1.5, 2.5, 100]
                    for i in reversed(range((end - start).days + 1))]
        provider.side_effect = candles
        h = data._coinbase_history("BTC-USD", today)
        self.assertEqual(len(h), 367)
        self.assertEqual(h[0], ["2023-02-28", 2.5])
        self.assertEqual(h[-1], ["2024-02-29", 2.5])
        previous = {"history_source": "Coinbase", "history": h}
        self.assertEqual(data._coinbase_history("BTC-USD", today, previous), h)
        self.assertEqual(provider.call_count, 2)
        provider.side_effect = lambda url, **kw: candles(url)[2:]
        with self.assertRaisesRegex(ValueError, "incomplete"):
            data._coinbase_history("BTC-USD", today + timedelta(days=1), previous)

    @patch.object(data.time, "sleep")
    @patch.object(data, "QUOTE_SYMBOLS", [("BTC-USD", "Bitcoin")])
    @patch.object(data, "fetch_json")
    def test_incomplete_coinbase_series_keeps_entire_yahoo_history_and_gap_flag(self, provider, sleep):
        result = {"meta": {"regularMarketPrice": 100},
                  "timestamp": [stamp(f"2026-12-{d}") for d in (24, 25, 26)],
                  "indicators": {"quote": [{"close": [99, None, 100]}]}}
        provider.side_effect = [{"chart": {"result": [result]}}, [], []]
        quotes, _, status = data.fetch_quotes()
        self.assertEqual(status, "partial")
        self.assertEqual(quotes[0]["history_source"], "Yahoo Finance")
        self.assertEqual(quotes[0]["history"], [["2026-12-24", 99], ["2026-12-26", 100]])
        self.assertEqual(quotes[0]["history_gaps"], ["2026-12-25"])

    @patch.object(data.time, "sleep")
    @patch.object(data, "QUOTE_SYMBOLS", [("SPY", "ETF"), ("AAPL", "Apple")])
    @patch.object(data, "fetch_json")
    def test_cached_quotes_are_identified_without_changing_original(self, yahoo, sleep):
        result = {"meta": {"regularMarketPrice": 123}, "timestamp": [stamp("2026-12-24")],
                  "indicators": {"quote": [{"close": [123]}]}}
        yahoo.side_effect = [{"chart": {"result": [result]}}, RuntimeError("offline")]
        old = {"symbol": "AAPL", "price": 100}
        quotes, _, status = data.fetch_quotes([old])
        self.assertIn("partial", status)
        self.assertNotIn("cached", quotes[0])
        self.assertTrue(quotes[1]["cached"])
        self.assertNotIn("cached", old)

    @patch.object(data.time, "sleep")
    @patch.object(data, "QUOTE_SYMBOLS", [("USDJPY=X", "USD/JPY")])
    @patch.object(data, "fetch_json")
    def test_fx_alias_requires_matching_currency_and_direction(self, yahoo, sleep):
        meta = {"symbol": "JPY=X", "shortName": "USD/JPY", "currency": "JPY",
                "regularMarketPrice": 161.8, "exchangeTimezoneName": "Europe/London"}
        row = {"meta": meta, "timestamp": [stamp("2026-06-23T23:00")],
               "indicators": {"quote": [{"close": [161.8]}]}}
        yahoo.return_value = {"chart": {"result": [row]}}
        q = data.fetch_quotes()[0][0]
        self.assertEqual(q["symbol"], "USDJPY=X")
        self.assertEqual(q["history"][0][0], "2026-06-24")
        meta.update(shortName="JPY/USD")
        with self.assertRaisesRegex(RuntimeError, "unexpected quote symbol"):
            data.fetch_quotes()

    @patch.object(data.time, "sleep")
    @patch.object(data, "QUOTE_SYMBOLS", [("^VIX", "VIX")])
    @patch.object(data, "fetch_json")
    @patch.object(data, "fetch_vix_history")
    def test_vix_uses_aligned_official_closes_and_preserves_intraday_quotes(self, official, yahoo, sleep):
        official.return_value = [["2025-12-23", 1], ["2025-12-24", 13],
                                 ["2026-12-23", 15.68], ["2026-12-24", 14.82]]
        meta = {"regularMarketPrice": 14.82, "regularMarketChangePercent": 0,
                "regularMarketTime": stamp("2026-12-24T18:15"), "exchangeTimezoneName": "America/Chicago"}
        result = {"meta": meta, "timestamp": [stamp("2026-12-24T08:00")],
                  "indicators": {"quote": [{"close": [14.84]}]}}
        yahoo.return_value = {"chart": {"result": [result]}}
        q = data.fetch_quotes()[0][0]
        self.assertEqual(q["change_pct"], -5.48)
        self.assertEqual(q["change_source"], "Cboe")
        self.assertEqual(q["history"], official.return_value[1:])
        self.assertEqual(q["history_source"], "Cboe")

        meta.update(regularMarketPrice=15.10, regularMarketChangePercent=1.89,
                    regularMarketTime=stamp("2026-12-28T15:30"))
        q = data.fetch_quotes()[0][0]
        self.assertEqual((q["price"], q["change_pct"]), (15.1, 1.89))
        self.assertNotIn("change_source", q)
        official.side_effect = RuntimeError("offline")
        quotes, _, status = data.fetch_quotes()
        self.assertEqual(status, "partial")
        self.assertEqual(quotes[0]["history_source"], "Yahoo Finance")


def report(date, net):
    return {"report_date_as_yyyy_mm_dd": date, "cftc_contract_market_code": "088691",
            "open_interest_all": "1000000", "noncomm_positions_long_all": str(max(net, 0)),
            "noncomm_positions_short_all": str(max(0, -net)),
            "comm_positions_long_all": "0", "comm_positions_short_all": "2",
            "nonrept_positions_long_all": "2", "nonrept_positions_short_all": "0"}


def gold(rows):
    return data._cot_market("Gold", "Metals & Energy", "088691", rows)


class CotTests(unittest.TestCase):
    def test_history_must_balance_with_spreads_on_both_sides(self):
        older = dict(report("2026-12-14", 0), noncomm_postions_spread_all="5", open_interest_all="7")
        latest = report("2026-12-21", 10)
        self.assertEqual(gold([latest, older])["spec_change_wow"], 10)
        for key in ("comm_positions_short_all", "nonrept_positions_long_all"):
            with self.assertRaisesRegex(ValueError, "reconcile"):
                gold([latest, {**older, key: "1"}])

    def test_prior_report_and_seven_days_differ_and_anniversary_is_inclusive(self):
        rows = [report("2026-12-21", 169813), report("2026-12-16", 168557),
                report("2026-12-14", 167713), report("2025-12-21", 200000),
                report("2025-12-20", 300000)]
        r = gold(rows[::-1])
        self.assertEqual(r["previous_report_date"], "2026-12-16")
        self.assertEqual(r["spec_change_since_prior"], 1256)
        self.assertEqual(r["week_ago_date"], "2026-12-14")
        self.assertEqual(r["spec_change_wow"], 2100)
        self.assertEqual(r["history"][0], ["2025-12-21", 200000])
        self.assertAlmostEqual(r["cot_index"], 100 * 2100 / (200000 - 167713))
        self.assertEqual(r["spec_net_pct_oi"], 17)

    def test_no_exact_week_no_interpolation_and_no_false_extreme(self):
        r = gold([report("2026-01-08", -1), report("2026-01-02", 0),
                  report("2025-01-08", -5000)])
        self.assertIsNone(r["spec_change_wow"])
        self.assertIsNone(r["week_ago_date"])
        self.assertEqual(r["spec_change_since_prior"], -1)
        self.assertAlmostEqual(r["cot_index"], 99.98)
        self.assertIsNone(gold([report("2026-01-08", 1), report("2025-01-08", 1)])["cot_index"])
        self.assertIsNone(gold([report("2026-01-08", 1), report("2026-01-01", 2)])["cot_index"])

    def test_invalid_or_missing_positions_dont_turn_into_zeros(self):
        row = report("2024-02-29", 100)
        row.update(noncomm_positions_short_all=None, comm_positions_long_all="NaN",
                   nonrept_positions_long_all="-1", open_interest_all="")
        r = gold([row, report("2024-02-22", 0), report("2023-02-28", 1)])
        for key in ("spec_net", "spec_net_pct_oi", "spec_change_since_prior", "spec_change_wow",
                    "comm_net", "small_net", "open_interest", "cot_index"):
            self.assertIsNone(r[key])
        self.assertEqual(r["history"], [["2023-02-28", 1], ["2024-02-22", 0]])
        self.assertFalse(r["history_complete"])

    def test_ambiguous_contract_or_date_is_rejected(self):
        row = report("2026-12-21", 10)
        with self.assertRaises(ValueError):
            gold([row, row])
        with self.assertRaises(ValueError):
            gold([{**row, "cftc_contract_market_code": "084691"}])

    @patch.object(data, "COT_MARKETS", data.COT_MARKETS[:3])
    @patch.object(data, "fetch_json")
    def test_batch_reuses_only_cached_rows_with_matching_codes(self, cftc):
        cftc.return_value = [report("2026-12-21", 11), report("2025-12-21", 12)]
        old = [{"name": "Silver", "contract_code": "084691"}, {"name": "Copper"}]
        markets, _, status = data.fetch_cot(old)
        self.assertEqual(cftc.call_count, 1)
        self.assertIn("partial", status)
        self.assertEqual([r["name"] for r in markets], ["Gold", "Silver"])
        self.assertTrue(markets[1]["cached"])
        self.assertNotIn("cached", old[0])
