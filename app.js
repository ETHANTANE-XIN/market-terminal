"use strict";
/* Market Terminal — static front end. Reads data.json (refreshed hourly
   by GitHub Actions). No keys, no saved state: watchlist edits last only
   for this visit. */
let DATA = null;
let view = "TOPNEWS";
let chartSymbol = "GC=F";
let chartMonths = 3;
let optSymbol = "SPY";
let watchlist = null; // visit-only copy of symbols
let calFilter = { impact: "All", currency: "All", when: "week" };
let cotGroup = "All";

const VIEWS = ["TOPNEWS", "NEWS", "MON", "CHT", "INOV", "SENT", "COT", "OPT", "CAL"];
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, dp = 2) => (n == null || isNaN(n)) ? "—"
  : Number(n).toLocaleString("en-SG", { minimumFractionDigits: dp, maximumFractionDigits: dp });
const fmtInt = (n) => (n == null || isNaN(n)) ? "—"
  : Math.round(Number(n)).toLocaleString("en-SG");
const pct = (n) => (n == null || isNaN(n)) ? "—"
  : `<span class="${n >= 0 ? "up" : "down"}">${n >= 0 ? "+" : ""}${fmt(n)}%</span>`;
const signed = (n) => (n == null || isNaN(n)) ? "—"
  : `<span class="${n >= 0 ? "up" : "down"}">${n >= 0 ? "+" : ""}${fmtInt(n)}</span>`;
const quote = (sym) => (DATA.quotes || []).find((q) => q.symbol === sym);
const sgt = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d)) return esc(iso);
  return d.toLocaleString("en-SG", { timeZone: "Asia/Singapore",
    day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) + " SGT";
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

function drawLine(canvas, points, color) {
  if (!canvas || !points || points.length < 2) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(dpr, dpr);
  const vals = points.map((p) => p[1]);
  const min = Math.min(...vals), max = Math.max(...vals);
  const pad = (max - min) * 0.08 || 1;
  const x = (i) => 4 + (w - 8) * i / (points.length - 1);
  const y = (v) => h - 6 - (h - 12) * (v - min + pad) / (max - min + 2 * pad);
  ctx.strokeStyle = "#232a3a"; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, y(vals[0])); ctx.lineTo(w, y(vals[0])); ctx.stroke();
  ctx.strokeStyle = color || "#f5a623"; ctx.lineWidth = 1.6;
  ctx.beginPath();
  points.forEach((p, i) => (i ? ctx.lineTo(x(i), y(p[1])) : ctx.moveTo(x(i), y(p[1]))));
  ctx.stroke();
  ctx.fillStyle = "#8b94a7"; ctx.font = "10px Consolas, monospace";
  ctx.fillText(fmt(max), 4, 11);
  ctx.fillText(fmt(min), 4, h - 2);
}

function newsList(items, limit) {
  if (!items || !items.length) return '<p class="muted">No headlines in the latest data.</p>';
  return '<ul class="news">' + items.slice(0, limit || items.length).map((n) =>
    `<li>${externalLink(n.link, n.title)}
     <div class="src">${esc(n.source)} · ${esc(n.category)} · ${esc(n.published)}</div></li>`
  ).join("") + "</ul>";
}

function quoteTable(symbols) {
  const rows = symbols.map(quote).filter(Boolean).map((q) =>
    `<tr><td>${esc(q.label)}<br><span class="muted">${esc(q.symbol)}</span></td>
     <td>${fmt(q.price, q.price < 10 ? 4 : 2)}</td><td>${pct(q.change_pct)}</td>
     <td class="muted">${sgt(q.as_of)}</td></tr>`).join("");
  return `<table><tr><th>Instrument</th><th>Last</th><th>Day</th><th>As of</th></tr>${rows}</table>`;
}

/* ---------------- views ---------------- */
function viewTopnews() {
  const news = DATA.news || [];
  const lead = news[0];
  const gold = quote("GC=F"), spx = quote("^GSPC"), vix = quote("^VIX");
  const cats = ["Markets", "Macro", "Companies", "Commodities"];
  return `
  <div class="panel lead"><h2>${lead ? externalLink(lead.link, lead.title) : "No headlines yet"}</h2>
    <p class="muted">${lead ? esc(lead.source) + " · " + esc(lead.published) : ""}</p>
    <div class="kv">
      <span><b>Gold futures</b>${gold ? fmt(gold.price) + " " + pct(gold.change_pct) : "—"}</span>
      <span><b>S&amp;P 500</b>${spx ? fmt(spx.price) + " " + pct(spx.change_pct) : "—"}</span>
      <span><b>VIX</b>${vix ? fmt(vix.price) + " " + pct(vix.change_pct) : "—"}</span>
    </div></div>
  <div class="grid">
    ${cats.map((c) => `<div class="panel"><h3>${c}</h3>${newsList(news.filter((n) => n.category === c), 6)}</div>`).join("")}
  </div>
  <div class="panel"><h3>Market snapshot — S&amp;P 500, 3 months</h3>
    <canvas class="chart" id="snap-chart"></canvas>
    <p class="muted">Daily closes, Yahoo Finance. Delayed data.</p></div>
  <div class="panel"><h3>Watchlist movers</h3>
    ${quoteTable([...(DATA.quotes || [])].sort((a, b) =>
      Math.abs(b.change_pct || 0) - Math.abs(a.change_pct || 0)).slice(0, 6).map((q) => q.symbol))}
  </div>`;
}

function viewNews() {
  return `<div class="panel"><h2>NEWS — News monitor</h2>
    <p class="muted">Headlines from public RSS feeds (MarketWatch, CNBC, Investing.com, FXStreet). Links open at the publisher.</p>
    ${newsList(DATA.news || [], 60)}</div>`;
}

function viewMon() {
  if (!watchlist) watchlist = (DATA.quotes || []).map((q) => q.symbol);
  const rows = watchlist.map(quote).filter(Boolean).map((q) =>
    `<tr><td>${esc(q.label)}<br><span class="muted">${esc(q.symbol)}</span></td>
     <td>${fmt(q.price, q.price < 10 ? 4 : 2)}</td><td>${pct(q.change_pct)}</td>
     <td><canvas class="spark" data-spark="${esc(q.symbol)}"></canvas></td>
     <td><button class="action" data-chart="${esc(q.symbol)}">CHT</button>
         <button class="action" data-remove="${esc(q.symbol)}">✕</button></td></tr>`).join("");
  const available = (DATA.quotes || []).filter((q) => !watchlist.includes(q.symbol));
  return `<div class="panel"><h2>MON — Watchlist / monitor</h2>
    <p class="muted">Watchlist edits are for this visit only and are <b>not saved</b> — this is a static page with no account or server storage. Quotes are delayed.</p>
    <table><tr><th>Instrument</th><th>Last</th><th>Day</th><th>3M</th><th></th></tr>${rows}</table>
    ${available.length ? `<div class="chips"><span class="muted">Add back:</span>${available.map((q) =>
      `<button data-add="${esc(q.symbol)}">+ ${esc(q.symbol)}</button>`).join("")}</div>` : ""}
    </div>`;
}

function viewCht() {
  const q = quote(chartSymbol) || (DATA.quotes || [])[0];
  if (!q) return '<div class="panel">No quote data.</div>';
  chartSymbol = q.symbol;
  const ranges = [[1, "1M"], [3, "3M"], [6, "6M"], [12, "1Y"]];
  const hist = recentHistory(q.history, chartMonths);
  const ret = hist.length > 1 ? (hist[hist.length - 1][1] / hist[0][1] - 1) * 100 : null;
  return `<div class="panel"><h2>CHT — ${esc(q.label)} (${esc(q.symbol)})</h2>
    <div class="kv"><span><b>Last</b>${fmt(q.price, q.price < 10 ? 4 : 2)} ${esc(q.currency)}</span>
    <span><b>Day</b>${pct(q.change_pct)}</span>
    <span><b>Range return</b>${pct(ret)}</span>
    <span><b>As of</b>${sgt(q.as_of)}</span></div>
    <div class="chips">${ranges.map(([months, label]) =>
      `<button data-range="${months}" class="${chartMonths === months ? "active" : ""}">${label}</button>`).join("")}</div>
    <canvas class="chart" id="main-chart"></canvas>
    <div class="chips">${(DATA.quotes || []).map((s) =>
      `<button data-chart="${esc(s.symbol)}" class="${s.symbol === q.symbol ? "active" : ""}">${esc(s.symbol)}</button>`).join("")}</div>
    <p class="muted">Daily closes from Yahoo Finance, delayed. Type any symbol above in the command bar to jump here if it is in the data set.</p></div>`;
}

function viewInov() {
  const groups = [
    ["Indices", ["^GSPC", "^IXIC", "^DJI", "^STI"]],
    ["Commodities & crypto", ["GC=F", "SI=F", "CL=F", "BTC-USD", "ETH-USD"]],
    ["FX", ["EURUSD=X", "GBPUSD=X", "USDJPY=X", "USDSGD=X", "AUDUSD=X", "DX-Y.NYB"]],
    ["Rates & volatility", ["^TNX", "^VIX"]],
  ];
  return `<div class="panel"><h2>INOV — Market overview</h2>
    <p class="muted">Delayed quotes. As-of times are shown per instrument.</p></div>
    <div class="grid">${groups.map(([name, syms]) =>
      `<div class="panel"><h3>${name}</h3>${quoteTable(syms)}</div>`).join("")}</div>`;
}

function probBar(p) {
  const colour = p >= 50 ? "var(--green)" : "var(--red)";
  return `<div class="bar"><div style="left:0;width:${Math.min(100, Math.max(0, p))}%;background:${colour}"></div></div>`;
}

function viewSent() {
  const s = DATA.sentiment || {};
  const poly = (s.polymarket || []).map((m) =>
    `<tr><td>${externalLink(m.url, m.title)}
     <br><span class="muted">${esc(m.market)}</span></td>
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
    <p class="muted">Real posts from public accounts via unofficial Nitter RSS mirrors (X has no free official API)${x.status && x.status !== "ok" ? " — mirrors currently unreachable, showing last fetched posts" : ""}. Posts are opinion and breaking-news claims, not verified facts; no sentiment score is invented from them.</p>
    <ul class="news">${xPosts}</ul></div>` : "";
  return `<div class="panel"><h2>SENT — Public opinion / prediction markets</h2>
    <p class="muted">Probabilities are what traders are paying, not forecasts. Polymarket shows the leading outcome of each top event by 24h volume; Kalshi shows the mid-point of the yes bid/ask.</p></div>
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
      const pctOi = r.spec_net_pct_oi || 0;
      const width = Math.min(50, Math.abs(pctOi));
      const bar = `<div class="bar"><div style="${pctOi >= 0
        ? `left:50%;width:${width}%` : `left:${50 - width}%;width:${width}%`};
        background:${pctOi >= 0 ? "var(--green)" : "var(--red)"}"></div></div>`;
      return `<tr><td>${esc(r.name)}<br><span class="muted">${esc(r.group)} · ${esc(r.report_date)}</span></td>
        <td>${signed(r.spec_net)}</td><td>${fmt(pctOi, 1)}%</td><td>${bar}</td>
        <td>${signed(r.spec_change_wow)}</td><td>${r.cot_index == null ? "—" : r.cot_index}</td>
        <td>${signed(r.comm_net)}</td><td>${fmtInt(r.open_interest)}</td>
        <td><canvas class="spark" data-cot="${esc(r.name)}"></canvas></td></tr>`;
    }).join("");
  return `<div class="panel"><h2>COT — Futures positioning (CFTC)</h2>
    <p class="muted">Commitments of Traders, legacy futures-only report. Positions are as of the report date shown (usually the prior Tuesday) and published weekly with a lag — this is positioning, not a forecast. “Speculators” = non-commercial traders; COT index 0–100 shows where the net position sits in its past-year range (near 100 = crowded long, near 0 = crowded short).</p>
    <div class="chips">${groups.map((g) =>
      `<button data-cotgroup="${esc(g)}" class="${cotGroup === g ? "active" : ""}">${esc(g)}</button>`).join("")}</div>
    <table><tr><th>Market</th><th>Spec net</th><th>% of OI</th><th></th><th>Week change</th>
    <th>COT index</th><th>Commercial net</th><th>Open interest</th><th>1Y net</th></tr>
    ${rows || '<tr><td colspan="9">No COT data in latest refresh.</td></tr>'}</table>
    <details><summary>How to read this</summary>
    <p>Large speculators (funds) tend to follow trends; commercials (producers/users of the commodity) tend to hedge against them, so their net is usually opposite. Extremes matter more than direction: a very crowded long (COT index near 100) means many buyers are already in, so bad news can trigger a sharp unwind. A low index with price rising can mean room for speculators to add.</p></details></div>`;
}

function viewOpt() {
  const opt = DATA.options || {};
  const m = opt.market || {};
  const chains = opt.chains || {};
  const chain = chains[optSymbol] || chains.SPY;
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
      <span><b>Modelled net GEX / 1% move</b>$${fmtInt(chain.net_gex)}</span>
      <span><b>Call wall / put wall</b>${fmt(chain.call_wall)} / ${fmt(chain.put_wall)}</span>
      ${skew ? `<span><b>25Δ skew (${esc(skew.expiry)})</b>+${fmt(skew.skew_vol_pts, 1)} vol pts (put IV ${fmt(skew.put_iv, 1)}% vs call IV ${fmt(skew.call_iv, 1)}%)</span>` : ""}
    </div>
    <p class="muted">Chain as of ${esc(chain.as_of)} (Cboe delayed, roughly 15–20 minutes behind during US hours). GEX is a modelled estimate assuming dealers are long calls and short puts — exact dealer positions are not public. Unusual volume shows delayed volume vs open interest only; it does not show whether contracts were bought or sold.</p>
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
  return `<div class="panel"><h2>OPT — Options data (free Cboe data only)</h2>
    <p><b>Top sections are market-wide</b> — put/call ratios and VIX/SKEW cover the whole US options market, not one ticker.
    <b>Chain analytics below are ticker-specific</b> — one ticker at a time, currently ${esc(optSymbol)}. Tap a ticker to change it.
    GLD is the gold proxy: spot XAU/USD has no US options chain, so GLD options are the closest listed read on gold positioning.</p>
    <details><summary>How to read this — options basics</summary>
      <p><b>Call vs put:</b> a call gains if price rises above its strike; a put gains if price falls below its strike. Traders use them to bet or to hedge.</p>
      <p><b>Strike &amp; expiry:</b> every contract has a price level (strike) and a deadline (expiry). After expiry it is worthless unless it finished in the money.</p>
      <p><b>Delta:</b> roughly how much the option price moves for a $1 move in the underlying, and a rough guide to the chance of expiring in the money. A 0.25-delta call is well out of the money.</p>
      <p><b>IV (implied volatility) &amp; skew:</b> IV is the future move size baked into option prices. Skew compares downside put IV with upside call IV — puts costing more means traders pay up for crash protection.</p>
      <p><b>Put/call ratio:</b> put volume divided by call volume. High readings mean lots of hedging/bearish bets; it does not show whether puts were bought or sold.</p>
      <p><b>Max pain:</b> the price where the most options expire worthless. A curiosity some traders watch into expiry, not a magnet with proven pull.</p>
      <p><b>Expected move:</b> the ± range options pricing implies by expiry, from the at-the-money straddle.</p>
      <p><b>GEX / walls:</b> an estimate of how dealer hedging might dampen (positive GEX) or amplify (negative GEX) moves, and the strikes with the biggest modelled exposure. Exact dealer positions are not public, so treat it as a model, not a fact.</p>
      <p><b>Unusual volume:</b> contracts trading more than their open interest — someone is active there, but delayed data cannot tell you if they bought or sold.</p>
    </details></div>
  <div class="panel"><h3>Market-wide — Cboe official put/call ratios ${pcr.date ? "(" + esc(pcr.date) + ")" : ""}</h3>
    <div class="kv">${pcrCards}</div>
    <canvas class="chart" id="pcr-chart"></canvas>
    <p class="muted">Daily official ratios, raw volume only — no buy/sell intent. Chart: total put/call, last ${((m.pcr_history) || []).length} sessions.</p></div>
  <div class="panel"><h3>Market-wide — VIX &amp; volatility skew (delayed)</h3>
    <div class="kv">
      <span><b>VIX</b>${m.vix ? fmt(m.vix.price) + " " + pct(m.vix.change_pct) : "—"}</span>
      <span><b>VIX 1Y percentile</b>${m.vix_percentile_1y == null ? "—" : m.vix_percentile_1y + "th"}</span>
      <span><b>SKEW</b>${m.skew ? fmt(m.skew.price) : "—"}</span>
      <span><b>VVIX</b>${m.vvix ? fmt(m.vvix.price) : "—"}</span>
    </div>
    <canvas class="chart" id="vix-chart"></canvas>
    <p class="muted">Free Cboe quotes are delayed at least 15–20 minutes. SKEW rises when traders pay up for far out-of-the-money put protection.</p></div>
  <div class="panel"><h3>Ticker-specific chain analytics: ${esc(optSymbol)}</h3>
    <div class="chips">${Object.values(chains).map((c) =>
      `<button data-opt="${esc(c.symbol)}" class="${c.symbol === optSymbol ? "active" : ""}">${esc(c.label)}</button>`).join("")}</div>
    ${chainHtml}</div>`;
}

function viewCal() {
  const events = DATA.calendar || [];
  const currencies = ["All", ...new Set(events.map((e) => e.country).filter(Boolean))];
  const todaySgt = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Singapore" });
  const filtered = events.filter((e) => {
    if (calFilter.impact === "High" && e.impact !== "High") return false;
    if (calFilter.currency !== "All" && e.country !== calFilter.currency) return false;
    if (calFilter.when === "today") {
      const day = new Date(e.date).toLocaleDateString("en-CA", { timeZone: "Asia/Singapore" });
      if (day !== todaySgt) return false;
    }
    return true;
  });
  const now = Date.now();
  const next = events.find((e) => e.impact === "High" && e.country === "USD" &&
    new Date(e.date).getTime() > now);
  const countdown = (iso) => {
    const diff = new Date(iso).getTime() - now;
    if (diff < 0) return "released";
    const h = Math.floor(diff / 3600000), min = Math.floor(diff % 3600000 / 60000);
    return h >= 24 ? `in ${Math.floor(h / 24)}d ${h % 24}h` : `in ${h}h ${min}m`;
  };
  let lastDay = "";
  const rows = filtered.map((e) => {
    const day = new Date(e.date).toLocaleDateString("en-SG",
      { timeZone: "Asia/Singapore", weekday: "short", day: "2-digit", month: "short" });
    const header = day !== lastDay ? `<tr><td colspan="8"><b>${esc(day)} (SGT)</b></td></tr>` : "";
    lastDay = day;
    const goldMover = e.impact === "High" && e.country === "USD";
    return header + `<tr><td>${sgt(e.date)}</td><td>${esc(e.country)}</td>
      <td><span class="badge impact-${esc(e.impact || "Low")}">${esc(e.impact || "—")}</span></td>
      <td>${esc(e.title)}${goldMover ? ' <span class="badge impact-High">Gold mover</span>' : ""}</td>
      <td><b>${esc(e.actual || "—")}</b></td>
      <td>${esc(e.forecast || "—")}</td><td>${esc(e.previous || "—")}</td>
      <td class="muted">${countdown(e.date)}</td></tr>`;
  }).join("");
  return `<div class="panel"><h2>CAL / ECON — Economic calendar (Forex Factory data)</h2>
    ${next ? `<p><b>Next high-impact USD release:</b> ${esc(next.title)} — ${sgt(next.date)} (${countdown(next.date)}). High-impact USD news usually moves gold.</p>` : ""}
    <p class="muted">Times converted to Singapore time. Events, forecast and previous come from the free Forex Factory feed; Actual values come from PipAtlas's free unofficial actuals feed merged in hourly — a blank Actual means not released yet or not supplied, and forecast is never shown as the result.</p>
    <div class="chips">
      ${[["today", "Today (SGT)"], ["week", "This week"]].map(([v, l]) =>
        `<button data-calwhen="${v}" class="${calFilter.when === v ? "active" : ""}">${l}</button>`).join("")}
      ${["All", "High"].map((v) =>
        `<button data-calimpact="${v}" class="${calFilter.impact === v ? "active" : ""}">${v === "All" ? "All impact" : "High only"}</button>`).join("")}
      ${currencies.map((c) =>
        `<button data-calcurrency="${esc(c)}" class="${calFilter.currency === c ? "active" : ""}">${esc(c)}</button>`).join("")}
    </div>
    <table><tr><th>Time</th><th>Ccy</th><th>Impact</th><th>Event</th><th>Actual</th><th>Forecast</th><th>Previous</th><th></th></tr>
    ${rows || '<tr><td colspan="8">No events match these filters.</td></tr>'}</table></div>`;
}

const RENDER = { TOPNEWS: viewTopnews, NEWS: viewNews, MON: viewMon, CHT: viewCht,
  INOV: viewInov, SENT: viewSent, COT: viewCot, OPT: viewOpt, CAL: viewCal };

function afterRender() {
  if (view === "TOPNEWS") {
    const q = quote("^GSPC");
    if (q) drawLine($("snap-chart"), recentHistory(q.history, 3));
  }
  if (view === "MON") document.querySelectorAll("[data-spark]").forEach((c) => {
    const q = quote(c.dataset.spark);
    if (q) drawLine(c, recentHistory(q.history, 3), "#4f8ff7");
  });
  if (view === "CHT") {
    const q = quote(chartSymbol);
    if (q) drawLine($("main-chart"), recentHistory(q.history, chartMonths));
  }
  if (view === "COT") document.querySelectorAll("[data-cot]").forEach((c) => {
    const r = (DATA.cot || []).find((x) => x.name === c.dataset.cot);
    if (r) drawLine(c, r.history || [], "#2ebd6b");
  });
  if (view === "OPT") {
    const m = (DATA.options || {}).market || {};
    drawLine($("pcr-chart"), (m.pcr_history || []).filter((r) => r.total != null)
      .map((r) => [r.date, r.total]), "#e5484d");
    drawLine($("vix-chart"), m.vix_history || [], "#f5a623");
    const chain = ((DATA.options || {}).chains || {})[optSymbol];
    const canvas = $("gex-chart");
    if (canvas && chain && (chain.gex_by_strike || []).length) {
      const rows = chain.gex_by_strike;
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      const max = Math.max(...rows.map((r) => Math.abs(r.gex))) || 1;
      const bw = Math.max(1, (w - 8) / rows.length);
      rows.forEach((r, i) => {
        const bh = (h / 2 - 14) * Math.abs(r.gex) / max;
        ctx.fillStyle = r.gex >= 0 ? "#2ebd6b" : "#e5484d";
        ctx.fillRect(4 + i * bw, r.gex >= 0 ? h / 2 - bh : h / 2, bw * 0.8, bh);
      });
      ctx.strokeStyle = "#232a3a";
      ctx.beginPath(); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();
      ctx.fillStyle = "#8b94a7"; ctx.font = "10px Consolas, monospace";
      ctx.fillText(fmt(rows[0].strike, 0), 4, h - 2);
      const last = fmt(rows[rows.length - 1].strike, 0);
      ctx.fillText(last, w - 4 - ctx.measureText(last).width, h - 2);
      if (chain.spot) ctx.fillText("spot " + fmt(chain.spot), w / 2 - 24, 11);
    }
  }
}

function render() {
  $("tabs").innerHTML = VIEWS.map((v) =>
    `<button data-view="${v}" class="${v === view ? "active" : ""}">${v}</button>`).join("");
  $("view").innerHTML = RENDER[view]();
  afterRender();
  window.scrollTo(0, 0);
}

document.addEventListener("click", (ev) => {
  const el = ev.target.closest("[data-view],[data-chart],[data-remove],[data-add]," +
    "[data-range],[data-opt],[data-cotgroup],[data-calwhen],[data-calimpact],[data-calcurrency]");
  if (!el) return;
  if (el.dataset.view) view = el.dataset.view;
  else if (el.dataset.chart) { chartSymbol = el.dataset.chart; view = "CHT"; }
  else if (el.dataset.remove) watchlist = watchlist.filter((s) => s !== el.dataset.remove);
  else if (el.dataset.add) watchlist.push(el.dataset.add);
  else if (el.dataset.range) chartMonths = Number(el.dataset.range);
  else if (el.dataset.opt) optSymbol = el.dataset.opt;
  else if (el.dataset.cotgroup) cotGroup = el.dataset.cotgroup;
  else if (el.dataset.calwhen) calFilter.when = el.dataset.calwhen;
  else if (el.dataset.calimpact) calFilter.impact = el.dataset.calimpact;
  else if (el.dataset.calcurrency) calFilter.currency = el.dataset.calcurrency;
  render();
});

$("command-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const raw = $("command").value.trim().toUpperCase();
  $("command").value = "";
  if (!raw || !DATA) return;
  if (raw === "ECON") { view = "CAL"; return render(); }
  if (VIEWS.includes(raw)) { view = raw; return render(); }
  const chains = ((DATA.options || {}).chains || {});
  if (chains[raw]) { optSymbol = raw; view = "OPT"; return render(); }
  const q = (DATA.quotes || []).find((x) =>
    x.symbol.toUpperCase() === raw || x.symbol.toUpperCase().startsWith(raw));
  if (q) { chartSymbol = q.symbol; view = "CHT"; return render(); }
  $("updated").textContent = `Unknown code or ticker: ${raw} — try TOPNEWS, MON, CHT, SENT, COT, OPT or CAL.`;
});

async function load() {
  try {
    const resp = await fetch("data.json", { cache: "no-store" });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    DATA = await resp.json();
  } catch (err) {
    $("view").innerHTML = `<div class="panel"><h2>Could not load data.json</h2>
      <p>${esc(err.message)}. If you opened index.html directly from your files,
      browsers block local data loading — view the site through GitHub Pages or a
      local server instead (see README).</p></div>`;
    return;
  }
  const generated = DATA.meta && DATA.meta.generated_at;
  $("updated").textContent = "Data updated " + sgt(generated) + " · refreshes hourly";
  const tapeSyms = ["GC=F", "^GSPC", "^IXIC", "EURUSD=X", "USDJPY=X", "USDSGD=X", "BTC-USD", "^VIX"];
  $("tape").innerHTML = tapeSyms.map(quote).filter(Boolean).map((q) =>
    `<span><b>${esc(q.symbol)}</b> ${fmt(q.price, q.price < 10 ? 4 : 2)} ${pct(q.change_pct)}</span>`).join("");
  const sources = (DATA.meta && DATA.meta.sources) || {};
  $("source-status").textContent = "Sources: " + Object.entries(sources)
    .map(([k, v]) => `${k}: ${v.status}`).join(" · ");
  render();
}
load();
