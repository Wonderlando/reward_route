# Reward Route

Compare US personal American Express Platinum and Chase Sapphire Reserve cards for direct flights, direct hotels, dining and ordinary purchases. Open Advisor for an estimated dollar value, points, available travel credit, the alternative card and the underlying issuer terms. The local question feature retrieves supported rules and uses the same calculator.

## Run

With Node 24 or later, run `npm ci`, then `npm test`, `npm run build` or `npm run dev`. The production site is in `docs/`. It uses relative URLs and hash navigation. GitHub Pages can serve the main branch’s docs folder. For a local demo, open `docs/index.html` directly.

## Try the sample

1. Use **Demo wallet** and compare a $400 direct flight. With each point valued at one cent and $30 of confirmed Chase travel credit remaining, Chase returns $44.80 and Amex returns $20.
2. Open **Import**, review the sample statement and apply its posted credit. Compare again. Amex returns $20 and Chase returns $16.
3. Review the same sample again to see the duplicate. Switch to **My wallet** to try personal balances. Wallet data and statement parsing stay in the browser. Backups contain sensitive wallet information and should be stored privately.

The rule catalog, estimator, statement importer, wallet schema and local question tools originated in [the Lovable project](https://lovable.dev/projects/6985281d-75c8-454b-87bf-c246a8b0ab22), commit `75314cf`. The responsive UI, portable build and release workflow are maintained here. The advisor is deterministic and works offline. Terms were checked November 30, 2026. Estimates assume payment in full and exclude portal bonuses, other statement credits, interest, fees and new-card offers. The Chase benefit-year cutoff is approximated from the confirmed anniversary date; check the issuer statement near a reset.
