import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/');
  await page.getByLabel('Email address').fill('harbour@demo.example');
  await page.getByLabel('Password', { exact: true }).fill('BallykeelDemo2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/trade$/);
}

async function removeTestLine(page: Page, code: string) {
  await page.goto('/cart');
  const line = page.locator('.cart-row').filter({ hasText: code });
  if (await line.count()) await line.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(line).toHaveCount(0);
}

async function postQuantity(page: Page, partNumber: string, previous: string, quantity: string) {
  const csrf = await page.locator('form[action="/logout"] [name="csrf"]').inputValue();
  const response = await page.request.post('/cart/add', {
    headers: { origin: new URL(page.url()).origin },
    form: { csrf, partNumber, previous, quantity },
    maxRedirects: 0,
  });
  return response.status();
}

test('switching catalogue views keeps filters, price order and remaining cart capacity', async ({ page }) => {
  await signIn(page);
  const list = page.getByRole('link', { name: 'List view' });
  const grid = page.getByRole('link', { name: 'Grid view' });
  await expect(list).toHaveAttribute('aria-current', 'page');
  await grid.click();
  await expect(grid).toHaveAttribute('aria-current', 'page');
  await page.goto('/cart');
  await page.getByRole('link', { name: 'Continue shopping' }).click();
  await expect(grid).toHaveAttribute('aria-current', 'page');
  await page.getByLabel('Category', { exact: true }).selectOption('Brakes');
  await page.getByLabel('Sort by').selectOption('price-asc');
  await page.getByLabel('In stock only').check();
  await page.getByLabel('Part number or description').fill('Focus');
  await page.getByRole('button', { name: 'Search', exact: true }).click();

  const code = 'BRK-1042';
  const row = page.locator('.part-row').filter({ hasText: code });
  const quantity = row.getByRole('spinbutton', { name: `Quantity for ${code}` });
  const increase = row.getByRole('button', { name: `Increase quantity for ${code}` });
  const decrease = row.getByRole('button', { name: `Decrease quantity for ${code}` });
  const add = row.getByRole('button', { name: 'Add to cart' });
  const prices = ['€36.00', '€46.80'];
  await expect(page.locator('.catalogue-grid .part-price strong')).toHaveText(prices);
  await expect(row.locator('[name="previous"]')).toHaveValue('0');
  await expect(quantity).toHaveValue('1');
  await expect(quantity).toHaveAttribute('min', '1');
  await expect(quantity).toHaveAttribute('max', '22');
  await expect(decrease).toBeDisabled();
  await quantity.fill('21');
  await increase.click();
  await expect(quantity).toHaveValue('22');
  await expect(increase).toBeDisabled();
  await decrease.click();
  await expect(quantity).toHaveValue('21');

  try {
    await add.click();
    await expect(row.getByRole('status')).toContainText('21 in cart');
    await expect(grid).toHaveAttribute('aria-current', 'page');
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
      q: 'Focus', category: 'Brakes', stock: '1', sort: 'price-asc', view: 'grid', added: code,
    });
    await list.click();
    await expect(list).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.catalogue-list .part-price strong')).toHaveText(prices);
    await expect(page.getByLabel('In stock only')).toBeChecked();
    await expect(page.getByLabel('Sort by')).toHaveValue('price-asc');
    await expect(quantity).toHaveAttribute('max', '1');
    await expect(increase).toBeDisabled();
    await expect(add).toBeEnabled();

    // Neither a forged quantity nor a stale tab may bypass the remaining stock.
    for (const invalid of ['0', '-1', '1.5', '100']) {
      expect(await postQuantity(page, code, '21', invalid)).toBe(422);
    }
    expect(await postQuantity(page, code, '21', '2')).toBe(409);
    expect(await postQuantity(page, code, '0', '1')).toBe(409);
    await add.click();
    await expect(row.getByRole('status')).toContainText('22 in cart');
    await expect(row.locator('.stock-count')).toHaveText('22');
    await expect(quantity).toBeDisabled();
    await expect(add).toBeDisabled();
    await page.goto('/cart');
    const line = page.locator('.cart-row').filter({ hasText: code });
    await expect(line.getByRole('spinbutton')).toHaveValue('22');
    await expect(line).toContainText('€46.80 each');
  } finally {
    await removeTestLine(page, code);
  }
});

test('a 320px catalogue fits both layouts and keeps the selected page and browsing mode', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await signIn(page);
  const fits = () => page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth);
  const grid = page.getByRole('link', { name: 'Grid view' });
  await expect(page.locator('.catalogue-list .part-row').first()).toBeVisible();
  expect(await fits()).toBe(true);
  await grid.click();
  const image = page.locator('.catalogue-grid .part-image').first();
  await expect(image).toBeVisible();
  expect((await image.boundingBox())!.width).toBeGreaterThan(200);
  expect(await fits()).toBe(true);
  await page.getByRole('link', { name: 'Next page' }).click();
  await expect(page.getByText('Page 2 of 2')).toBeVisible();
  await expect(grid).toHaveAttribute('aria-current', 'page');
  await page.getByRole('link', { name: 'List view' }).click();
  await expect(page.locator('.catalogue-list')).toBeVisible();
  await expect(page.getByText('Page 2 of 2')).toBeVisible();
  expect(await fits()).toBe(true);
  await grid.click();
  await page.getByRole('link', { name: /^Brakes \d+$/ }).click();
  await expect(grid).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Brakes', exact: true })).toBeVisible();
  expect(await fits()).toBe(true);
});

test.describe('catalogue with JavaScript disabled', () => {
  test.use({ javaScriptEnabled: false });

  test('a native quantity field accepts a bulk add and enforces the 99-unit cap', async ({ page }) => {
    await signIn(page);
    const code = 'FLT-0310';
    await page.goto(`/trade?q=${code}&view=grid`);
    const row = page.locator('.catalogue-grid .part-row');
    const quantity = row.getByRole('spinbutton', { name: `Quantity for ${code}` });
    const add = row.getByRole('button', { name: 'Add to cart' });
    await expect(row.locator('[name="previous"]')).toHaveValue('0');
    await expect(row.locator('[data-step="1"]')).toBeHidden();
    await expect(quantity).toHaveAttribute('max', '99');
    try {
      await quantity.fill('99');
      await add.click();
      await expect(row.getByRole('status')).toContainText('99 in cart');
      await expect(add).toBeDisabled();
      expect(await postQuantity(page, code, '99', '1')).toBe(422);
      await page.goto('/cart');
      const line = page.locator('.cart-row').filter({ hasText: code });
      await expect(line.getByRole('spinbutton')).toHaveValue('99');
      await expect(line.locator('.line-total')).toHaveText('€887.04');
    } finally {
      await removeTestLine(page, code);
    }
  });
});
