<script lang="ts">
  import { t } from '../../../../lib/i18n/index.svelte';
  import { Badge, Button, CopyButton, Field, Input, Segmented } from '../../../../ui';
  import {
    convertAmountToRmb,
    parseRmbUppercase,
    type RmbComplianceIssue,
    type RmbConversionError,
    type RmbDecimalMode,
    type RmbReverseFailure,
    type RmbUnitStyle,
  } from './logic';

  const NS = 'tool:rmb-uppercase';

  const FORWARD_PRESETS = ['107,000.53', '16,409.02', '1,409.50', '100,000.00', '0.05'] as const;

  const REVERSE_AUDIT_SAMPLES: ReadonlyArray<{ labelKey: string; value: string }> = [
    { labelKey: 'auditSampleOk', value: '人民币壹拾万零柒仟元伍角叁分' },
    { labelKey: 'auditSampleNoYi', value: '人民币拾万元整' },
    { labelKey: 'auditSampleBadZheng', value: '壹佰元伍角叁分整' },
    { labelKey: 'auditSampleTypo', value: '壹拾万零柒仟园整' },
    { labelKey: 'auditSampleAmbig', value: '壹万贰元整' },
  ];

  let amountInput = $state('107000.53');
  let reverseInput = $state('壹拾万零柒仟元伍角叁分');
  let activeSource = $state<'amount' | 'reverse'>('amount');
  let unitStyle = $state<RmbUnitStyle>('yuan');
  let decimalMode = $state<RmbDecimalMode>('strict');
  let auditPolicy = $state<'warn' | 'strict'>('warn');

  let lastProgrammaticAmount = '107000.53';
  let lastProgrammaticReverse = '壹拾万零柒仟元伍角叁分';

  $effect(() => {
    if (amountInput === '' && lastProgrammaticAmount !== '') {
      lastProgrammaticAmount = '';
      lastProgrammaticReverse = '';
      activeSource = 'amount';
      reverseInput = '';
    }
  });

  $effect(() => {
    if (reverseInput === '' && lastProgrammaticReverse !== '') {
      lastProgrammaticReverse = '';
      lastProgrammaticAmount = '';
      activeSource = 'reverse';
      amountInput = '';
    }
  });

  const forwardResult = $derived(
    convertAmountToRmb(amountInput, { unitStyle, decimalMode })
  );
  const reverseResult = $derived(
    parseRmbUppercase(reverseInput, {
      unitStyle,
      strictPboc: auditPolicy === 'strict',
    })
  );

  const activeConversion = $derived(
    activeSource === 'amount'
      ? forwardResult.ok
        ? forwardResult
        : null
      : reverseResult.ok
        ? reverseResult.conversion
        : null
  );

  function formatComplianceIssue(issue: RmbComplianceIssue): string {
    const detail = issue.detail ?? '';
    switch (issue.code) {
      case 'lowercase_or_variant_char':
        return t('issueLowercase', { detail }, NS);
      case 'missing_yi_before_shi':
        return t('issueMissingYi', undefined, NS);
      case 'missing_zero_gap':
        return t('issueMissingZeroGap', undefined, NS);
      case 'missing_zero_before_fen':
        return t('issueMissingZeroFen', undefined, NS);
      case 'redundant_zero_fraction':
        return t('issueRedundantZeroFrac', undefined, NS);
      case 'trailing_zheng_after_fen':
        return t('issueTrailingZhengAfterFen', { detail: detail || '整' }, NS);
      case 'missing_trailing_zheng':
        return t('issueMissingTrailingZheng', undefined, NS);
      case 'missing_yuan_unit':
        return t('issueMissingYuan', undefined, NS);
      case 'mixed_unit_zheng':
        return t('issueMixedUnitZheng', { detail }, NS);
    }
  }

  function formatAmountError(err: RmbConversionError): string {
    if (err === 'too_many_decimals') return t('errTooManyDecimals', undefined, NS);
    if (err === 'out_of_range') return t('errOutOfRange', undefined, NS);
    return t('errInvalidAmount', undefined, NS);
  }

  function formatReverseFailure(fail: RmbReverseFailure): string {
    const detail = fail.detail ?? '';
    switch (fail.error) {
      case 'out_of_range':
        return t('errOutOfRange', undefined, NS);
      case 'typo_character':
        return t('errTypoChar', { detail }, NS);
      case 'sub_cent_unit':
        return t('errSubCentUnit', { detail }, NS);
      case 'unknown_character':
        return t('errUnknownChar', { detail }, NS);
      case 'colloquial_ambiguity':
        return t('errColloquialAmbiguity', { detail }, NS);
      case 'duplicate_or_inverted_unit':
        return t('errDuplicateOrInvertedUnit', { detail }, NS);
      case 'consecutive_digits':
        return t('errConsecutiveDigits', { detail }, NS);
      case 'missing_digit_before_unit':
        return t('errMissingDigitBeforeUnit', { detail }, NS);
      case 'malformed_zero':
        return t('errMalformedZero', { detail }, NS);
      case 'invalid_fraction':
        return t('errInvalidFraction', { detail }, NS);
      case 'strict_non_compliant':
        return t('errStrictNonCompliant', undefined, NS);
      default:
        return t('errInvalidUppercase', undefined, NS);
    }
  }

  const amountErrorText = $derived(
    activeSource === 'amount' && !forwardResult.ok && forwardResult.error !== 'empty'
      ? formatAmountError(forwardResult.error)
      : undefined
  );

  const reverseErrorText = $derived(
    activeSource === 'reverse' && !reverseResult.ok && reverseResult.error !== 'empty'
      ? formatReverseFailure(reverseResult)
      : undefined
  );

  function handleModeSwitch(next: string) {
    activeSource = next as 'amount' | 'reverse';
    if (activeSource === 'reverse') {
      const rev = parseRmbUppercase(reverseInput, {
        unitStyle,
        strictPboc: auditPolicy === 'strict',
      });
      if (rev.ok) {
        amountInput = rev.plainNumeric;
        lastProgrammaticAmount = rev.plainNumeric;
      }
    } else {
      const fwd = convertAmountToRmb(amountInput, { unitStyle, decimalMode });
      if (fwd.ok) {
        reverseInput = fwd.uppercase;
        lastProgrammaticReverse = fwd.uppercase;
      }
    }
  }

  function handleAmountEdit() {
    activeSource = 'amount';
    lastProgrammaticAmount = amountInput;
    const res = convertAmountToRmb(amountInput, { unitStyle, decimalMode });
    if (res.ok) {
      reverseInput = res.uppercase;
      lastProgrammaticReverse = res.uppercase;
    } else if (!amountInput.trim()) {
      reverseInput = '';
      lastProgrammaticReverse = '';
    }
  }

  function handleReverseEdit() {
    activeSource = 'reverse';
    lastProgrammaticReverse = reverseInput;
    const rev = parseRmbUppercase(reverseInput, {
      unitStyle,
      strictPboc: auditPolicy === 'strict',
    });
    if (rev.ok) {
      amountInput = rev.plainNumeric;
      lastProgrammaticAmount = rev.plainNumeric;
    } else if (!reverseInput.trim()) {
      amountInput = '';
      lastProgrammaticAmount = '';
    }
  }

  function applyForwardPreset(preset: string) {
    activeSource = 'amount';
    amountInput = preset;
    lastProgrammaticAmount = preset;
    const res = convertAmountToRmb(preset, { unitStyle, decimalMode });
    if (res.ok) {
      reverseInput = res.uppercase;
      lastProgrammaticReverse = res.uppercase;
    }
  }

  function applyReverseSample(sampleVal: string) {
    activeSource = 'reverse';
    reverseInput = sampleVal;
    lastProgrammaticReverse = sampleVal;
    const rev = parseRmbUppercase(sampleVal, {
      unitStyle,
      strictPboc: auditPolicy === 'strict',
    });
    if (rev.ok) {
      amountInput = rev.plainNumeric;
      lastProgrammaticAmount = rev.plainNumeric;
    } else {
      amountInput = '';
      lastProgrammaticAmount = '';
    }
  }

  function replaceWithCanonicalUppercase() {
    if (!activeConversion) return;
    const usePrefix = reverseInput.trim().startsWith('人民币');
    const canonical = usePrefix
      ? activeConversion.prefixedUppercase
      : activeConversion.uppercase;
    reverseInput = canonical;
    lastProgrammaticReverse = canonical;
    amountInput = activeConversion.plainNumeric;
    lastProgrammaticAmount = activeConversion.plainNumeric;
  }

  function handleUnitStyleChange(next: string) {
    unitStyle = next as RmbUnitStyle;
    if (activeSource === 'amount') {
      const res = convertAmountToRmb(amountInput, { unitStyle, decimalMode });
      if (res.ok) {
        reverseInput = res.uppercase;
        lastProgrammaticReverse = res.uppercase;
      }
    }
  }

  function handleDecimalModeChange(next: string) {
    decimalMode = next as RmbDecimalMode;
    if (activeSource === 'amount') {
      const res = convertAmountToRmb(amountInput, { unitStyle, decimalMode });
      if (res.ok) {
        reverseInput = res.uppercase;
        lastProgrammaticReverse = res.uppercase;
      }
    }
  }

  function handleAuditPolicyChange(next: string) {
    auditPolicy = next as 'warn' | 'strict';
    if (activeSource === 'reverse') {
      const rev = parseRmbUppercase(reverseInput, {
        unitStyle,
        strictPboc: next === 'strict',
      });
      if (rev.ok) {
        amountInput = rev.plainNumeric;
        lastProgrammaticAmount = rev.plainNumeric;
      }
    }
  }
</script>

<div class="rmb-bench" data-testid="rmb-uppercase-bench">
  <div class="rmb-topbar">
    <Segmented
      size="sm"
      value={activeSource}
      ariaLabel={t('modeAria', undefined, NS)}
      options={[
        { value: 'amount', label: t('modeForward', undefined, NS) },
        { value: 'reverse', label: t('modeReverse', undefined, NS) },
      ]}
      onchange={handleModeSwitch}
    />

    <div class="rmb-presets">
      {#if activeSource === 'amount'}
        <span class="rmb-label">{t('presetsLabel', undefined, NS)}</span>
        <div class="rmb-presets__list">
          {#each FORWARD_PRESETS as preset (preset)}
            <Button
              variant={amountInput === preset ? 'primary' : 'secondary'}
              size="sm"
              onclick={() => applyForwardPreset(preset)}
            >
              <span class="mono">¥{preset}</span>
            </Button>
          {/each}
        </div>
      {:else}
        <span class="rmb-label">{t('auditPresetsLabel', undefined, NS)}</span>
        <div class="rmb-presets__list">
          {#each REVERSE_AUDIT_SAMPLES as sample (sample.labelKey)}
            <Button
              variant={reverseInput === sample.value ? 'primary' : 'secondary'}
              size="sm"
              onclick={() => applyReverseSample(sample.value)}
            >
              {t(sample.labelKey, undefined, NS)}
            </Button>
          {/each}
        </div>
      {/if}
    </div>
  </div>

  <div class="rmb-inputs">
    <div class="rmb-input-card" data-active={activeSource === 'amount' ? 'true' : undefined}>
      <Field
        label={t('amountLabel', undefined, NS)}
        forId="pk-rmb-amount"
        error={amountErrorText}
      >
        <Input
          id="pk-rmb-amount"
          bind:value={amountInput}
          placeholder={t('amountPlaceholder', undefined, NS)}
          mono
          clearable
          invalid={Boolean(amountErrorText)}
          oninput={handleAmountEdit}
        />
      </Field>
    </div>

    <div class="rmb-input-card" data-active={activeSource === 'reverse' ? 'true' : undefined}>
      <Field
        label={t('reverseLabel', undefined, NS)}
        forId="pk-rmb-reverse"
      >
        <Input
          id="pk-rmb-reverse"
          bind:value={reverseInput}
          placeholder={t('reversePlaceholder', undefined, NS)}
          clearable
          invalid={Boolean(reverseErrorText)}
          oninput={handleReverseEdit}
        />
      </Field>
    </div>
  </div>

  <div class="rmb-options">
    <div class="rmb-opt-group">
      <span class="rmb-label">{t('unitStyleLabel', undefined, NS)}</span>
      <Segmented
        size="sm"
        value={unitStyle}
        ariaLabel={t('unitStyleLabel', undefined, NS)}
        options={[
          { value: 'yuan', label: t('unitYuan', undefined, NS) },
          { value: 'traditional', label: t('unitTraditional', undefined, NS) },
        ]}
        onchange={handleUnitStyleChange}
      />
    </div>

    {#if activeSource === 'amount'}
      <div class="rmb-opt-group">
        <span class="rmb-label">{t('decimalModeLabel', undefined, NS)}</span>
        <Segmented
          size="sm"
          value={decimalMode}
          ariaLabel={t('decimalModeLabel', undefined, NS)}
          options={[
            { value: 'strict', label: t('decimalStrict', undefined, NS) },
            { value: 'half-up', label: t('decimalHalfUp', undefined, NS) },
          ]}
          onchange={handleDecimalModeChange}
        />
      </div>
    {:else}
      <div class="rmb-opt-group">
        <span class="rmb-label">{t('auditPolicyLabel', undefined, NS)}</span>
        <Segmented
          size="sm"
          value={auditPolicy}
          ariaLabel={t('auditPolicyLabel', undefined, NS)}
          options={[
            { value: 'warn', label: t('auditPolicyWarn', undefined, NS) },
            { value: 'strict', label: t('auditPolicyStrict', undefined, NS) },
          ]}
          onchange={handleAuditPolicyChange}
        />
      </div>
    {/if}

    {#if activeSource === 'amount' && activeConversion?.wasRounded}
      <Badge tone="accent" dot>{t('roundedNotice', undefined, NS)}</Badge>
    {/if}
  </div>

  {#if activeSource === 'reverse' && !reverseResult.ok && reverseResult.error !== 'empty'}
    <section
      class="screen rmb-screen rmb-screen--fault"
      role="alert"
      data-testid="rmb-audit-error"
    >
      <div class="rmb-screen__meta">
        <span class="lamp" data-color="fault" aria-hidden="true"></span>
        <strong class="rmb-fault-title">{t('auditFailHeading', undefined, NS)}</strong>
      </div>
      <p class="rmb-fault-msg">{formatReverseFailure(reverseResult)}</p>
      {#if reverseResult.issues && reverseResult.issues.length > 0}
        <ul class="rmb-audit-list">
          {#each reverseResult.issues as issue, idx (`${issue.code}:${idx}`)}
            <li>{formatComplianceIssue(issue)}</li>
          {/each}
        </ul>
      {/if}
    </section>
  {:else if activeConversion}
    {@const reverseIssues =
      activeSource === 'reverse' && reverseResult.ok ? reverseResult.issues : []}
    {@const hasReverseWarning =
      activeSource === 'reverse' && reverseResult.ok && !reverseResult.isCanonicalPboc}
    <section class="screen rmb-screen" aria-label={t('screenAria', undefined, NS)}>
      {#if activeSource === 'amount'}
        <div class="rmb-screen__top">
          <div class="rmb-screen__meta">
            <span
              class="lamp"
              data-color={activeConversion.wasRounded ? 'amber' : 'mint'}
              aria-hidden="true"
            ></span>
            <span class="rmb-screen__tag">{t('primaryHeading', undefined, NS)}</span>
            <span class="rmb-screen__num mono" data-testid="rmb-formatted-currency">
              {activeConversion.formattedCurrency}
            </span>
          </div>

          <div class="rmb-screen__hero">
            <p class="rmb-screen__cn" data-testid="rmb-primary-uppercase">
              {activeConversion.uppercase}
            </p>
            <CopyButton text={activeConversion.uppercase} size="md" />
          </div>
        </div>
      {:else}
        <div class="rmb-screen__top">
          <div class="rmb-screen__meta">
            <span
              class="lamp"
              data-color={hasReverseWarning ? 'amber' : 'mint'}
              aria-hidden="true"
            ></span>
            <span class="rmb-screen__tag">{t('reversePrimaryHeading', undefined, NS)}</span>
            {#if hasReverseWarning}
              <Badge tone="warning" dot>
                {t('auditWarnBadge', { count: reverseIssues.length }, NS)}
              </Badge>
            {:else}
              <Badge tone="success" dot>{t('auditPassBadge', undefined, NS)}</Badge>
            {/if}
          </div>

          <div class="rmb-screen__hero">
            <div class="rmb-reverse-hero">
              <p class="rmb-screen__digits mono" data-testid="rmb-formatted-currency">
                {activeConversion.formattedCurrency}
              </p>
              <span class="rmb-reverse-plain mono">({activeConversion.plainNumeric})</span>
            </div>
            <CopyButton
              text={activeConversion.plainNumeric}
              label={t('copyPlainBtn', { num: activeConversion.plainNumeric }, NS)}
              size="md"
            />
          </div>

          <div class="rmb-canonical-bar" data-warn={hasReverseWarning ? 'true' : undefined}>
            <div class="rmb-canonical-bar__line">
              <span class="rmb-canonical-bar__lbl">{t('canonicalCompareLabel', undefined, NS)}</span>
              <strong class="rmb-canonical-bar__val" data-testid="rmb-primary-uppercase">
                {activeConversion.uppercase}
              </strong>
              {#if hasReverseWarning}
                <Button variant="secondary" size="sm" onclick={replaceWithCanonicalUppercase}>
                  {t('applyCanonicalBtn', undefined, NS)}
                </Button>
              {/if}
            </div>

            {#if reverseIssues.length > 0}
              <ul class="rmb-audit-list" data-testid="rmb-audit-issues">
                {#each reverseIssues as issue, idx (`${issue.code}:${idx}`)}
                  <li>{formatComplianceIssue(issue)}</li>
                {/each}
              </ul>
            {/if}
          </div>
        </div>
      {/if}

      <details class="rmb-voucher">
        <summary class="rmb-voucher__head" title={t('voucherNote', undefined, NS)}>
          <span>{t('voucherTitle', undefined, NS)}</span>
        </summary>

        <div class="rmb-voucher__scroll">
          <table class="rmb-voucher__table" data-testid="rmb-voucher-table">
            <thead>
              <tr>
                {#each activeConversion.voucherCells as cell (cell.index)}
                  <th
                    scope="col"
                    data-group={cell.group}
                    data-divider={cell.header === '万' || cell.header === '亿' || cell.header === '元'
                      ? 'major'
                      : undefined}
                  >
                    {cell.header}
                  </th>
                {/each}
              </tr>
            </thead>
            <tbody>
              <tr>
                {#each activeConversion.voucherCells as cell (cell.index)}
                  <td
                    class="mono"
                    data-group={cell.group}
                    data-cap={cell.isCap ? 'true' : undefined}
                    data-divider={cell.header === '万' || cell.header === '亿' || cell.header === '元'
                      ? 'major'
                      : undefined}
                  >
                    {cell.value}
                  </td>
                {/each}
              </tr>
            </tbody>
          </table>
        </div>
      </details>
    </section>

    {@const rows = [
      {
        id: 'pure',
        label: t('rowPure', undefined, NS),
        val: activeConversion.uppercase,
        mono: false,
      },
      {
        id: 'prefixed',
        label: t('rowPrefixed', undefined, NS),
        val: activeConversion.prefixedUppercase,
        mono: false,
      },
      {
        id: 'contract',
        label: t('rowContract', undefined, NS),
        val: activeConversion.contractClause,
        mono: false,
      },
      {
        id: 'currency',
        label: t('rowCurrency', undefined, NS),
        val: activeConversion.formattedCurrency,
        mono: true,
      },
      {
        id: 'plain',
        label: t('rowPlain', undefined, NS),
        val: activeConversion.plainNumeric,
        mono: true,
      },
    ]}
    <dl class="glass rmb-table">
      {#each rows.filter((row) => row.id !== (activeSource === 'amount' ? 'pure' : 'plain')) as row (row.id)}
        <div class="rmb-row">
          <dt>{row.label}</dt>
          <dd class:mono={row.mono} data-testid={`rmb-row-${row.id}`}>{row.val}</dd>
          <CopyButton text={row.val} />
        </div>
      {/each}
    </dl>
  {/if}
</div>

<style>
  .rmb-bench {
    display: flex;
    flex-direction: column;
    gap: 1.0625rem;
  }

  .rmb-topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
  }

  .rmb-label {
    font-size: var(--text-base);
    font-weight: 600;
    color: var(--ink-2);
    white-space: nowrap;
  }

  .rmb-presets {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .rmb-presets__list {
    display: inline-flex;
    gap: 0.375rem;
    flex-wrap: wrap;
  }

  .rmb-inputs {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr);
    gap: 0.875rem;
    align-items: start;
  }

  .rmb-input-card {
    padding: 0.625rem 0.75rem 0.75rem;
    border-radius: 0.5rem;
    border: 1px solid var(--hairline);
    transition: border-color 0.14s;
  }

  .rmb-input-card[data-active='true'] {
    border-color: var(--amber);
  }

  .rmb-options {
    display: flex;
    align-items: center;
    gap: 1.125rem;
    flex-wrap: wrap;
  }

  .rmb-opt-group {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
  }

  .rmb-screen {
    padding: 1.0625rem 1.1875rem 1.125rem;
    display: flex;
    flex-direction: column;
    gap: 0.9375rem;
  }

  .rmb-screen--fault {
    border-color: var(--fault);
  }

  .rmb-fault-title {
    font-size: 0.875rem;
    color: var(--fault);
  }

  .rmb-fault-msg {
    font-size: 0.875rem;
    line-height: 1.5;
    color: var(--screen-ink);
  }

  .rmb-screen__top {
    display: flex;
    flex-direction: column;
    gap: 0.625rem;
  }

  .rmb-screen__meta {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .rmb-screen__tag {
    font-size: var(--text-base);
    font-weight: 600;
    color: var(--screen-ink-2);
  }

  .rmb-screen__num {
    margin-left: auto;
    font-size: 0.875rem;
    font-weight: 650;
    color: var(--screen-amber);
  }

  .rmb-screen__hero {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
  }

  .rmb-screen__cn {
    font-size: 1.4375rem;
    font-weight: 700;
    line-height: 1.38;
    letter-spacing: 0.02em;
    color: var(--screen-ink);
    word-break: break-all;
  }

  .rmb-reverse-hero {
    display: flex;
    align-items: baseline;
    gap: 0.625rem;
    flex-wrap: wrap;
  }

  .rmb-screen__digits {
    font-size: 1.625rem;
    font-weight: 750;
    color: var(--screen-mint);
    letter-spacing: 0.01em;
  }

  .rmb-reverse-plain {
    font-size: 0.875rem;
    color: var(--screen-ink-2);
  }

  .rmb-canonical-bar {
    padding: 0.625rem 0.8125rem;
    border-radius: 0.375rem;
    border: 1px solid var(--screen-line);
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .rmb-canonical-bar[data-warn='true'] {
    border-color: var(--screen-amber);
  }

  .rmb-canonical-bar__line {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    flex-wrap: wrap;
  }

  .rmb-canonical-bar__lbl {
    font-size: var(--text-base);
    color: var(--screen-ink-2);
  }

  .rmb-canonical-bar__val {
    font-size: 0.9375rem;
    color: var(--screen-ink);
    margin-right: auto;
  }

  .rmb-audit-list {
    margin: 0;
    padding-left: 1.125rem;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: var(--text-base);
    line-height: 1.48;
    color: var(--screen-amber);
  }

  .rmb-voucher {
    padding-top: 0.8125rem;
    border-top: 1px solid var(--screen-line);
  }

  .rmb-voucher__head {
    cursor: pointer;
    font-size: var(--text-base);
    font-weight: 600;
    color: var(--screen-ink-2);
  }

  .rmb-voucher__scroll {
    margin-top: 0.625rem;
    overflow-x: auto;
  }

  .rmb-voucher__table {
    width: 100%;
    min-width: 24rem;
    table-layout: fixed;
    border-collapse: collapse;
    border: 1px solid var(--screen-line);
  }

  .rmb-voucher__table th,
  .rmb-voucher__table td {
    text-align: center;
    border-right: 1px solid var(--screen-line);
  }

  .rmb-voucher__table th:last-child,
  .rmb-voucher__table td:last-child {
    border-right: 0;
  }

  .rmb-voucher__table th[data-divider='major'],
  .rmb-voucher__table td[data-divider='major'] {
    border-right-color: var(--screen-amber);
  }

  .rmb-voucher__table th[data-group='frac'],
  .rmb-voucher__table td[data-group='frac'] {
    color: var(--screen-mint);
  }

  .rmb-voucher__table th {
    padding: 0.25rem 0.125rem;
    font-size: var(--text-base);
    font-weight: 600;
    color: var(--screen-ink-2);
    border-bottom: 1px solid var(--screen-line);
  }

  .rmb-voucher__table td {
    height: 2rem;
    padding: 0.25rem 0.125rem;
    font-size: 0.9375rem;
    font-weight: 650;
    color: var(--screen-ink);
  }

  .rmb-voucher__table td[data-cap='true'] {
    color: var(--screen-amber);
    font-weight: 700;
  }

  .rmb-table {
    margin: 0;
    padding: 0.25rem 0.9375rem;
  }

  .rmb-row {
    display: grid;
    grid-template-columns: 13.5rem minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.75rem;
    padding: 0.625rem 0;
  }

  .rmb-row + .rmb-row {
    border-top: 1px solid var(--hairline);
  }

  .rmb-row dt {
    font-size: var(--text-base);
    color: var(--ink-3);
  }

  .rmb-row dd {
    font-size: 0.875rem;
    color: var(--ink);
    word-break: break-all;
  }

  .rmb-row:first-child dd {
    color: var(--mint);
    font-weight: 600;
  }

  @media (max-width: 820px) {
    .rmb-inputs {
      grid-template-columns: minmax(0, 1fr);
    }
    .rmb-screen__hero {
      flex-direction: column;
      align-items: flex-start;
    }
    .rmb-row {
      grid-template-columns: 1fr auto;
    }
    .rmb-row dd {
      grid-column: 1 / -1;
      order: 3;
    }
  }
</style>
