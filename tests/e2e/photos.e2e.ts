import { expect, test, type Locator, type Page } from '@playwright/test';

async function signIn(page: Page, email: string) {
  await page.goto('/');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('BallykeelDemo2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function expectLoaded(photo: Locator, src: string) {
  await expect(photo).toHaveAttribute('src', src);
  await photo.scrollIntoViewIfNeeded();
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
}

test('staff photos load in both catalogue views, resize before upload and revert to the illustration', async ({
  page: staff, browser, baseURL, request,
}) => {
  // Generate local image fixtures from the public page before entering credentials.
  await staff.setViewportSize({ width: 1400, height: 800 });
  await staff.goto('/');
  const png = await staff.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 360, height: 72 } });
  const jpeg = await staff.screenshot({ type: 'jpeg', quality: 90 });
  await signIn(staff, 'staff@ballykeel.example');
  const code = 'BRK-1042';
  const editor = '/staff/inventory?category=Brakes&type=Brake+pads&part=' + code;
  await staff.goto(editor);
  const panel = staff.locator('#part-image');
  const file = panel.getByLabel('Photo file');
  const image = panel.locator('img');
  const fallback = '/parts/pads.svg';
  await expectLoaded(image, fallback);
  const garage = await browser.newPage({ baseURL });
  try {
    await file.setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: png });
    await expect(panel.locator('#photo-status')).toContainText('Ready');
    await expect(panel.locator('canvas')).toBeVisible();
    await panel.getByRole('button', { name: 'Upload photo' }).click();
    await expect(image).toHaveAttribute('src', /^\/part-images\//);
    await expect(staff.getByLabel('Part type', { exact: true })).toHaveValue('Brake pads');
    const original = (await image.getAttribute('src'))!;
    await expectLoaded(image, original);
    expect((await request.get(original, { maxRedirects: 0 })).status()).toBe(303);

    await signIn(garage, 'harbour@demo.example');
    await garage.goto('/trade?q=' + code);
    await expectLoaded(garage.locator('.catalogue-list .part-image'), original);
    const csrf = await garage.locator('form[action="/logout"] [name="csrf"]').inputValue();
    const removal = {
      headers: { origin: new URL(garage.url()).origin }, maxRedirects: 0,
      form: { csrf, partNumber: code, currentId: original.split('/').at(-1)!, action: 'remove' },
    };
    expect((await garage.request.post('/staff/images', removal)).status()).toBe(403);
    expect((await staff.request.post('/staff/images', removal)).status()).toBe(403);

    await file.setInputFiles({ name: 'large.jpg', mimeType: 'image/jpeg', buffer: jpeg });
    await expect(panel.locator('#photo-status')).toContainText('Resized');
    await panel.getByRole('button', { name: 'Replace photo' }).click();
    await expect(image).not.toHaveAttribute('src', original);
    await expect(image).toHaveAttribute('src', /^\/part-images\//);
    const replacement = (await image.getAttribute('src'))!;
    expect((await staff.request.get(original)).status()).toBe(404);
    await garage.getByRole('link', { name: 'Grid view' }).click();
    const gridPhoto = garage.locator('.catalogue-grid .part-image');
    await expectLoaded(gridPhoto, replacement);
    expect(await gridPhoto.evaluate(img => img.naturalWidth)).toBeLessThanOrEqual(1024);
    expect((await (await garage.request.get(replacement)).body()).length).toBeLessThanOrEqual(128 * 1024);

    await panel.getByRole('button', { name: 'Remove photo' }).click();
    await expectLoaded(image, fallback);
    await expect(staff.getByLabel('Category', { exact: true })).toHaveValue('Brakes');
    await garage.reload();
    await expectLoaded(gridPhoto, fallback);
    expect((await garage.request.get(replacement)).status()).toBe(404);
  } finally {
    await garage.close();
    await staff.goto(editor);
    const remove = panel.getByRole('button', { name: 'Remove photo' });
    if (await remove.count()) await remove.click();
  }
});
