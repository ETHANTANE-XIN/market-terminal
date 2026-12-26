"use strict";

// Run with "node tests/validate_snapshot.js" or pass the staged Pages directory.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const dir = process.argv[2] || path.join(__dirname, "..");
const assets = ["app.js", "charts.js", "terminal.js", "crypto.js", "yahoo.js",
  "updates.js", "live.js", "styles.css", "mark.svg"];
const files = ["index.html", "data.json", ...assets];

function read(file) {
  const content = fs.readFileSync(path.join(dir, file), "utf8");
  assert(content.trim(), file + " is empty");
  // Check common credentials without printing any matching content to the log.
  const secret = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_)\w{30,}|https?:\/\/[^/\s"<>]+:[^/\s"<>]+@/i;
  assert(!secret.test(content), "Possible credential in " + file);
  return content;
}

const site = Object.fromEntries(files.map(file => [file, read(file)]));
const references = new Set();
for (const [, ref] of site["index.html"].matchAll(/<(?:script|link|img)\b[^>]*?\s(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
  const file = ref.split(/[?#]/)[0].replace(/^\.\//, "");
  assert(assets.includes(file), "Unexpected or non-relative asset in index.html");
  references.add(file);
}
for (const file of assets) assert(references.has(file), "Missing reference to " + file);

const d = JSON.parse(site["data.json"]);
const text = value => typeof value === "string" && value.trim().length > 0;
const record = value => value && typeof value === "object" && !Array.isArray(value);
const date = value => text(value) && Number.isFinite(Date.parse(value));
const recorded = value => date(value) && Date.parse(value) <= Date.now();
const series = points => Array.isArray(points) && points.every(point =>
  Array.isArray(point) && point.length === 2 && date(point[0]) && Number.isFinite(point[1]));
function rows(values, name, valid) {
  assert(Array.isArray(values), name + " must be an array");
  values.forEach((row, index) => assert(record(row) && valid(row), name + " invalid row " + index));
}

assert(recorded(d.meta?.generated_at), "Invalid or future snapshot timestamp");
if (process.argv.includes("--require-version") || fs.existsSync(path.join(dir, "version.json"))) {
  assert.deepEqual(JSON.parse(read("version.json")), {generated_at: d.meta.generated_at},
    "version.json must match data.json");
}
for (const key of ["quotes", "news", "sentiment", "cot", "options", "calendar"]) {
  const source = d.meta.sources?.[key];
  assert(text(source?.status) && (source.updated_at === null || recorded(source.updated_at)),
    "Invalid source metadata for " + key);
}

rows(d.quotes, "quotes", q => text(q.symbol) && text(q.label) && Number.isFinite(q.price) &&
  (q.change_pct === null || Number.isFinite(q.change_pct)) && (q.as_of === null || date(q.as_of)) &&
  series(q.history) && q.history.length);
assert(d.quotes.length && new Set(d.quotes.map(q => q.symbol)).size === d.quotes.length,
  "Missing or duplicate quote symbols");
rows(d.news, "news", story => text(story.title) && text(story.source) && text(story.category) &&
  text(story.link) && URL.canParse(story.link) && ["https:", "http:"].includes(new URL(story.link).protocol));
assert(d.news.length, "No news");

// Failed optional providers may legitimately return empty arrays or objects.
rows(d.cot, "cot", row => text(row.name) && date(row.report_date) && series(row.history));
rows(d.calendar, "calendar", event => text(event.title) && text(event.country) && date(event.date));
assert(record(d.sentiment) && record(d.options), "Missing sentiment or options");
for (const key of ["polymarket", "kalshi"]) {
  rows(d.sentiment[key] ?? [], key, market => text(market.title) &&
    Number.isFinite(market.probability_pct) && market.probability_pct >= 0 && market.probability_pct <= 100);
}
rows(d.sentiment.x?.posts ?? [], "posts", post => text(post.text) && text(post.account));
const { market = {}, chains = {} } = d.options;
assert(record(market) && record(chains) && series(market.vix_history ?? []), "Invalid options market");
rows(market.pcr_history ?? [], "put/call ratios", point => date(point.date));
for (const [symbol, chain] of Object.entries(chains)) {
  assert(chain?.symbol === symbol && Number.isFinite(chain.spot), "Invalid options chain");
  rows(chain.expiries, "expiries", item => date(item.expiry));
  rows(chain.gex_by_strike, "GEX", item => Number.isFinite(item.strike) && Number.isFinite(item.gex));
  rows(chain.delta_chain?.rows ?? [], "delta chain", item => Number.isFinite(item.strike));
  rows(chain.unusual_volume, "unusual volume", item => date(item.expiry) && Number.isFinite(item.strike));
}
if (d.meta.format_version===2) require("./accuracy").checkAccuracy(d);
else assert(!process.argv.includes("--require-version"),"Refresh the legacy snapshot before publication");
console.log("Site validated:", d.quotes.length, "quotes,", d.news.length, "headlines");
