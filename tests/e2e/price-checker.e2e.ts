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

async function offerCsv(page: Page, contents: string) {
  await page.getByLabel('Catalogue CSV').setInputFiles({
    name: 'catalogue.csv',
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
    const staffMutation = await staffPost(page, '/staff/customers/oak/tier', {
      csrf, previousTier: 'Gold', tier: 'Bronze',
    });
    expect(staffMutation).toBe(403);
  });
}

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
      const sensor = staff.getByRole('rowheader').filter({ hasText: 'CHK-9070' });
      await expect(sensor).toContainText('Sample sensor, <em>left</em> & "right"');

      await trade.reload();
      await expect(trade.getByText('€46.80', { exact: true })).toBeVisible();
      await search(trade, 'CHK-9070');
      await expect(trade.getByText('CHK-9070', { exact: true })).toHaveCount(0);

      expect(await staffPost(staff, '/staff/import', { previewId })).toBe(403);
      return { previewId, csrf };
    });

    await test.step('publish the last valid duplicate and leave rejected rows out', async () => {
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

      expect(await staffPost(staff, '/staff/import', { previewId, csrf })).toBe(409);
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
    await expect(page.getByRole('alert').or(page.getByRole('heading', { name: 'Rows skipped' }))).toBeVisible();
  }
});

test('staff can review all rows and garages see a limit notice only when results are omitted', async ({
  page: staff,
  browser,
  baseURL,
}) => {
  const rows = Array.from({ length: 30 }, (_, index) => `LIMIT-${index},Green sample clip,3.00,10`);
  await signIn(staff, staffEmail);
  await prepareImport(staff, ...rows, 'LIMIT-EXTRA,Yellow sample clip,7.00,5');
  await expect(staff.getByRole('rowheader')).toHaveCount(31);
  await staff.getByRole('button', { name: 'Apply catalogue' }).click();
  const trade = await browser.newPage({ baseURL });
  try {
    await signIn(trade, garages[2].email);
    await search(trade, 'Green sample clip');
    await expect(trade.getByText('30 matches', { exact: true })).toBeVisible();
    await search(trade, 'sample clip');
    await expect(trade.getByText(/Showing the first 30 matches/)).toBeVisible();
    await expect(trade.getByRole('listitem')).toHaveCount(30);
    await search(trade, 'LIMIT-EXTRA');
    await expect(trade.getByText('Yellow sample clip', { exact: true })).toBeVisible();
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
