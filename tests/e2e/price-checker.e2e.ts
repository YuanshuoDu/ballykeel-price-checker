import { expect, test, type Page } from '@playwright/test';

const password = 'BallykeelDemo2026!';
const staffEmail = 'staff@ballykeel.example';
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

async function offerCsv(page: Page, contents: string) {
  await page.getByLabel('Catalogue CSV').setInputFiles({
    name: 'catalogue.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(contents, 'utf8'),
  });
  await page.getByRole('button', { name: 'Preview upload' }).click();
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
  test(`${garage.name} sees only its own account and trade price`, async ({ page, baseURL }) => {
    await signIn(page, garage.email);
    await expect(page).toHaveURL(/\/trade$/);

    await search(page, 'brk-1042');
    await expect(page.getByText(garage.name, { exact: true }).first()).toBeVisible();
    await expect(page.getByText('BRK-1042', { exact: true })).toBeVisible();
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
    await expect(page.getByText('WPR-2400', { exact: true })).toBeVisible();
    await expect(page.getByText('Out of stock', { exact: true })).toBeVisible();

    const staffPage = await page.request.get('/staff', { maxRedirects: 0 });
    expect(staffPage.status()).toBe(403);
    const csrf = await page.locator('form[action="/logout"] [name="csrf"]').inputValue();
    const staffMutation = await page.request.post('/staff/customers/oak/tier', {
      headers: { origin: new URL(baseURL!).origin },
      form: { tier: 'Bronze', csrf },
      maxRedirects: 0,
    });
    expect(staffMutation.status()).toBe(403);
  });
}

test('staff can preview a mixed file, confirm it once, change a tier and undo the import', async ({
  page: staff,
  browser,
  baseURL,
}) => {
  const trade = await browser.newPage({ baseURL });
  const origin = new URL(baseURL!).origin;
  try {
    await signIn(staff, staffEmail);
    await expect(staff).toHaveURL(/\/staff$/);
    await signIn(trade, garages[0].email);
    await search(trade, 'BRK-1042');
    await expect(trade.getByText('€46.80', { exact: true })).toBeVisible();

    await test.step('reject a spreadsheet with missing columns', async () => {
      await offerCsv(staff, 'number,price\nBRK-1042,75.00\n');
      await expect(staff.getByRole('button', { name: 'Apply catalogue' })).toHaveCount(0);
      await expect(staff.getByLabel('Catalogue CSV')).toBeVisible();
      await staff.goto('/staff');
    });

    const { previewId, csrf } = await test.step('show a preview without changing garage prices', async () => {
      await offerCsv(staff, [
        'part_number,description,list_price,stock',
        'BRK-1042,Front brake pads,64.00,10',
        'CHK-9070,"Sample sensor, left side",25.00,0',
        'CHK-9071,Missing price,,3',
        'BRK-1042,Front brake pads,60.00,10',
      ].join('\n'));
      await expect(staff.getByRole('heading', { name: 'Review catalogue upload' })).toBeVisible();
      await expect(staff.getByRole('heading', { name: 'Rows skipped' })).toBeVisible();
      const publishForm = staff.locator('form[action="/staff/import"]');
      const previewId = await publishForm.locator('[name="previewId"]').inputValue();
      const csrf = await publishForm.locator('[name="csrf"]').inputValue();

      await trade.reload();
      await expect(trade.getByText('€46.80', { exact: true })).toBeVisible();
      await search(trade, 'CHK-9070');
      await expect(trade.getByText('CHK-9070', { exact: true })).toHaveCount(0);

      const missingCsrf = await staff.request.post('/staff/import', {
        headers: { origin },
        form: { previewId },
        maxRedirects: 0,
      });
      expect(missingCsrf.status()).toBe(403);
      return { previewId, csrf };
    });

    await test.step('publish the last valid duplicate and leave rejected rows out', async () => {
      await staff.getByRole('button', { name: 'Apply catalogue' }).click();
      await expect(staff).toHaveURL(/\/staff(?:\?.*)?$/);
      await search(trade, 'BRK-1042');
      await expect(trade.getByText('€54.00', { exact: true })).toBeVisible();
      await search(trade, 'CHK-9070');
      await expect(trade.getByText('Sample sensor, left side', { exact: true })).toBeVisible();
      await expect(trade.getByText('Out of stock', { exact: true })).toBeVisible();
      await search(trade, 'CHK-9071');
      await expect(trade.getByRole('heading', { name: 'No matching parts' })).toBeVisible();
      await search(trade, 'WPR-2400');
      await expect(trade.getByText('Out of stock', { exact: true })).toBeVisible();

      const replay = await staff.request.post('/staff/import', {
        headers: { origin },
        form: { previewId, csrf },
        maxRedirects: 0,
      });
      expect(replay.status()).toBe(409);
    });

    await test.step('refresh the price for a signed-in garage after a tier change', async () => {
      const tierForm = staff.locator('form[action="/staff/customers/harbour/tier"]');
      await tierForm.getByRole('combobox').selectOption({ label: 'Gold' });
      await tierForm.getByRole('button', { name: 'Save level' }).click();
      await search(trade, 'BRK-1042');
      await expect(trade.getByText('€48.00', { exact: true })).toBeVisible();
    });

    await test.step('restore both the prior rate for existing parts and the prior availability', async () => {
      await staff.getByRole('button', { name: 'Undo last upload' }).click();
      await trade.reload();
      await expect(trade.getByText('€41.60', { exact: true })).toBeVisible();
      await search(trade, 'CHK-9070');
      await expect(trade.getByText('Sample sensor, left side', { exact: true })).toHaveCount(0);
    });
  } finally {
    await trade.close();
  }
});
