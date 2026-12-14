# Project note

I used Codex to build and test a TypeScript price checker. Staff upload parts and set price levels. Garages see their own prices ex VAT and whether parts are in stock. I kept parts missing from an upload and used the last valid row for each duplicate part number.

**What went wrong.** Codex relied on the CSV parser’s line count. In a Windows test file, a quoted description spanned lines 3 and 4. Comparing the error report with the file showed that it flagged line 6 instead of 5. Normalising line endings fixed it. A regression test checks both errors on lines 5 and 6.

**Next step.** Before a pilot, I’d give each staff member a separate login and test recovery from a backup.

**Prompts translated and shortened**

- “Choose the stack and design the architecture before building the app. Test it before deployment.”
- “Try the app as different users, look for bugs and fix them.”
- “How can staff check and recover from a wrong CSV upload?” (Follow-up work.)
