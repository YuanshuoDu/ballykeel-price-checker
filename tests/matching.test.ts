import { describe, expect, it } from 'vitest';
import { makeMatcher, type Scope } from '../src/matching';

function score(query: string, description: string, partNumber = 'BRK-1042', scope: Scope = 'all') {
  return makeMatcher(query, scope)({ partNumber, description });
}

describe('trade search matcher', () => {
  it('ranks literal codes, compact codes, prefixes and other matches without breaking ties', () => {
    const match = makeMatcher('z123', 'all');
    const ranks = ['Z123', 'Z-123', 'Z123-A', 'A000', 'B-Z123'].map(partNumber =>
      match({ partNumber, description: 'Fits the Z123' }));
    expect(ranks).toEqual([0, 1, 2, 3, 3]);
    expect(score('  ', 'Brake pads')).toBe(3);
    expect(score('brk 1042', 'Brake pads')).toBe(1);
    expect(score('brk10', 'Brake pads')).toBe(2);
  });

  it('requires all words in the selected fields and never ranks a hidden code', () => {
    const part = 'Front brake pads Citroën';
    expect(score('brk front CITROEN', part)).toBe(3);
    expect(score('brk front CITROEN', part, 'BRK-1042', 'description')).toBe(Infinity);
    expect(score('brk front CITROEN', part, 'BRK-1042', 'code')).toBe(Infinity);
    expect(score('1042 brk', part, 'BRK-1042', 'code')).toBe(3);
    expect(score('BRK-1042', 'Fits BRK-1042', 'BRK-1042', 'description')).toBe(3);
    expect(score('frnot', part)).toBe(Infinity);
  });

  it('keeps explicit punctuation literal', () => {
    for (const query of ['set_1', '_', '50%', "driver's"]) {
      expect(score(query, "Driver's kit, 50% larger", 'SET_1')).toBeLessThan(Infinity);
      expect(score(query, 'Drivers kit, 500 larger', 'SET-1')).toBe(Infinity);
    }
    expect(score('1.6', 'VW 1X6 TDI')).toBe(Infinity);
  });

  it('recognises model years in inclusive ranges with common dash styles and spaces', () => {
    for (const range of ['2015-2018', '2015 – 2018', '(2015—2018)', '2015 to 2018']) {
      const description = 'Front brake pads Ford Focus ' + range;
      for (const year of [2015, 2016, 2018]) expect(score(year + ' Focus brake', description)).toBe(3);
      expect(score('2019 Focus', description)).toBe(Infinity);
    }
    expect(score('2016', 'Hose', 'SKU-2015-2018')).toBe(Infinity);
    expect(score('2016', 'Fits SKU-2015-2018')).toBe(Infinity);
    expect(score('2016', 'Hose 2015-2018 mm')).toBe(Infinity);
    expect(score('2016', 'Hose 2015-2018mm')).toBe(Infinity);
    expect(score('2016', 'Hose 2015-2018.5 mm')).toBe(Infinity);
  });

  it('applies known aliases and plurals to descriptions only', () => {
    expect(score('Volkswagen filters', 'Oil filter VW 1.6 TDI')).toBe(3);
    expect(score('VW battery', 'Volkswagen batteries')).toBe(3);
    expect(score('batteries', 'Car battery')).toBe(3);
    expect(score('pads', 'Front brake pad')).toBe(3);
    expect(score('VW', 'Oil filter', 'VOLKSWAGEN-45')).toBe(Infinity);
  });

  it('equates common measurement formats while keeping quantities together', () => {
    expect(score('60 Ah 12 V', 'Car battery 12V 60Ah')).toBe(3);
    expect(score('12V 60Ah', 'Car battery 12 V 60 Ah')).toBe(3);
    expect(score('24"', 'Wiper blade 24 inch')).toBe(3);
    expect(score('24 inch', 'Wiper blade 24″')).toBe(3);
    expect(score('24-inch', 'Wiper blade 24 inches')).toBe(3);
    expect(score('12 V', '12 filters for Volkswagen')).toBe(Infinity);
    expect(score('2V', 'Car battery 12V')).toBe(Infinity);
    expect(score('4"', 'Wiper blade 24 inch')).toBe(Infinity);
  });
});
