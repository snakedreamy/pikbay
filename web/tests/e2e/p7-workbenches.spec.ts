import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';

async function open(page: Page, id: string) {
  await page.goto('/tools/' + id);
  await page.locator('select[name=ui-locale]').selectOption('zh-CN');
  await page.locator('.wb-shell__body > :not(.wb-shell__loading)').first().waitFor();
  return (name: string) => page.getByRole('button', { name, exact: true }).first();
}

async function drag(page: Page, selector: string, from: number[], to: number[]) {
  const surface = page.locator(selector);
  await surface.scrollIntoViewIfNeeded();
  const b = (await surface.boundingBox())!;
  await page.mouse.move(b.x + b.width * from[0], b.y + b.height * from[1]);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * to[0], b.y + b.height * to[1], { steps: 8 });
  await page.mouse.up();
}

test('推导只填空白、编辑可撤销、粘贴长整数、分列和导出', async ({ page }) => {
  const button = await open(page, 'data-workbench');
  const cell = (r: number, c: number) => page.locator(`[data-cell="${r}-${c}"]`);
  await button('载入示例').click();
  await button('示例推导').click();
  await expect(cell(1, 1)).toHaveText('Shanghai');
  await button('取消').click();
  await expect(cell(1, 1)).toBeEmpty();
  await button('示例推导').click();
  await button('填充 5 格').click();
  await expect(cell(0, 1)).toHaveText('Beijing');
  await button('撤销').click();
  await expect(cell(1, 1)).toBeEmpty();
  await button('重做').click();
  await expect(cell(1, 1)).toHaveText('Shanghai');
  await button('新建空表').click();
  await cell(0, 0).click();
  await page.locator('.sheet').evaluate((el) => {
    const d = new DataTransfer();
    d.setData('text/plain', '001\t9007199254740993\r\n002\t=1+2');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, cancelable: true, bubbles: true }));
  });
  await expect(cell(0, 1)).toHaveText('9007199254740993');
  await cell(0, 2).dblclick();
  const entry = page.getByRole('textbox', { name: '单元格' });
  await entry.fill('ID-001');
  await entry.press('Enter');
  await button('填充 1 格').click();
  await expect(cell(1, 2)).toHaveText('ID-002');
  await cell(0, 2).click();
  await button('文本处理').click();
  await page.getByLabel('文本处理', { exact: true }).selectOption('split');
  await page.getByLabel('分隔符').fill('-');
  await button('应用 · C').click();
  await expect(cell(1, 4)).toHaveText('002');
  await button('导出').click();
  const wait = page.waitForEvent('download');
  await button('导出 CSV').click();
  const csv = fs.readFileSync(await (await wait).path(), 'utf8');
  expect(csv).toContain('001,9007199254740993,ID-001');
  expect(csv).toContain("002,'=1+2,ID-002");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('9007199254740993');
});

test('跨页编辑、重复键关联、筛选导出与失败导入都不覆盖原数据', async ({ page }) => {
  const button = await open(page, 'data-workbench');
  const cell = (r: number, c: number) => page.locator(`[data-cell="${r}-${c}"]`);
  await button('导入数据').click();
  await page
    .getByLabel('粘贴文本或表格')
    .fill(['编号,名字', ...Array.from({ length: 85 }, (_, i) => `ID-${i},item${i}`)].join('\n'));
  await button('替换当前表格').click();
  await expect(cell(0, 0)).toHaveText('编号');
  await page.getByText('首行为表头').click();
  await button('下一页').click();
  await cell(41, 1).dblclick();
  await page.getByLabel('单元格', { exact: true }).fill('edited');
  await cell(42, 0).click();
  await expect(cell(41, 1)).toHaveText('edited');
  await expect(cell(42, 0)).toHaveText('ID-41');
  await button('文本处理').click();
  await page.getByLabel('文本处理', { exact: true }).selectOption('lookup');
  await page.getByLabel(/粘贴两列/).fill('ID-40\tFirst\nID-40\tDuplicate\nID-41\tUnique');
  await button('应用 · A').click();
  await expect(cell(41, 2)).toBeEmpty();
  await expect(cell(42, 2)).toHaveText('Unique');
  await button('筛选当前列').click();
  await page.getByRole('textbox', { name: '筛选当前列' }).fill('Unique');
  await button('导出').click();
  const wait = page.waitForEvent('download');
  await button('导出 CSV').click();
  const csv = fs.readFileSync(await (await wait).path(), 'utf8');
  expect(csv.trim()).toBe('编号,名字,\r\nID-41,item41,Unique');
  await button('清除筛选').click();
  await button('导入数据').click();
  await page.getByLabel('粘贴文本或表格').fill('a,"unterminated');
  await button('替换当前表格').click();
  await expect(page.getByRole('alert')).toContainText('无法解析');
  await button('下一页').click();
  await expect(cell(41, 1)).toHaveText('edited');
});

test('编辑器实际下载像素与拼接、标注、裁剪一致，撤销后能重新导出', async ({ page }) => {
  const button = await open(page, 'image-editor');
  const images = await page.evaluate(() =>
    ['red', 'blue'].map((color) => {
      const canvas = document.createElement('canvas');
      canvas.width = 200;
      canvas.height = 100;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 200, 100);
      return canvas.toDataURL().split(',')[1];
    })
  );
  await page.locator('input[type=file]').setInputFiles(
    images.map((s, i) => ({
      name: `source-${i}.png`,
      mimeType: 'image/png',
      buffer: Buffer.from(s, 'base64'),
    }))
  );
  const read = async () => {
    const wait = page.waitForEvent('download');
    await button('导出图片').click();
    const result = await wait;
    const bytes = fs.readFileSync(await result.path());
    return page.evaluate(
      async (data) => {
        const img = await createImageBitmap(new Blob([new Uint8Array(data)]));
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        img.close();
        const color = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data];
        return {
          w: c.width,
          h: c.height,
          top: color(10, 10),
          bottom: color(10, c.height - 10),
          center: color(100, 50),
          maskEdge: color(65, 50),
        };
      },
      [...bytes]
    );
  };
  expect(await read()).toMatchObject({
    w: 200,
    h: 200,
    top: [255, 0, 0, 255],
    bottom: [0, 0, 255, 255],
  });
  await button('遮挡').click();
  await drag(page, 'canvas', [0.3, 0.1], [0.8, 0.4]);
  expect((await read()).center).toEqual([12, 14, 17, 255]);
  await button('选择').click();
  const maskY = () => page.locator('.selection').evaluate((el: HTMLElement) => el.offsetTop);
  const before = await maskY();
  for (const x of [30, 100]) {
    const canvas = (await page.locator('canvas').boundingBox())!;
    await page.mouse.move(canvas.x + x, canvas.y + 50);
    await page.mouse.down();
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await page.mouse.up();
  }
  expect(await maskY()).toBe(before);
  await button('放大镜').click();
  await drag(page, 'canvas', [0.01, 0.05], [0.4, 0.45]);
  expect((await read()).maskEdge).toEqual([12, 14, 17, 255]);
  await button('撤销').click();
  await button('撤销').click();
  expect((await read()).center).toEqual([255, 0, 0, 255]);
  await button('裁剪').click();
  await drag(page, 'canvas', [0.05, 0.05], [0.8, 0.7]);
  await button('裁画布').click();
  const cropped = await read();
  expect(cropped.w).toBeCloseTo(150, -1);
  expect(cropped.h).toBeCloseTo(130, -1);
  await button('撤销').click();
  await button('拼接布局').click();
  await page.getByLabel('拼接布局', { exact: true }).selectOption('horizontal');
  await button('应用').click();
  expect(await read()).toMatchObject({ w: 400, h: 100 });
  await button('导出设置').click();
  for (const format of ['jpeg', 'webp']) {
    await page.getByLabel('导出格式').selectOption(format);
    expect(await read()).toMatchObject({ w: 400, h: 100 });
  }
  await button('遮挡').click();
  await drag(page, 'canvas', [0.1, 0.2], [0.25, 0.7]);
  await button('拼接布局').click();
  await page.getByLabel('拼接布局', { exact: true }).selectOption('vertical');
  await button('应用').click();
  const dialog = page.waitForEvent('dialog');
  const click = button('导出图片').click();
  const confirm = await dialog;
  expect(confirm.message()).toContain('遮挡可能错位');
  await confirm.dismiss();
  await click;
});

test('键盘面板独占测试快捷键、退出后归还搜索，鼠标可计数，设备报告保留', async ({ page }) => {
  const button = await open(page, 'device-info');
  await button('键盘').click();
  const board = page.locator('.keyboard');
  await expect(board).toBeFocused();
  await page.keyboard.press('/');
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(board.locator('[data-key=Slash]')).toHaveClass(/done/);
  await expect(board.locator('[data-key=KeyK]')).toHaveClass(/done/);
  await page.keyboard.press('Escape');
  await page.keyboard.press('/');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await button('鼠标').click();
  await page.locator('canvas.trail').dblclick();
  await expect(page.getByText('左键 2', { exact: true })).toBeVisible();
  await button('屏幕').click();
  for (const [color, rgb] of [
    ['red', [255, 0, 0]],
    ['green', [0, 255, 0]],
    ['blue', [0, 0, 255]],
  ] as const) {
    await page.getByLabel('测试图案').selectOption(color);
    await expect
      .poll(() =>
        page
          .locator('canvas.display')
          .evaluate((el: HTMLCanvasElement) => [...el.getContext('2d')!.getImageData(0, 0, 1, 1).data])
      )
      .toEqual([...rgb, 255]);
  }
  await page.evaluate(() => {
    const pad = {
      connected: true,
      index: 0,
      id: 'Test controller',
      axes: [0, 0],
      buttons: [{ pressed: false, value: 0 }],
    };
    Object.defineProperty(navigator, 'getGamepads', { value: () => [pad] });
    window.addEventListener('move-stick', () => {
      pad.axes[0] = 0.75;
      pad.buttons[0] = { pressed: true, value: 1 };
    });
  });
  await button('手柄').click();
  await expect(page.locator('.stick')).toContainText('X 0.000');
  await page.evaluate(() => window.dispatchEvent(new Event('move-stick')));
  await expect(page.locator('.stick')).toContainText('X 0.750');
  await expect(page.getByText('B0 1.00')).toBeVisible();
  await button('设备诊断').click();
  await expect(page.locator('.di-codec-card')).toHaveCount(8);
});

test('测量尺需校准、游标锁定和刻度转换，缩放后旧值失效', async ({ page }) => {
  const button = await open(page, 'screen-ruler');
  await expect(page.locator('.ruler output')).toHaveCount(0);
  await page.getByLabel('校准方式').selectOption('reference');
  await page.getByRole('slider').evaluate((el: HTMLInputElement) => {
    el.value = '200';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await button('完成校准').click();
  await expect(page.getByText(/4.000 px\/mm/)).toBeVisible();
  const initial = await page.locator('.ruler output').innerText();
  await button('游标 B').press('Shift+ArrowLeft');
  expect(await page.locator('.ruler output').innerText()).not.toEqual(initial);
  await page.getByLabel('单位', { exact: true }).selectOption('cm');
  await expect(page.locator('.ruler output')).toContainText('cm');
  await button('锁定').click();
  const fixed = await page.locator('.ruler output').innerText();
  await drag(page, '.ruler .surface svg', [0.72, 0.5], [0.5, 0.5]);
  await expect(page.locator('.ruler output')).toHaveText(fixed);
  await page.evaluate(() => {
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
    window.dispatchEvent(new Event('resize'));
  });
  await expect(page.locator('.ruler output')).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('重新校准');
});

test('手机触控覆盖记录与新工作台无页面横向溢出', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, hasTouch: true, viewport: { width: 390, height: 844 } });
  try {
    for (const id of ['image-editor', 'screen-ruler', 'data-workbench', 'device-info']) {
      const button = await open(page, id);
      if (id === 'image-editor') {
        const image = await page.evaluate(
          () => document.createElement('canvas').toDataURL().split(',')[1]
        );
        await page.locator('input[type=file]').setInputFiles({
          name: 'touch.png',
          mimeType: 'image/png',
          buffer: Buffer.from(image, 'base64'),
        });
        const brushes = page.locator('.brushes');
        await expect(brushes).toBeVisible();
        expect(await brushes.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
        await button('遮挡').tap();
        await expect(button('遮挡')).toHaveAttribute('aria-pressed', 'true');
      } else if (id === 'data-workbench') {
        await button('载入示例').tap();
        await button('示例推导').tap();
        await expect(page.locator('[data-cell="1-1"]')).toBeInViewport({ ratio: 0.7 });
      } else if (id === 'device-info') {
        await button('触控').tap();
        await page.locator('canvas.trail').tap();
        await expect(page.getByText('覆盖 1 / 160')).toBeVisible();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    }
  } finally {
    await page.close();
  }
});
