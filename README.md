# Market Terminal

[Open Market Terminal](https://ethantane-xin.github.io/market-terminal/) · [View deployment and refresh runs](https://github.com/ETHANTANE-XIN/market-terminal/actions/workflows/update-data.yml)

A static market dashboard with delayed quotes, headlines, charts and an economic calendar. Choose a tab or type a command and press Enter. Use a ticker such as `BTC-USD` to open a chart. Tickers with options data, such as `SPY`, open their options chain.

| Command | View |
| --- | --- |
| `TOPNEWS` | Leading stories, market snapshot and biggest watchlist moves |
| `NEWS` | Headlines from MarketWatch, CNBC, Investing.com and FXStreet |
| `MON` | Watchlist with mini charts. Edits last until you reload the page. |
| `CHT` | Price history and returns for the selected range |
| `INOV` | Indices, commodities, crypto, foreign exchange, rates and volatility |
| `SENT` | Polymarket, Kalshi and public X posts via unofficial Nitter RSS mirrors |
| `COT` | Weekly CFTC futures positioning |
| `OPT` | Cboe options data, defaulting to SPY. GLD is the gold proxy. |
| `CAL` or `ECON` | Forex Factory events in Singapore time with available PipAtlas results |

## Publishing and updates

[Publish Market Terminal](.github/workflows/update-data.yml) handles both deployment and refreshes. This repository uses **Settings → Pages → Build and deployment → Source → GitHub Actions**.

- A push to `main` publishes the committed snapshot immediately, even if data providers are down.
- At minute 7 of each hour, GitHub Actions runs [the Python fetcher](scripts/fetch_data.py), saves the updated `data.json` to `main` and deploys the site in the same workflow. Scheduled runs can be delayed.
- To refresh on demand, open [Actions → Publish Market Terminal](https://github.com/ETHANTANE-XIN/market-terminal/actions/workflows/update-data.yml), select **Run workflow**, choose `main` and run it. Reload the site when the deploy job finishes.
- Only `index.html`, `styles.css`, `app.js` and `data.json` go into the Pages deployment. The code and data in this repository are public.

The workflow uses the built-in GitHub token. [GitHub does not start a Pages build for a commit pushed by that token](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site#troubleshooting-publishing-from-a-branch), so the deploy job publishes the files directly. The build job needs permission to push data updates to `main`. The deploy job has the [permissions required by Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages#deploying-github-pages-artifacts).

## Data freshness

Check the update time in the header and the source statuses at the bottom of the page. The header shows when the snapshot was generated. Individual quotes, reports and chains have their own timestamps. The page loads the latest snapshot when you open or reload it.

If a feed is unavailable, the fetcher reuses previously saved data where possible. The workflow keeps the last deployment online if more than three of the six sections fail or the snapshot fails validation. Look at `meta.sources` in [the live snapshot](https://ethantane-xin.github.io/market-terminal/data.json) or the latest workflow log for details. If scheduled runs stop after a long period without repository activity, check whether the workflow needs to be enabled again in Actions.

Quotes from Yahoo Finance and options from Cboe are delayed. Dealer gamma exposure and unusual-volume signals are estimates. CFTC positioning is reported weekly. Blank calendar results mean the value has yet to be released or supplied. The PipAtlas feed is intended for personal, non-commercial use. Unofficial X mirrors may be unavailable. This dashboard is for information only and provides no financial advice.

## Local preview and edits

Run these commands in the project directory with Python 3.12 or newer. No packages or API keys are required.

```powershell
python -m http.server 8000 --bind 127.0.0.1
```

Visit [the local preview](http://127.0.0.1:8000/). Opening `index.html` directly can block the browser from loading `data.json`. Press Ctrl+C to stop the server.

To refresh the local copy of the data, run `python scripts/fetch_data.py`. This replaces your local `data.json`. To customize the feeds or symbols, edit the lists in that script. To adjust the schedule, change the UTC cron expression in the workflow.

Before editing, run `git pull --ff-only` to receive hourly updates. If the bot pushes while you work, commit your changes, then run `git pull --rebase` before pushing to `main`.
