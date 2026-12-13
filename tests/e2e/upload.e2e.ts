import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';

const code = '0004597';
const headers = ['SKU', 'Part Name', 'Price EUR', 'Qty'];
const xlsx = 'supplier-4597.xlsx';
const tsv = 'revised-4597.tsv';

function workbook(formula = false) {
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const header = headers.map((label, i) =>
    `<c r="${'ABCD'[i]}1" t="inlineStr"><is><t>${label}</t></is></c>`).join('');
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(`<Types xmlns="${pkg}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}.worksheet+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="${mime}.styles+xml"/>
    </Types>`),
    '_rels/.rels': strToU8(`<Relationships xmlns="${pkg}/relationships">
      <Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/>
    </Relationships>`),
    'xl/workbook.xml': strToU8(`<workbook xmlns="${main}" xmlns:r="${rel}">
      <sheets><sheet name="Supplier" sheetId="1" r:id="rId1"/></sheets>
    </workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<Relationships xmlns="${pkg}/relationships">
      <Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/>
    </Relationships>`),
    'xl/styles.xml': strToU8(`<styleSheet xmlns="${main}">
      <numFmts count="1"><numFmt numFmtId="164" formatCode="0000000"/></numFmts>
      <cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs>
    </styleSheet>`),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet xmlns="${main}"><sheetData>
      <row r="1">${header}</row>
      <row r="4">
        <c r="A4" s="1"><v>4597</v></c>
        <c r="B4" t="inlineStr"><is><t>Tail lamp</t></is></c>
        <c r="C4">${formula ? '<f>25/2</f>' : ''}<v>12.5</v></c>
        <c r="D4"><v>6</v></c>
      </row>
    </sheetData></worksheet>`),
  });
  return { name: formula ? 'formula-4597.xlsx' : xlsx, mimeType: mime + '.sheet', buffer: Buffer.from(bytes) };
}

async function preview(page: Page, file: ReturnType<typeof workbook>) {
  await page.getByLabel('Catalogue CSV').setInputFiles(file);
  await expect(page.locator('[data-upload-name]')).toHaveText(file.name);
  await page.getByRole('button', { name: 'Preview upload' }).click();
}

async function publish(page: Page, action: 'Apply catalogue' | 'Apply corrections') {
  const acknowledgement = page.locator('input[name="acknowledge"]');
  await expect(acknowledgement).not.toBeChecked();
  await acknowledgement.check();
  await page.getByRole('button', { name: action + ' (1)', exact: true }).click();
  await expect(page).toHaveURL(/\/staff\?notice=imported$/);
}

async function inventory(page: Page) {
  await page.goto('/staff/inventory');
  await page.getByLabel('Search inventory').fill(code);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  return page.locator('.inventory-row').filter({ hasText: code });
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Email address').fill('staff@ballykeel.example');
  await page.getByLabel('Password', { exact: true }).fill('BallykeelDemo2026!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/staff$/);
});

test('a cached Excel formula is rejected before publication', async ({ page }) => {
  await preview(page, workbook(true));
  await expect(page.getByText('Excel row 4 contains a formula. Paste values only.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply catalogue' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Upload history' }).click();
  await expect(page.getByRole('link', { name: 'formula-4597.xlsx' })).toHaveCount(0);
});

test('staff publish Excel, then correct a TSV price without losing a stock adjustment', async ({ page }) => {
  const mapping = page.getByRole('region', { name: 'Column mapping' });
  const part = page.getByRole('table', { name: 'Catalogue comparison' }).getByRole('row').filter({ hasText: code });
  const cells = part.getByRole('cell');
  await preview(page, workbook());
  await expect(mapping).toContainText('Excel · Supplier');
  await expect(mapping.locator('dt')).toHaveText(headers);
  await expect(mapping.locator('dd code')).toHaveText(['part_number', 'description', 'list_price', 'stock']);
  await expect(part).toContainText('Line 4');
  await expect(cells).toHaveText(['€12.50', '6']);
  await publish(page, 'Apply catalogue');

  await preview(page, {
    name: tsv, mimeType: 'text/tab-separated-values',
    buffer: Buffer.from(headers.join('\t') + `\r\n${code}\tTail lamp\t16.75\t11\r\n`),
  });
  await expect(mapping).toContainText('UTF-8 · Tab');
  await expect(part.locator('del')).toContainText(['€12.50', '6']);
  await expect(part.locator('ins')).toContainText(['€16.75', '11']);
  await publish(page, 'Apply catalogue');

  const row = await inventory(page);
  await expect(row).toContainText('€16.75');
  await expect(row.getByTestId('inventory-stock')).toHaveText('11');
  await row.getByRole('link', { name: 'Manage stock' }).click();
  await page.getByLabel('Adjustment type').selectOption('adjust');
  await page.getByLabel('Quantity', { exact: true }).fill('-1');
  await page.getByLabel('Reason', { exact: true }).fill('Damaged tail lamp');
  await page.getByRole('button', { name: 'Save stock' }).click();
  await expect(page.getByTestId('adjustment-stock')).toHaveText('10');

  await page.goto('/staff/uploads');
  await expect(page.getByRole('link', { name: xlsx })).toBeVisible();
  await page.getByRole('link', { name: tsv }).click();
  await expect(page.getByRole('heading', { name: tsv })).toBeVisible();
  const revision = new URL(page.url()).pathname.split('/').at(-1);
  await expect(part).toContainText('Keep current stock');
  await page.getByRole('button', { name: 'Preview corrections' }).click();
  await expect(page.getByRole('heading', { name: 'Review corrections' })).toBeVisible();
  await expect(cells.first().locator('del')).toContainText('€16.75');
  await expect(cells.first().locator('ins')).toContainText('€12.50');
  await expect(cells.last()).toHaveText('10');
  await publish(page, 'Apply corrections');

  await page.getByRole('link', { name: 'Upload history' }).click();
  await expect(page.getByRole('link', { name: `Correction for upload #${revision}` })).toBeVisible();
  await page.getByRole('link', { name: tsv }).click();
  await expect(part.locator('ins')).toContainText(['€16.75', '11']);
  const corrected = await inventory(page);
  await expect(corrected).toContainText('€12.50');
  await expect(corrected.getByTestId('inventory-stock')).toHaveText('10');
});
