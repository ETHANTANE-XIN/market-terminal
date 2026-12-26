"use strict";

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
  function category(title) {
    if (/gold|silver|oil|crude|opec|copper|commodit/i.test(title)) return "Commodities";
    if (/fed|federal reserve|inflation|cpi|gdp|jobs|payroll|interest rate|central bank|ecb|treasury|yield/i.test(title)) return "Macro";
    if (/earnings|shares|stock|apple|nvidia|tesla|microsoft|amazon|alphabet|meta|profit|revenue/i.test(title)) return "Companies";
    return "Markets";
  }
  function published(story) {
    const stamp = story.published || "";
    const time = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?$/.test(stamp)
      ? stamp.replace(" ", "T") + "Z" : stamp;
    return Date.parse(time) || 0;
  }
  function updateNews(data, source, xml) {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    if (doc.querySelector("parsererror")) return false;
    const stories = [];
    for (const item of doc.querySelectorAll("channel > item")) {
      const field = key => item.querySelector(key)?.textContent.trim() || "";
      const title = field("title"), link = field("link"), date = field("pubDate");
      if (!title || !Number.isFinite(Date.parse(date))) continue;
      let url;
      try { url = new URL(link); } catch { continue; }
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) continue;
      stories.push({title, link, source, published: date, category: category(title)});
    }
    if (!stories.length) return false;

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
      if (seen.has(key) || links.has(story.link)) continue;
      if (story.source === source && count++ >= 15) continue;
      seen.add(key);
      links.add(story.link);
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
    if (!Number.isFinite(stamp) || stamp < lastActuals || !values || typeof values !== "object") return false;
    lastActuals = stamp;
    let changed = false;
    for (const e of data.calendar) {
      const at = releaseTime(e);
      if (!unreported(e) || e.impact === "Holiday" || !Number.isFinite(at) || at > Math.min(stamp,Date.now())) continue;
      const title = e.title.trim().toLowerCase().replace(/[-/]/g,"");
      const value = values[`${Math.floor(at/1000)}|${e.country}|${title}`];
      if (!(typeof value === "string" && value.trim()) && !Number.isFinite(value)) continue;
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
        return e.impact !== "Holiday" && unreported(e) && age >= 0 &&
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
