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

    def test_news_topics_distinguish_indices_and_whole_words(self):
        for title, category in (
            ("Morocco stocks higher at close of trade, Moroccan All Shares up", "Markets"),
            ("Is the stock market open on Christmas?", "Markets"),
            ("Golden State Warriors parent company stake sold", "Companies"),
            ("Trade balance and inventories", "Macro"),
            ("Silver and oil prices rise", "Commodities"),
            ("Spoilers for a new show", "Other"),
        ):
            self.assertEqual(data.categorise(title), category)

    def test_news_deduplicates_article_links_and_rejects_credentials(self):
        self.fetch.return_value = (
            b"<rss><item><title>First</title><link>https://example.org/story</link></item>"
            b"<item><title>Second</title><link>https://example.org/story#other</link></item>"
            b"<item><title>Unsafe</title><link>https://user@example.org/news</link></item></rss>")
        with patch.object(data, "NEWS_FEEDS", [("Wire", "")]):
            rows, _, _ = data.fetch_news()
        self.assertEqual([r["title"] for r in rows], ["First"])

    def test_polymarket_probability_names_the_correct_outcome(self):
        base = {"question": "Winner", "active": True, "closed": False,
                "acceptingOrders": True, "slug": "winner", "bestBid": .39, "bestAsk": .41,
                "endDate": "2099-01-01T00:00:00Z"}
        self.json.return_value = [{"title": "Race", "slug": "race", "active": True, "volume24hr": 500, "markets": [
            dict(base, id=1, outcomes=["Yes", "No"], outcomePrices=[0.1, 0.9], volume24hr=1),
            dict(base, id=2, outcomes='["A","B"]', outcomePrices='["0.4","0.6"]', volume24hr=2),
            dict(base, id=3, closed=True, outcomes=["X","Y"], outcomePrices=[0.4, 0.6], volume24hr=50),
            dict(base, id=4, outcomes=["A","B"], outcomePrices=[1,0], volume24hr=40),
            dict(base, id=5, acceptingOrders=False, outcomes=["Yes","No"], outcomePrices=[.9,.1], volume24hr=35),
        ]}]
        events, _ = data.fetch_polymarket()
        self.assertEqual(events[0]["outcome"], "A")
        self.assertEqual(events[0]["probability_pct"], 40)
        self.assertEqual(events[0]["market_id"], "2")
        self.assertEqual(events[0]["volume_24h"], 2)
        self.assertEqual(events[0]["event_volume_24h"], 500)

    def test_kalshi_checks_both_sides_and_all_pages_before_ranking(self):
        row = {"title":"Test","ticker":"TEST-A","status":"active","close_time":"2099-01-01T00:00:00Z",
               "yes_bid_dollars":".2","yes_ask_dollars":".3","yes_bid_size_fp":"4",
               "yes_ask_size_fp":"2","volume_24h_fp":"1"}
        self.json.side_effect = [
            {"markets":[row,dict(row,ticker="TEST-B",yes_bid_dollars="0"),
                        dict(row,ticker="TEST-C",yes_ask_size_fp="0")],"cursor":"next page"},
            {"markets":[dict(row,ticker="TEST-D",volume_24h_fp="250.5"),
                        dict(row,ticker="TEST-E",close_time="2020-01-01T12:00:00Z")]}]
        with patch.object(data,"KALSHI_SERIES",["TEST"]):
            markets, _ = data.fetch_kalshi()
        self.assertEqual([x["ticker"] for x in markets], ["TEST-D", "TEST-A"])
        self.assertIn("cursor=next+page",self.json.call_args.args[0])
        self.assertEqual(markets[0]["probability_pct"],25)
        self.assertIn("24h volume below 10",markets[1]["flags"])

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
        self.assertTrue(events[0]["actual_cached"])

    def test_calendar_skips_future_holidays_ambiguous_release_keys_and_placeholders(self):
        base = {"title": "GDP q/q", "country": "USD", "date": "1970-01-01T00:00:00Z"}
        events = [base, dict(base, title="GDP q-q"), dict(base, country="EUR", impact="Holiday"),
                  dict(base, country="GBP"), dict(base, date="2099-01-01T00:00:00Z")]
        self.json.side_effect = [events, {"actualsV2": {
            "0|USD|gdp qq": "1.2%", "0|EUR|gdp qq": "3%",
            "0|GBP|gdp qq": "N/A", "4070908800|USD|gdp qq": "4%"}}]
        rows, _, _ = data.fetch_calendar()
        self.assertTrue(all(row["actual"] == "" for row in rows))

    def test_calendar_does_not_use_currency_blind_or_early_actuals(self):
        event = {"title": "GDP q/q", "country": "USD", "date": "1970-01-01T00:00:01Z"}
        self.json.side_effect = [[event], {"actuals": {"1|gdp qq": "2%"}},
                                 [event], {"updated": "1970-01-01T00:00:00Z",
                                           "actualsV2": {"1|USD|gdp qq": "1%"}}]
        for _ in range(2):
            rows, _, _ = data.fetch_calendar()
            self.assertEqual(rows[0]["actual"], "")


if __name__ == "__main__":
    unittest.main()
