// The native form remains the only upload path. JavaScript improves file selection.
(() => {
  const form = document.querySelector('[data-upload-picker]');
  if (!form) return;

  const zone = form.querySelector('[data-upload-zone]');
  const input = form.elements.namedItem('catalogue');
  const empty = form.querySelector('[data-upload-empty]');
  const selected = form.querySelector('[data-upload-selected]');
  const filename = form.querySelector('[data-upload-name]');
  const filesize = form.querySelector('[data-upload-size]');
  const clear = form.querySelector('[data-upload-clear]');
  const submit = form.querySelector('button[type="submit"]');
  const submitLabel = submit.querySelector('span');
  const error = form.querySelector('#catalogue-file-error');
  const status = form.querySelector('[data-upload-status]');
  const mapping = form.querySelector('[data-mapping]');
  const toggle = form.querySelector('[data-map-columns]');
  const fields = form.querySelector('#mapping');
  const dropdowns = [...fields.querySelectorAll('select')];
  let reading;
  const limit = Number(form.dataset.maxBytes);
  const sizeFormat = new Intl.NumberFormat('en-IE', { maximumFractionDigits: 1 });
  let busy = false;

  function fileSize(bytes) {
    if (bytes < 1024) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
    return `${sizeFormat.format(bytes / 1024)} KB`;
  }

  function fileError(files) {
    if (files.length > 1) return 'Choose one catalogue file at a time.';
    const file = files[0];
    if (!file || !/\.(csv|tsv|xlsx)$/i.test(file.name)) return 'Choose a file ending in .csv, .tsv or .xlsx.';
    if (!file.size) return 'This file is empty. Choose a file with catalogue data.';
    if (file.size > limit) return `Choose a file no larger than ${fileSize(limit)}.`;
    return '';
  }

  function resetColumns() {
    reading?.abort();
    reading = null;
    fields.hidden = fields.disabled = true;
    toggle.setAttribute('aria-expanded', 'false');
    toggle.disabled = false;
    toggle.textContent = 'Map columns';
    for (const select of dropdowns) select.setCustomValidity('');
  }

  function render(file, message = '') {
    const hasFile = Boolean(file);
    resetColumns();
    mapping.hidden = !hasFile;
    empty.hidden = hasFile;
    selected.hidden = !hasFile;
    clear.hidden = !hasFile;
    submit.disabled = !hasFile;
    zone.toggleAttribute('data-selected', hasFile);
    zone.toggleAttribute('data-invalid', Boolean(message));
    input.setAttribute('aria-describedby', message ? 'catalogue-columns catalogue-file-error' : 'catalogue-columns');
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    filename.textContent = file?.name ?? '';
    filesize.textContent = file ? fileSize(file.size) : '';
    error.textContent = message;
  }

  function reject(message) {
    input.value = '';
    status.textContent = '';
    render(null, message);
  }

  function showSelection(announce = false) {
    const file = input.files[0];
    const message = file ? fileError(input.files) : '';
    if (message) return reject(message);
    render(file);
    if (announce) status.textContent = file ? `${file.name} selected. ${fileSize(file.size)}.` : '';
  }

  function setBusy(pending) {
    busy = pending;
    form.toggleAttribute('data-upload-busy', pending);
    clear.disabled = pending;
    if (pending) {
      submit.setAttribute('aria-disabled', 'true');
      input.setAttribute('aria-disabled', 'true');
    } else {
      submit.removeAttribute('aria-disabled');
      input.removeAttribute('aria-disabled');
    }
    submitLabel.textContent = pending ? 'Preparing preview…' : 'Preview upload';
    status.textContent = pending ? 'Preparing catalogue preview.' : '';
  }

  function restore() {
    if (!busy) return;
    setBusy(false);
    zone.removeAttribute('data-dragging');
    showSelection();
  }

  function dragFiles(event) {
    return event.dataTransfer?.types.includes('Files') || event.dataTransfer?.files.length > 0;
  }

  for (const name of ['dragenter', 'dragover']) {
    zone.addEventListener(name, event => {
      if (!dragFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
      zone.toggleAttribute('data-dragging', !busy);
    });
  }
  zone.addEventListener('dragleave', event => {
    if (!(event.relatedTarget instanceof Node) || !zone.contains(event.relatedTarget)) {
      zone.removeAttribute('data-dragging');
    }
  });
  zone.addEventListener('drop', event => {
    zone.removeAttribute('data-dragging');
    if (!dragFiles(event)) return;
    event.preventDefault();
    if (busy) return;
    const files = event.dataTransfer.files;
    const message = fileError(files);
    if (message) return reject(message);
    try {
      input.files = files;
      if (input.files.length !== 1 || input.files[0].name !== files[0].name) throw new Error();
    } catch {
      reject('Choose the file using the file picker.');
      return;
    }
    showSelection(true);
  });

  input.addEventListener('click', event => { if (busy) event.preventDefault(); });
  input.addEventListener('change', () => showSelection(true));
  toggle.addEventListener('click', async () => {
    if (busy || reading) return;
    error.textContent = '';
    if (!fields.hidden) return resetColumns();
    const request = new AbortController();
    reading = request;
    submit.disabled = toggle.disabled = true;
    toggle.textContent = 'Reading columns…';
    try {
      const response = await fetch('/staff/columns', {
        method: 'POST', body: new FormData(form), signal: request.signal,
      });
      const options = await response.json();
      if (request.signal.aborted) return;
      if (!response.ok) {
        error.textContent = options.error || 'Check the file and try again.';
        return;
      }
      for (const select of dropdowns) {
        const key = select.name.slice('column_'.length);
        select.replaceChildren(new Option('Choose a column', ''));
        options.forEach(({ label, match }, index) => {
          select.add(new Option(label, String(index), false, match === key));
        });
      }
      fields.hidden = fields.disabled = false;
      toggle.setAttribute('aria-expanded', 'true');
      dropdowns[0].focus();
    } catch {
      if (!request.signal.aborted) error.textContent = 'Could not read the file. Check your connection and sign-in.';
    } finally {
      if (reading === request) {
        reading = null;
        submit.disabled = toggle.disabled = false;
        toggle.textContent = fields.hidden ? 'Map columns' : 'Use automatic matching';
      }
    }
  });
  fields.addEventListener('change', () => {
    const used = new Set();
    for (const select of dropdowns) {
      select.setCustomValidity(select.value && used.has(select.value) ? 'Choose a different source column.' : '');
      used.add(select.value);
    }
  });
  clear.addEventListener('click', () => {
    input.value = '';
    render(null);
    status.textContent = 'File cleared.';
    input.focus();
  });
  form.addEventListener('submit', event => {
    if (busy || reading || event.defaultPrevented) {
      event.preventDefault();
      return;
    }
    const message = fileError(input.files);
    if (message) {
      event.preventDefault();
      reject(message);
      input.focus();
      return;
    }
    setBusy(true);
    queueMicrotask(() => { if (event.defaultPrevented) restore(); });
  });
  window.navigation?.addEventListener('navigate', event => {
    if (busy && event.destination.url === form.action) {
      event.signal.addEventListener('abort', restore, { once: true });
    }
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) restore();
  });

  showSelection();
  form.dataset.enhanced = '';
})();
