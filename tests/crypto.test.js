"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");

function mockFeed() {
  const sockets = [], ticks = [], states = [], requests = [], timers = new Set();
  function schedule(fn, ms) {
    const task = { fn, ms };
    timers.add(task);
    return task;
  }
  const clear = task => timers.delete(task);
  const browser = {
    Date, AbortController, setTimeout: schedule, clearTimeout: clear,
    setInterval: schedule, clearInterval: clear,
    WebSocket: class {
      constructor() { sockets.push(this); }
      send(data) { this.subscription = JSON.parse(data); }
      receive(data) { this.onmessage?.({ data: JSON.stringify(data) }); }
      close() { this.closed = true; }
    },
    async fetch(url) {
      requests.push(url);
      const result = url.endsWith("/stats") ? { open: "100" } : { price: "95", time: "2026-01-02T00:00:00Z" };
      return { ok: true, json: async () => result };
    }
  };
  runInNewContext(readFileSync(require.resolve("../crypto.js"), "utf8"), browser);
  const feed = browser.createCryptoFeed(tick => ticks.push(tick), state => states.push(state));
  feed.start();
  const fire = (min, max=min) => {
    const task = [...timers].find(t => t.ms >= min && t.ms <= max);
    assert.ok(task, "expected a timer between " + min + " and " + max);
    clear(task);
    task.fn();
  };
  return { feed, sockets, ticks, states, requests, timers, fire };
}

const ticker = {
  type: "ticker", product_id: "BTC-USD", price: "102", open_24h: "100",
  time: "2026-01-02T00:00:01.123456Z"
};

test("Coinbase uses USD trade times, rejects bad ticks and coalesces bursts", () => {
  const { feed, sockets, ticks, states, fire } = mockFeed();
  feed.start();
  assert.equal(sockets.length, 1);
  const [ws] = sockets;
  ws.onopen();
  assert.deepEqual(ws.subscription.product_ids, ["BTC-USD", "ETH-USD"]);
  ws.receive({ ...ticker, product_id: "BTC-USDT" });
  ws.receive({ ...ticker, price: "NaN" });
  ws.receive({ ...ticker, time: "bad" });
  assert.equal(ticks.length, 0);
  ws.receive(ticker);
  assert.equal(states.at(-1), "Streaming");
  assert.equal(ticks[0].change_pct, 2);
  assert.equal(ticks[0].as_of, "2026-01-02T00:00:01.123Z");
  ws.receive({ ...ticker, price: "103" });
  ws.receive({ ...ticker, price: "104" });
  ws.receive({ ...ticker, time: "2026-01-01T00:00:00Z" });
  ws.receive({ ...ticker, product_id: "ETH-USD", open_24h: "0" });
  assert.equal(ticks.length, 1);
  fire(1, 500);
  assert.deepEqual(ticks.map(t => t.price), [102,104,102]);
  assert.equal(ticks[2].change_pct, null);
  feed.stop();
});

test("stalled connections fall back to HTTPS, reconnect and clean up on pause", async () => {
  const { feed, sockets, states, ticks, requests, timers, fire } = mockFeed();
  fire(12000);
  assert.ok(sockets[0].closed);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(states.at(-1), "Polling");
  assert.equal(ticks[0].change_pct, -5);
  feed.refresh();
  assert.equal(requests.length, 4);
  fire(2000, 3000);
  sockets[1].receive(ticker);
  assert.equal(states.at(-1), "Streaming");
  feed.stop();
  assert.ok(sockets[1].closed);
  assert.equal(timers.size, 0);
  assert.equal(states.at(-1), "Paused");
  feed.start();
  assert.equal(sockets.length, 3);
  feed.stop();
});
