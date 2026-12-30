<script lang="ts">
  import { t } from '../../../../lib/i18n/index.svelte';
  import { Badge, Button, CopyButton, Field, Icon, Segmented, TextArea } from '../../../../ui';
  import {
    buildSampleCsrPem,
    buildSampleHomelabCertPem,
    inspectCertificateBinary,
    inspectCertificateInput,
    type CertInspectError,
    type CertInspectResult,
    type CertValidityState,
    type ParsedCertDocument,
  } from './logic';

  const NS = 'tool:cert-inspector';
  const MAX_CERT_FILE_BYTES = 16 * 1024 * 1024; // 16 MiB generous cap for huge CA bundles

  let pemInput = $state(buildSampleHomelabCertPem());
  let binaryOverride = $state<{ fileName: string; bytes: Uint8Array } | null>(null);
  let fileError = $state('');
  let selectedDocIdx = $state(0);
  let fileInputEl: HTMLInputElement | undefined = $state();

  const inspectResult = $derived<CertInspectResult>(
    binaryOverride
      ? inspectCertificateBinary(binaryOverride.bytes)
      : inspectCertificateInput(pemInput)
  );

  const activeDoc = $derived.by(() => {
    if (!inspectResult.ok || inspectResult.documents.length === 0) return null;
    const clamped = Math.min(selectedDocIdx, inspectResult.documents.length - 1);
    return inspectResult.documents[clamped] ?? null;
  });

  function formatError(err: CertInspectError): string {
    if (err === 'unsupported_asn1') return t('errUnsupportedAsn1', undefined, NS);
    return t('errInvalidPem', undefined, NS);
  }

  function badgeToneForValidity(
    state: CertValidityState | null
  ): 'success' | 'warning' | 'danger' | 'info' {
    if (state === 'valid') return 'success';
    if (state === 'expiring_soon' || state === 'not_yet_valid') return 'warning';
    if (state === 'expired') return 'danger';
    return 'info';
  }

  function labelForValidity(state: CertValidityState | null, days: number | null): string {
    const n = Math.abs(days ?? 0);
    if (state === 'valid') return t('statusValid', { days: n }, NS);
    if (state === 'expiring_soon') return t('statusExpiringSoon', { days: n }, NS);
    if (state === 'expired') return t('statusExpired', { days: n }, NS);
    if (state === 'not_yet_valid') return t('statusNotYetValid', { days: n }, NS);
    return t('statusCsr', undefined, NS);
  }

  function chainDocBaseLabel(d: ParsedCertDocument): string {
    const identity =
      d.subjectCn ||
      d.sans[0]?.value ||
      d.subjectSummary ||
      (d.kind === 'csr' ? 'PKCS#10' : 'X.509');
    const role = d.kind === 'csr' ? ' (CSR)' : d.isCa ? ' (CA)' : '';
    return `${identity}${role}`;
  }

  function buildChainOptions(docs: ParsedCertDocument[]): Array<{ value: string; label: string }> {
    const bases = docs.map(chainDocBaseLabel);
    return docs.map((doc, idx) => {
      const base = bases[idx]!;
      const duplicated = bases.filter((b) => b === base).length > 1;
      const serialTail = doc.serialHex.replace(/:/g, '').slice(-6);
      return {
        value: String(idx),
        label: duplicated && serialTail ? `${base} [${serialTail}]` : base,
      };
    });
  }

  let readId = 0;
  let reading = $state(false);

  async function importCertFile(file: File) {
    const id = ++readId;
    reading = false;
    fileError = '';
    if (file.size > MAX_CERT_FILE_BYTES) {
      fileError = t('errFileTooLarge', undefined, NS);
      return;
    }
    reading = true;
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      if (id !== readId) return;
      selectedDocIdx = 0;
      if (buf[0] === 0x30) {
        binaryOverride = { fileName: file.name, bytes: buf };
      } else {
        pemInput = new TextDecoder('utf-8', { fatal: true }).decode(buf);
        binaryOverride = null;
      }
    } catch {
      if (id === readId) fileError = t('readError', undefined, NS);
    } finally {
      if (id === readId) reading = false;
    }
  }

  function handleFilePick(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    if (f) void importCertFile(f);
    input.value = '';
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f) void importCertFile(f);
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="ci-bench"
  data-testid="cert-inspector-bench"
  ondragover={(e) => e.preventDefault()}
  ondrop={handleDrop}
>
  <div class="ci-toolbar">
    <div class="ci-toolbar__left">
      <Button
        variant="secondary"
        size="sm"
        onclick={() => {
          readId++;
          reading = false;
          binaryOverride = null;
          fileError = '';
          selectedDocIdx = 0;
          pemInput = buildSampleHomelabCertPem();
        }}
      >
        {t('sampleCertBtn', undefined, NS)}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        onclick={() => {
          readId++;
          reading = false;
          binaryOverride = null;
          fileError = '';
          selectedDocIdx = 0;
          pemInput = buildSampleCsrPem();
        }}
      >
        {t('sampleCsrBtn', undefined, NS)}
      </Button>
    </div>

    <div class="ci-toolbar__right">
      <input
        bind:this={fileInputEl}
        type="file"
        class="sr-only"
        accept=".pem,.crt,.cer,.der,.csr,application/x-x509-ca-cert,application/pkix-cert"
        onchange={handleFilePick}
      />
      <Button
        variant="secondary"
        size="sm"
        title={t('dropHint', undefined, NS)}
        onclick={() => fileInputEl?.click()}
      >
        <Icon name="upload" size="xs" />
        <span>{t('importFileBtn', undefined, NS)}</span>
      </Button>
      {#if binaryOverride}
        <Button
          variant="secondary"
          size="sm"
          onclick={() => {
            readId++;
            reading = false;
            binaryOverride = null;
          }}
        >
          <Icon name="x" size="xs" />
          <span>{binaryOverride.fileName}</span>
        </Button>
      {/if}
    </div>
  </div>

  {#if !binaryOverride}
    <Field
      label={t('inputLabel', undefined, NS)}
      forId="pk-ci-pem"
      error={fileError ||
        (!inspectResult.ok && inspectResult.error !== 'empty'
          ? formatError(inspectResult.error)
          : undefined)}
    >
      <TextArea
        id="pk-ci-pem"
        bind:value={pemInput}
        rows={6}
        mono
        placeholder={t('inputPlaceholder', undefined, NS)}
        invalid={Boolean(
          fileError || (!inspectResult.ok && inspectResult.error !== 'empty')
        )}
        oninput={() => {
          readId++;
          reading = false;
          fileError = '';
          selectedDocIdx = 0;
        }}
      />
    </Field>
  {:else if fileError}
    <Badge tone="danger" dot>{fileError}</Badge>
  {/if}

  {#if !fileError && !reading && inspectResult.ok && inspectResult.documents.length > 1}
    <div class="ci-chain">
      <span class="ci-label">{t('chainSelectLabel', { count: inspectResult.documents.length }, NS)}</span>
      <Segmented
        size="sm"
        value={String(selectedDocIdx)}
        ariaLabel={t('chainSelectLabel', { count: inspectResult.documents.length }, NS)}
        options={buildChainOptions(inspectResult.documents)}
        onchange={(v) => (selectedDocIdx = Number(v))}
      />
    </div>
  {/if}

  {#if activeDoc && !fileError && !reading}
    <section class="screen ci-screen">
      <div class="ci-screen__top">
        <div class="ci-screen__badges">
          <Badge tone={badgeToneForValidity(activeDoc.validityState)} dot>
            {labelForValidity(activeDoc.validityState, activeDoc.daysDelta)}
          </Badge>
          <Badge tone="neutral" mono>
            {activeDoc.kind === 'csr' ? 'PKCS#10 CSR' : `X.509 v${activeDoc.version}`}
          </Badge>
          <Badge tone="info" mono>{activeDoc.publicKeyDetail}</Badge>
          {#if activeDoc.kind === 'certificate'}
            <Badge tone={activeDoc.isCa ? 'accent' : 'neutral'}>
              {activeDoc.isCa ? t('caTrue', undefined, NS) : t('caFalse', undefined, NS)}
            </Badge>
          {/if}
          {#if activeDoc.isSelfIssued}
            <Badge tone="neutral">{t('selfIssuedBadge', undefined, NS)}</Badge>
          {/if}
          {#if activeDoc.issuerMatchesNextInChain !== null}
            <Badge tone={activeDoc.issuerMatchesNextInChain ? 'success' : 'warning'}>
              {activeDoc.issuerMatchesNextInChain
                ? t('chainLinkedOk', undefined, NS)
                : t('chainLinkedMismatch', undefined, NS)}
            </Badge>
          {/if}
        </div>

        <h3 class="ci-screen__cn mono" data-testid="ci-primary-cn">
          {activeDoc.subjectCn ||
            activeDoc.subjectSummary ||
            activeDoc.sans[0]?.value ||
            t('subjectEmptySanOnly', undefined, NS)}
        </h3>
      </div>

      {#if activeDoc.sans.length > 0}
        <div class="ci-sans">
          <span class="ci-sans__lbl">{t('sanHeading', { count: activeDoc.sans.length }, NS)}</span>
          <div class="ci-sans__chips">
            {#each activeDoc.sans as san, idx (`${san.kind}:${san.value}:${idx}`)}
              <span class="ci-san-chip mono" data-testid="ci-san-chip">
                <em>{san.kind}</em>
                <span>{san.value}</span>
              </span>
            {/each}
          </div>
        </div>
      {/if}
    </section>

    <details>
      <summary>{t('details', undefined, NS)}</summary>
      <dl class="glass ci-table">
        <div class="ci-row">
          <dt>{t('rowSubject', undefined, NS)}</dt>
          <dd class="mono">{activeDoc.subjectSummary || t('emptyField', undefined, NS)}</dd>
          <CopyButton text={activeDoc.subjectSummary} />
        </div>

        {#if activeDoc.kind === 'certificate'}
          <div class="ci-row">
            <dt>{t('rowIssuer', undefined, NS)}</dt>
            <dd class="mono">{activeDoc.issuerSummary || t('emptyField', undefined, NS)}</dd>
            <CopyButton text={activeDoc.issuerSummary} />
          </div>

          <div class="ci-row">
            <dt>{t('rowNotBefore', undefined, NS)}</dt>
            <dd class="mono">{activeDoc.notBeforeLocal} ({activeDoc.notBeforeIso})</dd>
            <CopyButton text={activeDoc.notBeforeIso} />
          </div>

          <div class="ci-row">
            <dt>{t('rowNotAfter', undefined, NS)}</dt>
            <dd class="mono">{activeDoc.notAfterLocal} ({activeDoc.notAfterIso})</dd>
            <CopyButton text={activeDoc.notAfterIso} />
          </div>

          <div class="ci-row">
            <dt>{t('rowSerial', undefined, NS)}</dt>
            <dd class="mono">{activeDoc.serialHex}</dd>
            <CopyButton text={activeDoc.serialHex} />
          </div>
        {/if}

        <div class="ci-row">
          <dt>{t('rowPubKey', undefined, NS)}</dt>
          <dd class="mono">{activeDoc.publicKeyDetail} · {activeDoc.signatureAlgorithm}</dd>
          <CopyButton text={`${activeDoc.publicKeyDetail} (${activeDoc.signatureAlgorithm})`} />
        </div>

        {#if activeDoc.keyUsages.length > 0 || activeDoc.extKeyUsages.length > 0}
          <div class="ci-row">
            <dt>{t('rowUsages', undefined, NS)}</dt>
            <dd>{[...activeDoc.keyUsages, ...activeDoc.extKeyUsages].join(' · ')}</dd>
            <CopyButton text={[...activeDoc.keyUsages, ...activeDoc.extKeyUsages].join(', ')} />
          </div>
        {/if}

        <div class="ci-row">
          <dt>{t('rowSha256', undefined, NS)}</dt>
          <dd class="mono ci-row__fp" data-testid="ci-sha256-fp">{activeDoc.sha256Fingerprint}</dd>
          <CopyButton text={activeDoc.sha256Fingerprint} />
        </div>

        <div class="ci-row">
          <dt>{t('rowSha1', undefined, NS)}</dt>
          <dd class="mono">{activeDoc.sha1Fingerprint}</dd>
          <CopyButton text={activeDoc.sha1Fingerprint} />
        </div>
      </dl>
    </details>
  {/if}
</div>

<style>
  .ci-bench {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .ci-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
  }

  .ci-toolbar__left,
  .ci-toolbar__right {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .ci-chain {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    flex-wrap: wrap;
  }

  .ci-label {
    font-size: var(--text-base);
    font-weight: 600;
    color: var(--ink-2);
  }

  .ci-screen {
    padding: 1rem 1.1875rem;
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
  }

  .ci-screen__top {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .ci-screen__badges {
    display: flex;
    align-items: center;
    gap: 0.4375rem;
    flex-wrap: wrap;
  }

  .ci-screen__cn {
    font-size: 1.25rem;
    font-weight: 700;
    color: var(--screen-ink);
    word-break: break-all;
  }

  .ci-sans {
    padding-top: 0.75rem;
    border-top: 1px solid var(--screen-line);
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .ci-sans__lbl {
    font-size: var(--text-base);
    font-weight: 600;
    color: var(--screen-ink-2);
  }

  .ci-sans__chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4375rem;
  }

  .ci-san-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0.1875rem 0.5rem;
    border-radius: 0.25rem;
    border: 1px solid var(--screen-line);
    font-size: var(--text-base);
    color: var(--screen-ink);
  }

  .ci-san-chip em {
    font-style: normal;
    font-weight: 700;
    color: var(--screen-mint);
  }

  summary { cursor: pointer; font-weight: 600; padding: 0.5rem 0; }

  .ci-table {
    margin: 0;
    padding: 0.25rem 0.9375rem;
  }

  .ci-row {
    display: grid;
    grid-template-columns: 11.5rem minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.75rem;
    padding: 0.625rem 0;
  }

  .ci-row + .ci-row {
    border-top: 1px solid var(--hairline);
  }

  .ci-row dt {
    font-size: var(--text-base);
    color: var(--ink-3);
  }

  .ci-row dd {
    font-size: var(--text-base);
    color: var(--ink);
    word-break: break-all;
  }

  .ci-row__fp {
    color: var(--mint) !important;
  }

  @media (max-width: 780px) {
    .ci-row {
      grid-template-columns: 1fr auto;
    }
    .ci-row dd {
      grid-column: 1 / -1;
      order: 3;
    }
  }
</style>
