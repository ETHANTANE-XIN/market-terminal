"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const source = readFileSync(require.resolve("../updates.js"), "utf8");
const at = Date.parse("2026-11-02T15:00:00Z");
const minute = 60000;
const iso = offset => new Date(at + offset * minute).toISOString();

function harness(news = [], calendar = []) {
  const h = {data: {news, calendar}, calls: [], changes: [], checks: [], now: at,
    CNBC: [], MarketWatch: [], PipAtlas: {updated: iso(0), actualsV2: {}}};
  // Node does not provide DOMParser. Fixtures model the RSS fields read by the browser.
  class DOMParser {
    parseFromString(body) {
      return {
        querySelector: () => body === "invalid",
        querySelectorAll: () => body.map(row => ({
          querySelector: field => row[field] == null ? null : {textContent: row[field]}
        }))
      };
    }
  }
  const context = {
    Date: class extends Date { static now() { return h.now; } },
    URL, AbortController, DOMParser,
    setTimeout() {}, clearTimeout() {},
    setInterval(fn) { h.tick = fn; return 1; },
    clearInterval() { h.tick = null; },
    async fetch(url, options) {
      const name = url.includes("cnbc.com") ? "CNBC" :
        url.includes("dowjones.io") ? "MarketWatch" : "PipAtlas";
      h.calls.push({name, options});
      const body = await h[name];
      return {ok: body !== null, text: () => body, json: () => body};
    }
  };
  vm.runInNewContext(source, context);
  h.client = context.createUpdates(() => h.data, (...args) => h.changes.push(args), (...args) => h.checks.push(args));
  h.next = minutes => { h.now += minutes * minute; return h.tick(); };
  h.count = name => h.calls.filter(c => c.name === name).length;
  return h;
}

const story = (title, time = 0, link = "https://example.com/" + title) =>
  ({title, link, pubDate: iso(time)});
const event = (country, extra) => ({
  date: "2026-11-02T10:00:00-05:00", title: " GDP q/q ", country, actual: "",
  forecast: "3.2%", previous: "3.1%", impact: "High", ...extra
});

function render(data) {
  const context = vm.createContext({URL, data,
    Date: class extends Date { static now() { return Date.parse("2026-12-25T16:00:00Z"); } }
  });
  const run = code => vm.runInContext(code, context);
  run(readFileSync(require.resolve("../app.js"), "utf8"));
  run(source);
  run("DATA = data");
  return run;
}

test("headlines keep the publisher's wording, label unzoned times and annotate only the audited story", () => {
  const news = [{
    title:"Morocco stocks higher at close of trade; Moroccan All Shares up 0.35%",
    link:"https://www.investing.com/news/stock-market-news/morocco-stocks-higher-at-close-of-trade-moroccan-all-shares-up-035-5104099",
    published:"2026-12-25 15:10:03", source:"Investing.com", category:"Companies"
  }];
  const run = render({news});
  const html = run('newsCategory = "Markets"; newsList(newsMatches())');
  assert.ok(html.includes(news[0].title));
  assert.match(html, /time zone unspecified/);
  assert.match(html, /casablanca-bourse\.com/);
  assert.match(html, /0\.23% decline/);
  assert.match(run('newsTime("Fri, 25 Dec 2026 20:30:00 GMT")'), /26.*04:30 SGT/);
  news[0].published = "2026-12-26 15:10:03";
  assert.doesNotMatch(run("newsList(DATA.news)"), /0\.23% decline/);
  assert.equal(run('headlineCategory("Golden State Warriors parent company is sold")'), "Companies");
  assert.equal(run('headlineCategory("Is the stock market open?")'), "Markets");
  assert.equal(run('headlineCategory("The Secret Santa debate")'), "Other");
});

test("calendar labels all-day holidays and non-numeric announcements without polling for results", async () => {
  const calendar = [
    event("EUR", {impact:"Holiday",title:"French Bank Holiday"}),
    event("JPY", {title:"BOJ Gov Ueda Speaks",forecast:"",previous:""})
  ];
  const h = harness([],calendar);
  await h.client.start();
  await h.client.refresh();
  assert.equal(h.count("PipAtlas"), 0);
  const run = render({calendar});
  const html = run("viewCal()");
  assert.match(html, /All day/);
  assert.match(html, /Non-numeric/);
  assert.doesNotMatch(html, /No result/);
  assert.match(run("calendarPreview()"), /Non-numeric/);
});

test("calendar applies units by currency and preserves dated revisions separately from prior feed values", () => {
  const home = event("USD", {date:"2026-12-23T10:00:00-05:00", title:"New Home Sales",
    actual:"562K", previous:"701K", forecast:"655K"});
  const run = render({calendar:[home, event("USD",{title:"Final GDP q/q"}), event("GBP",{title:"Final GDP q/q"})]});
  const html = run("viewCal()");
  assert.match(html, /seasonally adjusted annual rate/);
  assert.match(html, /701K.*newressales_202611\.pdf.*Revised 632K/);
  assert.equal(html.match(/annualized/g).length, 1);
  home.country = "CAD";
  assert.equal(run("priorReading(DATA.calendar[0])"), "701K");
  home.country = "USD";
  home.date = "2026-11-23T10:00:00-05:00";
  assert.equal(run("priorReading(DATA.calendar[0])"), "701K");
  home.date = "2026-12-23T10:00:00-05:00";
  home.previous = "632K";
  assert.equal(run("priorReading(DATA.calendar[0])"), "632K");
});

test("ambiguous release keys and missing-value placeholders never become actuals", async () => {
  const h = harness([], [event("USD"),event("USD", {title:"GDP q-q"}),event("CAD")]);
  h.PipAtlas = {updated:iso(0), actualsV2:{
    [at/1000 + "|USD|gdp qq"]:"2%", [at/1000 + "|CAD|gdp qq"]:"—"
  }};
  await h.client.start();
  assert.deepEqual(h.data.calendar.map(r => r.actual), ["", "", ""]);
  assert.equal(h.changes.length, 0);
});

test("RSS merges current headlines, deduplicates titles and links, and keeps safe HTTP links only", async () => {
  const other = {title: "Five markets", source: "Investing.com", published: iso(-2), link: "https://example.org/"};
  const h = harness([other]);
  h.CNBC = [story("Gold", -1), story("GOLD", -2), story("Oil", -3, "https://example.com/Gold"),
    story("Nvidia", 0), story("Bad", 0, "javascript:alert(1)"), story("Bad2", 0, "https://user:pass@example.com"),
    story("Bad3", 0, "/example"), {title: "No publication date", link: "https://example.com/news"}];
  h.MarketWatch = [story("Fed", 0), story("Risk", -3)];
  await h.client.start();
  assert.deepEqual(Array.from(h.data.news, x => x.title), ["Nvidia", "Fed", "Gold", "Five markets", "Risk"]);
  assert.deepEqual(Array.from(h.data.news, x => x.category), ["Companies", "Macro", "Commodities", undefined, "Markets"]);
  assert.equal(h.data.news[3], other);
  assert.deepEqual(h.changes.map(x => x.slice(0, 2)), [["news", "CNBC"], ["news", "MarketWatch"]]);
  const before = h.data.news;
  await h.next(2);
  assert.equal(h.data.news, before);
  assert.equal(h.changes.length, 2);
  h.CNBC = [story("Outdated", -4)];
  h.MarketWatch = "invalid";
  await h.next(2);
  assert.equal(h.data.news, before);
  assert.ok(h.checks.some(([name, time]) => name === "MarketWatch" && time === null));
});

test("RSS keeps at most 15 per source, newest first, and 60 total", async () => {
  const h = harness(Array.from({length: 46}, (_, n) => ({
    title: "Other " + n, link: "https://example.org/" + n, source: "Source " + (n % 4), published: iso(-100 - n)
  })));
  h.CNBC = Array.from({length: 20}, (_, n) => story("Stock" + n, n - 19));
  await h.client.start();
  assert.equal(h.data.news.length, 60);
  assert.equal(h.data.news.filter(n => n.source === "CNBC").length, 15);
  assert.equal(h.data.news[0].title, "Stock19");
  assert.equal(h.data.news[14].title, "Stock5");
});

test("calendar matches currency, exact release time and normalized title, preserving zero and published values", async () => {
  const h = harness([], [event("USD"), event("CAD"), event("GBP", {actual: "1%"}), event("AUD"),
    event("NZD", {date: iso(1)}), event("EUR", {impact: "Holiday"}), event("JPY", {title: "Prelim-CPI m/m"})]);
  const key = at/1000 + "|";
  h.PipAtlas = {updated: iso(0), actuals: {[key + "gdp qq"]: "99%"}, actualsV2: {
    [key + "USD|gdp qq"]: 0, [key + "CAD|gdp qq"]: " 2.3% ", [key + "GBP|gdp qq"]: "4%",
    [(at/1000 + 60) + "|NZD|gdp qq"]: "5%", [key + "EUR|gdp qq"]: "5%", [key + "JPY|prelimcpi mm"]: "0.2%"
  }};
  await h.client.start();
  assert.deepEqual(h.data.calendar.map(e => e.actual), ["0", "2.3%", "1%", "", "", "", "0.2%"]);
  assert.deepEqual(h.changes, [["calendar", "PipAtlas", iso(0)]]);
  h.PipAtlas = {updated: iso(2), actualsV2: {}};
  await h.next(2);
  h.PipAtlas = {updated: iso(1), actualsV2: {[key + "AUD|gdp qq"]: "5%"}};
  await h.next(1);
  assert.equal(h.data.calendar[3].actual, "");
  assert.equal(h.changes.length, 1);
});

test("throttles manual and scheduled checks, polling calendar only around unreleased results", async () => {
  const h = harness([], [event("USD", {date: iso(1)})]);
  await h.client.start();
  await h.client.start();
  await h.client.refresh();
  assert.equal(h.calls.length, 2);
  await h.next(1);
  assert.equal(h.count("PipAtlas"), 1);
  assert.equal(h.count("CNBC"), 1);
  await h.next(1);
  assert.equal(h.count("PipAtlas"), 2);
  assert.equal(h.count("CNBC"), 2);
  await h.next(31);
  assert.equal(h.count("PipAtlas"), 2);
  await h.client.refresh();
  await h.client.refresh();
  assert.equal(h.count("PipAtlas"), 3);
});

test("independent failures back off, stop aborts and late responses cannot overwrite a replacement snapshot", async () => {
  const h = harness();
  h.CNBC = null;
  h.MarketWatch = [story("Markets")];
  await h.client.start();
  assert.equal(h.data.news[0].source, "MarketWatch");
  await h.next(1);
  await h.client.refresh();
  assert.equal(h.count("CNBC"), 1);
  assert.equal(h.count("MarketWatch"), 2);
  h.CNBC = [story("New")];
  const waiting = h.next(2);
  const previous = h.data;
  h.data = {news: [], calendar: []};
  await waiting;
  assert.equal(previous.news.length, 1);
  assert.equal(h.data.news.length, 0);
  const pending = h.next(2);
  h.client.stop();
  await pending;
  assert.equal(h.tick, null);
  assert.ok(h.calls.slice(-2).every(c => c.options.signal.aborted));
  assert.equal(h.data.news.length, 0);
});
