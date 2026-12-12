import { expect, test as base, type Page } from '@playwright/test';

const test = base.extend<{ second: Page }>({
  second: async ({ browser, baseURL }, use) => {
    const second = await browser.newPage({ baseURL });
    try {
      await use(second);
    } finally {
      await second.close();
    }
  },
});

async function signIn(page: Page, account: 'harbour' | 'lee' | 'oak' | 'staff') {
  const email = account === 'staff' ? 'staff@ballykeel.example' : `${account}@demo.example`;
  await page.goto('/');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('BallykeelDemo2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(account === 'staff' ? /\/staff$/ : /\/trade$/);
}

async function addPart(page: Page, code: string) {
  await page.goto(`/trade?q=${code}`);
  await page.locator('.part-row').getByRole('button', { name: 'Add to cart' }).click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Cart/ }).click();
  const row = page.locator('.cart-row').filter({ hasText: code });
  await expect(row.getByRole('spinbutton')).toHaveValue('1');
  return row;
}

async function applyCoupon(page: Page, code: string) {
  await page.getByLabel('Coupon code', { exact: true }).fill(code);
  await page.getByRole('button', { name: 'Apply coupon' }).click();
}

async function review(page: Page, total: string) {
  await page.getByRole('button', { name: 'Review order' }).click();
  await expect(page).toHaveURL(/\/cart\/review$/);
  await expect(page.locator('.order-total')).toContainText(total);
}

async function place(page: Page) {
  await page.getByRole('button', { name: 'Place order' }).click();
  await expect(page).toHaveURL(/\/orders\/[^/?]+$/);
  await expect(page.locator('main')).toContainText('Submitted');
  return new URL(page.url()).pathname;
}

async function expectStaleReview(page: Page) {
  const checkout = page.waitForResponse(response => response.url().endsWith('/cart/checkout'));
  await page.getByRole('button', { name: 'Place order' }).click();
  expect((await checkout).status()).toBe(409);
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page.locator('.cart-row')).toHaveCount(1);
}

async function addAddress(page: Page, line: string) {
  await page.getByRole('link', { name: 'Add address' }).click();
  await page.getByLabel('Recipient name').fill('Casey Example');
  await page.getByLabel('Address line 1').fill(line);
  await page.getByLabel('Town or city').fill('Cork');
  await page.getByLabel('County').fill('Cork');
  await page.getByLabel('Phone number').fill('021 555 0100');
  await page.getByRole('button', { name: 'Save address' }).click();
}

async function deleteAddress(page: Page, line: string) {
  const card = page.locator('.address-card').filter({ hasText: line });
  await card.getByText('Delete', { exact: true }).click();
  await card.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(card).toHaveCount(0);
}

test('coupon thresholds and savings use the trade subtotal and cancellation restores a coupon', async ({ page }) => {
  await signIn(page, 'harbour');
  const part = await addPart(page, 'BRK-1043');
  const prices = page.locator('.price-breakdown');
  const total = page.locator('.order-total');
  await expect(page.getByRole('radio', { name: 'Collection' })).toBeChecked();
  await expect(prices).toContainText('€40.00');
  await expect(prices).toContainText('Bronze discount (10%)');
  await expect(prices).toContainText('€4.00');
  // The list price reaches €40, but the garage would pay only €36.
  await applyCoupon(page, 'GARAGE5');
  await expect(page.getByRole('alert')).toContainText('Spend at least €40.00');
  await expect(total).toContainText('€36.00');

  await part.getByRole('spinbutton').fill('2');
  await expect(page.locator('[data-vat]')).toHaveText('€16.56');
  await expect(page.locator('[data-gross]')).toHaveText('€88.56');
  await expect(page.getByRole('button', { name: 'Review order' })).toBeDisabled();
  await part.getByRole('button', { name: 'Update' }).click();
  const offer = page.locator('.coupon-option').filter({ hasText: 'GARAGE5' });
  await offer.getByRole('button', { name: 'Use coupon' }).click();
  await expect(prices).toContainText('€5.00');
  await expect(total).toContainText('€67.00');
  await expect(page.locator('[data-vat]')).toHaveText('€15.41');
  await expect(page.locator('[data-gross]')).toHaveText('€82.41');
  await part.getByRole('spinbutton').fill('1');
  await expect(page.locator('[data-gross]')).toHaveText('—');
  await expect(page.locator('#cart-preview')).toContainText('coupon no longer applies');
  await part.getByRole('spinbutton').fill('2');
  await expect(page.locator('[data-gross]')).toHaveText('€82.41');
  await page.getByRole('button', { name: 'Remove coupon' }).click();
  await expect(total).toContainText('€72.00');
  await applyCoupon(page, 'SAVE10');
  await expect(prices).toContainText('€7.20');
  await review(page, '€64.80');
  await expect(page.locator('[data-vat]')).toHaveText('€14.90');
  await expect(page.locator('[data-gross]')).toHaveText('€79.70');
  const path = await place(page);
  await expect(page.locator('[data-gross]')).toHaveText('€79.70');
  await expect(prices).toContainText('SAVE10');
  await expect(total).toContainText('€64.80');

  await addPart(page, 'BRK-1043');
  await applyCoupon(page, 'SAVE10');
  await expect(page.getByRole('alert')).toContainText('already used');
  await expect(total).toContainText('€36.00');
  await page.goto(path);
  await page.getByRole('button', { name: 'Cancel order' }).click();
  await expect(page.locator('main')).toContainText('Cancelled');
  await page.goto('/cart');
  await applyCoupon(page, 'SAVE10');
  await expect(total).toContainText('€32.40');
  await page.getByRole('button', { name: 'Remove coupon' }).click();
  await part.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(part).toHaveCount(0);
});

test('pausing a coupon prevents checkout of an already reviewed cart', async ({ page, second: staff }) => {
  await signIn(page, 'lee');
  await signIn(staff, 'staff');
  const part = await addPart(page, 'BRK-1043');
  await applyCoupon(page, 'SAVE10');
  await review(page, '€30.60');
  expect((await page.request.get('/staff/coupons')).status()).toBe(403);
  await staff.goto('/staff/coupons');
  // Exercise the server check independently of the date input's minimum.
  const csrf = await staff.locator('form[action="/logout"] [name="csrf"]').inputValue();
  const expired = await staff.request.post('/staff/coupons', {
    headers: { origin: new URL(staff.url()).origin },
    form: { csrf, action: 'create', code: 'PASTDATE', kind: 'percent', amount: '5', expiresDate: '2000-01-01' },
    maxRedirects: 0,
  });
  expect(expired.status()).toBe(422);
  expect(await expired.text()).toContain('Choose today or a later date');
  const coupon = staff.getByRole('listitem').filter({ hasText: 'SAVE10' });
  await coupon.getByRole('button', { name: 'Pause' }).click();
  try {
    await expect(coupon).toContainText('Paused');
    await expectStaleReview(page);
    await page.getByRole('button', { name: 'Remove coupon' }).click();
    await expect(page.locator('.order-total')).toContainText('€34.00');
    await part.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(part).toHaveCount(0);
  } finally {
    await coupon.getByRole('button', { name: 'Enable' }).click();
    await expect(coupon).toContainText('Active');
  }
});

test('address defaults stay private and editing a delivery address invalidates the review', async ({
  page, second: other,
}) => {
  await signIn(page, 'harbour');
  await signIn(other, 'lee');
  await page.goto('/account/addresses');
  await addAddress(page, '1 Example Yard');
  await addAddress(page, '2 Example Yard');
  const card = page.locator('.address-card').filter({ hasText: '2 Example Yard' });
  await card.getByRole('button', { name: 'Set as default' }).click();
  await card.getByRole('link', { name: 'Edit' }).click();
  const editPath = new URL(page.url()).pathname;
  const addressId = editPath.split('/').at(-2)!;
  await other.goto('/account/addresses');
  await expect(other.locator('main')).not.toContainText('Example Yard');
  expect((await other.request.get(editPath, { maxRedirects: 0 })).status()).toBe(404);

  const part = await addPart(page, 'FLT-0310');
  await page.getByRole('radio', { name: 'Delivery' }).check();
  await expect(page.getByLabel('Delivery address', { exact: true })).toHaveValue(addressId);
  await review(page, '€8.96');
  await expect(page.locator('main')).toContainText('2 Example Yard');
  const editor = await page.context().newPage();
  try {
    await editor.goto(editPath);
    await editor.getByLabel('Address line 1').fill('3 Example Yard');
    await editor.getByRole('button', { name: 'Save address' }).click();
    await expect(editor.locator('.address-card').filter({ hasText: '3 Example Yard' })).toBeVisible();
  } finally {
    await editor.close();
  }
  await expectStaleReview(page);
  await part.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(part).toHaveCount(0);
  await page.goto('/account/addresses');
  await deleteAddress(page, '3 Example Yard');
  await deleteAddress(page, '1 Example Yard');
});

test('a mobile delivery keeps the checkout address through dispatch and delivery', async ({ page, second: staff }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page, 'oak');
  await signIn(staff, 'staff');
  await addPart(page, 'FLT-0310');
  const line = '8 Sample Lane';
  await addAddress(page, line);
  await expect(page).toHaveURL(url => url.pathname === '/cart');
  await expect(page.getByRole('radio', { name: 'Delivery' })).toBeChecked();
  await expect(page.getByLabel('Delivery address', { exact: true })).toBeVisible();
  await expect(page.locator('#address-preview')).toContainText(line);
  await applyCoupon(page, 'save10');
  await expect(page.getByRole('radio', { name: 'Delivery' })).toBeChecked();
  await expect(page.locator('.order-total')).toContainText('€7.16');
  await page.getByRole('button', { name: 'Remove coupon' }).click();
  await expect(page.locator('#address-preview')).toContainText(line);
  await review(page, '€7.96');
  await expect(page.locator('main')).toContainText(line);
  await expect(page.locator('.price-breakdown')).toContainText('Gold discount (20%)');
  expect(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const path = await place(page);
  await page.goto('/account/addresses');
  await deleteAddress(page, line);
  await page.goto(path);
  await expect(page.locator('main')).toContainText(line);

  await staff.goto(`/staff${path}`);
  await expect(staff.locator('main')).toContainText(line);
  await expect(staff.getByRole('button', { name: 'Mark ready' })).toHaveCount(0);
  await staff.getByRole('button', { name: 'Mark dispatched' }).click();
  await page.reload();
  await expect(page.locator('main')).toContainText('Dispatched');
  await expect(page.getByRole('button', { name: 'Cancel order' })).toHaveCount(0);
  await staff.getByRole('button', { name: 'Mark delivered' }).click();
  await page.reload();
  await expect(page.locator('main')).toContainText('Delivered');
  await expect(page.locator('.order-total')).toContainText('€7.96');
});
