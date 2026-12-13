(() => {
  const panel = document.querySelector('[aria-labelledby="preview-title"]');
  if (panel) {
    const search = panel.querySelector('[data-row-search]');
    const flagged = panel.querySelector('[data-review-only]');
    const hide = panel.querySelector('#hide-unchanged');
    const shown = panel.querySelector('[data-shown]');
    const table = panel.querySelector('.table-wrap');
    const rows = [...panel.querySelectorAll('tbody tr')].map(row => ({
      row, text: row.querySelector('th').textContent.toLowerCase(),
    }));
    function filter() {
      const term = search.value.toLowerCase().trim();
      let count = 0;
      for (const { row, text } of rows) {
        row.hidden = !text.includes(term) || Boolean(flagged?.checked && row.dataset.review !== 'true') ||
          Boolean(hide?.checked && row.classList.contains('unchanged-row'));
        if (!row.hidden) count++;
      }
      shown.textContent = count + ' of ' + rows.length + ' shown';
      panel.querySelector('[data-empty-results]').hidden = count > 0;
      table.scrollTop = 0;
    }
    for (const element of panel.querySelectorAll('.upload-tools [hidden]')) element.hidden = false;
    search.addEventListener('input', filter);
    flagged?.addEventListener('change', filter);
    hide?.addEventListener('change', filter);
    window.addEventListener('pageshow', filter);
    filter();
  }
  const download = document.querySelector('[data-issues]');
  if (download) {
    download.hidden = false;
    download.addEventListener('click', () => {
      // Only include the line and validation message, never raw spreadsheet cells.
      const report = ['line,reason'];
      for (const issue of document.querySelectorAll('.issue-list [data-line]')) {
        const reason = issue.querySelector('span').textContent.replace(/^([=+@-])/, "'$1").replaceAll('"', '""');
        report.push(issue.dataset.line + ',"' + reason + '"');
      }
      const url = URL.createObjectURL(new Blob(['\uFEFF', report.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
      const anchor = document.createElement('a');
      anchor.download = 'catalogue-errors.csv';
      anchor.href = url;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }
})();
