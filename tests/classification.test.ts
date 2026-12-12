import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { categories, classify, makes, typesByCategory } from '../src/classification';

function sampleCatalogue() {
  const db = new DatabaseSync(':memory:');
  try {
    for (const migration of ['0001_schema', '0002_demo_data', '0003_search_examples']) {
      db.exec(readFileSync(`migrations/${migration}.sql`, 'utf8'));
    }
    return db.prepare('SELECT description FROM parts').all().map(row => classify(String(row.description)));
  } finally {
    db.close();
  }
}

describe('description classification', () => {
  it('distinguishes every part type and make across the 40 sample parts', () => {
    const parts = sampleCatalogue();
    expect(parts).toHaveLength(40);
    const byCategory: Record<string, Record<string, number>> = {};
    const byMake: Record<string, number> = {};
    for (const { category, partType, make } of parts) {
      const counts: Record<string, number> = byCategory[category] ??= {};
      counts[partType] = (counts[partType] ?? 0) + 1;
      byMake[make] = (byMake[make] ?? 0) + 1;
    }
    expect(byCategory).toEqual({
      Brakes: { 'Brake pads': 4, 'Brake discs': 2, 'Brake calipers': 1 },
      Filters: { 'Oil filters': 2, 'Air filters': 2, 'Cabin filters': 2, 'Fuel filters': 1 },
      Electrical: { Batteries: 2, Bulbs: 1, 'Spark plugs': 1, Alternators: 1, 'Starter motors': 1 },
      Engine: { 'Timing belts': 1, 'Water pumps': 1, Coolants: 1, 'Engine oils': 1, 'Auxiliary belts': 1 },
      Exhaust: { 'Exhaust clamps': 1, Silencers: 1, 'Exhaust mounts': 1 },
      Suspension: { 'Shock absorbers': 1, 'Coil springs': 1, 'Ball joints': 1, 'Control arms': 1, 'Tie rod ends': 1 },
      Transmission: { 'Clutch kits': 2, 'Gearbox mounts': 1, Flywheels: 1 },
      Wipers: { 'Wiper blades': 3 },
    });
    expect(byMake).toEqual({ Ford: 9, Volkswagen: 8, Toyota: 6, BMW: 3, Nissan: 3, Renault: 1, Skoda: 1, '': 9 });
  });

  it('exposes consistent dropdown options for classified and unknown parts', () => {
    expect(categories).toEqual([
      'Brakes', 'Filters', 'Electrical', 'Engine', 'Exhaust', 'Suspension', 'Transmission', 'Wipers', 'Other',
    ]);
    expect(new Set(makes).size).toBe(makes.length);
    for (const make of makes) expect(classify('Clip for ' + make).make).toBe(make);
    for (const category of categories) {
      const labels = typesByCategory[category];
      expect(labels.length).toBeGreaterThan(0);
      expect(new Set(labels).size).toBe(labels.length);
    }
    for (const { category, partType, make } of [...sampleCatalogue(), classify('Unknown')]) {
      expect(typesByCategory[category]).toContain(partType);
      if (make) expect(makes).toContain(make);
    }
  });

  it('recognises cabin filter and make aliases without confusing engine air filters', () => {
    for (const label of ['Cabin air', 'Pollen', 'AIR-CON', 'Air conditioning', 'Aircon', 'A/C']) {
      expect(classify(`${label}  filter vW Polo`)).toEqual({
        category: 'Filters', partType: 'Cabin filters', make: 'Volkswagen',
      });
    }
    expect(classify('Engine air-filter Škoda')).toEqual({ category: 'Filters', partType: 'Air filters', make: 'Skoda' });
    expect(classify('Fuel Filter CITROEN C4').make).toBe('Citroën');
  });

  it('prioritises specific phrases over shared words in supplier descriptions', () => {
    expect(classify('Engine oil filter').partType).toBe('Oil filters');
    expect(classify('Gearbox oil filter').partType).toBe('Transmission filters');
    expect(classify('Gearbox oil 75W-90').category).toBe('Transmission');
    expect(classify('Automatic transmission fluid').category).toBe('Transmission');
    expect(classify('Brake light bulb').partType).toBe('Bulbs');
    expect(classify('Rear brake calliper').partType).toBe('Brake calipers');
    expect(classify('Starter battery').partType).toBe('Batteries');
  });

  it('keeps broad legacy categories and avoids guessing a make from the model or a substring', () => {
    expect(classify('Clutch cable').category).toBe('Transmission');
    expect(classify('Brake hose').category).toBe('Brakes');
    expect(classify('Front filter').partType).toBe('Other filters');
    expect(classify('Air filter Ford / Toyota').make).toBe('Ford');
    for (const label of ['', 'Clip Focus', 'Oxford kit', 'Absorbent pad', 'Prototype 12V']) {
      expect(classify(label)).toEqual({ category: 'Other', partType: 'Other parts', make: '' });
    }
  });
});
