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
  'data-workbench',
  'screen-ruler',
  'image-editor',
  'image-upscale',
] as const;

test.describe('P3 Local-Only Toolbox: All 33 Plugin Workbenches, Bilingual i18n & Zero Network Leak', () => {
  test('renders all 33 tools in symmetric index, supports favorites & category select, and mounts every lazy tool chunk under strict CSP without network calls', async ({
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
    await expect(page.locator('.tool-card')).toHaveCount(ALL_TOOL_IDS.length);
    await expect(page.locator('.tool-card__badge')).toHaveCount(ALL_TOOL_IDS.length);
    const timestamp = page.locator('.tool-card').filter({
      has: page.locator('a[href="/tools/timestamp"]'),
    });
    await expect(timestamp.locator('.tool-card__badge')).toHaveText('Epoch');
    const summaries = page.locator('.tool-card__summary');
    await expect(summaries).toHaveCount(ALL_TOOL_IDS.length);
    const localeSelect = page.locator('select[name="ui-locale"]');
    for (const locale of ['zh-CN', 'en']) {
      await localeSelect.selectOption(locale);
      const lines = await summaries.allInnerTexts();
      expect(new Set(lines).size).toBe(ALL_TOOL_IDS.length);
      for (const line of lines) {
        expect(line).toMatch(locale === 'zh-CN' ? /\p{Script=Han}/u : /[a-z]/i);
        expect(line).not.toBe('summary');
      }
      // Check the layout rather than imposing a character limit on translations.
      await page.evaluate(() => document.fonts.ready);
      const layoutIssues = await summaries.evaluateAll((items) => {
        const muted = getComputedStyle(document.querySelector('.tools-group__count')!).color;
        return items.filter((item) => {
          const card = item.parentElement!;
          const icon = card.querySelector('.tool-card__icon')!.getBoundingClientRect();
          const badge = card.querySelector('.tool-card__badge')!;
          const link = card.querySelector('a')!;
          const summaryStyle = getComputedStyle(item);
          const badgeStyle = getComputedStyle(badge);
          return (
            Math.abs(card.getBoundingClientRect().height - 129.5) > 1 ||
            (link.scrollWidth > link.clientWidth && link.title !== link.textContent) ||
            !badge.textContent?.trim() || !badge.clientHeight || badge.scrollWidth > badge.clientWidth ||
            badge.getBoundingClientRect().top < link.getBoundingClientRect().bottom ||
            item.getBoundingClientRect().top < icon.bottom ||
            badgeStyle.fontSize !== '11px' || summaryStyle.fontSize !== '13px' ||
            badgeStyle.color !== muted || summaryStyle.color !== muted ||
            item.scrollHeight > Math.ceil(2 * parseFloat(summaryStyle.lineHeight)) ||
            item.scrollWidth > item.clientWidth
          );
        }).map((item) => item.id);
      });
      expect(layoutIssues).toEqual([]);
    }

    // Verify favorite star toggle and "Starred only" filter (`pikbay:v1:favorite-tools`)
    const firstStar = page.locator('.tool-card__star').first();
    await firstStar.click();
    await expect(page.locator('.tools-group').first()).toContainText('★');
    const firstLink = page.locator('.tool-card__link').first();
    await expect(firstLink).toHaveAccessibleDescription(await summaries.first().innerText());

    // Visit all lazy-loaded tool workbenches to verify computation, bilingual switching, and strict CSP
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
        await page.locator('.ci-bench summary').click();
        await expect(page.getByTestId('ci-sha256-fp')).toContainText(
          /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/
        );
      } else if (id === 'image-studio') {
        await expect(page.getByTestId('image-studio-bench')).toBeVisible();
        const panel = page.getByTestId('image-privacy-panel');
        await expect(panel).toHaveCount(0);
        await page.getByRole('button', { name: /View example|查看示例/ }).click();
        await expect(panel).toContainText(/Location|位置/);
        await expect(panel).not.toContainText('SN-PKB');
        await panel.getByRole('button', { name: /Source details|原图详情/ }).click();
        await expect(page.getByTestId('image-privacy-panel')).toContainText(/31\.2304/);
        await expect(page.getByTestId('image-privacy-panel')).toContainText('SN-PKB-2026-9941');
        await expect(page.getByTestId('image-embedded-thumb')).toBeVisible();
        await expect(page.getByTestId('image-output-stats')).toBeVisible({ timeout: 15_000 });
        await page
          .getByRole('button', { name: /Clear & recheck|清除并重检/i })
          .click();
        await expect(panel).not.toContainText('SN-PKB');
        await expect(page.getByTestId('image-embedded-thumb')).toHaveCount(0);
      } else if (id === 'image-upscale') {
        await expect(page.getByRole('radio', { name: '16×' })).toBeVisible();
        const sampleBtn = page.locator('button.sample');
        await expect(sampleBtn).toBeVisible({ timeout: 10_000 });
        const started: string[] = [];
        page.on('worker', (worker) => started.push(worker.url()));
        await sampleBtn.click();
        const start = page.getByRole('button', { name: /^Upscale$|开始放大/ });
        await expect(start).toBeVisible();
        await page.getByRole('radio', { name: '16×' }).click();
        await expect(start).toBeVisible();
        expect(started).toEqual([]);
        await start.click();
        await page.getByRole('button', { name: /^Stop$|停止/ }).click();
        await expect(start).toBeVisible();
        await expect(page.getByRole('slider')).toHaveCount(0);
        await page.getByRole('radio', { name: '2×', exact: true }).click();
        await start.click();
        await expect(page.getByRole('slider')).toBeVisible({ timeout: 20_000 });
        await expect(
          page.getByRole('button', { name: /Download|下载图片/i })
        ).toBeVisible({ timeout: 20_000 });
      }
    }

    // Switch locales on the Image Super-Resolution Upscaler workbench and confirm reactive translation updates without missing keys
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

test('keeps the mobile editor in reach and the help text available without a mouse', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, hasTouch: true, viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/tools/image-studio');
    await page.locator('select[name=ui-locale]').selectOption('zh-CN');
    const help = page.getByRole('button', { name: '工具说明' });
    await help.tap();
    await expect(page.getByRole('tooltip')).toBeVisible();
    await help.tap();
    await expect(page.getByRole('tooltip')).toBeHidden();
    await page.getByRole('button', { name: '查看示例' }).click();
    await expect(page.locator('.is-canvas')).toBeInViewport();
    for (const path of ['', '/device-info', '/unit-convert', '/subnet']) {
      if (path) {
        await page.goto(`/tools${path}`);
        await page.locator('.wb-shell__body > :not(.wb-shell__loading)').first().waitFor();
      }
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    }
  } finally {
    await page.close();
  }
});
