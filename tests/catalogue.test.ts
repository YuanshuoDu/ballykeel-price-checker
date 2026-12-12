import { describe, expect, it } from 'vitest';
import { CatalogueError, MAX_CATALOGUE_BYTES, parseCatalogue } from '../src/catalogue';

const HEADER = 'part_number,description,list_price,stock';

describe('parseCatalogue', () => {
  it('skips bad rows, keeps the last valid duplicate and uses integer cents', () => {
    const preview = parseCatalogue([
      HEADER,
      'BRK-1042,Front brake pads,48.50,22',
      'EXH-7710,Exhaust clamp 50mm,,15',
      'brk-1042,Front brake pads,52.00,21',
      'BRK-1042,Incomplete replacement,,2',
      'WPR-2400,Wiper blade 24 inch,14.20,0',
    ].join('\n'));

    expect(preview).toEqual({
      validRows: 3,
      duplicateCount: 1,
      issues: [
        { line: 3, message: expect.stringContaining('list price') },
        { line: 5, message: expect.stringContaining('list price') },
      ],
      parts: [
        { partNumber: 'BRK-1042', description: 'Front brake pads', listPriceCents: 5200, stock: 21 },
        { partNumber: 'WPR-2400', description: 'Wiper blade 24 inch', listPriceCents: 1420, stock: 0 },
      ],
    });
  });

  it('handles a BOM, quoted commas, escaped quotes and exact CRLF line numbers', () => {
    const preview = parseCatalogue([
      '\uFEFF' + HEADER,
      '',
      'WPR-2400,"Wiper blade, 24""',
      'retail pack",14.2,0',
      'FLT-0310,Oil filter,9.95,-1',
      'BAT-0075,Battery,112.00',
    ].join('\r\n'));

    expect(preview.parts).toEqual([
      { partNumber: 'WPR-2400', description: 'Wiper blade, 24"\nretail pack', listPriceCents: 1420, stock: 0 },
    ]);
    expect(preview.issues.map(({ line }) => line)).toEqual([5, 6]);
  });

  it('accepts reordered headers and rejects unknown or duplicate headers', () => {
    expect(parseCatalogue('stock,list_price,description,part_number\n1,0.29,Washer,WSH-1').parts)
      .toEqual([{ partNumber: 'WSH-1', description: 'Washer', listPriceCents: 29, stock: 1 }]);
    expect(() => parseCatalogue('part_number,description,list_price,description'))
      .toThrow('Use exactly these columns');
    expect(() => parseCatalogue(HEADER + ',price')).toThrow('Use exactly these columns');
  });

  it('rejects invalid numbers and reports a valid empty result for a header-only file', () => {
    const preview = parseCatalogue([
      HEADER,
      'BAD-01,Negative price,-2,5',
      'BAD-02,Fractional cent,2.001,5',
      'BAD-03,Fractional quantity,0,1.5',
      'BAD-04,Exponent,2e2,1',
      'BAD-05,Thousands separator,"1,200.00",1',
    ].join('\n'));

    expect(preview.parts).toEqual([]);
    expect(preview.issues.map(({ line }) => line)).toEqual([2, 3, 4, 5, 6]);
    expect(parseCatalogue(HEADER)).toEqual({ parts: [], issues: [], duplicateCount: 0, validRows: 0 });
  });

  it('rejects corrupted quoting and caps file size and row count', () => {
    expect(() => parseCatalogue(HEADER + '\nBAD-01,"Unclosed quoted field,2,5'))
      .toThrow(CatalogueError);
    expect(() => parseCatalogue('€'.repeat(MAX_CATALOGUE_BYTES / 2)))
      .toThrow('no larger than 128 KB');
    expect(() => parseCatalogue(HEADER + '\n' + 'BRK-1042,Brake pads,2.10,5\n'.repeat(501)))
      .toThrow('no more than 500 data rows');
  });

  it('keeps the first physical line of a rejected multiline record after blank lines', () => {
    const preview = parseCatalogue([
      '', '  ', HEADER, '\t', '', 'A,"Broken', 'price",,3', '', 'B,No stock,1,-1',
    ].join('\r\n'));
    expect(preview.issues.map(({ line }) => line)).toEqual([6, 9]);
  });

  it('counts data rows only and stops parsing as soon as the limit is exceeded', () => {
    const full = HEADER + '\n' + '\n'.repeat(5000) + 'A,Filter,2,1\n'.repeat(500);
    expect(parseCatalogue(full).validRows).toBe(500);
    expect(() => parseCatalogue(full + 'X,Extra,2,1\n"unclosed'))
      .toThrow('no more than 500 data rows');
  });

  it('rejects a null character before SQLite can truncate a replacement description', () => {
    const preview = parseCatalogue(HEADER + '\nA,Oil filter,8,2\nA,Air\0 filter,4,0');
    expect(preview.issues).toEqual([{ line: 3, message: expect.stringContaining('null character') }]);
    expect(preview.parts).toEqual([
      { partNumber: 'A', description: 'Oil filter', listPriceCents: 800, stock: 2 },
    ]);
  });
});
