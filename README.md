# Ballykeel Parts Portal

A trade price checker for a fictional motor factors in Munster. Garages sign in to look up their ex-VAT prices and stock availability. Staff can update the catalogue and change trade price levels.

## Run locally

Use Node.js 22.22 or 24 LTS. No Cloudflare account is required to run the app locally.

```sh
npm ci
npm run db:local
npm run dev
```

Open [http://localhost:8787](http://localhost:8787). Wrangler runs a local D1 database and keeps changes between restarts.

### Demo accounts

All four fictional accounts use the password `BallykeelDemo2026!`. Use them with sample data only.

| Account | Email | Access |
| --- | --- | --- |
| Ballykeel Staff | `staff@ballykeel.example` | Catalogue and price level management |
| Harbour Motors | `harbour@demo.example` | Bronze · 10% off |
| Lee Auto Repairs | `lee@demo.example` | Silver · 15% off |
| Oak Bodyworks | `oak@demo.example` | Gold · 20% off |

### Quick walkthrough

1. Sign in as Harbour Motors and search for `BRK-1042`. It starts at **€46.80 ex VAT**. Search for `wiper` to see an out-of-stock line.
2. Sign in as Ballykeel Staff. Preview [friday-update.csv](examples/friday-update.csv). It updates a brake pad, adds a bulb and flags the row with a missing exhaust clamp price.
3. Confirm the import. Harbour Motors now sees **€52.20** for `BRK-1042`. Undo the import to restore **€46.80** and remove the bulb.
4. Change Harbour Motors to Gold. The garage sees **€41.60** on its next search, including when it already has a session. Set the tier back to Bronze after the walkthrough.

[parts.csv](examples/parts.csv) contains the brief's example data, including the duplicate brake pad and the invalid exhaust clamp row.

## Catalogue rules

- Supply a UTF-8 CSV with the columns `part_number,description,list_price,stock`. Prices use euros with a decimal point and up to two decimal places. Stock must be a non-negative whole number.
- Valid rows can be imported even when some rows fail. An invalid structure or an upload over 128 KB or 500 data rows should be corrected and uploaded again.
- Part numbers are case-insensitive. The last valid occurrence in a file wins. Parts missing from the file stay as they are.
- A preview belongs to the staff member who created it, expires after 15 minutes and is usable once. An intervening import or undo invalidates earlier previews.
- Each confirmed import commits together and replaces the previous undo snapshot. Undo restores the latest import only.

## Architecture

```mermaid
flowchart LR
  Browser["Browser and HTML forms"] --> Worker["TypeScript Worker"]
  Worker --> Auth["Session and role checks"]
  Worker --> Staff["Catalogue import and tier changes"]
  Worker --> Trade["Search and pricing"]
  Auth --> DB[("D1 / SQLite")]
  Staff --> DB
  Trade --> DB
```

- [Routes and forms](src/index.ts) render HTML on the server. No client-side runtime or public pricing API is required.
- [Authentication](src/auth.ts) uses salted password hashes and an expiring session cookie backed by a database record. Signed-in writes check the origin and a CSRF token. Browser responses containing account data use `Cache-Control: private, no-store`.
- [Catalogue](src/catalogue.ts) separates parsing from publishing. The import, previous-value snapshot and revision change run together in a D1 transaction. Trade searches use the account associated with the session. [Pricing](src/pricing.ts) uses integer cents and rounds the discounted price to the nearest cent, with half cents rounded up.

## Checks

```sh
npm run typecheck
npm test
npm run build
npx playwright install --only-shell chromium
npm run test:e2e
```

Vitest covers price calculations and CSV parsing. Playwright launches a local Worker with a fresh D1 database and tests the staff and garage flows across the browser and database. On Linux, add `--with-deps` when installing the browser if system libraries are missing.

## Host the demo on Cloudflare

After signing in with `npx wrangler login`, create a D1 database with `npx wrangler d1 create ballykeel-price-checker`. Copy the database ID into a local copy of `wrangler.jsonc` named `wrangler.deploy.local.jsonc`, then run:

```sh
npx wrangler d1 migrations apply DB --remote --config wrangler.deploy.local.jsonc
npx wrangler deploy --config wrangler.deploy.local.jsonc
```

This deploys the fictional accounts and sample catalogue. Keep real customer records out of this deployment. Before a production pilot, replace the demo sign-in with managed authentication, provision individual accounts, and add durable change history and monitoring.

[Reply to Mary](docs/reply-to-mary.md) · [Project note](docs/project-note.md)
