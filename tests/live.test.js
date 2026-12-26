"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");
const base = Date.parse("2026-12-21T16:10:00Z");
const iso = offset=>new Date(base+offset).toISOString();
function harness() {
  const target = {addEventListener(){},setAttribute(){},dataset:{}};
  const events = [], client = ()=>({
    start(){events.push("start");},stop(){events.push("stop");}
  });
  const data = {quotes:[{symbol:"BTC-USD",price:30,as_of:iso(-60000),history:[["2026-12-21",25]]}],
    meta:{generated_at:iso(-60000)},news:[],calendar:[]};
  const ctx = vm.createContext({data,URL,AbortController,window:target,navigator:{onLine:true},
    document:{...target,getElementById:()=>target,querySelector:()=>target,querySelectorAll:()=>[]},
    createCryptoFeed:client,createYahooFeed:client,createUpdates:client,
    fetch:()=>new Promise(()=>{}),setTimeout(){},setInterval(){},clearInterval(){},
    Date:class extends Date {static now(){return base;}}
  });
  const run = code=>vm.runInContext(code,ctx);
  for (const file of ["app.js","live.js","terminal.js"]) run(readFileSync(require.resolve("../"+file),"utf8"));
  run('DATA=data;syncFeeds();feedState.Coinbase="Streaming"');
  function tick(offset,price,source="Coinbase") {
    ctx.tick = {symbol:"BTC-USD",as_of:iso(offset),price,change_pct:2.1,source};
    run("receiveTick(tick)");
  }
  return {run,ctx,data,tick,events};
}

test("latest trade wins, Coinbase takes priority, daily prices remain separate",()=>{
  const {run,data,tick} = harness();
  tick(-75000,34);
  assert.equal(data.quotes[0].price,30);
  tick(-5000,35); tick(-4500,36); tick(-4700,33);
  tick(-3500,31,"Yahoo Finance");
  tick(60000,32); tick(0,NaN); tick(0,-1);
  assert.equal(data.quotes[0].price,36);
  assert.equal(run("quotePeriod(data.quotes[0])"),"24h");
  assert.equal(run("livePoints(data.quotes[0]).length"),1);
  assert.equal(run("livePoints(data.quotes[0])[0][1]"),36);
  assert.equal(run("recentTick(data.quotes[0])"),true);
  assert.deepEqual(data.quotes[0].history,[["2026-12-21",25]]);
});
test("a snapshot preserves fresher prices and actuals but can supply newer data",()=>{
  const {run,ctx,data,tick} = harness();
  data.calendar = [{title:"GDP",date:iso(-50000),country:"USD",actual:0}];
  ctx.next = structuredClone(data);
  ctx.next.calendar[0].actual = "";
  tick(-1000,37);
  run("retainNewer(next,data)");
  assert.equal(ctx.next.quotes[0].price,37);
  assert.equal(ctx.next.calendar[0].actual,0);
  ctx.next.quotes[0] = {symbol:"BTC-USD",price:39,as_of:iso(0)};
  ctx.next.calendar[0].actual = "1%";
  run("retainNewer(next,data)");
  assert.equal(ctx.next.quotes[0].source,"Coinbase");
  assert.equal(ctx.next.quotes[0].price,37);
  data.quotes[0].as_of = iso(-100000);
  ctx.next.quotes[0] = {symbol:"BTC-USD",price:39,as_of:iso(0)};
  run("retainNewer(next,data)");
  assert.equal(ctx.next.quotes[0].price,39);
  assert.equal(ctx.next.calendar[0].actual,"1%");
});
test("tab visibility and offline transitions start and stop each feed once",()=>{
  const {run,events,tick,data} = harness();
  run("syncFeeds();syncFeeds(false);syncFeeds(false)");
  tick(-1000,48);
  assert.equal(data.quotes[0].price,30);
  run("navigator.onLine=false;syncFeeds();navigator.onLine=true;syncFeeds()");
  assert.deepEqual(events,["start","start","start","stop","stop","stop","start","start","start"]);
});
test("version checks skip unchanged snapshots and respect the local preview interval",async()=>{
  const {ctx,run} = harness();
  ctx.fetch=async()=>({ok:true,json:async()=>({generated_at:iso(-60000)})});
  assert.equal(await run("checkVersion()"),false);
  ctx.fetch=async()=>({ok:true,json:async()=>({generated_at:iso(-100)})});
  assert.equal(await run("checkVersion()"),true);
  ctx.fetch=async()=>({ok:false,status:404});
  assert.equal(await run("lastDownload=Date.now()-100000;checkVersion()"),false);
  assert.equal(await run("lastDownload=Date.now()-301000;checkVersion()"),true);
});
test("Cboe close survives an equal time replay and replaces a matching Yahoo timestamp",()=>{
  const {run,data,ctx}=harness();
  data.quotes=[{symbol:"^VIX",price:14.82,as_of:iso(-1000),change_pct:-5.48,change_source:"Cboe"}];
  ctx.next=structuredClone(data);
  run('receiveTick({...data.quotes[0],source:"Yahoo Finance",change_pct:0})');
  assert.equal(data.quotes[0].change_pct,-5.48);
  Object.assign(data.quotes[0],{source:"Yahoo Finance",change_pct:0});
  run("retainNewer(next,data)");
  assert.equal(ctx.next.quotes[0].change_pct,-5.48);
});

test("day movers do not mix Coinbase, crypto composite or after-hours periods",()=>{
  const {run,data}=harness();
  data.quotes=[{symbol:"BTC-USD",source:"Coinbase",change_pct:22},
    {symbol:"ETH-USD",change_pct:15},{symbol:"NVDA",change_pct:-5,marketHours:2},
    {symbol:"AAPL",change_pct:.1},{symbol:"SPY",change_pct:-.3}];
  assert.equal(run("topMovers().map(q=>q.symbol).join(',')"),"SPY,AAPL");
});
test("daily quote badges and selected chart returns retain independent directions",()=>{
  const {run,data}=harness();
  Object.assign(data.quotes[0],{change_pct:1,label:"Bitcoin",history:[["2026-11-21",40],["2026-12-21",30]]});
  const panel=run("chartPanel(data.quotes[0],1,false)");
  assert.match(panel,/data-quote-bias>.*Bullish/);
  assert.match(panel,/data-return>.*Bearish.*1M price return.*-25.00%/);
  for (const [val,want] of [[null,"none"],[.004,"flat"],[-.004,"flat"],[0,"flat"],[-.005,"bear"],[.005,"bull"]]) {
    data.quotes[0].change_pct=val;
    assert.equal(run("quoteKind(data.quotes[0])"),want);
  }
  assert.equal(run("quoteKind({...data.quotes[0],cached:true})"),"none");
  assert.equal(run("quoteKind({...data.quotes[0],as_of:null})"),"none");
  assert.equal(run("quoteKind({...data.quotes[0],as_of:'2099-01-01'})"),"none");
  assert.match(run("pct(-.004)"),/flat">0.00%/);
  assert.match(run("chartReturn([[0,30]],0,data.quotes[0])"),/No signal/);
  assert.match(run("chartReturn([[0,30],[90001,32]],0,data.quotes[0])"),/No signal.*Gap/);
  assert.match(run("chartReturn([[0,30],[4500,32]],0,data.quotes[0])"),/Bullish.*6.67%/);
  assert.match(run("chartReturn([[0,30],[4500,29]],0,data.quotes[0])"),/Bearish.*-3.33%/);
});

test("a new quote reverses the row, counts and both copies of the underlying direction",()=>{
  const {run,data,tick,ctx}=harness();
  Object.assign(data.quotes[0],{change_pct:-2,label:"Bitcoin"});
  const summary={innerHTML:run('view="MON";quoteSummary()')};
  const targets=[{dataset:{contextSymbol:"BTC-USD"}},{dataset:{contextSymbol:"BTC-USD"}}];
  const parts={};
  const row={dataset:{quote:"BTC-USD"},classList:{toggle(){}},matches:()=>false,
    querySelector:s=>parts[s]??={}};
  ctx.document.querySelector=s=>s==="[data-quote-summary]"?summary:null;
  ctx.document.querySelectorAll=s=>s==="[data-quote]"?[row]:s==="[data-context-symbol]"?targets:[];
  assert.match(summary.innerHTML,/1 Bearish/);
  tick(0,31);
  run("flushTicks()");
  assert.match(summary.innerHTML,/1 Bullish/);
  assert.match(parts["[data-quote-bias]"].innerHTML,/Bullish/);
  for(const target of targets)assert.match(target.innerHTML,/Bullish.*Bitcoin.*2.10%.*24h/);
  assert.equal(run("hiddenSymbols.add('BTC-USD');quoteSummary()"),"");
  assert.match(run('view="INOV";quoteSummary()'),/1 Bullish/);
});

test("badges escape provider text and fail closed on unrecognized kinds",()=>{
  const {run}=harness();
  const html=run("directionBadge('unknown','<img>','<script>')");
  assert.match(html,/No signal/);
  assert.doesNotMatch(html,/<script>|<img>/);
});
test("all nine pages render contextual direction with a small, deterministic snapshot",()=>{
  const {run,data}=harness();
  Object.assign(data.quotes[0],{symbol:"GC=F",label:"Gold",change_pct:-1});
  data.cot=[{name:"Gold",spec_net:16,report_date:"2026-12-16",history:[],group:"Metals"}];
  data.options={chains:{GLD:{symbol:"GLD",label:"Gold ETF"}}};
  data.quotes.push({...data.quotes[0],symbol:"GLD",label:"Gold ETF"});
  data.meta.sources={sentiment:{updated_at:iso(-50000)}};
  data.sentiment={};
  data.news=[{title:"Gold fell 1%",source:"Wire",category:"Metals",link:"https://example.com"}];
  data.calendar=[{date:iso(-60000),country:"CAD",title:"GDP m/m",actual:"0.3%",forecast:"0.2%",impact:"High"}];
  const pages=run("optSymbol='GLD';VIEWS.map(page=>{view=page;return [page,RENDER[page]()]})");
  assert.equal(pages.length,9);
  for(const [code,html] of pages){
    assert.match(html,/class="direction"/,code);
    assert.match(html,["COT","CAL"].includes(code)?/Bullish/:/Bearish/,code);
    assert.doesNotMatch(html,/NaN|undefined/,code);
  }
});
