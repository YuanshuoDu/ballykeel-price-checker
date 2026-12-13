import { Inflate } from 'fflate';
import { SaxesParser } from 'saxes';
import { CatalogueError, MAX_CATALOGUE_BYTES } from './catalogue.js';

type Row = { line: number; record: string[] };
type Workbook = { sheet: string; rows: Row[] };
type Attributes = Record<string, string>;
type Cell = { type: string; style: number; text: string; hasValue: boolean };

const MAX_UNPACKED = 2 * 1024 * 1024;
const MAX_COLUMNS = 32;
const MAX_ROWS = 501; // Includes the header.
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });

function fail(reason = 'The Excel file is damaged or unsupported.'): never {
  throw new CatalogueError(reason + ' Save a plain .xlsx file with one sheet, or export it as CSV.');
}

// A ZIP entry can lie about its size. Check the actual output after each
// small input chunk, before retaining it, and verify the central directory CRC.
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

function unpack(input: Uint8Array, size: number, deflated: boolean, checksum: number): Uint8Array {
  const output = new Uint8Array(size);
  let length = 0;
  let crc = -1;
  function collect(chunk: Uint8Array) {
    if (length + chunk.length > size) fail();
    for (const byte of chunk) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    output.set(chunk, length);
    length += chunk.length;
  }
  if (deflated) {
    const stream = new Inflate(collect);
    for (let offset = 0; offset < input.length; offset += 512) {
      stream.push(input.subarray(offset, offset + 512), offset + 512 >= input.length);
    }
  } else {
    collect(input);
  }
  if (length !== size || (~crc >>> 0) !== checksum) fail();
  return output;
}

// Only the small, single-disk ZIP subset used by ordinary Excel exports.
// No paths are ever resolved on disk, and no relationship triggers a fetch.
function readArchive(bytes: Uint8Array): Map<string, Uint8Array> {
  if (bytes.length > MAX_CATALOGUE_BYTES) fail('Use an Excel file no larger than 128 KB.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const end = bytes.length - 22;
  if (end < 0 || u32(0) !== 0x04034b50 || u32(end) !== 0x06054b50 || u32(end + 4) !== 0) fail();
  const count = u16(end + 10);
  let cursor = u32(end + 16);
  if (count > 64 || count !== u16(end + 8) || cursor + u32(end + 12) !== end) fail();
  const files = new Map<string, Uint8Array>();
  const directory = cursor;
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (u32(cursor) !== 0x02014b50) fail();
    const flags = u16(cursor + 8);
    const method = u16(cursor + 10);
    const checksum = u32(cursor + 16);
    const packed = u32(cursor + 20);
    const size = u32(cursor + 24);
    const nameSize = u16(cursor + 28);
    const local = u32(cursor + 42);
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameSize));
    cursor += 46 + nameSize + u16(cursor + 30) + u16(cursor + 32);
    if (cursor > end || !name || nameSize > 255 || files.has(name) || /(^\/|\.\.|\\|:|\0)/.test(name)) fail();
    if (flags & 1 || (method !== 0 && method !== 8)) fail('Remove password protection or unsupported compression.');
    if (/\.bin$|^xl\/externalLinks\//i.test(name)) fail('Remove macros and external workbook links.');
    if (u32(local) !== 0x04034b50 || u16(local + 6) !== flags || u16(local + 8) !== method ||
        u16(local + 26) !== nameSize || decoder.decode(bytes.subarray(local + 30, local + 30 + nameSize)) !== name) fail();
    // Bit 3 allows the writer to defer these fields to a data descriptor.
    if (!(flags & 8) && (u32(local + 14) !== checksum || u32(local + 18) !== packed || u32(local + 22) !== size)) fail();
    const start = local + 30 + nameSize + u16(local + 28);
    if (start + packed > directory) fail();
    total += size;
    if (total > MAX_UNPACKED) fail('The expanded Excel file exceeds 2 MB. Remove unused rows and formatting.');
    files.set(name, unpack(bytes.subarray(start, start + packed), size, method === 8, checksum));
  }
  if (cursor !== end) fail();
  return files;
}

type Events = {
  open(name: string, attrs: Attributes, parent?: string): void;
  text?(text: string, parent?: string): void;
  close?(name: string): void;
};

function xml(data: Uint8Array | undefined, root: string, events: Events) {
  if (!data) fail();
  const parser = new SaxesParser({ xmlns: true });
  const stack: string[] = [];
  let nodes = 0;
  parser.on('doctype', () => fail('XML document types are unsupported.'));
  parser.on('opentag', tag => {
    if ((!stack.length && tag.local !== root) || stack.length > 40 || ++nodes > 60_000) fail();
    const attrs: Attributes = Object.create(null);
    for (const attr of Object.values(tag.attributes)) attrs[attr.local] = attr.value;
    events.open(tag.local, attrs, stack.at(-1));
    stack.push(tag.local);
  });
  const text = (value: string) => events.text?.(value, stack.at(-1));
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', tag => {
    events.close?.(tag.local);
    stack.pop();
  });
  parser.write(decoder.decode(data)).close();
}

function worksheet(files: Map<string, Uint8Array>) {
  const sheets: Attributes[] = [];
  xml(files.get('xl/workbook.xml'), 'workbook', {
    open(name, attrs, parent) {
      if (name === 'sheet' && parent === 'sheets') sheets.push(attrs);
      if (name === 'externalReference') fail('Remove external workbook links.');
    },
  });
  const sheet = sheets[0];
  if (sheets.length !== 1 || !sheet.name || !sheet.id || (sheet.state && sheet.state !== 'visible')) {
    fail('The workbook must contain exactly one visible worksheet.');
  }
  let path = '';
  xml(files.get('xl/_rels/workbook.xml.rels'), 'Relationships', {
    open(name, attrs) {
      if (name !== 'Relationship') return;
      if (attrs.TargetMode === 'External') fail('Remove external workbook links.');
      if (attrs.Id !== sheet.id) return;
      if (path || !attrs.Type?.endsWith('/worksheet')) fail();
      path = attrs.Target.startsWith('/') ? attrs.Target.slice(1) : 'xl/' + attrs.Target;
      if (!/^xl\/worksheets\/[^/]+\.xml$/.test(path)) fail();
    },
  });
  return { name: sheet.name, data: files.get(path) };
}

function sharedStrings(data?: Uint8Array): string[] {
  const strings: string[] = [];
  if (!data) return strings;
  let current = '';
  let phonetic = false;
  xml(data, 'sst', {
    open(name) {
      if (name === 'si') current = '';
      if (name === 'rPh') phonetic = true;
    },
    text(value, parent) {
      if (parent === 't' && !phonetic) current += value;
    },
    close(name) {
      if (name === 'rPh') phonetic = false;
      if (name === 'si') strings.push(current);
    },
  });
  return strings;
}

// A simple zero mask is common for SKUs. Dates and percentages have a
// different meaning from their stored serial number and cannot be guessed.
function numberFormats(data?: Uint8Array): string[] {
  if (!data) return [''];
  const formats = new Map<string, string>();
  const styles: string[] = [];
  xml(data, 'styleSheet', {
    open(name, attrs, parent) {
      if (name === 'numFmt') formats.set(attrs.numFmtId, attrs.formatCode);
      if (name === 'xf' && parent === 'cellXfs') {
        const id = Number(attrs.numFmtId ?? 0);
        const special = (id >= 9 && id <= 10) || (id >= 14 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58);
        styles.push(formats.get(String(id)) ?? (special ? 'unsupported' : ''));
      }
    },
  });
  return styles.length ? styles : [''];
}

function decimal(text: string, format: string): string {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[Ee]([+-]?\d+))?$/.exec(text);
  if (!match || text.length > 64 || Math.abs(Number(match[4] ?? 0)) > 64) fail('Check numeric cells in the worksheet.');
  if (format.length > 256) fail('Simplify the number formats in the worksheet.');
  // In Excel's locale syntax, the first $ in [$€-1809] is a marker.
  const currency = format.replace(/\[\$(?:€|EUR)?(?:-[\w-]+)?\]|€/gi, '');
  if (/\p{Sc}|USD|GBP|CAD|CHF|AUD|JPY|CNY/iu.test(currency)) fail('Use euro prices only.');
  if (format === 'unsupported' || /[%ydhs]/i.test(format.replace(/"[^"]*"|\[[^\]]*\]/g, ''))) {
    fail('Convert dates, times and percentages to plain text or decimal numbers.');
  }
  const digits = match[2] + (match[3] ?? '');
  const point = match[2].length + Number(match[4] ?? 0);
  const integer = point < 1 ? '0' : digits.slice(0, point).padEnd(point, '0');
  const fraction = ('0'.repeat(Math.max(0, -point)) + digits.slice(Math.max(0, point))).replace(/0+$/, '');
  const width = /^0{2,40}$/.test(format) ? format.length : 0;
  // Some exporters serialise 9.95 as 9.949999999999999. Shorten it only
  // when the two strings represent the exact same floating-point value.
  if (fraction.length > 2 && integer.length <= 6) {
    const value = Math.abs(Number(text));
    const short = value.toFixed(2);
    if (Number(short) === value) return match[1] + short.replace(/\.?0+$/, '');
  }
  return match[1] + integer.padStart(width, '0') + (fraction ? '.' + fraction : '');
}

function valueOf(cell: Cell, strings: string[], styles: string[], line: number): string {
  const { type, text, style } = cell;
  if (type === 'inlineStr' || type === 'str') return text;
  if (type === 's') {
    if (!/^\d+$/.test(text) || strings[Number(text)] === undefined) fail();
    return strings[Number(text)];
  }
  if (type !== 'n') fail(`Use text or numbers in Excel row ${line}.`);
  if (!text) return '';
  if (styles[style] === undefined) fail();
  return decimal(text.trim(), styles[style]);
}

function sheetRows(data: Uint8Array | undefined, strings: string[], styles: string[]): Row[] {
  const rows: Row[] = [];
  let line = 0;
  let record: string[] = [];
  let cell: Cell | undefined;
  let textSize = 0;
  let phonetic = false;
  let dataFound = false;
  xml(data, 'worksheet', {
    open(name, attrs, parent) {
      if (name === 'f') fail(`Excel row ${line} contains a formula. Paste values only.`);
      if (name === 'mergeCell') fail('Unmerge cells in the parts table.');
      if (name === 'sheetData') {
        if (dataFound) fail();
        dataFound = true;
      }
      if (name === 'row') {
        const next = attrs.r === undefined ? line + 1 : Number(attrs.r);
        if (parent !== 'sheetData' || !Number.isSafeInteger(next) || next <= line || next > 10_000) {
          fail('Use sequential Excel rows within the first 10,000 rows.');
        }
        line = next;
        record = [];
      }
      if (name === 'c') {
        if (parent !== 'row') fail();
        const ref = /^([A-Z]{1,3})([1-9]\d*)$/.exec(attrs.r);
        if (attrs.r && (!ref || Number(ref[2]) !== line)) fail();
        const column = ref ? [...ref[1]].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) : record.length + 1;
        if (column > MAX_COLUMNS) fail('Use at most 32 Excel columns (A to AF).');
        if (column <= record.length) fail();
        while (record.length < column - 1) record.push('');
        cell = { type: attrs.t ?? 'n', style: Number(attrs.s ?? 0), text: '', hasValue: false };
      }
      if (name === 'v' || name === 'is') {
        if (parent !== 'c' || !cell || cell.hasValue || (name === 'is') !== (cell.type === 'inlineStr')) fail();
        cell.hasValue = true;
      }
      if (name === 'rPh') phonetic = true;
    },
    text(value, parent) {
      if (cell?.hasValue && !phonetic && parent === (cell.type === 'inlineStr' ? 't' : 'v')) cell.text += value;
    },
    close(name) {
      if (name === 'rPh') phonetic = false;
      if (name === 'c' && cell) {
        const text = valueOf(cell, strings, styles, line);
        textSize += text.length;
        if (textSize > 256 * 1024 || text.length > 4096) fail('The worksheet contains too much text.');
        record.push(text);
        cell = undefined;
      }
      if (name === 'row' && record.some(value => value.trim())) {
        if (rows.length === MAX_ROWS) fail('Use at most 500 data rows plus a header.');
        rows.push({ line, record });
      }
    },
  });
  if (!dataFound || !rows.length) fail('The worksheet has no data.');
  return rows;
}

export function readWorkbook(bytes: Uint8Array): Workbook {
  try {
    const files = readArchive(bytes);
    const sheet = worksheet(files);
    const rows = sheetRows(sheet.data, sharedStrings(files.get('xl/sharedStrings.xml')), numberFormats(files.get('xl/styles.xml')));
    return { sheet: sheet.name, rows };
  } catch (error) {
    if (error instanceof CatalogueError) throw error;
    return fail();
  }
}
