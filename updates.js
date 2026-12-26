"use strict";

// Keep these rules in sync with scripts/fetch_data.py. Reclassify older
// snapshots on display so chips and newly arriving stories use the same rules.
function headlineCategory(title) {
  if (/\b(?:(?:stocks|shares) (?:higher|lower) at close of trade|stock markets?)\b/i.test(title)) return "Markets";
  if (/\b(?:gold|silver|oil|crude|opec|copper|diamonds?|commodit(?:y|ies))\b/i.test(title)) return "Commodities";
  if (/\b(?:fed|federal reserve|inflation|cpi|gdp|jobs|payrolls?|trade balance|interest rates?|central banks?|ecb|treasur(?:y|ies)|yields?)\b/i.test(title)) return "Macro";
  if (/\b(?:earnings|shares|company|apple|nvidia|tesla|microsoft|amazon|alphabet|meta|profits?|revenues?|openai|merchants bank|kkr)\b/i.test(title)) return "Companies";
  if (/\b(?:retirement|life savings|rent-free|rental income|529 plan|family member|insurance gap)\b/i.test(title)) return "Personal finance";
  if (/\b(?:markets?|stocks?|currenc(?:y|ies)|forex|dollar|yuan|sterling|loonie|crypto|ipos?|risk|kospi|nikkei|bonds?)\b/i.test(title)) return "Markets";
  return "Other";
}

function calendarNotice(e) {
  return ![e.actual, e.previous, e.forecast].some(v=>v != null && v !== "") &&
    /\b(?:speaks|testifies|minutes|press conference|summary of deliberations|statistical bulletin|monthly report|policy statement)\b/i.test(e.title);
}

// These publishers support cross-origin reads. Each feed refreshes independently
// so a network error leaves the current snapshot and the other feeds intact.
function createUpdates(getData, onChange, onCheck = () => {}) {
  const minute = 60000;
  const feeds = [
    {name: "CNBC", url: "https://www.cnbc.com/id/100003114/device/rss/rss.html"},
    {name: "MarketWatch", url: "https://feeds.content.dowjones.io/public/rss/mw_topstories"},
    {name: "PipAtlas", url: "https://pipatlas.com/api/actuals", calendar: true}
  ];
  let timer = null;
  let lastActuals = 0;

  // Match scripts/fetch_data.py. Keep unzoned publisher dates independent of
  // the viewer's local time zone, and use their supplied clock for ordering.
  function published(story) {
    const stamp = story.published || "";
    const time = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?$/.test(stamp)
      ? stamp.replace(" ", "T") + "Z" : stamp;
    return Date.parse(time) || 0;
  }
  function updateNews(data, source, xml) {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    if (doc.querySelector("parsererror")) throw Error("Invalid RSS response");
    const stories = [];
    for (const item of doc.querySelectorAll("channel > item")) {
      const field = key => item.querySelector(key)?.textContent.trim() || "";
      const title = field("title"), link = field("link"), date = field("pubDate");
      if (!title || !Number.isFinite(Date.parse(date))) continue;
      let url;
      try { url = new URL(link); } catch { continue; }
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) continue;
      stories.push({title, link, source, published: date, category: headlineCategory(title)});
    }
    if (!stories.length) throw Error("No usable RSS stories");

    // Prefer the newest instance of each story. A partial RSS response must
    // not remove newer stories or unrelated publishers from the snapshot.
    const newest = (a,b) => published(b) - published(a);
    const prior = data.news.filter(s => s.source === source);
    if (Math.max(...stories.map(published)) < Math.max(...prior.map(published))) return false;
    const seen = new Set(), links = new Set();
    const merged = [];
    let count = 0;
    // Stable order on timestamp ties, even when the two feeds finish out of order.
    const all = [...data.news, ...stories].sort((a,b) =>
      Number(!!a.cached) - Number(!!b.cached) || newest(a,b));
    for (const story of all) {
      const key = story.title.toLowerCase();
      const link = story.link.split("#",1)[0];
      if (seen.has(key) || links.has(link)) continue;
      if (story.source === source && count++ >= 15) continue;
      seen.add(key);
      links.add(link);
      merged.push(story);
      if (merged.length === 60) break;
    }
    const same = merged.length === data.news.length && merged.every((s,i) => {
      const old = data.news[i];
      return s.title === old.title && s.link === old.link && s.source === old.source &&
        s.published === old.published && !!s.cached === !!old.cached;
    });
    if (same) return false;
    data.news = merged;
    return true;
  }

  const unreported = e => e.actual == null || e.actual === "";
  const releaseTime = e => /(?:Z|[+-]\d\d:\d\d)$/i.test(e.date) ? Date.parse(e.date) : NaN;
  function updateCalendar(data, payload) {
    const stamp = Date.parse(payload?.updated);
    const values = payload?.actualsV2;
    if (!Number.isFinite(stamp) || stamp > Date.now() + minute ||
        !values || typeof values !== "object" || Array.isArray(values)) throw Error("Invalid release feed");
    if (stamp < lastActuals) return false;
    lastActuals = stamp;
    let changed = false;
    const keys = data.calendar.map(e => [Math.floor(releaseTime(e)/1000), e.country,
      e.title.trim().toLowerCase().replace(/[-/]/g,"")].join("|"));
    const unique = new Set(), duplicates = new Set();
    for (const key of keys) (unique.has(key) ? duplicates : unique).add(key);
    for (const [index,e] of data.calendar.entries()) {
      const at = releaseTime(e);
      if (!unreported(e) || calendarNotice(e) || e.impact === "Holiday" || duplicates.has(keys[index]) ||
          !Number.isFinite(at) || at > Math.min(stamp,Date.now())) continue;
      const value = values[keys[index]];
      if (!Number.isFinite(value) && (typeof value !== "string" || ["","-","—","N/A"].includes(value.trim()))) continue;
      e.actual = String(value).trim();
      changed = true;
    }
    return changed;
  }

  async function check(feed, manual) {
    const data = getData();
    const now = Date.now();
    if (!Array.isArray(data?.[feed.calendar ? "calendar" : "news"]) ||
        feed.request || now < (feed.retryAt || 0)) return;
    if (feed.calendar) {
      const due = data.calendar.some(e => {
        const age = now - releaseTime(e);
        return e.impact !== "Holiday" && !calendarNotice(e) && unreported(e) && age >= 0 &&
          (manual || !feed.checked || age < 30 * minute);
      });
      if (!due) return;
    }
    const interval = manual || feed.calendar ? minute : 2 * minute;
    if (feed.checked != null && now - feed.checked < interval) return;
    feed.checked = now;
    const request = feed.request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 12000);
    try {
      const response = await fetch(feed.url, {
        cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: request.signal
      });
      if (!response.ok) throw Error("Feed unavailable");
      const body = feed.calendar ? await response.json() : await response.text();
      if (request.signal.aborted || data !== getData()) return;
      const changed = feed.calendar ? updateCalendar(data,body) : updateNews(data,feed.name,body);
      feed.failures = 0;
      onCheck(feed.name,new Date().toISOString());
      if (changed) onChange(feed.calendar ? "calendar" : "news", feed.name,
        feed.calendar ? body.updated : new Date().toISOString());
    } catch {
      if (feed.request === request) {
        onCheck(feed.name,null);
        feed.failures = Math.min(4,(feed.failures || 0) + 1);
        feed.retryAt = Date.now() + 2 ** feed.failures * minute;
      }
    } finally {
      clearTimeout(timeout);
      if (feed.request === request) feed.request = null;
    }
  }

  const poll = (manual = false) => Promise.all(feeds.map(feed => check(feed,manual)));
  return {
    start() {
      if (timer !== null) return;
      timer = setInterval(poll, 15000);
      return poll();
    },
    stop() {
      clearInterval(timer);
      timer = null;
      for (const feed of feeds) {
        feed.request?.abort();
        feed.request = null;
      }
    },
    refresh() { return poll(true); }
  };
}
