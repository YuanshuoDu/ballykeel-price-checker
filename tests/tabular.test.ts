import { describe, expect, it } from 'vitest';
import { CatalogueError, MAX_CATALOGUE_BYTES, parseCatalogue } from '../src/catalogue';
import { columnOptions, convertRows, convertTable, parseDelimited, readDelimited } from '../src/tabular';

const header = 'part_number,description,list_price,stock';
const parse = (source: string) => parseDelimited(new TextEncoder().encode(source));

describe('delimited file conversion', () => {
  it('respects an Excel separator directive and keeps physical line numbers', () => {
    const { preview } = parse('sep=;\r\nSKU;Description;Price;Qty\r\nA;Bulb;0,50;2\r\nB;Bulb;;4');
    expect(preview.lines.get('A')).toEqual([3]);
    expect(preview.parts[0].listPriceCents).toBe(50);
    expect(preview.issues[0].line).toBe(4);
  });

  it('allows explicit column choices and rejects repeated, missing or misleading price columns', () => {
    const { rows, format } = readDelimited(new TextEncoder().encode(
      'Supplier;Code;SKU;Label;Amount;Count;Price incl VAT\nWholesaler;001;X;Wiper;9,99;5;12.29',
    ));
    expect(columnOptions(rows).every(option => option.match === null)).toBe(true);
    const converted = convertTable(rows, format, false, [1, 3, 4, 5]);
    expect(converted.preview.parts[0]).toEqual({ partNumber: '001', description: 'Wiper', listPriceCents: 999, stock: 5 });
    expect(converted.ignored).toContain('3 · SKU');
    for (const positions of [[1, 3, 4], [1, 1, 4, 5], [-1, 3, 4, 5], [2, 3, 4, 7]]) {
      expect(() => convertTable(rows, format, false, positions)).toThrow('different source column');
    }
    expect(() => convertTable(rows, format, false, [1, 3, 6, 5])).toThrow('excluding VAT');
  });

  it('keeps canonical CSV results identical to the strict parser', () => {
    const source = [header, 'A,Filter,9.95,30', 'A,Filter,10,20', 'B,Lamp,,2'].join('\r\n');
    const result = parse(source);
    expect(result.format).toBe('UTF-8 · Comma');
    expect(result.preview).toEqual(parseCatalogue(source));
    expect(result.normalized).toBe(0);
    expect(result.ignored).toEqual([]);
  });

  it('explains reordered aliases, ignored columns and normalized valid rows', () => {
    const result = parse([
      '\uFEFFStock on hand;Unit price (€);SKU;Product Description;Supplier',
      '4.00;€ 12,45;00012;"Brake pads, front; left";ABC',
      '2;2.50;B;Bulb;XYZ',
      '1;2,60 EUR;b;Bulb;XYZ',
      'bad;€ 4,25;B;Bulb;XYZ',
    ].join('\n'));
    expect(result.format).toBe('UTF-8 · Semicolon');
    expect(result.columns).toEqual([
      { header: 'Stock on hand', field: 'stock' },
      { header: 'Unit price (€)', field: 'list_price' },
      { header: 'SKU', field: 'part_number' },
      { header: 'Product Description', field: 'description' },
    ]);
    expect(result.ignored).toEqual(['Supplier']);
    expect(result.normalized).toBe(2);
    expect(result.preview.parts).toEqual([
      { partNumber: '00012', description: 'Brake pads, front; left', listPriceCents: 1245, stock: 4 },
      { partNumber: 'B', description: 'Bulb', listPriceCents: 260, stock: 1 },
    ]);
    expect(result.preview.lines.get('B')).toEqual([3, 4]);
    expect(result.preview.duplicateCount).toBe(1);
    expect(result.preview.issues).toEqual([{ line: 5, message: expect.stringContaining('stock') }]);
  });

  it('keeps original line numbers for multiline records after blank rows and delimiter-only rows', () => {
    const { preview, format } = parse([
      '', 'Part No.|Item Name|List Price ex VAT|Qty',
      '|| |', 'fx-7|"First', 'line, followed by a | pipe"|EUR 4.25|2',
      '', 'BAD|"A second', 'description"|1,200|1',
      'FX-7|Replacement|9,9|2,0',
    ].join('\r\n'));
    expect(format).toBe('UTF-8 · Pipe');
    expect(preview.lines.get('FX-7')).toEqual([4, 9]);
    expect(preview.issues).toEqual([{ line: 7, message: expect.stringContaining('list price') }]);
    expect(preview.parts[0]).toMatchObject({ listPriceCents: 990, stock: 2 });
  });

  for (const order of ['LE', 'BE']) {
    it(`reads a UTF-16${order} tab file with a byte order mark`, () => {
      const text = '\uFEFFItem code\tPart Name\tPrice EUR\tQuantity\r\n001\tCafé lamp 💡\t"1,20"\t2.0';
      const bytes = Buffer.from(text, 'utf16le');
      const result = parseDelimited(order === 'LE' ? bytes : bytes.swap16());
      expect(result.format).toBe(`UTF-16${order} · Tab`);
      expect(result.preview.parts).toEqual([
        { partNumber: '001', description: 'Café lamp 💡', listPriceCents: 120, stock: 2 },
      ]);
    });
  }

  it('rejects invalid byte sequences instead of inserting replacement characters', () => {
    expect(() => parseDelimited(new Uint8Array([0xc3, 0x28]))).toThrow('UTF-8');
    expect(() => parseDelimited(new Uint8Array([0xfe, 0xff, 0x00]))).toThrow('UTF-16');
    expect(() => parseDelimited(new Uint8Array([0xff, 0xfe, 0x00, 0xd8]))).toThrow('UTF-16');
  });

  it('accepts explicit decimal marks but never guesses ambiguous groups, VAT or currencies', () => {
    const { preview, normalized } = parse([
      header, 'A,Lamp,"€1,234.56",4', 'B,Lamp,"1.234,56 EUR",1', 'C,Lamp,"1,200",4',
      'D,Lamp,1.200,4', 'E,Lamp,1.00,"1,000"', 'F,Lamp,$45,2', 'G,Lamp,1,200,4',
      'H,Lamp,5,1.25', 'I,Lamp,EUR 2.00 €,4', 'J,Lamp,4,0.000',
    ].join('\n'));
    expect(preview.parts.map(part => part.listPriceCents)).toEqual([123456, 123456]);
    expect(preview.issues.map(issue => issue.line)).toEqual([4, 5, 6, 7, 8, 9, 10, 11]);
    expect(normalized).toBe(2);
    for (const title of ['Price incl VAT', 'Unit Price USD', 'Cost']) {
      expect(() => parse(`SKU,Name,${title},Qty`)).toThrow('list_price');
    }
  });

  it('stops on competing aliases, duplicate headers, missing headers and bad quotes', () => {
    expect(() => parse('Part No.,Name,Price,Qty,SKU')).toThrow('Columns 1 and 5 both map to part_number');
    expect(() => parse(header + ',Price')).toThrow('both map to list_price');
    expect(() => parse(header + ',Note,NOTE')).toThrow('duplicates an earlier header');
    expect(() => parse('SKU,Name,Price')).toThrow('stock');
    expect(() => parse('')).toThrow(CatalogueError);
    expect(() => parse(header + '\nA,"Unclosed,12,9')).toThrow(CatalogueError);
  });

  it('bounds the original bytes, number of data rows and width of every row', () => {
    const complete = header + '\n' + 'A,B,1,1\n'.repeat(500);
    expect(parse(complete).preview.validRows).toBe(500);
    expect(() => parse(complete + 'C,D,2,2\n"unclosed')).toThrow('500 data rows');
    expect(() => parseDelimited(new Uint8Array(MAX_CATALOGUE_BYTES + 1))).toThrow('128 KB');
    const extra = Array.from({ length: 28 }, (_, i) => ',Note' + i).join('');
    expect(parse(header + extra).ignored).toHaveLength(28);
    expect(() => parse(header + extra + ',Extra')).toThrow('32 columns');
    expect(() => parse(header + '\nA,B,1,1' + extra + ',X')).toThrow('32 columns');
  });
});

describe('spreadsheet row conversion', () => {
  it('keeps sheet row numbers and preserves missing trailing values as row errors', () => {
    const result = convertRows([
      { line: 2, record: ['', ''] },
      { line: 6, record: ['SKU', 'Name', 'Price', 'Quantity', 'Notes'] },
      { line: 10, record: ['00013', 'Bulb', 'EUR 3.40', '12.0'] },
      { line: 15, record: ['00456', 'Fuse', '1.50'] },
      { line: 21, record: ['00013', 'Bulb', '4.50', '7', 'Revised', ''] },
      { line: 23, record: ['00013', 'Bulb', '6.00', '2', '', 'Misplaced data'] },
    ], 'Excel · Parts');
    expect(result.format).toBe('Excel · Parts');
    expect(result.ignored).toEqual(['Notes']);
    expect(result.normalized).toBe(1);
    expect(result.preview.lines.get('00013')).toEqual([10, 21]);
    expect(result.preview.parts).toEqual([{ partNumber: '00013', description: 'Bulb', listPriceCents: 450, stock: 7 }]);
    expect(result.preview.issues).toEqual([
      { line: 15, message: '00456 is missing a stock quantity.' },
      { line: 23, message: expect.stringContaining('spreadsheet headers') },
    ]);
  });

  it('enforces the same bounds on workbook rows and columns', () => {
    const title = { line: 1, record: header.split(',') };
    const rows = Array.from({ length: 501 }, (_, i) => ({ line: i + 2, record: ['A', 'B', '1', '1'] }));
    expect(() => convertRows([title, ...rows], 'Excel')).toThrow('500 data rows');
    expect(() => convertRows([title, { line: 2, record: Array(33).fill('X') }], 'Excel')).toThrow('32 columns');
  });
});
