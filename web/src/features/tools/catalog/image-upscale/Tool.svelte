<script lang="ts">
  import { rasterType } from '../../../../lib/raster-type';
  import { onDestroy, onMount } from 'svelte';
  import { formatBytes, t, type InterpolationParams } from '../../../../lib/i18n/index.svelte';
  import { Badge, Button, Icon, Segmented, Select } from '../../../../ui';
  import Compare from './Compare.svelte';
  import {
    fits,
    fitsCanvas,
    MAX_BYTES,
    MODES,
    SCALES,
    type Mode,
    type Scale,
  } from './logic';
  import { sampleImage } from './sample';
  import type { Backend } from './gpu';
  import type { Reply, Request } from './worker';

  const PREVIEW_CAP_SIDE = 4096;

  const tr = (key: string, params?: InterpolationParams) => t(key, params, 'tool:image-upscale');
  const engines = $derived(MODES.map((value) => ({ value, label: tr(value) })));
  const scales = SCALES.map((n) => ({ value: String(n), label: `${n}×` }));
  const views = $derived([
    { value: 'fit', label: tr('fit') },
    { value: 'native', label: '1:1' },
  ]);

  let mode = $state<Mode>('art');
  let scale = $state<Scale>(2);
  let format = $state('png');
  let view = $state('fit');
  let input: HTMLInputElement;
  let sample = $state<Blob>();
  let source = $state.raw<HTMLCanvasElement | null>(null);
  let output = $state.raw<HTMLCanvasElement | null>(null);
  let fileName = $state('');
  let width = $state(0),
    height = $state(0);
  let exportFile = $state<Blob>();
  let stage = $state<'read' | 'run' | 'encode' | 'idle'>('idle');
  let progress = $state(0);
  let backend = $state<Backend>();
  let streamingMode = $state(false);
  let elapsed = $state(0);
  let error = $state('');
  let dragging = $state(false);
  let generation = 0;
  let worker: Worker | undefined;
  let pending: HTMLCanvasElement | undefined;

  const target = $derived(`${width * scale} × ${height * scale}`);
  const over = $derived(width > 0 && !fits(width, height, scale));
  const needsStreamingPng = $derived(
    width > 0 && fits(width, height, scale) && !fitsCanvas(width, height, scale)
  );
  const formats = $derived(
    (needsStreamingPng || streamingMode ? ['png'] : ['png', 'webp', 'jpeg']).map((value) => ({
      value,
      label: tr(value),
    }))
  );
  const busy = $derived(stage !== 'idle');

  onMount(() => {
    sampleImage()
      .then((blob) => (sample = blob))
      .catch(() => (error = 'sampleError'));
  });
  onDestroy(reset);

  function thumbnail(node: HTMLImageElement, blob: Blob) {
    const url = URL.createObjectURL(blob);
    node.src = url;
    return { destroy: () => URL.revokeObjectURL(url) };
  }

  function cancel() {
    generation++;
    worker?.terminate();
    worker = undefined;
    if (pending) pending.width = 0;
    pending = undefined;
    if (output) output.width = 0;
    output = null;
    exportFile = undefined;
    progress = elapsed = 0;
    backend = undefined;
    error = '';
    streamingMode = false;
    stage = 'idle';
  }

  function reset() {
    cancel();
    if (source) source.width = 0;
    source = null;
    width = height = 0;
    fileName = '';
    view = 'fit';
  }

  function drawing(w: number, h: number) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx || ctx.isContextLost()) throw new Error('Canvas allocation failed');
    return ctx;
  }

  function bestFittingScale(w: number, h: number, desired: Scale): Scale {
    if (fits(w, h, desired)) return desired;
    for (let i = SCALES.length - 1; i >= 0; i--) {
      const candidate = SCALES[i]!;
      if (fits(w, h, candidate)) return candidate;
    }
    return 2;
  }

  async function load(blob: Blob, name: string) {
    reset();
    if (blob.size > MAX_BYTES) {
      error = 'fileLimit';
      return;
    }
    const id = generation;
    stage = 'read';
    let url: string | undefined;
    try {
      const type = rasterType(new Uint8Array(await blob.slice(0, 12).arrayBuffer()));
      if (generation !== id) return;
      if (!type) throw new Error('Unsupported raster');
      const img = new Image();
      url = URL.createObjectURL(blob.slice(0, blob.size, type));
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = reject;
        img.src = url!;
      });
      if (generation !== id) return;
      width = img.naturalWidth;
      height = img.naturalHeight;
      if (!width || !height) throw new Error('Invalid raster');
      if (!fits(width, height, 2)) return;
      if (!fits(width, height, scale)) {
        scale = bestFittingScale(width, height, scale);
      }
      const ctx = drawing(width, height);
      ctx.drawImage(img, 0, 0);
      fileName = name;
      source = ctx.canvas;
    } catch {
      if (generation === id) error = 'invalid';
    } finally {
      if (url) URL.revokeObjectURL(url);
      if (generation === id) stage = 'idle';
    }
  }

  function pick(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const file = el.files?.[0];
    if (file) void load(file, file.name);
    el.value = '';
  }

  function paste(e: ClipboardEvent) {
    const file = Array.from(e.clipboardData?.files ?? []).find((f) =>
      f.type.startsWith('image/')
    );
    if (!file || e.defaultPrevented) return;
    e.preventDefault();
    void load(file, file.name || 'clipboard.png');
  }

  function drop(e: DragEvent) {
    e.preventDefault();
    dragging = false;
    const file = e.dataTransfer?.files[0];
    if (file) void load(file, file.name);
  }

  function invalidate() {
    if (stage !== 'read' && source) cancel();
  }

  async function run() {
    if (!source || busy || over) return;
    cancel();
    const id = generation;
    stage = 'run';
    const fail = () => {
      if (id !== generation) return;
      cancel();
      error = 'failed';
    };
    try {
      let weights: string | undefined;
      if (mode === 'art') weights = (await import('./weights-art')).default;
      else if (mode === 'photo') weights = (await import('./weights-photo')).default;
      if (id !== generation) return;

      const outW = width * scale;
      const outH = height * scale;
      let useStreamPng = !fitsCanvas(width, height, scale);
      let ctx: CanvasRenderingContext2D;
      let previewRatio = 1;

      if (!useStreamPng) {
        try {
          ctx = drawing(outW, outH);
        } catch {
          // Device canvas backing store exhausted; seamlessly fall back to streaming PNG + bounded preview
          useStreamPng = true;
        }
      }

      if (useStreamPng) {
        format = 'png';
        streamingMode = true;
        previewRatio = Math.min(1, PREVIEW_CAP_SIDE / Math.max(outW, outH));
        ctx = drawing(
          Math.max(1, Math.round(outW * previewRatio)),
          Math.max(1, Math.round(outH * previewRatio))
        );
        ctx.imageSmoothingEnabled = mode !== 'pixel';
        ctx.imageSmoothingQuality = 'high';
      }

      pending = ctx!.canvas;
      let scratchTile: HTMLCanvasElement | undefined;
      const data = source.getContext('2d')!.getImageData(0, 0, width, height).data;
      const task = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker = task;
      let written = 0;
      task.onerror = fail;
      task.onmessage = ({ data: msg }: MessageEvent<Reply>) => {
        if (id !== generation) return;
        if (msg.type === 'error') return fail();
        if (msg.type === 'backend') {
          backend = msg.backend;
          return;
        }
        if (msg.type === 'done') {
          if (scratchTile) scratchTile.width = 0;
          worker = pending = undefined;
          elapsed = msg.ms;
          output = ctx!.canvas;
          if (useStreamPng && msg.blob) {
            exportFile = msg.blob;
            stage = 'idle';
          } else {
            void encode();
          }
          return;
        }
        try {
          const { x, y, data: tileBytes, width: w, height: h } = msg.tile;
          if (!useStreamPng) {
            ctx!.putImageData(new ImageData(tileBytes, w, h), x, y);
          } else {
            if (!scratchTile) scratchTile = document.createElement('canvas');
            if (scratchTile.width !== w) scratchTile.width = w;
            if (scratchTile.height !== h) scratchTile.height = h;
            scratchTile.getContext('2d')!.putImageData(new ImageData(tileBytes, w, h), 0, 0);
            ctx!.drawImage(
              scratchTile,
              x * previewRatio,
              y * previewRatio,
              w * previewRatio,
              h * previewRatio
            );
          }
          if (ctx!.isContextLost()) throw new Error('Canvas unavailable');
          written += w * h;
          progress = Math.floor((100 * written) / (outW * outH));
          task.postMessage('next');
        } catch {
          if (scratchTile) scratchTile.width = 0;
          fail();
        }
      };
      task.postMessage(
        {
          src: { width, height, data },
          mode,
          scale,
          weights,
          streamPng: useStreamPng,
        } satisfies Request,
        [data.buffer]
      );
    } catch {
      fail();
    }
  }

  async function encode() {
    if (!output || streamingMode) return;
    const id = ++generation;
    stage = 'encode';
    exportFile = undefined;
    error = '';
    let matte: HTMLCanvasElement | undefined;
    try {
      if (format === 'jpeg') {
        const ctx = drawing(output.width, output.height);
        matte = ctx.canvas;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, matte.width, matte.height);
        ctx.drawImage(output, 0, 0);
      }
      const canvas = matte ?? output;
      const type = `image/${format}`;
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, type, 0.95)
      );
      if (generation !== id) return;
      if (!blob || blob.type !== type) throw new Error('Encoder unavailable');
      exportFile = blob;
    } catch {
      if (generation === id) error = 'exportError';
    } finally {
      if (matte) matte.width = 0;
      if (generation === id) stage = 'idle';
    }
  }

  function download() {
    if (!exportFile) return;
    const ext = streamingMode ? 'png' : format === 'jpeg' ? 'jpg' : format;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(exportFile);
    link.download = `${fileName.replace(/\.[^.]+$/, '')}-${mode}-${scale}x.${ext}`;
    link.click();
    URL.revokeObjectURL(link.href);
  }
</script>

<svelte:window onpaste={paste} />

<div
  class="bench"
  role="group"
  aria-label={tr('name')}
  class:dragging
  ondragover={(e) => {
    e.preventDefault();
    dragging = true;
  }}
  ondragleave={(e) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) dragging = false;
  }}
  ondrop={drop}
>
  <input
    hidden
    bind:this={input}
    type="file"
    accept="image/png,image/jpeg,image/webp"
    onchange={pick}
  />
  <div class="controls">
    <div class="engine">
      <Segmented
        value={mode}
        options={engines}
        ariaLabel={tr('engine')}
        onchange={(v) => {
          invalidate();
          mode = v as Mode;
        }}
      />
    </div>
    <div class="settings">
      <Segmented
        value={String(scale)}
        options={scales}
        ariaLabel={tr('scale')}
        onchange={(v) => {
          invalidate();
          scale = Number(v) as Scale;
          if (width && !fitsCanvas(width, height, scale)) format = 'png';
        }}
      />
      <Select
        inline
        value={needsStreamingPng || streamingMode ? 'png' : format}
        options={formats}
        ariaLabel={tr('format')}
        disabled={busy || needsStreamingPng || streamingMode}
        onchange={(v) => {
          format = v;
          void encode();
        }}
      />
    </div>
  </div>

  {#if source}
    <div class="filebar">
      <span class="name" title={fileName}><Icon name="image" size="sm" /><span>{fileName}</span></span>
      <span class="dimensions mono">{width} × {height} → {target} px</span>
      {#if needsStreamingPng || streamingMode}
        <Badge tone="info">{tr('streamingBadge')}</Badge>
      {/if}
      <Segmented size="sm" bind:value={view} options={views} ariaLabel={tr('zoom')} />
    </div>
  {/if}

  {#if source || busy}
    <div class="footer">
      {#if source}
        <div class="actions">
          <Button size="sm" icon="refresh-cw" onclick={() => input.click()}>{tr('replace')}</Button>
          <Button size="sm" icon="trash-2" variant="ghost" onclick={reset}>{tr('clear')}</Button>
        </div>
      {/if}
      <div class="readout" role="status">
        {#if busy || output}<span class="lamp" data-color={busy ? 'amber' : 'mint'}></span>{/if}
        {#if backend}
          <span class="mono" title={backend.renderer}>{backend.reason ? 'Worker CPU' : 'WebGL2 GPU'}</span>
          {#if backend.reason}<span>{tr(backend.reason)}</span>{/if}
        {/if}
        {#if stage === 'run'}<span>{tr('processing', { progress })}</span>
        {:else if stage === 'read'}<span>{tr('reading')}</span>
        {:else if stage === 'encode'}<span>{tr('encoding')}</span>
        {:else if output}<span class="mono">{elapsed} ms</span>{/if}
        {#if exportFile}<span class="mono">{formatBytes(exportFile.size)}</span>{/if}
      </div>
      {#if busy}
        <Button icon="square" onclick={stage === 'read' ? reset : cancel}>{tr('cancel')}</Button>
      {:else if exportFile}
        <Button variant="primary" icon="download" onclick={download}>{tr('download')}</Button>
      {:else if source && !over}
        <Button variant="primary" icon="sparkles" onclick={run}>{tr('start')}</Button>
      {/if}
    </div>
  {/if}

  <div class="screen" class:loaded={source !== null}>
    {#if source}
      <Compare
        {source}
        result={output}
        native={view === 'native'}
        {scale}
        pixel={mode === 'pixel'}
      />
    {:else}
      <div class="empty">
        <div class="drop">
          <Button variant="primary" icon="upload" size="lg" onclick={() => input.click()}>
            {tr('choose')}
          </Button>
          <p>{tr('hint')}</p>
        </div>
        {#if sample}
          <button class="sample" onclick={() => sample && load(sample, 'alpine.jpg')}>
            <img use:thumbnail={sample} alt="" width="200" height="120" />
            <span><Icon name="play" size="xs" />{tr('sample')}</span>
          </button>
        {/if}
      </div>
    {/if}
    {#if dragging}<div class="cover">{tr('drop')}</div>{/if}
  </div>

  {#if error || over}
    <p class="fault" role="alert">
      {over
        ? tr(fits(width, height, 2) ? 'smallerScale' : 'smallerFile', {
            width,
            height,
            scale,
            target,
            maxAllowed: `${bestFittingScale(width, height, scale)}×`,
          })
        : tr(error)}
    </p>
  {/if}


</div>

<style>
  .bench {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 1rem;
  }
  .controls,
  .settings,
  .footer,
  .actions,
  .filebar,
  .name,
  .readout {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.75rem;
  }
  .controls,
  .footer {
    justify-content: space-between;
  }
  .name {
    flex: 1;
    min-width: 5rem;
    flex-wrap: nowrap;
    gap: 0.5rem;
    font-size: var(--text-base);
  }
  .name span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dimensions,
  .readout {
    font-size: var(--text-xs);
    color: var(--ink-2);
  }
  .readout {
    margin-left: auto;
    gap: 0.625rem;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .screen {
    min-height: 17rem;
    display: grid;
    place-items: center;
  }
  .screen.loaded {
    height: clamp(19rem, 48dvh, 36rem);
  }
  .screen::after {
    display: none;
  }
  .empty {
    display: grid;
    grid-template-columns: 1fr 1fr;
    align-items: center;
    justify-items: center;
    width: min(100%, 40rem);
    padding: 2rem 0;
  }
  .drop,
  .sample {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.75rem;
    font-size: var(--text-base);
  }  .sample {
    padding: 0;
    border: none;
    background: none;
    color: var(--screen-mint);
  }
  .sample span {
    display: flex;
    gap: 0.375rem;
    align-items: center;
    font-weight: 600;
  }
  .sample img {
    border-radius: var(--r-key);
    box-shadow: var(--plate-shadow);
    max-width: 100%;
    height: auto;
  }
  .sample:hover span {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .dragging .screen {
    outline: 2px dashed var(--mint);
    outline-offset: -3px;
  }
  .cover {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--screen) 95%, transparent);
    color: var(--screen-mint);
    pointer-events: none;
  }
  .fault {
    color: var(--fault);
    font-size: var(--text-base);
  }
  @media (max-width: 980px) {
    .engine,
    .settings {
      width: 100%;
    }
    .engine :global(.pk-segmented) {
      display: flex;
    }
    .engine :global(button) {
      flex: 1;
      padding-inline: 0.4rem;
    }
    .settings {
      justify-content: space-between;
    }
  }
  @media (max-width: 710px) {
    .engine :global(.pk-segmented) {
      display: grid;
      height: auto;
      grid-template-columns: 1fr 1fr;
    }
    .engine :global(button) {
      min-height: 2.375rem;
      white-space: normal;
      line-height: 1.2;
    }
    .settings :global(.pk-segmented button) {
      min-width: 2.1rem;
      padding-inline: 0.35rem;
    }
    .dimensions,
    .readout {
      width: 100%;
    }
    .dimensions {
      order: 1;
    }
    .readout {
      order: -1;
    }
    .readout:empty {
      display: none;
    }
    .empty {
      grid-template-columns: 1fr;
      gap: 1.875rem;
    }
    .empty .sample img {
      width: 10rem;
    }
    .actions {
      gap: 0.5rem;
    }
    .footer {
      gap: 0.625rem;
    }
  }
</style>
