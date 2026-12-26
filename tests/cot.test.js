"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");

function render(overrides) {
  const row = {
    name:"Gold", group:"Metals", contract_code:"088691", report_date:"2026-12-21",
    previous_report_date:"2026-12-16", week_ago_date:"2026-12-14",
    spec_change_since_prior:1256, spec_change_wow:2100, spec_net_pct_oi:45.8,
    history_complete:true, cot_index:18.575, ...overrides
  };
  const ctx = vm.createContext({data:{cot:[row]}, URL});
  vm.runInContext(readFileSync(require.resolve("../app.js"), "utf8"), ctx);
  return vm.runInContext("DATA = data; viewCot()", ctx);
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
