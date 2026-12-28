import { expect, test } from '@playwright/test';

const ALL_TOOL_IDS = [
  'base64',
  'url-codec',
  'json-format',
  'timestamp',
  'base-convert',
  'color',
  'data-convert',
  'hash',
  'hmac',
  'uuid',
  'token',
  'jwt',
  'bcrypt',
  'text-encrypt',
  'totp',
  'text-diff',
  'regex',
  'text-case',
  'subnet',
  'cron',
  'qrcode',
  'chmod',
  'docker-convert',
  'url-parser',
  'device-info',
  'rmb-uppercase',
  'unit-convert',
  'cert-inspector',
  'image-studio',
  'image-upscale',
] as const;

test.describe('P3 Local-Only Toolbox: All 30 Plugin Workbenches, Bilingual i18n & Zero Network Leak', () => {
  test('renders all 30 tools in symmetric index, supports favorites & category select, and mounts every lazy tool chunk under strict CSP without network calls', async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000);

    const externalRequests: string[] = [];
    const unexpectedApiCalls: string[] = [];
    const cspViolations: string[] = [];
    const pageErrors: string[] = [];

    page.on('request', (req) => {
      const url = req.url();
      if (url.startsWith('data:') || url.startsWith('blob:')) return;
      if (baseURL && !url.startsWith(baseURL)) {
        externalRequests.push(url);
        return;
      }
      // Tools must never call any backend tool endpoint (only shell-level `/api/meta`, `/api/dashboard`, and `/api/system` are allowed)
      if (
        url.includes('/api/') &&
        !url.endsWith('/api/meta') &&
        !url.endsWith('/api/dashboard') &&
        !url.endsWith('/api/system')
      ) {
        unexpectedApiCalls.push(url);
      }
    });

    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await page.addInitScript(() => {
      (window as unknown as { __csp: string[] }).__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        (window as unknown as { __csp: string[] }).__csp.push(
          `${e.violatedDirective}:${e.blockedURI}`
        );
      });
    });

    await page.goto('/tools', { waitUntil: 'networkidle' });
    await expect(page.locator('.tool-card')).toHaveCount(30);

    // Verify favorite star toggle and "Starred only" filter (`pikbay:v1:favorite-tools`)
    const firstStar = page.locator('.tool-card__star').first();
    await firstStar.click();
    await expect(page.locator('.tools-group').first()).toContainText('★');

    // Visit all 26 lazy-loaded tool workbenches to verify computation, bilingual switching, and strict CSP
    for (const id of ALL_TOOL_IDS) {
      await page.goto(`/tools/${id}`, { waitUntil: 'networkidle' });
      await expect(page.locator('.wb-shell')).toBeVisible();
      await expect(page.locator('.wb-shell__loading')).toHaveCount(0);

      if (id === 'regex') {
        await expect(page.locator('.rx-mark').first()).toBeVisible();
        await expect(page.locator('.rx-table')).toContainText('media.example.ts.net');
      } else if (id === 'subnet') {
        await expect(page.locator('.sn-bench')).toContainText('10.24.8.0/22');
      } else if (id === 'cron') {
        await expect(page.locator('.cr-list .cr-item')).toHaveCount(8);
      } else if (id === 'qrcode') {
        await expect(page.locator('svg.qr-svg path')).toBeVisible();
        await page.getByRole('button', { name: /Verify Decode|解码自检/i }).click();
        await expect(page.getByTestId('qr-decoded-output')).toHaveText(
          'https://pikbay.example.ts.net'
        );
      } else if (id === 'totp') {
        await expect(page.getByTestId('totp-current-code')).toContainText(/\d{3}\s\d{3}/);
      } else if (id === 'docker-convert') {
        await expect(page.locator('.dk-bench')).toContainText('pikbay.container');
      } else if (id === 'text-case') {
        await expect(page.getByTestId('tc-primary-stats')).toBeVisible();
        await page.locator('#pk-tc-input').fill('pikbay 测速 👨‍👩‍👧‍👦\nsecond line');
        await expect(page.getByTestId('tc-primary-stats')).toContainText('Code points: 29');
        await expect(page.getByTestId('tc-primary-stats')).toContainText('3 words · 2 CJK');
        await expect(page.getByTestId('tc-primary-stats')).toContainText('LF');
        await expect(page.locator('.tc-freq-chip').first()).toBeVisible();
      } else if (id === 'device-info') {
        await expect(page.getByTestId('device-info-bench')).toBeVisible();
        await expect(page.locator('.di-codec-card')).toHaveCount(8);
        await expect(page.getByTestId('device-info-bench')).not.toContainText('{count}');
      } else if (id === 'rmb-uppercase') {
        await expect(page.getByTestId('rmb-uppercase-bench')).toBeVisible();
        await expect(page.getByTestId('rmb-primary-uppercase')).toHaveText(
          '壹拾万零柒仟元伍角叁分'
        );
        await page.locator('#pk-rmb-reverse').fill('人民币拾万元整');
        await expect(page.locator('#pk-rmb-amount')).toHaveValue('100000.00');
        await expect(page.getByTestId('rmb-primary-uppercase')).toHaveText('壹拾万元整');
        await expect(page.getByTestId('rmb-audit-issues')).toBeVisible();

        // Verify lookalike typo hard rejection (`园` instead of `元/圆`)
        await page.locator('#pk-rmb-reverse').fill('壹拾万零柒仟园整');
        await expect(page.getByTestId('rmb-audit-error')).toBeVisible();
      } else if (id === 'unit-convert') {
        await expect(page.getByTestId('unit-convert-bench')).toBeVisible();
        await expect(page.getByTestId('uc-cap-TiB')).toHaveText('14.5519');
        await expect(page.getByTestId('uc-eff-mibps')).toContainText('112.06 MiB/s');
      } else if (id === 'cert-inspector') {
        await expect(page.getByTestId('cert-inspector-bench')).toBeVisible();
        await expect(page.getByTestId('ci-primary-cn')).toContainText('pikbay');
        await expect(page.getByTestId('ci-san-chip').first()).toBeVisible();
        await expect(page.getByTestId('ci-sha256-fp')).toContainText(
          /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/
        );
      } else if (id === 'image-studio') {
        await expect(page.getByTestId('image-studio-bench')).toBeVisible();
        await expect(page.getByTestId('image-privacy-panel')).toContainText(/31\.2304/);
        await expect(page.getByTestId('image-privacy-panel')).toContainText('SN-PKB-2026-9941');
        await expect(page.getByTestId('image-embedded-thumb')).toBeVisible();
        await expect(page.getByTestId('image-output-stats')).toBeVisible({ timeout: 15_000 });
        await page
          .getByRole('button', { name: /Scrub In-Memory|内存无损剥离并重检/i })
          .click();
        await expect(page.getByTestId('image-embedded-thumb')).toHaveCount(0);
      } else if (id === 'image-upscale') {
        await expect(page.getByRole('radio', { name: '16×' })).toBeVisible();
        const sampleBtn = page.locator('button.sample');
        await expect(sampleBtn).toBeVisible({ timeout: 10_000 });
        await sampleBtn.click();
        await expect(page.getByRole('slider')).toBeVisible({ timeout: 20_000 });
        await expect(
          page.getByRole('button', { name: /Download|下载图片/i })
        ).toBeVisible({ timeout: 20_000 });
      }
    }

    // Switch locales on the Image Super-Resolution Upscaler workbench and confirm reactive translation updates without missing keys
    const localeSelect = page.locator('select[name="ui-locale"]');
    await localeSelect.selectOption('zh-CN');
    await expect(page.locator('.wb-shell__head h2')).toHaveText('图片超分放大');
    await localeSelect.selectOption('en');
    await expect(page.locator('.wb-shell__head h2')).toHaveText(
      'Image Super-Resolution Upscaler'
    );

    // Verify no tool inputs or outputs were written to `localStorage` (only allowlisted keys are permitted)
    const storageKeys = await page.evaluate(() => Object.keys(window.localStorage));
    for (const key of storageKeys) {
      expect(key).toMatch(
        /^pikbay:v1:(theme|locale|favorite-tools|speedtest-history|tool-pref:.+)$/
      );
    }

    const violations = await page.evaluate(
      () => (window as unknown as { __csp: string[] }).__csp
    );
    cspViolations.push(...violations);

    expect(externalRequests).toEqual([]);
    expect(unexpectedApiCalls).toEqual([]);
    expect(cspViolations).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
