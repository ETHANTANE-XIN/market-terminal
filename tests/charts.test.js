"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");

let resize;
const browser = {
  window: { devicePixelRatio: 2 },
  ResizeObserver: class {
    constructor(callback) { resize = callback; }
    observe() {}
    unobserve() {}
  }
};
runInNewContext(readFileSync(require.resolve("../charts.js"), "utf8"), browser);

// Record only the geometry, labels and accessible values these tests inspect.
function canvas(spark = false) {
  const attrs = {}, bars = [], labels = [];
  const finite = (...args) => assert.ok(args.every(Number.isFinite));
  const ctx = {
    setTransform: finite, clearRect: finite, moveTo: finite, lineTo: finite, arc: finite,
    beginPath() {}, stroke() {}, fill() {}, setLineDash() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    measureText: text => ({ width: text.length * 6 }),
    fillText(text, x, y) { finite(x, y); labels.push(text); },
    fillRect(...args) { finite(...args); bars.push(args); }
  };
  return {
    attrs, bars, labels, style: {}, clientWidth: 640, clientHeight: 240, isConnected: true,
    classList: { contains: name => spark && name === "spark" },
    getContext: () => ctx, getBoundingClientRect: () => ({ left: 0 }),
    setAttribute(key, value) { attrs[key] = value; },
    removeAttribute(key) { delete attrs[key]; }
  };
}

test("history supports both date formats, arrow keys, touch and resizing", () => {
  const c = canvas();
  browser.drawLine(c, [["2026-01-02", 1.2345], ["01/03/2026", 1.2356]]);
  assert.match(c.attrs["aria-valuetext"], /3 Jan 2026.*1\.2356/);
  c.onkeydown({ key: "ArrowLeft", preventDefault() {} });
  assert.match(c.attrs["aria-valuetext"], /2 Jan 2026.*1\.2345/);
  c.onpointerdown({ clientX: 630, pointerType: "touch" });
  assert.equal(c.attrs["aria-valuenow"], "2");
  c.clientWidth = 300;
  resize([{ target: c }]);
  assert.equal(c.width, 600);
  browser.drawLine(c, []);
  assert.equal(c.attrs.role, "img");
  assert.equal(c.onkeydown, null);
});

test("a flat sparkline has finite geometry and no axis labels", () => {
  const c = canvas(true);
  browser.drawLine(c, [["2026-01-01", 0], ["2026-01-02", 0]]);
  assert.equal(c.labels.length, 0);
  assert.equal(c.attrs["aria-hidden"], "true");
});

test("GEX uses strike distance, signed bar heights and the strike nearest spot", () => {
  const c = canvas();
  browser.drawGex(c, { spot: 101.4, gex_by_strike: [
    { strike: 104, gex: 200 }, { strike: 100, gex: -100 }, { strike: 101, gex: 50 }
  ] });
  const [[x0], [x1], [x4]] = c.bars;
  assert.ok(Math.abs((x1 - x0) / (x4 - x0) - 0.25) < 1e-6);
  assert.ok(c.bars[0][3] > 0 && c.bars[1][3] < 0);
  assert.ok(c.labels.includes("Spot 101.40"));
  assert.match(c.attrs["aria-valuetext"], /Strike 101.*\$50/);
  c.onpointermove({ clientX: x4 });
  assert.match(c.attrs["aria-valuetext"], /Strike 104.*\$200/);
});
test("live charts use Singapore trade times and preserve an inspected value on new ticks",()=>{
  const c=canvas(), t=Date.parse("2026-01-02T18:00:00Z");
  const ticks=[[t,100],[t+1000,101],[t+5000,104]];
  browser.drawLine(c,ticks,undefined,"BTC-USD",true);
  assert.match(c.attrs["aria-valuetext"],/02:00:05.*104/);
  c.onkeydown({key:"ArrowLeft",preventDefault(){}});
  browser.drawLine(c,[...ticks,[t+6000,105]],undefined,"BTC-USD",true);
  assert.match(c.attrs["aria-valuetext"],/02:00:01.*101/);
  c.onkeydown({key:"End",preventDefault(){}});
  assert.match(c.attrs["aria-valuetext"],/02:00:06.*105/);
});
