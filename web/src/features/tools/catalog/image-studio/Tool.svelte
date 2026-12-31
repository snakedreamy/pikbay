<script lang="ts">
  import { onDestroy } from 'svelte';
  import { cssVars } from '../../../../lib/actions/cssVars';
  import { formatBytes, t } from '../../../../lib/i18n/index.svelte';
  import { Badge, Button, CopyButton, Field, Icon, Input, Segmented, Select } from '../../../../ui';
  import { MAX_IMAGE_FILE_BYTES, type ExifPrivacyReport, type OutputMimeType } from './logic';
  import { generateMetadata, injectDemoGpsExifIntoJpeg, type SyntheticMetadata } from './exif';
  import type { EnhancementMode } from '../../../../lib/image-enhance';
  import type { RedactionBox, RedactionStyle } from '../../../../lib/image-redaction';
  import type { Job, Reply } from './worker';

  const NS = 'tool:image-studio';
  let sourceFile = $state<Blob>();
  let sourceFileName = $state('');
  let profile = $state.raw<SyntheticMetadata>();
  let metaReport = $state.raw<ExifPrivacyReport>();

  let outFormat = $state<OutputMimeType>(probeCanvasMimeEncode('image/webp') ? 'image/webp' : 'image/jpeg');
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
  const supportsAvifEncode = probeCanvasMimeEncode('image/avif');
  const supportsWebpEncode = probeCanvasMimeEncode('image/webp');
  let worker: Worker | undefined;
  let generation = 0;
  let detailsOpen = $state(false);
  let inspecting = $state(false);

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

  function blobImgSrc(node: HTMLImageElement, rawBytes: Uint8Array) {
    let url = URL.createObjectURL(new Blob([rawBytes.slice().buffer], { type: 'image/jpeg' }));
    node.src = url;
    return {
      update(nextBytes: Uint8Array) {
        URL.revokeObjectURL(url);
        url = URL.createObjectURL(new Blob([nextBytes.slice().buffer], { type: 'image/jpeg' }));
        node.src = url;
      },
      destroy() {
        URL.revokeObjectURL(url);
      },
    };
  }

  onDestroy(() => {
    generation++;
    worker?.terminate();
  });

  function canvasToJpegBytes(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error('JPEG encoder unavailable'));
        blob.arrayBuffer().then((data) => resolve(new Uint8Array(data)), reject);
      }, 'image/jpeg', quality);
    });
  }

  async function buildSyntheticDemoCard(): Promise<Uint8Array> {
    const c = document.createElement('canvas');
    c.width = 720;
    c.height = 420;
    const ctx = c.getContext('2d');
    if (!ctx) return new Uint8Array(0);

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
    ctx.fillText('Embedded EXIF: DemoCam Pro · SN-PKB-2026-9941 · GPS +08:00 + IFD1 Thumb', 48, 362);

    // Build a miniature 144x84 pre-crop EXIF IFD1 thumbnail demonstrating hidden thumbnail leaks
    const tc = document.createElement('canvas');
    tc.width = 144;
    tc.height = 84;
    const tctx = tc.getContext('2d');
    if (tctx) {
      tctx.fillStyle = '#3a1414';
      tctx.fillRect(0, 0, 144, 84);
      tctx.strokeStyle = '#f5ac3a';
      tctx.lineWidth = 2;
      tctx.strokeRect(4, 4, 136, 76);
      tctx.fillStyle = '#ffcf70';
      tctx.font = '700 11px monospace';
      tctx.fillText('EXIF IFD1 THUMB', 14, 34);
      tctx.fillStyle = '#ffd9d9';
      tctx.font = '700 10px monospace';
      tctx.fillText('PRE-CROP LEAK', 18, 56);
    }

    const [mainJpeg, thumbJpeg] = await Promise.all([
      canvasToJpegBytes(c, 0.92),
      canvasToJpegBytes(tc, 0.78),
    ]);
    return injectDemoGpsExifIntoJpeg(
      mainJpeg,
      1,
      thumbJpeg.length > 0 ? thumbJpeg : undefined
    );
  }

  function invalidate() {
    generation++;
    worker?.terminate();
    worker = undefined;
    busy = inspecting = false;
    errorMsg = '';
    outputBlob = null;
    outputDims = null;
    if (previewCanvas) previewCanvas.width = 0;
  }

  function startJob(job: Job) {
    const id = generation;
    busy = true;
    inspecting = job.action === 'inspect' || job.action === 'scrub';
    const fail = (message: string) => {
      if (id !== generation) return;
      worker?.terminate();
      worker = undefined;
      busy = inspecting = false;
      errorMsg = message;
    };
    try {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onerror = () => fail(t('errDecodeFailed', undefined, NS));
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (id !== generation) {
          if (data.type === 'result') data.preview?.close();
          return;
        }
        worker = undefined;
        busy = inspecting = false;
        if (data.type === 'error') return fail(t(data.key, data.params, NS));
        if (data.type === 'inspection') {
          sourceFile = data.file;
          metaReport = data.report;
          if (job.action === 'scrub') profile = undefined;
          renderProcessedOutput();
          return;
        }
        if (!data.preview) {
          triggerDownload(data.blob);
          return;
        }
        const bmp = data.preview;
        try {
          if (!previewCanvas) throw new Error('Missing canvas');
          previewCanvas.width = bmp.width;
          previewCanvas.height = bmp.height;
          const ctx = previewCanvas.getContext('2d');
          if (!ctx || ctx.isContextLost()) throw new Error('Canvas unavailable');
          ctx.drawImage(bmp, 0, 0);
          outputDims = { w: bmp.width, h: bmp.height };
          outputBlob = data.blob;
        } catch {
          fail(t('errDecodeFailed', undefined, NS));
        } finally {
          bmp.close();
        }
      };
      worker.postMessage(job);
    } catch {
      fail(t('errDecodeFailed', undefined, NS));
    }
  }

  async function load(file?: File) {
    invalidate();
    const id = generation;
    detailsOpen = false;
    sourceFile = metaReport = profile = undefined;
    redactionBoxes = [];
    dragStart = dragCurrent = null;
    sourceFileName = file?.name || 'demo.jpg';
    busy = inspecting = true;
    try {
      const blob = file ?? new Blob([(await buildSyntheticDemoCard()).slice()], { type: 'image/jpeg' });
      if (id !== generation) return;
      if (blob.size > MAX_IMAGE_FILE_BYTES || !blob.size) {
        busy = inspecting = false;
        errorMsg = t(blob.size ? 'errFileTooLarge' : 'errDecodeFailed', undefined, NS);
        return;
      }
      startJob({ action: 'inspect', file: blob });
    } catch {
      if (id === generation) {
        busy = inspecting = false;
        errorMsg = t('errDecodeFailed', undefined, NS);
      }
    }
  }

  function renderProcessedOutput() {
    if (!sourceFile || inspecting) return;
    invalidate();
    if (profile && outFormat === 'image/avif') {
      errorMsg = t('errSyntheticFormat', undefined, NS);
      return;
    }
    const quality = Number(qualityStr);
    const scale = Number(scalePctStr);
    if (!(scale >= 5 && scale <= 200) || (outFormat !== 'image/png' && !(quality >= 1 && quality <= 100))) {
      errorMsg = t('errSettings', undefined, NS);
      return;
    }
    startJob({
      action: 'render', file: sourceFile, profile, format: outFormat,
      quality: quality / 100,
      scale: scale / 100,
      enhancement, boxes: $state.snapshot(redactionBoxes),
    });
  }

  function setProfile(replace: boolean) {
    profile = replace ? generateMetadata() : undefined;
    renderProcessedOutput();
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
    if (!e.isPrimary || e.button !== 0 || !pt || !previewCanvas || busy || !outputBlob) return;
    previewCanvas.setPointerCapture(e.pointerId);
    dragStart = pt;
    dragCurrent = pt;
  }

  function handleCanvasPointerMove(e: PointerEvent) {
    if (!e.isPrimary || !dragStart) return;
    const pt = pointerToNorm(e);
    if (pt) dragCurrent = pt;
  }

  function handleCanvasPointerUp(e: PointerEvent) {
    if (!e.isPrimary || !dragStart || !dragCurrent) return;
    dragCurrent = pointerToNorm(e) ?? dragCurrent;
    if (previewCanvas?.hasPointerCapture(e.pointerId)) {
      previewCanvas.releasePointerCapture(e.pointerId);
    }
    const x = Math.min(dragStart.x, dragCurrent.x);
    const y = Math.min(dragStart.y, dragCurrent.y);
    const w = Math.abs(dragCurrent.x - dragStart.x);
    const h = Math.abs(dragCurrent.y - dragStart.y);
    dragStart = null;
    dragCurrent = null;

    if (w > 0 && h > 0) {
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

  function triggerDownload(blob: Blob) {
    const ext = blob.type === 'image/jpeg' ? 'jpg' : blob.type.slice(6);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `image-${profile ? 'synthetic' : 'clean'}.${ext}`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function lossless(action: 'scrub' | 'lossless') {
    if (busy || !sourceFile || !metaReport?.supportsLosslessStrip || redactionBoxes.length) return;
    if (action === 'scrub') invalidate();
    startJob({ action, file: sourceFile, profile });
  }

  function handleFileInput(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    if (el.files?.[0]) void load(el.files[0]);
    el.value = '';
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault();
    const file = e.dataTransfer?.files[0];
    if (file) void load(file);
  }

  function handlePaste(e: ClipboardEvent) {
    const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'));
    if (file) {
      e.preventDefault();
      void load(file);
    }
  }

  function formatOrientationLabel(code: number | null): string {
    if (code === null || code < 1 || code > 8) return '';
    return t(`orient${code}`, undefined, NS);
  }

  function buildPrivacyRows(r: ExifPrivacyReport): Array<{ label: string; value: string; critical?: boolean }> {
    const rows: Array<{ label: string; value: string; critical?: boolean }> = [];
    if (r.hasGps) {
      rows.push({
        label: t('rowGpsCoord', undefined, NS),
        value: r.gpsDmsFormatted ? `${r.gpsFormatted}  (${r.gpsDmsFormatted})` : r.gpsFormatted,
        critical: true,
      });
      const tele = [
        r.gpsAltitude ? t('gpsAlt', { v: r.gpsAltitude }, NS) : '',
        r.gpsDirection ? t('gpsDir', { v: r.gpsDirection }, NS) : '',
        r.gpsSpeed ? t('gpsSpd', { v: r.gpsSpeed }, NS) : '',
        r.gpsAccuracy ? t('gpsAcc', { v: r.gpsAccuracy }, NS) : '',
        r.gpsUtcTimestamp,
      ].filter(Boolean);
      if (tele.length > 0) {
        rows.push({
          label: t('rowGpsTelemetry', undefined, NS),
          value: tele.join(' · '),
          critical: true,
        });
      }
    }
    if (r.offsetTimeOriginal) {
      rows.push({
        label: t('rowTimezone', undefined, NS),
        value: `UTC ${r.offsetTimeOriginal}`,
        critical: true,
      });
    }
    const times = [
      r.dateTimeOriginal
        ? `${r.dateTimeOriginal}${r.subSecTimeOriginal ? `.${r.subSecTimeOriginal}` : ''}`
        : '',
      r.dateTimeDigitized && r.dateTimeDigitized !== r.dateTimeOriginal
        ? `Digitized: ${r.dateTimeDigitized}`
        : '',
      r.dateTimeModified && r.dateTimeModified !== r.dateTimeOriginal
        ? `Modified: ${r.dateTimeModified}`
        : '',
    ].filter(Boolean);
    if (times.length > 0) {
      rows.push({ label: t('rowCaptureTime', undefined, NS), value: times.join(' · ') });
    }
    const creators = [r.cameraOwnerName, r.artist, r.copyright].filter(Boolean);
    if (creators.length > 0) {
      rows.push({
        label: t('rowCreator', undefined, NS),
        value: creators.join(' · '),
        critical: true,
      });
    }
    if (r.hostComputer) {
      rows.push({
        label: t('rowHostComputer', undefined, NS),
        value: r.hostComputer,
        critical: true,
      });
    }
    if (r.hasAiMetadata && r.aiMetadataSummary) {
      rows.push({
        label: t('rowAiPrompt', undefined, NS),
        value: r.aiMetadataSummary,
        critical: true,
      });
    }
    const comments = [
      r.imageDescription,
      r.userComment,
      ...r.textNotes,
    ].filter(Boolean);
    if (comments.length > 0) {
      rows.push({ label: t('rowComments', undefined, NS), value: comments.join(' | ') });
    }
    return rows;
  }

  function buildHardwareRows(r: ExifPrivacyReport): Array<{ label: string; value: string }> {
    const rows: Array<{ label: string; value: string }> = [];
    const devParts = [
      [r.make, r.model].filter(Boolean).join(' '),
      r.serialNumber ? t('serialTag', { v: r.serialNumber }, NS) : '',
    ].filter(Boolean);
    if (devParts.length > 0) {
      rows.push({ label: t('rowDevice', undefined, NS), value: devParts.join(' · ') });
    }

    const lensParts = [
      [r.lensMake, r.lensModel].filter(Boolean).join(' '),
      r.lensSerialNumber ? t('serialTag', { v: r.lensSerialNumber }, NS) : '',
    ].filter(Boolean);
    if (lensParts.length > 0) {
      rows.push({ label: t('rowLens', undefined, NS), value: lensParts.join(' · ') });
    }

    const swParts = [
      r.software,
      r.hasMakerNote
        ? t(
            'makerNoteTag',
            { vendor: r.makerNoteVendor, size: formatBytes(r.makerNoteBytes) },
            NS
          )
        : '',
    ].filter(Boolean);
    if (swParts.length > 0) {
      rows.push({ label: t('rowSoftware', undefined, NS), value: swParts.join(' · ') });
    }

    const expParts = [
      r.exposureTime,
      r.fNumber,
      r.iso !== null ? `ISO ${r.iso}` : '',
      r.focalLength
        ? r.focalLength35mm
          ? `${r.focalLength} (${t('eq35mm', { v: r.focalLength35mm }, NS)})`
          : r.focalLength
        : r.focalLength35mm
          ? t('eq35mm', { v: r.focalLength35mm }, NS)
          : '',
      r.exposureBias,
    ].filter(Boolean);
    if (expParts.length > 0) {
      rows.push({ label: t('rowExposure', undefined, NS), value: expParts.join(' · ') });
    }

    const expProgMap: Record<number, string> = {
      1: t('expProg1', undefined, NS),
      2: t('expProg2', undefined, NS),
      3: t('expProg3', undefined, NS),
      4: t('expProg4', undefined, NS),
    };
    const meterMap: Record<number, string> = {
      1: t('meter1', undefined, NS),
      2: t('meter2', undefined, NS),
      3: t('meter3', undefined, NS),
      5: t('meter5', undefined, NS),
    };
    const modeParts = [
      r.exposureProgramCode !== null ? (expProgMap[r.exposureProgramCode] ?? '') : '',
      r.meteringModeCode !== null ? (meterMap[r.meteringModeCode] ?? '') : '',
      r.flashCode !== null
        ? r.flashCode & 1
          ? t('flashFired', undefined, NS)
          : t('flashOff', undefined, NS)
        : '',
      r.whiteBalanceCode !== null
        ? r.whiteBalanceCode === 1
          ? t('wbManual', undefined, NS)
          : t('wbAuto', undefined, NS)
        : '',
    ].filter(Boolean);
    if (modeParts.length > 0) {
      rows.push({ label: t('rowModeDetail', undefined, NS), value: modeParts.join(' · ') });
    }

    const orientText = formatOrientationLabel(r.orientation);
    if (orientText) {
      rows.push({ label: t('rowOrientation', undefined, NS), value: orientText });
    }
    return rows;
  }

  const privacyRows = $derived(metaReport ? buildPrivacyRows(metaReport) : []);
  const hardwareRows = $derived(metaReport ? buildHardwareRows(metaReport) : []);

  const findings = $derived.by(() => {
    const r = metaReport;
    if (!r) return [];
    const found = [];
    if (r.hasGps) found.push(t('location', undefined, NS));
    if (r.hasEmbeddedThumbnail) found.push(t('thumbnail', undefined, NS));
    if (r.serialNumber || r.lensSerialNumber || r.hasMakerNote || r.model || r.make) found.push(t('device', undefined, NS));
    if (r.trailingBytes) found.push(t('trailing', undefined, NS));
    if (r.hasTextChunks || r.hasXmp || r.hasIptc || r.artist || r.cameraOwnerName || r.hostComputer ||
        r.copyright || r.imageDescription || r.userComment) found.push(t('identity', undefined, NS));
    if (r.dateTimeOriginal || r.dateTimeModified || r.dateTimeDigitized) found.push(t('time', undefined, NS));
    if (!found.length && r.hasExif) found.push('EXIF');
    return found;
  });

  const formatOptions = $derived.by(() => {
    const opts: Array<{ value: OutputMimeType; label: string }> = [];
    if (supportsWebpEncode) opts.push({ value: 'image/webp', label: 'WebP' });
    if (supportsAvifEncode) opts.push({ value: 'image/avif', label: 'AVIF' });
    opts.push({ value: 'image/jpeg', label: 'JPEG' });
    opts.push({ value: 'image/png', label: 'PNG' });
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
    if (!sourceFile || !outputBlob) return '';
    const diff = outputBlob.size - sourceFile.size;
    const pct = ((diff / sourceFile.size) * 100).toFixed(1);
    return Number(pct) === 0 ? '' : `${diff > 0 ? '+' : ''}${pct}%`;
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
      <Button variant="secondary" size="sm" onclick={() => void load()}>
        {t('demoSampleBtn', undefined, NS)}
      </Button>
    </div>
    {#if sourceFile && metaReport}
      <span class="is-forensics__summary">{sourceFileName} · {metaReport.format.toUpperCase()} · {formatBytes(sourceFile.size)}</span>
    {/if}
  </div>
  {#if errorMsg}<div role="alert" class="is-error">{errorMsg}</div>{/if}
  {#if metaReport && sourceFile}
    <section class="is-forensics" data-testid="image-privacy-panel">
      <div class="is-forensics__head">
        {#if findings.length}
          <strong class:is-risk={metaReport.hasGps || metaReport.hasEmbeddedThumbnail}>
            {t('detected', { items: findings.join(' · ') }, NS)}
          </strong>
        {:else if metaReport.supportsLosslessStrip}
          <span>{t('metaCleanBadge', undefined, NS)}</span>
        {/if}
        {#if !metaReport.supportsLosslessStrip}<span>{t('partial', undefined, NS)}</span>{/if}
        <button type="button" class="is-details-toggle" aria-expanded={detailsOpen} onclick={() => (detailsOpen = !detailsOpen)}>
          {t('details', undefined, NS)} <span aria-hidden="true">{detailsOpen ? '▴' : '▾'}</span>
        </button>
      </div>
      {#if detailsOpen}
        <div class="screen is-details">
          {#if metaReport.embeddedThumbnail}
            {@const th = metaReport.embeddedThumbnail}
            <div class="is-thumb-leak" data-testid="image-embedded-thumb">
              <img
                class="is-thumb-leak__img"
                use:blobImgSrc={th.bytes}
                alt="EXIF IFD1 Thumbnail"
              />
              <div class="is-thumb-leak__body">
                <strong>
                  {t(
                    'thumbAlertTitle',
                    {
                      dims: th.width && th.height ? `${th.width}×${th.height}` : 'JPEG',
                      size: formatBytes(th.byteLength),
                    },
                    NS
                  )}
                </strong>
              </div>
            </div>
          {/if}

          {#if privacyRows.length > 0}
            <div class="is-fband">
              <h4 class="is-fband__title is-fband__title--warn">{t('secPrivacy', undefined, NS)}</h4>
              <dl class="is-fgrid">
                {#each privacyRows as row (row.label)}
                  <div class="is-frow">
                    <dt>{row.label}</dt>
                    <dd class="mono" data-critical={row.critical ? 'true' : undefined}>{row.value}</dd>
                  </div>
                {/each}
              </dl>
            </div>
          {/if}

          {#if hardwareRows.length > 0}
            <div class="is-fband">
              <h4 class="is-fband__title">{t('secHardware', undefined, NS)}</h4>
              <dl class="is-fgrid is-fgrid--two">
                {#each hardwareRows as row (row.label)}
                  <div class="is-frow">
                    <dt>{row.label}</dt>
                    <dd class="mono">{row.value}</dd>
                  </div>
                {/each}
              </dl>
            </div>
          {/if}

          <div class="is-fband">
            <h4 class="is-fband__title">{t('secContainer', undefined, NS)}</h4>
            <dl class="is-fgrid is-fgrid--two">
              {#if metaReport.width && metaReport.height}
                <div class="is-frow">
                  <dt>{t('rowGeometry', undefined, NS)}</dt>
                  <dd class="mono">
                    {metaReport.width} × {metaReport.height} px · {metaReport.megapixels} · {metaReport.aspectRatio}
                  </dd>
                </div>
              {/if}

              {#if metaReport.compressionProfile || metaReport.colorMode || metaReport.bitDepth}
                <div class="is-frow">
                  <dt>{t('rowEncoding', undefined, NS)}</dt>
                  <dd class="mono">
                    {[
                      metaReport.compressionProfile,
                      metaReport.bitDepth ? `${metaReport.bitDepth}-bit` : '',
                      metaReport.colorMode,
                      metaReport.chromaSubsampling,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </dd>
                </div>
              {/if}

              {#if metaReport.iccProfileName || metaReport.colorSpaceTag || metaReport.dpi}
                <div class="is-frow">
                  <dt>{t('rowColorProfile', undefined, NS)}</dt>
                  <dd class="mono">
                    {[
                      metaReport.iccProfileName,
                      metaReport.colorSpaceTag !== metaReport.iccProfileName
                        ? metaReport.colorSpaceTag
                        : '',
                      metaReport.dpi,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </dd>
                </div>
              {/if}

              <div class="is-frow is-frow--full">
                <dt>{t('rowSha256', undefined, NS)}</dt>
                <dd class="mono is-frow__hash">
                  <span>{metaReport.sha256Hex}</span>
                  <CopyButton text={metaReport.sha256Hex} />
                </dd>
              </div>

              {#if metaReport.segments.length > 0}
                <div class="is-frow is-frow--full">
                  <dt>{t('rowSegments', undefined, NS)}</dt>
                  <dd class="is-seg-chips">
                    {#each metaReport.segments as seg, idx (`${seg.label}:${idx}`)}
                      <span class="is-seg-chip mono" data-sensitive={seg.sensitive ? 'true' : undefined}>
                        <span>{seg.label}</span>
                        <em>{formatBytes(seg.bytes)} · {t(seg.sensitive ? 'segWillStrip' : 'segKept', undefined, NS)}</em>
                      </span>
                    {/each}
                  </dd>
                </div>
              {/if}
            </dl>
          </div>
        </div>
      {/if}
    </section>
    <div class="is-workspace">
      <div class="is-editor">
        <div class="screen is-stage">
          <div class="is-stage__head">
            <span class="is-stage__title" title={t('canvasDrawHint', undefined, NS)}>
              {t('stagePreviewTitle', undefined, NS)}
            </span>
            {#if outputBlob && outputDims}
              <div class="is-stage__stats mono" data-testid="image-output-stats">
                <span>{outputDims.w}×{outputDims.h}</span>
                <span>·</span>
                <span>{formatBytes(outputBlob.size)}{savingsText ? ` (${savingsText})` : ''}</span>
                <span>·</span>
                <span class="is-stage__clean">{t(profile ? 'fictionalVerified' : 'reencoded', undefined, NS)}</span>
              </div>
            {/if}
          </div>

          <div class="is-canvas-wrap">
            {#if busy && !outputBlob}<span aria-live="polite">{t('working', undefined, NS)}</span>{/if}
            <div class="is-canvas-box" hidden={!outputBlob}>
              <canvas
                bind:this={previewCanvas}
                class="is-canvas"
                title={t('canvasDrawHint', undefined, NS)}
                onpointerdown={handleCanvasPointerDown}
                onpointermove={handleCanvasPointerMove}
                onpointerup={handleCanvasPointerUp}
                onpointercancel={() => { dragStart = dragCurrent = null; }}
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
      </div>
      <div class="is-settings">
        <Segmented
          value={profile ? 'replace' : 'strip'}
          ariaLabel={t('privacyMode', undefined, NS)}
          onchange={(v) => setProfile(v === 'replace')}
          options={[
            { value: 'strip', label: t('strip', undefined, NS) },
            { value: 'replace', label: t('replace', undefined, NS) },
          ]}
        />
        {#if profile}
          <div class="is-synthetic" data-testid="image-synthetic-preview">
            <span>{profile.latitude.toFixed(4)}, {profile.longitude.toFixed(4)}</span>
            <span>{profile.time.replace(/^(\d+):(\d+):(\d+)/, '$1-$2-$3')}</span>
            <span>{profile.device} · {profile.author}</span>
            <Button variant="ghost" size="sm" onclick={() => setProfile(true)}>{t('shuffle', undefined, NS)}</Button>
          </div>
        {/if}
        <div class="is-controls">
          <Field label={t('formatLabel', undefined, NS)} forId="pk-is-fmt">
            <Select
              id="pk-is-fmt"
              bind:value={outFormat}
              options={formatOptions}
              onchange={renderProcessedOutput}
            />
          </Field>

          <Field label={t('qualityLabel', undefined, NS)} forId="pk-is-q">
            <Input
              id="pk-is-q"
              type="number"
              bind:value={qualityStr}
              mono
              disabled={outFormat === 'image/png'}
              oninput={renderProcessedOutput}
            />
          </Field>

          <Field label={t('scaleLabel', undefined, NS)} forId="pk-is-scale">
            <Input
              id="pk-is-scale"
              type="number"
              bind:value={scalePctStr}
              mono
              oninput={renderProcessedOutput}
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
              onchange={renderProcessedOutput}
            />
          </div>
        </div>
        <Button variant="primary" disabled={!outputBlob || busy} onclick={() => outputBlob && !busy && triggerDownload(outputBlob)}>
          <Icon name="download" size="xs" />
          {t(metaReport.animated ? 'exportFrame' : 'exportCleanBtn', undefined, NS)}
        </Button>
        {#if metaReport.supportsLosslessStrip && !redactionBoxes.length}
          <div class="is-lossless">
            <Button variant="secondary" size="sm" disabled={busy} onclick={() => lossless('lossless')}>
              {t(profile ? 'losslessSynthetic' : 'losslessStripBtn', undefined, NS)}
            </Button>
            {#if findings.length && !profile}
              <Button variant="ghost" size="sm" disabled={busy} onclick={() => lossless('scrub')}>
                {t('previewLosslessStripBtn', undefined, NS)}
              </Button>
            {/if}
          </div>
        {/if}
      </div>
    </div>
  {:else}
    <button type="button" class="screen is-empty" disabled={busy} onclick={() => fileInputEl?.click()}>
      <Icon name="upload" size="md" />
      {t(busy ? 'working' : 'empty', undefined, NS)}
    </button>
  {/if}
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
    font-size: var(--text-base);
    font-weight: 600;
    color: var(--ink-2);
  }

  .is-workspace {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(20rem, 26rem);
    align-items: start;
    gap: 1.5rem;
  }
  .is-editor, .is-settings, .is-details, .is-synthetic {
    display: grid;
    min-width: 0;
    grid-template-columns: minmax(0, 1fr);
    gap: 1rem;
  }
  .is-synthetic {
    gap: 0.375rem;
    font-family: var(--font-mono);
    font-size: var(--text-base);
    justify-items: start;
  }
  .is-lossless { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .is-error { color: var(--fault); }
  .is-risk { color: var(--amber); }
  .is-empty {
    min-height: 16rem;
    display: flex;
    gap: 0.75rem;
    justify-content: center;
    align-items: center;
    cursor: pointer;
    color: var(--screen-ink);
    font-size: var(--text-md);
  }
  .is-details-toggle {
    border: 0;
    background: transparent;
    color: var(--ink-2);
    padding: 0.375rem 0;
    font-size: var(--text-base);
  }
  .is-details-toggle:hover { color: var(--mint); }
  .is-forensics__head strong { text-wrap: pretty; font-size: var(--text-base); }
  .is-details { padding: 1rem; }
  .is-forensics {
    padding: 0.75rem 0;
    border-block: 1px solid var(--hairline);
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
  }

  .is-forensics__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
  }

  .is-forensics__summary {
    font-size: var(--text-base);
    color: var(--ink-2);
    overflow-wrap: anywhere;
  }

  .is-thumb-leak {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    padding: 0.6875rem 0.875rem;
    border-radius: 0.375rem;
    border: 1px solid var(--fault);
    background: rgb(224 82 82 / 0.08);
  }

  .is-thumb-leak__img {
    width: 6.5rem;
    height: auto;
    border-radius: 0.25rem;
    border: 1px solid var(--screen-line);
    flex-shrink: 0;
  }

  .is-thumb-leak__body {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .is-thumb-leak__body strong {
    font-size: var(--text-base);
    color: var(--fault);
  }

  .is-fband {
    padding-top: 0.75rem;
    border-top: 1px solid var(--screen-line);
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .is-fband__title {
    font-size: var(--text-base);
    font-weight: 700;
    color: var(--screen-ink-2);
    letter-spacing: 0.02em;
  }

  .is-fband__title--warn {
    color: var(--screen-amber);
  }

  .is-fgrid {
    margin: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.4375rem 1.25rem;
  }

  .is-fgrid--two {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .is-frow {
    display: grid;
    grid-template-columns: 9.5rem minmax(0, 1fr);
    align-items: baseline;
    gap: 0.625rem;
  }

  .is-frow--full {
    grid-column: 1 / -1;
  }

  .is-frow dt {
    font-size: var(--text-base);
    color: var(--screen-ink-2);
  }

  .is-frow dd {
    font-size: var(--text-base);
    color: var(--screen-ink);
    word-break: break-all;
  }

  .is-frow dd[data-critical='true'] {
    color: var(--screen-amber);
    font-weight: 600;
  }

  .is-frow__hash {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }

  .is-seg-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
  }

  .is-seg-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0.125rem 0.4375rem;
    border-radius: 0.25rem;
    border: 1px solid var(--screen-line);
    font-size: var(--text-base);
    color: var(--screen-ink);
  }

  .is-seg-chip em {
    font-style: normal;
    color: var(--screen-mint);
  }

  .is-seg-chip[data-sensitive='true'] em {
    color: var(--screen-amber);
  }

  .is-controls {
    display: grid;
    grid-template-columns: minmax(0, 1.3fr) repeat(2, minmax(0, 1fr));
    gap: 0.875rem;
    align-items: end;
  }

  .is-seg-field {
    grid-column: 1 / -1;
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
    font-size: var(--text-base);
    color: var(--screen-ink-2);
  }

  .is-stage__stats {
    flex-wrap: wrap;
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

  .is-canvas-box[hidden] { display: none; }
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

  @media (max-width: 920px) {
    .is-workspace,
    .is-fgrid--two {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  @media (max-width: 560px) {
    .is-controls { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .is-canvas-wrap { min-height: 8rem; padding: 0.25rem; }
    .is-stage__stats { font-size: var(--text-sm); gap: 0.25rem; }
    .is-forensics__head { gap: 0.25rem 0.75rem; }
    .is-forensics__summary { font-size: var(--text-sm); }
    .is-bench { gap: 0.75rem; }
    .is-controls > :global(:first-child) { grid-column: 1 / -1; }
    .is-stage { padding: 0.75rem; }
    .is-frow {
      grid-template-columns: minmax(0, 1fr);
      gap: 0.125rem;
    }
    .is-thumb-leak {
      flex-direction: column;
      align-items: flex-start;
    }
  }
</style>
