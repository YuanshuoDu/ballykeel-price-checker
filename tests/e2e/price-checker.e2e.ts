import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

const password = 'BallykeelDemo2026!';
const staffEmail = 'staff@ballykeel.example';
const csvHeader = 'part_number,description,list_price,stock';
const garages = [
  { email: 'harbour@demo.example', name: 'Harbour Motors', price: '€46.80' },
  { email: 'lee@demo.example', name: 'Lee Auto Repairs', price: '€44.20' },
  { email: 'oak@demo.example', name: 'Oak Bodyworks', price: '€41.60' },
];

async function signIn(page: Page, email: string, credential = password) {
  await page.goto('/');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(credential);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function search(page: Page, query: string) {
  await page.getByLabel('Part number or description').fill(query);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page).toHaveURL(/\/trade\?q=/);
}

async function priceRange(page: Page, min: string, max: string) {
  await page.getByLabel('Min price (€)', { exact: true }).fill(min);
  await page.getByLabel('Max price (€)', { exact: true }).fill(max);
}

async function offerCsv(page: Page, contents: string, name = 'catalogue.csv') {
  await page.getByLabel('Catalogue CSV').setInputFiles({
    name,
    mimeType: 'text/csv',
    buffer: Buffer.from(contents, 'utf8'),
  });
  await page.getByRole('button', { name: 'Preview upload' }).click();
}

async function setTier(staff: Page, accountId: string, tier: string) {
  const form = staff.locator(`form[action="/staff/customers/${accountId}/tier"]`);
  await form.getByRole('combobox').selectOption({ label: tier });
  await form.getByRole('button', { name: 'Save level' }).click();
  await expect(form.locator('[name="previousTier"]')).toHaveValue(tier);
}

async function undoUpload(staff: Page) {
  const confirm = staff.getByRole('button', { name: 'Confirm undo' });
  await expect(confirm).toBeHidden();
  await staff.getByText('Undo last upload', { exact: true }).click();
  await confirm.click();
  await expect(staff.getByText('Undo last upload', { exact: true })).toHaveCount(0);
}

async function prepareImport(staff: Page, ...rows: string[]) {
  await staff.goto('/staff');
  await offerCsv(staff, [csvHeader, ...rows].join('\n'));
  return previewFields(staff);
}

async function previewFields(staff: Page) {
  const form = staff.locator('form[action="/staff/import"]');
  return {
    previewId: await form.locator('[name="previewId"]').inputValue(),
    csrf: await form.locator('[name="csrf"]').inputValue(),
  };
}

async function staffPost(staff: Page, path: string, form: Record<string, string>) {
  const response = await staff.request.post(path, {
    headers: { origin: new URL(staff.url()).origin },
    form,
    maxRedirects: 0,
  });
  return response.status();
}

test('requires a valid login and ends the session at sign-out', async ({ page }) => {
  await page.goto('/trade?q=BRK-1042');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('€46.80', { exact: true })).toHaveCount(0);

  await signIn(page, garages[0].email, 'incorrect-password');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();

  await signIn(page, garages[0].email);
  await expect(page).toHaveURL(/\/trade$/);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.goto('/trade?q=BRK-1042');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

for (const garage of garages) {
  test(`${garage.name} sees only its own account and trade price`, async ({ page }) => {
    await signIn(page, garage.email);
    await expect(page).toHaveURL(/\/trade$/);

    await search(page, 'brk-1042');
    await expect(page.getByText(garage.name, { exact: true }).first()).toBeVisible();
    const rows = page.locator('.part-row');
    await expect(rows).toContainText('BRK-1042');
    await expect(page.getByText(garage.price, { exact: true })).toBeVisible();
    await expect(page.getByText('In stock', { exact: true })).toBeVisible();
    const result = await page.content();
    expect(result).not.toContain('€52.00');
    for (const other of garages.filter((account) => account !== garage)) {
      expect(result).not.toContain(other.price);
      expect(result).not.toContain(other.name);
      expect(result).not.toContain(other.email);
    }

    await search(page, 'wiper blade');
    await expect(rows.filter({ hasText: 'WPR-2400' })).toContainText('Out of stock');

    const ownPrice = garage.price.slice(1);
    await priceRange(page, ownPrice, ownPrice);
    await search(page, 'brk1042');
    await expect(rows).toContainText(garage.price);
    const otherPrice = (garage === garages[0] ? garages[2] : garages[0]).price.slice(1);
    await priceRange(page, otherPrice, otherPrice);
    await search(page, 'brk1042');
    await expect(rows).toHaveCount(0);

    const staffPage = await page.request.get('/staff', { maxRedirects: 0 });
    expect(staffPage.status()).toBe(403);
    expect((await page.request.get('/staff/sample.csv')).status()).toBe(403);
    const csrf = await page.locator('form[action="/logout"] [name="csrf"]').inputValue();
    const staffMutation = await staffPost(page, '/staff/customers/oak/tier', {
      csrf, previousTier: 'Gold', tier: 'Bronze',
    });
    expect(staffMutation).toBe(403);
  });
}

test('a garage can browse, search and clear stock filters on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await signIn(page, garages[0].email);
  const rows = page.locator('.part-row');
  const inStock = page.getByRole('checkbox', { name: 'In stock only' });
  const catalogue = page.getByRole('heading', { name: 'Parts catalogue' });
  await expect(catalogue).toBeVisible();
  await expect(page.getByText('1–30 of 40 matches')).toBeVisible();
  await expect(rows).toHaveCount(30);
  const filters = page.getByRole('button', { name: 'Filters and sorting' });
  await expect(page.getByLabel('Category')).toBeHidden();
  await filters.click();
  await expect(page.getByLabel('Category')).toBeVisible();
  expect(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  for (const query of ['front brake pads focus 2016', 'brk1042']) {
    await search(page, query);
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('BRK-1042');
    await expect(rows).toContainText(garages[0].price);
  }

  await inStock.check();
  await search(page, 'wiper 24');
  await expect(inStock).toBeChecked();
  await expect(rows).toHaveCount(0);
  await page.locator('.empty-state a').click();
  await expect(rows).toContainText('WPR-2400');
  await expect(inStock).not.toBeChecked();
  await page.getByRole('link', { name: 'Clear filters' }).click();
  await expect(catalogue).toBeVisible();
  await expect(inStock).not.toBeChecked();
  await expect(page.getByLabel('Part number or description')).toHaveValue('');
  await expect(rows).toHaveCount(30);
});

test('a garage can correct a price range and retain the other filters on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await signIn(page, garages[0].email);
  await page.getByRole('button', { name: 'Filters and sorting' }).click();
  await page.getByLabel('Category').selectOption('Brakes');
  await priceRange(page, '50', '30');
  await search(page, 'focus');
  await expect(page.getByRole('alert')).toContainText('minimum price');
  await expect(page.getByLabel('Category')).toHaveValue('Brakes');
  await expect(page.locator('.part-row')).toHaveCount(0);
  await priceRange(page, '30', '40');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.locator('.part-row')).toContainText('BRK-1043');
  await expect(page.getByLabel('Max price (€)')).toBeVisible();
  expect(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('category links start a fresh catalogue on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await signIn(page, garages[0].email);
  const categories = page.getByRole('navigation', { name: 'Part categories' });
  const rows = page.locator('.part-row');
  const toggle = page.getByRole('button', { name: 'Filters and sorting' });
  await categories.getByRole('link', { name: /Brakes\s*7/ }).click();
  await expect(rows).toHaveCount(7);
  await expect(rows.first()).toBeInViewport();
  await toggle.click();
  await page.getByLabel('Part type').selectOption('Brake pads');
  await page.getByLabel('Vehicle make').selectOption('Ford');
  await page.getByLabel('In stock only').check();
  await search(page, 'focus');
  await expect(rows).toHaveCount(2);

  await categories.getByRole('link', { name: /Filters\s*7/ }).click();
  await expect(rows).toHaveCount(7);
  await expect(rows.filter({ hasText: 'FLT-0321' })).toContainText('Out of stock');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(page.getByLabel('Category')).toHaveValue('Filters');
  await expect(page.getByLabel('Part type')).toHaveValue('');
  await expect(page.getByLabel('Vehicle make')).toHaveValue('');
  await expect(page.getByLabel('In stock only')).not.toBeChecked();
  await expect(page.getByLabel('Part number or description')).toHaveValue('');
  expect(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const oil = categories.getByRole('link', { name: 'Oil filters 2' });
  await oil.click();
  await expect(oil).toHaveAttribute('aria-current', 'page');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toBeInViewport();
  await expect(page.getByLabel('Part type')).toHaveValue('Oil filters');
  await categories.getByRole('link', { name: /All parts\s*40/ }).click();
  await expect(page.getByText('1–30 of 40 matches')).toBeVisible();
});

test('part type and make narrow suggestions and changing category clears an incompatible type', async ({ page }) => {
  await signIn(page, garages[0].email);
  const category = page.getByLabel('Category');
  const type = page.getByLabel('Part type');
  const make = page.getByLabel('Vehicle make');
  await type.selectOption('Oil filters');
  await expect(category).toHaveValue('Filters');
  await make.selectOption('Volkswagen');
  await page.getByLabel('Part number or description').fill('filter');
  const options = page.getByRole('listbox').getByRole('option');
  await expect(options).toHaveCount(1);
  await expect(options).toContainText('FLT-0310');
  await options.click();
  await expect(page.locator('.part-row')).toContainText('FLT-0310');
  await expect(type).toHaveValue('Oil filters');
  await expect(make).toHaveValue('Volkswagen');
  await category.selectOption('Brakes');
  await expect(type).toHaveValue('');
  await type.selectOption('Brake discs');
  await search(page, 'golf');
  await expect(page.locator('.part-row')).toContainText('BRK-1121');
  await page.getByRole('link', { name: 'Clear filters' }).click();
  await expect(type).toHaveValue('');
  await expect(make).toHaveValue('');
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the server combines a part type and make with the stock filter', async ({ page }) => {
    await signIn(page, garages[0].email);
    await page.getByLabel('Category').selectOption('Filters');
    await page.getByLabel('Part type').selectOption('Cabin filters');
    await page.getByLabel('Vehicle make').selectOption('Volkswagen');
    await search(page, 'filter');
    const params = new URL(page.url()).searchParams;
    expect(params.get('type')).toBe('Cabin filters');
    expect(params.get('make')).toBe('Volkswagen');
    const rows = page.locator('.part-row');
    await expect(rows).toContainText('FLT-0321');
    await expect(rows).toContainText('Out of stock');
    await page.getByLabel('In stock only').check();
    await search(page, 'filter');
    await expect(rows).toHaveCount(0);
    await expect(page.getByLabel('Part type')).toHaveValue('Cabin filters');
    await expect(page.getByLabel('Vehicle make')).toHaveValue('Volkswagen');
  });

  test('a garage can combine vehicle, category, stock and price sorting', async ({ page }) => {
    await signIn(page, garages[0].email);
    await page.getByLabel('Category').selectOption('Brakes');
    await page.getByLabel('Sort by').selectOption('price-asc');
    await page.getByLabel('In stock only').check();
    await search(page, 'Ford Focus 2016');
    const rows = page.locator('.part-row');
    await expect(rows).toHaveCount(2);
    await expect(rows).toContainText(['BRK-1043', 'BRK-1042']);
    await expect(rows).toContainText(['€36.00', '€46.80']);

    await page.getByLabel('Search in', { exact: true }).selectOption('code');
    await search(page, 'focus');
    await expect(rows).toHaveCount(0);
    await search(page, 'brk1042');
    await expect(rows).toContainText('BRK-1042');
  });
});

test('a garage can accept a spelling correction or select a part by keyboard', async ({ page }) => {
  await signIn(page, garages[0].email);
  const rows = page.locator('.part-row');
  const input = page.getByRole('combobox', { name: 'Part number or description' });
  await search(page, 'brkae');
  await expect(rows).toHaveCount(0);
  await expect(input).toHaveValue('brkae');
  await page.locator('.empty-state').getByRole('link', { name: /brake/i }).click();
  await expect(input).toHaveValue('brake');
  await expect(rows.filter({ hasText: 'BRK-1042' })).toBeVisible();

  await input.fill('brk104');
  const list = page.getByRole('listbox');
  await expect(list).toBeVisible();
  await expect(list.getByRole('option').first()).toContainText('BRK-1042');
  await input.press('ArrowDown');
  await input.press('Enter');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('BRK-1042');
  await expect(list).toBeHidden();
});

test('only signed-in garages receive suggestions, limited to part numbers and descriptions', async ({ page }) => {
  const suggest = () => page.request.get('/trade?suggest=1&q=brk', { maxRedirects: 0 });
  expect((await suggest()).status()).toBe(303);
  await signIn(page, garages[0].email);
  const response = await suggest();
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toContain('no-store');
  const items = await response.json();
  expect(items).toContainEqual({ partNumber: 'BRK-1042', description: 'Front brake pads Ford Focus 2015-2018' });
  for (const item of items) expect(Object.keys(item).sort()).toEqual(['description', 'partNumber']);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await signIn(page, staffEmail);
  expect((await suggest()).status()).toBe(403);
});

test('import and undo refresh category totals and a garage’s existing type and make search', async ({
  page: staff, browser, baseURL,
}) => {
  const trade = await browser.newPage({ baseURL });
  try {
    await signIn(staff, staffEmail);
    await signIn(trade, garages[0].email);
    await trade.getByLabel('Part type').selectOption('Air filters');
    await trade.getByLabel('Vehicle make').selectOption('Ford');
    await search(trade, 'filter');
    const rows = trade.locator('.part-row');
    const categories = trade.getByRole('navigation', { name: 'Part categories' });
    await expect(rows).toContainText('FLT-0311');
    await prepareImport(staff, 'NEW-9010,Air filter Ford Fiesta,10.00,8');
    await staff.getByRole('button', { name: 'Apply catalogue' }).click();
    await trade.reload();
    await expect(categories.getByRole('link', { name: /Filters\s*8/ })).toBeVisible();
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'NEW-9010' })).toContainText('€9.00');
    await undoUpload(staff);
    await trade.reload();
    await expect(categories.getByRole('link', { name: /Filters\s*7/ })).toBeVisible();
    await expect(rows).toContainText('FLT-0311');
  } finally {
    await trade.close();
  }
});

test('staff can preview a mixed file, confirm it once, change a tier and undo the import', async ({
  page: staff,
  browser,
  baseURL,
}) => {
  const trade = await browser.newPage({ baseURL });
  try {
    await signIn(staff, staffEmail);
    await expect(staff).toHaveURL(/\/staff$/);
    await signIn(trade, garages[0].email);
    await search(trade, 'BRK-1042');
    await expect(trade.getByText('€46.80', { exact: true })).toBeVisible();

    const { previewId, csrf } = await test.step('show a preview without changing garage prices', async () => {
      const { previewId, csrf } = await prepareImport(
        staff,
        'BRK-1042,Front brake pads,64.00,10',
        'CHK-9070,"Sample sensor, <em>left</em> & ""right""",25.00,0',
        'CHK-9071,Missing price,,3',
        'BRK-1042,Front brake pads,60.00,10',
      );
      await expect(staff.getByRole('heading', { name: 'Review catalogue upload' })).toBeVisible();
      await expect(staff.getByRole('heading', { name: 'Rows skipped' })).toBeVisible();
      const pads = staff.getByRole('row').filter({ hasText: 'BRK-1042' });
      await expect(pads).toContainText('Updated');
      await expect(pads.locator('td del')).toContainText(['€52.00', '22']);
      await expect(pads.locator('td ins')).toContainText(['€60.00', '10']);
      await expect(staff.getByRole('row').filter({ hasText: 'CHK-9070' })).toContainText('New');
      const sensor = staff.getByRole('rowheader').filter({ hasText: 'CHK-9070' });
      await expect(sensor).toContainText('Sample sensor, <em>left</em> & "right"');

      await trade.reload();
      await expect(trade.getByText('€46.80', { exact: true })).toBeVisible();
      await search(trade, 'CHK-9070');
      await expect(trade.locator('.part-row')).toHaveCount(0);

      expect(await staffPost(staff, '/staff/import', { previewId })).toBe(403);
      return { previewId, csrf };
    });

    await test.step('publish the last valid duplicate and leave rejected rows out', async () => {
      await staff.locator('input[name="acknowledge"]').check();
      await staff.getByRole('button', { name: 'Apply catalogue' }).click();
      await expect(staff).toHaveURL(/\/staff(?:\?.*)?$/);
      await search(trade, 'BRK-1042');
      await expect(trade.getByText('€54.00', { exact: true })).toBeVisible();
      await search(trade, 'CHK-9070');
      await expect(trade.getByText('Sample sensor, <em>left</em> & "right"', { exact: true })).toBeVisible();
      await expect(trade.getByText('Out of stock', { exact: true })).toBeVisible();
      await search(trade, 'CHK-9071');
      await expect(trade.getByRole('heading', { name: 'No matching parts' })).toBeVisible();
      await search(trade, 'WPR-2400');
      await expect(trade.getByText('Out of stock', { exact: true })).toBeVisible();

      expect(await staffPost(staff, '/staff/import', { previewId, csrf, acknowledge: 'yes' })).toBe(409);
    });

    await test.step('refresh the price for a signed-in garage after a tier change', async () => {
      await setTier(staff, 'harbour', 'Gold');
      const staleChange = await staffPost(staff, '/staff/customers/harbour/tier', {
        csrf, previousTier: 'Bronze', tier: 'Silver',
      });
      expect(staleChange).toBe(409);
      await search(trade, 'BRK-1042');
      await expect(trade.getByText('€48.00', { exact: true })).toBeVisible();
    });

    await test.step('restore both the prior rate for existing parts and the prior availability', async () => {
      await undoUpload(staff);
      await trade.reload();
      await expect(trade.getByText('€41.60', { exact: true })).toBeVisible();
      await search(trade, 'CHK-9070');
      await expect(trade.getByRole('heading', { name: 'No matching parts' })).toBeVisible();
      await setTier(staff, 'harbour', 'Bronze');
    });
  } finally {
    await trade.close();
  }
});

test('repeating the sample upload leaves the last real change available to undo', async ({ page }) => {
  await signIn(page, staffEmail);
  const downloading = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download sample CSV' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('friday-update.csv');
  const sample = await readFile(await download.path(), 'utf8');
  const example = await readFile(new URL('../../examples/friday-update.csv', import.meta.url), 'utf8');
  expect(sample.replaceAll('\r\n', '\n').trimEnd()).toBe(example.replaceAll('\r\n', '\n').trimEnd());

  await offerCsv(page, sample);
  await expect(page.getByText('EXH-7710 is missing a list price.')).toBeVisible();
  const apply = page.getByRole('button', { name: 'Apply catalogue' });
  await page.locator('input[name="acknowledge"]').check();
  await apply.click();
  await offerCsv(page, sample);
  await expect(page.getByRole('heading', { name: 'No changes to apply' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Unchanged' })).toHaveCount(2);
  await expect(apply).toHaveCount(0);
  await page.goto('/staff');
  await undoUpload(page);
  await offerCsv(page, sample);
  await expect(page.getByRole('row').filter({ hasText: 'BRK-1042' }).locator('td del')).toContainText(['€52.00', '22']);
  await expect(page.getByRole('row').filter({ hasText: 'LMP-5540' })).toContainText('New');
});

test('staff review a zero price on mobile, publish it and undo it from private upload history', async ({
  page: staff, browser, baseURL,
}) => {
  const trade = await browser.newPage({ baseURL });
  const filename = 'price-review-prc-8207.csv';
  const csv = [
    csvHeader,
    'PRC-8207,Sample lamp,5.00,2',
    'prc-8207,Sample lamp,0.00,2',
    'PRC-8207,Missing price,,2',
  ].join('\r\n');
  const acknowledge = staff.locator('input[name="acknowledge"]');
  const checkWidth = async () => {
    expect(await staff.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  };
  try {
    await staff.setViewportSize({ width: 360, height: 780 });
    await signIn(staff, staffEmail);
    await signIn(trade, garages[0].email);

    await offerCsv(staff, csv, 'cancelled-prc-8207.csv');
    await expect(acknowledge).not.toBeChecked();
    await staff.getByRole('button', { name: 'Cancel upload' }).click();
    await expect(staff).toHaveURL(/\/staff$/);

    await offerCsv(staff, csv, filename);
    const preview = staff.getByRole('main');
    await expect(preview).toContainText('Zero list price');
    await expect(preview).toContainText('Line 3', { ignoreCase: true });
    await expect(preview).toContainText('Line 4', { ignoreCase: true });
    await expect(acknowledge).toHaveJSProperty('required', true);
    await expect(acknowledge).toHaveValue('yes');
    await checkWidth();
    expect(await staffPost(staff, '/staff/import', await previewFields(staff))).toBe(409);
    await acknowledge.check();
    await staff.getByRole('button', { name: 'Apply catalogue' }).click();
    await search(trade, 'PRC-8207');
    await expect(trade.locator('.part-row')).toContainText('€0.00');

    await staff.getByRole('link', { name: 'Upload history' }).click();
    await expect(staff).toHaveURL(/\/staff\/uploads$/);
    const history = staff.url();
    const undone = staff.getByText('Undone', { exact: true });
    const previouslyUndone = await undone.count();
    await checkWidth();
    await staff.getByRole('link', { name: filename }).click();
    const detail = staff.url();
    expect(detail).not.toBe(history);
    await checkWidth();
    for (const url of [history, detail]) {
      expect((await trade.request.get(url, { maxRedirects: 0 })).status()).toBe(403);
    }

    await undoUpload(staff);
    await staff.goto(history);
    await expect(undone).toHaveCount(previouslyUndone + 1);
    await trade.reload();
    await expect(trade.locator('.part-row')).toHaveCount(0);
  } finally {
    await trade.close();
  }
});

test('staff can isolate changes and permanently cancel a preview', async ({ page }) => {
  await signIn(page, staffEmail);
  const preview = await prepareImport(page,
    'BRK-1042,Front brake pads Ford Focus 2015-2018,52.00,22',
    'FLT-0310,Replacement oil filter,9.95,140',
  );
  const filter = page.getByLabel('Hide unchanged parts');
  const rows = page.getByRole('rowheader');
  await expect(rows).toHaveCount(2);
  await filter.focus();
  await page.keyboard.press('Space');
  await expect(rows).toHaveCount(1);
  await expect(rows.locator('del')).toContainText('Oil filter VW 1.6 TDI');
  await expect(rows.locator('ins')).toContainText('Replacement oil filter');
  expect(await staffPost(page, '/staff/cancel', { previewId: preview.previewId })).toBe(403);
  await page.getByRole('button', { name: 'Cancel upload' }).click();
  await expect(page).toHaveURL(/\/staff$/);
  expect(await staffPost(page, '/staff/import', preview)).toBe(409);
  await expect(page.getByText('Undo last upload', { exact: true })).toHaveCount(0);
});

test('malformed files and files with no usable rows offer no publish action', async ({ page }) => {
  await signIn(page, staffEmail);
  for (const contents of [
    'number,price\nBRK-1042,75.00',
    `${csvHeader}\nBRK-1042,Valid row,75.00,10\nBAD-1,"Unclosed quote,5.00,5`,
    `${csvHeader}\nBAD-2,Missing price,,2`,
  ]) {
    await page.goto('/staff');
    const preview = page.waitForResponse(response => response.url().endsWith('/staff/preview'));
    await offerCsv(page, contents);
    expect((await preview).status()).toBe(422);
    await expect(page.locator('form[action="/staff/import"]')).toHaveCount(0);
    const error = page.getByRole('alert').filter({ hasText: /\S/ });
    await expect(error.or(page.getByRole('heading', { name: 'Rows skipped' }))).toBeVisible();
  }
});

test('staff map unfamiliar supplier columns, filter warnings and download only validation errors', async ({ page }) => {
  await signIn(page, staffEmail);
  const contents = [
    'Bin;Retail net;Internal reference;Label;Count',
    'South;€ 12,45;00123;Oil filter;3.00',
    'East;0;00124;Brake pad;5',
    'North;1,200;00125;Unknown;2',
  ].join('\r\n');
  await page.getByLabel('Catalogue CSV').setInputFiles({
    name: 'supplier.csv', mimeType: 'text/csv', buffer: Buffer.from(contents),
  });
  await page.getByRole('button', { name: 'Map columns' }).click();
  const mapping = page.locator('#mapping');
  await expect(mapping).toBeVisible();
  for (const [key, index] of Object.entries({ part_number: '2', description: '3', list_price: '1', stock: '4' })) {
    await mapping.locator(`[name="column_${key}"]`).selectOption(index);
  }
  await page.getByRole('button', { name: 'Preview upload' }).click();
  await expect(page.getByRole('region', { name: 'Column mapping' })).toContainText('UTF-8 · Semicolon');
  await expect(page.getByRole('row').filter({ hasText: '00123' })).toContainText('€12.45');
  await page.getByLabel('Flagged only').check();
  await expect(page.getByRole('rowheader')).toHaveCount(1);
  await expect(page.getByRole('rowheader')).toContainText('00124');
  await page.getByLabel('Find a part').fill('00123');
  await expect(page.getByText(/No matches in 2 parts/)).toBeVisible();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download error report' }).click();
  const report = await readFile(await (await downloading).path(), 'utf8');
  expect(report).toContain('4,"Enter a list price');
  expect(report).not.toContain('North');
  await page.getByRole('button', { name: 'Cancel upload' }).click();
  await expect(page).toHaveURL(/\/staff$/);
});

test('garages can page through every match while retaining search, filters and sort order', async ({
  page: staff,
  browser,
  baseURL,
}) => {
  const rows = Array.from({ length: 30 }, (_, index) => `LIMIT-${index},Green sample clip,3.00,10`);
  await signIn(staff, staffEmail);
  await prepareImport(staff, ...rows, 'LIMIT-EXTRA,Yellow sample clip,7.00,5', 'LIMIT-EMPTY,Blue sample clip,7.00,0');
  await expect(staff.getByRole('rowheader')).toHaveCount(32);
  await staff.getByRole('button', { name: 'Apply catalogue' }).click();
  const trade = await browser.newPage({ baseURL });
  try {
    await signIn(trade, garages[2].email);
    await search(trade, 'Green sample clip');
    await expect(trade.getByText('30 matches', { exact: true })).toBeVisible();
    const next = trade.getByRole('link', { name: 'Next page' });
    const inStock = trade.getByRole('checkbox', { name: 'In stock only' });
    await expect(next).toHaveCount(0);
    await inStock.check();
    const scope = trade.getByLabel('Search in', { exact: true });
    const sort = trade.getByLabel('Sort by');
    await scope.selectOption('description');
    await trade.getByLabel('Part type').selectOption('Other parts');
    await trade.getByLabel('Vehicle make').selectOption('Unspecified');
    await sort.selectOption('price-asc');
    await priceRange(trade, '2.39', '5.61');
    await search(trade, 'sample clip');
    const firstRange = trade.getByText('1–30 of 31 matches');
    await expect(firstRange).toBeVisible();
    await expect(trade.locator('.part-row')).toHaveCount(30);
    await next.click();
    await expect(inStock).toBeChecked();
    await expect(scope).toHaveValue('description');
    await expect(trade.getByLabel('Category')).toHaveValue('Other');
    await expect(trade.getByLabel('Part type')).toHaveValue('Other parts');
    await expect(trade.getByLabel('Vehicle make')).toHaveValue('Unspecified');
    await expect(sort).toHaveValue('price-asc');
    await expect(trade.getByLabel('Min price (€)', { exact: true })).toHaveValue('2.39');
    await expect(trade.getByLabel('Max price (€)', { exact: true })).toHaveValue('5.61');
    await expect(trade.getByLabel('Part number or description')).toHaveValue('sample clip');
    await expect(trade.locator('.part-row')).toHaveCount(1);
    await expect(trade.locator('.part-row')).toContainText('Yellow sample clip');
    await expect(next).toHaveCount(0);
    await trade.getByRole('link', { name: 'Previous page' }).click();
    await expect(firstRange).toBeVisible();
    await expect(inStock).toBeChecked();
    await undoUpload(staff);
  } finally {
    await trade.close();
  }
});

test('only one competing preview can win and a stale undo cannot roll back a newer import', async ({
  page: staff,
  browser,
  baseURL,
}) => {
  await signIn(staff, staffEmail);
  const first = await prepareImport(staff, 'RACE-100,First supplier,12.00,3');
  const second = await prepareImport(staff, 'RACE-100,Second supplier,14.00,5');
  const statuses = await Promise.all([
    staffPost(staff, '/staff/import', first),
    staffPost(staff, '/staff/import', second),
  ]);
  expect([...statuses].sort()).toEqual([303, 409]);
  const winner = statuses[0] === 303 ? 'First supplier' : 'Second supplier';
  await staff.goto('/staff');
  const revision = await staff.locator('form[action="/staff/undo"] [name="revision"]').inputValue();
  const trade = await browser.newPage({ baseURL });
  try {
    await signIn(trade, garages[1].email);
    await search(trade, 'RACE-100');
    await expect(trade.getByText(winner, { exact: true })).toBeVisible();

    await prepareImport(staff, 'RACE-100,Replacement supplier,16.00,7');
    await staff.getByRole('button', { name: 'Apply catalogue' }).click();
    expect(await staffPost(staff, '/staff/undo', { csrf: first.csrf, revision })).toBe(409);
    await trade.reload();
    await expect(trade.getByText('Replacement supplier', { exact: true })).toBeVisible();

    await undoUpload(staff);
    await trade.reload();
    await expect(trade.getByText(winner, { exact: true })).toBeVisible();
  } finally {
    await trade.close();
  }
});
