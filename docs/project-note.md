# Project note

Codex helped implement and test the Ballykeel Parts Portal. Garages can browse parts, search by code or description and filter by availability. The server calculates each garage’s ex-VAT price from its signed-in account. Staff can change price levels, compare a CSV with the live catalogue and undo the latest update.

I treated uploads as updates by part number. Missing parts stay in the catalogue, the last valid duplicate wins and uploading an identical file preserves the previous undo. With more time, I would add staff change history and individual, managed accounts for a small garage pilot.

Codex initially used the CSV library’s line counter for validation messages. A Windows CSV with a quoted multiline description exposed an off-by-one error. The parser now normalises line endings, and a regression test checks the reported line.

Prompts that shaped the implementation, abridged:

- “Choose the technology and architecture first, then build and test a working project.”
- “Preview the CSV before publishing. The last valid duplicate wins, and an invalid row must never override a valid one.”
- “Use an isolated database to check trade account separation, staff-only actions, and the confirm and undo flow in the browser.”
