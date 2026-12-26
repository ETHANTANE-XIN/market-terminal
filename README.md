# Market Terminal

[Open the dashboard](https://ethantane-xin.github.io/market-terminal/) · [View refresh history](https://github.com/ETHANTANE-XIN/market-terminal/actions/workflows/update-data.yml)

The terminal opens with the latest [published snapshot](https://ethantane-xin.github.io/market-terminal/data.json). Your browser then connects directly to market and news providers. No API keys or paid server are needed.

To see incoming prices, open the [BTC-USD live chart](https://ethantane-xin.github.io/market-terminal/#CHT/BTC-USD/0). The **Live** view builds up to 15 minutes of prices from this tab, keeping one observation per second when available. Reloading the page clears this history.

## Using the terminal

Press **/** to search by name, ticker or command. Use the arrow keys and **Enter** to choose a result, or **Esc** to close the list. Try `CHT SPY` for a chart or `SPY` for its options chain. A ticker without a chain in the snapshot, such as `BTC-USD`, opens its chart.

| Command | View |
| --- | --- |
| `TOPNEWS` | Chart, biggest watchlist moves, headlines and economic events |
| `NEWS` | Search headlines and publishers or filter by category. Sources include MarketWatch, CNBC and Investing.com’s general and FX feeds. |
| `MON` | Sort, hide or restore instruments. This browser remembers hidden symbols when local storage is available. |
| `CHT` | Live observations or daily Yahoo Finance prices and returns over one month to one year |
| `INOV` | Indices, commodities, crypto, currencies, rates, volatility, stocks and ETFs |
| `SENT` | Polymarket and Kalshi prices and public X posts via unofficial Nitter mirrors |
| `COT` | Weekly CFTC futures positioning by market group |
| `OPT` | Cboe options, initially set to SPY. Try `OPT GLD` for the gold ETF. |
| `CAL` or `ECON` | This week’s Forex Factory events and available PipAtlas results. Filter by date, impact or currency. |

Inspect daily values or estimated gamma exposure (GEX) by strike with a pointer, touch or arrow keys. Bookmark the URL to reopen a view. [`#CHT/SPY/3`](https://ethantane-xin.github.io/market-terminal/#CHT/SPY/3) opens SPY’s three-month chart and [`#OPT/GLD`](https://ethantane-xin.github.io/market-terminal/#OPT/GLD) selects GLD options.

## How fresh is the data?

Select the status in the header or footer to inspect connections and source timestamps. The **Direct browser updates** switch is on by default. Turn it off to stop direct requests while keeping snapshot checks. The browser remembers this choice when local storage is available. Direct feeds automatically pause when the tab is hidden or offline and resume when visible and online.

| Feed | What happens in a visible tab |
| --- | --- |
| BTC-USD and ETH-USD | [Coinbase trades](https://docs.cdp.coinbase.com/exchange/websocket-feed/channels) take priority. Changes use Coinbase’s 24-hour opening price. If the socket disconnects, the browser tries HTTPS every 15 seconds while reconnecting. |
| All watchlist quotes | The browser subscribes to Yahoo Finance, which also provides a fallback for crypto. This unofficial stream can stop or omit symbols. [Exchange delays vary](https://help.yahoo.com/kb/SLN2310.html). |
| Headlines | [Direct updates](updates.js) check CNBC and MarketWatch every two minutes. Investing.com headlines come from the snapshot. |
| Economic releases | The browser checks PipAtlas for missing results every minute for up to 30 minutes after a scheduled release. A dash means no value is available. Publication can take longer. |
| Published snapshot | The browser checks `version.json` every minute and downloads `data.json` when a newer snapshot is available. Use the refresh button to check immediately. |

A green dot marks an active feed’s quote whose **provider timestamp** is within the last 90 seconds. A connected feed can still carry delayed prices, and closed markets can show the last session’s quote. The snapshot time records when the fetcher ran. Individual sections can be older. Times use Singapore time (SGT) when the source supplies a time zone. Otherwise the original publisher time is shown.

Browser updates stay in the tab. GitHub receives no stream of trades from your browser. If a feed fails, the terminal keeps the last available data. X mirrors can go offline. Options quotes may be delayed and analytics are estimates.

This dashboard is for personal reference only. Respect [Yahoo’s restrictions on redistribution](https://help.yahoo.com/kb/SLN2310.html) and [PipAtlas’s personal, non-commercial use terms](https://pipatlas.com/api-docs).

## Publishing on GitHub Pages

Choose **Settings → Pages → Source → GitHub Actions**. Push to `main` to publish code changes. For a full data refresh, open [Publish Market Terminal](https://github.com/ETHANTANE-XIN/market-terminal/actions/workflows/update-data.yml) and select **Run workflow** on `main`. The dashboard’s refresh button only checks for available updates.

The [workflow](.github/workflows/update-data.yml) runs only in a public repository on a [free standard GitHub-hosted runner](https://docs.github.com/en/billing/concepts/product-billing/github-actions). It requests a run every five minutes, the shortest [GitHub Actions schedule](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule). GitHub may delay or skip runs.

Every run downloads and validates this site’s published `data.json` and uses the newer of the published and committed copies. If the download or validation fails, deployment stops. Scheduled runs call [the Python fetcher](scripts/fetch_data.py) with `--scheduled` to refresh sections as they come due.

| Section | When the fetcher requests it |
| --- | --- |
| Quotes and daily chart history | Every scheduled run |
| News and calendar | Every 10 minutes |
| Sentiment | Every 20 minutes |
| Options | Every 15 minutes on weekdays from 13:00 to 22:00 UTC, otherwise every three hours |
| Weekly CFTC positioning | Every six hours |

Successful runs publish the validated snapshot to Pages. The workflow saves a copy of `data.json` in Git roughly once a day and on manual refreshes, so the repository copy can be older than the website. Failed sections reuse earlier values when available. The previous deployment stays online if tests fail, all attempted sections fail, or more than three sections fail.

## Local preview and tests

Run `python -m http.server 8000 --bind 127.0.0.1` in the project directory and open [the preview](http://127.0.0.1:8000/). Press **Ctrl+C** to stop. Pages generates `version.json` during deployment. If the local server lacks that file, the browser falls back to checking `data.json` directly.

Run the offline checks with Python 3.12 and Node.js 22 or newer. They need no extra packages.

```powershell
python -m unittest discover -s tests
node --test tests/*.test.js
node tests/validate_snapshot.js
```

Pull the latest changes before editing. Customize instruments and feeds in `scripts/fetch_data.py`. Run `python scripts/fetch_data.py` for a full refresh or `python scripts/fetch_data.py --scheduled` to reuse recent sections. Both commands contact providers and replace your local `data.json` on success.
