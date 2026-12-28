<script lang="ts">
  import { onDestroy } from 'svelte';
  import { cssVars } from '../../../../lib/actions/cssVars';
  import { formatBytes, t } from '../../../../lib/i18n/index.svelte';
  import { Badge, Button, Field, Icon, Input, Segmented, Select } from '../../../../ui';
  import {
    applyImageEnhancementToRgba,
    applyRedactionBoxesToRgba,
    injectDemoGpsExifIntoJpeg,
    inspectImageMetadata,
    MAX_CANVAS_PIXELS,
    MAX_CANVAS_SIDE_PX,
    MAX_IMAGE_FILE_BYTES,
    stripImageMetadataLossless,
    type EnhancementMode,
    type ExifPrivacyReport,
    type OutputMimeType,
    type RedactionBox,
    type RedactionStyle,
  } from './logic';

  const NS = 'tool:image-studio';

  let sourceBytes = $state<Uint8Array | null>(null);
  let sourceFileName = $state('sample-card.jpg');
  let sourceBitmap = $state<ImageBitmap | null>(null);
  let metaReport = $state<ExifPrivacyReport | null>(null);

  let outFormat = $state<OutputMimeType>('image/webp');
  let qualityStr = $state('84');
  let scalePctStr = $state('100');
  let enhancement = $state<EnhancementMode>('none');
  let redactionStyle = $state<RedactionStyle>('pixelate');
  let redactionBoxes = $state<RedactionBox[]>([]);

  let outputBlob = $state<Blob | null>(null);
  let outputDims = $state<{ w: number; h: number } | null>(null);
  let busy = $state(false);
  let errorMsg = $state('');

  let previewCanvas: HTMLCanvasElement | undefined = $state();
  let fileInputEl: HTMLInputElement | undefined = $state();

  let dragStart = $state<{ x: number; y: number } | null>(null);
  let dragCurrent = $state<{ x: number; y: number } | null>(null);
  let supportsAvifEncode = $state(false);
  let supportsWebpEncode = $state(true);
  let renderSeq = 0;

  function probeCanvasMimeEncode(mime: string): boolean {
    if (typeof document === 'undefined') return false;
    try {
      const c = document.createElement('canvas');
      c.width = 1;
      c.height = 1;
      return c.toDataURL(mime).startsWith(`data:${mime}`);
    } catch {
      return false;
    }
  }

  onDestroy(() => {
    sourceBitmap?.close();
  });

  function buildSyntheticDemoCard(): Promise<Uint8Array> {
    const c = document.createElement('canvas');
    c.width = 720;
    c.height = 420;
    const ctx = c.getContext('2d');
    if (!ctx) return Promise.resolve(new Uint8Array(0));

    // Warm paper card with crisp typography & mock credential block for redaction demo
    ctx.fillStyle = '#eae6dc';
    ctx.fillRect(0, 0, 720, 420);
    ctx.fillStyle = '#191c20';
    ctx.fillRect(28, 28, 664, 72);
    ctx.fillStyle = '#6fe3c4';
    ctx.font = '700 22px monospace';
    ctx.fillText('PIKBAY HOMELAB CREDENTIAL SLIP', 48, 72);

    ctx.fillStyle = '#22262b';
    ctx.font = '600 17px sans-serif';
    ctx.fillText('Host: gw.example.ts.net:51820   Node: RK3588-NAS', 48, 152);
    ctx.fillText('Drag across the secret key box below to pixelate or blur:', 48, 194);

    ctx.fillStyle = '#fff9eb';
    ctx.strokeStyle = '#c67700';
    ctx.lineWidth = 2;
    ctx.fillRect(48, 218, 624, 86);
    ctx.strokeRect(48, 218, 624, 86);

    ctx.fillStyle = '#9e4700';
    ctx.font = '700 20px monospace';
    ctx.fillText('Token: pkb_live_98F2A7C4_DRAG_TO_REDACT_ME', 68, 269);

    ctx.fillStyle = '#586069';
    ctx.font = '14px monospace';
    ctx.fillText('Embedded Demo EXIF: PikbayLab DemoCam Pro · GPS 31.2304° N, 121.4737° E', 48, 362);

    return new Promise((resolve) => {
      c.toBlob(
        async (blob) => {
          if (!blob) {
            resolve(new Uint8Array(0));
            return;
          }
          const raw = new Uint8Array(await blob.arrayBuffer());
          resolve(injectDemoGpsExifIntoJpeg(raw));
        },
        'image/jpeg',
        0.92
      );
    });
  }

  async function loadBytes(bytes: Uint8Array, name: string) {
    errorMsg = '';
    if (bytes.length === 0) return;
    if (bytes.length > MAX_IMAGE_FILE_BYTES) {
      errorMsg = t('errFileTooLarge', undefined, NS);
      return;
    }

    const report = inspectImageMetadata(bytes);
    let bmp: ImageBitmap | null = null;
    try {
      const blob = new Blob([bytes.slice().buffer]);
      bmp = await createImageBitmap(blob);
    } catch {
      errorMsg = t('errDecodeFailed', undefined, NS);
      return;
    }

    sourceBitmap?.close();
    sourceBytes = bytes;
    sourceFileName = name;
    sourceBitmap = bmp;
    if (report.width === null) report.width = bmp.width;
    if (report.height === null) report.height = bmp.height;
    metaReport = report;
    redactionBoxes = [];
    void renderProcessedOutput();
  }

  async function loadDemoSample() {
    const bytes = await buildSyntheticDemoCard();
    await loadBytes(bytes, 'homelab-slip-gps.jpg');
  }

  // Auto-load synthetic local demo image and probe actual browser encoder support on first mount
  $effect(() => {
    if (!sourceBytes && typeof document !== 'undefined') {
      supportsWebpEncode = probeCanvasMimeEncode('image/webp');
      supportsAvifEncode = probeCanvasMimeEncode('image/avif');
      if (!supportsWebpEncode && outFormat === 'image/webp') {
        outFormat = 'image/jpeg';
      }
      void loadDemoSample();
    }
  });

  async function renderProcessedOutput() {
    const bmp = sourceBitmap;
    const canvas = previewCanvas;
    if (!bmp || !canvas) return;

    const seq = ++renderSeq;
    const pct = Math.max(5, Math.min(200, Number(scalePctStr) || 100));
    const targetW = Math.max(1, Math.round((bmp.width * pct) / 100));
    const targetH = Math.max(1, Math.round((bmp.height * pct) / 100));

    if (
      targetW > MAX_CANVAS_SIDE_PX ||
      targetH > MAX_CANVAS_SIDE_PX ||
      targetW * targetH > MAX_CANVAS_PIXELS
    ) {
      errorMsg = t('errResolutionCap', { w: targetW, h: targetH }, NS);
      return;
    }

    errorMsg = '';
    busy = true;

    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      busy = false;
      return;
    }

    if (outFormat === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
    } else {
      ctx.clearRect(0, 0, targetW, targetH);
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, targetW, targetH);

    if (enhancement !== 'none' || redactionBoxes.length > 0) {
      const imgData = ctx.getImageData(0, 0, targetW, targetH);
      if (enhancement !== 'none') {
        applyImageEnhancementToRgba(imgData.data, targetW, targetH, enhancement);
      }
      if (redactionBoxes.length > 0) {
        applyRedactionBoxesToRgba(imgData.data, targetW, targetH, redactionBoxes);
      }
      ctx.putImageData(imgData, 0, 0);
    }

    const q = Math.max(1, Math.min(100, Number(qualityStr) || 84)) / 100;
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), outFormat, q);
    });

    if (seq !== renderSeq) return;
    busy = false;
    if (blob && blob.type && blob.type !== outFormat) {
      errorMsg = t('errFormatUnsupported', { fmt: outFormat }, NS);
      outputBlob = null;
      return;
    }
    outputDims = { w: targetW, h: targetH };
    outputBlob = blob;
  }

  function triggerReprocess() {
    void renderProcessedOutput();
  }

  function pointerToNorm(e: PointerEvent): { x: number; y: number } | null {
    if (!previewCanvas) return null;
    const rect = previewCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  }

  function handleCanvasPointerDown(e: PointerEvent) {
    const pt = pointerToNorm(e);
    if (!pt || !previewCanvas) return;
    previewCanvas.setPointerCapture(e.pointerId);
    dragStart = pt;
    dragCurrent = pt;
  }

  function handleCanvasPointerMove(e: PointerEvent) {
    if (!dragStart) return;
    const pt = pointerToNorm(e);
    if (pt) dragCurrent = pt;
  }

  function handleCanvasPointerUp(e: PointerEvent) {
    if (!dragStart || !dragCurrent) return;
    if (previewCanvas?.hasPointerCapture(e.pointerId)) {
      previewCanvas.releasePointerCapture(e.pointerId);
    }
    const x = Math.min(dragStart.x, dragCurrent.x);
    const y = Math.min(dragStart.y, dragCurrent.y);
    const w = Math.abs(dragCurrent.x - dragStart.x);
    const h = Math.abs(dragCurrent.y - dragStart.y);
    dragStart = null;
    dragCurrent = null;

    if (w >= 0.01 && h >= 0.01) {
      redactionBoxes = [
        ...redactionBoxes,
        {
          id: `${Date.now()}-${redactionBoxes.length}`,
          x,
          y,
          w,
          h,
          style: redactionStyle,
        },
      ];
      void renderProcessedOutput();
    }
  }

  function triggerDownload(blob: Blob, suffix: string, ext: string) {
    const stem = sourceFileName.replace(/\.[^.]+$/, '') || 'pikbay-image';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${stem}-${suffix}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function downloadLosslessClean() {
    if (!sourceBytes || !metaReport?.supportsLosslessStrip) return;
    const cleaned = stripImageMetadataLossless(sourceBytes);
    if (!cleaned) return;
    const mimeMap: Record<string, [string, string]> = {
      jpeg: ['image/jpeg', 'jpg'],
      png: ['image/png', 'png'],
      webp: ['image/webp', 'webp'],
    };
    const [mime, ext] = mimeMap[metaReport.format] ?? ['application/octet-stream', 'bin'];
    const blob = new Blob([cleaned.slice().buffer], { type: mime });
    triggerDownload(blob, 'no-exif', ext);
  }

  function downloadReencoded() {
    if (!outputBlob) return;
    const extMap: Record<OutputMimeType, string> = {
      'image/webp': 'webp',
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/avif': 'avif',
    };
    triggerDownload(outputBlob, 'clean', extMap[outFormat]);
  }

  async function handleFileInput(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    if (f) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      await loadBytes(bytes, f.name);
    }
    input.value = '';
  }

  async function handleDrop(e: DragEvent) {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      await loadBytes(bytes, f.name);
    }
  }

  async function handlePaste(e: ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) {
          e.preventDefault();
          const bytes = new Uint8Array(await f.arrayBuffer());
          await loadBytes(bytes, f.name || 'clipboard.png');
          return;
        }
      }
    }
  }

  const hasPrivacyFindings = $derived(
    Boolean(
      metaReport &&
        (metaReport.hasGps ||
          metaReport.hasXmp ||
          metaReport.hasTextChunks ||
          metaReport.make ||
          metaReport.model ||
          metaReport.software ||
          metaReport.dateTimeOriginal ||
          metaReport.serialNumber ||
          metaReport.lensModel)
    )
  );

  const formatOptions = $derived.by(() => {
    const opts: Array<{ value: OutputMimeType; label: string }> = [];
    if (supportsWebpEncode) opts.push({ value: 'image/webp', label: 'WebP' });
    if (supportsAvifEncode) opts.push({ value: 'image/avif', label: 'AVIF' });
    opts.push({ value: 'image/jpeg', label: 'JPEG' });
    opts.push({ value: 'image/png', label: 'PNG (Lossless)' });
    return opts;
  });

  const activeRubberBand = $derived.by(() => {
    if (!dragStart || !dragCurrent) return null;
    const left = Math.min(dragStart.x, dragCurrent.x) * 100;
    const top = Math.min(dragStart.y, dragCurrent.y) * 100;
    const width = Math.abs(dragCurrent.x - dragStart.x) * 100;
    const height = Math.abs(dragCurrent.y - dragStart.y) * 100;
    return {
      left: `${left.toFixed(2)}%`,
      top: `${top.toFixed(2)}%`,
      width: `${width.toFixed(2)}%`,
      height: `${height.toFixed(2)}%`,
    };
  });

  const savingsText = $derived.by(() => {
    if (!sourceBytes || !outputBlob) return '';
    const diff = outputBlob.size - sourceBytes.length;
    const pct = ((diff / sourceBytes.length) * 100).toFixed(1);
    return diff <= 0 ? `${pct}%` : `+${pct}%`;
  });
</script>

<svelte:window onpaste={handlePaste} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="is-bench"
  data-testid="image-studio-bench"
  ondragover={(e) => e.preventDefault()}
  ondrop={handleDrop}
>
  <div class="is-toolbar">
    <div class="is-toolbar__left">
      <input
        bind:this={fileInputEl}
        type="file"
        class="sr-only"
        accept="image/*"
        onchange={handleFileInput}
      />
      <Button
        variant="primary"
        size="sm"
        title={t('pasteDropHint', undefined, NS)}
        onclick={() => fileInputEl?.click()}
      >
        <Icon name="upload" size="xs" />
        <span>{t('pickImageBtn', undefined, NS)}</span>
      </Button>
      <Button variant="secondary" size="sm" onclick={() => void loadDemoSample()}>
        {t('demoSampleBtn', undefined, NS)}
      </Button>
    </div>

    {#if sourceBytes && metaReport?.supportsLosslessStrip && hasPrivacyFindings}
      <Button variant="secondary" size="sm" onclick={downloadLosslessClean}>
        <Icon name="shield-check" size="xs" />
        <span>{t('losslessStripBtn', undefined, NS)}</span>
      </Button>
    {/if}
  </div>

  {#if errorMsg}
    <Badge tone="danger" dot>{errorMsg}</Badge>
  {/if}

  {#if metaReport && sourceBytes}
    <div class="glass is-privacy" data-testid="image-privacy-panel">
      <div class="is-privacy__head">
        {#if metaReport.hasGps}
          <Badge tone="danger" dot>{t('gpsDetectedBadge', { gps: metaReport.gpsFormatted }, NS)}</Badge>
        {:else if hasPrivacyFindings}
          <Badge tone="warning" dot>
            {t('metaDetectedBadge', { size: formatBytes(metaReport.metadataBytes) }, NS)}
          </Badge>
        {:else}
          <Badge tone="success" dot>{t('metaCleanBadge', undefined, NS)}</Badge>
        {/if}

        <span class="is-privacy__summary mono">
          {sourceFileName} · {metaReport.format.toUpperCase()} · {metaReport.width}×{metaReport.height} · {formatBytes(sourceBytes.length)}
        </span>
      </div>

      {#if metaReport.make || metaReport.model || metaReport.dateTimeOriginal || metaReport.software || metaReport.textNotes.length > 0}
        <div class="is-privacy__tags mono">
          {#if metaReport.make || metaReport.model}
            <span>{t('tagDevice', undefined, NS)}: {[metaReport.make, metaReport.model].filter(Boolean).join(' ')}</span>
          {/if}
          {#if metaReport.dateTimeOriginal}
            <span>{t('tagTime', undefined, NS)}: {metaReport.dateTimeOriginal}</span>
          {/if}
          {#if metaReport.software}
            <span>{t('tagSoftware', undefined, NS)}: {metaReport.software}</span>
          {/if}
          {#each metaReport.textNotes as note, idx (`${idx}:${note}`)}
            <span>{note}</span>
          {/each}
        </div>
      {/if}
    </div>
  {/if}

  <div class="is-controls">
    <Field label={t('formatLabel', undefined, NS)} forId="pk-is-fmt">
      <Select
        id="pk-is-fmt"
        bind:value={outFormat}
        options={formatOptions}
        onchange={triggerReprocess}
      />
    </Field>

    <Field label={t('qualityLabel', undefined, NS)} forId="pk-is-q">
      <Input
        id="pk-is-q"
        type="number"
        bind:value={qualityStr}
        mono
        disabled={outFormat === 'image/png'}
        oninput={triggerReprocess}
      />
    </Field>

    <Field label={t('scaleLabel', undefined, NS)} forId="pk-is-scale">
      <Input
        id="pk-is-scale"
        type="number"
        bind:value={scalePctStr}
        mono
        oninput={triggerReprocess}
      />
    </Field>

    <div class="is-seg-field">
      <span class="is-label">{t('enhanceLabel', undefined, NS)}</span>
      <Segmented
        size="sm"
        bind:value={enhancement}
        ariaLabel={t('enhanceLabel', undefined, NS)}
        options={[
          { value: 'none', label: t('enhanceNone', undefined, NS) },
          { value: 'cas_sharpen', label: t('enhanceCas', undefined, NS) },
          { value: 'doc_scan', label: t('enhanceDoc', undefined, NS) },
        ]}
        onchange={triggerReprocess}
      />
    </div>
  </div>

  <div class="is-redact-bar">
    <div class="is-redact-bar__left">
      <span class="is-label">{t('redactToolLabel', undefined, NS)}</span>
      <Segmented
        size="sm"
        bind:value={redactionStyle}
        ariaLabel={t('redactToolLabel', undefined, NS)}
        options={[
          { value: 'pixelate', label: t('redactPixelate', undefined, NS) },
          { value: 'blur', label: t('redactBlur', undefined, NS) },
          { value: 'solid', label: t('redactSolid', undefined, NS) },
        ]}
      />
    </div>

    {#if redactionBoxes.length > 0}
      <div class="is-redact-bar__right">
        <Badge tone="accent">{t('redactCount', { count: redactionBoxes.length }, NS)}</Badge>
        <Button
          variant="secondary"
          size="sm"
          onclick={() => {
            redactionBoxes = redactionBoxes.slice(0, -1);
            void renderProcessedOutput();
          }}
        >
          {t('undoRedactBtn', undefined, NS)}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onclick={() => {
            redactionBoxes = [];
            void renderProcessedOutput();
          }}
        >
          {t('clearRedactBtn', undefined, NS)}
        </Button>
      </div>
    {/if}
  </div>

  <div class="screen is-stage">
    <div class="is-stage__head">
      <span class="is-stage__title" title={t('canvasDrawHint', undefined, NS)}>
        {t('stagePreviewTitle', undefined, NS)}
      </span>
      {#if outputBlob && outputDims}
        <div class="is-stage__stats mono" data-testid="image-output-stats">
          <span>{outputDims.w}×{outputDims.h}</span>
          <span>·</span>
          <span>{formatBytes(outputBlob.size)} ({savingsText})</span>
          <span>·</span>
          <span class="is-stage__clean">{t('exifStrippedTag', undefined, NS)}</span>
        </div>
      {/if}
    </div>

    <div class="is-canvas-wrap">
      <div class="is-canvas-box">
        <canvas
          bind:this={previewCanvas}
          class="is-canvas"
          title={t('canvasDrawHint', undefined, NS)}
          onpointerdown={handleCanvasPointerDown}
          onpointermove={handleCanvasPointerMove}
          onpointerup={handleCanvasPointerUp}
        ></canvas>
        {#if activeRubberBand}
          <span
            class="is-rubberband"
            aria-hidden="true"
            use:cssVars={{
              'rb-left': activeRubberBand.left,
              'rb-top': activeRubberBand.top,
              'rb-w': activeRubberBand.width,
              'rb-h': activeRubberBand.height,
            }}
          ></span>
        {/if}
      </div>
    </div>

    <div class="is-stage__foot">
      <Button variant="primary" disabled={!outputBlob || busy} onclick={downloadReencoded}>
        <Icon name="download" size="xs" />
        <span>{t('exportCleanBtn', undefined, NS)}</span>
      </Button>
    </div>
  </div>
</div>

<style>
  .is-bench {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .is-toolbar,
  .is-redact-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
  }

  .is-toolbar__left,
  .is-redact-bar__left,
  .is-redact-bar__right {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .is-label {
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--ink-2);
  }

  .is-privacy {
    padding: 0.75rem 0.9375rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .is-privacy__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
  }

  .is-privacy__summary {
    font-size: 0.75rem;
    color: var(--ink-2);
  }

  .is-privacy__tags {
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem 1rem;
    font-size: 0.75rem;
    color: var(--ink-3);
  }

  .is-controls {
    display: grid;
    grid-template-columns: minmax(9rem, 1fr) minmax(6.5rem, 0.7fr) minmax(6.5rem, 0.7fr) auto;
    gap: 0.875rem;
    align-items: end;
  }

  .is-seg-field {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
  }

  .is-stage {
    padding: 0.9375rem 1.125rem 1.0625rem;
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
  }

  .is-stage__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
    font-size: 0.75rem;
    color: var(--screen-ink-2);
  }

  .is-stage__stats {
    display: inline-flex;
    align-items: center;
    gap: 0.4375rem;
    color: var(--screen-ink);
  }

  .is-stage__clean {
    color: var(--screen-mint);
    font-weight: 600;
  }

  .is-canvas-wrap {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 15rem;
    max-height: 32rem;
    overflow: auto;
    border: 1px solid var(--screen-line);
    border-radius: 0.5rem;
    padding: 0.625rem;
  }

  .is-canvas-box {
    position: relative;
    display: inline-flex;
    max-width: 100%;
  }

  .is-canvas {
    display: block;
    max-width: 100%;
    max-height: 29rem;
    height: auto;
    cursor: crosshair;
    touch-action: none;
    border-radius: 0.25rem;
  }

  .is-rubberband {
    position: absolute;
    left: var(--rb-left);
    top: var(--rb-top);
    width: var(--rb-w);
    height: var(--rb-h);
    border: 1.5px dashed var(--screen-amber);
    background: rgb(245 172 58 / 0.18);
    pointer-events: none;
  }

  .is-stage__foot {
    display: flex;
    justify-content: flex-end;
  }

  @media (max-width: 920px) {
    .is-controls {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  @media (max-width: 560px) {
    .is-controls {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
