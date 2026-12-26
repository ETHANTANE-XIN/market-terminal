"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

// Freeze time just after midnight in Singapore. Keep the initial network
// request pending so every check uses only its fixture.
function terminal(data) {
  const target = { addEventListener() {} };
  const context = vm.createContext({
    URL, AbortController, data,
    Date: class extends Date { static now() { return Date.parse("2026-01-02T16:05:00Z"); } },
    document: { ...target, getElementById: () => target, querySelector: () => target }, window: target,
    fetch: () => new Promise(() => {}), setTimeout() {}, setInterval() {}
  });
  const run = code => vm.runInContext(code, context);
  for (const file of ["app.js", "live.js", "terminal.js"]) run(readFileSync(require.resolve("../" + file), "utf8"));
  run("DATA = data");
  return run;
}

test("search handles commands, symbols shared by charts and options, and scoped searches", () => {
  const run = terminal({
    quotes: [{ symbol: "SPY", label: "SPY ETF" }, { symbol: "^GSPC", label: "S&P 500" }],
    options: { chains: { SPY: { symbol: "SPY", label: "SPY ETF" } } }
  });
  assert.equal(run('search("econ")[0].page'), "CAL");
  assert.equal(run('search("spy")[0].page'), "OPT");
  assert.equal(run('search(" cht   spy ")[0].page'), "CHT");
  assert.equal(run('search("gspc")[0].symbol'), "^GSPC");
  assert.equal(run('search("OPT GSPC").length'), 0);
});

test("news combines the category and publisher filters, escaping untrusted headlines", () => {
  const run = terminal({ news: [
    { source: "Wire", category: "Macro", title: "<img>", link: "javascript:alert(1)" },
    { source: "Wire", category: "Markets", title: "Stocks" },
    { source: "Desk", category: "Macro", title: "Rates" }
  ] });
  const html = run('newsCategory = "Macro"; newsQuery = " wire "; newsList(newsMatches())');
  assert.match(html, /&lt;img&gt;/);
  assert.doesNotMatch(html, /<img|javascript:|Stocks|Rates/);
});

test("calendar filters use Singapore days and preserve zero as a reported result", () => {
  const event = { impact: "High", country: "USD" };
  const run = terminal({ calendar: [
    { ...event, date: "2026-01-02T15:59:00Z", title: "Yesterday" },
    { ...event, date: "2026-01-02T16:00:00Z", title: "Midnight", actual: 0 },
    { ...event, date: "2026-01-02T16:15:00Z", title: "Scheduled" }
  ] });
  const today = run('calFilter.when = "today"; viewCal()');
  assert.doesNotMatch(today, /Yesterday/);
  assert.match(today, /Midnight/);
  assert.match(today, /<strong>0<\/strong>/);
  assert.match(today, /Reported/);
  const upcoming = run('calFilter.when = "upcoming"; viewCal()');
  assert.doesNotMatch(upcoming, /Yesterday|Midnight/);
  assert.match(upcoming, /Scheduled/);
  assert.match(upcoming, /in 10m/);
});

test("one month of chart history clamps to the last day of February", () => {
  const run = terminal({});
  assert.equal(run('recentHistory([["2024-02-28",1],["2024-02-29",2],["2024-03-31",3]],1)[0][0]'), "2024-02-29");
});
test("Polymarket shows a different midpoint separately and hides elapsed markets",()=>{
  const m={market:"Contract",outcome:"Yes",market_id:"1",provider_updated:"2026-01-02T16:01:00Z",
    end_date:"2026-02-01T00:00:00Z",probability_pct:18.25,bid:.173,ask:.193};
  const run=terminal({meta:{sources:{sentiment:{updated_at:m.provider_updated}}},
    sentiment:{polymarket:[m,{...m,market:"Expired contract",end_date:m.provider_updated}]}});
  const html=run("viewSent()");
  assert.match(html,/Provider price/);
  assert.match(html,/18\.25%<small>Midpoint 18\.3%/);
  assert.match(html,/Updated .*00:01 SGT/);
  assert.doesNotMatch(html,/Expired contract/);
  m.probability_pct=18.3;
  assert.doesNotMatch(run("viewSent()"),/<small>Midpoint/);
});
