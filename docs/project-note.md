# Project note

I used Codex to implement and test the portal. Garages search their own ex-VAT prices. Staff preview CSV changes and manage discounts. The last valid duplicate wins, and missing parts stay listed.

Staff can map spreadsheet columns and review warnings. Upload history supports full undo or corrections that preserve later stock movements. The cart applies VAT after discounts.

Codex initially used the CSV library’s line counter in validation messages. Testing a Windows file with a quoted multiline description exposed an off-by-one error. The parser now normalises line endings, with a regression test for the reported line.

Before a pilot I would replace shared demo access, verify garage identities and agree a retention policy for the upload history.

Three prompts, abridged

- “Choose the technology and architecture first, then build and test a working project.”
- “Preview the CSV before publishing. An invalid row must never override a valid one.”
- “Upgrade login and add a shopping cart. Update the staff side and verify the whole flow.”
