import { expect, test } from '@playwright/test';

test.describe('P2 Global Telemetry Strip, Auto Multi-Disk Discovery & Bookmarks', () => {
  test('renders live 1s /api/system telemetry strip globally across workspaces with auto-discovered disks', async ({
    page,
    request,
  }) => {
    await page.waitForTimeout(200);
    const sysRes = await request.get('/api/system');
    expect(sysRes.status()).toBe(200);
    const sysJson = await sysRes.json();
    expect(sysJson.refreshSeconds).toBe(1);
    expect(sysJson.memory.totalBytes).toBeGreaterThan(0);
    expect(sysJson.disks.length).toBeGreaterThanOrEqual(1);

    await page.goto('/', { waitUntil: 'networkidle' });

    // Verify the global recessed hardware telemetry strip stays live across workspaces
    const sysStrip = page.locator('.sys-strip');
    await expect(sysStrip).toBeVisible();
    await expect(sysStrip.locator('.sys-bay')).toHaveCount(3);
    await expect(sysStrip).toContainText(/GiB/);

    await page.goto('/speedtest', { waitUntil: 'networkidle' });
    await expect(sysStrip).toBeVisible();
    await expect(sysStrip.locator('.sys-bay')).toHaveCount(3);

    // Verify global command palette covers both configured bookmarks and local tools
    await page.keyboard.press('/');
    const searchInput = page.getByPlaceholder(/Type service name|输入服务名/i);
    await expect(searchInput).toBeVisible();
    await searchInput.fill('Proxmox');
    await expect(page.getByRole('option', { name: /Proxmox VE/i })).toBeVisible();

    await searchInput.fill('Base64');
    await expect(page.getByRole('option', { name: /Base64/i })).toBeVisible();
  });
});

test('follows the selected disk by path after a reorder and falls back on removal', async ({ page }) => {
  const a = { label: 'Alpha', path: '/a', usedBytes: 10, totalBytes: 100, percent: 10 };
  const b = { ...a, label: 'Beta', path: '/b', percent: 85, usedBytes: 85 };
  let disks = [a, b];
  await page.route('/api/system', (route) => route.fulfill({ json: { disks } }));
  await page.goto('/');
  const tabs = page.locator('.sys-disk-tab');
  await tabs.last().click();
  disks = [b, a];
  await expect(tabs.first()).toHaveText('Beta');
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  disks = [a, { ...b, label: 'Gamma', path: '/c' }];
  await expect(tabs.last()).toHaveText('Gamma');
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
});
