# Ballykeel Parts Portal

A trade portal for a fictional motor factors in Munster. Garages browse parts, compare prices and stock, order multiple units and choose collection or delivery. Staff manage accounts, stock, photos, discounts, coupons and orders.

[Open the live demo](https://ballykeel-price-checker.vercel.app/) · [Demo accounts](#demo-accounts) · [Reply to Mary](docs/reply-to-mary.md) · [Project note](docs/project-note.md)

## Run locally

Use Node.js 24 LTS and npm. The local app works without cloud credentials.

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
| Ballykeel Staff | `staff@ballykeel.example` | Account approval, catalogue, inventory, pricing, coupons and orders |
| Harbour Motors | `harbour@demo.example` | Bronze · 10% off |
| Lee Auto Repairs | `lee@demo.example` | Silver · 15% off |
| Oak Bodyworks | `oak@demo.example` | Gold · 20% off |

### Quick walkthrough

Open two separate browser profiles, or use one regular window and one private window. The walkthrough uses the initial sample data. Changes made to the hosted demo are shared with other visitors.

1. Sign in as Harbour Motors. Try `brk1042` or `focus brake` to find **BRK-1042** at **€46.80 ex VAT**. Search for `wiper 24` to see an unavailable part. Select **In stock only** and search again to exclude it.
2. Sign in as Ballykeel Staff in the other window. Choose **Download sample CSV** and preview the downloaded [friday-update.csv](examples/friday-update.csv). The brake pads change from €52 to €58 list price and from 22 to 15 in stock. A bulb is new and the exhaust clamp is missing a price.
3. Check the skipped row, tick the review box and choose **Apply catalogue**. Harbour Motors now sees **€52.20** for `BRK-1042` on its next search. Previewing the same file again shows **No changes to apply**. From the dashboard, open **Upload history**, check the published changes and choose **Undo last upload** then **Confirm undo** to restore **€46.80** and remove the bulb.
4. Change Harbour Motors to Gold. The garage sees **€41.60** on its next search, including when it already has a session. Set the tier back to Bronze after the walkthrough.

[parts.csv](examples/parts.csv) contains the brief's example data, including the duplicate brake pad and the invalid exhaust clamp row.

## Request and manage an account

Use two separate browser profiles so the garage and staff have independent sessions. Use fictional test data only. The sample staff login can see registered names, addresses and orders. There is no email delivery or automatic verification of the business.

1. Choose **Request trade account** on the sign-in page. Supply a garage name, a test email such as `riverside@demo.example` and a unique password of 12 to 128 characters. Requests stay pending until approved. The same confirmation appears for an email already in use.
2. As staff, open **Accounts**. Find the garage by email, check the request and choose **Approve**. The account starts at Bronze. **Reject** removes a pending application and allows another request. **Suspend** ends access and all sessions. **Restore** enables a new sign-in.
3. Sign in as the garage. Use **My account** to change the password, end other sessions or generate a one-time recovery code. Save the code privately when it appears. Choose **Forgot password?** on the sign-in page to use it. It expires after 90 days and is replaced when you generate another code. A password change, reset or suspension invalidates the code and ends all sessions.
4. The four shared demo accounts keep their fixed passwords. They cannot be suspended or receive recovery codes. Use a new garage to test the full lifecycle.

## Browse the catalogue and order multiple units

- Switch between **List** and **Grid** next to the result count. The current filters, sort and page travel with the link. The browser remembers the layout for the session, including after a visit to the cart. Open the [grid demo](https://ballykeel-price-checker.vercel.app/trade?view=grid) when signed in as a garage.
- Enter a quantity or use **−** and **+**, then choose **Add to cart**. The quantity is the number of additional units. With 6 units in stock and 2 already in your cart you can add up to 4. Each cart line is capped at 99. Without JavaScript, the native number field and server checks still work.
- Select **On sale only** to show currently discounted parts. A sale badge and crossed-out trade price show the change. Price filters and sorting use the final unit price before any order coupon.

### Interaction and accessibility

- **Add to cart** updates the part badge, remaining quantity limit and navigation count in place after the server confirms the save. Click the part's cart badge to open the cart. Different parts save in sequence. A second submission for the same part is blocked while its request is pending.
- If the part description, trade level or displayed price changed while the page was open, refresh the catalogue and check the new details before adding the part.
- If an update cannot be confirmed, check the cart or refresh the catalogue. The browser never retries a write automatically. The ordinary form submission and redirect still work without JavaScript.
- The list and grid links keep the layout switch in place when possible and load current stock and photos from the server. A short-lived tab entry stores scroll coordinates and a navigation hint. It contains no customer details, cart contents or tokens.
- Edit quantities to compare the **Unsaved preview** with the saved cart discounts. Review remains disabled until changes are saved or reverted. Mobile filters stay out of the keyboard tab order when collapsed.
- With JavaScript enabled, choose **Update all** to save several quantity changes together. If any edited line has changed in another tab or exceeds the available stock, none of the edits are saved. Without JavaScript, edit and save one line at a time.
- Editing an address from the cart returns you to the cart with the updated address selected. If your chosen address is no longer available, select another one before reviewing delivery.
- The interface respects the device's reduced motion preference. Confirmation text, focus indicators, stock counts and validation messages are available without animation.

## Product photos and discounts

1. As staff, open **Inventory**, find a part, select **Manage stock** and then **Manage photo**. Choose a still JPEG, PNG or WebP file for the part. Preview and upload it, or replace or remove an existing photo. Garages see the new image on their next page load. Without a photo, the catalogue uses an original part-type illustration. Illustrations are examples and cannot establish fitment.
2. With JavaScript enabled, the browser can resize photos up to 12 MiB before upload. The server limits each saved image to 128 KiB and 1024 pixels per side. The demo has 2 MiB of shared photo storage. Use only sample product photos, with no personal information or private metadata.
3. Open **Discounts**, search for `BAT-0096`, select the part and enter 20. Preview the three trade tiers and choose **Save discount**. A Bronze garage sees the €124.20 trade price reduced to **€99.36 ex VAT**. Pause or resume the discount from the same page. A new database starts without any part discounts.
4. Each part can have one percentage discount from 1 to 95. Optional start and end dates are inclusive in UTC. With no dates the sale applies until paused. Saving changes to a paused discount keeps it paused. An expired or changed discount requires a new order review.

## Trade prices, coupons and fulfilment

1. As Harbour Motors on a fresh catalogue, find `FLT-0310`, enter 2 and choose **Add to cart**. The list subtotal is €19.90. A Bronze garage pays €8.96 per filter after rounding, or **€17.92 ex VAT** for two. A saved cart holds up to 100 different parts.
2. Compare the savings under **Coupons**. Choose **Use coupon** or enter `SAVE10`. The extra 10% saves €1.79, leaving **€16.13 ex VAT**. VAT is **€3.71** and the total is **€19.84 incl. VAT**. Alternatively, `GARAGE5` takes €5 off an eligible subtotal of €40 or more. The portal checks minimum spend after tier and part discounts, before VAT. One coupon applies per order and a garage can redeem each code once.
3. Keep **Collection** or choose **Delivery**. **Add address** returns to the cart with the new destination selected. Under **My account → Address book**, add, edit or remove up to 20 addresses and choose a default. Only use fictional details on the shared demo. Staff see the delivery address on the submitted order. Later address book changes leave the receipt intact.
4. Choose **Review order**, check the savings and destination and then **Place order**. The latest review is valid for up to 15 minutes. Changes to items, stock, price level, prices, coupon eligibility or delivery address require another review. This demo charges no delivery fee, processes no payment and sends no goods.
5. In **Orders**, staff open a submitted order. For collection, select **Mark ready** and then **Mark collected** at handover. For delivery, select **Mark dispatched** and then **Mark delivered**. Garages can cancel a submitted order. Staff can also cancel a ready collection. Cancellation restores stock and coupon eligibility exactly once, subject to the coupon's current terms.

6. In the staff order list or order details, choose **Print order** to preview a single order. Select **Print order** on the preview to open the browser print dialog and choose a printer or Save as PDF. The A4 layout includes the delivery or collection details, prices, discounts and recorded totals. It is a demo order summary, not a VAT invoice.

The demo assumes domestic Irish sales of [motor vehicle parts](https://www.revenue.ie/en/vat/vat-rates/search-vat-rates/P/parts-motor-vehicles.aspx) at the [standard VAT rate](https://www.revenue.ie/en/vat/vat-rates/search-vat-rates/current-vat-rates.aspx) of 23%. VAT is rounded once to the nearest cent on the net order total, with half cents rounded up. Editing a valid cart previews the new figures. Select **Update** for one changed quantity or **Update all** for several. The server verifies all prices when you review and submit. Orders retain their original tax rate and amount. Older orders without VAT records show their original ex-VAT totals only.

Under **Coupons**, staff can create percentage and fixed euro discounts, set a minimum spend, an optional inclusive expiry date in UTC and an overall redemption limit. Staff can pause and enable codes and check usage. Applying a code to a cart does not reserve a redemption.

## Manage stock

- In **Inventory → Catalogue stock**, combine a part number or description with **Category** and **Part type**. Selecting **Brake pads** also selects **Brakes**. The inventory and trade catalogue use the same classification rules.
- Select a stock card to narrow the results. The four counts reflect the current search and classification. **Low stock** includes parts with 1 to 5 units. These also count as **In stock**. Choose **All parts** to remove only the stock restriction, or **Clear filters** to start over. Use **Sort by** or the price and stock headings to change the order.
- Choose **Add part** and enter a unique part number, description, list price ex VAT, starting stock and reason. A saved part is searchable immediately. The same validation rules apply to individual entries and CSV rows.
- To retire a part, choose **Delete**, check the part details, provide a reason and confirm deletion. This removes its photo, discount and cart entries and expires affected order reviews. Open orders block deletion. Order snapshots and inventory history are retained. For temporary unavailability, set stock to zero.
- Select **Manage stock**. Use **Set quantity** for a physical count or **Adjust by** for a signed change, such as `+5` for a restock or `-1` for a damaged part. Enter a reason and save. Check the latest details if the description, price or stock history changed. A subsequent cancellation can restore the same quantity while making the original adjustment stale.
- **Stock history** shows the previous and new quantities, the change, time and source. Manual changes include the staff name and reason. Order changes link back to the order. The history starts when the inventory migration is installed.
- Refresh the garage catalogue to see the new count under **Availability**. A cart does not reserve stock. Placing an order deducts the units, so a second garage cannot buy the same last unit. The portal rechecks stock even if a customer still has an older page open.

## Find a part

The demo has 40 fictional parts in eight categories and 29 part types. **Browse parts** shows totals across the whole catalogue. A category or type link starts a fresh search. Choose **Filters** to see seven parts, then **Oil filters** to narrow the list to two. The other filter types are air, cabin and fuel filters.

To keep a keyword or a price limit, use the **Category**, **Part type** and **Vehicle make** fields in the search form. Try **Oil filters** with **Volkswagen** to find **FLT-0310**. Suggestions respect the same filters. On small screens, expand **Filters and sorting** for these fields. The form also works without JavaScript. If the selected category and type conflict, the category takes priority.

Search matches words in any order across part numbers and descriptions. Use **Search in** to restrict matching to one field.

| Try this search | What to look for |
| --- | --- |
| `brk104` | Select a suggestion with the arrow keys and Enter, or press Escape to keep typing. Exact codes rank first in Best match. |
| `Ford Focus 2016` | Choose Brakes, In stock only and Lowest price. Harbour Motors sees rear pads at €36.00 and front pads at €46.80. |
| `VW filters` | Includes descriptions that use Volkswagen or the singular filter. |
| `12 V 60 Ah` | Finds the battery labelled 12V 60Ah. |
| `brkae` | Follow the suggested spelling to search for brake. No substitution is made automatically. |

Minimum and maximum prices include both endpoints and use the signed-in garage's rounded ex-VAT prices. Blank limits are unrestricted. Results are paged in groups of 30. The URL keeps the active filters and sort order.

[Classification rules](src/classification.ts) infer the category, part type and first recognised vehicle make from each English description. Unrecognised items appear under **Other**. **Unspecified** means there was no recognised make. Imports and undo operations update the totals on the next request without changing the CSV format. A year can match an explicit range such as 2015–2018 in the description. The demo has no verified vehicle fitment data.

## Upload and check a catalogue

1. On the staff dashboard, select or drop one file up to 128 KB, 500 data rows and 32 columns. Use the first non-empty row for headings. CSV and TSV support UTF-8 and BOM-marked UTF-16, with commas, semicolons, tabs or pipes. Excel files must be single-sheet `.xlsx` workbooks with plain values, no merged cells and at most 2 MB of expanded content. Paste formulas as values before uploading.
2. Choose **Blank template** for a clean CSV containing only `part_number,description,list_price,stock`. Common variants such as `SKU,Part Name,Price EUR,Qty` also work in any order. For unfamiliar headings or competing matches, use **Map columns** to pick each source column once. The staff-only mapping request reads the file without saving a preview. Automatic matching works without JavaScript.
3. Check **Preview upload** for the selected columns, omitted columns and converted values. Prices are euros excluding VAT with up to two decimal places. Both `€12,45` and `12.45` work. Quote values containing the delimiter. Ambiguous values such as `1,200` are skipped. Stock is an absolute whole count of available units. Exclude units already reserved. Format long identifiers and leading zeros as text in Excel.
4. Compare the crossed-out live values with the proposed ones. **Flagged only** highlights duplicates, zero prices, price changes of at least 50% and stock dropping to zero. The last valid row for each case-insensitive part number wins. Check the exact source line and **Download error report** for skipped rows. Filters only change the view. Approval publishes all valid new and changed parts. Parts omitted from the file stay listed.
5. **Cancel upload** discards the preview. Otherwise confirm any warnings or column conversions and choose **Apply catalogue**. A preview belongs to its creator, lasts 15 minutes and works once. Another publication, undo, stock edit, order or cancellation invalidates it. Repeating an identical file preserves the previous undo option.

### Recover from a wrong upload

Open **Upload history** and check the filename, time, staff member and exact before-and-after values. The last 10 publications, including corrections, are retained from this release onward. The raw workbook and invalid rows are never archived.

- If **Undo last upload** is available, check the counts and select **Confirm undo**. This restores previous values and removes newly added parts from the catalogue and carts. Photos, discounts or open orders on new parts block full undo.
- If an order, stock adjustment or another upload has closed full undo, open the relevant entry and choose **Preview corrections**. The system skips new, deleted, recreated or subsequently imported parts. It preserves stock that moved after publication, even if a cancellation returned it to the same quantity. Review the remaining changes before **Apply corrections**. This creates a new entry with its own undo option. Existing order receipts remain unchanged.
- Reconcile excluded parts and quantities in **Inventory** using **Stock history** and a physical count. Keep the original supplier files separately.

## Architecture

```mermaid
flowchart LR
  Browser["Browser and HTML forms"] --> Worker["TypeScript request handler"]
  Worker --> Auth["Session and role checks"]
  Worker --> Staff["Catalogue import and tier changes"]
  Worker --> Trade["Search and pricing"]
  Worker --> Accounts["Account approval and recovery"]
  Worker --> Orders["Carts, checkout and fulfilment"]
  Accounts --> DB[("SQLite")]
  Orders --> DB
  Auth --> DB
  Staff --> DB
  Trade --> DB
```

- [Routes and forms](src/index.ts) render HTML on the server. Search and filters work without JavaScript. [Autocomplete](public/search.js) requests up to five suggestions after a short pause. Only signed-in garages can request them, and each suggestion contains just a part number and description.
- [Search](src/search.ts) reads the small catalogue once per query, [matches](src/matching.ts) the text and applies the account's prices before sorting and pagination. A larger inventory would benefit from indexed search and structured vehicle data.
- [Authentication](src/auth.ts) uses salted password hashes and an expiring session cookie backed by a database record. Signed-in writes check the origin and a CSRF token. Browser responses containing account data use `Cache-Control: private, no-store`.
- [Accounts](src/accounts.ts) enforce approved access, login throttling and credential changes. Only the digest of a [recovery code](src/recovery.ts) is stored. The portal checks role and ownership on the server.
- [Commerce](src/commerce.ts) verifies the latest quote, reserves stock, records the coupon redemption and order details, consumes the review and clears the cart in one database transaction. A retry of the same review returns the existing order. Competing cancellations cannot both restore stock.
- [Inventory](src/inventory.ts) checks the expected count and active staff role in the write transaction. [Manual additions and deletions](src/inventory-parts.ts) check the catalogue revision and clear any pending import undo. [Database triggers](migrations/0010_inventory.sql) record stock movements from imports, undo, manual adjustments and orders.
- [Part discounts](src/discounts.ts) apply to the rounded trade unit price. The portal rounds the discounted unit price to cents before multiplying by quantity. [Coupons](src/coupons.ts) apply to the resulting subtotal. Receipts store the original trade and sale prices. [Addresses](src/addresses.ts) belong to individual garage accounts. A submitted delivery stores its own address snapshot.
- [Part photos](src/part-images.ts) use a separate table and versioned URLs. Catalogue search reads the identifier alone. Only signed-in sessions can fetch a photo. For a larger deployment move binary data out of the SQLite snapshot into private object storage.
- [Text conversion](src/tabular.ts) and [Excel reading](src/workbook.ts) feed one part validator. The [catalogue](src/catalogue.ts) publishes changes, records the previous values and advances the revision in one transaction. [Recovery](src/upload-history.ts) checks subsequent movements and edits before proposing corrections. Trade searches use the signed-in account. [Pricing](src/pricing.ts) uses integer cents and rounds half cents up.
- The [database interface](src/database.ts) supports local Wrangler/D1 and the [hosted SQLite adapter](src/hosting/sqlite.ts). Both use the same schema, seed data, application routes and SQL.

## Checks

```sh
npm run typecheck
npm test
npm run build
npx playwright install --only-shell chromium
npm run test:e2e
```

Vitest checks pricing, CSV parsing, search, sessions, inventory history, address isolation, coupon limits, migrations and competing writes. Playwright runs a local Worker with a fresh D1 database. It exercises account approvals and recovery, mobile search, stock changes, cart persistence, coupons, collection, delivery, cancellations, permissions, pagination, concurrent imports and undo. On Linux, add `--with-deps` when installing the browser if system libraries are missing.

## Hosted demo on Vercel

The [Node.js function](api/portal.ts) uses a private Vercel Blob store in Dublin. To reproduce it, connect a new private Blob store to a Vercel project with Node.js 24 and deploy the repository using [vercel.json](vercel.json). The store connection supplies `BLOB_STORE_ID` and Vercel authenticates the function with OIDC. Production and preview use different object paths.

The [snapshot handler](src/hosting/snapshot.ts) starts with an isolated SQLite file seeded from the SQL migrations. It upgrades older snapshots in order, preserving existing accounts and catalogue changes. The next write saves the upgrade. A write publishes the changed file only if its version still matches. If another request has already committed, the handler repeats the operation against the new version and rechecks permissions and revisions.

This keeps setup small for the fictional demo. File transfer grows with the database, and concurrent writes can require retries. For a live garage network, use the D1 path below or a managed transactional database, verified staff identities, a protected recovery process, change history and monitoring. Remove all shared demo credentials before a pilot. Keep real customer records out of the demo.

## Host the demo on Cloudflare

After signing in with `npx wrangler login`, create a D1 database with `npx wrangler d1 create ballykeel-price-checker`. Copy the database ID into a local copy of `wrangler.jsonc` named `wrangler.deploy.local.jsonc`, then run:

```sh
npx wrangler d1 migrations apply DB --remote --config wrangler.deploy.local.jsonc
npx wrangler deploy --config wrangler.deploy.local.jsonc
```

This deploys the fictional accounts and sample catalogue to your own Cloudflare account.
