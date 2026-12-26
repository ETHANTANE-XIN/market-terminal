"use strict";
// View state and presentation. All provider strings are escaped before rendering.
let DATA = null;
let view = "TOPNEWS";
let chartSymbol = "GC=F";
let chartMonths = 3;
let optSymbol = "SPY";
let hiddenSymbols = new Set();
let savedLocally = true;
let watchOrder = "default";
let newsCategory = "All";
let newsQuery = "";
let overviewSymbol = "^GSPC";
let overviewMonths = 3;
let calFilter = { impact: "All", currency: "All", when: "all" };
let cotGroup = "All";

const VIEWS = ["TOPNEWS", "NEWS", "MON", "CHT", "INOV", "SENT", "COT", "OPT", "CAL"];
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, dp = 2) => (!Number.isFinite(n)) ? "—"
  : Number(n).toLocaleString("en-SG", { minimumFractionDigits: dp, maximumFractionDigits: dp });
const fmtInt = (n) => (!Number.isFinite(n)) ? "—"
  : Math.round(Number(n)).toLocaleString("en-SG");
const pct = (n) => (!Number.isFinite(n)) ? "—" : Math.abs(n)<.005 ? '<span class="flat">0.00%</span>'
  : `<span class="${n > 0 ? "up" : "down"}">${n > 0 ? "+" : ""}${fmt(n)}%</span>`;
const signed = (n) => (!Number.isFinite(n)) ? "—"
  : `<span class="${n >= 0 ? "up" : "down"}">${n >= 0 ? "+" : ""}${fmtInt(n)}</span>`;
const quote = (sym) => (DATA.quotes || []).find((q) => q.symbol === sym);
const sgt = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d)) return "—";
  return d.toLocaleString("en-SG", { timeZone: "Asia/Singapore",
    day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) + " SGT";
};

// Direction always describes a named observation, never an order instruction.
const directionNames = {
  bull:["▲","Bullish"], bear:["▼","Bearish"], flat:["◆","Neutral"],
  mixed:["↕","Mixed"], none:["–","No signal"]
};
function directionBadge(kind,reason="",subject="") {
  if (!Object.hasOwn(directionNames,kind)) kind="none";
  const [mark,name] = directionNames[kind];
  return `<span class="direction" data-direction="${kind}"${reason ? ` title="${esc(reason)}"` : ""}><span aria-hidden="true">${mark}</span>${name}${subject ? `<span class="bias-subject">${esc(subject)}</span>` : ""}</span>`;
}
function directionSummary(title,kinds,note="") {
  if (!kinds.length) return "";
  const counts = {bull:0,bear:0,flat:0,mixed:0,none:0};
  for (const kind of kinds) counts[Object.hasOwn(counts,kind) ? kind : "none"]++;
  const segments = Object.entries(counts).filter(([,n])=>n);
  const labels = segments.map(([k,n])=>`<span class="bias-count" data-direction="${k}"><span aria-hidden="true">${directionNames[k][0]}</span> ${n} ${directionNames[k][1]}</span>`).join("");
  const bar = segments.map(([k,n])=>`<span data-direction="${k}" style="flex:${n}"></span>`).join("");
  return `<div class="direction-summary"><div class="bias-line"><strong>${esc(title)}</strong>${labels}
    <span class="bias-meter" aria-hidden="true">${bar}</span></div>${note ? `<div class="bias-note">${esc(note)}</div>` : ""}</div>`;
}
function moveKind(value) {
  // Match the two decimals shown in the terminal, including tiny live ticks.
  if (!Number.isFinite(value)) return "none";
  return Math.abs(value)<.005 ? "flat" : value>0 ? "bull" : "bear";
}
function quoteKind(q) {
  if (!q || q.cached || !(q.price>0) || !Number.isFinite(q.price) ||
      !Number.isFinite(Date.parse(q.as_of)) || Date.parse(q.as_of)>Date.now()+30000) return "none";
  return moveKind(q.change_pct);
}
function quoteBadge(q) {
  const kind=quoteKind(q);
  const basis = q?.symbol==="^TNX" ? "Yield" : q?.symbol==="^VIX" ? "VIX" : "";
  const period=q ? quotePeriod(q) : "";
  const reason=kind==="none" ? "Missing or cached quote. Direction unavailable." :
    `${q.label} · ${period} · ${sgt(q.as_of)}. Direction follows the displayed change.${q.symbol==="^TNX" ? " This is the yield, not the bond price." : q.symbol==="^VIX" ? " This measures volatility, not equity direction." : ""}`;
  return directionBadge(kind,reason,kind==="none" ? "" : basis);
}
function quoteBiasHTML(q) {
  if (!q) return directionBadge("none","No matching underlying quote.");
  return `<span class="quote-bias" data-context-symbol="${esc(q.symbol)}">${quoteBiasContent(q)}</span>`;
}
function quoteBiasContent(q) {
  return `${quoteBadge(q)} <span class="bias-instrument">${esc(labelFor(q))}</span> ${pct(q.change_pct)} <small>${esc(quotePeriod(q))} · ${quoteTime(q)}</small>`;
}
function sentimentMarkets() {
  const tracked = ["BTC-USD","GC=F","CL=F"].map(quote).filter(Boolean);
  if (!tracked.length) return "";
  return `<section class="sentiment-context"><strong>Market moves</strong><div>${tracked.map(quoteBiasHTML).join("")}</div></section>`;
}
function quoteSummary() {
  const overview=view==="TOPNEWS", all=view==="INOV";
  const list=all ? DATA.quotes : watching();
  const title=all ? "Market moves" : "Watchlist moves";
  const note=overview ? "Direction follows each instrument’s displayed change. Periods can differ." :
    "Bullish means up and bearish means down over the period shown. For FX, read the first currency against the second. VIX and yield refer to their own levels.";
  return directionSummary(title,list.map(quoteKind),note);
}
function quoteSummaryPanel() {
  return `<div data-quote-summary>${quoteSummary()}</div>`;
}

function externalLink(rawUrl, label) {
  const text = esc(label);
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return text;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return text;
  return `<a href="${esc(url.href)}" target="_blank" rel="noopener">${text}</a>`;
}

function recentHistory(history, months) {
  if (!history || !history.length) return [];
  // Session dates are YYYY-MM-DD in UTC. Clamp month ends, e.g. Mar 31 to Feb 28.
  const start = new Date(history[history.length - 1][0]);
  if (isNaN(start.getTime())) return [];
  const day = start.getUTCDate();
  start.setUTCMonth(start.getUTCMonth() - months + 1, 0);
  start.setUTCDate(Math.min(day, start.getUTCDate()));
  const cutoff = start.toISOString().slice(0, 10);
  return history.filter(([date]) => date >= cutoff);
}
// Line icons share one stroke treatment across the navigation and panels.
const paths = {
  overview: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  news: "M6 5H3v13a2 2 0 0 0 4 0V3h14v15q0 2-2 2H5M10 7h8M10 11h8M10 15h5",
  list: "M5 3h14v18l-7-5-7 5z",
  chart: "M3 3v17h18M6 14l5-5 4 3 6-7",
  markets: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M2.5 12h19M12 2.5q-9 9.5 0 19 9-9.5 0-19",
  sentiment: "M1.5 12H7l3-9 4 18 3-9h5.5",
  cot: "M4 20v-7m5 7V4m6 16V9m5 11V6",
  options: "M6 4v5m0 6v5m-3-5V9h6v6zM17 2v4m0 8v8m-3-8V6h6v8z",
  calendar: "M3 5h18v16H3zM7 3v4m10-4v4M3 10h18M7 14h1m4 0h1m4 0h.1M7 17h1m4 0h1",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  expand: "M4 10V4h6m4 0h6v6M4 14v6h6m4 0h6v-6",
  mover: "M2 17l7-7 4 4 9-10m-7 0h7v7",
  close: "m6 6 12 12M6 18 18 6",
  down: "m6 9 6 6 6-6",
  external: "M5 19 19 5M7 5h12v12"
};
const pages = {
  TOPNEWS: ["Overview","overview"], NEWS: ["News","news"], MON: ["Watchlist","list"],
  CHT: ["Charts","chart"], INOV: ["Markets","markets"], SENT: ["Sentiment","sentiment"],
  COT: ["COT","cot"], OPT: ["Options","options"], CAL: ["Calendar","calendar"]
};
const icon = key => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
const ranges = [[0,"Live"],[1,"1M"],[3,"3M"],[6,"6M"],[12,"1Y"]];
const labelFor = q => ({"^GSPC":"S&P 500","^IXIC":"Nasdaq","^DJI":"Dow Jones","^STI":"STI",
  "GC=F":"Gold","CL=F":"WTI crude","SI=F":"Silver","BTC-USD":"Bitcoin","ETH-USD":"Ethereum",
  "^VIX":"VIX","^TNX":"US 10Y","DX-Y.NYB":"DXY"})[q.symbol] || (q.symbol.endsWith("=X") ? q.label : q.symbol);
const price = q => q.symbol === "^TNX" ? fmt(q.price,3) + "%" : fmt(q.price, q.price < 10 ? 4 : q.symbol.endsWith("=X") || q.symbol === "SI=F" ? 3 : 2);
const watching = () => DATA.quotes.filter(q => !hiddenSymbols.has(q.symbol));
const movers = (a,b) => {
  const group = q=>quotePeriod(q) === "Day" ? "" : quotePeriod(q);
  return group(a).localeCompare(group(b)) || Math.abs(b.change_pct ?? 0)-Math.abs(a.change_pct ?? 0);
};
const more = (page,label) => `<button class="text-link" data-view="${page}">${label} ${icon("arrow")}</button>`;
const sectionHead = (glyph,title,action="") => `<div class="section-head"><h2>${icon(glyph)}${title}</h2>${action}</div>`;
const chips = (items,selected,attr) => `<div class="chips">${items.map(item => {
  const [value, label] = Array.isArray(item) ? item : [item,item];
  return `<button data-${attr}="${esc(value)}" aria-pressed="${selected === value}">${esc(label)}</button>`;
}).join("")}</div>`;

function newsTime(value) {
  if (!value) return "Time unavailable";
  if (/(?:Z|UT|GMT|UTC|[+-]\d\d:?\d\d)$/i.test(value)) {
    return Number.isFinite(Date.parse(value)) ? sgt(value) : "Time unavailable";
  }
  return `${esc(value)} (time zone unspecified)`;
}

// Preserve publisher wording. These source comparisons apply only to the
// audited articles and sessions, never to a later headline about the index.
const headlineChecks = new Map([
  ["https://www.investing.com/news/stock-market-news/morocco-stocks-higher-at-close-of-trade-moroccan-all-shares-up-035-5104099",
    ["2026-12-25 15:10:03", "up 0.35%", "Casablanca Stock Exchange", "reports a 0.23% decline to 16,147.27 on 25 Dec.",
      "https://www.casablanca-bourse.com/sites/default/files/bulletins/2026-12/fr/BCFR_20261225.pdf", "bear"]],
  ["https://www.investing.com/news/stock-market-news/japan-stocks-lower-at-close-of-trade-nikkei-225-down-059-5104070",
    ["2026-12-25 07:05:04", "down 0.59%", "Nikkei", "reports a 0.61% decline to 60,245.04 on 25 Dec.",
      "https://indexes.nikkei.co.jp/en/nkave/archives/summary?dt=12252026&idx=nk225", "bear"]],
  ["https://www.investing.com/news/stock-market-news/russia-stocks-higher-at-close-of-trade-moex-russia-index-up-108-5104120",
    ["2026-12-25 21:20:03", "up 1.08%", "PRIME", "reports +1.06% for the 25 Dec regular session. The headline’s session is unclear.",
      "https://1prime.ru/20261225/rynok-876394078.html", "bull"]]
]);
function checkedHeadline(story) {
  const check = headlineChecks.get(story.link);
  return check && story.published === check[0] && story.title?.endsWith(check[1]) ? check : null;
}
function headlineNote(story) {
  const check = checkedHeadline(story);
  if (!check) return "";
  const [, , publisher, detail, url] = check;
  return `<small class="news-note">${externalLink(url,publisher)} ${detail}</small>`;
}

// Match a single named subject followed directly by an observed move.
// The country/index pairs are one common closing-bell headline template.
const closingIndices = new Map([
  ["Japan","Nikkei 225"], ["Russia","MOEX Russia Index"], ["Morocco","Moroccan All Shares"],
  ["Israel","TA 35"], ["Turkey","BIST 100"], ["Germany","DAX"], ["France","CAC 40"],
  ["UK","FTSE 100"], ["Australia","S&P/ASX 200"], ["South Korea","KOSPI"],
  ["United States","Dow Jones Industrial Average"], ["Spain","IBEX 35"], ["Italy","FTSE MIB"]
]);
const mediaAsset = String.raw`(?:S&P 500|Dow Jones(?: Industrial Average)?|Dow|Nasdaq(?: Composite|[- ]100)?|Nikkei 225|Hang Seng(?: Index)?|DAX(?: 40)?|CAC 40|FTSE 100|KOSPI|Straits Times Index|Bitcoin|BTC|Ethereum|Ether|ETH|(?:WTI |Brent )?(?:crude )?oil|gold|silver|copper|(?:U\.?S\.? )?dollar(?: index)?|DXY|Japanese yen|Chinese yuan|euro|sterling|EUR/USD|GBP/USD|USD/JPY|USD/SGD|AUD/USD|(?:Apple|Nvidia|Tesla|Amazon|Microsoft|Meta|Alphabet) (?:shares|stock)|SPY|GLD|QQQ|IWM|AAPL|TSLA|NVDA)`;
const mediaSubject = new RegExp(`^((?:spot )?${mediaAsset}(?: prices?| futures)?) (.+)$`,"i");
const otherAsset = new RegExp(String.raw`\b${mediaAsset}\b`,"i");
const moveVerbs = /^(?:up|higher|rises?|rose|rally|rallies|rallied|gain(?:s|ed)?|jump(?:s|ed)?|climb(?:s|ed)?|surg(?:e|es|ed)|soar(?:s|ed)?|strengthen(?:s|ed)|firm(?:s|ed)|advance[sd]?)$/i;
const fallVerbs = /^(?:down|lower|falls?|fell|slips?|slipped|drop(?:s|ped)?|decline[sd]?|slides?|slid|sinks?|sank|plunge[sd]?|weaken(?:s|ed)|ease[sd]|tumble[sd]?)$/i;
const noMediaSignal = {kind:"none"};
function headlineDirection(story) {
  const title = String(story.title ?? story.text ?? "").trim().replace(/\s+https?:\/\/\S+$/i,"")
    .replace(/\s+/g," ").replace(/\.$/,"");
  if (!title || title.length>240 || /[?!]|\b(?:could|may|might|will|would|should|if|not|no|never|denies|fails?|failed|despite|forecast\w*|expect(?:s|ing)?|predict\w*|outlook|target|reportedly|likely|set to)\b/i.test(title)) return noMediaSignal;
  const close = /^(.+?) stocks (higher|lower) at close of trade; (.+?) (up|down) (\d+(?:\.\d+)?)%$/.exec(title);
  if (close) {
    const [,country,market,subject,side,magnitude] = close;
    if (closingIndices.get(country)!==subject || (market==="higher")!==(side==="up") || !Number(magnitude)) return noMediaSignal;
    const check = checkedHeadline(story);
    if (check) return {kind:check[5],subject:subject+" · regular close",reason:check[2]+" "+check[3]};
    return {kind:side==="up" ? "bull":"bear",subject,reason:"Publisher-reported close"};
  }
  const match = mediaSubject.exec(title);
  if (!match) return noMediaSignal;
  const [,subject,rest] = match;
  const move = /^(?:(?:is|was|closes?|closed|ends?|ended|finishes|finished) )?([a-z]+)(?: (?:by |more than |nearly |over )?(\d+(?:\.\d+)?)(?:%| points?))?(?: (?:to|past) \$?[\d,]+(?:\.\d+)?)?(?: (?:as|after|amid|on|following) (.+))?$/i.exec(rest);
  if (!move) return noMediaSignal;
  const [,verb,size,context] = move;
  if ((size && !Number(size)) || (context && (otherAsset.test(context) ||
    /[,;:—]|\b(?:and|but|while|shares|stocks|yen|yuan|gains?|losses?)\b/i.test(context) ||
    context.split(/\W+/).some(word=>moveVerbs.test(word) || fallVerbs.test(word))))) return noMediaSignal;
  const kind = moveVerbs.test(verb) ? "bull" : fallVerbs.test(verb) ? "bear" : "none";
  if (kind==="none" || /^up to\b/i.test(rest) || (!size && /^(?:gold|silver|copper|oil|spy|meta|dow)$/i.test(subject))) return noMediaSignal;
  return {kind,subject,reason:"Reported price move in the text"};
}

function mediaBadge(signal) {
  return signal.kind==="none" ? "" : directionBadge(signal.kind,signal.reason,signal.subject);
}
function newsList(items) {
  if (!items.length) return '<p class="empty">No matching headlines.</p>';
  const moves = items.map(headlineDirection);
  const summary = view==="NEWS" ? directionSummary("Reported moves",moves.map(s=>s.kind),
    "Labels describe one named market’s reported move. Checked closes take priority. Unlabelled headlines have no clear signal.") : "";
  return summary + '<ul class="news stories">' + items.map((n,i) =>
    `<li><div class="src">${esc(n.source)} <span>·</span> ${newsTime(n.published)} ${n.cached ? " · Cached" : ""}</div>
      ${mediaBadge(moves[i])} ${externalLink(n.link,n.title)}${icon("external")}${headlineNote(n)}</li>`).join("") + "</ul>";
}
const storyTopic = n => ["CNBC","MarketWatch","Investing.com","Investing.com FX"].includes(n.source)
  ? headlineCategory(n.title) : n.category;
function newsMatches() {
  const term = newsQuery.trim().toLowerCase();
  return DATA.news.filter(n => (newsCategory === "All" || storyTopic(n) === newsCategory)
    && `${n.title} ${n.source}`.toLowerCase().includes(term));
}
function viewNews() {
  const categories = ["All", ...new Set(DATA.news.map(storyTopic))];
  if (!categories.includes(newsCategory)) newsCategory = "All";
  return `<section class="panel">${sectionHead("news","News monitor",
    '<input class="inline" id="news-query" type="search" aria-label="Filter headlines" placeholder="Filter headlines or publishers" value="'+esc(newsQuery)+'">')}
    <p class="muted">Headlines come directly from publishers. Check figures against the linked sources. Topics are automatic and the order is approximate when a feed omits its time zone.</p>
    ${chips(categories,newsCategory,"category")}
    <div id="news-results">${newsList(newsMatches())}</div></section>`;
}

function chartPoints(q,months) {
  return months ? recentHistory(q.history,months) : livePoints(q);
}
function windowMove(history) {
  return history.length>1 && history[0][1]>0 && history.at(-1)[1]>0
    ? (history.at(-1)[1]/history[0][1]-1)*100 : null;
}
function chartReturn(history,months,q) {
  const ret = windowMove(history);
  const label = q?.symbol==="^TNX" ? "yield change" : "price return";
  const range = months ? ranges.find(r=>r[0]===months)[1] : "Live";
  const gap = months ? (q.history_gaps||[]).some(d=>history.length && d>=history[0][0])
    : history.some(([t],i)=>i && t-history[i-1][0]>90000);
  const kind = gap || q.cached ? "none" : moveKind(ret);
  const note = q.cached ? "Cached history" : gap ? "Gap in observations" : kind==="none"
    ? "Waiting for two prices" : "First to last price in the selected window";
  const size = months ? "" : `<small>${history.length} observation${history.length===1 ? "" : "s"} · SGT</small>`;
  return `${directionBadge(kind,note)} <b>${range} ${label}</b> ${pct(ret)} ${size}${kind==="none" ? `<small>${note}</small>` : ""}`;
}
function sessionNote(q,history) {
  if (!history.length) return "No daily series available.";
  const [end,last] = history.at(-1);
  const gaps = (q.history_gaps || []).filter(date=>date >= history[0][0]);
  const units = q.symbol === "^TNX" ? "%" : "";
  return `${esc(q.history_source || "Yahoo Finance")}${q.history_source==="Coinbase" ? " UTC closes" : ""} · ${esc(history[0][0])} – ${esc(end)} · Last daily value ${compactNumber(last)}${units}${gaps.length ? ` <span class="warn">Missing ${gaps.length} daily bar${gaps.length===1?"":"s"} (${esc(gaps.slice(0,3).join(", "))}${gaps.length>3?"…":""})</span>` : ""}`;
}
function chartPanel(q,months,compact) {
  if (!q) return '<section class="panel empty">No quote data available.</section>';
  const history = chartPoints(q,months);
  const ticker = `<label class="selector">${esc(q.label)} ${icon("down")}
    <select id="instrument" aria-label="Chart instrument">${DATA.quotes.map(s =>
      `<option value="${esc(s.symbol)}" ${s.symbol === q.symbol ? "selected" : ""}>${esc(s.label)} · ${esc(s.symbol)}</option>`).join("")}</select></label>`;
  const action = compact ? `<button class="icon-button expand" data-chart="${esc(q.symbol)}" title="Open full chart" aria-label="Open full chart">${icon("expand")}</button>`
    : `<button class="text-link" data-${hiddenSymbols.has(q.symbol) ? "add" : "remove"}="${esc(q.symbol)}">${icon("list")}${hiddenSymbols.has(q.symbol) ? "Add to watchlist" : "Remove from watchlist"}</button>`;
  return `<section data-quote="${esc(q.symbol)}" class="panel quote-panel ${compact ? "compact" : "full"}">
    <div class="section-head"><div class="instrument">${ticker}<span class="symbol">${esc(q.symbol)}</span></div>${action}</div>
    <div class="chart-head"><div class="current"><strong data-price>${price(q)}</strong> <span data-change>${pct(q.change_pct)}</span> <small data-period>${quotePeriod(q)}</small><span data-quote-bias>${quoteBadge(q)}</span></div>
      ${chips(ranges,months,"range")}</div>
    <div class="chart-bias" data-return>${chartReturn(history,months,q)}</div>
    <canvas class="chart" id="main-chart"></canvas>
    <div class="chart-foot"><span>${q.symbol==="^TNX" ? "Yield" : q.symbol.startsWith("^") ? "Points" : esc(q.currency)} · <span data-time>${quoteTime(q)}</span></span></div>
    ${months ? `<div class="history-note">${sessionNote(q,history)}</div>` : ""}
    ${compact ? "" : `<p class="muted">${months ? (q.symbol==="^TNX" ? "Relative change in yield, shown in percent." : "Returns compare the first and last daily values and exclude dividend reinvestment. The latest daily bar may still be forming. The quoted session change can use a different baseline.") : "Up to 15 minutes of observations from this tab, sampled once per second when available. Gaps over 90 seconds break the line."} Prices may be delayed. Use the arrow keys or move across the chart to inspect values.</p>
      ${chips(DATA.quotes.map(s=>s.symbol),q.symbol,"chart")}`}
  </section>`;
}

function viewCht() {
  return chartPanel(quote(chartSymbol) || DATA.quotes[0],chartMonths,false);
}

function previewBias(event) {
  const {kind,reason,subject}=releaseBias(event);
  return kind==="none" ? "" : directionBadge(kind,reason,subject);
}
function calendarPreview() {
  const important = DATA.calendar.filter(e=>e.impact === "High" && Number.isFinite(Date.parse(e.date)));
  const upcoming = important.filter(e=>Date.parse(e.date)>Date.now());
  const rows = upcoming.length ? upcoming.slice(0,5) : important.slice(-5).reverse();
  return `<section class="panel calendar-preview">${sectionHead("calendar","Economic calendar",more("CAL","View all"))}
    <div class="subhead">${upcoming.length ? "Upcoming" : "Recent"} · High impact per Forex Factory</div>
    ${rows.length ? rows.map(e=>`<button data-view="CAL" class="event">
      <span class="event-code">${esc(e.country)}</span><span>${esc(releaseTitle(e))}<small>${sgt(e.date)}</small>${previewBias(e)}</span>
      <span class="result">${upcoming.length ? countdown(e) : hasValue(e.actual) ? esc(e.actual) : countdown(e)}</span>
    </button>`).join("") : '<p class="empty">No high-impact events in this snapshot.</p>'}</section>`;
}

const topMovers = () => watching().filter(q=>quotePeriod(q)==="Day" && Number.isFinite(q.change_pct) && !q.cached).sort(movers).slice(0,6);
function moverRow(q) {
  return `<button class="move-row" data-quote="${esc(q.symbol)}" data-chart="${esc(q.symbol)}" title="${esc(q.label)} · ${quotePeriod(q)} · ${quoteTime(q)}">
    <span>${esc(labelFor(q))}<small class="session-label" data-session>${esc(sgt(q.as_of).split(",")[0])} SGT</small></span><canvas class="spark" data-spark="${esc(q.symbol)}"></canvas>
    <span data-price>${price(q)}</span><span class="mover-bias"><span data-change>${pct(q.change_pct)}</span><span data-quote-bias>${quoteBadge(q)}</span></span></button>`;
}
function viewTopnews() {
  return `${quoteSummaryPanel()}<div class="dashboard">
    ${chartPanel(quote(overviewSymbol) || DATA.quotes[0],overviewMonths,true)}
    <section class="panel movers">${sectionHead("mover","Day movers",more("MON","Watchlist"))}
      <div class="move-row subhead"><span>Instrument</span><span>3M trend</span><span>Last</span><span>Change</span></div>
      ${topMovers().map(moverRow).join("") || '<p class="empty">No daily moves in your watchlist.</p>'}
    </section>
    <section class="panel headlines">${sectionHead("news","Publisher headlines",more("NEWS","All news"))}
      <small>Quotes in headlines may differ from official closes.</small>
      ${newsList(DATA.news.slice(0,6))}
    </section>
    ${calendarPreview()}
  </div>`;
}

function quoteTable(quotes, editable=false) {
  const rows = quotes.map(q => `<tr data-quote="${esc(q.symbol)}"><td><button class="instrument-link" data-chart="${esc(q.symbol)}">
    ${esc(q.label)}<small>${esc(q.symbol)}</small></button><span data-quote-bias>${quoteBadge(q)}</span></td>
    <td data-price>${price(q)}</td><td><span data-change>${pct(q.change_pct)}</span><small data-period>${quotePeriod(q)}</small></td>
    ${editable ? `<td class="trend"><canvas class="spark" data-spark="${esc(q.symbol)}"></canvas></td>` : ""}
    <td class="muted" data-time>${quoteTime(q)}</td>
    ${editable ? `<td><button class="icon-button" title="Remove ${esc(q.symbol)}" aria-label="Remove ${esc(q.symbol)}" data-remove="${esc(q.symbol)}">${icon("close")}</button></td>` : ""}</tr>`).join("");
  return `<table><thead><tr><th>Instrument</th><th>Last</th><th>Change</th>${editable ? '<th class="trend">3M trend</th>' : ""}<th>As of</th>${editable ? "<th></th>" : ""}</tr></thead><tbody>${rows}</tbody></table>`;
}

function viewMon() {
  const list = watching();
  if (watchOrder === "movers") list.sort(movers);
  if (watchOrder === "name") list.sort((a,b)=>a.label.localeCompare(b.label));
  const available = DATA.quotes.filter(q=>hiddenSymbols.has(q.symbol));
  return `<section class="panel watch">${sectionHead("list",`Watchlist <small>${list.length}</small>`,
    chips([["default","Default"],["movers","Moves by period"],["name","A–Z"]], watchOrder,"order"))}
    ${quoteSummaryPanel()}
    <p class="muted">${savedLocally ? "Changes are saved in this browser." : "Storage unavailable. Changes last for this visit."} Select an instrument to open its chart. Moves are ranked within each period. Day shows the provider’s session change, which may differ from consecutive chart values.</p>
    ${available.length ? `<div class="chips add-list"><button class="text-link" data-restore>Restore all</button>
      ${available.map(q=>`<button data-add="${esc(q.symbol)}">+ ${esc(q.symbol)}</button>`).join("")}</div>` : ""}
    ${list.length ? quoteTable(list,true) : '<p class="empty">Your watchlist is empty. Add an instrument above.</p>'}</section>`;
}

function viewInov() {
  const groups = [
    ["Indices",["^GSPC","^IXIC","^DJI","^STI"]],
    ["Commodities & crypto",["GC=F","SI=F","CL=F","BTC-USD","ETH-USD"]],
    ["FX",["EURUSD=X","GBPUSD=X","USDJPY=X","USDSGD=X","AUDUSD=X","DX-Y.NYB"]],
    ["Rates & volatility",["^TNX","^VIX"]]
  ];
  const known = new Set(groups.flatMap(g=>g[1]));
  groups.push(["Equities & ETFs",DATA.quotes.filter(q=>!known.has(q.symbol)).map(q=>q.symbol)]);
  return `${quoteSummaryPanel()}<div class="grid">${groups.map(([name,syms])=>`<section class="panel"><h2>${name}</h2>
    ${quoteTable(syms.map(quote).filter(Boolean))}</section>`).join("")}</div>`;
}
const compactNumber = n => Number.isFinite(n) ? n.toLocaleString("en-SG",{maximumFractionDigits:4}) : "—";
// An outcome price describes the named side of a contract. A fixed strike
// may already be behind the price, and a futures proxy may settle differently.
function contractDirection(m,provider) {
  const poly = provider==="polymarket";
  const bid = poly ? m.bid : m.yes_bid, ask = poly ? m.ask : m.yes_ask;
  const pct = m.probability_pct;
  if (m.cached || m.flags?.length) return noMediaSignal;
  if (![bid,ask,pct,m.volume_24h].every(Number.isFinite) || !(0<bid && bid<ask && ask<1) ||
      ask-bid>=.10-1e-9 || m.volume_24h<10) return {kind:"none",text:"No signal · check liquidity"};
  // Only infer a preference when both sides and the displayed price agree.
  if (pct===50 || pct<bid*100-.00005 || pct>ask*100+.00005 || (bid<=.5 && ask>=.5)) return noMediaSignal;
  const first = poly ? String(m.outcome).toLowerCase() : "yes";
  const favored = pct>50;
  const question = String(poly ? m.market : m.title).trim().replace(/\s+/g," ").replace(/\?$/,"");
  if (question.length>180) return noMediaSignal;
  const core = question.replace(/ (?:on |by |in |at |before |[-–—] |(?=[a-z]))(?:[0-9,.:() /–—-]|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|am|pm|at|e[ds]?t|utc)+$/i,"");
  const match = /^(?:will (?:the )?)?(Bitcoin|BTC|Ether(?:eum)?|ETH|S&P 500|Nasdaq[- ]100|WTI crude oil|Brent crude oil|gold|silver|SPY|QQQ|AAPL|NVDA|TSLA)(?: (?:close |settlement )?price)? (.+)$/i.exec(core);
  if (!match) return noMediaSignal;
  const [,subject,terms] = match;
  const tilt = up=>({kind:up ? "bull":"bear",subject,reason:"Contract prices favor the named move"});
  if (/^up or down$/i.test(terms) && ["up","down"].includes(first)) return tilt((first==="up")===favored);
  if (!["yes","no"].includes(first)) return noMediaSignal;
  const yes = (first==="yes")===favored;
  const relative = /^(?:finish|settle|close) (higher|lower|up|down)(?: than (?:its |the )?(?:previous close|prior close|opening price))?$/i.exec(terms);
  if (relative && yes) return tilt(/^(higher|up)$/i.test(relative[1]));
  const change = /^(rise|gain|fall|drop) (?:by )?(?:at least |more than |over )?(\d+(?:\.\d+)?)%$/i.exec(terms);
  if (change && yes && Number(change[2])>0) return tilt(/^(rise|gain)$/i.test(change[1]));
  const threshold = /^(?:(?:be|close|settle|finish) )?(above|below|reach|hit|dip to) (\$?[\d,]+(?:\.\d+)?)(?: USD(?:\/bbl|\/t\.oz)?)?$/i.exec(terms);
  if (!threshold || !(Number(threshold[2].replace(/[$,]/g,""))>0)) return noMediaSignal;
  const side = threshold[1].toLowerCase(), level = threshold[2];
  if (side==="above" || side==="below") {
    if (!yes && /\b(?:by|before|in)\b/i.test(question)) return noMediaSignal;
    const favoredSide = yes ? side : side==="above" ? "at or below" : "at or above";
    return {kind:"none",text:`Favors ${favoredSide} ${level}`};
  }
  return {kind:"none",text:yes ? "Favors reaching the level" : "Favors no touch"};
}
function contractLabel(signal) {
  return signal.text ? `<small>${esc(signal.text)}</small>` : mediaBadge(signal);
}
function closingTime(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  return new Date(value).toLocaleString("en-GB",{timeZone:"Asia/Singapore",day:"numeric",month:"short",
    year:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
}
function viewSent() {
  const s = DATA.sentiment || {};
  const flags = m=>[...(m.flags || []),...(m.cached ? ["Cached quote"] : [])]
    .map(flag=>`<small class="warn">${esc(flag)}</small>`).join("");
  const visible = stamp => Date.parse(stamp) > Date.now();
  function outcomePrice(m) {
    const midpoint = (m.bid + m.ask) * 50;
    const detail = Number.isFinite(midpoint) && Math.abs(midpoint-m.probability_pct) > .00005
      ? `<small>Midpoint ${compactNumber(midpoint)}%</small>` : "";
    const time = m.provider_updated ? `<small>Updated ${sgt(m.provider_updated)}</small>` : "";
    return `${compactNumber(m.probability_pct)}%${detail}${time}`;
  }
  const openPoly = (s.polymarket || []).filter(m=>visible(m.end_date));
  const openKalshi = (s.kalshi || []).filter(m=>visible(m.close_time));
  const polySignals = openPoly.map(m=>contractDirection(m,"polymarket"));
  const kalshiSignals = openKalshi.map(m=>contractDirection(m,"kalshi"));
  const poly = openPoly.map((m,i) =>
    `<tr data-until="${esc(m.end_date)}"><td>${externalLink(m.url,m.market)}
       <small>${esc(m.outcome)} · #${esc(m.market_id)}</small>${contractLabel(polySignals[i])}${flags(m)}</td>
     <td>${outcomePrice(m)}</td><td>${compactNumber(m.bid)} / ${compactNumber(m.ask)}</td>
     <td>${compactNumber(m.volume_24h)}</td><td>${compactNumber(m.event_volume_24h)}</td>
     <td>${closingTime(m.end_date)}</td></tr>`).join("");
  const kalshi = openKalshi.map((m,i) =>
    `<tr data-until="${esc(m.close_time)}"><td>${externalLink(m.url,m.title)}
       <small>${esc(m.ticker)} · ${esc(m.subtitle)}</small>${contractLabel(kalshiSignals[i])}${flags(m)}</td>
     <td>${compactNumber(m.probability_pct)}%</td><td>${compactNumber(m.yes_bid)} / ${compactNumber(m.yes_ask)}</td>
     <td>${compactNumber(m.volume_24h)}</td><td>${closingTime(m.close_time)}</td></tr>`).join("");
  const x = s.x || {};
  const postMoves = (x.posts || []).map(headlineDirection);
  const xPosts = (x.posts || []).map((post,i) =>
    `<li>${mediaBadge(postMoves[i])} ${externalLink(post.link, post.text)}
     <div class="src">${esc(post.label)} (@${esc(post.account)}) · ${sgt(post.published)}</div></li>`).join("");
  return `<div class="panel"><h2>Prediction markets &amp; public posts</h2>
    ${sentimentMarkets()}
    ${directionSummary("Contract-implied direction",[...polySignals,...kalshiSignals].map(a=>a.kind),
      "A label requires an explicit up or down outcome and quotes on one side of 50¢. A favored level can already be met. Fixed levels, ranges and unrelated events count as no signal.")}
    <p class="muted">Snapshot checked ${sgt(DATA.meta.sources.sentiment.updated_at)}. Percentages represent contract prices on a $1 scale. They can diverge from the odds of an event. Bid and ask are in dollars. Quotes can move or settle between checks.</p></div>
  <div class="panel"><h3>Polymarket · Selected outcomes</h3>
    <p class="muted">First outcome of the most traded eligible contract per event, sampled from the top 40 events by 24h volume. Only open, two-sided markets with a future end time qualify. End times are scheduled.</p>
    <p class="muted">Polymarket supplies the outcome price and market update time. When the bid/ask midpoint differs, it appears below the price.</p>
    <table class="contracts"><thead><tr><th>Question / outcome</th><th>Provider price</th><th>Bid / ask</th><th>Contract 24h ($)</th><th>Event 24h ($)</th><th>Ends · SGT</th></tr></thead><tbody>${poly || '<tr><td colspan="6">No eligible quotes available.</td></tr>'}</tbody></table></div>
  <div class="panel"><h3>Kalshi · Macro and markets</h3>
    <p class="muted">Up to three two-sided YES quotes per series, ranked by 24h contract volume. The midpoint can differ from an executable price. Links open the series.</p>
    <table class="contracts"><thead><tr><th>Contract</th><th>YES midpoint</th><th>Bid / ask</th><th>Contracts · 24h</th><th>Closes · SGT</th></tr></thead><tbody>${kalshi || '<tr><td colspan="5">No eligible quotes available.</td></tr>'}</tbody></table></div>
  <div class="panel"><h3>Public posts · X</h3>
    ${directionSummary("Reported moves in posts",postMoves.map(a=>a.kind),
      "Labels require one named market and a reported move. Unlabelled posts have no clear signal.")}
    <p class="muted">Unofficial RSS mirrors · Claims and authorship are unverified. ${x.status === "ok" ? "" : "Current feed unavailable. Any posts shown are cached."}</p>
    ${xPosts ? `<ul class="news">${xPosts}</ul>` : ""}</div>`;
}

function viewCot() {
  const rowsAll = DATA.cot || [];
  const groups = ["All", ...new Set(rowsAll.map((r) => r.group))];
  if (!groups.includes(cotGroup)) cotGroup = "All";
  const markets = rowsAll.filter(r => cotGroup === "All" || r.group === cotGroup);
  const positioning = ({spec_net:net}) => !Number.isFinite(net) ? "none" :
    net > 0 ? "bull" : net < 0 ? "bear" : "flat";
  function positionShift(net, change) {
    if (!Number.isFinite(net)) return "Net unavailable";
    const side = net > 0 ? "long" : net < 0 ? "short" : "flat";
    if (!Number.isFinite(change)) return net === 0 ? "Flat" : "Net " + side;
    if (change === 0) return "Unchanged";
    if (net === 0) return "Now flat";
    const prior = net - change;
    if (prior === 0) return "Now net " + side;
    if (Math.sign(prior) !== Math.sign(net)) return "Switched to net " + side;
    return "Net " + side + (Math.abs(net) < Math.abs(prior) ? " narrowed" : " grew");
  }
  function indexLabel(value) {
    if (!Number.isFinite(value)) return "—";
    if (value === 0 || value === 100) return String(value);
    if (value < 0.1) return "&lt;0.1";
    if (value > 99.9) return "&gt;99.9";
    return fmt(value, 1);
  }
  const comparison = (change,date) => date
    ? `${signed(change)}<br><small>vs ${esc(date)}</small>` : "—";
  const rows = markets
    .map((r) => {
      const pctOi = r.spec_net_pct_oi;
      const width = Math.min(50, Math.abs(pctOi) / 2);
      const bar = Number.isFinite(pctOi) ? `<div class="bar" aria-hidden="true"><div style="${pctOi >= 0
        ? `left:50%;width:${width}%` : `left:${50 - width}%;width:${width}%`};
        background:${pctOi >= 0 ? "var(--green)" : "var(--red)"}"></div></div>` : "";
      // Old snapshots used the previous report for their weekly column.
      const current = Object.hasOwn(r,"previous_report_date");
      const prior = current ? r.previous_report_date : r.history?.at(-2)?.[0];
      const delta = current ? r.spec_change_since_prior : r.spec_change_wow;
      const reason = Number.isFinite(r.spec_net)
        ? `Non-commercial longs minus shorts as of ${r.report_date}`
        : "Non-commercial position unavailable";
      const badge = directionBadge(positioning(r), reason);
      const index = r.history_complete ? indexLabel(r.cot_index) : "—";
      const market = [r.contract_market,r.contract_code].filter(Boolean).join(" · ");
      return `<tr><td title="${esc(market)}">${esc(r.name)}<br><small>${esc(r.group)} · <span class="cot-date">${esc(r.report_date)}${r.cached ? " · Cached" : ""}</span></small></td>
        <td>${badge}<br><small>${positionShift(r.spec_net,delta)}</small></td>
        <td>${signed(r.spec_net)}</td><td>${Number.isFinite(pctOi) ? fmt(pctOi, 1) + "%" : "—"}${bar}</td>
        <td>${comparison(delta,prior)}</td><td>${comparison(r.spec_change_wow,r.week_ago_date)}</td>
        <td>${index}</td>
        <td>${signed(r.comm_net)}</td><td>${fmtInt(r.open_interest)}</td>
        <td><canvas class="spark" data-cot="${esc(r.name)}"></canvas></td></tr>`;
    }).join("");
  return `<div class="panel"><h2>Futures positioning · CFTC</h2>
    <p class="muted">CFTC Legacy Futures Only · Positions in contracts as of each report date. Report dates can be more or less than seven days apart.</p>
    <div class="chips">${groups.map((g) =>
      `<button data-cotgroup="${esc(g)}" aria-pressed="${cotGroup === g}">${esc(g)}</button>`).join("")}</div>
    ${directionSummary("Spec positioning", markets.map(positioning), "Bullish means net long, bearish means net short and neutral means flat. The note below each label compares with the previous report. These positions do not predict prices.")}
    <table><tr><th>Market</th><th>Spec positioning</th><th>Spec net</th><th>% of OI</th><th>Since prior report</th><th>7-day change</th>
    <th>1Y COT index</th><th>Commercial net</th><th>Open interest</th><th>1Y spec net</th></tr>
    ${rows || '<tr><td colspan="10">No COT data in latest refresh.</td></tr>'}</table>
    <details><summary>How to read this</summary>
    <p>Spec net is non-commercial longs minus shorts. Commercial net uses the same calculation for commercial traders. Positive values mean net long, negative values mean net short. The percentage divides spec net by total open interest (OI).</p>
    <p>Both changes compare spec net with the date shown. The seven-day column needs a report exactly seven calendar days earlier. A dash means the comparison or value is unavailable.</p>
    <p>Net positioning can rise through new longs or closed shorts. A commercial position may hedge another exposure. Yen futures rise with yen strength against the dollar, the opposite direction to USD/JPY. Treasury futures track bond prices, while the 10Y quote on the Markets tab is a yield.</p>
    <p>The terminal scales spec net over the trailing calendar year, from 0 at the lowest report to 100 at the highest. A flat or incomplete range has no index. A high reading can still be net short. Positioning alone does not predict a price move.</p>
    <p>${externalLink("https://publicreporting.cftc.gov/Commitments-of-Traders/Legacy-Futures-Only/6dca-aqww","CFTC data")} · ${externalLink("https://www.cftc.gov/MarketReports/CommitmentsofTraders/ExplanatoryNotes/index.htm","Trader definitions")}</p></details></div>`;
}

function viewOpt() {
  const opt = DATA.options || {};
  const m = opt.market || {};
  const chains = opt.chains || {};
  const chain = chains[optSymbol] || chains.SPY || Object.values(chains)[0];
  // The chain's delayed spot, open interest and gamma contain no reference
  // price for a session return. Use only a quote for this exact underlying.
  const symbol = chain?.symbol === "SPX" ? "^GSPC" : chain?.symbol;
  const underlying = symbol && (DATA.quotes || []).find(q => q.symbol === symbol);
  const priceMove = chain ? `<p><b>${esc(chain.symbol)} underlying price</b> ${quoteBiasHTML(underlying)}</p>` : "";
  const pcr = m.pcr_latest || {};
  const pcrCards = [["Total", pcr.total], ["Index", pcr.index], ["Equity", pcr.equity],
    ["ETP", pcr.etp], ["SPX family", pcr.spx], ["VIX", pcr.vix]]
    .map(([k, v]) => `<span><b>${k} put/call</b>${fmt(v)}</span>`).join("");
  const percent = (v, dp = 2) => Number.isFinite(v) ? fmt(v, dp) + "%" : "—";
  const stamp = value => {
    if (!value) return "Time unavailable";
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return esc(value) + " close";
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value))
      return esc(value.replace("T", " ")) + " ET";
    return "File dated " + esc(value);
  };
  const indices = ["vix", "skew", "vvix"].map(key => {
    const q = m[key];
    return `<span><b>${key.toUpperCase()}</b>${fmt(q?.price)} ${pct(q?.change_pct)}
      <br><small>${q?.cached ? "Cached · " : ""}${stamp(q?.as_of)}</small></span>`;
  }).join("");
  let chainHtml = '<p class="muted">No chain data in latest refresh.</p>';
  if (chain) {
    optSymbol = chain.symbol;
    const series = r => esc(r?.expiry) + (chain.symbol === "SPX" && r?.root
      ? ` · ${esc(r.root)} ${r.root === "SPXW" ? "PM" : "AM"}` : "");
    const expiryRows = (chain.expiries || []).map((e) =>
      `<tr><td>${series(e)}</td><td>${fmt(e.max_pain)}${e.max_pain_high == null ? "" : "–" + fmt(e.max_pain_high)}</td>
       <td>${fmt(e.atm_strike)}</td><td>${fmt(e.expected_move, 3)}</td>
       <td>${fmtInt(e.call_oi)}</td><td>${fmtInt(e.put_oi)}</td>
       <td>${fmtInt(e.call_volume)}</td><td>${fmtInt(e.put_volume)}</td></tr>`).join("");
    const deltaRows = (chain.delta_chain?.rows || []).map((r) =>
      `<tr><td>${fmt(r.call_delta, 3)}</td><td>${percent(r.call_iv)}</td>
       <td>${fmtInt(r.call_oi)}</td><td><b>${fmt(r.strike)}</b></td>
       <td>${fmtInt(r.put_oi)}</td><td>${percent(r.put_iv)}</td>
       <td>${fmt(r.put_delta, 3)}</td></tr>`).join("");
    const unusual = (chain.unusual_volume || []).map((u) =>
      `<tr><td>${esc(u.type)}</td><td>${fmt(u.strike)}</td><td>${series(u)}</td>
       <td>${fmtInt(u.volume)}</td><td>${fmtInt(u.open_interest)}</td>
       <td>${percent(u.iv)}</td></tr>`).join("");
    const skew = chain.skew;
    chainHtml = `
    ${priceMove}
    <div class="kv">
      <span><b>${esc(chain.symbol)} spot (delayed)</b>${fmt(chain.spot)}</span>
      <span><b>IV30</b>${percent(chain.iv30)}</span>
      <span><b>Put/call (volume)</b>${fmt(chain.pcr_volume)}</span>
      <span><b>Put/call (open interest)</b>${fmt(chain.pcr_oi)}</span>
      <span><b>Modelled net GEX / 1% move</b>${Number.isFinite(chain.net_gex) ? chain.net_gex.toLocaleString("en-US",{style:"currency",currency:"USD",maximumFractionDigits:0}) : "—"}</span>
      <span><b>Peak positive / negative GEX strikes</b>${fmt(chain.call_wall)} / ${fmt(chain.put_wall)}</span>
      <span><b>Near 25Δ skew${skew ? " · " + series(skew) : ""}</b>${skew ? `${skew.skew_vol_pts > 0 ? "+" : ""}${fmt(skew.skew_vol_pts)} vol pts
      <br><small>Put ${fmt(skew.put_delta, 3)}Δ · ${percent(skew.put_iv)} IV / Call ${fmt(skew.call_delta, 3)}Δ · ${percent(skew.call_iv)} IV</small>` : "—"}</span>
    </div>
    <p class="muted">${chain.cached ? "<b>Cached chain. Contract eligibility may have changed.</b> " : ""}Underlying last trade · ${stamp(chain.as_of)}. ${chain.calculated_at ?
      `Chain checked ${sgt(chain.calculated_at)}. Ratios and activity cover all eligible standard expirations at that check.` :
      "Earlier snapshot. Expired or nonstandard contracts may be included."}
      ${chain.early_close_calendar_known === false ? "Early closes are unverified for this year. The filter assumes a 16:00 ET close." : ""}</p>
    <h3>${esc(chain.symbol)} — nearest expirations</h3>
    <table><tr><th>Expiry</th><th>Max pain</th><th>ATM strike</th><th>Straddle mid</th><th>Call OI</th><th>Put OI</th><th>Call vol</th><th>Put vol</th></tr>${expiryRows}</table>
    <p class="muted">Straddle mid adds the call and put midpoints in price points. A dash indicates an unavailable estimate.</p>
    <h3>${esc(chain.symbol)} — modelled GEX by strike · 0–45 days · ±15% of spot</h3>
    <p class="muted">This scenario assumes dealers hold long calls and short puts. Actual positions are unknown.</p>
    <canvas class="chart" id="gex-chart"></canvas>
    <h3>${esc(chain.symbol)} — delta chain · ${series(chain.delta_chain)}</h3>
    <table><tr><th>Call Δ</th><th>Call IV</th><th>Call OI</th><th>Strike</th><th>Put OI</th><th>Put IV</th><th>Put Δ</th></tr>${deltaRows}</table>
    <h3>${esc(chain.symbol)} — unusual volume (delayed)</h3>
    <p class="muted">Top 10 by volume where volume exceeds both 500 contracts and reported open interest. Trade direction is unknown.</p>
    <table><tr><th>Type</th><th>Strike</th><th>Expiry</th><th>Volume</th><th>Open interest</th><th>IV</th></tr>
    ${unusual || '<tr><td colspan="6">None flagged in the delayed chain.</td></tr>'}</table>`;
  }
  return `<div class="panel"><h2>Options · Cboe</h2>
    ${priceMove}
    <p class="muted">The price move uses the underlying quote, which can update separately from the delayed chain. Put/call activity and modelled gamma exposure alone cannot establish direction.</p>
    <p class="muted">${chain ? `<a href="#chain" id="jump-chain">Jump to the ${esc(optSymbol)} options chain</a> or choose another symbol below. ` : ""}Quotes are delayed. Open interest (OI) updates separately from traded volume.</p>
    <details><summary>How to read these numbers</summary>
      <p><b>Calls and puts.</b> At expiry a standard call has intrinsic value above its strike and a put below it. Profit for a buyer also depends on the premium paid and costs.</p>
      <p><b>Put/call ratio.</b> Divide put volume by call volume, or put OI by call OI for the OI ratio. High readings alone cannot identify buyers, sellers, hedges or market direction.</p>
      <p><b>Delta and implied volatility.</b> Delta estimates the premium change for a one-point rise in the underlying, all else equal. IV is annualised volatility implied by options prices. IV30 covers 30 days.</p>
      <p><b>Skew.</b> Put IV minus call IV in volatility points. We use the closest available deltas to −0.25 and +0.25 within 0.05 at the first eligible series at least seven days out.</p>
      <p><b>ATM straddle.</b> At the listed strike nearest spot, add both bid/ask midpoints. Both bids must be positive and no higher than their asks. At that premium a buyer breaks even at expiry at the strike plus or minus the premium before costs. This gives no guaranteed trading range.</p>
      <p><b>Max pain.</b> The listed strike or range minimising total intrinsic payout weighted by open interest. It does not predict the settlement price.</p>
      <p><b>Gamma exposure.</b> Estimated change in dollar delta from gamma for a 1% rise, using gamma × OI × 100 × spot² × 0.01 with calls positive and puts negative. Peaks mark the largest signed exposures under this assumption.</p>
      <p><b>Coverage.</b> The settlement filter removes expiring SPX and SPXO series at 09:30 ET. It removes SPXW, equity and ETF series at 16:00 ET or 13:00 ET on scheduled early closes in the <a href="https://www.cboe.com/about/hours/us-options/" target="_blank" rel="noopener">2026–2027 Cboe calendar</a>. Trading hours can differ from these cutoffs.</p>
    </details></div>
  <div class="panel"><h3>Cboe daily volume put/call ratios ${pcr.date ? "· " + esc(pcr.date) : ""}</h3>
    <div class="kv">${pcrCards}</div>
    <canvas class="chart" id="pcr-chart"></canvas>
    <p class="muted">Total ratio over ${(m.pcr_history || []).length} published sessions. <a href="https://www.cboe.com/markets/us/options/market-statistics/daily" target="_blank" rel="noopener">Cboe daily statistics</a> include the full reported session. The SPX family combines SPX, SPXW and SPXO.</p></div>
  <div class="panel"><h3>Volatility indices · Cboe delayed</h3>
    <div class="kv">${indices}
      <span><b>VIX percentile · 252 closes</b>${percent(m.vix_percentile_1y, 1)}</span>
    </div>
    <canvas class="chart" id="vix-chart"></canvas>
    <p class="muted">Changes use the prior official close. The percentile is the share of the last 252 closes below the displayed VIX. The chart shows up to 90 daily closes.</p></div>
  <div class="panel" id="chain"><h3>${esc(optSymbol)} options chain</h3>
    <div class="chips">${Object.values(chains).map((c) =>
      `<button data-opt="${esc(c.symbol)}" aria-pressed="${c.symbol === optSymbol}">${esc(c.label)}${c.cached ? " · Cached" : ""}</button>`).join("")}</div>
    ${chainHtml}</div>`;
}

const hasValue = value => value !== null && value !== undefined && value !== "";
const singaporeDay = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Singapore"});
const daySG = date => singaporeDay.format(new Date(date));

// Only classify releases with a defined comparison and unit. In particular,
// GDP price indices, inflation and rate decisions have no directional rule.
const surpriseRules = [
  [/^(?:(?:Advance|Flash|Prelim|Final|Revised|Core) )?(?:GDP|Retail Sales|Business Investment|Durable Goods Orders|Industrial Production|Manufacturing Production|Personal Income|Personal Spending|Housing Starts) (?:m\/m|q\/q|y\/y)$/i, "%", 1],
  [/^(?:(?:Flash|Final|Prelim) )?(?:Manufacturing PMI|Services PMI|Composite PMI|ISM Manufacturing PMI|ISM Services PMI|CBI Realized Sales|(?:CB )?Consumer Confidence|Richmond Manufacturing Index)$/i, "index", 1],
  [/^(?:(?:ADP Weekly|ADP Non-Farm|Non-Farm|Full-Time) )?Employment Change$|^Non[- ]?farm Payrolls$/i, "count", 1],
  [/^(?:New Home Sales|Existing Home Sales|Housing Starts|Building Permits|JOLTS Job Openings)$/i, "count", 1],
  [/^(?:Unemployment Rate|Jobless Rate)$/i, "%", -1],
  [/^(?:Unemployment Claims|Initial Jobless Claims|Continuing Jobless Claims|Claimant Count Change)$/i, "count", -1],
  [/^Crude Oil Inventories$/i, "count", -1, "Crude oil"],
  [/^Natural Gas Storage$/i, "count", -1, "Natural gas"]
];

function releaseValue(raw) {
  if (typeof raw !== "string" && !Number.isFinite(raw)) return null;
  const text = String(raw).trim().replace(/^−/, "-");
  const parsed = /^([+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?)\s*([%KMB]?)$/i.exec(text);
  if (!parsed) return null;
  const unit = parsed[2].toUpperCase();
  const value = Number(parsed[1].replace(/,/g,"")) * ({K:1e3,M:1e6,B:1e9}[unit] || 1);
  return Number.isFinite(value) ? {value, unit, text} : null;
}

function releaseBias(e) {
  const none = reason => ({kind:"none", reason, subject:""});
  if (e.impact === "Holiday") return none("Holiday");
  const stamp = Date.parse(e.date);
  if (!/(?:Z|[+-]\d\d:\d\d)$/i.test(e.date) || !Number.isFinite(stamp) || stamp > Date.now())
    return none("Release time has not been reached or confirmed.");
  if (e.actual_cached || e.cached || /^(?:stale|failed)/i.test(DATA?.meta?.sources?.calendar?.status))
    return none("The result is cached.");
  const actual = releaseValue(e.actual), forecast = releaseValue(e.forecast);
  if (!actual || !forecast) return none("A numeric result and forecast are required.");
  const title = String(e.title).trim();
  const rule = surpriseRules.find(([pattern])=>pattern.test(title));
  if (!rule) return none("No directional rule for this release.");
  const [,type,sign,commodity] = rule;
  if (!/^(?:AUD|CAD|CHF|CNY|EUR|GBP|JPY|NZD|USD)$/.test(e.country) || (commodity && e.country !== "USD"))
    return none("No matching market.");
  const expected = type === "%" ? "%" : "";
  const scaledCounts = type === "count" && /^[KMB]$/.test(actual.unit) && /^[KMB]$/.test(forecast.unit);
  if (!scaledCounts && (actual.unit !== expected || forecast.unit !== expected))
    return none("Incompatible units.");
  const subject = commodity || e.country;
  const delta = actual.value - forecast.value;
  if (Math.abs(delta) <= Number.EPSILON * Math.max(Math.abs(actual.value), Math.abs(forecast.value)))
    return {kind:"flat", reason:title + " matched the forecast of " + forecast.text + ".", subject};
  const basis = commodity ? "A larger draw or smaller build tends to favor the commodity." :
    sign < 0 ? "Lower joblessness tends to favor the currency." : "Stronger activity or hiring tends to favor the currency.";
  const reason = title + " came in " + (delta > 0 ? "above" : "below") + " forecast (" +
    actual.text + " vs " + forecast.text + "). " + basis;
  return {kind:delta * sign > 0 ? "bull" : "bear", reason, subject};
}

// Keep upstream titles intact for matching. U.S. and UK GDP use different
// conventions even though both calendars abbreviate the period as q/q.
const releaseUnits = new Map([
  ["USD|ADP Weekly Employment Change", "weekly average over 4 weeks"],
  ["USD|New Home Sales", "seasonally adjusted annual rate"],
  ["USD|Crude Oil Inventories", "weekly change in barrels"],
  ["USD|Natural Gas Storage", "weekly change in cubic feet"],
  ["USD|Core Durable Goods Orders m/m", "excluding transportation"],
  ["GBP|Current Account", "GBP"],
  ["GBP|Public Sector Net Borrowing", "GBP"]
]);
function releaseTitle(e) {
  const units = e.country === "USD" && /\bGDP( Price Index)? q\/q$/i.test(e.title)
    ? "annualized" : releaseUnits.get(`${e.country}|${e.title}`);
  return units ? `${e.title} (${units})` : e.title;
}

// The previous column in the weekly feed can retain a value published before
// a revision. Show both vintages only for the exact release and feed value.
const novIncomeRelease = "https://bea.gov/news/2026/personal-income-and-outlays-november-2026";
const priorRevisions = new Map([
  ["AUD|2026-12-21T00:30:00Z|Private Sector Credit m/m", ["0.4%", "0.5%", "RBA",
    "https://www.rba.gov.au/statistics/frequency/fin-agg/2026/fin-agg-1126.html"]],
  ["USD|2026-12-22T15:00:00Z|CB Consumer Confidence", ["103.3", "102.4", "Conference Board",
    "https://www.conference-board.org/topics/consumer-confidence/"]],
  ["USD|2026-12-23T13:30:00Z|Durable Goods Orders m/m", ["0.2%", "0.1%", "Census",
    "https://www.census.gov/manufacturing/m3/adv/current/index.html"]],
  ["USD|2026-12-23T13:30:00Z|Personal Income m/m", ["0.7%", "0.8%", "BEA", novIncomeRelease]],
  ["USD|2026-12-23T13:30:00Z|Personal Spending m/m", ["0.3%", "0.2%", "BEA", novIncomeRelease]],
  ["USD|2026-12-23T15:00:00Z|New Home Sales", ["701K", "632K", "Census",
    "https://www.census.gov/construction/nrs/pdf/newressales_202611.pdf"]]
]);
function priorReading(e) {
  if (!hasValue(e.previous)) return "—";
  const prior = esc(e.previous);
  const stamp = Date.parse(e.date);
  if (!Number.isFinite(stamp) || stamp > Date.now()) return prior;
  const date = new Date(stamp).toISOString().replace(".000Z","Z");
  const note = priorRevisions.get(`${e.country}|${date}|${e.title}`);
  if (!note || note[0] !== e.previous) return prior;
  const [,revised,source,url] = note;
  return `${prior}<br><small>${externalLink(url, `Revised ${revised} · ${source}`)}</small>`;
}

function countdown(event, now=Date.now()) {
  const minutes = Math.ceil((Date.parse(event.date)-now)/60000);
  if (event.impact === "Holiday") return "Holiday";
  if (!Number.isFinite(minutes)) return "—";
  if (minutes <= 0) {
    if (hasValue(event.actual)) return event.actual_cached ? "Reported · cached" : "Reported";
    return calendarNotice(event) ? "Non-numeric" : "Not available";
  }
  const h = Math.floor(minutes/60);
  return h>=24 ? `in ${Math.floor(h/24)}d ${h%24}h` : h ? `in ${h}h ${minutes%60}m` : `in ${minutes}m`;
}

function viewCal() {
  const events = DATA.calendar;
  const currencies = ["All", ...new Set(events.map(e=>e.country).filter(Boolean))];
  if (!currencies.includes(calFilter.currency)) calFilter.currency = "All";
  const today = daySG(Date.now());
  const filtered = events.filter(e =>
    (calFilter.impact === "All" || e.impact === calFilter.impact) &&
    (calFilter.currency === "All" || e.country === calFilter.currency) &&
    (calFilter.when === "all" || (calFilter.when === "today" ? daySG(e.date) === today :
      e.impact === "Holiday" ? daySG(e.date) > today : Date.parse(e.date) > Date.now())));
  filtered.sort((a,b)=>daySG(a.date).localeCompare(daySG(b.date)) ||
    Number(b.impact === "Holiday") - Number(a.impact === "Holiday") || Date.parse(a.date) - Date.parse(b.date));
  const surprises = filtered.map(releaseBias);
  let lastDay = "";
  const rows = filtered.map((e,i)=>{
    const day = new Date(e.date).toLocaleDateString("en-SG",
      {timeZone:"Asia/Singapore",weekday:"short",day:"2-digit",month:"short",year:"numeric"});
    const header = day !== lastDay ? `<tr class="date"><th colspan="8">${esc(day)}</th></tr>` : "";
    lastDay = day;
    const holiday = e.impact === "Holiday";
    const clock = holiday ? "All day" : new Date(e.date).toLocaleTimeString("en-GB",
      {timeZone:"Asia/Singapore",hour:"2-digit",minute:"2-digit"});
    const released = !holiday && Date.parse(e.date) <= Date.now() && hasValue(e.actual);
    const {kind, reason, subject} = surprises[i];
    const badge = kind === "none" ? "" : `<br>${directionBadge(kind, reason, subject)}`;
    return header + `<tr><td>${clock}</td>
      <td>${esc(e.country)}</td><td><span class="badge impact-${esc(e.impact)}">${esc(e.impact)}</span></td>
      <td>${esc(releaseTitle(e))}${badge}</td><td><strong>${released ? esc(e.actual) : "—"}</strong></td>
      <td>${hasValue(e.forecast) ? esc(e.forecast) : "—"}</td><td>${priorReading(e)}</td>
      <td class="muted" data-countdown="${events.indexOf(e)}">${countdown(e)}</td></tr>`;
  }).join("");
  return `<section class="panel">${sectionHead("calendar","Economic calendar")}
    <p class="muted">Singapore time · Forex Factory supplies the schedule, impact ratings and forecasts. PipAtlas supplies reported results. A dash means no figure is available.</p>
    <p class="muted">Previous values may be unrevised or refer to an earlier estimate for the same period. Linked revisions are shown where checked. K, M and B mean thousand, million and billion.</p>
    <div class="filters">${chips([["all","All dates"],["today","Today"],["upcoming","Upcoming"]],calFilter.when,"calwhen")}
    ${chips([["All","All impacts"],["High","High only"]],calFilter.impact,"calimpact")}
    <select id="currency" aria-label="Currency">${currencies.map(c=>`<option value="${esc(c)}" ${c===calFilter.currency ? "selected" : ""}>${c==="All" ? "All currencies" : esc(c)}</option>`).join("")}</select></div>
    ${directionSummary("Surprises vs forecast", surprises.map(s=>s.kind),
      "Rule of thumb for the selected events. Stronger activity or hiring and lower joblessness favor the currency. A larger draw or smaller build favors oil or gas. The reverse is bearish. Neutral means in line. Market reactions vary.")}
    ${rows ? `<table class="calendar"><thead><tr><th>SGT</th><th>Ccy</th><th>Impact</th><th>Event</th><th>Actual</th><th>Forecast</th><th>Previous (feed)</th><th>Status</th></tr></thead>
      <tbody>${rows}</tbody></table>` : '<p class="empty">No events match the filters in this snapshot.</p>'}
    </section>`;
}

const RENDER = { TOPNEWS: viewTopnews, NEWS: viewNews, MON: viewMon, CHT: viewCht,
  INOV: viewInov, SENT: viewSent, COT: viewCot, OPT: viewOpt, CAL: viewCal };

function paintMainChart(q,months) {
  const points = chartPoints(q,months);
  drawLine($("main-chart"),points,undefined,q.label,!months,q.history_gaps);
  if (!months) document.querySelector("[data-return]").innerHTML = chartReturn(points,months,q);
}
function afterRender() {
  if (view === "TOPNEWS" || view === "CHT") {
    const primary = view === "CHT";
    const q = quote(primary ? chartSymbol : overviewSymbol) || DATA.quotes[0];
    if (q) paintMainChart(q,primary ? chartMonths : overviewMonths);
  }
  document.querySelectorAll("[data-spark]").forEach(c => drawLine(c,recentHistory(quote(c.dataset.spark)?.history,3),undefined,undefined,false,quote(c.dataset.spark)?.history_gaps));
  if (view === "COT") document.querySelectorAll("[data-cot]").forEach(c=>{
    drawLine(c,DATA.cot.find(r=>r.name === c.dataset.cot)?.history);
  });
  if (view === "OPT") {
    const m = DATA.options.market || {};
    drawLine($("pcr-chart"),(m.pcr_history || []).map(r=>[r.date,r.total]),"#ff7185","Total put/call ratio");
    drawLine($("vix-chart"),m.vix_history,undefined,"VIX");
    if ($("gex-chart")) drawGex($("gex-chart"),DATA.options.chains[optSymbol]);
  }
}
