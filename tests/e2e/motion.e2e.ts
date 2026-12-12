import { expect, test, type Page } from '@playwright/test';

async function openShop(page: Page) {
  await page.goto('/');
  await page.getByLabel('Email address').fill('harbour@demo.example');
  await page.getByLabel('Password', { exact: true }).fill('BallykeelDemo2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/trade$/);
}

async function cleanCart(page: Page) {
  await page.goto('/cart');
  for (const code of ['BRK-1042', 'BAT-0075']) {
    const row = page.locator('.cart-row').filter({ hasText: code });
    if (await row.count()) await row.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(row).toHaveCount(0);
  }
}

test('a quick add stays on the current document at the same position, even on a slow connection', async ({ page }) => {
  await openShop(page);
  const row = page.locator('#part-BRK-1042');
  const add = row.getByRole('button', { name: 'Add to cart' });
  const count = page.locator('.cart-count');
  const initial = Number(await count.textContent());
  const top = () => add.evaluate(el => el.getBoundingClientRect().top);
  const requests: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/cart/add', async route => {
    requests.push(route.request().headers().accept);
    await gate;
    await route.continue();
  });
  try {
    await row.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await row.getByRole('spinbutton').fill('2');
    const y = await top();
    const heading = await page.locator('h1').elementHandle();
    await add.click();
    await expect(row.locator('.buy-part')).toHaveAttribute('aria-busy', 'true');
    await expect(count).toHaveText(String(initial));
    await row.locator('form').evaluate(form => form.requestSubmit());
    release();
    await expect(row.getByRole('status')).toHaveText('2 in cart');
    expect(requests).toEqual(['application/json']);
    await expect(count).toHaveText(String(initial + 2));
    expect(await heading?.evaluate(el => el.isConnected)).toBe(true);
    expect(Math.abs(await top() - y)).toBeLessThan(2);
    await expect(row.getByRole('spinbutton')).toHaveValue('1');
    await expect(row.locator('[name=previous]')).toHaveValue('2');
    await expect(page.locator('.add-confirmation')).toContainText('BRK-1042 added to cart');
  } finally {
    release();
    await cleanCart(page);
  }
});

test('rapid additions to different parts finish before opening the cart', async ({ page }) => {
  await openShop(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/cart/add', async route => {
    await gate;
    await route.continue();
  });
  try {
    for (const part of ['BRK-1042', 'BAT-0075']) {
      await page.locator('#part-' + part).getByRole('button', { name: 'Add to cart' }).click();
    }
    await expect(page.locator('form[aria-busy=true]')).toHaveCount(2);
    await page.locator('.portal-nav').getByRole('link', { name: /^Cart/ }).click();
    await expect(page).toHaveURL(/\/trade$/);
    release();
    await expect(page).toHaveURL(/\/cart$/);
    for (const part of ['BRK-1042', 'BAT-0075']) {
      await expect(page.getByRole('spinbutton', { name: 'Quantity for ' + part })).toHaveValue('1');
    }
  } finally {
    release();
    await cleanCart(page);
  }
});

test('a lost confirmation never replays the POST or reports a false success', async ({ page }) => {
  await openShop(page);
  const row = page.locator('#part-BRK-1042');
  let writes = 0;
  await page.route('**/cart/add', async route => {
    writes++;
    // Let the server save the item and then lose the response.
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.abort();
  });
  try {
    await row.getByRole('button', { name: 'Add to cart' }).click();
    await expect(row.getByRole('alert')).toContainText('Could not confirm');
    await expect(row.getByRole('status')).toHaveCount(0);
    expect(writes).toBe(1);
    await row.getByRole('link', { name: 'Refresh catalogue' }).click();
    await expect(row.locator('.cart-indicator')).toHaveText('1 in cart');
    expect(writes).toBe(1);
  } finally {
    await cleanCart(page);
  }
});

test('a layout change keeps the switch in place and the cart preview keeps controls steady', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openShop(page);
  const views = page.locator('.view-switch');
  const y = () => views.evaluate(el => el.getBoundingClientRect().top);
  await views.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const before = await y();
  await views.getByRole('link', { name: 'Grid view' }).press('Enter');
  await expect(page.locator('.catalogue-grid')).toBeVisible();
  await expect(views.getByRole('link', { name: 'Grid view' })).toBeFocused();
  expect(Math.abs(await y() - before)).toBeLessThan(2);
  try {
    const row = page.locator('#part-BRK-1042');
    await row.getByRole('button', { name: 'Add to cart' }).click();
    await expect(row.getByRole('status')).toHaveText('1 in cart');
    await row.locator('.cart-indicator').click();
    const review = page.getByRole('button', { name: 'Review order' });
    const reviewTop = () => review.evaluate(el => el.getBoundingClientRect().top);
    const initial = await reviewTop();
    await page.getByRole('spinbutton', { name: 'Quantity for BRK-1042' }).fill('2');
    await expect(page.locator('[data-gross]')).toHaveText('€115.13');
    await expect(page.getByText('Unsaved preview')).toBeVisible();
    await expect(page.locator('.total-saving')).toBeVisible();
    expect(Math.abs(await reviewTop() - initial)).toBeLessThan(2);
    await expect(review).toBeDisabled();
  } finally {
    await cleanCart(page);
  }
});

test('reduced motion keeps mobile controls usable with no transitions or hidden tab stops', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 360, height: 780 });
  await openShop(page);
  const drawer = page.getByRole('button', { name: 'Filters and sorting' });
  const fields = page.locator('#filters');
  await drawer.click();
  await expect(fields).toBeVisible();
  await drawer.click();
  await expect(fields).toBeHidden();
  expect(await fields.evaluate(el => el.inert)).toBe(true);
  await page.setViewportSize({ width: 1200, height: 840 });
  await expect(fields).toBeVisible();
  expect(await fields.evaluate(el => el.inert)).toBe(false);
  await page.locator('#part-BRK-1042 [data-step="1"]').click();
  await expect(page.getByRole('spinbutton', { name: 'Quantity for BRK-1042' })).toHaveValue('2');
  expect(await page.locator('html').evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
});
