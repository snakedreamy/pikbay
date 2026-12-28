<script lang="ts">
  import { t } from '../../../../lib/i18n/index.svelte';
  import { Badge, Button, CopyButton, Field, Input, Segmented, Select } from '../../../../ui';
  import {
    computeBandwidthAndEta,
    convertStorageCapacity,
    parsePositiveDecimalScaled,
    type DurationBreakdown,
    type OverheadProfile,
    type RateUnit,
    type StorageUnit,
  } from './logic';

  const NS = 'tool:unit-convert';

  const STORAGE_PRESETS: ReadonlyArray<{ label: string; val: string; unit: StorageUnit }> = [
    { label: '512 GB SSD', val: '512', unit: 'GB' },
    { label: '1 TB NVMe', val: '1', unit: 'TB' },
    { label: '4 TB HDD', val: '4', unit: 'TB' },
    { label: '16 TB NAS', val: '16', unit: 'TB' },
    { label: '64 GiB RAM', val: '64', unit: 'GiB' },
  ];

  const RATE_PRESETS: ReadonlyArray<{ label: string; val: string; unit: RateUnit }> = [
    { label: '100 Mbps', val: '100', unit: 'Mbps' },
    { label: '500 Mbps', val: '500', unit: 'Mbps' },
    { label: '1 Gbps', val: '1', unit: 'Gbps' },
    { label: '2.5 Gbps', val: '2.5', unit: 'Gbps' },
    { label: '10 Gbps', val: '10', unit: 'Gbps' },
  ];

  const STORAGE_UNIT_OPTIONS: Array<{ value: StorageUnit; label: string }> = [
    { value: 'B', label: 'B (Bytes)' },
    { value: 'KB', label: 'KB (10³)' },
    { value: 'MB', label: 'MB (10⁶)' },
    { value: 'GB', label: 'GB (10⁹)' },
    { value: 'TB', label: 'TB (10¹²)' },
    { value: 'PB', label: 'PB (10¹⁵)' },
    { value: 'KiB', label: 'KiB (2¹⁰)' },
    { value: 'MiB', label: 'MiB (2²⁰)' },
    { value: 'GiB', label: 'GiB (2³⁰)' },
    { value: 'TiB', label: 'TiB (2⁴⁰)' },
    { value: 'PiB', label: 'PiB (2⁵⁰)' },
  ];

  const RATE_UNIT_OPTIONS: Array<{ value: RateUnit; label: string }> = [
    { value: 'bps', label: 'bps' },
    { value: 'Kbps', label: 'Kbps' },
    { value: 'Mbps', label: 'Mbps' },
    { value: 'Gbps', label: 'Gbps' },
  ];

  let capValue = $state('16');
  let capUnit = $state<StorageUnit>('TB');

  let bwValue = $state('1');
  let bwUnit = $state<RateUnit>('Gbps');
  let transferValue = $state('20');
  let transferUnit = $state<StorageUnit>('GiB');
  let overhead = $state<OverheadProfile>('lan_tcp');

  const storageRes = $derived(convertStorageCapacity(capValue, capUnit));
  const bwInvalid = $derived(
    Boolean(bwValue.trim() && (parsePositiveDecimalScaled(bwValue) ?? 0n) <= 0n)
  );
  const transferInvalid = $derived(
    Boolean(transferValue.trim() && parsePositiveDecimalScaled(transferValue) === null)
  );
  const etaRes = $derived(
    computeBandwidthAndEta({
      rawRate: bwValue,
      rateUnit: bwUnit,
      rawFileSize: transferValue,
      fileUnit: transferUnit,
      overhead,
    })
  );

  function formatEtaDuration(d: DurationBreakdown): string {
    if (d.totalSeconds === 0) return '0 s';
    if (d.totalSeconds < 1) {
      return t('durMs', { ms: d.milliseconds }, NS);
    }
    const parts: string[] = [];
    if (d.days > 0) parts.push(t('durDays', { n: d.days }, NS));
    if (d.hours > 0) parts.push(t('durHours', { n: d.hours }, NS));
    if (d.minutes > 0) parts.push(t('durMinutes', { n: d.minutes }, NS));
    if (d.seconds > 0 || parts.length === 0) {
      parts.push(t('durSeconds', { n: d.seconds }, NS));
    }
    return parts.join(' ');
  }
</script>

<div class="uc-bench" data-testid="unit-convert-bench">
  <!-- Section 1: SI vs IEC Storage Capacity -->
  <section class="uc-section">
    <div class="uc-section__head">
      <h3 class="legend">
        <span>{t('storageTitle', undefined, NS)}</span>
        <span class="legend__note">{t('storageSubtitle', undefined, NS)}</span>
      </h3>
      <div class="uc-presets">
        {#each STORAGE_PRESETS as p (p.label)}
          <Button
            variant={capValue === p.val && capUnit === p.unit ? 'primary' : 'secondary'}
            size="sm"
            onclick={() => {
              capValue = p.val;
              capUnit = p.unit;
            }}
          >
            <span class="mono">{p.label}</span>
          </Button>
        {/each}
      </div>
    </div>

    <div class="uc-storage-bar">
      <Field
        label={t('capacityInputLabel', undefined, NS)}
        forId="pk-uc-cap"
        error={capValue.trim() && !storageRes ? t('invalidNumber', undefined, NS) : undefined}
      >
        <Input
          id="pk-uc-cap"
          bind:value={capValue}
          mono
          clearable
          invalid={Boolean(capValue.trim() && !storageRes)}
        />
      </Field>

      <Field label={t('capacityUnitLabel', undefined, NS)} forId="pk-uc-cap-unit">
        <Select id="pk-uc-cap-unit" bind:value={capUnit} options={STORAGE_UNIT_OPTIONS} />
      </Field>
    </div>

    {#if storageRes}
      {#if storageRes.diskGap}
        <div class="uc-gap">
          <Badge tone="accent" dot>
            {t(
              'diskGapNotice',
              {
                val: capValue.trim(),
                si: storageRes.diskGap.siUnit,
                iecVal: storageRes.diskGap.iecFormatted,
                iec: storageRes.diskGap.iecUnit,
                pct: storageRes.diskGap.apparentDiffPercent,
              },
              NS
            )}
          </Badge>
        </div>
      {/if}

      <div class="uc-columns">
        <dl class="glass uc-table">
          <div class="uc-table__caption">{t('colDecimalSi', undefined, NS)}</div>
          {#each storageRes.siRows as row (row.unit)}
            <div class="uc-row">
              <dt class="mono">{row.unit}</dt>
              <dd class="mono" data-testid={`uc-cap-${row.unit}`}>{row.formatted}</dd>
              <CopyButton text={row.formatted.replace(/,/g, '')} />
            </div>
          {/each}
        </dl>

        <dl class="glass uc-table">
          <div class="uc-table__caption">{t('colBinaryIec', undefined, NS)}</div>
          {#each storageRes.iecRows as row (row.unit)}
            <div class="uc-row">
              <dt class="mono">{row.unit}</dt>
              <dd class="mono uc-row__iec" data-testid={`uc-cap-${row.unit}`}>{row.formatted}</dd>
              <CopyButton text={row.formatted.replace(/,/g, '')} />
            </div>
          {/each}
        </dl>
      </div>
    {/if}
  </section>

  <span class="uc-divider" aria-hidden="true"></span>

  <!-- Section 2: Network Link Throughput & Transfer Time -->
  <section class="uc-section">
    <div class="uc-section__head">
      <h3 class="legend">
        <span>{t('bandwidthTitle', undefined, NS)}</span>
        <span class="legend__note">{t('bandwidthSubtitle', undefined, NS)}</span>
      </h3>
      <div class="uc-presets">
        {#each RATE_PRESETS as p (p.label)}
          <Button
            variant={bwValue === p.val && bwUnit === p.unit ? 'primary' : 'secondary'}
            size="sm"
            onclick={() => {
              bwValue = p.val;
              bwUnit = p.unit;
            }}
          >
            <span class="mono">{p.label}</span>
          </Button>
        {/each}
      </div>
    </div>

    <div class="uc-bw-grid">
      <Field
        label={t('rateInputLabel', undefined, NS)}
        forId="pk-uc-bw"
        error={bwInvalid ? t('invalidNumber', undefined, NS) : undefined}
      >
        <Input id="pk-uc-bw" bind:value={bwValue} mono clearable invalid={bwInvalid} />
      </Field>

      <Field label={t('rateUnitLabel', undefined, NS)} forId="pk-uc-bw-unit">
        <Select id="pk-uc-bw-unit" bind:value={bwUnit} options={RATE_UNIT_OPTIONS} />
      </Field>

      <Field
        label={t('fileSizeLabel', undefined, NS)}
        forId="pk-uc-fsize"
        error={transferInvalid ? t('invalidNumber', undefined, NS) : undefined}
      >
        <Input
          id="pk-uc-fsize"
          bind:value={transferValue}
          mono
          clearable
          invalid={transferInvalid}
        />
      </Field>

      <Field label={t('fileUnitLabel', undefined, NS)} forId="pk-uc-funit">
        <Select id="pk-uc-funit" bind:value={transferUnit} options={STORAGE_UNIT_OPTIONS} />
      </Field>
    </div>

    <div class="uc-overhead">
      <span class="uc-label">{t('overheadLabel', undefined, NS)}</span>
      <Segmented
        size="sm"
        bind:value={overhead}
        ariaLabel={t('overheadLabel', undefined, NS)}
        options={[
          { value: 'raw', label: t('overheadRaw', undefined, NS) },
          { value: 'lan_tcp', label: t('overheadLan', undefined, NS) },
          { value: 'vpn_tls', label: t('overheadVpn', undefined, NS) },
        ]}
      />
    </div>

    {#if etaRes}
      {@const etaText = formatEtaDuration(etaRes.duration)}
      <div class="screen uc-screen">
        <div class="uc-screen__cell">
          <span class="uc-screen__lbl">{t('readoutMiBps', undefined, NS)}</span>
          <strong class="uc-screen__val uc-screen__val--mint mono" data-testid="uc-eff-mibps">
            {etaRes.effectiveMiBps} MiB/s
          </strong>
          <span class="uc-screen__sub mono">{etaRes.effectiveMBps} MB/s · {etaRes.effectiveMbps} Mbps</span>
        </div>

        <div class="uc-screen__cell">
          <span class="uc-screen__lbl">{t('readoutEta', undefined, NS)}</span>
          <strong class="uc-screen__val uc-screen__val--amber mono" data-testid="uc-eta-text">
            {etaText}
          </strong>
          <span class="uc-screen__sub">
            {t('etaForPayload', { size: transferValue.trim(), unit: transferUnit }, NS)}
          </span>
        </div>

        <div class="uc-screen__cell">
          <span class="uc-screen__lbl">{t('readoutVolume', undefined, NS)}</span>
          <strong class="uc-screen__val mono">{etaRes.perMinuteTransfer} / min</strong>
          <span class="uc-screen__sub mono">{etaRes.perHourTransfer} / h</span>
        </div>
      </div>
    {/if}
  </section>
</div>

<style>
  .uc-bench {
    display: flex;
    flex-direction: column;
    gap: 1.375rem;
  }

  .uc-section {
    display: flex;
    flex-direction: column;
    gap: 0.9375rem;
  }

  .uc-section__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
  }

  .uc-presets {
    display: inline-flex;
    gap: 0.375rem;
    flex-wrap: wrap;
  }

  .uc-storage-bar {
    display: grid;
    grid-template-columns: minmax(0, 2fr) minmax(11rem, 1fr);
    gap: 0.875rem;
    align-items: start;
  }

  .uc-gap {
    display: flex;
    flex-wrap: wrap;
  }

  .uc-columns {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.875rem;
    align-items: start;
  }

  .uc-table {
    margin: 0;
    padding: 0.375rem 0.875rem;
  }

  .uc-table__caption {
    padding: 0.375rem 0 0.5rem;
    font-size: 0.75rem;
    font-weight: 650;
    color: var(--ink-2);
    border-bottom: 1px solid var(--hairline);
  }

  .uc-row {
    display: grid;
    grid-template-columns: 3.5rem minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.625rem;
    padding: 0.5rem 0;
  }

  .uc-row + .uc-row {
    border-top: 1px solid var(--hairline);
  }

  .uc-row dt {
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--ink-3);
  }

  .uc-row dd {
    font-size: 0.84375rem;
    color: var(--ink);
    word-break: break-all;
  }

  .uc-row__iec {
    color: var(--mint) !important;
  }

  .uc-divider {
    height: 1px;
    background: var(--hairline);
  }

  .uc-bw-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.3fr) minmax(7.5rem, 0.8fr) minmax(0, 1.3fr) minmax(8.5rem, 0.9fr);
    gap: 0.875rem;
    align-items: start;
  }

  .uc-overhead {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    flex-wrap: wrap;
  }

  .uc-label {
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--ink-2);
  }

  .uc-screen {
    padding: 1rem 1.1875rem;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 1rem;
  }

  .uc-screen__cell {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    min-width: 0;
  }

  .uc-screen__cell + .uc-screen__cell {
    padding-left: 1rem;
    border-left: 1px solid var(--screen-line);
  }

  .uc-screen__lbl {
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--screen-ink-2);
  }

  .uc-screen__val {
    font-size: 1.25rem;
    font-weight: 700;
    color: var(--screen-ink);
    word-break: break-word;
  }

  .uc-screen__val--mint {
    color: var(--screen-mint);
  }

  .uc-screen__val--amber {
    color: var(--screen-amber);
  }

  .uc-screen__sub {
    font-size: 0.75rem;
    color: var(--screen-ink-2);
  }

  @media (max-width: 860px) {
    .uc-columns,
    .uc-bw-grid,
    .uc-screen {
      grid-template-columns: minmax(0, 1fr);
    }
    .uc-storage-bar {
      grid-template-columns: minmax(0, 1fr);
    }
    .uc-screen__cell + .uc-screen__cell {
      padding-left: 0;
      padding-top: 0.75rem;
      border-left: 0;
      border-top: 1px solid var(--screen-line);
    }
  }
</style>
