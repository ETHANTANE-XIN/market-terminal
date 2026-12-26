"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");

function render(overrides, others = [], group = "All") {
  const row = {
    name:"Gold", group:"Metals", contract_code:"088691", report_date:"2026-12-21",
    previous_report_date:"2026-12-16", week_ago_date:"2026-12-14",
    spec_net:169813, spec_change_since_prior:1256, spec_change_wow:2100, spec_net_pct_oi:45.8,
    history_complete:true, cot_index:18.575, ...overrides
  };
  const ctx = vm.createContext({data:{cot:[row,...others]}, group, URL});
  vm.runInContext(readFileSync(require.resolve("../app.js"), "utf8"), ctx);
  return vm.runInContext("DATA = data; cotGroup = group; viewCot()", ctx);
}

test("COT distinguishes report and seven-day comparisons", () => {
  const html = render({cached:true});
  assert.match(html, /2026-12-21 · Cached/);
  assert.match(html, /\+1,256<\/span><br><small>vs 2026-12-16/);
  assert.match(html, /\+2,100<\/span><br><small>vs 2026-12-14/);
  assert.match(html, /<td>18\.6<\/td>/);
});

test("COT does not imply missing or near-extreme readings are zero or 100", () => {
  const html = render({spec_net_pct_oi:null, cot_index:0.002, week_ago_date:null});
  assert.doesNotMatch(html, /NaN|class="bar"|vs 2026-12-14|\+2,100/);
  assert.match(html, /&lt;0\.1/);
  assert.match(render({cot_index:99.998}), /&gt;99\.9/);
  assert.match(render({cot_index:100}), /<td>100<\/td>/);
  assert.match(render({cot_index:0}), /<td>0<\/td>/);
});

test("COT uses net direction even when the prior shift or range index points the other way", () => {
  const table = fields => render(fields).split("<table>")[1].split("</table>")[0];
  const long = table({spec_net:11837, spec_change_since_prior:-1690, cot_index:0});
  assert.match(long, /Bullish/);
  assert.match(long, /Net long narrowed/);
  const short = table({spec_net:-233186, spec_change_since_prior:12492, cot_index:98});
  assert.match(short, /Bearish/);
  assert.match(short, /Net short narrowed/);
  assert.match(table({spec_net:739, spec_change_since_prior:1814}), /Switched to net long/);
  assert.match(table({spec_net:-7, spec_change_since_prior:-12}), /Switched to net short/);
  assert.match(table({spec_net:0}), /Neutral/);
  assert.match(table({spec_net:null}), /No signal/);
});

test("COT counts only the selected group and keeps missing positions distinct", () => {
  const other = [
    {name:"Pound",group:"FX",spec_net:-20938},
    {name:"Euro",group:"FX",spec_net:null}
  ];
  const html = render({}, other, "FX");
  assert.doesNotMatch(html, /Gold/);
  assert.match(html, /Pound/);
  assert.match(html, /Euro/);
  assert.match(html, /positions do not predict prices/);
  const summary = html.split("<table>")[0];
  assert.match(summary, /Spec positioning/);
  assert.match(summary, /1 Bearish/);
  assert.match(summary, /1 No signal/);
  assert.doesNotMatch(summary, /data-direction="bull"/);
});
