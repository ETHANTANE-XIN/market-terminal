"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

function render(options) {
  const context = vm.createContext({ options });
  vm.runInContext(readFileSync(require.resolve("../app.js"), "utf8"), context);
  return vm.runInContext("DATA = { options }; viewOpt()", context);
}

test("options separate SPX settlements, timestamps, straddle mids and official changes", () => {
  const session = { expiry: "2026-12-28", root: "SPXW" };
  const html = render({
    market: { vix: { price: 14.82, as_of: "2026-12-24", change_pct: -5.4847 },
              vix_percentile_1y: 4.4, pcr_latest: { date: "2026-12-24", total: 0.61 } },
    chains: { SPX: { symbol: "SPX", as_of: "2026-12-24T13:20:00", spot: 7430.93,
      calculated_at: "2026-12-26T00:48:20Z",
      expiries: [{ ...session, root: "SPXO", expected_move: 4.505 }, session],
      delta_chain: { ...session, rows: [{ strike: 7430, put_delta: 0 }] },
      unusual_volume: [{ ...session, type: "<script>" }] } }
  });
  for (const text of ["SPXO AM", "SPXW PM", "4.505", "13:20:00 ET", "2026-12-24 close",
                      "4.4%", "-5.48%", "&lt;script&gt;", "0.000", "0.61"])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /NaN|undefined|<script>|market-wide|bearish bets/i);
});

test("unavailable chain and ratios produce placeholders without misleading zero values", () => {
  const html = render({});
  assert.match(html, /No chain data/);
  assert.doesNotMatch(html, /NaN|undefined|0\.00%|id="jump-chain"/);
});

test("cache status appears beside the relevant volatility index and options chain", () => {
  const html = render({
    market: { vix: { price: 15, as_of: "2026-12-21", cached: true } },
    chains: { SPY: { symbol: "SPY", label: "SPY ETF", cached: true } }
  });
  assert.match(html, /Cached · 2026-12-21 close/);
  assert.match(html, /SPY ETF · Cached/);
  assert.match(html, /Cached chain/);
});

test("unknown years show the settlement assumption and calendar reference", () => {
  const html = render({ chains: { SPY: { symbol: "SPY", early_close_calendar_known: false,
    calculated_at: "2028-12-21T14:00:00-05:00" } } });
  assert.match(html, /unverified for this year/);
  assert.match(html, /assumes a 16:00 ET close/);
  assert.match(html, /13:00 ET/);
  assert.match(html, /https:\/\/www\.cboe\.com\/about\/hours\/us-options\//);
});
