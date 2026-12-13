import { describe, expect, it } from 'vitest';
import { changeWarnings, type Part } from '../src/catalogue';

const original: Part = { partNumber: 'BLB-1', description: 'Headlamp bulb', listPriceCents: 1000, stock: 5 };

function update(changes: Partial<Part>, previous = original) {
  return changeWarnings({ part: { ...previous, ...changes }, previous, kind: 'updated' });
}

describe('catalogue review warnings', () => {
  it('flags a new zero price without treating zero opening stock as a drop', () => {
    const part = { ...original, stock: 0 };
    expect(changeWarnings({ kind: 'new', previous: null, part })).toEqual([]);
    expect(changeWarnings({ kind: 'new', previous: null, part: { ...part, listPriceCents: 0 } }))
      .toEqual(['Zero list price']);
  });

  it('shows a single price warning alongside a stock drop when both become zero', () => {
    expect(update({ listPriceCents: 0, stock: 0 })).toEqual(['Zero list price', 'Stock drops to zero']);
    expect(update({ stock: 0 })).toEqual(['Stock drops to zero']);
    expect(update({ stock: 1 })).toEqual([]);
  });

  it('includes exact 50% changes in either direction and excludes smaller changes', () => {
    expect(update({ listPriceCents: 1500 })).toEqual(['Price up 50% or more']);
    expect(update({ listPriceCents: 500 })).toEqual(['Price down 50% or more']);
    expect(update({ listPriceCents: 1499 })).toEqual([]);
    expect(update({ listPriceCents: 501 })).toEqual([]);
  });

  it('compares odd-cent prices without rounding the threshold', () => {
    const previous = { ...original, listPriceCents: 995 };
    expect(update({ listPriceCents: 1492 }, previous)).toEqual([]);
    expect(update({ listPriceCents: 1493 }, previous)).toEqual(['Price up 50% or more']);
    expect(update({ listPriceCents: 498 }, previous)).toEqual([]);
    expect(update({ listPriceCents: 497 }, previous)).toEqual(['Price down 50% or more']);
  });

  it('ignores existing zero values and avoids percentage changes from zero', () => {
    const previous = { ...original, listPriceCents: 0, stock: 0 };
    expect(changeWarnings({ kind: 'unchanged', previous, part: previous })).toEqual([]);
    expect(update({ description: 'Bulb' }, previous)).toEqual([]);
    expect(update({ listPriceCents: 1950, stock: 5 }, previous)).toEqual([]);
  });
});
