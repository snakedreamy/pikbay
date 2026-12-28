<script lang="ts">
  import { cssVars } from '../../../../lib/actions/cssVars';
  import { t } from '../../../../lib/i18n/index.svelte';
  import { Icon } from '../../../../ui';
  import type { Scale } from './logic';

  const NS = 'tool:image-upscale';
  let { source, result, native, scale, pixel }: {
    source: HTMLCanvasElement;
    result: HTMLCanvasElement | null;
    native: boolean;
    scale: Scale;
    pixel: boolean;
  } = $props();

  let canvas: HTMLCanvasElement;
  let viewW = $state(0), viewH = $state(0);
  let split = $state(50);
  let panX = $state(0.5), panY = $state(0.5);
  let gesture: { id: number; pan: boolean; x: number; y: number } | undefined;
  const density = window.devicePixelRatio || 1;
  const zoom = $derived(native ? scale / density : Math.min(viewW / source.width, viewH / source.height));
  const fullW = $derived(Math.max(1, Math.round(source.width * zoom)));
  const fullH = $derived(Math.max(1, Math.round(source.height * zoom)));
  const width = $derived(Math.min(fullW, viewW)), height = $derived(Math.min(fullH, viewH));
  const overflowX = $derived(fullW - width), overflowY = $derived(fullH - height);
  const pannable = $derived(overflowX > 0 || overflowY > 0);
  const clamp = (x: number) => Math.max(0, Math.min(1, x));

  // Size the preview canvas strictly to the visible viewport so 1:1 native inspection never allocates a full-frame duplicate.
  $effect(() => {
    if (!width || !height) return;
    const w = Math.round(width * density), h = Math.round(height * density);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    const x = -Math.round(panX * overflowX * density), y = -Math.round(panY * overflowY * density);
    const dw = native ? source.width * scale : w, dh = native ? source.height * scale : h;
    const cut = result ? Math.round(split * w / 100) : w;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'low';
    ctx.drawImage(source, x, y, dw, dh);
    if (result) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(cut, 0, w - cut, h);
      ctx.clip();
      ctx.clearRect(cut, 0, w - cut, h);
      ctx.imageSmoothingEnabled = !pixel;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(result, x, y, dw, dh);
      ctx.restore();
    }
  });

  function pointer(e: PointerEvent & { currentTarget: HTMLDivElement }) {
    const el = e.currentTarget;
    const x = e.clientX - el.getBoundingClientRect().left;
    if (e.type === 'pointerdown') {
      if (!e.isPrimary || e.button !== 0) return;
      el.setPointerCapture(e.pointerId);
      const pan = pannable && Math.abs(x - width * split / 100) > 22;
      gesture = { id: e.pointerId, pan, x: e.clientX + panX * overflowX, y: e.clientY + panY * overflowY };
    }
    if (gesture?.id !== e.pointerId || !el.hasPointerCapture(e.pointerId)) return;
    if (gesture.pan) {
      if (overflowX) panX = clamp((gesture.x - e.clientX) / overflowX);
      if (overflowY) panY = clamp((gesture.y - e.clientY) / overflowY);
    } else split = Math.round(100 * clamp(x / width));
  }

  function keyboard(e: KeyboardEvent) {
    const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
    if (e.key === 'Home') split = 0;
    else if (e.key === 'End') split = 100;
    else if (e.key.startsWith('Arrow')) {
      if (e.shiftKey && pannable) {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') panY = clamp(panY + step / 10);
        else panX = clamp(panX + step / 10);
      } else split = Math.round(clamp((split + step * 2) / 100) * 100);
    } else return;
    e.preventDefault();
  }
</script>

<div class="proof" bind:clientWidth={viewW} bind:clientHeight={viewH}>
  <div class="stage" use:cssVars={{ w: `${width}px`, h: `${height}px`, split: `${split}%` }}>
    <canvas bind:this={canvas} aria-label={t('preview', undefined, NS)}></canvas>
    {#if result}
      <div
        class="slider" class:pannable role="slider" tabindex="0"
        aria-label={t('compare', undefined, NS)} aria-valuemin="0" aria-valuemax="100" aria-valuenow={split}
        aria-valuetext={t('percentBefore', { value: split }, NS)} title={pannable ? t('pan', undefined, NS) : undefined}
        onpointerdown={pointer} onpointermove={pointer} onkeydown={keyboard}
      >
        <span class="handle"><Icon name="arrow-right-left" size="sm" /></span>
      </div>
    {/if}
  </div>
  {#if result}
    <span class="tag before">{t('before', undefined, NS)}</span>
    <span class="tag after">{t('after', undefined, NS)}</span>
  {/if}
</div>

<style>
  .proof {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
  }
  .stage {
    position: relative;
    width: var(--w);
    height: var(--h);
    background: repeating-conic-gradient(var(--screen-line) 0 25%, transparent 0 50%) 0 0 / 18px 18px;
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
  .slider {
    position: absolute;
    inset: 0;
    cursor: ew-resize;
    touch-action: none;
    user-select: none;
    outline-offset: -3px;
  }
  .slider.pannable { cursor: grab; }
  .slider.pannable:active { cursor: grabbing; }
  .handle {
    position: absolute;
    left: var(--split);
    transform: translateX(-50%);
    width: 2.75rem;
    height: 100%;
    display: grid;
    place-items: center;
    cursor: ew-resize;
  }
  .handle::before {
    content: '';
    position: absolute;
    width: 2px;
    height: 100%;
    background: #fff;
    box-shadow: 0 0 3px #000b;
  }
  .handle :global(svg) {
    position: relative;
    box-sizing: content-box;
    padding: 0.5rem;
    background: var(--amber);
    color: var(--ink-on-amber);
    border-radius: 50%;
    box-shadow: 0 1px 5px #0008;
  }
  .tag {
    position: absolute;
    top: 0.75rem;
    padding: 0.2rem 0.55rem;
    background: #101417dd;
    color: #fff;
    border-radius: 0.3rem;
    pointer-events: none;
    font-size: var(--text-xs);
    font-weight: 600;
  }
  .before { left: 0.75rem; }
  .after { right: 0.75rem; }
</style>
