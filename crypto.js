"use strict";

// Coinbase Exchange's public USD ticker. Trade time always comes from Coinbase,
// including when a network only permits the HTTPS fallback.
function createCryptoFeed(onTick, onState) {
  const symbols = ["BTC-USD", "ETH-USD"];
  const latest = new Map();
  const pending = new Map();
  let active = false, state, socket, retry, watchdog, delivery, request, fallback;
  let retryDelay = 2000, lastPoll = 0, lastDelivery = 0;

  function status(value) {
    if (state === value) return;
    state = value;
    onState(value);
  }

  function flush() {
    delivery = null;
    lastDelivery = Date.now();
    for (const quote of pending.values()) onTick(quote);
    pending.clear();
  }

  function ingest(symbol, trade, open) {
    const price = Number(trade?.price);
    const time = Date.parse(trade?.time);
    if (!symbols.includes(symbol) || !Number.isFinite(price) || price <= 0 ||
        typeof trade.time !== "string" || !trade.time.endsWith("Z") ||
        !Number.isFinite(time) || time < latest.get(symbol)) return false;
    latest.set(symbol, time);
    const change = Number.isFinite(open) && open > 0 ? (price / open - 1) * 100 : null;
    pending.set(symbol, {
      symbol, price, as_of: new Date(time).toISOString(), source: "Coinbase",
      change_pct: Number.isFinite(change) ? Number(change.toFixed(2)) : null
    });
    // A busy market can send many trades between paints. Keep only the newest.
    if (!delivery) {
      const wait = lastDelivery + 500 - Date.now();
      if (wait > 0) delivery = setTimeout(flush, wait);
      else flush();
    }
    return true;
  }

  async function poll() {
    if (!active || request || state === "Streaming") return;
    clearTimeout(fallback);
    const wait = lastPoll + 15000 - Date.now();
    if (wait > 0) {
      fallback = setTimeout(poll, wait);
      return;
    }
    lastPoll = Date.now();
    fallback = setTimeout(poll, 15000);
    const controller = request = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    async function get(path) {
      const response = await fetch("https://api.exchange.coinbase.com/products/" + path,
        {signal: controller.signal, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer"});
      if (response.ok) return response.json();
    }
    try {
      const results = await Promise.allSettled(symbols.map(async symbol => {
        const [trade, stats] = await Promise.all([get(symbol + "/ticker"), get(symbol + "/stats").catch(() => null)]);
        if (!controller.signal.aborted) return ingest(symbol, trade, Number(stats?.open));
      }));
      if (request === controller) status(results.some(r => r.value) ? "Polling" : "Reconnecting");
    } finally {
      clearTimeout(timeout);
      if (request === controller) request = null;
    }
  }

  function disconnect() {
    clearTimeout(watchdog);
    if (!socket) return;
    socket.onclose = socket.onerror = socket.onopen = socket.onmessage = null;
    socket.close();
    socket = null;
  }

  function reconnect() {
    disconnect();
    if (!active || retry) return;
    if (state !== "Polling") status("Reconnecting");
    retry = setTimeout(connect, retryDelay + Math.random() * 1000);
    retryDelay = Math.min(60000, retryDelay * 2);
    poll();
  }

  function connect() {
    retry = null;
    if (!active) return;
    try {
      socket = new WebSocket("wss://ws-feed.exchange.coinbase.com");
    } catch {
      return reconnect();
    }
    const ws = socket;
    let streaming = false;
    watchdog = setTimeout(reconnect, 12000);
    ws.onerror = ws.onclose = reconnect;
    ws.onopen = () => ws.send(JSON.stringify({
      type: "subscribe", product_ids: symbols, channels: ["ticker", "heartbeat"]
    }));
    ws.onmessage = event => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg?.type === "error") return reconnect();
      if (msg?.type === "heartbeat" && streaming) {
        clearTimeout(watchdog);
        watchdog = setTimeout(reconnect, 12000);
      }
      if (msg?.type !== "ticker" || !ingest(msg.product_id, msg, Number(msg.open_24h))) return;
      if (!streaming) {
        streaming = true;
        retryDelay = 2000;
        clearTimeout(fallback);
        request?.abort();
        request = null;
        status("Streaming");
      }
    };
  }

  return {
    start() {
      if (active) return;
      active = true;
      status("Connecting");
      connect();
    },
    stop() {
      if (!active) return;
      active = false;
      disconnect();
      clearTimeout(retry);
      clearTimeout(delivery);
      clearTimeout(fallback);
      retry = delivery = null;
      request?.abort();
      request = null;
      pending.clear();
      status("Paused");
    },
    refresh() {
      if (state !== "Streaming") return poll();
    }
  };
}
