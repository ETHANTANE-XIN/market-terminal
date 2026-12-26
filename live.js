"use strict";

// Browser observations belong to this tab. Daily history and source metadata
// remain from the published snapshot, even when its price has been superseded.
const observations = new Map();
const dirtyQuotes = new Set();
const feedState = {Coinbase:"Waiting", "Yahoo Finance":"Waiting"};
const feedUpdates = {};
const checked = {};
const directKey = "market-terminal.direct.v1";
let directEnabled = true;
try { directEnabled = localStorage.getItem(directKey) !== "off"; } catch {}
let feeds, feedsActive = false, paintTimer, ageTimer;
const tickClock = new Intl.DateTimeFormat("en-GB", {
  timeZone:"Asia/Singapore", day:"2-digit", month:"short",
  hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"
});

function quotePeriod(q) {
  if (q.source === "Coinbase") return "24h";
  if (["BTC-USD","ETH-USD"].includes(q.symbol)) return "Yahoo";
  return ["Pre-market","Day","After hours","Extended"][q.marketHours] || "Day";
}
function quoteTime(q) {
  if (!Object.hasOwn(feedState,q.source) || !Number.isFinite(Date.parse(q.as_of))) {
    const closeDay = q.history?.at(-1)?.[0];
    const basis = q.change_source === "Cboe" && /^\d{4}-\d{2}-\d{2}$/.test(closeDay)
      ? ` · Change from Cboe closes through ${closeDay}` : "";
    return `${q.cached ? "Cached · " : ""}Yahoo · ${sgt(q.as_of)}${basis}`;
  }
  return `${q.source} · ${tickClock.format(new Date(q.as_of))} SGT`;
}
function recentTick(q) {
  return feedsActive && q.source && Date.now() - Date.parse(q.as_of) <= 90000 &&
    ["Connected","Streaming","Polling"].includes(feedState[q.source]);
}
function preferCoinbase(q) {
  return q.source === "Coinbase" && Date.now()-Date.parse(q.as_of) < 90000;
}
function livePoints(q) {
  const samples = observations.get(q.symbol);
  if (!samples || !q.source) return [];
  return samples.points;
}
function receiveTick(tick) {
  if (!feedsActive || !DATA) return;
  const q = quote(tick.symbol);
  const at = Date.parse(tick.as_of);
  if (!q || !Object.hasOwn(feedState,tick.source) || !Number.isFinite(at) || at > Date.now()+30000 ||
      !Number.isFinite(tick.price) || tick.price <= 0 || at < Date.parse(q.as_of)) return;
  // Do not replace a confirmed Cboe close with a replayed Yahoo zero-change tick.
  if (q.symbol === "^VIX" && q.change_source === "Cboe" &&
      (at === Date.parse(q.as_of) ||
       (Math.abs(tick.price-q.price) < 0.005 && tick.as_of.slice(0,10) === q.as_of?.slice(0,10)))) return;
  // Prefer a single venue's USD trades. Avoid switching between the exchange
  // and a composite price while actual Coinbase trades are still arriving.
  if (preferCoinbase(q) && tick.source !== q.source) return;
  if (q.source === tick.source && at === Date.parse(q.as_of) && q.price === tick.price &&
      tick.change_pct === q.change_pct && q.marketHours === tick.marketHours) return;
  let samples = observations.get(q.symbol);
  if (!samples || samples.source !== tick.source) {
    samples = {source:tick.source, points:[]};
    observations.set(q.symbol,samples);
  }
  const {points} = samples;
  const second = Math.floor(at/1000)*1000;
  if (points.at(-1)?.[0] === second) points.pop();
  points.push([second,tick.price]);
  while (points[0][0] <= second-900000) points.shift();
  Object.assign(q, {price:tick.price,as_of:tick.as_of,source:tick.source,cached:false,change_source:tick.source,
    marketHours:tick.marketHours, change_pct:Number.isFinite(tick.change_pct) ? tick.change_pct : null});
  dirtyQuotes.add(q.symbol);
  if (paintTimer == null) paintTimer = setTimeout(flushTicks,250);
}

// A delayed server refresh should not undo more recent prices or erase
// actual releases which have already reached the browser.
function retainNewer(next,previous) {
  for (const q of next.quotes) {
    const old = previous.quotes.find(row=>row.symbol===q.symbol);
    if (!old?.as_of) continue;
    if (preferCoinbase(old) || !q.as_of || Date.parse(old.as_of) > Date.parse(q.as_of) ||
        (old.source && q.change_source !== "Cboe" && Date.parse(old.as_of) === Date.parse(q.as_of))) {
      for (const field of ["price","as_of","source","marketHours","change_pct","change_source","cached"]) q[field]=old[field];
    }
  }
  for (const event of next.calendar) {
    if (hasValue(event.actual)) continue;
    const old = previous.calendar.find(item=>item.date === event.date && item.country === event.country && item.title === event.title);
    if (old && hasValue(old.actual)) {
      event.actual = old.actual;
      event.actual_cached = true;
    }
  }
  if (feedUpdates.news) {
    const extra = previous.news.filter(n=>["CNBC","MarketWatch"].includes(n.source) &&
      Date.parse(n.published) > Date.parse(next.meta.sources.news.updated_at) &&
      !next.news.some(row=>row.link === n.link || row.title === n.title));
    next.news = [...extra,...next.news].slice(0,60);
  }
}

function markRecent() {
  for (const row of document.querySelectorAll("[data-quote]")) {
    const q = quote(row.dataset.quote);
    row.classList.toggle("recent",!!(q && recentTick(q)));
  }
}
function updateRankings() {
  if (view === "TOPNEWS") {
    const panel = document.querySelector(".movers");
    if (panel.contains(document.activeElement) || panel.matches(":hover")) return;
    const leaders = topMovers();
    const rows = [...panel.querySelectorAll("button.move-row")];
    if (leaders.length === rows.length && leaders.every((q,i)=>q.symbol === rows[i].dataset.quote)) return;
    rows.forEach(row=>row.remove());
    panel.querySelector(".empty")?.remove();
    panel.insertAdjacentHTML("beforeend",leaders.map(moverRow).join("") || '<p class="empty">No daily moves in your watchlist.</p>');
    panel.querySelectorAll("[data-spark]").forEach(c=>drawLine(c,recentHistory(quote(c.dataset.spark).history,3),undefined,undefined,false,quote(c.dataset.spark).history_gaps));
  } else if (view === "MON" && watchOrder === "movers") {
    const body = document.querySelector(".watch tbody");
    if (!body || body.contains(document.activeElement) || body.matches(":hover")) return;
    const rows = new Map([...body.rows].map(row=>[row.dataset.quote,row]));
    watching().sort(movers).forEach((q,index)=>{
      if (body.rows[index]?.dataset.quote !== q.symbol) body.insertBefore(rows.get(q.symbol),body.rows[index]);
    });
  }
}
function flushTicks() {
  paintTimer = null;
  if (!DATA) return;
  updateRankings();
  for (const row of document.querySelectorAll("[data-quote]")) {
    if (!dirtyQuotes.has(row.dataset.quote)) continue;
    const q = quote(row.dataset.quote);
    if (!q) continue;
    row.querySelector("[data-price]").textContent = price(q);
    row.querySelector("[data-change]").innerHTML = pct(q.change_pct);
    const time = row.querySelector("[data-time]");
    if (time) time.textContent = quoteTime(q);
    const session = row.querySelector("[data-session]");
    if (session) session.textContent = sgt(q.as_of).split(",")[0]+" SGT";
    const period = row.querySelector("[data-period]");
    if (period) period.textContent = quotePeriod(q);
    const label = row.querySelector("[data-quote-bias]");
    if (label) label.innerHTML = quoteBadge(q);
    if (row.matches("button,tr")) row.title = `${q.label} · ${quotePeriod(q)} · ${quoteTime(q)}`;
    if (row.matches(".quote-panel") && (view === "CHT" ? chartMonths : overviewMonths) === 0) paintMainChart(q,0);
  }
  for (const label of document.querySelectorAll("[data-context-symbol]")) {
    const symbol = label.dataset.contextSymbol;
    if (dirtyQuotes.has(symbol) && quote(symbol)) label.innerHTML = quoteBiasContent(quote(symbol));
  }
  const summary = document.querySelector("[data-quote-summary]");
  if (summary) {
    const content = quoteSummary();
    if (summary.innerHTML !== content) summary.innerHTML = content;
  }
  dirtyQuotes.clear();
  updateDirectStatus();
}
function updateDirectStatus() {
  if (!DATA) return;
  markRecent();
  const count = DATA.quotes.filter(recentTick).length;
  const status = $("updated");
  const offline = navigator.onLine === false;
  const age = Math.max(0, Math.floor((Date.now()-Date.parse(DATA.meta.generated_at))/60000));
  const elapsed = age < 1 ? "now" : age < 60 ? `${age}m ago` : `${Math.floor(age/60)}h ago`;
  const text = offline ? "Offline" : count ? `${count} updating` :
    Object.values(feedState).includes("Connecting") ? "Connecting" : `Snapshot · ${elapsed}`;
  if (status.dataset.label !== text) {
    status.dataset.label = text;
    status.innerHTML = `<span class="dot ${count ? "" : offline || age >= 20 ? "late" : "partial"}"></span>${text} ${icon("down")}`;
    status.setAttribute("aria-label",`${text}. View data status`);
  }
  const detail = Object.entries(feedState).map(([name,state])=>`${name} · ${state}`).join("   /   ");
  const checks = Object.entries(checked).map(([name,time])=>`${name} · ${time ? "Checked " + sgt(time) : "Retrying"}`).join("\n");
  const info = !directEnabled ? "Paused. Published snapshots still refresh." :
    offline ? "Offline. Showing last known values." : `${detail}${checks ? "\n" + checks : ""}`;
  if ($("feed-details").textContent !== info) $("feed-details").textContent = info;
}
function browserChange(section,name,time) {
  feedUpdates[section] = {name,time};
  if (view === "TOPNEWS") {
    if (section === "news") document.querySelector(".headlines .stories, .headlines .empty").outerHTML = newsList(DATA.news.slice(0,6));
    else document.querySelector(".calendar-preview").outerHTML = calendarPreview();
  } else if ((section === "news" && view === "NEWS") || (section === "calendar" && view === "CAL")) render();
  updateDirectStatus();
}
function syncFeeds(visible = !document.hidden) {
  const active = !!DATA && visible && navigator.onLine !== false && directEnabled;
  if (active === feedsActive) return;
  feedsActive = active;
  if (active) {
    const state = name=>value=>{ feedState[name] = value; updateDirectStatus(); };
    feeds ??= [createCryptoFeed(receiveTick,state("Coinbase")),
      createYahooFeed(DATA.quotes.map(q=>q.symbol),receiveTick,state("Yahoo Finance")),
      createUpdates(()=>DATA,browserChange,(name,time)=>{checked[name]=time;updateDirectStatus();})];
    feeds.forEach(feed=>feed.start());
    ageTimer = setInterval(updateDirectStatus,5000);
  } else {
    clearInterval(ageTimer);
    if (paintTimer != null) {
      clearTimeout(paintTimer);
      flushTicks();
    }
    feeds.forEach(feed=>feed.stop());
  }
  updateDirectStatus();
}

$("direct").checked = directEnabled;
$("direct").addEventListener("change",event=>{
  directEnabled = event.target.checked;
  try { localStorage.setItem(directKey,directEnabled ? "on" : "off"); } catch {}
  syncFeeds();
  updateDirectStatus();
});
window.addEventListener("pagehide",()=>syncFeeds(false));
window.addEventListener("pageshow",()=>syncFeeds());
window.addEventListener("offline",()=>{syncFeeds(false);updateDirectStatus();});
window.addEventListener("online",()=>{syncFeeds();checkVisible();});
document.addEventListener("visibilitychange",()=>syncFeeds());
