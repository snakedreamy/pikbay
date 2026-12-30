import { expect, test } from '@playwright/test';

test.describe('P4 Security Hardening & Edge-Case Regression Suite', () => {
  test('enforces Same-Origin Fetch Metadata & Origin guard on /api/* while allowing legitimate requests', async ({
    request,
    baseURL,
  }) => {
    // 1. Cross-site `Sec-Fetch-Site` must return 403 Forbidden
    const crossSite = await request.post('/api/auth/logout', {
      headers: {
        'Sec-Fetch-Site': 'cross-site',
      },
    });
    expect(crossSite.status()).toBe(403);

    // 2. Cross-origin `Origin` on speedtest upload or protected endpoints must return 403 Forbidden
    const badOrigin = await request.post('/api/speed/up', {
      headers: {
        Origin: 'https://attacker.example.com',
      },
      data: 'probe',
    });
    expect(badOrigin.status()).toBe(403);

    // 3. Legitimate same-origin `Origin` and `Sec-Fetch-Site` return 200 OK
    const goodOrigin = await request.get('/api/meta', {
      headers: {
        Origin: baseURL ?? 'http://127.0.0.1:18080',
        'Sec-Fetch-Site': 'same-origin',
      },
    });
    expect(goodOrigin.status()).toBe(200);
  });

  test('supports bookmark search from /tools via global palette, handles malformed URI, and isolates ReDoS in Worker', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // Entering `/tools` directly (without visiting `/` first) must still index bookmarks in the `/` palette
    await page.goto('/tools', { waitUntil: 'networkidle' });
    await page.keyboard.press('/');
    const palette = page.getByRole('dialog');
    const combo = palette.getByRole('combobox');
    await expect(combo).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(combo).toBeFocused();
    for (let i = 0; i < 18; i++) await page.keyboard.press('ArrowDown');
    const selected = palette.getByRole('option', { selected: true });
    await expect(selected).toHaveAttribute('id', 'palette-item-18');
    await expect(selected).toBeInViewport({ ratio: 0.98 });
    await page.keyboard.press('Escape');
    await expect(palette).toHaveCount(0);
    await page.keyboard.press('/');
    const searchInput = page.getByPlaceholder(/Type service name|输入服务名/i);
    await expect(searchInput).toBeVisible();
    await searchInput.fill('Jellyfin');
    await expect(page.getByRole('option', { name: /Jellyfin/i })).toBeVisible();
    await page.keyboard.press('Escape');

    // Malformed percent-encoded paths must render a clean 404 state instead of throwing `URIError`
    await page.goto('/tools/%E0%A4%A', { waitUntil: 'networkidle' });
    await expect(page.getByText(/404/)).toBeVisible();

    // Catastrophic regex backtracking (ReDoS) must be terminated within 800ms inside an isolated Web Worker
    await page.goto('/tools/regex', { waitUntil: 'networkidle' });
    await page.locator('#pk-rx-pattern').fill('(a+)+$');
    await page.locator('#pk-rx-sample').fill(`${'a'.repeat(34)}!`);
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible({ timeout: 5_000 });
    await expect(alert).toContainText(/800/);

    // Subsequent benign regex patterns must recover immediately
    await page.locator('#pk-rx-pattern').fill('a+');
    await expect(page.locator('.rx-mark').first()).toBeVisible();

    expect(pageErrors).toEqual([]);
  });
});

test('sign-out locks both tabs before the server responds, even without telemetry', async ({ context, page, request }) => {
  const meta = await (await request.get('/api/meta')).json();
  meta.auth = { enabled: true, authenticated: true };
  meta.features.system = false;
  await context.route('/api/meta', (route) => route.fulfill({ json: meta }));
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route('/api/auth/logout', async (route) => {
    await pending;
    await route.fulfill({ status: 503 });
  });
  const second = await context.newPage();
  await page.goto('/');
  await expect(page.locator('.bm-card').first()).toBeVisible();
  await second.goto('/tools');
  await second.keyboard.press('/');
  await expect(second.getByRole('option', { name: /Jellyfin/ })).toBeVisible();
  try {
    await page.getByRole('button', { name: /Sign out|退出/ }).click();
    for (const tab of [page, second]) {
      await expect(tab.locator('#pk-auth-pass')).toBeVisible();
      await expect(tab.locator('.bm-card, .pk-palette')).toHaveCount(0);
    }
  } finally {
    release();
  }
  await expect(page.getByText(/locked locally|已锁定/)).toBeVisible();
  await page.bringToFront();
  await expect(page.locator('#pk-auth-pass')).toBeVisible();
});
