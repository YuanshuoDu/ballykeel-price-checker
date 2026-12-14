# Ballykeel Parts Portal

A garage can look up a part, see its own trade price excluding VAT and check stock without phoning Ballykeel Motor Factors. Staff maintain the catalogue and set each garage's price level.

[Live demo](https://ballykeel-price-checker.vercel.app/) · [Test logins](#demo-accounts) · [Reply to Mary](docs/reply-to-mary.md) · [Project note and AI prompts](docs/project-note.md)

## WDI practical task

The [original price checker](https://github.com/YuanshuoDu/ballykeel-price-checker/tree/f8c8b64399b5dcd2b3ca3c2089aaadc51f2d8117) covers CSV uploads, separate garage accounts, price lookup, staff changes to price levels and automated tests. The live demo and the current branch also include later work on spreadsheet recovery, inventory and ordering. The walkthrough below focuses on the price checker.

## Core requirements

| WDI requirement | What the price checker does |
| --- | --- |
| Staff CSV upload | Staff select a parts file, review valid and rejected rows, then explicitly publish the changes. A missing price is reported with its line number. The last valid duplicate part number wins, and parts absent from the file remain listed. |
| Separate trade logins | Each garage signs in to its own account. The server checks its session and role on each request. Garage users cannot open staff pages or view another garage's orders or address book. |
| Part and stock lookup | Search by part number or description to see the signed-in garage's ex-VAT price and whether the part is in stock. The current portal also shows the available quantity. |
| Three price levels | Bronze receives 10% off list, Silver 15% and Gold 20%. Staff can change a garage's level. Its next search uses the new price, even if the garage is already signed in. Prices are calculated in integer cents and rounded to the nearest cent. |
| Automated tests | Vitest checks parsing and price calculations. Playwright exercises the garage and staff flows, including account isolation, permissions, upload review, publication, undo and price-level changes. |

For example, the supplied `BRK-1042` list price is €52.00. The same part appears as €46.80 to Bronze, €44.20 to Silver and €41.60 to Gold, before VAT. [See the demo accounts](#demo-accounts) and [run the checks](#checks).

## Current portal features

The following features describe the current portal. Some, including ordering, XLSX import and upload history, were added after the original practical task.

### Price checker and catalogue

- **Account-specific prices.** Staff assign each garage a Bronze, Silver or Gold level. Searches calculate that account's price from the list price, with 10%, 15% or 20% off. Prices are displayed excluding VAT and rounded to the nearest cent.
- **Search and browse.** Find parts by number or description, use autocomplete and spelling suggestions, and combine category, part type, vehicle make, stock status, sale status and price filters. Sort and page through results, and switch between list and grid views while retaining the active search and filters. Vehicle categories and makes are inferred from descriptions, so they are not verified fitment data.
- **Availability.** The catalogue displays the available unit count and marks out-of-stock items. Staff can create and delete parts, set a counted quantity, record an adjustment with a reason and inspect stock movements.
- **Product images.** Staff can upload, replace or remove JPEG, PNG and WebP photos. Parts without photos use illustrative category artwork.

### Staff uploads and recovery

- **Convert and review files.** Upload CSV, TSV or a single-sheet XLSX file. The portal detects common text encodings and separators, matches familiar column names and lets staff map unfamiliar headings. Each upload is limited to 128 KB, 500 data rows and 32 columns.
- **Check before publishing.** The preview compares existing and proposed descriptions, prices and stock. It highlights duplicate part numbers, zero prices, price changes of at least 50% and stock dropping to zero. Invalid rows are skipped with line numbers and can be downloaded as an error report. A preview is tied to its creator, expires after 15 minutes and can be applied once. A change to the catalogue or stock requires a fresh preview.
- **Recover a mistake.** Staff can cancel a preview or undo the latest eligible upload. Upload history records the last 10 publications. If stock has moved since an upload, staff can preview eligible corrections that retain subsequent stock movements and existing order records. Some later changes close full undo or exclude parts from automatic correction.

### Accounts, ordering and administration

- **Garage accounts.** Customers can request an account for staff approval, manage their password, generate a recovery code and maintain an address book. Staff can approve, reject, suspend or restore accounts. Staff and garage routes check the signed-in role, and garages can only access their own orders and addresses.
- **Cart and checkout.** Garages choose quantities, update their cart, review tier and part discounts, apply an eligible coupon and see VAT and the total before placing an order. Stock is checked at checkout. Collection and delivery are supported, and delivery addresses are saved with the order.
- **Orders and offers.** Staff can manage order status, print an A4 order summary, configure scheduled part discounts and manage coupons. Eligible cancellations restore stock and coupon eligibility. Checkout is a demonstration and does not take payment or send goods.

### Responsive and mobile design

- **Screen layouts.** Catalogue, inventory, cart and order pages adapt to desktop and narrow screens. With JavaScript enabled on mobile, search filters collapse behind **Filters and sorting**. The list and grid views retain the active search, filters and page when switching.
- **Touch and feedback.** Quantity controls and add-to-cart actions work on small screens. With JavaScript enabled, a confirmed add updates the cart count and available quantity in place. Uploads can be selected with a file picker or dropped into the upload area.
- **Keyboard and motion.** Search suggestions support keyboard navigation. Collapsed mobile filters are kept out of the tab order. Focus indicators and status messages remain available, and animations respect the device's reduced-motion preference.
- **Progressive enhancement.** Search, filters, upload and basic cart actions use ordinary forms when JavaScript is unavailable. Playwright covers narrow viewports, mobile cart and inventory flows, reduced motion and selected JavaScript-disabled paths.

The live site is a shared fictional demonstration. Public test credentials allow visitors to switch accounts, so use sample data only. Business verification, payment processing, physical fulfilment and production authentication are outside this demo. See the [portal guide](docs/portal-guide.md) for workflows, storage limits and implementation details.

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
| Mobile layout, keyboard access and reduced motion | [Catalogue styles](public/catalogue.css) and [search controls](public/search.js) | [Catalogue](tests/e2e/catalogue.e2e.ts), [staff inventory](tests/e2e/inventory.e2e.ts) and [interaction](tests/e2e/motion.e2e.ts) |

## Further reading

The [portal guide](docs/portal-guide.md) covers the extended workflows, [upload recovery](docs/portal-guide.md#recover-from-a-wrong-upload), [architecture](docs/portal-guide.md#architecture) and [hosting](docs/portal-guide.md#hosted-demo-on-vercel). The hosted demo uses the same TypeScript routes with a SQLite snapshot on Vercel. It is intended for fictional accounts and sample parts.
