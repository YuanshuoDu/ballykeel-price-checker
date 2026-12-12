import { randomUUID } from 'node:crypto';
import { expect, test as base, type Page } from '@playwright/test';

const demoPassword = 'BallykeelDemo2026!';
const password = 'WorkshopParts2026!';

async function signIn(page: Page, email: string, credential = password) {
  await page.goto('/');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(credential);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

// Separate browser contexts keep each actor's cookies and CSRF tokens independent.
const test = base.extend<{ staff: Page; other: Page }>({
  staff: async ({ browser, baseURL }, use) => {
    const staff = await browser.newPage({ baseURL });
    try {
      await signIn(staff, 'staff@ballykeel.example', demoPassword);
      await expect(staff).toHaveURL(/\/staff$/);
      await use(staff);
    } finally {
      await staff.close();
    }
  },
  other: async ({ browser, baseURL }, use) => {
    const other = await browser.newPage({ baseURL });
    try {
      await use(other);
    } finally {
      await other.close();
    }
  },
});

async function requestAccount(page: Page) {
  const id = randomUUID().slice(0, 12);
  const email = `garage-${id}@demo.example`;
  await page.goto('/');
  await page.getByRole('link', { name: 'Request trade account' }).click();
  await expect(page).toHaveURL(/\/register$/);
  await page.getByLabel('Garage name').fill(`Riverside Motors ${id}`);
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Request account' }).click();
  await expect(page.locator('main')).toContainText(/awaiting staff approval/i);
  return email;
}

async function approveAndSignIn(page: Page, staff: Page, email: string) {
  await staff.getByRole('link', { name: 'Accounts', exact: true }).click();
  await expect(staff).toHaveURL(/\/staff\/accounts$/);
  const row = staff.locator('.account-row').filter({ hasText: email });
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(row.getByRole('button', { name: 'Suspend' })).toBeVisible();
  await signIn(page, email);
  await expect(page).toHaveURL(/\/trade$/);
  return row;
}

async function addToCart(page: Page, code: string) {
  await page.goto(`/trade?q=${code}`);
  const part = page.locator('.part-row').filter({ hasText: code });
  await part.getByRole('button', { name: 'Add to cart' }).click();
  await expect(part).toBeVisible();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Cart/ }).click();
  await expect(page).toHaveURL(/\/cart$/);
  const row = page.locator('.cart-row').filter({ hasText: code });
  await expect(row.getByRole('spinbutton')).toHaveValue('1');
  return row;
}

async function placeOrder(page: Page, code: string) {
  await page.getByRole('button', { name: 'Review order' }).click();
  await expect(page).toHaveURL(/\/cart\/review$/);
  await expect(page.locator('main')).toContainText(code);
  await page.getByRole('button', { name: 'Place order' }).click();
  await expect(page).toHaveURL(/\/orders\/[^/?]+(?:\?.*)?$/);
  const path = new URL(page.url()).pathname;
  const id = path.slice('/orders/'.length);
  await expect(page.locator('h1')).toContainText(id);
  await expect(page.locator('main')).toContainText('Submitted');
  await expect(page.locator('main')).toContainText(code);
  return { path, id };
}

async function postStatus(page: Page, path: string, status: string, tokenOwner = page) {
  const csrf = await tokenOwner.locator('form[action="/logout"] [name="csrf"]').inputValue();
  const response = await page.request.post(`${path}/status`, {
    headers: { origin: new URL(page.url()).origin },
    form: { csrf, status, previousStatus: 'Submitted' },
    maxRedirects: 0,
  });
  return response.status();
}

test('approval gates sign-in and changing a password or suspending an account revokes access', async ({
  page, staff, other,
}) => {
  const email = await requestAccount(page);
  const signInButton = page.getByRole('button', { name: 'Sign in' });
  await signIn(page, email);
  await expect(signInButton).toBeVisible();
  const row = await approveAndSignIn(page, staff, email);
  await signIn(other, email);
  await expect(other).toHaveURL(/\/trade$/);

  const replacement = 'UpdatedGaragePass2026!';
  await page.getByRole('link', { name: 'My account' }).click();
  await expect(page).toHaveURL(/\/account$/);
  await page.getByLabel('Current password', { exact: true }).fill(password);
  await page.getByLabel('New password', { exact: true }).fill(replacement);
  await page.getByLabel('Confirm new password', { exact: true }).fill(replacement);
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(signInButton).toBeVisible();
  await other.reload();
  await expect(other.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await signIn(page, email);
  await expect(signInButton).toBeVisible();
  await signIn(page, email, replacement);
  await expect(page).toHaveURL(/\/trade$/);

  await row.getByRole('button', { name: 'Suspend' }).click();
  await page.reload();
  await expect(signInButton).toBeVisible();
  await signIn(page, email, replacement);
  await expect(signInButton).toBeVisible();
  await row.getByRole('button', { name: 'Restore' }).click();
  await signIn(page, email, replacement);
  await expect(page).toHaveURL(/\/trade$/);
});

test('a mobile cart survives sign-out, stays private and becomes a collection order', async ({
  page, staff, other,
}) => {
  const email = await requestAccount(page);
  await approveAndSignIn(page, staff, email);
  await page.setViewportSize({ width: 375, height: 812 });
  const filter = await addToCart(page, 'FLT-0310');
  const battery = await addToCart(page, 'BAT-0075');
  const quantity = filter.getByRole('spinbutton');
  await quantity.fill('2');
  await expect(page.getByRole('button', { name: 'Review order' })).toBeDisabled();
  await filter.getByRole('button', { name: 'Update' }).click();
  await expect(page.getByRole('button', { name: 'Review order' })).toBeEnabled();
  await battery.getByRole('button', { name: 'Remove' }).click();
  await expect(battery).toHaveCount(0);
  expect(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signIn(page, email);
  await page.goto('/cart');
  await expect(quantity).toHaveValue('2');
  await expect(page.locator('.cart-row')).toHaveCount(1);
  await signIn(other, 'lee@demo.example', demoPassword);
  await other.goto('/cart');
  await expect(other).toHaveURL(/\/cart$/);
  await expect(other.locator('.cart-row')).toHaveCount(0);

  await quantity.fill('1');
  await filter.getByRole('button', { name: 'Update' }).click();
  const { path, id } = await placeOrder(page, 'FLT-0310');
  await expect(page.locator('main')).toContainText('€8.96');
  await expect(page.locator('main')).not.toContainText('BAT-0075');
  expect(await postStatus(page, path, 'Cancelled', other)).toBe(403);
  expect(await postStatus(page, `/staff${path}`, 'Ready')).toBe(403);
  expect((await other.request.get(path, { maxRedirects: 0 })).status()).toBe(404);
  expect(await postStatus(other, path, 'Cancelled')).toBe(404);
  await other.goto('/orders');
  await expect(other.locator('main')).not.toContainText(id);
  await page.goto('/cart');
  await expect(page.locator('.cart-row')).toHaveCount(0);

  await staff.goto('/staff/orders');
  const staffOrder = staff.locator('.order-row').filter({ hasText: id });
  await expect(staffOrder).toContainText('Submitted');
  await expect(staffOrder).toContainText('€11.02');
  await expect(staffOrder.getByRole('link', { name: 'Print order' })).toHaveAttribute('href', `/staff${path}?print=1`);
  expect((await page.request.get(`/staff${path}?print=1`)).status()).toBe(403);
  await staffOrder.getByRole('link', { name: 'View order' }).click();
  await expect(staff).toHaveURL(url => url.pathname === `/staff${path}`);
  await staff.getByRole('link', { name: 'Print order' }).click();
  await expect(staff.getByRole('heading', { name: 'Order summary' })).toBeVisible();
  await expect(staff.getByRole('table', { name: 'Order items' })).toContainText('FLT-0310');
  await expect(staff.locator('footer')).toContainText('VAT (23%)');
  await expect(staff.locator('footer')).toContainText('€2.06');
  await expect(staff.locator('footer')).toContainText('€11.02');
  await staff.locator('html').evaluate(el => {
    const doc = el.ownerDocument;
    doc.defaultView.print = () => { doc.title = 'Print invoked'; };
  });
  await staff.getByRole('button', { name: 'Print order' }).click();
  await expect(staff).toHaveTitle('Print invoked');
  await staff.emulateMedia({ media: 'print' });
  await expect(staff.locator('nav')).toBeHidden();
  const pdf = await staff.pdf({ format: 'A4', preferCSSPageSize: true });
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  await staff.emulateMedia({ media: 'screen' });
  await staff.getByRole('link', { name: 'Back to order' }).click();
  await staff.getByRole('button', { name: 'Mark ready' }).click();
  await page.goto('/orders');
  const order = page.locator('.order-row').filter({ hasText: id });
  await expect(order).toContainText('Ready');
  await staff.getByRole('button', { name: 'Mark collected' }).click();
  await page.reload();
  await expect(order).toContainText('Collected');
  await order.getByRole('link', { name: 'View order' }).click();
  await expect(page).toHaveURL(url => url.pathname === path);
  await expect(page.getByRole('button', { name: 'Cancel order' })).toHaveCount(0);
});

for (const actor of ['garage', 'staff']) {
  test(`a ${actor} cancellation returns reserved stock to the catalogue`, async ({ page, staff }) => {
    await approveAndSignIn(page, staff, await requestAccount(page));
    const clutch = await addToCart(page, 'CLT-5531');
    // Reserve all three units so the stock change is visible without a staff database query.
    await clutch.getByRole('spinbutton').fill('3');
    await clutch.getByRole('button', { name: 'Update' }).click();
    const { path } = await placeOrder(page, 'CLT-5531');
    await page.goto('/trade?q=CLT-5531');
    await expect(page.locator('.part-row')).toContainText('Out of stock');

    const operator = actor === 'staff' ? staff : page;
    await operator.goto(actor === 'staff' ? `/staff${path}` : path);
    await operator.getByRole('button', { name: 'Cancel order' }).click();
    await page.goto(path);
    await expect(page.locator('main')).toContainText('Cancelled');
    await expect(page.getByRole('button', { name: 'Cancel order' })).toHaveCount(0);
    await page.goto('/trade?q=CLT-5531');
    await expect(page.locator('.part-row')).toContainText('In stock');
  });
}

test('a price level change blocks a stale add until the garage sees the new price', async ({ page, staff }) => {
  const email = await requestAccount(page);
  await approveAndSignIn(page, staff, email);
  const row = page.locator('#part-BRK-1042');
  const price = row.locator('.part-price strong');
  await expect(price).toHaveText('€46.80');
  await staff.goto('/staff');
  const customer = staff.locator('.customer-row').filter({ hasText: email });
  await customer.getByRole('combobox').selectOption('Gold');
  await customer.getByRole('button', { name: 'Save level' }).click();
  await expect(customer.getByRole('combobox')).toHaveValue('Gold');
  const add = row.getByRole('button', { name: 'Add to cart' });
  await add.click();
  await expect(row.getByRole('alert')).toContainText('price or stock changed');
  await expect(page.locator('.cart-count')).toHaveText('0');
  await row.getByRole('link', { name: 'Refresh catalogue' }).click();
  await expect(price).toHaveText('€41.60');
  await expect(row.locator('[name=previous]')).toHaveValue('0');
  await add.click();
  await expect(row.getByRole('status')).toHaveText('1 in cart');
  await row.locator('.cart-indicator').click();
  await expect(page.locator('.line-total')).toHaveText('€41.60');
});

test('a price level change invalidates a review and the new price is shown before checkout', async ({ page, staff }) => {
  const email = await requestAccount(page);
  await approveAndSignIn(page, staff, email);
  await addToCart(page, 'BRK-1042');
  await page.getByRole('button', { name: 'Review order' }).click();
  await expect(page.locator('.order-total')).toContainText('€46.80');
  await staff.goto('/staff');
  const garage = staff.locator('.customer-row').filter({ hasText: email });
  await garage.getByRole('combobox').selectOption('Gold');
  await garage.getByRole('button', { name: 'Save level' }).click();
  await expect(garage.getByRole('combobox')).toHaveValue('Gold');
  await page.getByRole('button', { name: 'Place order' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('.order-total')).toContainText('€41.60');
  await page.goto('/orders');
  await expect(page.locator('.order-row')).toHaveCount(0);
  await page.goto('/cart');
  await expect(page.locator('.cart-row')).toHaveCount(1);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('a garage can sign out other devices and reset its password with a single-use code', async ({
    page, staff, other,
  }) => {
    const email = await requestAccount(page);
    await approveAndSignIn(page, staff, email);
    await signIn(other, email);
    await expect(other).toHaveURL(/\/trade$/);
    await page.getByRole('link', { name: 'My account' }).click();
    const endOtherSessions = page.getByRole('button', { name: 'Sign out other sessions' });
    await endOtherSessions.click();
    await expect(endOtherSessions).toBeDisabled();
    await other.reload();
    await expect(other.getByRole('button', { name: 'Sign in' })).toBeVisible();

    const form = page.locator('form[action="/account/recovery"]');
    await form.getByLabel('Password to confirm identity', { exact: true }).fill(password);
    await form.getByRole('button', { name: 'Create recovery code' }).click();
    const display = page.locator('code#recovery-code');
    await expect(display).toBeVisible();
    const code = (await display.innerText()).trim();
    await page.goto('/account');
    await expect(display).toHaveCount(0);
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();

    const reset = async (replacement: string) => {
      await page.getByRole('link', { name: 'Forgot password?' }).click();
      await expect(page).toHaveURL(/\/recover$/);
      await page.getByLabel('Email address').fill(email);
      await page.getByLabel('Recovery code', { exact: true }).fill(code);
      await page.getByLabel('New password', { exact: true }).fill(replacement);
      await page.getByLabel('Confirm new password', { exact: true }).fill(replacement);
      await page.getByRole('button', { name: 'Reset password' }).click();
    };

    const replacement = 'RecoveredWorkshop2026!';
    await reset(replacement);
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await reset('ReplayAttempt2026!');
    await expect(page).toHaveURL(/\/recover$/);
    await expect(page.getByRole('alert')).toBeVisible();
    await signIn(page, email);
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await signIn(page, email, replacement);
    await expect(page).toHaveURL(/\/trade$/);
  });
});
