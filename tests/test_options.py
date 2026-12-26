"""Offline Cboe contract eligibility, analytics and daily-close checks."""
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from scripts import fetch_data as data


NOW = datetime(2026, 12, 21, 11, tzinfo=timezone(timedelta(hours=-5)))


def contract(side, days=7, root="SPY", strike=100, **fields):
    date = (NOW + timedelta(days=days)).strftime("%y%m%d")
    return {"option": f"{root}{date}{side}{strike * 1000:08d}",
            "bid": 1.0, "ask": 1.5, "iv": 0.3, "volume": 100,
            "open_interest": 10, "gamma": 0.01,
            "delta": 0.25 if side == "C" else -0.25, **fields}


def analyse(rows, symbol="SPY", when=NOW):
    payload = {"timestamp": "2026-12-22 02:00:00",
               "data": {"current_price": 100, "iv30": 15.6, "options": rows,
                        "last_trade_time": "2026-12-21T10:45:00"}}
    with (patch.object(data, "fetch_json", return_value=payload),
          patch.object(data, "_exchange_now", return_value=when)):
        return data.analyse_chain(symbol, symbol)


class ChainTests(unittest.TestCase):
    def test_expired_binary_adjusted_and_duplicate_contracts_do_not_enter_totals(self):
        call = contract("C", volume=501)
        result = analyse([contract("C", root="B1SPY", volume=9999),
                          contract("P", root="SPY1", volume=8888),
                          contract("P", days=-1, volume=7777),
                          call, call, contract("P", volume=500)])
        self.assertEqual(result["pcr_volume"], 1.0)
        self.assertEqual(result["expiries"][0]["call_oi"], 10)
        self.assertEqual([r["volume"] for r in result["unusual_volume"]], [501])
        self.assertEqual(result["as_of"], "2026-12-21T10:45:00")
        self.assertEqual(result["iv30"], 15.6)
        self.assertEqual(result["delta_chain"]["rows"][0]["put_iv"], 30)

    def test_spx_series_cannot_pair_am_calls_with_pm_puts(self):
        rows = [contract("C", root="SPXO"), contract("P", root="SPXW"),
                contract("C", root="SPX", days=0, volume=1234),
                contract("P", root="SPXW", days=0, volume=900)]
        result = analyse(rows, "_SPX")
        self.assertEqual([e["root"] for e in result["expiries"]], ["SPXW", "SPXO", "SPXW"])
        self.assertTrue(all(e["expected_move"] is None for e in result["expiries"]))
        self.assertIsNone(result["skew"])
        self.assertEqual(result["unusual_volume"][0]["volume"], 900)
        after = analyse(rows, "_SPX", NOW.replace(hour=16))
        self.assertEqual(after["unusual_volume"], [])

    def test_cboe_half_day_cutoff_for_spxw_etf_and_equity(self):
        for session in ("2026-11-27", "2026-12-24", "2027-11-26"):
            close = datetime.fromisoformat(session + "T13:00:00-05:00")
            offset = (close.date() - NOW.date()).days
            for symbol, root in (("_SPX", "SPXW"), ("SPY", "SPY"), ("NVDA", "NVDA")):
                with self.subTest(session=session, symbol=symbol):
                    rows = [contract("C", days=offset, root=root, volume=600),
                            contract("P", days=offset + 7, root=root)]
                    before = analyse(rows, symbol, close - timedelta(seconds=1))
                    after = analyse(rows, symbol, close)
                    self.assertTrue(after["early_close_calendar_known"])
                    self.assertEqual(len(before["unusual_volume"]), 1)
                    self.assertEqual(after["unusual_volume"], [])
                    self.assertEqual(len(after["expiries"]), 1)

    def test_am_filter_is_independent_of_scheduled_early_close(self):
        rows = [contract("C", root="SPX", days=3),
                contract("P", root="SPXO", days=3), contract("P", root="SPXW", days=3)]
        opening = NOW.replace(day=24, hour=9, minute=30)
        before = analyse(rows, "_SPX", opening - timedelta(seconds=1))
        self.assertEqual(len(before["expiries"]), 3)
        after = analyse(rows, "_SPX", opening)
        self.assertEqual([r["root"] for r in after["expiries"]], ["SPXW"])

    def test_regular_close_and_unverified_calendar_fallback(self):
        for year, known in ((2026, True), (2027, True), (2028, False)):
            close = NOW.replace(year=year, hour=16)
            offset = (close.date() - NOW.date()).days
            rows = [contract("C", days=offset), contract("P", days=offset + 7)]
            before = analyse(rows, when=close - timedelta(seconds=1))
            self.assertEqual(before["early_close_calendar_known"], known)
            self.assertEqual(len(before["expiries"]), 2)
            self.assertEqual(len(analyse(rows, when=close)["expiries"]), 1)

    def test_missing_fields_are_distinct_from_measured_zero(self):
        result = analyse([contract("C", volume=None, open_interest=None, delta="NaN"),
                          contract("P", volume=0, delta=0, iv=0)])
        row = result["expiries"][0]
        self.assertIsNone(row["max_pain"])
        self.assertIsNone(row["call_oi"])
        self.assertIsNone(result["net_gex"])
        self.assertIsNone(result["pcr_oi"])
        self.assertIsNone(result["pcr_volume"])
        delta = result["delta_chain"]["rows"][0]
        self.assertEqual(delta["put_delta"], 0)
        self.assertIsNone(delta["call_delta"])
        self.assertIsNone(delta["put_iv"])
        self.assertEqual(row["put_volume"], 0)

    def test_straddle_uses_nearest_strike_same_series_and_two_usable_midpoints(self):
        rows = [contract("C", ask=1.01), contract("P", bid=3, ask=4),
                contract("P", days=8), contract("C", days=8, bid=2, ask=1),
                contract("C", days=9, strike=101), contract("P", days=9)]
        expiries = analyse(rows)["expiries"]
        self.assertEqual([e["expected_move"] for e in expiries], [4.505, None, None])

    def test_max_pain_returns_full_interval_for_flat_minimum(self):
        result = analyse([contract("C", strike=95), contract("P", strike=105),
                          contract("C", days=8, open_interest=0),
                          contract("P", days=8, open_interest=0)])
        first, second = result["expiries"]
        self.assertEqual((first["max_pain"], first["max_pain_high"]), (95, 105))
        self.assertIsNone(second["max_pain"])

    def test_gex_uses_15_percent_band_45_days_and_signed_extremes(self):
        rows = [contract("C", days=45, strike=115), contract("P", days=46),
                contract("P", strike=84), contract("P", strike=116)]
        positive = analyse(rows)
        self.assertEqual(positive["net_gex"], 1000)
        self.assertEqual(positive["call_wall"], 115)
        self.assertIsNone(positive["put_wall"])
        negative = analyse([contract("P", strike=85)])
        self.assertEqual(negative["put_wall"], 85)
        self.assertIsNone(negative["call_wall"])
        self.assertEqual(negative["net_gex"], -1000)

    def test_gex_rounds_once_after_summing_all_strikes(self):
        result = analyse([contract("C", strike=s, gamma=0.000004) for s in (99, 100, 101)])
        amounts = [r["gex"] for r in result["gex_by_strike"]]
        self.assertAlmostEqual(sum(amounts), 1.2)
        self.assertEqual(result["net_gex"], 1)

    def test_skew_searches_beyond_six_series_and_rejects_far_deltas(self):
        rows = [contract("C", days=i) for i in range(1, 7)]
        rows += [contract("C", delta=0.1), contract("P", delta=-0.9),
                 contract("P", days=8, iv=0.2078, delta=-0.236),
                 contract("C", days=8, iv=0.1821, delta=0.24)]
        result = analyse(rows)
        self.assertEqual(len(result["expiries"]), 6)
        self.assertEqual(result["skew"]["expiry"], "2026-12-29")
        self.assertEqual(result["skew"]["skew_vol_pts"], 2.57)


class IndexTests(unittest.TestCase):
    def test_stale_chain_and_index_are_identified_individually(self):
        cached = {"market": {"vix": {"price": 15}}, "chains": {"SPY": {"symbol": "SPY"}}}
        with (patch.object(data, "fetch_pcr_history", return_value=[{"date": "2026-12-18", "total": 1}]),
              patch.object(data, "fetch_vix_history", side_effect=RuntimeError()),
              patch.object(data, "_index_history", side_effect=RuntimeError()),
              patch.object(data, "fetch_index_quote", side_effect=RuntimeError()),
              patch.object(data, "analyse_chain", side_effect=RuntimeError()),
              patch.object(data, "OPTION_TICKERS", [("SPY", "SPY")]),
              patch.object(data.time, "sleep")):
            result, _, status = data.fetch_options(cached)
        self.assertIn("kept previous", status)
        self.assertTrue(result["market"]["vix"]["cached"])
        self.assertTrue(result["chains"]["SPY"]["cached"])
        self.assertNotIn("cached", cached["chains"]["SPY"])

    def test_holiday_rollover_uses_previous_session_close_and_trade_date(self):
        payload = {"timestamp": "2026-12-26 01:00:00", "data": {
            "last_trade_time": "2026-12-24T13:15:00", "current_price": 14.82,
            "price_change_percent": -5.803, "prev_day_close": 14.82}}
        with patch.object(data, "fetch_json", return_value=payload):
            quote = data.fetch_index_quote("_VIX")
        closes = [["2026-12-23", 15.68], ["2026-12-24", 14.82]]
        data._index_change(quote, closes)
        self.assertEqual(quote["as_of"], "2026-12-24")
        self.assertEqual(quote["prev_close"], 15.68)
        self.assertEqual(quote["change_pct"], -5.4847)

    def test_intraday_percentage_and_history_formats(self):
        csv = b"DATE,OPEN,HIGH,LOW,CLOSE\n12/21/2026,1,2,3,10\n12/18/2026,1,2,3,9"
        with patch.object(data, "fetch", return_value=csv) as fetch:
            rows = data.fetch_vix_history()
            self.assertEqual(rows, [["2026-12-18", 9], ["2026-12-21", 10]])
            self.assertEqual(data.fetch_vix_history(), rows)
            fetch.assert_called_once()
        quote = {"as_of": "2026-12-22T10:15:00", "price": 11}
        data._index_change(quote, rows)
        self.assertEqual(quote["change_pct"], 10)
        self.assertEqual(quote["as_of"], "2026-12-22T10:15:00")
        with patch.object(data, "fetch", return_value=b"DATE,SKEW\n12/18/2026,141.5"):
            self.assertEqual(data._index_history("SKEW"), [["2026-12-18", 141.5]])
