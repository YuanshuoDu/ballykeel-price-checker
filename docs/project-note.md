# Project note

Codex helped implement and test the Ballykeel Parts Portal. Staff can preview a CSV, publish valid rows, undo the latest import and change a trade account’s price level. Garages search by part number or description and see their own ex-VAT price and whether the part is in stock.

I treated uploads as updates by part number and kept existing parts that were absent from the file. The last valid occurrence of a duplicate wins. With more time, I would add staff change history and individual, managed accounts for a small garage pilot.

Codex initially used the CSV library’s line counter for validation messages. A Windows CSV with a quoted multiline description exposed an off-by-one error. The parser now normalises line endings, and a regression test checks the reported line.

Prompts that shaped the implementation, abridged:

- “Choose the technology and architecture first, then build and test a working project.”
- “Preview the CSV before publishing. The last valid duplicate wins, and an invalid row must never override a valid one.”
- “Use an isolated database to check trade account separation, staff-only actions, and the confirm and undo flow in the browser.”
