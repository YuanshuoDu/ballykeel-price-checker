import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, role: 'staff' | 'garage' | 'lee') {
  await page.goto('/');
  const emails = { staff: 'staff@ballykeel.example', garage: 'oak@demo.example', lee: 'lee@demo.example' };
  await page.getByLabel('Email address').fill(emails[role]);
  await page.getByLabel('Password', { exact: true }).fill('BallykeelDemo2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(role === 'staff' ? /\/staff$/ : /\/trade$/);
}

function stockCard(page: Page, stock: 'all' | 'in-stock' | 'low' | 'empty') {
  return page.locator(`.inventory-metrics a[data-stock="${stock}"]`);
}

async function inventorySearch(page: Page, query: string) {
  await page.getByLabel('Search inventory').fill(query);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  return page.locator('.inventory-row');
}

async function saveStock(page: Page, mode: 'set' | 'adjust', quantity: number, reason: string) {
  await page.getByLabel('Adjustment type').selectOption(mode);
  await page.getByLabel('Quantity', { exact: true }).fill(String(quantity));
  await page.getByLabel('Reason', { exact: true }).fill(reason);
  const saved = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/staff/inventory');
  await page.getByRole('button', { name: 'Save stock' }).click();
  return (await saved).status();
}

test('staff add a part, sort inventory and confirm deletion while garages see the live catalogue', async ({
  page: staff, browser, baseURL,
}) => {
  const garage = await browser.newPage({ baseURL });
  const path = '/staff/inventory';
  const code = 'QA-1700';
  try {
    await signIn(garage, 'garage');
    await signIn(staff, 'staff');
    for (const action of ['new', 'delete']) {
      expect((await garage.request.get(path + '/' + action)).status()).toBe(403);
      expect((await staff.request.post(path + '/' + action, {
        headers: { origin: new URL(staff.url()).origin }, form: { csrf: 'invalid' },
      })).status()).toBe(403);
    }
    await staff.goto(path);
    await staff.getByLabel('Sort by').selectOption('stock-asc');
    await staff.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(staff.getByTestId('inventory-stock').first()).toHaveText('0');
    await staff.getByRole('link', { name: 'Add part' }).click();
    await staff.getByLabel('Part number', { exact: true }).fill(code);
    await staff.getByLabel('Description', { exact: true }).fill('Front brake pads for Ford Focus');
    await staff.getByLabel('List price (€ ex VAT)').fill('12.50');
    await staff.getByLabel('Starting stock').fill('4');
    await staff.getByLabel('Reason', { exact: true }).fill('Supplier delivery');
    await staff.getByRole('button', { name: 'Add part' }).click();
    await expect(staff.getByTestId('adjustment-stock')).toHaveText('4');
    await expect(staff.getByText('Part added to the catalogue.')).toBeVisible();
    await garage.goto('/trade?q=' + code);
    await expect(garage.locator('.stock-count')).toHaveText('4');
    await expect(garage.locator('.part-price strong')).toHaveText('€10.00');
    await garage.getByRole('button', { name: 'Add to cart' }).click();
    await expect(garage.locator('.part-row [role=status]')).toHaveText('1 in cart');
    await garage.goto('/cart');
    await expect(garage.locator('.cart-row').filter({ hasText: code })).toHaveCount(1);
    await staff.setViewportSize({ width: 360, height: 812 });
    const row = await inventorySearch(staff, code);
    await expect(row).toContainText('€12.50');
    await expect(row).toContainText('Low stock');
    expect(await staff.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const remove = staff.getByRole('link', { name: 'Delete part ' + code });
    await remove.click();
    await staff.getByRole('link', { name: 'Cancel', exact: true }).click();
    await expect(row).toHaveCount(1);
    await remove.click();
    await staff.getByLabel('Reason', { exact: true }).fill('Discontinued');
    await staff.getByRole('checkbox').check();
    await staff.getByRole('button', { name: 'Delete part' }).click();
    await expect(staff.getByText('Part deleted. Order history has been kept.')).toBeVisible();
    await expect(staff.getByRole('region', { name: 'Stock history' })).toContainText('Discontinued');
    await garage.reload();
    await expect(garage.locator('.cart-row').filter({ hasText: code })).toHaveCount(0);
    await garage.goto('/trade?q=' + code);
    await expect(garage.locator('.part-row')).toHaveCount(0);
  } finally {
    await garage.close();
  }
});

test('only staff with a valid token can update stock, and inventory filters distinguish low from empty', async ({
  page,
}) => {
  await signIn(page, 'garage');
  const path = '/staff/inventory';
  const propose = (csrf: string) => page.request.post(path, {
    headers: { origin: new URL(page.url()).origin },
    form: { csrf, partNumber: 'BAT-0096', expectedStock: '4', mode: 'set', quantity: '3', reason: 'Stock count' },
    maxRedirects: 0,
  });
  const garageToken = await page.locator('form[action="/logout"] [name="csrf"]').inputValue();
  expect((await page.request.get(path, { maxRedirects: 0 })).status()).toBe(403);
  expect((await propose(garageToken)).status()).toBe(403);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await signIn(page, 'staff');
  expect((await propose(garageToken)).status()).toBe(403);
  await expect(page.getByRole('link', { name: /^Low stock/ })).toHaveAttribute('href', '/staff/inventory?stock=low');
  await expect(page.getByRole('link', { name: /^Out of stock/ })).toHaveAttribute('href', '/staff/inventory?stock=empty');

  await page.getByRole('link', { name: 'Inventory', exact: true }).click();
  await expect(page.locator('.inventory-metrics a[data-stock]')).toHaveCount(4);
  await expect(page.locator('select[name="stock"]')).toHaveCount(0);
  await stockCard(page, 'low').click();
  const low = await inventorySearch(page, 'battery');
  await expect(low).toHaveCount(1);
  await expect(low).toContainText('BAT-0096');
  await expect(low.getByTestId('inventory-stock')).toHaveText('4');
  await page.getByRole('link', { name: 'Clear filters' }).click();
  await stockCard(page, 'empty').click();
  const empty = await inventorySearch(page, 'filter');
  await expect(empty).toHaveCount(1);
  await expect(empty).toContainText('FLT-0321');
  await expect(empty.getByTestId('inventory-stock')).toHaveText('0');
});

test('a type selected before the deferred filter script loads still selects its category', async ({ page }) => {
  await signIn(page, 'staff');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/part-filters.js', async route => {
    await gate;
    await route.continue();
  });
  const category = page.getByLabel('Category', { exact: true });
  const type = page.getByLabel('Part type', { exact: true });
  try {
    await page.goto('/staff/inventory', { waitUntil: 'commit' });
    await type.selectOption('Brake pads');
    await expect(category).toHaveValue('');
  } finally {
    release();
  }
  await expect(category).toHaveValue('Brakes');
  await expect(type).toHaveValue('Brake pads');
  await stockCard(page, 'in-stock').click();
  await expect(type).toHaveValue('Brake pads');
  await expect(page.locator('.inventory-row').first()).toContainText('Brake pads');
});

test('mobile inventory combines part types, stock cards, search and price order', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await signIn(page, 'staff');
  await page.goto('/staff/inventory');
  const catalogue = page.getByRole('region', { name: 'Catalogue stock' });
  const category = catalogue.getByLabel('Category', { exact: true });
  const type = catalogue.getByLabel('Part type', { exact: true });
  const sort = catalogue.getByLabel('Sort by');
  const query = catalogue.getByLabel('Search inventory');

  await type.selectOption('Brake pads');
  await expect(category).toHaveValue('Brakes');
  await category.selectOption('Filters');
  await expect(type).toHaveValue('');
  await type.selectOption('Cabin filters');
  await sort.selectOption('price-asc');
  const rows = await inventorySearch(page, 'filter');
  await expect(rows).toHaveCount(2);
  await expect(rows).toContainText(['FLT-0321', 'FLT-0312']);
  await expect(rows.first()).toContainText('Filters');
  await expect(rows.first()).toContainText('Cabin filters');
  expect(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  await stockCard(page, 'in-stock').click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('FLT-0312');
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
    category: 'Filters', type: 'Cabin filters', q: 'filter', sort: 'price-asc', stock: 'in-stock',
  });
  await expect(query).toHaveValue('filter');
  await expect(category).toHaveValue('Filters');
  await expect(type).toHaveValue('Cabin filters');
  await expect(sort).toHaveValue('price-asc');

  await catalogue.getByRole('link', { name: 'Clear filters' }).click();
  await expect(stockCard(page, 'all')).toHaveAttribute('aria-current', 'page');
  await expect(category).toHaveValue('');
  await expect(type).toHaveValue('');
  await expect(query).toHaveValue('');
  await expect(sort).toHaveValue('part');
  expect(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('staff changes reach desktop and mobile garages and a stale edit cannot overwrite a recount', async ({
  page: staff, browser, baseURL,
}) => {
  const code = 'ENG-4030';
  await signIn(staff, 'staff');
  await staff.goto('/staff/inventory');
  const part = await inventorySearch(staff, code);
  await part.getByRole('link', { name: 'Manage stock' }).click();
  const editor = staff.url();
  const stock = staff.getByTestId('adjustment-stock');
  const original = Number(await stock.innerText());
  expect(original).toBeGreaterThan(5);

  const stale = await staff.context().newPage();
  const garage = await browser.newPage({ baseURL });
  try {
    await stale.goto(editor);
    await expect(stale.getByTestId('adjustment-stock')).toHaveText(String(original));
    await signIn(garage, 'garage');
    await garage.goto(`/trade?q=${code}`);
    const row = garage.locator('.part-row').filter({ hasText: code });
    const count = row.locator('.stock-count');
    const add = row.getByRole('button', { name: 'Add to cart' });
    await expect(count).toBeVisible();
    await expect(count).toHaveText(String(original));
    await expect(row.locator('.stock-available')).toHaveText('In stock');

    expect(await saveStock(staff, 'adjust', 5 - original, 'Shelf recount')).toBe(303);
    await expect(stock).toHaveText('5');
    await expect(staff.getByRole('region', { name: 'Stock history' })).toContainText('Shelf recount');
    expect(await saveStock(stale, 'set', 12, 'Earlier count')).toBe(409);
    await expect(stale.getByRole('alert')).toContainText('Stock changed');

    await garage.setViewportSize({ width: 320, height: 720 });
    await garage.reload();
    await expect(count).toBeVisible();
    await expect(count).toHaveText('5');
    await expect(row.locator('.stock-low')).toBeVisible();
    await expect(row).toContainText('Only 5 left');
    await expect(add).toBeEnabled();
    expect(await garage.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

    expect(await saveStock(staff, 'set', 0, 'Last units sold at counter')).toBe(303);
    await expect(stock).toHaveText('0');
    await garage.reload();
    await expect(count).toHaveText('0');
    await expect(row.locator('.stock-empty')).toHaveText('Out of stock');
    await expect(add).toBeDisabled();
  } finally {
    await stale.close();
    await garage.close();
    await staff.goto(editor);
    if (Number(await stock.innerText()) !== original) {
      expect(await saveStock(staff, 'set', original, 'Restore sample stock')).toBe(303);
      await expect(stock).toHaveText(String(original));
    }
  }
});

test('a full cart line blocks another addition without reserving the available units', async ({ page }) => {
  await signIn(page, 'garage');
  const code = 'BRK-1390';
  await page.goto(`/trade?q=${code}`);
  const row = page.locator('.part-row').filter({ hasText: code });
  const add = row.getByRole('button', { name: 'Add to cart' });
  await expect(row.locator('.stock-count')).toHaveText('2');
  try {
    await add.click();
    await expect(row.getByRole('status')).toContainText('1 in cart');
    await expect(add).toBeEnabled();
    await add.click();
    await expect(row.getByRole('status')).toContainText('2 in cart');
    await expect(add).toBeDisabled();
    await expect(row.locator('.stock-count')).toHaveText('2');
  } finally {
    await page.goto('/cart');
    const line = page.locator('.cart-row').filter({ hasText: code });
    if (await line.count()) await line.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(line).toHaveCount(0);
  }
});

test('only one garage can claim the final unit, with one stock movement per order action', async ({
  page: staff, browser, baseURL,
}) => {
  const code = 'BRK-1390';
  const editor = '/staff/inventory?part=' + code;
  await signIn(staff, 'staff');
  await staff.goto(editor);
  await expect(staff.getByTestId('adjustment-stock')).toHaveText('2');
  expect(await saveStock(staff, 'set', 1, 'Prepare last unit')).toBe(303);
  const garages = [await browser.newPage({ baseURL }), await browser.newPage({ baseURL })];
  try {
    await Promise.all(garages.map(async (garage, index) => {
      await signIn(garage, index ? 'lee' : 'garage');
      await garage.goto('/trade?q=' + code);
      await expect(garage.locator('.stock-count')).toHaveText('1');
      await garage.getByRole('button', { name: 'Add to cart' }).click();
      await expect(garage.locator('.part-row [role=status]')).toHaveText('1 in cart');
      await garage.goto('/cart');
      await expect(garage.locator('.cart-row')).toContainText('1 in stock');
      await garage.getByRole('button', { name: 'Review order' }).click();
      await expect(garage).toHaveURL(/\/cart\/review$/);
    }));
    const responses = await Promise.all(garages.map(async garage => {
      const request = garage.waitForResponse(r => r.url().endsWith('/cart/checkout'));
      await garage.getByRole('button', { name: 'Place order' }).click();
      return (await request).status();
    }));
    expect([...responses].sort()).toEqual([303, 409]);
    const winner = garages[responses.indexOf(303)];
    const other = garages[responses.indexOf(409)];
    await expect(other.locator('.cart-row')).toContainText('0 in stock');
    await expect(other.getByRole('button', { name: 'Review order' })).toBeDisabled();
    await staff.goto(editor);
    await expect(staff.getByTestId('adjustment-stock')).toHaveText('0');
    const path = new URL(winner.url()).pathname;
    const movements = staff.locator('.inventory-event').filter({ has: staff.locator(`a[href="/staff${path}"]`) });
    await expect(movements).toHaveCount(1);
    await expect(movements).toContainText('Order placed');
    await expect(movements).toContainText('1 → 0');
    await winner.getByRole('button', { name: 'Cancel order' }).click();
    await staff.reload();
    await expect(movements).toHaveCount(2);
    await expect(movements.first()).toContainText('Order cancelled');
    await expect(movements.first()).toContainText('0 → 1');
    await other.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(other.locator('.cart-row')).toHaveCount(0);
    expect(await saveStock(staff, 'set', 2, 'Restore sample stock')).toBe(303);
  } finally {
    await Promise.all(garages.map(garage => garage.close()));
  }
});
