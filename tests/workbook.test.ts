import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { CatalogueError } from '../src/catalogue';
import { readWorkbook } from '../src/workbook';

const sheetNS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relNS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const sheet = '<sheet name="Parts &amp; prices" sheetId="2" r:id="rId3"/>';
const target = 'worksheets/sheet2.xml';
const cells = '<row r="1"><c r="A1" t="inlineStr"><is><t>Part number</t></is></c></row>';

function workbook(rows: string, options: {
  sheets?: string; target?: string; strings?: string; styles?: string; after?: string; extra?: string;
} = {}) {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8('<Types/>'),
    'xl/workbook.xml': strToU8(`<workbook xmlns="${sheetNS}" xmlns:r="${relNS}"><sheets>${options.sheets ?? sheet}</sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId3" Type="${relNS}/worksheet" Target="${options.target ?? target}"/>
    </Relationships>`),
    'xl/worksheets/sheet2.xml': strToU8(`<worksheet xmlns="${sheetNS}"><sheetData>${rows}</sheetData>${options.after ?? ''}</worksheet>`),
  };
  if (options.strings) files['xl/sharedStrings.xml'] = strToU8(options.strings);
  if (options.styles) files['xl/styles.xml'] = strToU8(options.styles);
  if (options.extra) files['xl/extra.xml'] = strToU8(options.extra);
  return zipSync(files);
}

describe('Excel catalogue input', () => {
  it('reads physical row numbers, sparse cells, rich text and shared strings from an Excel export', () => {
    const bytes = workbook(`
      <row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="s"><v>1</v></c></row>
      <row r="3"><c r="C3"/></row>
      <row r="6"><c r="B6" t="s"><v>2</v></c><c r="D6"><v>0</v></c></row>`, {
      strings: `<sst xmlns="${sheetNS}"><si><t>Code</t></si><si><t>Description</t></si>
        <si><r><t xml:space="preserve">Oil &amp; </t></r><r><t>air</t></r><rPh><t>phonetic hint</t></rPh></si></sst>`,
    });
    expect(readWorkbook(bytes)).toEqual({
      sheet: 'Parts & prices',
      rows: [{ line: 2, record: ['Code', 'Description'] }, { line: 6, record: ['', 'Oil & air', '', '0'] }],
    });
  });

  it('handles openpyxl absolute targets, inline text, padded codes and double precision exports', () => {
    const bytes = workbook(`${cells}
      <row r="2"><c r="A2" s="1" t="n"><v>35</v></c><c r="B2" t="inlineStr"><is><t>Focus &#x2013; rear</t></is></c>
        <c r="C2" t="n"><v>9.949999999999999</v></c><c r="D2"><v>123E+1</v></c></row>
      <row r="4"><c r="A4" t="inlineStr"><is><t>000013</t></is></c><c r="C4"><v>9.951</v></c><c r="D4"><v>5e-3</v></c></row>`, {
      target: '/xl/' + target,
      styles: `<styleSheet xmlns="${sheetNS}"><numFmts><numFmt numFmtId="164" formatCode="000000"/></numFmts>
        <cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`,
    });
    expect(readWorkbook(bytes).rows).toEqual([
      { line: 1, record: ['Part number'] },
      { line: 2, record: ['000035', 'Focus – rear', '9.95', '1230'] },
      { line: 4, record: ['000013', '', '9.951', '0.005'] },
    ]);
  });

  it('accepts 500 data rows, including column AF, and rejects one more row', () => {
    const rows = Array.from({ length: 500 }, (_, i) => `<row r="${i + 2}"><c r="AF${i + 2}"><v>${i}</v></c></row>`).join('');
    const result = readWorkbook(workbook(cells + rows));
    expect(result.rows).toHaveLength(501);
    expect(result.rows[500].record).toEqual([...Array(31).fill(''), '499']);
    expect(() => readWorkbook(workbook(cells + rows + '<row r="502"><c><v>0</v></c></row>'))).toThrow(/500 data rows/);
  });

  it.each([
    ['formula with a cached result', '<row><c><f>1+1</f><v>2</v></c></row>'],
    ['nonexistent shared string', '<row><c t="s"><v>5</v></c></row>'],
    ['spreadsheet error', '<row><c t="e"><v>#N/A</v></c></row>'],
    ['duplicate value', '<row><c><v>9</v><v>95</v></c></row>'],
    ['inconsistent cell type', '<row><c t="inlineStr"><v>5</v></c></row>'],
    ['duplicate cell', '<row><c r="A1"/><c r="A1"><v>1</v></c></row>'],
    ['unmatched row number', '<row><c r="B2"><v>2</v></c></row>'],
    ['column AG', '<row><c r="AG1"><v>1</v></c></row>'],
    ['sparse row', '<row r="1048576"><c><v>1</v></c></row>'],
    ['truncated XML', '<row r="3">'],
  ])('rejects %s with an actionable catalogue error', (_, rows) => {
    expect(() => readWorkbook(workbook(rows))).toThrow(CatalogueError);
    expect(() => readWorkbook(workbook(rows))).toThrow(/export it as CSV/);
  });

  it('rejects ambiguous sheets, external targets, merged cells and date serials', () => {
    expect(() => readWorkbook(workbook(cells, { sheets: sheet + sheet }))).toThrow(/one visible worksheet/);
    expect(() => readWorkbook(workbook(cells, { sheets: sheet.replace('<sheet ', '<sheet state="hidden" ') })))
      .toThrow(/one visible worksheet/);
    expect(() => readWorkbook(workbook(cells, { target: 'https://invalid.example/workbook.xml' }))).toThrow(CatalogueError);
    expect(() => readWorkbook(workbook(cells, { after: '<mergeCells><mergeCell ref="A1:B1"/></mergeCells>' })))
      .toThrow(/Unmerge/);
    expect(() => readWorkbook(workbook('<row><c><v>43124</v></c></row>', {
      styles: '<styleSheet><cellXfs><xf numFmtId="14"/></cellXfs></styleSheet>',
    }))).toThrow(/Convert dates/);
  });

  it('distinguishes euro locale markers from explicit foreign currencies', () => {
    const price = (code: string) => readWorkbook(workbook('<row><c><v>12.55</v></c></row>', {
      styles: `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="${code} #,##0.00"/></numFmts>
        <cellXfs><xf numFmtId="164"/></cellXfs></styleSheet>`,
    })).rows[0].record;
    expect(price('[$€-1809]')).toEqual(['12.55']);
    expect(price('€')).toEqual(['12.55']);
    expect(() => price('[$$-409]')).toThrow(/euro prices/);
    expect(() => price('£')).toThrow(/euro prices/);
  });

  it('rejects document types and repeated references that expand into too much text', () => {
    expect(() => readWorkbook(workbook(cells, { strings: '<!DOCTYPE sst><sst/>' }))).toThrow(/document types/);
    const rows = '<row><c t="s"><v>0</v></c></row>'.repeat(65);
    const strings = '<sst><si><t>' + 'A'.repeat(4096) + '</t></si></sst>';
    expect(() => readWorkbook(workbook(rows, { strings }))).toThrow(/too much text/);
  });

  it('bounds compressed and expanded bytes and rejects truncated or corrupt archives', () => {
    expect(() => readWorkbook(new Uint8Array(128 * 1024 + 1))).toThrow(/128 KB/);
    expect(() => readWorkbook(workbook(cells, { extra: ' '.repeat(2 * 1024 * 1024) }))).toThrow(/expanded Excel/);
    const bytes = workbook(cells);
    expect(() => readWorkbook(bytes.subarray(0, bytes.length - 1))).toThrow(CatalogueError);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const directory = view.getUint32(bytes.length - 6, true);
    bytes[directory + 16] ^= 1; // Inconsistent local and central checksums.
    expect(() => readWorkbook(bytes)).toThrow(CatalogueError);
    bytes[14] ^= 1; // Both checksums match but the entry content does not.
    expect(() => readWorkbook(bytes)).toThrow(CatalogueError);
  });
});
