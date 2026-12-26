"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {checkCot,checkAccuracy,checkPrediction,checkChain}=require("./accuracy");
const data=require("../data.json");

test("the release snapshot passes the same checks as the Pages build",()=>{
  checkAccuracy(data);
});
test("the gate rejects a 5-day number labelled as seven days",()=>{
  const row = {name:"Test",contract_code:"ABC",report_date:"2025-12-21",
    spec_net:10,comm_net:-12,small_net:2,open_interest:50,spec_net_pct_oi:20,
    history:[["2025-12-14",5],["2025-12-16",12],["2025-12-21",10]],
    previous_report_date:"2025-12-16",week_ago_date:"2025-12-14",spec_change_since_prior:-2,
    spec_change_wow:5,cot_index:null,history_complete:false};
  checkCot(row);
  assert.throws(()=>checkCot({...row,spec_change_wow:-2}),/difference/);
  assert.throws(()=>checkCot({...row,comm_net:-11}),/balance/);
});
test("a missing quote side and an incorrect midpoint cannot pass publication",()=>{
  const m={ticker:"ABC",yes_bid:.18,yes_ask:.22,probability_pct:20,volume_24h:31,close_time:"2027-01-01T00:00:00Z"};
  const check = x=>checkPrediction({polymarket:[],kalshi:[{...m,...x}]});
  check({});
  assert.throws(()=>check({yes_bid:0}),/quote sides/);
  assert.throws(()=>check({probability_pct:55}),/price/);
});
test("the gate rejects fixed-payout roots and expired activity in a standard chain",()=>{
  const series={root:"SPY",expiry:"2026-01-10"};
  const chain={symbol:"SPY",calculated_at:"2026-01-02T11:00:00-05:00",expiries:[series],
    delta_chain:{...series,rows:[]},gex_by_strike:[],unusual_volume:[]};
  checkChain(chain);
  assert.throws(()=>checkChain({...chain,expiries:[{...series,root:"B1SPY"}]}),/wrong contract/);
  assert.throws(()=>checkChain({...chain,unusual_volume:[{...series,expiry:"2025-12-31"}]}),/expired/);
});

const series={root:"SPY",expiry:"2026-01-09"};
const standard={symbol:"SPY",spot:100,calculated_at:"2026-01-02T21:00:00-05:00",expiries:[series],
  delta_chain:{...series,rows:[]},gex_by_strike:[],net_gex:null,unusual_volume:[]};
test("the gate includes both 15% GEX boundaries and verifies unrounded signed peaks",()=>{
  const gamma=[{strike:85,gex:-40.4},{strike:95,gex:100.21},{strike:115,gex:100.22}];
  const chain={...standard,gex_by_strike:gamma,net_gex:160,call_wall:115,put_wall:85};
  checkChain(chain);
  assert.throws(()=>checkChain({...chain,call_wall:95}),/call_wall/);
  assert.throws(()=>checkChain({...chain,put_wall:95}),/put_wall/);
  assert.throws(()=>checkChain({...chain,net_gex:null}),/aggregate gamma/);
  assert.throws(()=>checkChain({...chain,gex_by_strike:[{strike:115.01,gex:160}]}),/GEX strikes/);
  const ties={...chain,gex_by_strike:[{strike:85,gex:80},{strike:115,gex:80}],put_wall:null};
  checkChain(ties);
  checkChain({...ties,call_wall:85});
  assert.throws(()=>checkChain({...ties,put_wall:85}),/put_wall/);
});
test("skew uses at least seven Eastern calendar days, valid signed deltas and put minus call IV",()=>{
  const skew={...series,put_delta:-.30,call_delta:.20,put_iv:23.12,call_iv:20.85,skew_vol_pts:2.27};
  const check=changes=>checkChain({...standard,skew:{...skew,...changes}});
  check({});
  assert.throws(()=>check({expiry:"2026-01-08"}),/skew tenor/);
  assert.throws(()=>check({put_delta:.25}),/skew deltas/);
  assert.throws(()=>check({call_delta:.301}),/skew deltas/);
  assert.throws(()=>check({skew_vol_pts:-2.27}),/skew spread/);
});
test("reported zero open interest is distinct from missing data in unusual volume",()=>{
  const check=open_interest=>checkChain({...standard,unusual_volume:[{...series,volume:501,open_interest}]});
  check(0);
  assert.throws(()=>check(null),/volume threshold/);
  assert.throws(()=>check(501),/volume threshold/);
});
test("Cboe changes require the same close and exchange date",()=>{
  const d=structuredClone(data);
  d.quotes=[{symbol:"^VIX",change_source:"Cboe",history_source:"Cboe",
    price:14.82,as_of:"2026-12-24T18:15:00Z",change_pct:-5.48,
    history:[["2026-12-23",15.68],["2026-12-24",14.82]]}];
  checkAccuracy(d);
  d.quotes[0].price=14.5;
  assert.throws(()=>checkAccuracy(d),/VIX price/);
  Object.assign(d.quotes[0],{price:14.82,as_of:"2026-12-25T18:15:00Z"});
  assert.throws(()=>checkAccuracy(d),/VIX price/);
});
test("future results and numerical holidays are rejected, including zero",()=>{
  const e={date:"2024-04-01T04:00:00Z",country:"USD",title:"Release",actual:"0",impact:"Holiday"};
  const d={...data,calendar:[e]};
  assert.throws(()=>checkAccuracy(d),/calendar event/);
  e.impact="High";
  checkAccuracy(d);
  e.date="2099-01-01T04:00:00Z";
  assert.throws(()=>checkAccuracy(d),/calendar event/);
});
