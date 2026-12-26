"use strict";

// Each x position represents one observed session. Cboe supplies US dates,
// while quotes and COT history use ISO dates. Keep both in calendar time.
const chartDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC"
});
const chartTime = new Intl.DateTimeFormat("en-GB", {
  timeZone:"Asia/Singapore",hourCycle:"h23",hour:"2-digit",minute:"2-digit",second:"2-digit"
});
function sessionLabel(raw) {
  if (typeof raw === "number") return chartTime.format(raw);
  const iso = String(raw).replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, "$3-$1-$2");
  const date = new Date(iso + "T00:00:00Z");
  return Number.isNaN(date.getTime()) ? String(raw) : chartDate.format(date);
}

// A single observer follows the canvases as panels change size. Removed
// canvases report zero size and are released along with their event handlers.
const chartPaint = new WeakMap();
const chartResize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(entries => {
  for (const { target } of entries) {
    if (!target.isConnected) chartResize.unobserve(target);
    else chartPaint.get(target)?.();
  }
});

function resetChart(canvas, ctx, w, h) {
  const dpr = window.devicePixelRatio || 1;
  const width = Math.round(w * dpr), height = Math.round(h * dpr);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  ctx.setTransform(width / w, 0, 0, height / h, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.font = '11px ui-monospace, Consolas, monospace';
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = "#99a9bf";
}

function chartRule(ctx, x1, y1, x2, y2) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function chartGrid(ctx, low, high, top, bottom, right, money) {
  let left = 4;
  const y = v => top + (high - v) * (bottom - top) / (high - low);
  // Round ticks to 1, 2, 2.5 or 5 times a power of ten.
  const interval = Math.max((high - low) / Math.max(2, Math.floor((bottom - top) / 35)),
    Number.EPSILON * Math.max(Math.abs(low), Math.abs(high)) * 4);
  const power = Math.floor(Math.log10(interval));
  const unit = [1, 2, 2.5, 5, 10].find(n => n * 10 ** power >= interval);
  const step = unit * 10 ** power;
  const digits = Math.max(0, Math.min(6, (unit === 2.5 ? 1 : 0) - power));
  const axis = money || new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const ticks = [];
  for (let i = Math.ceil(low / step); i <= Math.floor(high / step); i++) {
    const text = axis.format(i === 0 ? 0 : i * step);
    ticks.push([text, Math.round(y(i * step)) + 0.5]);
    left = Math.max(left, ctx.measureText(text).width + 12);
  }
  ctx.strokeStyle = "#2a3546";
  ctx.lineWidth = 1;
  ctx.textAlign = "right";
  for (const [text, row] of ticks) {
    chartRule(ctx, left, row, right, row);
    ctx.fillText(text, left - 10, row);
  }
  return {left, y};
}

function chartTag(ctx, w, px, py, text) {
  const box = Math.min(w - 4, ctx.measureText(text).width + 20);
  const bx = Math.max(2, Math.min(w - box - 2, px - box / 2));
  const by = py < 42 ? py + 10 : py - 36;
  ctx.fillStyle = "#25334a";
  ctx.fillRect(bx, by, box, 26);
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.fillText(text, bx + box / 2, by + 13, box - 8);
}

// Series supply their own coordinate mapping for trading sessions or strikes.
const inspectedTime = new WeakMap();
function bindChart(canvas, {render, spark, last, name, readout, indexAt, initial = last, samples}) {
  let cursor = null;
  const paint = () => render(cursor);
  chartPaint.set(canvas, paint);
  chartResize?.observe(canvas);
  if (spark) {
    canvas.setAttribute("aria-hidden", "true");
    return paint();
  }
  if (last < 0) {
    canvas.tabIndex = -1;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", name + ", insufficient data");
    for (const attr of ["aria-valuemin", "aria-valuemax", "aria-valuenow", "aria-valuetext"])
      canvas.removeAttribute(attr);
    canvas.onpointermove = canvas.onpointerdown = canvas.onpointercancel = canvas.onpointerleave = null;
    canvas.onkeydown = canvas.onblur = canvas.onfocus = null;
    canvas.style.cursor = "";
    canvas.style.touchAction = "";
    return paint();
  }
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "slider");
  canvas.setAttribute("aria-label", name + ". Use arrow keys to inspect values.");
  canvas.setAttribute("aria-valuemin", "1");
  canvas.setAttribute("aria-valuemax", String(last + 1));
  canvas.style.touchAction = "pan-y pinch-zoom";
  canvas.style.cursor = "crosshair";
  function select(i) {
    cursor = i === null ? null : Math.min(last, Math.max(0, i));
    if (samples && cursor !== null) inspectedTime.set(canvas,samples[cursor][0]);
    else inspectedTime.delete(canvas);
    canvas.setAttribute("aria-valuenow", String((cursor ?? initial) + 1));
    canvas.setAttribute("aria-valuetext", readout(cursor ?? initial));
    paint();
  }
  const resume = samples?.findIndex(point=>point[0] === inspectedTime.get(canvas));
  select(resume >= 0 ? resume : null);
  canvas.onpointerdown = canvas.onpointermove = event => {
    const pos = event.clientX - canvas.getBoundingClientRect().left;
    const i = indexAt(pos);
    if (Number.isFinite(i) && i !== cursor) select(i);
  };
  canvas.onpointerleave = event => { if (event.pointerType !== "touch") select(null); };
  canvas.onblur = canvas.onpointercancel = () => select(null);
  canvas.onfocus = () => { if (cursor === null) select(initial); };
  canvas.onkeydown = event => {
    const i = cursor ?? initial;
    const keys = { ArrowLeft: i - 1, ArrowDown: i - 1, ArrowRight: i + 1,
      ArrowUp: i + 1, Home: 0, End: last, Escape: null };
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    select(keys[event.key]);
  };
}

function drawLine(canvas, points, color, label, live = false, missing = []) {
  const ctx = canvas?.getContext("2d");
  if (!ctx) return;
  const data = (points || []).filter(p => Array.isArray(p) && Number.isFinite(p[1]));
  const spark = canvas.classList.contains("spark");
  const last = data.length - 1;
  const values = data.map(p => p[1]);
  const span = live && last > 0 ? data[last][0]-data[0][0] : 0;
  const ink = color || (spark ? (values[last] >= values[0] ? "#42d6a3" : "#ff7185") : "#ffb440");
  const min = Math.min(...values), max = Math.max(...values);
  const pad = (max - min) * 0.09 || Math.max(Math.abs(max) * 0.005, 0.01);
  const low = min - pad, high = max + pad;
  const format = !spark && new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2, maximumFractionDigits: Math.abs(max) < 10 || max - min < 1 ? 4 : 2
  });
  const readout = i => sessionLabel(data[i][0]) + "   " + format.format(values[i]);
  let left, right;

  function paint(cursor) {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    resetChart(canvas, ctx, w, h);
    if (last < 1) {
      if (!spark) ctx.fillText(live ? (last < 0 ? "Waiting for trades · try a daily range" : "Waiting for another quote…") : "Insufficient history", 6, h / 2);
      return;
    }

    const top = spark ? 2 : 10, bottom = h - (spark ? 2 : 26);
    left = spark ? 2 : 4;
    right = w - (spark ? 3 : 6);
    const x = i => left + (span ? (data[i][0]-data[0][0])/span : i/last) * (right - left);
    let y;
    if (spark) {
      y = v => top + (high - v) * (bottom - top) / (high - low);
    } else {
      ({ left, y } = chartGrid(ctx, low, high, top, bottom, right));
      const gaps = Math.min(last, Math.max(1, Math.floor((right - left) / 86)));
      for (let k = 0; k <= gaps; k++) {
        const i = Math.round(k * last / gaps);
        ctx.textAlign = k === 0 ? "left" : k === gaps ? "right" : "center";
        if (span) ctx.fillText(sessionLabel(data[0][0]+k*span/gaps), left+k*(right-left)/gaps, h-9);
        else ctx.fillText(sessionLabel(data[i][0]).replace(/ \d{4}$/, ""), x(i), h - 9);
      }
    }

    // A missing daily close or a disconnected socket is not an observed move.
    const fill = ctx.createLinearGradient(0, top, 0, bottom);
    fill.addColorStop(0, ink);
    fill.addColorStop(1, "transparent");
    ctx.strokeStyle = ink;
    ctx.lineWidth = spark ? 1.4 : 1.9;
    ctx.lineJoin = "round";
    let start = 0;
    for (let i=0; i<=last; i++) {
      if (i===start) { ctx.beginPath(); ctx.moveTo(x(i),y(values[i])); }
      else ctx.lineTo(x(i),y(values[i]));
      if (i<last && !(live ? data[i+1][0]-data[i][0] > 90000 :
          missing?.some(day=>day>data[i][0] && day<data[i+1][0]))) continue;
      if (start===i) {
        ctx.beginPath();
        ctx.arc(x(i),y(values[i]),spark ? 1.2 : 2,0,2*Math.PI);
        ctx.fillStyle = ink;
        ctx.fill();
      } else {
        ctx.stroke();
        ctx.lineTo(x(i), bottom);
        ctx.lineTo(x(start), bottom);
        ctx.globalAlpha = 0.22;
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      start = i+1;
    }

    const index = cursor ?? last;
    const px = x(index), py = y(values[index]);
    if (cursor !== null) {
      ctx.strokeStyle = "#8293ac";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      chartRule(ctx, px, top, px, bottom);
      chartRule(ctx, left, py, right, py);
      ctx.setLineDash([]);
      chartTag(ctx, w, px, py, readout(index));
    }
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(px, py, spark ? 1.9 : 3.5, 0, 2 * Math.PI);
    ctx.fill();
  }

  bindChart(canvas, {
    render: paint, spark, last: last < 1 ? -1 : last, name: label || "History", readout,
    samples: live ? data : null,
    indexAt: pos => {
      const fraction = (pos-left)/(right-left);
      if (!span) return Math.round(fraction * last);
      const at = data[0][0] + span*fraction;
      return data.reduce((best,p,i)=>Math.abs(p[0]-at) < Math.abs(data[best][0]-at) ? i : best,0);
    }
  });
}

function drawGex(canvas, chain) {
  const ctx = canvas?.getContext("2d");
  if (!ctx) return;
  const rows = (chain?.gex_by_strike || [])
    .filter(r => Number.isFinite(r?.strike) && Number.isFinite(r.gex))
    .sort((a, b) => a.strike - b.strike);
  const last = rows.length - 1;
  const spot = Number.isFinite(chain?.spot) ? chain.spot : null;
  const strikes = rows.map(r => r.strike);
  const min = Math.min(strikes[0], spot ?? strikes[0]);
  const max = Math.max(strikes[last], spot ?? strikes[last]);
  const gap = Math.min(...strikes.slice(1).map((s, i) => s - strikes[i]));
  const values = rows.map(r => r.gex);
  const low = Math.min(0, ...values), high = Math.max(0, ...values);
  const pad = (high - low) * 0.06 || 1;
  const money = new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1
  });
  const dollars = new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 0
  });
  const readout = i => "Strike " + strikes[i] + "   GEX " + dollars.format(values[i]);
  const nearest = price => strikes.reduce((best, s, i) =>
    Math.abs(s - price) < Math.abs(strikes[best] - price) ? i : best, 0);
  let start, scale;

  function paint(cursor) {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    resetChart(canvas, ctx, w, h);
    if (!rows.length) return ctx.fillText("No strike data", 6, h / 2);
    const top = 24, bottom = h - 25, right = w - 9;
    const { left, y } = chartGrid(ctx, low - pad, high + pad, top, bottom, right, money);
    start = min === max ? (left + right) / 2 : left + 7;
    scale = (right - left - 14) / (max - min || 1);
    const x = price => start + (price - min) * scale;
    const width = Math.min(14, Math.max(0.65, gap * scale * 0.82));
    ctx.strokeStyle = "#65758c";
    chartRule(ctx, left, y(0), right, y(0));
    let previous = -Infinity;
    for (const { strike, gex } of rows) {
      const px = x(strike);
      ctx.fillStyle = gex >= 0 ? "#42d6a3" : "#ff7185";
      ctx.fillRect(px - width / 2, y(0), width, y(gex) - y(0));
      if (px - previous > 67 && (px < x(strikes[last]) - 67 || strike === strikes[last])) {
        ctx.fillStyle = "#99a9bf";
        ctx.textAlign = px > w - 26 ? "right" : "center";
        ctx.fillText(String(strike), px, h - 9);
        previous = px;
      }
    }
    if (spot !== null) {
      ctx.strokeStyle = ctx.fillStyle = "#ffb440";
      ctx.setLineDash([4, 3]);
      chartRule(ctx, x(spot), top - 5, x(spot), bottom);
      ctx.setLineDash([]);
      ctx.textAlign = "center";
      ctx.fillText("Spot " + spot.toFixed(2), Math.max(45, Math.min(w - 45, x(spot))), 9);
    }
    if (cursor !== null) {
      const px = x(strikes[cursor]);
      ctx.strokeStyle = "#d2e2f8";
      chartRule(ctx, px, top, px, bottom);
      chartTag(ctx, w, px, y(values[cursor]), readout(cursor));
    }
  }
  bindChart(canvas, {
    render: paint, last, name: (chain?.symbol || "") + " modelled gamma exposure by strike",
    readout, initial: nearest(spot ?? (min + max) / 2),
    indexAt: pos => nearest(min + (pos - start) / scale)
  });
}
