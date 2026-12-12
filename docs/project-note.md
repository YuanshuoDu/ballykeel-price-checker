# Project note

I used Codex to implement and test the portal. Garages search their own ex-VAT prices. Staff preview CSV changes and manage discounts. The last valid duplicate wins, and missing parts stay listed.

Staff approve new garages and can add photos or schedule discounts. The cart separates tier, part and coupon savings. Orders and stock adjustments close the upload undo window so a restore cannot overwrite a newer count.

Codex initially used the CSV library’s line counter in validation messages. Testing a Windows file with a quoted multiline description exposed an off-by-one error. The parser now normalises line endings, with a regression test for the reported line.

Before a pilot I would replace shared demo access, verify garage identities and extend the stock log to cover price changes.

Three prompts, abridged

- “Choose the technology and architecture first, then build and test a working project.”
- “Preview the CSV before publishing. An invalid row must never override a valid one.”
- “Upgrade login and add a shopping cart. Update the staff side and verify the whole flow.”
