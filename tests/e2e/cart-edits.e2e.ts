import { expect, test } from '@playwright/test';

test('one update saves both edits and keeps delivery selected through coupon changes', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Email address').fill('harbour@demo.example');
  await page.getByLabel('Password', { exact: true }).fill('BallykeelDemo2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/trade$/);
  const codes = ['BRK-1042', 'FLT-0310'];
  const quantity = (code: string) => page.getByLabel('Quantity for ' + code);
  const line = (code: string) => page.locator('.cart-row').filter({ hasText: code });
  const delivery = page.getByRole('radio', { name: 'Delivery' });
  const address = '7 Batch Test Yard';
  try {
    for (const code of codes) {
      await page.goto('/trade?q=' + code);
      await page.getByRole('button', { name: 'Add to cart' }).click();
      await expect(page.locator('.part-row [role="status"]')).toContainText('1 in cart');
    }
    await page.goto('/cart');
    await page.getByRole('link', { name: 'Add address' }).click();
    await page.getByLabel('Recipient name').fill('Example Garage');
    await page.getByLabel('Address line 1').fill(address);
    await page.getByLabel('Town or city').fill('Cork');
    await page.getByLabel('County').fill('Cork');
    await page.getByLabel('Phone number').fill('021 555 0100');
    await page.getByRole('button', { name: 'Save address' }).click();
    await expect(delivery).toBeChecked();
    await quantity(codes[0]).fill('2');
    await expect(line(codes[1]).getByRole('button', { name: 'Remove' })).toBeDisabled();
    await quantity(codes[1]).fill('3');
    const gross = await page.locator('[data-gross]').innerText();
    await line(codes[0]).getByRole('button', { name: 'Update all' }).click();
    await expect(page).toHaveURL(/notice=updated/);
    await expect(quantity(codes[0])).toHaveValue('2');
    await expect(quantity(codes[1])).toHaveValue('3');
    await expect(page.locator('[data-gross]')).toHaveText(gross);
    await expect(page.locator('#address-preview')).toContainText(address);
    await page.getByLabel('Coupon code', { exact: true }).fill('SAVE10');
    await page.getByRole('button', { name: 'Apply coupon' }).click();
    await expect(delivery).toBeChecked();
    await page.getByRole('button', { name: 'Remove coupon' }).click();
    await expect(page.locator('#address-preview')).toContainText(address);
    await page.getByRole('link', { name: 'Address book', exact: true }).click();
    await expect(page.getByRole('link', { name: /Back to cart/ })).toHaveAttribute('href', '/cart');
    await page.locator('.address-card').filter({ hasText: address }).getByRole('link', { name: 'Edit' }).click();
    await page.getByLabel('Town or city').fill('Mallow');
    await page.getByRole('button', { name: 'Save address' }).click();
    await expect(delivery).toBeChecked();
    await expect(page.locator('#address-preview')).toContainText('Mallow');
    await page.goto('/cart?delivery=deleted');
    await expect(page.locator('#delivery-address')).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Review order' })).toBeDisabled();
    await page.locator('#delivery-address').selectOption({ index: 1 });
    await expect(page.getByRole('button', { name: 'Review order' })).toBeEnabled();
  } finally {
    await page.goto('/cart');
    for (const code of codes) {
      if (await line(code).count()) {
        await line(code).getByRole('button', { name: 'Remove', exact: true }).click();
        await expect(line(code)).toHaveCount(0);
      }
    }
    await page.goto('/account/addresses');
    const card = page.locator('.address-card').filter({ hasText: address });
    if (await card.count()) {
      await card.getByText('Delete', { exact: true }).click();
      await card.getByRole('button', { name: 'Confirm delete' }).click();
      await expect(card).toHaveCount(0);
    }
  }
});
