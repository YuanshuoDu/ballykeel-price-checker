import { MAX_CATALOGUE_BYTES } from './catalogue.js';
import { h } from './html.js';
import { icon } from './icons.js';

export function uploadPicker(csrf: string): string {
  return `<form action="/staff/preview" method="post" enctype="multipart/form-data"
      class="stack catalogue-upload" data-upload-picker data-max-bytes="${MAX_CATALOGUE_BYTES}">
    <input type="hidden" name="csrf" value="${h(csrf)}">
    <div class="field">
      <label for="catalogue">Catalogue CSV, TSV or Excel file</label>
      <div class="catalogue-upload__zone" data-upload-zone>
        <div class="catalogue-upload__target">
          <input id="catalogue" name="catalogue" type="file"
            accept=".csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            aria-describedby="catalogue-columns" required>
          <div class="catalogue-upload__file" data-upload-empty hidden aria-hidden="true">
            <span class="catalogue-upload__icon">${icon('upload')}</span>
            <span><strong>Choose a catalogue file</strong><small>or drag and drop it here</small></span>
          </div>
          <div class="catalogue-upload__file" data-upload-selected hidden aria-hidden="true">
            <span class="catalogue-upload__icon">${icon('orders')}</span>
            <span><strong data-upload-name></strong><small data-upload-size></small></span>
          </div>
        </div>
        <button type="button" class="button button-secondary catalogue-upload__clear" data-upload-clear hidden>Clear file</button>
      </div>
      <p class="catalogue-upload__error" id="catalogue-file-error" role="alert"></p>
      <div class="help" id="catalogue-columns">
        CSV, TSV or single-sheet Excel (.xlsx) · Up to 500 rows and ${MAX_CATALOGUE_BYTES / 1024} KB<br>
        Match <code>part_number</code>, <code>description</code>, <code>list_price</code> and <code>stock</code> automatically or choose your own columns.
      </div>
    </div>
    <div data-mapping hidden>
      <button type="button" class="button button-secondary" data-map-columns aria-expanded="false" aria-controls="mapping">Map columns</button>
      <fieldset id="mapping" hidden disabled>
        <legend>Choose each source column once</legend>
        <label>Part number<select name="column_part_number" required></select></label>
        <label>Description<select name="column_description" required></select></label>
        <label>List price (€ ex VAT)<select name="column_list_price" required></select></label>
        <label>Available stock<select name="column_stock" required></select></label>
      </fieldset>
    </div>
    <div class="upload-actions">
      <button class="button button-primary catalogue-upload__submit" type="submit">${icon('upload')} <span>Preview upload</span></button>
      <a class="sample-link" href="/staff/sample.csv" download>${icon('download')} Download sample CSV</a>
      <a class="sample-link" href="/staff/sample.csv?blank=1" download>Blank template</a>
    </div>
    <p class="sr-only" role="status" data-upload-status></p>
  </form>`;
}
