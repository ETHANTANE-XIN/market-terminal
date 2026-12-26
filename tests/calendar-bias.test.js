"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");
const app = readFileSync(require.resolve("../app.js"), "utf8");
const updates = readFileSync(require.resolve("../updates.js"), "utf8");
const now = Date.parse("2026-12-23T16:01:00Z");
const event = (title, actual, forecast, options = {}) => ({
  title, actual, forecast, country:"USD", impact:"High",
  date:"2026-12-23T15:00:00Z", ...options
});
function terminal(calendar = []) {
  const data = {calendar};
  const context = vm.createContext({
    data, URL, Date:class extends Date { static now() { return now; } }
  });
  const run = code => vm.runInContext(code, context);
  run(app);
  run(updates);
  run("DATA = data");
  return {run, data, bias:context.releaseBias};
}

test("growth and employment compare the actual to forecast, independent of the previous reading", () => {
  const {bias} = terminal();
  const gdp = bias(event("Final GDP q/q", "0.6%", "0.7%", {country:"GBP", previous:"0.4%"}));
  assert.equal(gdp.kind, "bear");
  assert.equal(gdp.subject, "GBP");
  assert.match(gdp.reason, /below forecast.*0\.6%.*0\.7%/);
  assert.equal(bias(event("GDP m/m", "0.20%", "0.2%", {country:"CAD"})).kind, "flat");
  assert.equal(bias(event("Consumer Confidence", "-16", "-17", {country:"EUR"})).kind, "bull");
  assert.equal(bias(event("Richmond Manufacturing Index", 0, "0")).kind, "flat");
  assert.equal(bias(event("Non-Farm Employment Change", "+201K", "0.2M")).kind, "bull");
  assert.equal(bias(event("New Home Sales", "1,000K", "1M")).kind, "flat");
  assert.equal(bias(event("Unemployment Claims", "181K", "190K")).kind, "bull");
  assert.equal(bias(event("Unemployment Rate", "2.5%", "2.4%", {country:"JPY"})).kind, "bear");
});

test("inventory surprises target the commodity and compare signed changes", () => {
  const {bias} = terminal();
  const oil = bias(event("Crude Oil Inventories", "0.8M", "-0.9M"));
  assert.equal(oil.kind, "bear");
  assert.equal(oil.subject, "Crude oil");
  assert.equal(bias(event("Crude Oil Inventories", "1M", "2M")).kind, "bull");
  const gas = bias(event("Natural Gas Storage", "−101B", "-100B"));
  assert.equal(gas.kind, "bull");
  assert.equal(gas.subject, "Natural gas");
  assert.equal(bias(event("Natural Gas Storage", "-98B", "-100B")).kind, "bear");
});

test("ambiguous subjects, invalid units, missing forecasts, cached and early data have no signal", () => {
  const {bias, data} = terminal();
  const gdp = event("GDP q/q", "0.2%", "0.1%", {previous:"0.3%"});
  for (const title of ["Final GDP Price Index q/q", "Core CPI m/m", "Cash Rate",
    "CB Consumer Confidence", "Unemployment Claims", "BOJ Gov Ueda Speaks"]) {
    assert.equal(bias({...gdp, title}).kind, "none", title);
  }
  for (const change of [{actual_cached:true}, {cached:true}, {impact:"Holiday"},
    {country:"ALL"}, {date:"bad"}, {date:"2026-12-23T16:01:01Z"}, {date:"2026-12-23T15:00:00"},
    {forecast:null}, {forecast:""}, {actual:"N/A"}, {actual:"0.2M"}, {actual:"0.2% (rev)"},
    {forecast:"1,1%"}, {actual:Infinity}, {actual:"2", forecast:"3"}]) {
    const result = bias({...gdp,...change});
    assert.equal(result.kind, "none", JSON.stringify(change));
    assert.ok(result.reason && !result.subject);
  }
  data.meta = {sources:{calendar:{status:"stale (kept previous data)"}}};
  assert.equal(bias(gdp).kind, "none");
});

test("the summary and event badges use the same Singapore day, impact and currency filters", () => {
  const {run} = terminal([
    event("GDP q/q", "0.5%", "0.4%", {country:"GBP"}),
    event("Unemployment Rate", "2.5%", "2.4%", {country:"JPY", impact:"Low"}),
    event("GDP m/m", "0.2%", "0.2%", {country:"CAD", date:"2026-12-23T16:00:00Z"}),
    event("Crude Oil Inventories", "0.8M", "-0.9M", {date:"2026-12-23T17:00:00Z"})
  ]);
  const counts = html => Array.from(html.matchAll(/class="bias-count" data-direction="(\w+)"/g), m => m[1]);
  const all = run("viewCal()");
  assert.deepEqual(counts(all), ["bull","bear","flat","none"]);
  assert.match(all, /Bullish<span class="bias-subject">GBP/);
  assert.match(all, /Bearish<span class="bias-subject">JPY/);
  assert.match(all, /Neutral<span class="bias-subject">CAD/);
  assert.deepEqual(counts(run('calFilter.impact = "High"; viewCal()')), ["bull","flat","none"]);
  assert.deepEqual(counts(run('calFilter.when = "today"; viewCal()')), ["flat","none"]);
  assert.deepEqual(counts(run('calFilter.currency = "CAD"; viewCal()')), ["flat"]);
  const next = run('calFilter.currency = "All"; calFilter.when = "upcoming"; viewCal()');
  assert.deepEqual(counts(next), ["none"]);
  assert.doesNotMatch(next, /class="direction"|0\.8M/);
});
