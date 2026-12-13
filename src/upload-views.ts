import { changeWarnings, UPLOAD_HISTORY_LIMIT, type PartChange } from './catalogue.js';
import { euros, h } from './html.js';
import type { ConvertedFile } from './tabular.js';
import type { UploadSummary, uploadDetail } from './upload-history.js';
import { csrfField, page, undoForm, type SignedIn } from './views.js';

type Detail = NonNullable<Awaited<ReturnType<typeof uploadDetail>>>;
type Preview = SignedIn & { previewId: string; changes: PartChange[]; filename: string } & (
  { file: ConvertedFile; checkMapping: boolean } | { from: number; excluded: number }
);

function difference(value: string | number, previous: string | number | undefined, recorded: boolean) {
  if (previous === undefined || previous === value) return h(value);
  return `<del><span class="sr-only">Previous </span>${h(previous)}</del>
    <ins><span class="sr-only">${recorded ? 'Published' : 'Proposed'} </span>${h(value)}</ins>`;
}

function row(change: PartChange, lines: number[], recorded = false, note = '') {
  const { part, previous, kind } = change;
  const labels = { new: 'New', updated: 'Updated', unchanged: 'Unchanged' };
  const alerts = changeWarnings(change);
  if (lines.length > 1) alerts.push(`Replaces ${lines.length === 2 ? 'line' : 'lines'} ${lines.slice(0, -1).join(', ')}`);
  return `<tr data-review="${alerts.length > 0}" class="${kind}-row">
    <th scope="row">
      <div class="change-line">
        <span class="part-code">${h(part.partNumber)}</span>
        <span class="change-label change-${kind}">${labels[kind]}</span>
        ${lines.length ? `<small>Line ${lines.at(-1)}</small>` : ''}
      </div>
      ${difference(part.description, previous?.description, recorded)}
      ${alerts.map(text => `<span class="upload-flag">${h(text)}</span>`).join('')}
      ${note ? `<span class="upload-note">${h(note)}</span>` : ''}
    </th>
    <td>${difference(euros(part.listPriceCents), previous ? euros(previous.listPriceCents) : undefined, recorded)}</td>
    <td>${difference(part.stock, previous?.stock, recorded)}</td>
  </tr>`;
}

function comparison(rows: string, count: number, canFilter: boolean, unchanged = false) {
  return `<div class="upload-tools">
      <label data-search-label hidden>Find a part<input type="search" placeholder="Part number or description" data-row-search></label>
      ${unchanged ? '<label class="check-option"><input type="checkbox" id="hide-unchanged"> Hide unchanged parts</label>' : ''}
      ${canFilter ? '<label class="check-option" data-review-label hidden><input type="checkbox" data-review-only> Flagged only</label>' : ''}
      <span class="muted" role="status" data-shown hidden></span>
    </div>
    <div class="table-wrap" role="region" aria-labelledby="preview-title" tabindex="0">
      <table aria-label="Catalogue comparison">
        <thead><tr><th scope="col">Part</th><th scope="col">List price <span class="table-extra">ex VAT</span></th><th scope="col">Stock</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <p class="preview-help" data-empty-results hidden>No matches in ${count} parts. Clear the search or filters to see more.</p>`;
}

function mapping(file: ConvertedFile) {
  const { format, columns, ignored, normalized } = file;
  return `<section class="panel conversion" aria-labelledby="mapping-title">
    <div class="section-heading"><h2 id="mapping-title">Column mapping</h2><span>${h(format)}</span></div>
    <dl>${columns.map(({ header, field }) => `<div><dt>${h(header)}</dt><dd>→ <code>${h(field)}</code></dd></div>`).join('')}</dl>
    ${normalized ? `<p>Converted price or stock formats in ${normalized} valid ${normalized === 1 ? 'row' : 'rows'}. Check the values below.</p>` : ''}
    ${ignored.length ? `<p>Ignored columns · ${ignored.map(h).join(', ')}</p>` : ''}
  </section>`;
}

export function previewView(input: Preview) {
  const { name, csrf, previewId, changes, filename } = input;
  const csv = 'file' in input ? input.file.preview : undefined;
  const issues = csv?.issues ?? [];
  const duplicates = csv?.duplicateCount ?? 0;
  const tally = { new: 0, updated: 0, unchanged: 0 };
  for (const { kind } of changes) tally[kind]++;
  const pending = tally.new + tally.updated;
  const flagged = changes.filter(change => changeWarnings(change).length > 0).length;
  const confirm = flagged || duplicates || issues.length || !('file' in input) || input.checkMapping;
  const title = csv ? 'Review catalogue upload' : 'Review corrections';
  const lines = changes.map(change => row(change, csv?.lines.get(change.part.partNumber) ?? [])).join('');
  return page(title, `
    <div class="page-heading">
      <a class="back-link" href="/staff">← Staff dashboard</a>
      <h1>${title}</h1>
      <p class="filename">${h(filename)} · Nothing has been published yet.</p>
    </div>
    ${'file' in input ? mapping(input.file) : `<p class="preview-policy">Based on <a href="/staff/uploads/${input.from}">upload #${input.from}</a>.
      ${input.excluded} excluded. Later stock movements and existing orders are preserved.</p>`}
    <dl class="preview-summary" aria-label="Upload summary">
      <div><dt>New parts</dt><dd>${tally.new}</dd></div>
      <div><dt>Updated parts</dt><dd>${tally.updated}</dd></div>
      <div><dt>Unchanged</dt><dd>${tally.unchanged}</dd></div>
      <div${issues.length || flagged ? ' class="needs-review"' : ''}><dt>${csv ? 'Rows skipped' : 'Flagged parts'}</dt><dd>${csv ? issues.length : flagged}</dd></div>
    </dl>
    ${duplicates ? `<p class="preview-policy">${duplicates} duplicate ${duplicates === 1 ? 'row' : 'rows'}. Only the last valid row for each part number is used.</p>` : ''}
    ${issues.length ? `<section class="panel preview-panel" aria-labelledby="rejections-title">
        <div class="section-heading">
          <h2 id="rejections-title">Rows skipped</h2>
          <button class="button button-secondary" type="button" data-issues hidden>Download error report</button>
        </div>
        <ul class="issue-list" tabindex="0" aria-label="Skipped rows and reasons">
          ${issues.map(issue => `<li data-line="${issue.line}"><strong>Line ${issue.line}</strong><span>${h(issue.message)}</span></li>`).join('')}
        </ul>
      </section>` : ''}
    ${changes.length ? `<section class="panel preview-panel" aria-labelledby="preview-title">
        <div class="section-heading">
          <h2 id="preview-title">${previewId ? 'Parts preview' : 'No changes to apply'}</h2>
          ${previewId ? '<span class="muted">Preview expires in 15 minutes</span>' : ''}
        </div>
        <p class="preview-help">${previewId
          ? 'Crossed-out values are live now. Filters only change what you see. All new and updated parts will be published.'
          : 'All valid rows match the live catalogue. Any previous undo is still available.'}</p>
        ${flagged ? `<p class="upload-warning">Check ${flagged} ${flagged === 1 ? 'part' : 'parts'} with a zero price, a price change of at least 50% or a drop to zero stock.</p>` : ''}
        ${comparison(lines, changes.length, Boolean(duplicates || flagged), !!previewId && tally.unchanged > 0)}
      </section>` : '<div class="empty-state"><h2>No valid parts to apply</h2><p>Check that your file includes data rows and correct any errors before uploading again.</p></div>'}
    <div class="preview-actions">
      ${previewId ? `<form method="post" action="/staff/import">
        ${csrfField(csrf)}
        <input type="hidden" name="previewId" value="${h(previewId)}">
        ${confirm ? `<label class="check-option upload-ack"><input type="checkbox" name="acknowledge" value="yes" required>
          <span>${csv ? 'I checked the column mapping and any warnings.' : 'I reviewed the proposed corrections.'} Apply ${pending === 1 ? 'this change' : `all ${pending} changes`} and replace the previous undo option.</span></label>` : ''}
        <button class="button button-primary" type="submit">${csv ? 'Apply catalogue' : 'Apply corrections'} (${pending})</button>
        <button class="button button-secondary" type="submit" formnovalidate formaction="/staff/cancel">Cancel upload</button>
      </form>` : '<a class="button button-secondary" href="/staff">Back to dashboard</a>'}
    </div>`, { name, csrf, current: '/staff/uploads' });
}

const stamp = new Intl.DateTimeFormat('en-IE', {
  dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Europe/Dublin',
});
const when = (seconds: number) => h(stamp.format(seconds * 1000));
function status(entry: UploadSummary) {
  return entry.undoneAt ? 'Undone' : entry.canUndo ? 'Undo available' : 'Undo closed';
}

export function uploadsView(session: SignedIn, uploads: UploadSummary[]) {
  return page('Upload history', `
    <div class="page-heading">
      <a class="back-link" href="/staff">← Staff dashboard</a>
      <h1>Upload history</h1>
      <p>Last ${UPLOAD_HISTORY_LIMIT} published uploads and corrections · Dublin time. Open a file to compare values or recover changes.</p>
    </div>
    ${uploads.length ? `<ol class="panel upload-history">${uploads.map(entry => `<li>
      <a href="/staff/uploads/${entry.revision}"><strong>${h(entry.filename)}</strong>
        <small>#${entry.revision} · ${when(entry.appliedAt)} · ${h(entry.appliedBy)}</small></a>
      <span>${entry.added} new · ${entry.updated} updated · ${entry.skipped} skipped</span>
      <strong class="change-label ${entry.canUndo ? 'change-new' : ''}">${status(entry)}</strong>
    </li>`).join('')}</ol>` : '<div class="empty-state"><h2>No uploads recorded yet</h2><p>New publications will appear here. Previews and cancelled files stay out of history.</p></div>'}`,
    session);
}

export function detailView(session: SignedIn, detail: Detail) {
  const { upload, lines, corrections, currentRevision } = detail;
  const canCorrect = !upload.canUndo && !upload.undoneAt;
  const rows = lines.map(line => row(line, line.line ? [line.line] : [], true, canCorrect ? line.note : '')).join('');
  return page('Upload details', `
    <div class="page-heading">
      <a class="back-link" href="/staff/uploads">← Upload history</a>
      <h1 class="filename">${h(upload.filename)}</h1>
      <p>Upload #${upload.revision} · ${when(upload.appliedAt)} Dublin time · ${h(upload.appliedBy)}</p>
    </div>
    <section class="panel preview-panel" aria-labelledby="preview-title">
      <div class="section-heading"><h2 id="preview-title">Published changes</h2><strong>${status(upload)}</strong></div>
      <p class="preview-help">${upload.added} new · ${upload.updated} updated · ${upload.skipped} skipped · ${upload.duplicates} duplicates · ${upload.flagged} flagged</p>
      <p class="preview-help">Crossed-out values show the catalogue before this upload. Later edits are excluded from this comparison.</p>
      ${comparison(rows, lines.length, upload.flagged > 0)}
      ${upload.canUndo ? undoForm(session.csrf, upload.revision, upload) : upload.undoneAt
        ? `<p class="upload-warning">Undone by ${h(upload.undoneBy ?? 'staff')} · ${when(upload.undoneAt)} Dublin time</p>`
        : `<div class="upload-recovery">
          <h2>Recover changes</h2>
          <p>${upload.protectedParts ? 'A new part has a photo, discount or open order.' : 'The catalogue or stock changed after this upload.'}
            Full undo is closed. New parts and later edits are protected. Review stock and any new parts in <a href="/staff/inventory">Inventory</a>.</p>
          ${corrections.length ? `<form action="/staff/corrections" method="post">
            ${csrfField(session.csrf)}
            <input type="hidden" name="revision" value="${upload.revision}">
            <input type="hidden" name="expected" value="${currentRevision}">
            <button type="submit" class="button button-secondary">Preview corrections (${corrections.length})</button>
          </form>` : '<p>No earlier values can be restored automatically.</p>'}
        </div>`}
    </section>`, session);
}
