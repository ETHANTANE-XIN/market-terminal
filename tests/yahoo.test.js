"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const source = readFileSync(require.resolve("../yahoo.js"), "utf8");

function frame(symbol = "EURUSD=X", hours = 1, pct = 1.25, price = 1.125) {
  const float = value => {
    const buf = Buffer.alloc(4);
    buf.writeFloatLE(value);
    return buf;
  };
  const time = Date.parse("2025-10-01T08:00:00Z") * 2;
  const bytes = [10, symbol.length, ...Buffer.from(symbol), 21, ...float(price), 24];
  for (let n = time; n; n = Math.floor(n / 128)) bytes.push(n % 128 + (n >= 128 ? 128 : 0));
  if (hours !== null) bytes.push(56, hours);
  if (pct !== null) bytes.push(69, ...float(pct));
  bytes.push(0x81, 2, ...Buffer.alloc(8)); // unrelated fixed64 field
  return JSON.stringify({type: "pricing", message: Buffer.from(bytes).toString("base64")});
}

test("Yahoo preserves trade time, session and percent without inventing missing values", () => {
  const ctx = {atob};
  vm.runInNewContext(source, ctx);
  assert.deepEqual({...ctx.yahooTick(frame())}, {
    symbol:"EURUSD=X", price:1.125, as_of:"2025-10-01T08:00:00.000Z",
    change_pct:1.25, source:"Yahoo Finance", marketHours:1
  });
  const pre = ctx.yahooTick(frame("SPY", null, null));
  assert.equal(pre.marketHours, 0);
  assert.equal(pre.change_pct, null);
  assert.equal(ctx.yahooTick(frame("AAPL", 2, 0)).change_pct, 0);
  assert.equal(ctx.yahooTick(frame("AAPL", 3, -2.4)).marketHours, 3);
});

test("Yahoo ignores invalid payloads and prices", () => {
  const ctx = {atob};
  vm.runInNewContext(source, ctx);
  for (const value of [42, "{}", "unreadable", frame("SPY", 4),
    frame("SPY", 1, 1, NaN), frame("SPY", 1, 1, -1),
    JSON.stringify({type:"pricing",message:"FQ=="})]) {
    assert.equal(ctx.yahooTick(value), null);
  }
});

test("Yahoo sends only requested symbols, restores subscriptions and cleans up", () => {
  const sockets = [], states = [], ticks = [], timers = new Map();
  const schedule = (fn,ms) => { timers.set(fn,ms); return fn; };
  const clear = fn => timers.delete(fn);
  const ctx = {atob, setInterval:schedule, setTimeout:schedule, clearInterval:clear, clearTimeout:clear,
    WebSocket: class {
      constructor() { sockets.push(this); this.sent = []; this.readyState = 1; }
      send(text) { this.sent.push(JSON.parse(text)); }
      close() { this.readyState = 3; }
    }};
  vm.runInNewContext(source, ctx);
  const feed = ctx.createYahooFeed(["^GSPC", "BTC-USD", "bad symbol", "^GSPC", "USDJPY=X", "USDSGD=X"],
    q => ticks.push(q), s => states.push(s));
  feed.start();
  feed.start();
  assert.equal(sockets.length,1);
  const first = sockets[0];
  first.onopen();
  assert.deepEqual(first.sent, [{subscribe:["^GSPC","BTC-USD","USDJPY=X","USDSGD=X"]}]);
  feed.refresh();
  assert.equal(first.sent.length, 2);
  first.onmessage({data:frame("SPY")});
  first.onmessage({data:frame("^GSPC")});
  assert.equal(ticks.length, 1);
  first.onmessage({data:frame("JPY=X")});
  first.onmessage({data:frame("SGD=X")});
  assert.deepEqual(ticks.slice(1).map(q=>q.symbol),["USDJPY=X","USDSGD=X"]);
  first.onerror();
  assert.equal(first.readyState, 3);
  assert.equal(timers.size, 1);
  const [retry] = timers.keys();
  timers.delete(retry);
  retry();
  sockets[1].onopen();
  assert.deepEqual(sockets[1].sent[0],first.sent[0]);
  feed.stop();
  assert.equal(timers.size, 0);
  assert.equal(sockets[1].readyState, 3);
  assert.deepEqual(states, ["Connecting","Connected","Reconnecting","Connected","Paused"]);
});
