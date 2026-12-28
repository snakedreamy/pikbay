<script lang="ts">
  import { t } from '../../../../lib/i18n/index.svelte';
  import { Badge, Button, CopyButton, Field, Input, Segmented } from '../../../../ui';
  import {
    convertAmountToRmb,
    parseRmbUppercase,
    type RmbConversionError,
    type RmbDecimalMode,
    type RmbReverseError,
    type RmbUnitStyle,
  } from './logic';

  const NS = 'tool:rmb-uppercase';

  const PRESETS = ['107,000.53', '16,409.02', '1,409.50', '100,000.00', '0.05'] as const;

  let amountInput = $state('107000.53');
  let reverseInput = $state('壹拾万零柒仟元伍角叁分');
  let activeSource = $state<'amount' | 'reverse'>('amount');
  let unitStyle = $state<RmbUnitStyle>('yuan');
  let decimalMode = $state<RmbDecimalMode>('strict');

  let lastProgrammaticAmount = '107000.53';
  let lastProgrammaticReverse = '壹拾万零柒仟元伍角叁分';

  // Detect clicks on `<Input clearable>` clear buttons (which mutate bound value without firing DOM `oninput`)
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
    parseRmbUppercase(reverseInput, { unitStyle })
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

  const nonCanonicalReverse = $derived(
    activeSource === 'reverse' && reverseResult.ok && !reverseResult.isCanonicalPboc
  );

  function formatAmountError(err: RmbConversionError): string {
    if (err === 'too_many_decimals') return t('errTooManyDecimals', undefined, NS);
    if (err === 'out_of_range') return t('errOutOfRange', undefined, NS);
    return t('errInvalidAmount', undefined, NS);
  }

  function formatReverseError(err: RmbReverseError): string {
    if (err === 'out_of_range') return t('errOutOfRange', undefined, NS);
    return t('errInvalidUppercase', undefined, NS);
  }

  const amountErrorText = $derived(
    activeSource === 'amount' && !forwardResult.ok && forwardResult.error !== 'empty'
      ? formatAmountError(forwardResult.error)
      : undefined
  );

  const reverseErrorText = $derived(
    activeSource === 'reverse' && !reverseResult.ok && reverseResult.error !== 'empty'
      ? formatReverseError(reverseResult.error)
      : undefined
  );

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
    const rev = parseRmbUppercase(reverseInput, { unitStyle });
    if (rev.ok) {
      amountInput = rev.plainNumeric;
      lastProgrammaticAmount = rev.plainNumeric;
    } else if (!reverseInput.trim()) {
      amountInput = '';
      lastProgrammaticAmount = '';
    }
  }

  function applyPreset(preset: string) {
    activeSource = 'amount';
    amountInput = preset;
    lastProgrammaticAmount = preset;
    const res = convertAmountToRmb(preset, { unitStyle, decimalMode });
    if (res.ok) {
      reverseInput = res.uppercase;
      lastProgrammaticReverse = res.uppercase;
    }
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
</script>

<div class="rmb-bench" data-testid="rmb-uppercase-bench">
  <div class="rmb-presets">
    <span class="rmb-label">{t('presetsLabel', undefined, NS)}</span>
    <div class="rmb-presets__list">
      {#each PRESETS as preset (preset)}
        <Button
          variant={amountInput === preset ? 'primary' : 'secondary'}
          size="sm"
          onclick={() => applyPreset(preset)}
        >
          <span class="mono">¥{preset}</span>
        </Button>
      {/each}
    </div>
  </div>

  <div class="rmb-inputs">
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

    <Field
      label={t('reverseLabel', undefined, NS)}
      forId="pk-rmb-reverse"
      error={reverseErrorText}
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

    {#if nonCanonicalReverse}
      <Badge tone="warning" dot>{t('nonStandardNotice', undefined, NS)}</Badge>
    {:else if activeConversion?.wasRounded}
      <Badge tone="accent" dot>{t('roundedNotice', undefined, NS)}</Badge>
    {/if}
  </div>

  {#if activeConversion}
    <section class="screen rmb-screen" aria-label={t('screenAria', undefined, NS)}>
      <div class="rmb-screen__top">
        <div class="rmb-screen__meta">
          <span
            class="lamp"
            data-color={nonCanonicalReverse || activeConversion.wasRounded ? 'amber' : 'mint'}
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

      <div class="rmb-voucher">
        <div class="rmb-voucher__head">
          <span>{t('voucherTitle', undefined, NS)}</span>
          <span class="rmb-voucher__note">{t('voucherNote', undefined, NS)}</span>
        </div>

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
      </div>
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
      {#each rows as row (row.id)}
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

  .rmb-label {
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--ink-2);
    white-space: nowrap;
  }

  .rmb-presets {
    display: flex;
    align-items: center;
    gap: 0.625rem;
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

  .rmb-screen__top {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .rmb-screen__meta {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .rmb-screen__tag {
    font-size: 0.75rem;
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

  .rmb-voucher {
    padding-top: 0.8125rem;
    border-top: 1px solid var(--screen-line);
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .rmb-voucher__head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--screen-ink-2);
  }

  .rmb-voucher__note {
    font-weight: 400;
    font-size: 0.6875rem;
  }

  .rmb-voucher__scroll {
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
    font-size: 0.6875rem;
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
    font-size: 0.75rem;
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
