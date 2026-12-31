<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../../../../lib/i18n/index.svelte';
  import { Button, Checkbox, Select } from '../../../../ui';
  import { angle, calibrate, modes, ticks, units, type Point } from './logic';
  import '../../instruments.css';
  const tr = (key: string) => t(key, undefined, 'tool:screen-ruler');
  const options = (ids: string[]) => ids.map((value) => ({ value, label: tr(value) }));
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
  const origin = 42;
  let root: HTMLDivElement, board: SVGSVGElement;
  let method = $state('card'),
    edge = $state(screen.width < 520 ? 'short' : 'long'),
    ref = $state(50),
    diagonal = $state(24);
  let mode = $state('horizontal'),
    unit = $state<keyof typeof units>('mm'),
    locked = $state(false),
    light = $state(false),
    full = $state(false);
  let px = $state(0),
    k = $state(0),
    w = $state(0),
    h = $state(0),
    error = $state(''),
    magnify = $state(false);
  let a = $state({ x: 60, y: 90 }),
    b = $state({ x: 205, y: 190 }),
    c = $state({ x: 220, y: 90 }),
    active = $state(1);
  let drag: number | undefined,
    signature = '';
  const length = $derived(method === 'card' ? (edge === 'long' ? 85.6 : 53.98) : ref);
  const barMax = $derived(Math.max(30, w - 44));
  let screenPixels = $state(Math.hypot(screen.width, screen.height));
  let density = $state(window.devicePixelRatio);
  const estimate = $derived(
    diagonal >= 1 && diagonal <= 200 ? calibrate(screenPixels, diagonal * 25.4) : 0
  );
  const value = $derived(
    method === 'diagonal' ? estimate : length >= 1 && length <= 500 ? calibrate(px, length) : 0
  );
  const marksX = $derived(ticks(w - origin - 8, k, unit)),
    marksY = $derived(ticks(h - origin - 8, k, unit));
  const dx = $derived(Math.abs(b.x - a.x)),
    dy = $derived(Math.abs(b.y - a.y));
  const format = (pixels: number) =>
    (pixels / (k * units[unit])).toFixed(unit === 'mm' ? 1 : unit === 'cm' ? 2 : 3);
  const angleValue = $derived(angle(a, b, c));
  const vertical = $derived(mode === 'vertical');
  const points = $derived(mode === 'angle' ? [a, b, c] : mode === 'corner' ? [b] : [a, b]);
  const readout = $derived.by(() => {
    if (!k) return '';
    if (mode === 'angle') return angleValue === null ? tr('invalid') : `${angleValue.toFixed(1)}°`;
    if (mode === 'rectangle' || mode === 'corner') return `${format(dx)} × ${format(dy)} ${unit}`;
    return `${format(vertical ? dy : mode === 'horizontal' ? dx : Math.hypot(dx, dy))} ${unit}`;
  });
  function fitReference() {
    px = clamp(Math.round((((length || 1) * 96) / 25.4) * 10) / 10, 20, barMax);
  }
  function signatureNow() {
    return [
      window.devicePixelRatio,
      window.visualViewport?.scale ?? 1,
      screen.width,
      screen.height,
      screen.orientation?.angle,
    ].join(':');
  }
  function check() {
    screenPixels = Math.hypot(screen.width, screen.height);
    density = window.devicePixelRatio;
    if (k && signature !== signatureNow()) {
      drag = undefined;
      k = 0;
      locked = false;
      error = tr('changed');
      fitReference();
    }
  }
  onMount(() => {
    fitReference();
    const resized = () => {
      full = document.fullscreenElement === root;
      check();
    };
    const viewport = window.visualViewport;
    document.addEventListener('fullscreenchange', resized);
    viewport?.addEventListener('resize', check);
    return () => {
      document.removeEventListener('fullscreenchange', resized);
      viewport?.removeEventListener('resize', check);
    };
  });
  $effect(() => {
    const media = matchMedia(`(resolution: ${density}dppx)`);
    media.addEventListener('change', check);
    return () => media.removeEventListener('change', check);
  });
  $effect(() => {
    if (!w || !h) return;
    if (!k) {
      if (px > barMax || px <= 0) fitReference();
      return;
    }
    for (const p of [a, b, c]) {
      const x = clamp(p.x, origin, w - 8),
        y = clamp(p.y, origin, h - 8);
      if (x !== p.x) p.x = x;
      if (y !== p.y) p.y = y;
    }
  });
  function reset(next = mode) {
    mode = next;
    locked = false;
    drag = undefined;
    active = next === 'corner' ? 0 : 1;
    const x = origin + (w - origin) * 0.45,
      y = origin + (h - origin) * 0.5;
    a =
      next === 'corner'
        ? { x: origin, y: origin }
        : next === 'angle'
          ? { x, y }
          : { x: origin + 16, y: origin + 30 };
    b = { x: w * 0.78, y: next === 'angle' ? y : h * 0.67 };
    c = { x: x + 30, y: origin + 24 };
  }
  function confirm() {
    if (!value) return;
    k = value;
    error = '';
    signature = signatureNow();
    reset();
  }
  async function toggleFull() {
    try {
      if (full) await document.exitFullscreen();
      else await root.requestFullscreen();
    } catch {
      error = tr('unavailable');
    }
  }
  function move(point: Point, x: number, y: number) {
    if (locked) return;
    if (!vertical) point.x = clamp(x, origin, w - 8);
    if (mode !== 'horizontal') point.y = clamp(y, origin, h - 8);
  }
  function place(e: PointerEvent) {
    if (locked || (!k && method === 'diagonal')) return;
    const rect = board.getBoundingClientRect(),
      x = e.clientX - rect.left,
      y = e.clientY - rect.top;
    if (e.type === 'pointerdown') {
      if (drag !== undefined || e.button !== 0) return;
      board.setPointerCapture(e.pointerId);
      drag = e.pointerId;
      const distances = points.map((p) =>
        Math.hypot(vertical ? 0 : p.x - x, mode === 'horizontal' ? 0 : p.y - y)
      );
      active = distances.indexOf(Math.min(...distances));
    }
    if (drag !== e.pointerId) return;
    if (!k) px = clamp(x - 22, 20, barMax);
    else move(points[active], x, y);
  }
  function nudge(e: KeyboardEvent, index: number) {
    if (!e.key.startsWith('Arrow')) return;
    e.preventDefault();
    active = index;
    const p = points[index],
      step = e.shiftKey ? 10 : 1;
    move(
      p,
      p.x + step * (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')),
      p.y + step * (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp'))
    );
  }
</script>

<svelte:window onresize={check} onfocus={check} />
<div class="instrument ruler" bind:this={root} class:light class:full>
  <div class="rail">
    {#if !k}
      <Select
        inline
        ariaLabel={tr('method')}
        options={options(['card', 'reference', 'diagonal'])}
        value={method}
        onchange={(v) => {
          method = v;
          fitReference();
        }}
      />
      {#if method === 'card'}
        <Select
          inline
          ariaLabel={tr('edge')}
          options={options(['long', 'short'])}
          value={edge}
          onchange={(v) => {
            edge = v;
            fitReference();
          }}
        />
      {:else if method === 'reference'}
        <label
          >{tr('length')}<input
            type="number"
            min="1"
            max="500"
            step="0.1"
            bind:value={ref}
            onchange={fitReference}
          /> mm</label
        >
      {:else}
        <label
          >{tr('screen')}<input type="number" min="1" max="200" step="0.1" bind:value={diagonal} /> in</label
        >
      {/if}
      <Button
        variant="primary"
        size="sm"
        disabled={!value || (px > barMax && method !== 'diagonal')}
        onclick={confirm}>{tr('confirm')}</Button
      >
    {:else}
      <Select inline ariaLabel={tr('mode')} value={mode} options={options(modes)} onchange={reset} />
      <Select
        inline
        ariaLabel={tr('unit')}
        bind:value={unit}
        options={Object.keys(units).map((v) => ({ value: v, label: v }))}
      />
      <output class="mono">{readout}</output>
      <Button size="sm" icon={locked ? 'lock' : 'lock-keyhole'} onclick={() => (locked = !locked)}
        >{tr(locked ? 'unlock' : 'lock')}</Button
      >
      <Button size="sm" onclick={() => reset()}>{tr('reset')}</Button>
    {/if}
    <span class="push"></span>
    <Button size="sm" variant="ghost" onclick={() => (light = !light)}
      >{tr(light ? 'black' : 'white')}</Button
    >
    <Button size="sm" icon="maximize-2" onclick={toggleFull}>{tr(full ? 'exit' : 'expand')}</Button>
  </div>
  {#if error}<p role="alert" class="issue">{error}</p>{/if}
  <div class="surface" bind:clientWidth={w} bind:clientHeight={h}>
    <svg
      bind:this={board}
      width="100%"
      height="100%"
      role="img"
      aria-label={k ? readout : tr('calibrate')}
      onpointerdown={place}
      onpointermove={place}
      onpointerup={() => (drag = undefined)}
      onpointercancel={() => (drag = undefined)}
    >
      {#if !k}
        {@const len = method === 'diagonal' ? Math.min(barMax, estimate * 50) : px}
        {@const y = h / 2}
        <path
          d={`M22 ${y - 62}v124 M${22 + len} ${y - 62}v124 M22 ${y}h${len}`}
          stroke="var(--signal)"
          stroke-width="2"
        />
        <rect
          x="22"
          y={y - 53}
          width={len}
          height="106"
          rx="5"
          fill="var(--signal)"
          fill-opacity=".07"
        />
        {#each Array(11) as _, i}<line
            x1={22 + (len * i) / 10}
            y1={y - 6}
            x2={22 + (len * i) / 10}
            y2={y + 6}
            stroke="var(--signal)"
          />{/each}
        <text x="22" y={y - 87}
          >{method === 'diagonal'
            ? (estimate ? len / estimate : 0).toFixed(2)
            : Number(length || 0).toFixed(2)} mm</text
        >
        <text x="22" y={y + 91} class="minor">{Math.round(len * 10) / 10} px</text>
        {#if method !== 'diagonal'}<circle cx={22 + len} cy={y} r="9" fill="var(--signal)" />{/if}
      {:else}
        <g stroke="currentColor" stroke-opacity=".88">
          {#each marksX as mark}
            <line x1={origin + mark.offset} x2={origin + mark.offset} y1="0" y2={mark.height} />
            {#if mark.label}<text x={origin + mark.offset} y="36" text-anchor="middle">{mark.label}</text
              >{/if}
          {/each}
          {#each marksY as mark}
            <line y1={origin + mark.offset} y2={origin + mark.offset} x1="0" x2={mark.height} />
            {#if mark.label}<text
                transform={`translate(36 ${origin + mark.offset}) rotate(-90)`}
                text-anchor="middle">{mark.label}</text
              >{/if}
          {/each}
        </g>
        <text x="8" y="22">{unit}</text>
        <g stroke="var(--signal)" stroke-width="1.5" fill="var(--signal)" fill-opacity=".06">
          {#if mode === 'horizontal'}
            <rect x={Math.min(a.x, b.x)} y="0" width={dx} height={h} />
          {:else if vertical}
            <rect x="0" y={Math.min(a.y, b.y)} width={w} height={dy} />
          {:else if mode === 'corner' || mode === 'rectangle'}
            <rect x={Math.min(a.x, b.x)} y={Math.min(a.y, b.y)} width={dx} height={dy} />
          {:else}
            <line x1={a.x} x2={b.x} y1={a.y} y2={b.y} />
            {#if mode === 'diameter'}<circle
                cx={(a.x + b.x) / 2}
                cy={(a.y + b.y) / 2}
                r={Math.hypot(dx, dy) / 2}
              />{/if}
            {#if mode === 'angle'}
              <line x1={a.x} x2={c.x} y1={a.y} y2={c.y} />
              {#each Array(36) as _, i}<line
                  transform={`translate(${a.x} ${a.y}) rotate(${i * 10})`}
                  x1={i % 9 ? 54 : 48}
                  x2="60"
                />{/each}
            {/if}
          {/if}
        </g>
        {#each points as p, i}
          <circle
            cx={vertical ? w / 2 : p.x}
            cy={mode === 'horizontal' ? h / 2 : p.y}
            r="8"
            fill={i === active ? 'var(--cursor)' : 'var(--signal)'}
            stroke="currentColor"
          />
        {/each}
        {#if magnify && points[active] && mode !== 'angle'}
          {@const coord = (vertical ? points[active].y : points[active].x) - origin}
          {@const minor = unit === 'in' ? (k * 25.4) / 16 : k}
          <g transform={`translate(${w / 2} ${h - 62})`}>
            <rect
              x="-110"
              y="-32"
              width="220"
              height="72"
              rx="7"
              fill="var(--surface)"
              stroke="currentColor"
            />
            {#each Array.from({ length: 2 * Math.ceil(27 / minor) + 1 }, (_, i) => Math.floor(coord / minor) - Math.ceil(27 / minor) + i) as tick}
              {@const x = (tick * minor - coord) * 4}
              {#if tick >= 0 && Math.abs(x) < 108}<path
                  d={`M${x} -26v${tick % (unit === 'in' ? 16 : 10) === 0 ? 23 : 12}`}
                  stroke="currentColor"
                />{/if}
            {/each}
            <path d="M0 -31v37" stroke="var(--cursor)" stroke-width="2" />
            <text text-anchor="middle" y="24">{format(coord)} {unit} · 4×</text>
          </g>
        {/if}
      {/if}
    </svg>
  </div>
  {#if !k}
    {#if method !== 'diagonal'}
      <div class="rail calibrate">
        <span>{tr(method === 'card' ? 'align' : 'match')}</span>
        <Button size="sm" title={tr('decrease')} onclick={() => (px = Math.max(20, px - 0.1))}>−</Button>
        <input
          class="stretch"
          aria-label={tr('calibrate')}
          type="range"
          min="20"
          max={barMax}
          step="0.1"
          bind:value={px}
        />
        <Button size="sm" title={tr('increase')} onclick={() => (px = Math.min(barMax, px + 0.1))}
          >+</Button
        >
      </div>
    {:else}<span class="tally">{tr('estimate')}</span>{/if}
    {#if !value}<p class="issue">{tr('invalid')}</p>{/if}
  {:else}
    <div class="rail">
      {#each points as _, i}
        <button
          type="button"
          class="toolpick"
          disabled={locked}
          aria-pressed={active === i}
          onkeydown={(e) => nudge(e, i)}
          onclick={() => (active = i)}
          >{tr('handle')} {mode === 'corner' ? 'B' : String.fromCharCode(65 + i)}</button
        >
      {/each}
      {#if mode !== 'angle'}<Checkbox bind:checked={magnify} label={tr('fine')} />{/if}
      <span class="push tally" title={tr('recheck')}
        >{tr(method === 'diagonal' ? 'estimate' : 'calibrated')} · {k.toFixed(3)} px/mm</span
      >
      <Button
        size="sm"
        onclick={() => {
          k = 0;
          locked = false;
        }}>{tr('calibrate')}</Button
      >
    </div>
  {/if}
</div>

<style>
  .ruler {
    --surface: #101419;
    --signal: #6fe3c4;
    --cursor: #f5ac3a;
    --mark: #f0ebe0;
  }
  .ruler.light {
    --surface: #f6f6ee;
    --signal: #08705e;
    --cursor: #bb6000;
    --mark: #252726;
  }
  .surface {
    background: var(--surface);
    color: var(--mark);
    height: clamp(17rem, 46vh, 36rem);
    overflow: hidden;
    border-radius: var(--r-key);
  }
  svg {
    display: block;
    touch-action: none;
    user-select: none;
    cursor: crosshair;
  }
  text {
    fill: currentColor;
    stroke: none;
    font: var(--text-md) var(--font-mono);
  }
  g text,
  .minor {
    font-size: var(--text-xs);
  }
  output {
    color: var(--mint);
    font-size: var(--text-lg);
  }
  .full {
    height: 100dvh;
    grid-template-rows: auto minmax(0, 1fr) auto;
    overflow: auto;
    padding: 1rem;
    background: var(--plate);
  }
  .full .surface {
    height: 100%;
  }
  @media (max-width: 600px) {
    .calibrate span {
      width: 100%;
    }
    .full {
      padding: 0.5rem;
    }
  }
</style>
