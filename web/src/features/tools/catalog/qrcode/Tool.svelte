<script lang="ts">
  import { t } from '../../../../lib/i18n/index.svelte';
  import { Badge, Button, CopyButton, Field, Icon, Segmented, TextArea } from '../../../../ui';
  import { decodeQrFromImageBitmap, type QrDecodedResult } from './decoder';
  import { buildQrCode, classifyQrPayload, type QrEccLevel } from './logic';

  const NS = 'tool:qrcode';
  const MAX_QR_IMAGE_BYTES = 128 * 1024 * 1024; // 128 MiB

  let mode = $state<'generate' | 'decode'>('generate');

  // Generate mode state
  let text = $state('https://pikbay.example.ts.net');
  let ecc = $state<QrEccLevel>('M');
  let borderStr = $state<'1' | '2' | '4'>('2');

  const qr = $derived(buildQrCode(text, ecc, Number(borderStr)));

  // Decode mode state
  let decodedResult = $state<QrDecodedResult | null>(null);
  let decodeError = $state('');
  let decoding = $state(false);
  let sourceName = $state('');
  let fileInputEl: HTMLInputElement | undefined = $state();

  function triggerBlobDownload(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function downloadSvg() {
    if (!qr.ok) return;
    const blob = new Blob([qr.data.svgDocument], {
      type: 'image/svg+xml;charset=utf-8',
    });
    triggerBlobDownload(blob, 'pikbay-qrcode.svg');
  }

  function renderCurrentQrCanvas(): HTMLCanvasElement | null {
    if (!qr.ok) return null;
    const scale = 12;
    const dim = qr.data.size * scale;
    const canvas = document.createElement('canvas');
    canvas.width = dim;
    canvas.height = dim;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = '#090b0d';

    for (let y = 0; y < qr.data.size; y++) {
      const row = qr.data.modules[y];
      for (let x = 0; x < qr.data.size; x++) {
        if (row[x]) {
          ctx.fillRect(x * scale, y * scale, scale, scale);
        }
      }
    }
    return canvas;
  }

  function downloadPng() {
    const canvas = renderCurrentQrCanvas();
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (blob) triggerBlobDownload(blob, 'pikbay-qrcode.png');
    }, 'image/png');
  }

  let decodeId = 0;

  async function runDecodeOnBlob(blob: Blob, label: string) {
    const id = ++decodeId;
    decoding = false;
    sourceName = '';
    decodeError = '';
    decodedResult = null;
    if (blob.size > MAX_QR_IMAGE_BYTES) {
      decodeError = t('errImageTooLarge', undefined, NS);
      return;
    }

    decoding = true;
    sourceName = label;
    let bmp: ImageBitmap | null = null;
    try {
      bmp = await createImageBitmap(blob);
      if (id !== decodeId) return;
      const res = await decodeQrFromImageBitmap(bmp);
      if (id !== decodeId) return;
      if (res) {
        decodedResult = res;
      } else {
        decodeError = t('errNoQrFound', undefined, NS);
      }
    } catch {
      if (id !== decodeId) return;
      decodeError = t('errDecodeImageFailed', undefined, NS);
    } finally {
      bmp?.close();
      if (id === decodeId) decoding = false;
    }
  }

  async function decodeGeneratedQrSelfTest() {
    const canvas = renderCurrentQrCanvas();
    if (!canvas) return;
    mode = 'decode';
    const id = ++decodeId;
    decodedResult = null;
    decodeError = sourceName = '';
    decoding = true;
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png')
    );
    if (id !== decodeId) return;
    if (blob) {
      await runDecodeOnBlob(blob, 'pikbay-qrcode.png');
    } else {
      decoding = false;
      decodeError = t('errDecodeImageFailed', undefined, NS);
    }
  }

  function handleFilePick(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    if (f) {
      mode = 'decode';
      void runDecodeOnBlob(f, f.name);
    }
    input.value = '';
  }

  function handleDrop(e: DragEvent) {
    const f = e.dataTransfer?.files?.[0];
    if (f && f.type.startsWith('image/')) {
      e.preventDefault();
      mode = 'decode';
      void runDecodeOnBlob(f, f.name);
    }
  }

  function handleWindowPaste(e: ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) {
          e.preventDefault();
          mode = 'decode';
          void runDecodeOnBlob(f, f.name || 'clipboard-qr.png');
          return;
        }
      }
    }
  }

  const payloadKindLabel = $derived.by(() => {
    if (!decodedResult) return '';
    const kind = classifyQrPayload(decodedResult.text);
    if (kind === 'totp') return 'TOTP URI';
    if (kind === 'wifi') return 'Wi-Fi';
    if (kind === 'url') return 'URL';
    return 'UTF-8';
  });
</script>

<svelte:window onpaste={handleWindowPaste} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="qr-root" ondragover={(e) => e.preventDefault()} ondrop={handleDrop}>
  <div class="qr-mode-bar" title={t('globalPasteHint', undefined, NS)}>
    <Segmented
      size="sm"
      bind:value={mode}
      onchange={() => {
        decodeId++;
        decoding = false;
      }}
      ariaLabel={t('modeAria', undefined, NS)}
      options={[
        { value: 'generate', label: t('modeGenerate', undefined, NS) },
        { value: 'decode', label: t('modeDecode', undefined, NS) },
      ]}
    />
  </div>

  {#if mode === 'generate'}
    <div class="qr-bench">
      <div class="qr-left">
        <Field
          label={t('inputLabel', undefined, NS)}
          forId="pk-qr-input"
          error={!qr.ok && !qr.empty ? t('tooLong', undefined, NS) : undefined}
        >
          <TextArea
            id="pk-qr-input"
            bind:value={text}
            rows={5}
            mono
            invalid={!qr.ok && !qr.empty}
          />
        </Field>

        <div class="qr-controls">
          <div class="qr-ctrl">
            <span class="qr-label">{t('eccLabel', undefined, NS)}</span>
            <Segmented
              size="sm"
              ariaLabel={t('eccLabel', undefined, NS)}
              bind:value={ecc}
              options={[
                { value: 'L', label: 'L (7%)' },
                { value: 'M', label: 'M (15%)' },
                { value: 'Q', label: 'Q (25%)' },
                { value: 'H', label: 'H (30%)' },
              ]}
            />
          </div>

          <div class="qr-ctrl">
            <span class="qr-label">{t('borderLabel', undefined, NS)}</span>
            <Segmented
              size="sm"
              ariaLabel={t('borderLabel', undefined, NS)}
              bind:value={borderStr}
              options={[
                { value: '1', label: '1' },
                { value: '2', label: '2' },
                { value: '4', label: '4' },
              ]}
            />
          </div>
        </div>

        {#if qr.ok}
          <div class="qr-footer">
            <span class="qr-meta mono">
              {t(
                'metaInfo',
                {
                  version: qr.data.version,
                  size: qr.data.size,
                  bytes: qr.data.utf8Bytes,
                },
                NS
              )}
            </span>

            <div class="qr-actions">
              <Button variant="secondary" size="sm" onclick={() => void decodeGeneratedQrSelfTest()}>
                {t('verifyDecodeBtn', undefined, NS)}
              </Button>
              <Button variant="secondary" size="sm" onclick={downloadSvg}>
                {t('downloadSvg', undefined, NS)}
              </Button>
              <Button variant="primary" size="sm" onclick={downloadPng}>
                {t('downloadPng', undefined, NS)}
              </Button>
            </div>
          </div>
        {/if}
      </div>

      <div class="glass qr-stage">
        {#if qr.ok}
          <div class="qr-plate">
            <svg
              class="qr-svg"
              viewBox="0 0 {qr.data.size} {qr.data.size}"
              shape-rendering="crispEdges"
              role="img"
              aria-label={t('previewLabel', undefined, NS)}
            >
              <rect width={qr.data.size} height={qr.data.size} fill="#ffffff" />
              <path d={qr.data.svgPath} fill="#090b0d" />
            </svg>
          </div>
        {:else}
          <p class="qr-empty">{t('emptyHint', undefined, NS)}</p>
        {/if}
      </div>
    </div>
  {:else}
    <div class="qr-decode-pane" data-testid="qr-decode-pane">
      <div class="glass qr-dropzone">
        <input
          bind:this={fileInputEl}
          type="file"
          class="sr-only"
          accept="image/*"
          data-testid="qr-decode-file"
          onchange={handleFilePick}
        />
        <div class="qr-dropzone__info">
          <strong>{t('decodeDropTitle', undefined, NS)}</strong>
        </div>
        <div class="qr-dropzone__btns">
          <Button variant="primary" size="sm" onclick={() => fileInputEl?.click()}>
            <Icon name="upload" size="xs" />
            <span>{t('pickQrImageBtn', undefined, NS)}</span>
          </Button>
          {#if qr.ok}
            <Button variant="secondary" size="sm" onclick={() => void decodeGeneratedQrSelfTest()}>
              {t('verifyDecodeBtn', undefined, NS)}
            </Button>
          {/if}
        </div>
      </div>

      {#if decoding}
        <p class="qr-meta mono">{t('decodingBusy', undefined, NS)}</p>
      {:else if decodeError}
        <Badge tone="danger" dot>{decodeError}</Badge>
      {:else if decodedResult}
        <section class="screen qr-decoded">
          <div class="qr-decoded__head">
            <div class="qr-decoded__badges">
              <Badge tone="success" dot>{t('decodeSuccessBadge', undefined, NS)}</Badge>
              <Badge tone="info" mono>{payloadKindLabel}</Badge>
              {#if decodedResult.version !== null}
                <Badge tone="neutral" mono>
                  V{decodedResult.version} · ECC {decodedResult.ecc} · Mask {decodedResult.mask}
                </Badge>
              {/if}
              {#if sourceName}
                <span class="qr-decoded__src mono">{sourceName}</span>
              {/if}
            </div>
            <CopyButton text={decodedResult.text} size="md" />
          </div>

          <pre class="qr-decoded__text mono" data-testid="qr-decoded-output">{decodedResult.text}</pre>

          <div class="qr-decoded__foot">
            <Button
              variant="secondary"
              size="sm"
              onclick={() => {
                text = decodedResult?.text ?? text;
                mode = 'generate';
              }}
            >
              {t('editInGeneratorBtn', undefined, NS)}
            </Button>
          </div>
        </section>
      {/if}
    </div>
  {/if}
</div>

<style>
  .qr-root {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .qr-mode-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
  }

  .qr-bench {
    display: grid;
    grid-template-columns: minmax(0, 1.35fr) minmax(14rem, 1fr);
    gap: 1.25rem;
    align-items: stretch;
  }

  .qr-left {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .qr-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem;
  }

  .qr-ctrl {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
  }

  .qr-label {
    font-size: var(--text-base);
    font-weight: 600;
    color: var(--ink-2);
  }

  .qr-footer {
    margin-top: auto;
    padding-top: 0.5rem;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
  }

  .qr-meta {
    font-size: var(--text-base);
    color: var(--ink-3);
  }

  .qr-actions {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .qr-stage {
    padding: 1.375rem;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 15.5rem;
  }

  .qr-plate {
    width: min(100%, 14rem);
    aspect-ratio: 1 / 1;
    padding: 0.5rem;
    border-radius: 0.5rem;
    background: #ffffff;
    box-shadow: 0 8px 24px rgb(0 0 0 / 0.32);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .qr-svg {
    width: 100%;
    height: 100%;
    display: block;
  }

  .qr-empty {
    font-size: var(--text-base);
    color: var(--ink-3);
    text-align: center;
  }

  .qr-decode-pane {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .qr-dropzone {
    padding: 1.125rem 1.25rem;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    flex-wrap: wrap;
  }

  .qr-dropzone__info {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .qr-dropzone__info strong {
    font-size: 0.9375rem;
    color: var(--ink);
  }

  .qr-dropzone__btns {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .qr-decoded {
    padding: 1rem 1.1875rem;
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
  }

  .qr-decoded__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
  }

  .qr-decoded__badges {
    display: inline-flex;
    align-items: center;
    gap: 0.4375rem;
    flex-wrap: wrap;
  }

  .qr-decoded__src {
    font-size: var(--text-base);
    color: var(--screen-ink-2);
  }

  .qr-decoded__text {
    margin: 0;
    padding: 0.75rem 0.875rem;
    border-radius: 0.375rem;
    border: 1px solid var(--screen-line);
    font-size: 0.875rem;
    line-height: 1.55;
    color: var(--screen-ink);
    white-space: pre-wrap;
    word-break: break-all;
  }

  .qr-decoded__foot {
    display: flex;
    justify-content: flex-end;
  }

  @media (max-width: 820px) {
    .qr-bench {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
