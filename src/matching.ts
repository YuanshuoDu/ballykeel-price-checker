export type Scope = 'all' | 'code' | 'description';
type Searchable = { partNumber: string; description: string };

function fold(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

// Keep aliases specific to catalogue words. A generic stemmer can damage model names.
const aliases = new Map([
  ['vw', 'volkswagen'], ['batteries', 'battery'], ['clutches', 'clutch'],
]);
for (const name of [
  'pad', 'brake', 'filter', 'blade', 'wiper', 'bulb', 'kit', 'clamp', 'disc',
  'belt', 'sensor', 'plug', 'pump', 'caliper', 'spring', 'shock', 'joint',
]) {
  aliases.set(name + 's', name);
}
const canonical = (word: string) => aliases.get(word) ?? word;

function measurements(text: string): string {
  return text
    .replace(/\b(\d+(?:\.\d+)?)[\s-]*(?:inch(?:es)?\b|in\b|["″”])/g, '$1in')
    .replace(/\b(\d+(?:\.\d+)?)\s+(ah|v|w|mm)\b/g, '$1$2');
}

function coversYear(description: string, year: number): boolean {
  // Only infer years from standalone ranges in descriptions, never from a part code.
  const range = /(?:^|[\s,(])((?:19|20)\d\d)\s*(?:[-‐‑–—−]|to)\s*((?:19|20)\d\d)(?=$|[\s,).])/g;
  for (const match of description.matchAll(range)) {
    if (year < Number(match[1]) || year > Number(match[2])) continue;
    const tail = description.slice(match.index + match[0].length);
    if (!/^(?:\.\d|\s*(?:mm|cm|kg|rpm|w|v|ah|inch|inches|in)\b)/.test(tail)) return true;
  }
  return false;
}

export function makeMatcher(query: string, scope: Scope): (part: Searchable) => number {
  const text = fold(query.trim());
  if (!text) return () => 3;
  const joined = text.replace(/\s+/g, '');
  const terms = (scope === 'code' ? text : measurements(text)).split(/\s+/);

  return (part) => {
    const code = scope === 'description' ? '' : fold(part.partNumber);
    // Omitted separators are optional. An explicitly typed separator stays literal.
    const compact = code.replace(/[._/-]/g, '');
    if (code === text) return 0;
    if (compact === joined) return 1;
    if (code.startsWith(text) || compact.startsWith(joined)) return 2;

    const description = scope === 'code' ? '' : fold(part.description);
    const words = measurements(description).match(/[a-z0-9]+(?:\.\d+)?/g) ?? [];
    const vocabulary = new Set(words.map(canonical));
    const matches = terms.every(term => {
      if (code.includes(term) || compact.includes(term) || vocabulary.has(canonical(term))) return true;
      // Match units as complete quantities so a request for 2V won't find 12V.
      if (/^\d+(?:\.\d+)?(?:in|ah|v|w|mm)$/.test(term)) return false;
      return description.includes(term) || (/^(?:19|20)\d{2}$/.test(term) && coversYear(description, +term));
    });
    return matches ? 3 : Infinity;
  };
}
