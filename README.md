# Card Compass

Compare US personal American Express Platinum and Chase Sapphire Reserve cards for flights and hotels (booked direct, through American Express Travel, through Chase Travel or through another agency), dining and ordinary purchases. Ask the Advisor for an estimated dollar value, points, available travel credit, the alternative card and the underlying issuer terms. Every recommendation comes from the local calculator, and the chat shows its numbers under the model's answer.

## Run

With Node 24 or later, run `npm ci`, then `npm test`, `npm run build` or `npm run dev`. After a build, run `npm start` and open `http://127.0.0.1:8000` to connect the advisor. The local server forwards API requests to the selected provider and holds no saved keys. Configuration tests the connection before enabling the key. The production site is in `docs/`. It uses relative URLs and hash navigation. GitHub Pages can serve the main branch’s docs folder. For a local demo, open `docs/index.html` directly.

## Try the sample

Choose **Try the demo wallet** to explore Maya Chen’s synthetic year-to-date statements. The same date produces the same starting wallet. Use **Wallet → Backup and reset → Reset demo wallet** to replay the demo.

| Try this | Expected on a fresh demo |
| --- | --- |
| Compare a $400 direct flight at 1¢ per point | Chase returns $44.80 including $30 travel credit. Amex returns $20. |
| In Configuration, try the sample statement and save its three transactions | Only the $30 issuer reimbursement changes Credits. Chase now has $0 of travel credit and the $400 flight favors Amex. |
| Import the sample again | Three duplicates and zero new transactions. |
| Inspect a lululemon purchase cycle after February 20 | Four entries trace the purchase, $75 benefit, merchandise return, and issuer reversal. Net benefit usage for that cycle is $0. |
| Look up Paper Trail Books | The purchase is recorded. Points are unknown. |

Wallets are kept in this browser's storage, which holds about 5 MB. If a save would exceed it, the app refuses the save and says so; export a backup (up to 10 MB restores) before clearing data.

Personal imports use the same reconciliation. Known issuer benefit descriptions are matched by card, sign, and posting period. A manual balance includes transactions through its confirmation date. For anniversary or account-specific benefits, the period must be set before the app can calculate the remaining balance. A partial statement provides a partial spending history.

The rule catalog, estimator, statement importer, wallet schema and local question tools originated in [the Lovable project](https://lovable.dev/projects/6985281d-75c8-454b-87bf-c246a8b0ab22), commit `75314cf`. The responsive UI, portable build and release workflow are maintained here. Chat requires a configured model provider: your questions, wallet balances and any transactions the advisor looks up are sent to that provider. Statement matching and the rewards calculator run locally. Terms were checked December 4, 2026. Estimates assume payment in full and exclude other statement credits, interest, fees, cash-advance treatment and new-card offers. The Chase benefit-year cutoff is approximated from the confirmed anniversary date; check the issuer statement near a reset.

## Statement ingestion

In Configuration, set a session API key and upload one or more year-to-date activity CSVs. A local check rejects unrelated ledgers and ambiguous files. For candidate statements one request to the provider verifies the document type and maps columns using headers, card-format indicators and the card hint. An uncertain classification or an invalid response blocks that file. The local parser also checks mapped row values before offering to save. For unusual exports, select the card before uploading. Review the mapped fields, amount convention and sample transactions before saving. Standard issuer exports also work offline. If the provider is unreachable, rate-limited or temporarily unavailable, the same issuer verification runs locally. Unfamiliar formats still require provider verification.

Statements and the advisor’s `search_transactions` tool read the same saved history. Missing points remain unknown. Reimporting an overlapping file fills previously missing points, categories or applied credits without adding the same transactions again.
