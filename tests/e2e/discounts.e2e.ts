import { expect, test, type Page } from '@playwright/test';

const code = 'FLT-0330';
const promotion = `/staff/discounts?part=${code}`;
const tradeSearch = `/trade?q=${code}`;

async function signIn(page: Page, account: 'harbour' | 'staff') {
  const isStaff = account === 'staff';
  await page.goto('/');
  await page.getByLabel('Email address').fill(isStaff ? 'staff@ballykeel.example' : 'harbour@demo.example');
  await page.getByLabel('Password', { exact: true }).fill('BallykeelDemo2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(url => url.pathname === (isStaff ? '/staff' : '/trade'));
}

async function availableStock(staff: Page) {
  await staff.goto(`/staff/inventory?part=${code}`);
  const stock = staff.getByTestId('adjustment-stock');
  await expect(stock).toHaveText(/^\d+$/);
  return Number(await stock.textContent());
}

async function review(page: Page) {
  await page.getByRole('button', { name: 'Review order' }).click();
  await expect(page).toHaveURL(url => url.pathname === '/cart/review');
  await expect(page.locator('.order-total')).toContainText('€14.58');
}

test('a part discount flows from the catalogue through a refreshed quote, receipt and stock return', async ({
  page, browser, baseURL,
}) => {
  test.setTimeout(60_000);
  const staff = await browser.newPage({ baseURL });
  let orderPath: string | undefined;
  let cartChanged = false;
  let ruleChanged = false;
  const cartPart = page.locator('.cart-row').filter({ hasText: code });
  const prices = page.locator('.price-breakdown');

  try {
    await signIn(page, 'harbour');
    await signIn(staff, 'staff');
    const initialStock = await availableStock(staff);
    expect(initialStock).toBeGreaterThanOrEqual(2);
    await page.goto('/cart');
    await expect(page.locator('.cart-row')).toHaveCount(0);

    await page.goto(tradeSearch);
    const part = page.locator(`#part-${code}`);
    await expect(part.locator('.part-price strong')).toHaveText('€10.13');
    await expect(part.locator('.sale-badge')).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'On sale only' }).check();
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'No matching parts' })).toBeVisible();

    await staff.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Discounts' }).click();
    await staff.getByLabel('Search catalogue parts').fill(code);
    await staff.getByRole('button', { name: 'Search parts' }).click();
    await staff.getByRole('link', { name: `Select ${code}` }).click();
    await expect(staff.getByRole('heading', { name: 'New part discount' })).toBeVisible();
    await staff.getByLabel('Discount percentage').fill('20');
    await expect(staff.locator('[data-trade-cents="1013"] strong')).toHaveText('€8.10');
    ruleChanged = true;
    await staff.getByRole('button', { name: 'Save discount' }).click();
    await expect(staff.getByRole('status').filter({ hasText: 'Discount saved.' })).toBeVisible();

    await page.reload();
    await expect(page.getByRole('checkbox', { name: 'On sale only' })).toBeChecked();
    await expect(part.locator('.sale-badge')).toHaveText('20% off');
    const grid = page.getByRole('link', { name: 'Grid view' });
    await grid.click();
    await expect(grid).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.catalogue-grid').locator(`#part-${code}`)).toBeVisible();
    await expect(part.locator('.part-price del')).toHaveText('€10.13');
    await expect(part.locator('.part-price strong')).toHaveText('€8.10');
    await part.getByRole('spinbutton', { name: `Quantity for ${code}` }).fill('2');
    cartChanged = true;
    await part.getByRole('button', { name: 'Add to cart' }).click();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Cart/ }).click();
    await expect(cartPart.getByRole('spinbutton')).toHaveValue('2');
    await expect(cartPart).toContainText('€8.10 each');
    await expect(prices.getByText('Trade subtotal', { exact: true }).locator('..')).toContainText('€20.26');
    await expect(prices.getByText('Part discounts', { exact: true }).locator('..')).toContainText('€4.06');
    await expect(prices.getByText('After discounts', { exact: true }).locator('..')).toContainText('€16.20');
    await page.getByRole('radio', { name: 'Collection' }).check();
    await page.getByLabel('Coupon code', { exact: true }).fill('SAVE10');
    await page.getByRole('button', { name: 'Apply coupon' }).click();
    await expect(prices.getByText('Coupon SAVE10', { exact: true }).locator('..')).toContainText('€1.62');
    await review(page);

    await staff.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(staff.getByRole('status').filter({ hasText: 'Discount paused.' })).toBeVisible();
    const rejected = page.waitForResponse(response => new URL(response.url()).pathname === '/cart/checkout');
    await page.getByRole('button', { name: 'Place order' }).click();
    expect((await rejected).status()).toBe(409);
    await expect(page.getByRole('alert')).toContainText('The order review has changed or expired.');
    await expect(cartPart.getByRole('spinbutton')).toHaveValue('2');
    await expect(prices.getByText('Part discounts', { exact: true })).toHaveCount(0);
    await expect(page.locator('.order-total')).toContainText('€18.23');
    expect(await availableStock(staff)).toBe(initialStock);

    await staff.goto(promotion);
    await staff.getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(staff.getByRole('status').filter({ hasText: 'Discount resumed.' })).toBeVisible();
    await page.goto('/cart');
    await review(page);
    await page.getByRole('button', { name: 'Place order' }).click();
    await expect(page).toHaveURL(url => /^\/orders\/[^/]+$/.test(url.pathname));
    orderPath = new URL(page.url()).pathname;
    await expect(page.locator('.state-submitted')).toHaveText('Submitted');
    const orderedPart = page.locator('.receipt-line').filter({ hasText: code });
    await expect(orderedPart).toContainText('20% off');
    await expect(orderedPart).toContainText('€8.10 each');
    await expect(orderedPart).toContainText('× 2');
    await expect(prices).toContainText('Coupon SAVE10');
    await expect(page.locator('.order-total')).toContainText('€14.58');
    expect(await availableStock(staff)).toBe(initialStock - 2);

    await page.getByRole('button', { name: 'Cancel order' }).click();
    await expect(page.locator('.state-cancelled')).toHaveText('Cancelled');
    await expect(page.locator('.order-total')).toContainText('€14.58');
    expect(await availableStock(staff)).toBe(initialStock);
  } finally {
    try {
      if (orderPath) {
        await page.goto(orderPath);
        const cancel = page.getByRole('button', { name: 'Cancel order' });
        if (await cancel.isVisible()) await cancel.click();
      }
      if (cartChanged) {
        await page.goto('/cart');
        const removeCoupon = page.getByRole('button', { name: 'Remove coupon' });
        if (await removeCoupon.isVisible()) await removeCoupon.click();
        const removePart = cartPart.getByRole('button', { name: 'Remove', exact: true });
        if (await removePart.isVisible()) await removePart.click();
      }
    } finally {
      try {
        if (ruleChanged) {
          await staff.goto(promotion);
          const pause = staff.getByRole('button', { name: 'Pause', exact: true });
          if (await pause.isVisible()) {
            await pause.click();
            await expect(staff.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
          }
        }
      } finally {
        await staff.close();
      }
    }
  }
});
