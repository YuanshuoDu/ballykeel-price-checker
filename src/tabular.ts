import {
  CatalogueError, CSV_HEADERS, MAX_CATALOGUE_BYTES, previewRows, readPart, readRows,
  type CataloguePreview, type CatalogueRow,
} from './catalogue.js';

type Field = typeof CSV_HEADERS[number];

export type ConvertedFile = {
  preview: CataloguePreview;
  format: string;
  columns: { header: string; field: string }[];
  ignored: string[];
  normalized: number;
};

const aliases: Record<Field, string[]> = {
  part_number: ['partnumber', 'partno', 'partnum', 'part#', 'partcode', 'partid', 'sku', 'code', 'stockcode',
    'itemnumber', 'itemno', 'item#', 'itemcode', 'productcode', 'productnumber', 'productid'],
  description: ['description', 'desc', 'name', 'partdescription', 'partname', 'itemdescription',
    'itemname', 'productdescription', 'productname'],
  list_price: ['listprice', 'price', 'unitprice', 'unitlistprice', 'priceperunit'],
  stock: ['stock', 'qty', 'quantity', 'stockqty', 'stockquantity', 'stocklevel', 'instock',
    'availableqty', 'availablequantity', 'availablestock', 'onhand', 'qtyonhand', 'stockonhand', 'quantityonhand',
    'qtyavailable', 'quantityavailable', 'qtyinstock', 'quantityinstock'],
};

function fieldFor(header: string): Field | undefined {
  const key = header.toLowerCase().replace(/[\s._()\-]/g, '');
  // Only accept euro and ex-VAT qualifiers. An inclusive price is a different field.
  const price = key.replace(/^(?:€|eur)/, '').replace(/(?:€|eur)$/, '')
    .replace(/(?:exvat|exclvat|excludingvat)$/, '').replace(/(?:€|eur)$/, '');
  return CSV_HEADERS.find(field => aliases[field].includes(field === 'list_price' ? price : key));
}

export function columnOptions(rows: CatalogueRow[]) {
  const header = rows.find(row => row.record.some(value => value.trim()));
  if (!header || header.record.length < 4 || header.record.length > 32) {
    throw new CatalogueError('Use a header row with 4 to 32 columns.');
  }
  const matches = header.record.map(fieldFor);
  return header.record.map((name, index) => {
    const field = matches[index];
    return {
      label: `${index + 1} · ${name.trim().slice(0, 100) || 'Unnamed'}`,
      match: field && matches.indexOf(field) === matches.lastIndexOf(field) ? field : null,
    };
  });
}

function mapHeaders(headers: string[], manual?: number[]) {
  if (manual) {
    if (manual.length !== CSV_HEADERS.length || new Set(manual).size !== manual.length ||
        manual.some(index => !Number.isInteger(index) || index < 0 || index >= headers.length)) {
      throw new CatalogueError('Choose a different source column for each required field.');
    }
    const label = (name: string, index: number) => `${index + 1} · ${name.trim() || 'Unnamed'}`;
    const columns = CSV_HEADERS.map((field, i) => ({ field, header: label(headers[manual[i]], manual[i]) }));
    const priceHeader = columns[2].header.replace(/[_()\-.]/g, ' ');
    if (/[$£¥]|\b(?:USD|GBP|JPY|CAD|AUD|CHF|CNY)\b|(?:incl(?:uding)?|inc|with)\s*VAT|VAT\s*incl/i.test(priceHeader)) {
      throw new CatalogueError('Choose a list price in euros excluding VAT.');
    }
    return { columns, ignored: headers.map(label).filter((_, i) => !manual.includes(i)), order: manual };
  }
  const columns: ConvertedFile['columns'] = [];
  const ignored: string[] = [];
  const positions = new Map<Field, number>();
  const seen = new Set<string>();
  headers.forEach((value, index) => {
    const header = value.trim();
    const field = fieldFor(header);
    if (field) {
      const prior = positions.get(field);
      if (prior !== undefined) {
        throw new CatalogueError(`Columns ${prior + 1} and ${index + 1} both map to ${field}. Keep only one.`);
      }
      positions.set(field, index);
      columns.push({ header, field });
    } else {
      if (header && seen.has(header.toLowerCase())) {
        throw new CatalogueError(`Column ${index + 1} duplicates an earlier header. Use unique column names.`);
      }
      seen.add(header.toLowerCase());
      ignored.push(header || `Column ${index + 1}`);
    }
  });
  const missing = CSV_HEADERS.filter(field => !positions.has(field));
  if (missing.length) {
    throw new CatalogueError(`Missing required columns: ${missing.join(', ')}. Select the file and choose Map columns to match supplier headers.`);
  }
  return { columns, ignored, order: CSV_HEADERS.map(field => positions.get(field)!) };
}

function priceText(raw: string): string {
  const value = raw.replace(/^(?:€|EUR)|(?:€|EUR)$/i, '').trim();
  // A thousands separator is safe only when a distinct decimal mark is present.
  const group = /^(\d{1,3})([., \u00a0\u202f])(\d{3})([.,])(\d{1,2})$/.exec(value);
  if (group && group[2] !== group[4]) return group[1] + group[3] + '.' + group[5];
  return value.replace(/^(\d{1,6}),(\d{1,2})$/, '$1.$2');
}

export function convertTable(rows: CatalogueRow[], format: string, sparse: boolean, manual?: number[]): ConvertedFile {
  if (rows.some(row => row.record.length > 32)) throw new CatalogueError('Use no more than 32 columns.');
  const [header, ...records] = rows.filter(row => row.record.some(value => value.trim()));
  if (!header) throw new CatalogueError('Include a header row with the four required columns.');
  const { columns, ignored, order } = mapHeaders(header.record, manual);
  let normalized = 0;
  const preview = previewRows(records, record => {
    // Spreadsheets may include styled blank cells or omit trailing empty cells.
    // Delimited rows require a consistent width so values cannot shift columns.
    if (sparse && record.slice(header.record.length).some(value => value.trim())) {
      return 'Move values under the matching spreadsheet headers.';
    }
    if (!sparse && record.length !== header.record.length) {
      return `Expected ${header.record.length} fields to match the header. Check separators and quotes.`;
    }
    const [code, description, rawPrice, rawStock] = order.map(i => record[i]?.trim() ?? '');
    const price = priceText(rawPrice);
    const stock = rawStock.replace(/^(\d{1,7})[.,]0{1,2}$/, '$1');
    const part = readPart([code, description, price, stock]);
    if (typeof part !== 'string' && (price !== rawPrice || stock !== rawStock)) normalized++;
    return part;
  });
  return { preview, format, columns, ignored, normalized };
}

export function convertRows(rows: CatalogueRow[], format: string): ConvertedFile {
  return convertTable(rows, format, true);
}

function decode(bytes: Uint8Array) {
  const little = bytes[0] === 0xff && bytes[1] === 0xfe;
  const big = bytes[0] === 0xfe && bytes[1] === 0xff;
  if (little || big) {
    // Some Worker runtimes expose only a UTF-8 TextDecoder.
    if (bytes.length % 2) throw new CatalogueError('The UTF-16 file ends in an incomplete character.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let text = '';
    for (let i = 2; i < bytes.length; i += 2) text += String.fromCharCode(view.getUint16(i, little));
    if (!text.isWellFormed()) throw new CatalogueError('The file contains invalid UTF-16 text.');
    return { text, encoding: little ? 'UTF-16LE' : 'UTF-16BE' };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes), encoding: 'UTF-8' };
  } catch {
    throw new CatalogueError('Save the text file as UTF-8 or UTF-16 with a byte order mark.');
  }
}

const separators = { ',': 'Comma', ';': 'Semicolon', '\t': 'Tab', '|': 'Pipe' } as const;

function detectDelimiter(text: string): keyof typeof separators {
  // Inspect the header only. Quoted descriptions and comma-decimal prices
  // in the data cannot sway the choice of separator.
  let score = -1;
  let best: keyof typeof separators | undefined;
  for (const delimiter of Object.keys(separators) as (keyof typeof separators)[]) {
    if (!text.includes(delimiter)) continue;
    let header: CatalogueRow | undefined;
    try {
      [header] = readRows(text, { delimiter, headerOnly: true, skipBlankRows: true });
    } catch (error) {
      if (error instanceof CatalogueError) continue;
      throw error;
    }
    if (!header || header.record.length < 2) continue;
    const matches = new Set(header.record.slice(0, 32).map(fieldFor).filter(Boolean)).size;
    if (matches > score) {
      best = delimiter;
      score = matches;
    } else if (matches === score) {
      best = undefined;
    }
  }
  if (!best) throw new CatalogueError('Use a header row separated by commas, semicolons, tabs or pipes.');
  return best;
}

export function readDelimited(bytes: Uint8Array) {
  if (bytes.byteLength > MAX_CATALOGUE_BYTES) throw new CatalogueError('Use a text file no larger than 128 KB.');
  const { text, encoding } = decode(bytes);
  // Excel can place an explicit separator directive on the first physical line.
  const directive = /^sep=([,;\t|])(?:\r\n?|\n)/i.exec(text);
  const delimiter = directive ? directive[1] as keyof typeof separators : detectDelimiter(text);
  const data = directive ? '\n' + text.slice(directive[0].length) : text;
  const rows = readRows(data, { delimiter, skipBlankRows: true });
  return { rows, format: `${encoding} · ${separators[delimiter]}` };
}

export function parseDelimited(bytes: Uint8Array): ConvertedFile {
  const { rows, format } = readDelimited(bytes);
  return convertTable(rows, format, false);
}
