import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/** Generate a real image in the browser; only use synthetic test content. */
async function picture(page: Page, type: string, width = 128, height = 72) {
  const data = await page.evaluate(({ type, width, height }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'red';
    ctx.fillRect(0, 0, width, height);
    return canvas.toDataURL(type).split(',')[1]!;
  }, { type, width, height });
  return Buffer.from(data, 'base64');
}

test('replaces, verifies and clears metadata in three real containers without copying trailing data', async ({ page }) => {
  await page.goto('/tools/image-studio');
  const picker = page.locator('.wb-shell input[type=file]');
  const preview = page.getByTestId('image-synthetic-preview');
  const panel = page.getByTestId('image-privacy-panel');
  const stats = page.getByTestId('image-output-stats');
  const download = async (name: RegExp) => {
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name }).click();
    const file = await pending;
    expect(file.suggestedFilename()).not.toContain('private');
    return fs.readFileSync(await file.path());
  };
  for (const format of ['jpeg', 'png', 'webp']) {
    const mimeType = `image/${format}`;
    const name = `private.${format}`;
    const original = await picture(page, mimeType);
    const buffer = Buffer.concat([original, Buffer.from('private-footer')]);
    await picker.setInputFiles({ name, mimeType, buffer });
    await expect(panel).toContainText(/trailing|appended|尾部/i);
    await expect(preview).toHaveCount(0);
    await page.getByRole('radio', { name: /fictional|替换为虚构/i }).click();
    const first = await preview.innerText();
    await preview.getByRole('button').click();
    expect(await preview.innerText()).not.toBe(first);
    const author = (await preview.innerText()).match(/Alias-\w+/)![0];
    await page.locator('#pk-is-fmt').selectOption(mimeType);
    await expect(stats).toContainText(/verified|重检/i);
    const encoded = await download(/Export copy|导出副本/i);
    const replaced = await download(/Replace metadata losslessly|无损替换元数据/i);
    for (const copy of [encoded, replaced]) {
      expect(copy.includes('private-footer')).toBe(false);
      expect(copy.includes(author)).toBe(true);
      // JPEG's first APP segment may change when EXIF is added; it is not part of SOI.
      const magic = format === 'jpeg' ? 2 : format === 'png' ? 8 : 4;
      expect(copy.subarray(0, magic)).toEqual(original.subarray(0, magic));
      expect(copy.includes(format === 'jpeg' ? 'Exif\0\0II' : format === 'png' ? 'eXIfII' : 'EXIF')).toBe(true);
      const size = await page.evaluate(async (bytes) => {
        const bmp = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
        const dimensions = [bmp.width, bmp.height];
        bmp.close();
        return dimensions;
      }, [...copy]);
      expect(size).toEqual([128, 72]);
    }
    await picker.setInputFiles({ name, mimeType, buffer: replaced });
    await expect(panel).toContainText(/Location|位置/);
    await panel.getByRole('button').click();
    await expect(panel).toContainText(author);
    const cleared = await download(/Strip metadata losslessly|无损去除元数据/i);
    expect(cleared.includes(author)).toBe(false);
    expect(cleared.includes('DemoCam')).toBe(false);
  }
});

test('redactions block original-pixel downloads and an oversized replacement invalidates the old output', async ({ page }) => {
  await page.goto('/tools/image-studio');
  const picker = page.locator('.wb-shell input[type=file]');
  const upload = async (width: number, height: number) => picker.setInputFiles({
    name: 'input.png', mimeType: 'image/png', buffer: await picture(page, 'image/png', width, height),
  });
  await upload(1280, 720);
  const canvas = page.locator('.is-canvas');
  await expect(canvas).toBeVisible();
  await page.getByRole('radio', { name: /Heavy Blur|重度模糊/i }).click();
  await canvas.scrollIntoViewIfNeeded();
  const b = (await canvas.boundingBox())!;
  await page.mouse.move(b.x + 2, b.y + 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width - 2, b.y + b.height - 2, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('.is-lossless')).toHaveCount(0);
  await expect(page.getByTestId('image-output-stats')).toBeVisible();
  await upload(16385, 4);
  await expect(page.getByRole('alert')).toContainText('16384');
  await expect(page.getByTestId('image-output-stats')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Export copy|导出副本/ })).toBeDisabled();
});

test('masks credentials and gives additional URL parameters distinct identities', async ({ page }) => {
  for (const [tool, fields] of Object.entries({ hmac: ['hmac-key'], totp: ['totp-secret'], bcrypt: ['bc-pass', 'bc-vpass'] })) {
    await page.goto(`/tools/${tool}`);
    for (const field of fields) await expect(page.locator(`#pk-${field}`)).toHaveAttribute('type', 'password');
  }
  await page.locator('#pk-bc-pass').fill('test input');
  await page.getByRole('button', { name: /Compute Hash|生成哈希|计算哈希/ }).click();
  const result = page.locator('.pk-codeblock__pre').first();
  await expect(result).toBeVisible();
  await page.locator('#pk-bc-rounds').selectOption('8');
  await expect(result).not.toBeVisible();
  await page.getByRole('button', { name: /Compute Hash|计算哈希/ }).click();
  await expect(result).toBeVisible();
  await page.locator('#pk-bc-pass').fill('new value');
  await expect(result).not.toBeVisible();
  await page.goto('/tools/url-parser');
  const raw = page.locator('#pk-up-raw');
  const pass = page.locator('#pk-up-pass');
  const query = Array.from({ length: 12 }, (_, i) => `k${i}=v`).join('&');
  await raw.fill(`https://example:sample@example.test/?${query}`);
  await expect(raw).toHaveAttribute('type', 'password');
  await expect(pass).toHaveAttribute('type', 'password');
  await expect(pass).toHaveValue('sample');
  await expect(result).toContainText('••••••');
  await expect(result).not.toContainText('sample');
  await page.locator('.pk-input__reveal').last().click();
  await expect(pass).toHaveAttribute('type', 'text');
  const rows = page.locator('.up-table tbody tr');
  await expect(rows).toHaveCount(12);
  await page.getByRole('button', { name: /Add Parameter|添加参数|新增参数/ }).click();
  await expect(rows).toHaveCount(13);
  await rows.last().getByRole('button').last().click();
  await expect(rows).toHaveCount(12);
  await page.locator('.pk-input__clear').first().click();
  await expect(pass).toHaveValue('');
  await expect(rows).toHaveCount(0);
  await expect(result).not.toBeVisible();
});
