# Market Terminal

[Open the dashboard](https://ethantane-xin.github.io/market-terminal/) · [View refresh history](https://github.com/ETHANTANE-XIN/market-terminal/actions/workflows/update-data.yml)

Press **/** to search by name, ticker or command. Use the arrow keys and **Enter** to choose a result, or **Esc** to close the list. Try `CHT SPY` for a chart or `SPY` for its options chain. A ticker without a chain in the snapshot, such as `BTC-USD`, opens its chart.

| Command | View |
| --- | --- |
| `TOPNEWS` | Chart, biggest watchlist moves, headlines and economic events |
| `NEWS` | Search headlines and publishers or filter by category. Sources include MarketWatch, CNBC and Investing.com’s general and FX feeds. |
| `MON` | Sort, hide or restore instruments. This browser remembers hidden symbols when local storage is available. |
| `CHT` | Yahoo Finance prices and returns over one month to one year |
| `INOV` | Indices, commodities, crypto, currencies, rates, volatility, stocks and ETFs |
| `SENT` | Polymarket and Kalshi prices and public X posts via unofficial Nitter mirrors |
| `COT` | Weekly CFTC futures positioning by market group |
| `OPT` | Cboe options, initially set to SPY. Try `OPT GLD` for the gold ETF. |
| `CAL` or `ECON` | This week’s Forex Factory events and available PipAtlas results. Filter by date, impact or currency. |

Inspect daily values or estimated gamma exposure (GEX) by strike with a pointer, touch or arrow keys. Bookmark the URL to reopen a view. [`#CHT/SPY/3`](https://ethantane-xin.github.io/market-terminal/#CHT/SPY/3) opens SPY’s three-month chart and [`#OPT/GLD`](https://ethantane-xin.github.io/market-terminal/#OPT/GLD) selects GLD options.

## Data freshness

Select the update time in the header for each source’s status. **Stale** means the snapshot is at least two hours old. Quotes and options are delayed. Times use Singapore time (SGT) when the source supplies a time zone. Otherwise the original publisher time is shown.

Visible tabs check for a newer [published snapshot](https://ethantane-xin.github.io/market-terminal/data.json) every five minutes. The refresh button checks immediately. Only the [Python fetcher](scripts/fetch_data.py) contacts providers. It reuses previous values when available during outages.

A missing calendar result means no value was supplied. PipAtlas is intended for personal, non-commercial use. X mirrors can go offline. Options analytics are estimates. This dashboard is for information only.

## GitHub Pages

Choose **Settings → Pages → Source → GitHub Actions**. Pushes to `main` publish the committed snapshot. The [workflow](.github/workflows/update-data.yml) schedules a refresh at minute 37 of each hour. [GitHub may delay or skip runs](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).

For fresh provider data, open [Publish Market Terminal](https://github.com/ETHANTANE-XIN/market-terminal/actions/workflows/update-data.yml) and select **Run workflow** on `main`. Manual and scheduled runs validate and commit `data.json` before deploying. The previous site stays online if tests or validation fail, or if more than three of six data sections fail.

## Local preview and tests

Run `python -m http.server 8000 --bind 127.0.0.1` in the project directory and open [the preview](http://127.0.0.1:8000/). Press **Ctrl+C** to stop. The offline checks use Python 3.12 and Node.js 22 or newer, with no extra packages.

```powershell
python -m unittest discover -s tests
node --test tests/*.test.js
node tests/validate_snapshot.js
```

Pull the latest changes before editing. Customize instruments and feeds in `scripts/fetch_data.py`. Running `python scripts/fetch_data.py` replaces your local `data.json`.
