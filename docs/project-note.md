# Project note

Codex helped implement and test the Ballykeel Parts Portal. Garages can search by code or description and filter by category, availability and their own ex-VAT price. Staff can change price levels, compare a CSV with the live catalogue and undo the latest update.

I kept the four-column CSV. Missing parts stay in the catalogue and the last valid duplicate wins. Categories and model years come from the description, so a match does not guarantee fitment. Before a pilot I would add verified vehicle data, individual accounts and a staff change log.

Codex initially used the CSV library’s line counter for validation messages. A Windows CSV with a quoted multiline description exposed an off-by-one error. The parser now normalises line endings, and a regression test checks the reported line.

Prompts that shaped the implementation, abridged:

- “Choose the technology and architecture first, then build and test a working project.”
- “Preview the CSV before publishing. The last valid duplicate wins, and an invalid row must never override a valid one.”
- “Use an isolated database to check trade account separation, staff-only actions, and the confirm and undo flow in the browser.”
