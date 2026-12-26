"use strict";

// Yahoo's unofficial v2 socket uses a JSON envelope with a base64 PricingData
// protobuf. Decode only the quote fields used here, skipping other wire fields.
// Schema reference: github.com/ranaroussi/yfinance/blob/main/yfinance/pricing.proto
function yahooTick(raw) {
  if (typeof raw !== "string" || raw.length > 16384) return null;
  try {
    const frame = JSON.parse(raw);
    if (frame?.type !== "pricing" || typeof frame.message !== "string") return null;
    const bytes = Uint8Array.from(atob(frame.message), c => c.charCodeAt(0));
    const data = new DataView(bytes.buffer);
    let offset = 0, symbol, price, time, marketHours = 0, change = null;
    function uint() {
      // A timestamp exceeds 32 bits. Avoid JS bit shifts on the accumulated value.
      let result = 0;
      for (let i = 0; i < 10; i++) {
        const b = data.getUint8(offset++);
        result += (b & 127) * 128 ** i;
        if (b < 128) return result;
      }
      throw Error("Invalid varint");
    }
    while (offset < bytes.length) {
      const tag = uint();
      if (tag < 8 || tag > 0xffffffff) return null;
      switch (tag & 7) {
        case 0: {
          const value = uint();
          if (tag === 24) time = value / 2; // Positive zigzag sint64, milliseconds.
          if (tag === 56) marketHours = value;
          break;
        }
        case 1: offset += 8; break;
        case 2: {
          const length = uint();
          if (tag === 10) symbol = String.fromCharCode(...bytes.subarray(offset, offset + length));
          offset += length;
          break;
        }
        case 5:
          if (tag === 21) price = data.getFloat32(offset, true);
          if (tag === 69) change = data.getFloat32(offset, true);
          offset += 4;
          break;
        default: return null;
      }
    }
    // Proto3's omitted market-hours enum is 0 (pre-market), never regular.
    // Preserve the exchange timestamp, including delayed quotes.
    if (offset !== bytes.length || !symbol || !Number.isFinite(price) || price <= 0 ||
        !Number.isSafeInteger(time) || time < 1e12 || time > Date.now() + 60000 ||
        marketHours > 3) return null;
    return {symbol, price, as_of: new Date(time).toISOString(), marketHours,
      change_pct: Number.isFinite(change) ? Number(change.toFixed(2)) : null,
      source: "Yahoo Finance"};
  } catch {
    return null;
  }
}

function createYahooFeed(symbols, onTick, onState) {
  const allowed = new Set(symbols.filter(s => typeof s === "string" && /^[A-Z0-9^=.-]{1,24}$/.test(s)));
  const subscription = JSON.stringify({subscribe: [...allowed]});
  let active = false, socket, retry, heartbeat, lastSeen, delay = 2000;

  function disconnect() {
    clearInterval(heartbeat);
    if (!socket) return;
    socket.onclose = socket.onerror = socket.onmessage = socket.onopen = null;
    socket.close();
    socket = null;
  }

  function reconnect() {
    disconnect();
    if (!active || retry) return;
    onState("Reconnecting");
    retry = setTimeout(connect, delay + Math.random() * 1000);
    delay = Math.min(60000, delay * 2);
  }

  function subscribe() {
    if (socket?.readyState !== 1) return;
    try { socket.send(subscription); } catch { reconnect(); }
  }

  function connect() {
    retry = null;
    if (!active) return;
    try { socket = new WebSocket("wss://streamer.finance.yahoo.com/?version=2"); }
    catch { return reconnect(); }
    const ws = socket;
    ws.onclose = ws.onerror = reconnect;
    ws.onopen = () => {
      lastSeen = Date.now();
      onState("Connected");
      subscribe();
    };
    ws.onmessage = event => {
      const tick = yahooTick(event.data);
      if (!tick) return;
      // Yahoo also uses the shortened USD-base symbol for these two pairs.
      if (tick.symbol === "JPY=X" && allowed.has("USDJPY=X")) tick.symbol = "USDJPY=X";
      if (tick.symbol === "SGD=X" && allowed.has("USDSGD=X")) tick.symbol = "USDSGD=X";
      if (!allowed.has(tick.symbol)) return;
      lastSeen = Date.now();
      delay = 2000;
      onTick(tick);
    };
    heartbeat = setInterval(() => {
      // Crypto remains active on weekends when stock exchanges are closed.
      if (ws.readyState !== 1 || Date.now() - lastSeen >= 90000) reconnect();
      else subscribe();
    }, 15000);
  }

  return {
    start() {
      if (active || !allowed.size) return;
      active = true;
      onState("Connecting");
      connect();
    },
    stop() {
      if (!active) return;
      active = false;
      disconnect();
      clearTimeout(retry);
      retry = null;
      delay = 2000;
      onState("Paused");
    },
    refresh: subscribe
  };
}
