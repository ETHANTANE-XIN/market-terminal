"use strict";

// Check the serialized output independently of the fetcher's implementations.
// These are consistency checks. Only the upstream comparison can verify inputs.
const assert = require("node:assert/strict");
const finite = Number.isFinite;
const millis = stamp => Date.parse(stamp);
const day = 86400000;
const unique = rows => new Set(rows).size === rows.length;
const near = (a,b,eps) => finite(a) && finite(b) && Math.abs(a-b) < eps + 1e-9;

function checkSeries(points,label) {
  assert(points.every(([key,value],i)=>/^\d{4}-\d{2}-\d{2}$/.test(key) &&
    finite(millis(key)) && finite(value) && (!i || key>points[i-1][0])),`${label} dates or order`);
}
function checkCot(row) {
  const label = row.name;
  const series = row.history;
  checkSeries(series,label);
  const levels = new Map(series);
  const {spec_net:net,comm_net:comm,small_net:other,open_interest:oi} = row;
  assert(row.contract_code && row.report_date && millis(row.report_date)<=Date.now(),`${label} identity`);
  if (finite(net)) assert.equal(levels.get(row.report_date),net,`${label} latest net`);
  if ([net,comm,other].every(finite)) assert.equal(net+comm+other,0,`${label} position balance`);
  if (finite(net) && oi>0) {
    assert(Math.abs(net)<=oi && near(row.spec_net_pct_oi,100*net/oi,.05),`${label} % OI`);
  } else assert.equal(row.spec_net_pct_oi,null);
  const deltas = [[row.previous_report_date,row.spec_change_since_prior],[row.week_ago_date,row.spec_change_wow]];
  for (const [date,value] of deltas) {
    const expected = levels.has(date) && finite(net) ? net-levels.get(date) : null;
    assert.equal(value,expected,`${label} difference from ${date}`);
  }
  if (row.week_ago_date) assert.equal(millis(row.report_date)-millis(row.week_ago_date),7*day,`${label} seven days`);
  if (row.history_complete) {
    assert.equal(row.previous_report_date,series.at(-2)?.[0] ?? null,`${label} previous report date`);
    const week = new Date(millis(row.report_date)-7*day).toISOString().slice(0,10);
    if (levels.has(week)) assert.equal(row.week_ago_date,week,`${label} comparison omitted`);
    const span = (millis(row.report_date)-millis(series[0][0]))/day;
    assert(span>=345 && span<=366,`${label} calendar-year coverage`);
    const min = Math.min(...levels.values()), max = Math.max(...levels.values());
    if (min!==max) assert(near(row.cot_index,100*(net-min)/(max-min),.00001),`${label} range index`);
    else assert.equal(row.cot_index,null);
  } else assert.equal(row.cot_index,null);
}
function checkChain(chain) {
  const {symbol,calculated_at:when,expiries,delta_chain:delta,gex_by_strike:gamma,
    net_gex:net,unusual_volume:flags,skew} = chain;
  assert(finite(millis(when)) && millis(when)<=Date.now()+1000,`${symbol} calculation time`);
  const roots = symbol==="SPX" ? ["SPX","SPXO","SPXW"] : [symbol];
  for (const series of [...expiries,delta,...flags,...(skew?[skew]:[])]) {
    assert(roots.includes(series.root),`${symbol} wrong contract root`);
    assert(series.expiry>=when.slice(0,10),`${symbol} expired when calculated`);
  }
  assert(unique(expiries.map(x=>x.expiry+x.root)),`${symbol} duplicate expiry`);
  assert(flags.length<=10 && flags.every(row=>Number.isSafeInteger(row.open_interest) &&
    row.open_interest>=0 && Number.isSafeInteger(row.volume) && row.volume>Math.max(500,row.open_interest)),
    `${symbol} volume threshold`);
  if (skew) {
    assert(millis(skew.expiry)-millis(when.slice(0,10))>=7*day,`${symbol} skew tenor`);
    assert(finite(skew.put_delta) && skew.put_delta>=-.30 && skew.put_delta<=-.20 &&
      finite(skew.call_delta) && skew.call_delta>=.20 && skew.call_delta<=.30,`${symbol} skew deltas`);
    assert(finite(skew.put_iv) && skew.put_iv>0 && finite(skew.call_iv) && skew.call_iv>0 &&
      near(skew.skew_vol_pts,skew.put_iv-skew.call_iv,.00005),`${symbol} skew spread`);
  }
  // Multiplying a spot of 100 by 1.15 falls just below the valid strike 115.
  assert(gamma.every(r=>finite(r.strike) && finite(r.gex) &&
    85*chain.spot<=100*r.strike && 100*r.strike<=115*chain.spot),`${symbol} GEX strikes`);
  if (gamma.length || net!=null) {
    assert(near(gamma.reduce((n,r)=>n+r.gex,0),net,.5),`${symbol} aggregate gamma`);
  }
  const values = gamma.map(r=>r.gex);
  for (const [wall,peak] of [["call_wall",Math.max(0,...values)],["put_wall",Math.min(0,...values)]]) {
    // A tie can resolve to any strike with the same signed exposure.
    assert(peak===0 ? chain[wall]==null : gamma.some(r=>r.strike===chain[wall] && r.gex===peak),
      `${symbol} ${wall} GEX extreme`);
  }
  for (const row of delta.rows) {
    if (row.call_delta!=null) assert(row.call_delta>=0 && row.call_delta<=1,`${symbol} call delta`);
    if (row.put_delta!=null) assert(row.put_delta>=-1 && row.put_delta<=0,`${symbol} put delta`);
  }
}
function checkPrediction(data) {
  for (const [key,rows] of [["polymarket",data.polymarket],["kalshi",data.kalshi]]) {
    const poly=key==="polymarket";
    const ids = rows.map(r=>poly?r.market_id:r.ticker);
    assert(unique(ids) && ids.every(Boolean),`${key} contract identifiers`);
    for (const row of rows) {
      const [bid,ask] = poly?[row.bid,row.ask]:[row.yes_bid,row.yes_ask];
      assert(0<bid && bid<ask && ask<1,`${key} quote sides`);
      const percent=poly?row.outcome_price*100:(bid+ask)*50;
      assert(percent>0 && percent<100 && near(row.probability_pct,percent,.00005),`${key} price`);
      assert(finite(row.volume_24h) && row.volume_24h>=0,`${key} volume`);
      assert(finite(millis(poly?row.end_date:row.close_time)),`${key} contract end`);
    }
  }
}
function checkAccuracy(data) {
  assert.equal(data.meta.format_version,2,"Unsupported data format");
  for (const q of data.quotes) {
    checkSeries(q.history,q.symbol);
    if (q.change_source==="Cboe") {
      const a=q.history.at(-2)[1], b=q.history.at(-1)[1];
      const dayInChicago = new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Chicago"});
      assert(q.symbol==="^VIX" && q.history_source==="Cboe" && near(q.price,b,.005) &&
        finite(millis(q.as_of)) && dayInChicago.format(millis(q.as_of))===q.history.at(-1)[0],
        "VIX price and date must match the Cboe close");
      assert(near(q.change_pct,(b/a-1)*100,.005),`${q.symbol} daily change`);
    }
    if (["BTC-USD","ETH-USD"].includes(q.symbol)) {
      const gaps=new Set(q.history_gaps);
      for (let i=1;i<q.history.length;i++) {
        for (let t=millis(q.history[i-1][0])+day;t<millis(q.history[i][0]);t+=day) {
          assert(gaps.has(new Date(t).toISOString().slice(0,10)),`${q.symbol} undeclared gap`);
        }
      }
    }
  }
  assert(unique(data.cot.map(x=>x.contract_code)),"Duplicate CFTC market");
  data.cot.forEach(checkCot);
  const {market,chains}=data.options;
  if (market?.vix_history?.length) checkSeries(market.vix_history,"VIX");
  for (const key of ["vix","vvix","skew"]) {
    const q=market?.[key];
    if (q?.change_pct!=null) assert(near(q.change_pct,(q.price/q.prev_close-1)*100,.00005),`${key} change`);
  }
  if (market?.pcr_history?.length) assert.deepEqual(market.pcr_history.at(-1),market.pcr_latest);
  Object.values(chains || {}).forEach(checkChain);
  checkPrediction(data.sentiment);
  assert(unique(data.calendar.map(e=>`${e.date}|${e.country}|${e.title}`)),"Duplicate calendar entry");
  for (const e of data.calendar) {
    if (e.actual != null && String(e.actual).trim()) {
      assert(e.impact!=="Holiday" && millis(e.date)<=millis(data.meta.generated_at),
        "Holiday or future calendar event has an actual value");
    }
  }
}
module.exports = {checkAccuracy,checkCot,checkChain,checkPrediction};
