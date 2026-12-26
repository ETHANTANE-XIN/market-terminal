"use strict";

const storageKey = "market-terminal.hidden.v1";
try {
  const stored = JSON.parse(localStorage.getItem(storageKey) || "[]");
  if (Array.isArray(stored)) hiddenSymbols = new Set(stored.filter(s=>typeof s === "string"));
} catch { savedLocally = false; }
function saveWatchlist() {
  try {
    localStorage.setItem(storageKey,JSON.stringify([...hiddenSymbols]));
    savedLocally = true;
  } catch { savedLocally = false; }
}

let noticeTimer;
function notify(message) {
  $("notice").textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(()=>{ $("notice").textContent = ""; },3500);
}

function render() {
  document.title = `${pages[view][0]} · Market Terminal`;
  for (const tab of $("tabs").children) {
    if (tab.dataset.view === view) tab.setAttribute("aria-current","page");
    else tab.removeAttribute("aria-current");
  }
  const root = $("view");
  const active = document.activeElement;
  const wasInside = root.contains(active);
  const selection = active.id === "news-query" ? [active.selectionStart,active.selectionEnd] : null;
  const open = [...root.querySelectorAll("details[open]")].map(d=>d.querySelector("summary")?.textContent);
  root.innerHTML = RENDER[view]();
  // Keep wide tables independently scrollable on small screens.
  for (const table of root.querySelectorAll("table")) {
    const wrapper = document.createElement("div");
    wrapper.className = "table-scroll";
    table.before(wrapper);
    wrapper.append(table);
  }
  for (const details of root.querySelectorAll("details")) {
    if (open.includes(details.querySelector("summary")?.textContent)) details.open = true;
  }
  afterRender();
  markRecent();
  updateFeedAlert();
  if (wasInside) {
    const target = active.id ? $(active.id) : [...root.querySelectorAll("button")].find(el =>
      Object.entries(active.dataset).some(([key,value])=>el.dataset[key] === value));
    target?.focus({preventScroll:true});
    if (selection) target?.setSelectionRange(...selection);
  }
}

function routeName() {
  if (view === "CHT") return `CHT/${encodeURIComponent(chartSymbol)}/${chartMonths}`;
  if (view === "OPT") return `OPT/${encodeURIComponent(optSymbol)}`;
  return view;
}

function navigate(page,symbol,months,{replace=false,scroll=true,fromHash=false}={}) {
  if (!DATA) return;
  view = VIEWS.includes(page) ? page : "TOPNEWS";
  if (view === "CHT") {
    chartSymbol = (quote(symbol) || quote(chartSymbol) || DATA.quotes[0]).symbol;
    if (ranges.some(([m])=>m === months)) chartMonths = months;
  }
  if (view === "OPT" && Object.hasOwn(DATA.options.chains || {},symbol)) optSymbol = symbol;
  render();
  const hash = "#" + routeName();
  if (!fromHash && location.hash !== hash) history[replace ? "replaceState" : "pushState"](null,"",hash);
  if (scroll) {
    window.scrollTo(0,0);
    $("tabs").querySelector("[aria-current]")?.scrollIntoView({block:"nearest",inline:"nearest"});
  }
}
function readRoute() {
  const [page,raw,months] = location.hash.slice(1).split("/");
  let symbol;
  try { symbol = decodeURIComponent(raw || ""); } catch { symbol = ""; }
  navigate(page.toUpperCase(),symbol,Number(months),{fromHash:true});
}
window.addEventListener("hashchange",readRoute);
document.querySelector(".skip").addEventListener("click",ev=>{
  ev.preventDefault();
  $("view").focus();
  $("view").scrollIntoView();
});

const input = $("command");
const matches = $("matches");
let results = [];
let selected = -1;
function search(raw) {
  const query = raw.trim().toUpperCase().replace(/\s+/g," ");
  const [prefix,...rest] = query.split(" ");
  const scoped = rest.length > 0 && ["CHT","OPT"].includes(prefix);
  const term = scoped ? rest.join(" ") : query;
  const commands = VIEWS.map(page=>({page,title:pages[page][0],code:page,kind:"Command"}));
  if (!query) return commands;
  const entries = scoped ? [] : commands;
  if (query === "ECON") return [commands.find(m=>m.page === "CAL")];
  if (!scoped || prefix === "OPT") {
    for (const c of Object.values(DATA.options.chains || {})) {
      entries.push({page:"OPT",symbol:c.symbol,code:c.symbol,title:c.label,kind:"Options"});
    }
  }
  if (!scoped || prefix === "CHT") {
    for (const q of DATA.quotes) {
      entries.push({page:"CHT",symbol:q.symbol,code:q.symbol,title:q.label,kind:"Chart"});
    }
  }
  const rank = r => {
    const name = r.title.toUpperCase();
    const code = r.code.toUpperCase();
    if (code === term || name === term) return 0;
    if (code.startsWith(term) || code.replace(/^\^/,"").startsWith(term)) return 1;
    if (name.startsWith(term)) return 2;
    return name.includes(term) || code.includes(term) ? 3 : 4;
  };
  return entries.filter(r=>rank(r)<4).sort((a,b)=>rank(a)-rank(b)).slice(0,12);
}
function closeSearch() {
  matches.hidden = true;
  selected = -1;
  input.setAttribute("aria-expanded","false");
  input.removeAttribute("aria-activedescendant");
}
function highlight(i) {
  selected = i;
  [...matches.children].forEach((el,index)=>el.setAttribute("aria-selected",index === i));
  const row = matches.children[i];
  if (row) {
    input.setAttribute("aria-activedescendant",row.id);
    row.scrollIntoView({block:"nearest"});
  } else input.removeAttribute("aria-activedescendant");
}
function showMatches() {
  if (!DATA) return;
  results = search(input.value);
  matches.innerHTML = results.map((r,i)=>
    `<div role="option" id="match-${i}" data-index="${i}"><b>${esc(r.code)}</b><span>${esc(r.title)}</span><small>${r.kind}</small></div>`).join("")
    || '<div class="empty">No matches. Try GOLD, CHT SPY or CAL.</div>';
  matches.hidden = false;
  input.setAttribute("aria-expanded","true");
  highlight(results.length && input.value.trim() ? 0 : -1);
}
function choose(r) {
  if (!r) { notify("No match. Try GOLD, CHT SPY or CAL."); return; }
  input.value = "";
  closeSearch();
  input.blur();
  navigate(r.page,r.symbol);
}
input.addEventListener("focus",showMatches);
input.addEventListener("click",showMatches);
input.addEventListener("input",showMatches);
input.addEventListener("blur",closeSearch);
matches.addEventListener("mousedown",ev=>ev.preventDefault());
matches.addEventListener("click",ev=>{
  const row = ev.target.closest("[data-index]");
  if (row) choose(results[Number(row.dataset.index)]);
});
document.addEventListener("keydown",ev=>{
  if (ev.key === "/" && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !$("sources").open
      && !ev.target.matches("input,select,textarea,[contenteditable]")) {
    ev.preventDefault();
    input.focus();
    input.select();
  }
});
input.addEventListener("keydown",ev=>{
  if (ev.key === "Escape") { closeSearch(); input.blur(); }
  if (!["ArrowDown","ArrowUp"].includes(ev.key)) return;
  ev.preventDefault();
  if (matches.hidden) showMatches();
  const n = results.length;
  if (n) highlight(ev.key === "ArrowDown" ? (selected+1)%n : selected<=0 ? n-1 : selected-1);
});
$("command-form").addEventListener("submit",ev=>{
  ev.preventDefault();
  if (!DATA || (!input.value.trim() && selected<0)) return;
  choose(selected>=0 ? results[selected] : search(input.value)[0]);
});

document.addEventListener("click",ev=>{
  const el = ev.target.closest("button,a");
  if (!el || !DATA) return;
  const d = el.dataset;
  if (el.id === "jump-chain") {
    ev.preventDefault();
    $("chain").scrollIntoView();
    return;
  }
  if (d.view) return navigate(d.view);
  if (d.chart) return navigate("CHT",d.chart,el.classList.contains("expand") ? overviewMonths : chartMonths);
  if (d.opt) return navigate("OPT",d.opt,null,{scroll:false,replace:true});
  if (d.remove || d.add || "restore" in d) {
    if (d.remove) hiddenSymbols.add(d.remove);
    else if (d.add) hiddenSymbols.delete(d.add);
    else hiddenSymbols.clear();
    saveWatchlist();
    notify(d.remove ? `${d.remove} removed from watchlist` : d.add ? `${d.add} added to watchlist` : "All instruments restored");
  } else if (d.order) watchOrder = d.order;
  else if (d.range && view === "TOPNEWS") overviewMonths = Number(d.range);
  else if (d.range) return navigate("CHT",chartSymbol,Number(d.range),{scroll:false,replace:true});
  else if (d.category) newsCategory = d.category;
  else if (d.cotgroup) cotGroup = d.cotgroup;
  else if (d.calwhen) calFilter.when = d.calwhen;
  else if (d.calimpact) calFilter.impact = d.calimpact;
  else return;
  render();
});
$("view").addEventListener("change",ev=>{
  const {id,value} = ev.target;
  if (id === "instrument" && view === "CHT") return navigate("CHT",value,chartMonths,{replace:true,scroll:false});
  if (id === "instrument") overviewSymbol = value;
  else if (id === "currency") calFilter.currency = value;
  else return;
  render();
});
$("view").addEventListener("input",ev=>{
  if (ev.target.id !== "news-query") return;
  newsQuery = ev.target.value;
  $("news-results").innerHTML = newsList(newsMatches());
});
const names = {quotes:"Quotes",news:"News",sentiment:"Sentiment",cot:"CFTC positioning",options:"Options",calendar:"Calendar"};
function updateFeedAlert() {
  const sections = {TOPNEWS:["quotes","news","calendar"],NEWS:["news"],SENT:["sentiment","quotes"],
    OPT:["options","quotes"],COT:["cot"],CAL:["calendar"]}[view] || ["quotes"];
  const limits = {quotes:20, news:30, calendar:30, sentiment:45, options:240, cot:420};
  const warnings = [];
  for (const key of sections) {
    const source = DATA.meta.sources[key];
    const elapsed = (Date.now()-Date.parse(source?.updated_at))/60000;
    if (!source || !Number.isFinite(elapsed)) warnings.push(names[key]+" unavailable");
    else if (source.status!=="ok" || elapsed>limits[key]) {
      const label = source.status!=="ok" ? source.status : "older snapshot";
      warnings.push(`${names[key]} · ${label} · ${sgt(source.updated_at)}`);
    }
  }
  const alert = $("feed-alert");
  alert.hidden = !warnings.length;
  alert.querySelector("span").textContent = warnings.join("  /  ");
}
function updateStatus() {
  updateFeedAlert();
  const {generated_at,sources} = DATA.meta;
  const issues = Object.values(sources).filter(s=>s.status!=="ok").length;
  updateDirectStatus();
  $("updated").title = `Snapshot ${sgt(generated_at)} · View data status`;
  $("updated").disabled = $("source-status").disabled = false;
  $("source-status").textContent = issues ? `Snapshot · ${issues} incomplete ${issues===1 ? "feed" : "feeds"}` : "Snapshot · Feed status";
  $("source-details").innerHTML = `<p>Snapshot from ${sgt(generated_at)}</p>`+
    Object.entries(sources).map(([key,s])=>`<div class="source">
      <strong>${esc(names[key] || key)}</strong> <span class="${s.status === "ok" ? "up" : "warn"}">${esc(s.status)}</span>
      <small>${sgt(s.updated_at)}</small><p>${esc(s.detail)}</p></div>`).join("");
}
$("feed-alert").addEventListener("click",()=>$("sources").showModal());
for (const id of ["source-status","updated"]) $(id).addEventListener("click",()=>$("sources").showModal());

function fitTape() {
  const tape = $("tape");
  const count = tape.children.length;
  if (!count) return;
  const available = tape.parentElement.clientWidth;
  const slotWidth = window.innerWidth <= 740 ? 165 : 188;
  const fits = available >= slotWidth * count;
  $("prev-ticker").hidden = $("next-ticker").hidden = fits;
  tape.style.setProperty("--slots",Math.min(count,Math.max(1,Math.floor(tape.clientWidth / slotWidth))));
}
function stepTape(direction) {
  const tape = $("tape");
  const end = tape.scrollWidth - tape.clientWidth;
  const next = tape.scrollLeft + direction * tape.children[0].getBoundingClientRect().width;
  tape.scrollLeft = next > end + 1 ? 0 : next < -1 ? end : next;
}
$("next-ticker").onclick = ()=>stepTape(1);
$("prev-ticker").onclick = ()=>stepTape(-1);
window.addEventListener("resize",fitTape);
function renderTape() {
  $("tape").innerHTML = ["BTC-USD","^GSPC","^IXIC","GC=F","EURUSD=X","ETH-USD","^DJI","CL=F","^VIX","USDJPY=X","USDSGD=X"]
    .map(quote).filter(Boolean).map(q=>`<button data-quote="${esc(q.symbol)}" data-chart="${esc(q.symbol)}" title="${esc(q.label)} · ${quotePeriod(q)} · ${quoteTime(q)}">
      <b>${esc(labelFor(q))}</b> <span data-price>${price(q)}</span> <span data-change>${pct(q.change_pct)}</span></button>`).join("");
  fitTape();
}

let loading = false;
let lastCheck = 0;
let lastDownload = 0;
let hasManifest = true;
async function checkVersion(signal) {
  // The deployed manifest is tiny. Avoid downloading a year of price
  // history every minute on slow or metered connections.
  if (hasManifest) {
    try {
      const response = await fetch("version.json?t="+Math.floor(Date.now()/60000),{cache:"no-store",signal});
      if (response.status === 404) hasManifest = false; // Local preview without a build
      if (response.ok) {
        const stamp = Date.parse((await response.json()).generated_at);
        if (Number.isFinite(stamp)) return stamp > Date.parse(DATA.meta.generated_at);
      }
    } catch (err) { if (signal.aborted) throw err; }
  }
  return Date.now()-lastDownload >= 300000;
}
async function load(manual=false) {
  if (loading) return;
  loading = true;
  lastCheck = Date.now();
  $("refresh").disabled = true;
  const controller = new AbortController();
  const timeout = setTimeout(()=>controller.abort(),15000);
  let next;
  try {
    if (DATA && !manual && !(await checkVersion(controller.signal))) return;
    const stamp = manual ? Date.now() : Math.floor(Date.now()/60000);
    const response = await fetch("data.json?t="+stamp,{cache:"no-store",signal:controller.signal});
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    next = await response.json();
    lastDownload = Date.now();
    if (next?.meta?.format_version !== 2 || !Number.isFinite(Date.parse(next?.meta?.generated_at)) || !next.meta.sources ||
        !Array.isArray(next.quotes) || !next.quotes.length || !Array.isArray(next.news) ||
        !Array.isArray(next.cot) || !Array.isArray(next.calendar) || !next.options || !next.sentiment)
      throw Error("Incomplete snapshot");
  } catch (err) {
    if (DATA) notify("Could not check for updates. Keeping the last snapshot.");
    else {
      $("updated").textContent = "Data unavailable";
      $("view").innerHTML = `<section class="panel"><h2>Unable to load market data</h2>
        <p>${location.protocol === "file:" ? "Use GitHub Pages or the local server described in the README." : esc(err.message)}</p>
        <button class="text-link" id="retry">Try again ${icon("arrow")}</button></section>`;
      $("retry").onclick = ()=>load(true);
    }
    return;
  } finally {
    clearTimeout(timeout);
    loading = false;
    $("refresh").disabled = false;
  }
  const initial = !DATA;
  if (!initial && Date.parse(next.meta.generated_at)<=Date.parse(DATA.meta.generated_at)) {
    if (manual) notify("Already showing the latest published snapshot.");
    updateStatus();
    return;
  }
  if (!initial) retainNewer(next,DATA);
  DATA = next;
  if (initial) {
    $("tabs").innerHTML = VIEWS.map(code=>`<button data-view="${code}" title="${code}">${icon(pages[code][1])}${pages[code][0]}</button>`).join("");
    readRoute();
  } else {
    render();
    if (!matches.hidden) showMatches();
    notify("New market snapshot loaded.");
  }
  renderTape();
  syncFeeds();
  updateStatus();
}
$("refresh").onclick = ()=>{
  if (feedsActive) feeds.forEach(feed=>feed.refresh());
  load(true);
};
let lastDay = daySG(Date.now());
function checkVisible() {
  if (document.hidden) return;
  if (DATA) {
    updateStatus();
    if (view === "SENT" && [...document.querySelectorAll("[data-until]")].some(row=>Date.parse(row.dataset.until)<=Date.now())) {
      render();
    } else if (view === "CAL") {
      const today = daySG(Date.now());
      let refilter = calFilter.when === "today" && lastDay !== today;
      for (const cell of document.querySelectorAll("[data-countdown]")) {
        const event = DATA.calendar[cell.dataset.countdown];
        if (calFilter.when === "upcoming" && Date.parse(event.date) <= Date.now()) refilter = true;
        cell.textContent = countdown(event);
      }
      if (refilter) render();
      lastDay = today;
    } else if (view === "TOPNEWS" && document.querySelector(".event .result")?.textContent.startsWith("in ")) {
      document.querySelector(".calendar-preview").outerHTML = calendarPreview();
    }
  }
  if (navigator.onLine !== false && Date.now()-lastCheck >= 55000) load();
}
document.addEventListener("visibilitychange",checkVisible);
setInterval(checkVisible,60000);
load();
