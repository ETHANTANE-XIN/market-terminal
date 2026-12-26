"""Offline regression checks for market snapshots. Run from the project root."""
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from scripts import fetch_data as data


class FetchTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(data.time, "sleep"))
        self.fetch = self.enterContext(patch.object(data, "fetch"))
        self.json = self.enterContext(patch.object(data, "fetch_json"))

    def test_daily_move_uses_provider_fields_instead_of_similar_prices(self):
        def result(**meta):
            row = {"meta": {"regularMarketPrice": 100, "chartPreviousClose": 35, **meta},
                   "timestamp": [86400, 172800],
                   "indicators": {"quote": [{"close": [90, 100]}]}}
            return {"chart": {"result": [row]}}

        symbols = [(s, s) for s in "ABCDE"]
        self.json.side_effect = [
            result(regularMarketChangePercent=1.234),
            result(regularMarketChangePercent=0),
            result(previousClose=80),
            result(),
            RuntimeError("feed offline"),
        ]
        with patch.object(data, "QUOTE_SYMBOLS", symbols):
            quotes, _, status = data.fetch_quotes([{"symbol": "E", "change_pct": -1}])
        self.assertEqual([q["change_pct"] for q in quotes], [1.23, 0, 25, None, -1])
        self.assertIn("kept previous", status)

    def test_news_order_deduplication_and_missing_dates(self):
        def feed(*stories):
            return ("<rss>" + "".join(
                f"<item><title>{name}</title><pubDate>{date}</pubDate>"
                f"<link>https://example.org/{name}</link></item>"
                for name, date in stories) + "</rss>").encode()

        self.fetch.side_effect = [
            feed(("Later", "Fri, 25 Dec 2026 11:00:00 +0800"), ("Undated", "")),
            feed(("First", "2026-12-25 10:00:00"), ("Later", "Fri, 25 Dec 2026 07:00:00 GMT")),
            feed(),
        ]
        with patch.object(data, "NEWS_FEEDS", [("A", ""), ("B", ""), ("C", "")]):
            stories, _, status = data.fetch_news()
        self.assertEqual(status, "partial")
        self.assertEqual([(s["title"], s["source"]) for s in stories],
                         [("First", "B"), ("Later", "B"), ("Undated", "A")])

    def test_news_partial_outage_marks_only_the_failed_feed_as_cached(self):
        self.fetch.side_effect = [RuntimeError(), b"<rss><item><title>New</title>"
                                  b"<link>https://example.org/news</link></item></rss>"]
        previous = [{"source": "A", "title": "Old"}, {"source": "B", "title": "Outdated"}]
        with patch.object(data, "NEWS_FEEDS", [("A", ""), ("B", "")]):
            stories, _, status = data.fetch_news(previous)
        self.assertIn("kept previous", status)
        self.assertEqual([s["title"] for s in stories], ["New", "Old"])
        self.assertTrue(stories[-1]["cached"])

    def test_polymarket_probability_names_the_correct_outcome(self):
        self.json.return_value = [{"markets": [
            {"outcomes": ["Yes", "No"], "outcomePrices": [0.1, 0.9], "volume24hr": 1},
            {"outcomes": '["A","B"]', "outcomePrices": '["0.4","0.6"]', "volume24hr": 2},
        ]}]
        events, _ = data.fetch_polymarket()
        self.assertEqual(events[0]["outcome"], "A")
        self.assertEqual(events[0]["probability_pct"], 40)

    def test_option_chain_needs_both_legs_and_ignores_expired_gamma(self):
        today = datetime.now(timezone.utc).date()

        def option(days, side, strike, bid=1):
            expiry = (today + timedelta(days=days)).strftime("%y%m%d")
            return {"option": f"ABC{expiry}{side}{strike * 1000:08d}",
                    "bid": bid, "ask": 3, "open_interest": 10, "gamma": 0.01}

        options = [option(-7, "C", 105), option(7, "C", 100),
                   option(14, "P", 100), option(14, "C", 100),
                   option(21, "P", 100, bid=0), option(21, "C", 100)]
        self.json.return_value = {"data": {"current_price": 100, "options": options}}
        chain = data.analyse_chain("ABC", "Test")
        self.assertEqual([r["expected_move"] for r in chain["expiries"]], [None, 4, None])
        self.assertEqual([r["strike"] for r in chain["gex_by_strike"]], [100])

    def test_single_index_outage_retains_chains_and_other_indices(self):
        self.fetch.return_value = b"date,o,h,l,c\n12/10/2026,1,2,3,4"
        latest = {"date": "2026-12-10", "total": 0.8}
        older = {"date": "2026-12-09", "total": 1}
        previous = {"market": {"skew": {"price": 120}, "pcr_history": [latest]}}
        with (patch.object(data, "fetch_pcr_history", return_value=[older]),
              patch.object(data, "fetch_index_quote",
                           side_effect=[RuntimeError(), {"price": None}, {"price": 90}]),
              patch.object(data, "OPTION_TICKERS", [("ABC", "Test")]),
              patch.object(data, "analyse_chain", return_value={"symbol": "ABC"})):
            result, _, status = data.fetch_options(previous)
        self.assertIn("kept previous", status)
        self.assertIsNone(result["market"]["vix"])
        self.assertEqual(result["market"]["skew"]["price"], 120)
        self.assertEqual(result["market"]["vvix"]["price"], 90)
        self.assertEqual(result["market"]["pcr_latest"], latest)
        self.assertEqual(result["market"]["pcr_history"], [older, latest])
        self.assertIn("ABC", result["chains"])

    def test_calendar_normalizes_release_names_and_keeps_zero(self):
        base = {"title": "GDP q/q", "country": "USD", "date": "1970-01-01T01:00:00+01:00"}
        rows = [base, dict(base, country="CAD"), dict(base, title="1-y Loan Prime Rate")]
        self.json.side_effect = [rows, {
            "actualsV2": {"0|USD|gdp qq": 0, "0|USD|1y loan prime rate": "2.0%"},
            "actuals": {"0|gdp qq": "3%"},
        }]
        events, _, _ = data.fetch_calendar()
        self.assertEqual([e["actual"] for e in events], ["0", "", "2.0%"])

    def test_calendar_fallback_is_currency_specific(self):
        base = {"title": "GDP q/q", "country": "USD", "date": "1970-01-01T00:00:00Z"}
        self.json.side_effect = [[base, dict(base, country="CAD")], RuntimeError()]
        events, _, status = data.fetch_calendar([dict(base, actual="1.1%")])
        self.assertIn("kept previous", status)
        self.assertEqual([e["actual"] for e in events], ["1.1%", ""])


if __name__ == "__main__":
    unittest.main()
