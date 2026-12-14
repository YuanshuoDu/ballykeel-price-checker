# Ballykeel Parts Portal

A garage can look up a part, see its own trade price excluding VAT and check stock without phoning Ballykeel Motor Factors. Staff maintain the catalogue and set each garage's price level.

[Live demo](https://ballykeel-price-checker.vercel.app/) · [Test logins](#demo-accounts) · [Reply to Mary](docs/reply-to-mary.md) · [Project note and AI prompts](docs/project-note.md)

## WDI practical task

The [original price checker](https://github.com/YuanshuoDu/ballykeel-price-checker/tree/f8c8b64399b5dcd2b3ca3c2089aaadc51f2d8117) covers CSV uploads, separate garage accounts, price lookup, staff changes to price levels and automated tests. The live demo and the current branch also include later work on spreadsheet recovery, inventory and ordering. The walkthrough below focuses on the price checker.

### Demo accounts

All four accounts use `BallykeelDemo2026!`. These are public, shared logins. Use fictional data only. The prices below are for **BRK-1042** on a fresh catalogue, with a list price of €52.00 and 22 units available.

| Account | Sign-in email | Price level | Price ex VAT |
| --- | --- | --- | ---: |
| Ballykeel Staff | `staff@ballykeel.example` | Manages catalogue and price levels | - |
| Harbour Motors | `harbour@demo.example` | Bronze (10% off) | €46.80 |
| Lee Auto Repairs | `lee@demo.example` | Silver (15% off) | €44.20 |
| Oak Bodyworks | `oak@demo.example` | Gold (20% off) | €41.60 |

### Quick walkthrough

1. **Look up a price.** Sign in as Harbour Motors. Search for `BRK-1042` or `focus brake` to see €46.80 ex VAT. Search for `WPR-2400` to check an out-of-stock item.
2. **Check a file without publishing.** In a separate browser profile, sign in as staff. Choose **Download sample CSV** and then **Preview upload**. The [Friday file](examples/friday-update.csv) changes the brake pads, adds a bulb and flags the missing price on line 4. The garage still sees the original price. Use **Cancel upload** to leave the shared demo unchanged.
3. **Try the supplied duplicate.** In [parts.csv](examples/parts.csv), the last valid brake pad row sets the list price to €52.00. The exhaust clamp has no price and is skipped. Parts omitted from the file stay in the catalogue.

### Run locally

Use Node.js 24 and npm. From the project root, run the following commands. No cloud account or credentials are needed.

```sh
npm ci
npm run db:local
npm run dev
```

Open [http://localhost:8787](http://localhost:8787). Wrangler applies migrations to a local D1 database. Changes persist across restarts. Use separate browser profiles for staff and garage sessions.

For a reproducible check, try these changes on a fresh **local** database.

- **Publish and undo.** Preview the Friday file, review the skipped row, tick the confirmation box and choose **Apply catalogue**. Harbour Motors now sees €52.20 and 15 units on its next search. Open **Upload history**, select the file, choose **Undo last upload** and **Confirm undo**. The price returns to €46.80 and the new bulb disappears.
- **Change a price level.** On the staff dashboard, select Gold for Harbour Motors and choose **Save level**. Search again as Harbour Motors. The price becomes €41.60 without signing in again. Set the account back to Bronze.

## Checks

```sh
npm run typecheck
npm test
npm run build
npx playwright install --only-shell chromium
npm run test:e2e
```

Playwright starts its own local Worker and database. On Linux, add `--with-deps` to the browser installation command if system libraries are missing. [GitHub Actions](https://github.com/YuanshuoDu/ballykeel-price-checker/actions/workflows/verify.yml) runs the same checks.

| What to inspect | Implementation | Tests |
| --- | --- | --- |
| Valid rows, duplicates and incorrect line numbers | [Catalogue](src/catalogue.ts) | [CSV cases](tests/catalogue.test.ts) |
| Account isolation and staff permissions | [Request handling](src/index.ts) | [Browser checks](tests/e2e/price-checker.e2e.ts) |
| Trade price calculation in integer cents | [Pricing](src/pricing.ts) | [Price levels and rounding](tests/pricing.test.ts) |
| Recovering an upload after stock has moved | [Upload history](src/upload-history.ts) | [Recovery](tests/upload-history.test.ts) and [orders](tests/commerce.test.ts) |

## Further reading

The [portal guide](docs/portal-guide.md) covers the extended workflows, [upload recovery](docs/portal-guide.md#recover-from-a-wrong-upload), [architecture](docs/portal-guide.md#architecture) and [hosting](docs/portal-guide.md#hosted-demo-on-vercel). The hosted demo uses the same TypeScript routes with a SQLite snapshot on Vercel. It is intended for fictional accounts and sample parts.
