"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");

function media(data = {}) {
  const context = vm.createContext({URL,data});
  const run = code=>vm.runInContext(code,context);
  run(readFileSync(require.resolve("../app.js"),"utf8"));
  run("DATA=data");
  return {run,headline:context.headlineDirection,contract:context.contractDirection};
}

test("headline direction needs an explicit completed move for one specific market",()=>{
  const {headline} = media();
  for (const [title,kind,subject] of [
    ["S&P 500 closes higher","bull","S&P 500"],
    ["Nvidia shares plunge 7%","bear","Nvidia shares"],
    ["Gold rose 2.5% to $3,650","bull","Gold"],
    ["Bitcoin falls 2% https://example.org/a","bear","Bitcoin"],
    ["Chinese yuan weakens as U.S. chip restrictions spur trade war fears","bear","Chinese yuan"],
    ["U.S. dollar firms after hotter-than-expected inflation data","bull","U.S. dollar"],
    ["Turkey stocks lower at close of trade; BIST 100 down 0.19%","bear","BIST 100"]
  ]) {
    const signal = headline({title});
    assert.equal(signal.kind,kind,title);
    assert.equal(signal.subject,subject);
  }
  for (const title of [
    "Apple shares new plans", "Tesla cuts 10% of jobs", "Goldman Sachs jumps 5%",
    "SPY satellite shares rise 5%", "Tesla shares up to 20% of sales", "Gold prices may rise 4%",
    "Bitcoin did not fall 20%", "Gold rose 5%?","Bitcoin is unlikely not to drop",
    "Nvidia shares fall 0%","Oil rose 1% as Bitcoin recovered", "Dow rose 1% as a rival fell",
    "Apple shares rose 3% but Tesla plunged", "Tesla shares rose 2% as investors expect cuts",
    "Israel stocks lower at close of trade; BIST 100 down 0.19%",
    "Japan stocks lower at close of trade; Nikkei 225 up 0.59%",
    "Trump signs bill affecting gold", "Bitcoin price forecast looks bullish"
  ]) assert.equal(headline({title}).kind,"none",title);
});

test("only the exact audited headline and date use the checked closing direction",()=>{
  const {headline} = media();
  const story = {
    title:"Morocco stocks higher at close of trade; Moroccan All Shares up 0.35%",
    link:"https://www.investing.com/news/stock-market-news/morocco-stocks-higher-at-close-of-trade-moroccan-all-shares-up-035-5104099",
    published:"2026-12-25 15:10:03"
  };
  assert.equal(headline(story).kind,"bear");
  assert.match(headline(story).reason,/Casablanca/);
  assert.equal(headline({...story,published:"2026-12-28 15:10:03"}).kind,"bull");
  assert.equal(headline({...story,title:story.title.replace("0.35","0.38")}).kind,"bull");
});

test("headline filter updates counts and retains a single overview list",()=>{
  const {run} = media({news:[
    {title:"Bitcoin fell 2%",source:"Wire",category:"Crypto"},
    {title:"Gold rose 1%",source:"Wire",category:"Metals"},
    {title:"Other story",source:"Wire",category:"Crypto"}
  ]});
  const all = run('view="NEWS";newsList(newsMatches())');
  assert.match(all,/1 Bullish/);
  assert.match(all,/1 Bearish/);
  assert.match(all,/1 No signal/);
  const filtered = run('newsQuery="bitcoin";newsList(newsMatches())');
  assert.match(filtered,/1 Bearish/);
  assert.doesNotMatch(filtered,/Bullish|No signal/);
  const overview = run('view="TOPNEWS";newsList(DATA.news)');
  assert.match(overview,/^<ul class="news stories">/);
  assert.doesNotMatch(overview,/direction-summary/);
});

const poly={market:"Bitcoin Up or Down - December 25, 2026",outcome:"Up",bid:.63,ask:.65,
  volume_24h:100,probability_pct:64,end_date:"2099-01-02T00:00:00Z"};
const kalshi={title:"Will the WTI crude oil settlement price be above 78.49 USD/Bbl on Dec 28, 2026?",
  yes_bid:.92,yes_ask:.95,volume_24h:100,probability_pct:93.5,close_time:"2099-01-02T00:00:00Z"};

test("contract direction needs an explicit directional outcome and reliable two-sided quotes",()=>{
  const {contract} = media();
  const check = overrides=>contract({...poly,...overrides},"polymarket");
  assert.equal(check({}).kind,"bull");
  assert.equal(check({outcome:"Down"}).kind,"bear");
  assert.equal(check({bid:.33,ask:.35,probability_pct:34}).kind,"bear");
  assert.equal(check({market:"Will Bitcoin fall by 2% on January 5?",outcome:"Yes"}).kind,"bear");
  assert.equal(contract({...kalshi,title:"Will gold close higher than its previous close?"},"kalshi").kind,"bull");
  for (const m of [
    {volume_24h:2},{bid:0},{ask:null},{bid:.57,ask:.67},{bid:.49,ask:.51,probability_pct:50.5},
    {cached:true},{flags:["Low liquidity"]},{outcome:"Yes"},{probability_pct:33},
    {market:"Bitcoin Up or Down following an election?"},{market:"Will Bitcoin rise and gold fall?",outcome:"Yes"}
  ]) assert.equal(check(m).kind,"none",JSON.stringify(m));
});

test("fixed levels and rejected touches describe the contract without predicting a move",()=>{
  const {contract} = media();
  const above = contract(kalshi,"kalshi");
  assert.equal(above.kind,"none");
  assert.equal(above.text,"Favors above 78.49");
  assert.equal(contract({...kalshi,yes_bid:.09,yes_ask:.13,probability_pct:11},"kalshi").text,"Favors at or below 78.49");
  const touch = contract({...poly,market:"Will Bitcoin reach $52,000 on December 25?",outcome:"Yes",
    bid:.011,ask:.018,probability_pct:1.45},"polymarket");
  assert.equal(touch.kind,"none");
  assert.equal(touch.text,"Favors no touch");
  for (const title of ["Will CPI rise 2%?", "Bitcoin price range on December 25?",
    "Will there be a recession in 2027?", "Will Satoshi move any Bitcoin by June 30, 2027?"]) {
    const result = contract({...kalshi,title},"kalshi");
    assert.equal(result.kind,"none");
    assert.equal(result.text,undefined);
  }
});

test("sentiment omits expired contracts from the summary and treats X as reported text",()=>{
  const {run} = media({meta:{sources:{sentiment:{updated_at:"2026-12-24T00:00:00Z"}}},
    sentiment:{polymarket:[poly,{...poly,outcome:"Down",end_date:"2000-01-01T00:00:00Z"}],
      kalshi:[kalshi],x:{status:"ok",posts:[{text:"Gold rose 2%"},{text:"Gold may drop 2%"}]}}});
  const html = run("viewSent()");
  assert.equal((html.match(/1 Bullish/g)||[]).length,2);
  assert.equal((html.match(/1 No signal/g)||[]).length,2);
  assert.match(html,/Favors above 78\.49/);
  assert.doesNotMatch(html,/1 Bearish|2000-01-01/);
});
