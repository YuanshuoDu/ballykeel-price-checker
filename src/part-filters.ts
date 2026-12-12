import { categories, typesByCategory, type Category } from './classification.js';
import { h } from './html.js';

function option(value: string, label: string, selected: string): string {
  return `<option value="${h(value)}"${selected === value ? ' selected' : ''}>${h(label)}</option>`;
}

export function filterSelect(name: string, label: string, selected: string, options: string[][]): string {
  return `<div class="field">
    <label for="${name}">${label}</label>
    <select id="${name}" name="${name}">
      ${options.map(([value, text]) => option(value, text, selected)).join('')}
    </select>
  </div>`;
}

// Keep the same groups and labels in the trade catalogue and staff inventory.
export function partFilters(
  { category, partType }: { category: Category | ''; partType: string },
  counts: { categories: ReadonlyMap<string, number>; types: ReadonlyMap<string, number> },
) {
  const available = categories.filter(c => counts.categories.has(c) || c === category);
  const groups = available.map(c => {
    const types = typesByCategory[c].filter(t => counts.types.has(t) || t === partType);
    return types.length ? `<optgroup label="${h(c)}">${types.map(t => option(t, t, partType)).join('')}</optgroup>` : '';
  }).join('');
  return `${filterSelect('category', 'Category', category, [['', 'All categories'], ...available.map(c => [c, c])])}
    <div class="field">
      <label for="part-type">Part type</label>
      <select id="part-type" name="type">
        <option value="">All types</option>
        ${groups}
      </select>
    </div>`;
}
