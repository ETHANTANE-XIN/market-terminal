"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

function render(options, quotes, selected = "SPY") {
  const target = {addEventListener(){}};
  const context = vm.createContext({options, quotes, selected, window:target,
    document:{...target, getElementById:()=>target}});
  for (const file of ["app.js","live.js"]) {
    vm.runInContext(readFileSync(require.resolve("../" + file), "utf8"), context);
  }
  return vm.runInContext("DATA = { options, quotes }; optSymbol = selected; viewOpt()", context);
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

test("selected option context follows the exact underlying at both ends of the page", () => {
  const chains = {
    SPY: {symbol:"SPY", net_gex:-500, pcr_volume:2},
    SPX: {symbol:"SPX", net_gex:500, pcr_volume:0.25}
  };
  const as_of = new Date().toISOString();
  const quotes = [
    {symbol:"SPY",label:"SPY ETF",change_pct:1.25,price:500,as_of},
    {symbol:"^GSPC",label:"S&P 500",change_pct:-0.75,price:5500,as_of}
  ];
  const spx = render({chains},quotes,"SPX");
  const spy = render({chains},quotes,"SPY");
  assert.equal(spx.match(/SPX underlying price/g)?.length,2);
  assert.equal(spx.match(/data-context-symbol="\^GSPC"/g)?.length,2);
  assert.equal(spx.match(/Day · Yahoo · [^<]*SGT/g)?.length,2);
  assert.equal(spx.match(/Bearish/g)?.length,2);
  assert.equal(spx.match(/-0\.75%/g)?.length,2);
  assert.doesNotMatch(spx,/Bullish/);
  assert.equal(spy.match(/Bullish/g)?.length,2);
  assert.equal(spy.match(/data-context-symbol="SPY"/g)?.length,2);
  assert.match(spy,/\+1\.25%/);
  assert.match(spy,/gamma exposure alone cannot establish direction/);
});

test("IWM never borrows a different quote or infers direction from gamma and option volume", () => {
  const chains = {IWM:{symbol:"IWM", spot:211, net_gex:10e6, pcr_volume:3}};
  const as_of = new Date().toISOString();
  const html = render({chains},[{symbol:"SPY",change_pct:4,price:600,as_of}],"IWM");
  assert.equal(html.match(/No signal/g)?.length,2);
  assert.doesNotMatch(html,/Bullish|Bearish|Neutral|\+4\.00%/);
  const flat = render({chains},[{symbol:"IWM",label:"IWM ETF",change_pct:0,price:211,as_of}],"IWM");
  assert.equal(flat.match(/Neutral/g)?.length,2);
  const cached = render({chains},[{symbol:"IWM",label:"IWM ETF",change_pct:2,price:211,as_of,cached:true}],"IWM");
  assert.equal(cached.match(/No signal/g)?.length,2);
});
