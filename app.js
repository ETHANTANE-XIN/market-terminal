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
const pct = (n) => (!Number.isFinite(n)) ? "—"
  : `<span class="${n > 0 ? "up" : n < 0 ? "down" : "flat"}">${n > 0 ? "+" : ""}${fmt(n)}%</span>`;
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
const price = q => fmt(q.price, q.price < 10 ? 4 : q.symbol.endsWith("=X") || q.symbol === "SI=F" ? 3 : 2);
const watching = () => DATA.quotes.filter(q => !hiddenSymbols.has(q.symbol));
const movers = (a,b) => (Math.abs(b.change_pct ?? 0) - Math.abs(a.change_pct ?? 0));
const more = (page,label) => `<button class="text-link" data-view="${page}">${label} ${icon("arrow")}</button>`;
const sectionHead = (glyph,title,action="") => `<div class="section-head"><h2>${icon(glyph)}${title}</h2>${action}</div>`;
const chips = (items,selected,attr) => `<div class="chips">${items.map(item => {
  const [value, label] = Array.isArray(item) ? item : [item,item];
  return `<button data-${attr}="${esc(value)}" aria-pressed="${selected === value}">${esc(label)}</button>`;
}).join("")}</div>`;

function newsTime(value) {
  // Some RSS timestamps have no offset. Keep their supplied time zone unspecified.
  if (!value) return "Time unavailable";
  if (/(?:Z|UT|GMT|UTC|[+-]\d\d:?\d\d)$/i.test(value)) return sgt(value);
  return `${esc(value)} (publisher time)`;
}

function newsList(items) {
  if (!items.length) return '<p class="empty">No matching headlines.</p>';
  return '<ul class="news stories">' + items.map(n =>
    `<li><div class="src">${esc(n.source)} <span>·</span> ${newsTime(n.published)} ${n.cached ? " · Cached" : ""}</div>
      ${externalLink(n.link,n.title)}${icon("external")}</li>`).join("") + "</ul>";
}
function newsMatches() {
  const term = newsQuery.trim().toLowerCase();
  return DATA.news.filter(n => (newsCategory === "All" || n.category === newsCategory)
    && `${n.title} ${n.source}`.toLowerCase().includes(term));
}
function viewNews() {
  const categories = ["All", ...new Set(DATA.news.map(n => n.category))];
  if (!categories.includes(newsCategory)) newsCategory = "All";
  return `<section class="panel">${sectionHead("news","News monitor",
    '<input class="inline" id="news-query" type="search" aria-label="Filter headlines" placeholder="Filter headlines or publishers" value="'+esc(newsQuery)+'">')}
    ${chips(categories,newsCategory,"category")}
    <div id="news-results">${newsList(newsMatches())}</div></section>`;
}

function chartPoints(q,months) {
  return months ? recentHistory(q.history,months) : livePoints(q);
}
function chartReturn(history,months) {
  if (!months) return `${history.length} observation${history.length===1 ? "" : "s"} · SGT`;
  const ret = history.length > 1 && history[0][1] ? (history.at(-1)[1]/history[0][1]-1)*100 : null;
  return `${ranges.find(r=>r[0]===months)[1]} return ${pct(ret)}`;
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
    <div class="chart-head"><div class="current"><strong data-price>${price(q)}</strong> <span data-change>${pct(q.change_pct)}</span> <small data-period>${quotePeriod(q)}</small></div>
      ${chips(ranges,months,"range")}</div>
    <canvas class="chart" id="main-chart"></canvas>
    <div class="chart-foot"><span>${esc(q.currency)} · <span data-time>${quoteTime(q)}</span></span><span data-return>${chartReturn(history,months)}</span></div>
    ${compact ? "" : `<p class="muted">${months ? "Daily prices from Yahoo Finance through " + esc(history.at(-1)?.[0] || "—") + "." : "Up to 15 minutes of observations from this tab, sampled once per second when available."} Prices may be delayed. Use the arrow keys or move across the chart to inspect values.</p>
      ${chips(DATA.quotes.map(s=>s.symbol),q.symbol,"chart")}`}
  </section>`;
}

function viewCht() {
  return chartPanel(quote(chartSymbol) || DATA.quotes[0],chartMonths,false);
}

function calendarPreview() {
  const important = DATA.calendar.filter(e=>e.impact === "High" && Number.isFinite(Date.parse(e.date)));
  const upcoming = important.filter(e=>Date.parse(e.date)>Date.now());
  const rows = upcoming.length ? upcoming.slice(0,5) : important.slice(-5).reverse();
  return `<section class="panel calendar-preview">${sectionHead("calendar","Economic calendar",more("CAL","View all"))}
    <div class="subhead">${upcoming.length ? "Upcoming" : "Recent"} high-impact events · SGT</div>
    ${rows.length ? rows.map(e=>`<button data-view="CAL" class="event">
      <span class="event-code">${esc(e.country)}</span><span>${esc(e.title)}<small>${sgt(e.date)}</small></span>
      <span class="result">${upcoming.length ? countdown(e) : hasValue(e.actual) ? esc(e.actual) : "—"}</span>
    </button>`).join("") : '<p class="empty">No high-impact events in this snapshot.</p>'}</section>`;
}

const topMovers = () => watching().filter(q=>Number.isFinite(q.change_pct)).sort(movers).slice(0,6);
function moverRow(q) {
  return `<button class="move-row" data-quote="${esc(q.symbol)}" data-chart="${esc(q.symbol)}" title="${esc(q.label)} · ${quotePeriod(q)} · ${quoteTime(q)}">
    <span>${esc(labelFor(q))}</span><canvas class="spark" data-spark="${esc(q.symbol)}"></canvas>
    <span data-price>${price(q)}</span><span data-change>${pct(q.change_pct)}</span></button>`;
}
function viewTopnews() {
  return `<div class="dashboard">
    ${chartPanel(quote(overviewSymbol) || DATA.quotes[0],overviewMonths,true)}
    <section class="panel movers">${sectionHead("mover","Top movers",more("MON","Watchlist"))}
      <div class="move-row subhead"><span>Instrument</span><span>3M trend</span><span>Last</span><span>Change</span></div>
      ${topMovers().map(moverRow).join("") || '<p class="empty">No daily moves in your watchlist.</p>'}
    </section>
    <section class="panel headlines">${sectionHead("news","Latest headlines",more("NEWS","All news"))}
      ${newsList(DATA.news.slice(0,6))}
    </section>
    ${calendarPreview()}
  </div>`;
}

function quoteTable(quotes, editable=false) {
  const rows = quotes.map(q => `<tr data-quote="${esc(q.symbol)}"><td><button class="instrument-link" data-chart="${esc(q.symbol)}">
    ${esc(q.label)}<small>${esc(q.symbol)}</small></button></td>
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
    chips([["default","Default"],["movers","Biggest moves"],["name","A–Z"]], watchOrder,"order"))}
    <p class="muted">${savedLocally ? "Changes are saved in this browser." : "Storage unavailable. Changes last for this visit."} Select an instrument to open its chart.</p>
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
  return `<div class="grid">${groups.map(([name,syms])=>`<section class="panel"><h2>${name}</h2>
    ${quoteTable(syms.map(quote).filter(Boolean))}</section>`).join("")}</div>`;
}
function probBar(p) {
  const colour = p >= 50 ? "var(--green)" : "var(--red)";
  return `<div class="bar"><div style="left:0;width:${Math.min(100, Math.max(0, p))}%;background:${colour}"></div></div>`;
}

function viewSent() {
  const s = DATA.sentiment || {};
  const poly = (s.polymarket || []).map((m) =>
    `<tr><td>${externalLink(m.url, m.title)}
     <br><span class="muted">${m.market && m.market !== m.title ? esc(m.market) + " · " : ""}${esc(m.outcome || "First outcome")}</span></td>
     <td>${fmt(m.probability_pct, 1)}%</td><td>${probBar(m.probability_pct)}</td>
     <td>$${fmtInt(m.volume_24h)}</td></tr>`).join("");
  const kalshi = (s.kalshi || []).map((m) =>
    `<tr><td>${externalLink(m.url, m.title)}
     <br><span class="muted">${esc(m.series)}${m.subtitle ? " · " + esc(m.subtitle) : ""}</span></td>
     <td>${fmt(m.probability_pct, 1)}%</td><td>${probBar(m.probability_pct)}</td>
     <td>${fmtInt(m.volume_24h)}</td><td class="muted">${sgt(m.close_time)}</td></tr>`).join("");
  const x = s.x || {};
  const xPosts = (x.posts || []).map((post) =>
    `<li>${externalLink(post.link, post.text)}
     <div class="src">${esc(post.label)} (@${esc(post.account)}) · ${sgt(post.published)}</div></li>`).join("");
  const xPanel = xPosts ? `<div class="panel"><h3>X / Twitter — latest posts from market accounts</h3>
    <p class="muted">Public posts from unofficial Nitter RSS mirrors${x.status && x.status !== "ok" ? " — mirrors currently unreachable, showing last fetched posts" : ""}. Posts may contain unverified claims.</p>
    <ul class="news">${xPosts}</ul></div>` : "";
  return `<div class="panel"><h2>Prediction markets & public posts</h2>
    <p class="muted">Polymarket shows the first outcome price for each event’s most traded contract. Kalshi shows the midpoint of the yes bid and ask. Figures reflect the snapshot time.</p></div>
  <div class="panel"><h3>Polymarket — most traded (24h)</h3>
    <table><tr><th>Event / market</th><th>Prob.</th><th></th><th>24h volume</th></tr>${poly || '<tr><td colspan="4">No data in latest refresh.</td></tr>'}</table></div>
  <div class="panel"><h3>Kalshi — macro &amp; markets contracts</h3>
    <table><tr><th>Contract</th><th>Prob.</th><th></th><th>24h volume</th><th>Closes</th></tr>${kalshi || '<tr><td colspan="5">No data in latest refresh.</td></tr>'}</table></div>
  ${xPanel}`;
}

function viewCot() {
  const rowsAll = DATA.cot || [];
  const groups = ["All", ...new Set(rowsAll.map((r) => r.group))];
  const rows = rowsAll.filter((r) => cotGroup === "All" || r.group === cotGroup)
    .map((r) => {
      const pctOi = r.spec_net_pct_oi;
      const width = Math.min(50, Math.abs(pctOi));
      const bar = `<div class="bar"><div style="${pctOi >= 0
        ? `left:50%;width:${width}%` : `left:${50 - width}%;width:${width}%`};
        background:${pctOi >= 0 ? "var(--green)" : "var(--red)"}"></div></div>`;
      return `<tr><td>${esc(r.name)}<br><span class="muted">${esc(r.group)} · ${esc(r.report_date)}</span></td>
        <td>${signed(r.spec_net)}</td><td>${pctOi == null ? "—" : fmt(pctOi, 1) + "%"}</td><td>${bar}</td>
        <td>${signed(r.spec_change_wow)}</td><td>${fmtInt(r.cot_index)}</td>
        <td>${signed(r.comm_net)}</td><td>${fmtInt(r.open_interest)}</td>
        <td><canvas class="spark" data-cot="${esc(r.name)}"></canvas></td></tr>`;
    }).join("");
  return `<div class="panel"><h2>Futures positioning · CFTC</h2>
    <p class="muted">Weekly Commitments of Traders report · Legacy futures only. Each market shows its report date. The COT index compares current positioning with its range over the past year.</p>
    <div class="chips">${groups.map((g) =>
      `<button data-cotgroup="${esc(g)}" aria-pressed="${cotGroup === g}">${esc(g)}</button>`).join("")}</div>
    <table><tr><th>Market</th><th>Spec net</th><th>% of OI</th><th></th><th>Week change</th>
    <th>COT index</th><th>Commercial net</th><th>Open interest</th><th>1Y net</th></tr>
    ${rows || '<tr><td colspan="9">No COT data in latest refresh.</td></tr>'}</table>
    <details><summary>How to read this</summary>
    <p>Spec net is the difference between non-commercial long and short positions. OI means open interest. A COT index of 100 marks the highest net position in the trailing window, and 0 marks the lowest.</p></details></div>`;
}

function viewOpt() {
  const opt = DATA.options || {};
  const m = opt.market || {};
  const chains = opt.chains || {};
  const chain = chains[optSymbol] || chains.SPY || Object.values(chains)[0];
  const pcr = m.pcr_latest || {};
  const pcrCards = [["Total", pcr.total], ["Index", pcr.index], ["Equity", pcr.equity],
    ["ETP", pcr.etp], ["SPX", pcr.spx], ["VIX", pcr.vix]]
    .map(([k, v]) => `<span><b>${k} put/call</b>${v == null ? "—" : fmt(v)}</span>`).join("");
  let chainHtml = '<p class="muted">No chain data in latest refresh.</p>';
  if (chain) {
    optSymbol = chain.symbol;
    const expiryRows = (chain.expiries || []).map((e) =>
      `<tr><td>${esc(e.expiry)}</td><td>${fmt(e.max_pain)}</td>
       <td>${e.expected_move == null ? "—" : "±" + fmt(e.expected_move)}</td>
       <td>${fmtInt(e.call_oi)}</td><td>${fmtInt(e.put_oi)}</td>
       <td>${fmtInt(e.call_volume)}</td><td>${fmtInt(e.put_volume)}</td></tr>`).join("");
    const deltaRows = ((chain.delta_chain || {}).rows || []).map((r) =>
      `<tr><td>${fmt(r.call_delta, 3)}</td><td>${r.call_iv == null ? "—" : fmt(r.call_iv, 1) + "%"}</td>
       <td>${fmtInt(r.call_oi)}</td><td><b>${fmt(r.strike)}</b></td>
       <td>${fmtInt(r.put_oi)}</td><td>${r.put_iv == null ? "—" : fmt(r.put_iv, 1) + "%"}</td>
       <td>${fmt(r.put_delta, 3)}</td></tr>`).join("");
    const unusual = (chain.unusual_volume || []).map((u) =>
      `<tr><td>${esc(u.type)}</td><td>${fmt(u.strike)}</td><td>${esc(u.expiry)}</td>
       <td>${fmtInt(u.volume)}</td><td>${fmtInt(u.open_interest)}</td>
       <td>${u.iv == null ? "—" : fmt(u.iv, 1) + "%"}</td></tr>`).join("");
    const skew = chain.skew;
    chainHtml = `
    <div class="kv">
      <span><b>${esc(chain.symbol)} spot (delayed)</b>${fmt(chain.spot)}</span>
      <span><b>IV30</b>${chain.iv30 == null ? "—" : fmt(chain.iv30, 1) + "%"}</span>
      <span><b>Put/call (volume)</b>${chain.pcr_volume == null ? "—" : fmt(chain.pcr_volume)}</span>
      <span><b>Put/call (open interest)</b>${chain.pcr_oi == null ? "—" : fmt(chain.pcr_oi)}</span>
      <span><b>Modelled net GEX / 1% move</b>${Number.isFinite(chain.net_gex) ? chain.net_gex.toLocaleString("en-US",{style:"currency",currency:"USD",maximumFractionDigits:0}) : "—"}</span>
      <span><b>Call wall / put wall</b>${fmt(chain.call_wall)} / ${fmt(chain.put_wall)}</span>
      ${skew ? `<span><b>25Δ skew (${esc(skew.expiry)})</b>${skew.skew_vol_pts > 0 ? "+" : ""}${fmt(skew.skew_vol_pts, 1)} vol pts (put IV ${fmt(skew.put_iv, 1)}% vs call IV ${fmt(skew.call_iv, 1)}%)</span>` : ""}
    </div>
    <p class="muted">Cboe timestamp ${esc(chain.as_of)} · Delayed quotes. GEX assumes dealers are long calls and short puts. Volume comparisons cannot identify trade direction. A missing expected move means the at-the-money call and put lacked a usable pair of quotes.</p>
    <h3>${esc(chain.symbol)} — by expiry: max pain &amp; expected move</h3>
    <table><tr><th>Expiry</th><th>Max pain</th><th>Expected move</th><th>Call OI</th><th>Put OI</th><th>Call vol</th><th>Put vol</th></tr>${expiryRows}</table>
    <h3>${esc(chain.symbol)} — modelled GEX by strike (≤45 days)</h3>
    <canvas class="chart" id="gex-chart"></canvas>
    <h3>${esc(chain.symbol)} — delta chain (${esc((chain.delta_chain || {}).expiry || "")})</h3>
    <table><tr><th>Call Δ</th><th>Call IV</th><th>Call OI</th><th>Strike</th><th>Put OI</th><th>Put IV</th><th>Put Δ</th></tr>${deltaRows}</table>
    <h3>${esc(chain.symbol)} — unusual volume (delayed)</h3>
    <table><tr><th>Type</th><th>Strike</th><th>Expiry</th><th>Volume</th><th>Open interest</th><th>IV</th></tr>
    ${unusual || '<tr><td colspan="6">None flagged in the delayed chain.</td></tr>'}</table>`;
  }
  return `<div class="panel"><h2>Options · Cboe</h2>
    <p class="muted">Market-wide put/call ratios and volatility indices appear first. <a href="#chain" id="jump-chain">Jump to the ${esc(optSymbol)} options chain</a> or select another symbol below. GLD tracks gold.</p>
    <details><summary>How to read this — options basics</summary>
      <p><b>Call vs put:</b> a call gains if price rises above its strike; a put gains if price falls below its strike. Traders use them to bet or to hedge.</p>
      <p><b>Strike &amp; expiry:</b> every contract has a price level (strike) and a deadline (expiry). After expiry it is worthless unless it finished in the money.</p>
      <p><b>Delta:</b> roughly how much the option price moves for a $1 move in the underlying, and a rough guide to the chance of expiring in the money. A 0.25-delta call is well out of the money.</p>
      <p><b>IV (implied volatility) &amp; skew:</b> IV is the future move size baked into option prices. Skew compares downside put IV with upside call IV — puts costing more means traders pay up for crash protection.</p>
      <p><b>Put/call ratio:</b> put volume divided by call volume. High readings mean lots of hedging/bearish bets; it does not show whether puts were bought or sold.</p>
      <p><b>Max pain</b> is the strike with the smallest aggregate intrinsic payout across open contracts for that expiry.</p>
      <p><b>Expected move:</b> the ± range options pricing implies by expiry, from the at-the-money straddle.</p>
      <p><b>GEX / walls:</b> an estimate of how dealer hedging might dampen (positive GEX) or amplify (negative GEX) moves, and the strikes with the biggest modelled exposure. Exact dealer positions are not public, so treat it as a model, not a fact.</p>
      <p><b>Unusual volume:</b> contracts trading more than their open interest — someone is active there, but delayed data cannot tell you if they bought or sold.</p>
    </details></div>
  <div class="panel"><h3>Market-wide — Cboe official put/call ratios ${pcr.date ? "(" + esc(pcr.date) + ")" : ""}</h3>
    <div class="kv">${pcrCards}</div>
    <canvas class="chart" id="pcr-chart"></canvas>
    <p class="muted">Daily official ratios, raw volume only — no buy/sell intent. Chart: total put/call, last ${((m.pcr_history) || []).length} sessions.</p></div>
  <div class="panel"><h3>Volatility indices · Cboe delayed</h3>
    <div class="kv">
      <span><b>VIX</b>${m.vix ? fmt(m.vix.price) + " " + pct(m.vix.change_pct) : "—"}</span>
      <span><b>VIX 1Y percentile</b>${m.vix_percentile_1y == null ? "—" : fmtInt(m.vix_percentile_1y) + "%"}</span>
      <span><b>SKEW</b>${m.skew ? fmt(m.skew.price) : "—"}</span>
      <span><b>VVIX</b>${m.vvix ? fmt(m.vvix.price) : "—"}</span>
    </div>
    <canvas class="chart" id="vix-chart"></canvas>
    <p class="muted">Cboe timestamp ${esc(m.vix?.as_of || "unavailable")}. The market overview uses Yahoo Finance quotes, which may differ.</p></div>
  <div class="panel" id="chain"><h3>${esc(optSymbol)} options chain</h3>
    <div class="chips">${Object.values(chains).map((c) =>
      `<button data-opt="${esc(c.symbol)}" aria-pressed="${c.symbol === optSymbol}">${esc(c.label)}</button>`).join("")}</div>
    ${chainHtml}</div>`;
}
const hasValue = value => value !== null && value !== undefined && value !== "";
const daySG = date => new Date(date).toLocaleDateString("en-CA",{timeZone:"Asia/Singapore"});
function countdown(event, now=Date.now()) {
  const minutes = Math.ceil((Date.parse(event.date)-now)/60000);
  if (event.impact === "Holiday") return "Holiday";
  if (!Number.isFinite(minutes)) return "—";
  if (hasValue(event.actual)) return "Reported";
  if (minutes <= 0) return "No result";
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
    (calFilter.when === "all" || (calFilter.when === "today" ? daySG(e.date) === today : Date.parse(e.date)>Date.now())));
  let lastDay = "";
  const rows = filtered.map(e=>{
    const day = new Date(e.date).toLocaleDateString("en-SG",
      {timeZone:"Asia/Singapore",weekday:"short",day:"2-digit",month:"short",year:"numeric"});
    const header = day !== lastDay ? `<tr class="date"><th colspan="8">${esc(day)}</th></tr>` : "";
    lastDay = day;
    return header + `<tr><td>${new Date(e.date).toLocaleTimeString("en-GB",{timeZone:"Asia/Singapore",hour:"2-digit",minute:"2-digit"})}</td>
      <td>${esc(e.country)}</td><td><span class="badge impact-${esc(e.impact)}">${esc(e.impact)}</span></td>
      <td>${esc(e.title)}</td><td><strong>${hasValue(e.actual) ? esc(e.actual) : "—"}</strong></td>
      <td>${hasValue(e.forecast) ? esc(e.forecast) : "—"}</td><td>${hasValue(e.previous) ? esc(e.previous) : "—"}</td>
      <td class="muted" data-countdown="${events.indexOf(e)}">${countdown(e)}</td></tr>`;
  }).join("");
  return `<section class="panel">${sectionHead("calendar","Economic calendar")}
    <p class="muted">Singapore time · Forex Factory schedule and PipAtlas results. A dash means no value was supplied in this snapshot.</p>
    <div class="filters">${chips([["all","All dates"],["today","Today"],["upcoming","Upcoming"]],calFilter.when,"calwhen")}
    ${chips([["All","All impacts"],["High","High only"]],calFilter.impact,"calimpact")}
    <select id="currency" aria-label="Currency">${currencies.map(c=>`<option value="${esc(c)}" ${c===calFilter.currency ? "selected" : ""}>${c==="All" ? "All currencies" : esc(c)}</option>`).join("")}</select></div>
    ${rows ? `<table class="calendar"><thead><tr><th>SGT</th><th>Ccy</th><th>Impact</th><th>Event</th><th>Actual</th><th>Forecast</th><th>Previous</th><th>Status</th></tr></thead>
      <tbody>${rows}</tbody></table>` : '<p class="empty">No events match the filters in this snapshot.</p>'}
    </section>`;
}

const RENDER = { TOPNEWS: viewTopnews, NEWS: viewNews, MON: viewMon, CHT: viewCht,
  INOV: viewInov, SENT: viewSent, COT: viewCot, OPT: viewOpt, CAL: viewCal };

function paintMainChart(q,months) {
  const points = chartPoints(q,months);
  drawLine($("main-chart"),points,undefined,q.label,!months);
  if (!months) document.querySelector("[data-return]").textContent = chartReturn(points,months);
}
function afterRender() {
  if (view === "TOPNEWS" || view === "CHT") {
    const primary = view === "CHT";
    const q = quote(primary ? chartSymbol : overviewSymbol) || DATA.quotes[0];
    if (q) paintMainChart(q,primary ? chartMonths : overviewMonths);
  }
  document.querySelectorAll("[data-spark]").forEach(c => drawLine(c,recentHistory(quote(c.dataset.spark)?.history,3)));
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
