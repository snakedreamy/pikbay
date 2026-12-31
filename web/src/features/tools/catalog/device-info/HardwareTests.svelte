<script lang="ts">
  import { onMount } from 'svelte';
  import { Button, Select } from '../../../../ui';
  import { t } from '../../../../lib/i18n/index.svelte';
  import { keyRows, cap, numpad, patterns, paintPattern } from './hardware';
  import { computeRefreshRateFromTimestamps } from './logic';

  let { mode }: { mode: string } = $props();
  const tr = (k: string) => t(k, undefined, 'tool:device-info');
  let error = $state(''),
    keyboard = $state<HTMLButtonElement>(),
    listening = $state(false),
    layout = $state('full');
  let tested = $state<string[]>([]),
    held = $state<string[]>([]),
    latest = $state(''),
    rapid = $state(0),
    between = $state(0);
  const lastPress = new Map<string, number>();
  let pattern = $state('mesh'),
    level = $state(128),
    speed = $state(480),
    running = $state(false);
  let display = $state<HTMLCanvasElement>(),
    w = $state(0),
    h = $state(0),
    full = $state(false),
    rate = $state('');
  let trail = $state<HTMLCanvasElement>(),
    areaWidth = $state(0),
    areaHeight = $state(0);
  type Contact = { x: number; y: number; pressure: number; size: string };
  let contacts = $state<Record<number, Contact>>({}),
    visited = $state<number[]>([]),
    peak = $state(0);
  const cells = 16 * 10;
  let clicks = $state([0, 0, 0, 0, 0]),
    buttons = $state(0),
    wheelX = $state(0),
    wheelY = $state(0),
    doubles = $state(0),
    motionRate = $state(0);
  const events: number[] = [],
    lastClick: number[] = [];
  const buttonBits = [1, 4, 2, 8, 16];
  const mouseButtons = ['leftButton', 'centerButton', 'rightButton', 'backButton', 'forwardButton'];
  type Pad = Pick<Gamepad, 'id' | 'index' | 'axes' | 'buttons'>;
  let pads = $state.raw<Pad[]>([]),
    padId = $state(''),
    zone = $state(10),
    maxRadius = $state<number[]>([]);
  const pad = $derived(pads.find((g) => String(g.index) === padId) ?? pads[0]);
  const axes = $derived(
    pad
      ? Array.from({ length: Math.floor(pad.axes.length / 2) }, (_, i) => ({
          x: pad.axes[i * 2],
          y: pad.axes[i * 2 + 1],
        }))
      : []
  );

  function release() {
    held = [];
    buttons = 0;
    contacts = {};
    listening = false;
    lastPress.clear();
    events.length = 0;
    lastClick.length = 0;
  }
  function reset() {
    release();
    tested = [];
    latest = '';
    rapid = between = 0;
    clicks = [0, 0, 0, 0, 0];
    motionRate = wheelX = wheelY = doubles = peak = 0;
    visited = [];
    maxRadius = [];
    trail?.getContext('2d')?.clearRect(0, 0, areaWidth, areaHeight);
    keyboard?.focus();
    listening = !!keyboard;
  }
  function key(e: KeyboardEvent, down: boolean) {
    if (!listening || e.isComposing || e.key === 'Tab') return;
    if (e.key === 'Escape') {
      keyboard?.blur();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (!e.code || e.code === 'Unidentified') return;
    if (down) {
      if (e.repeat || held.includes(e.code)) return;
      latest = e.code;
      held.push(latest);
      if (!tested.includes(latest)) tested.push(latest);
      const last = lastPress.get(latest);
      between = last === undefined ? 0 : Math.round(e.timeStamp - last);
      if (last !== undefined && between < 50) rapid++;
      lastPress.set(latest, e.timeStamp);
    } else held = held.filter((k) => k !== e.code);
  }
  onMount(() => {
    keyboard?.focus({ preventScroll: true });
    const changed = () => (full = document.fullscreenElement === display);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  });
  async function fullscreen() {
    try {
      if (full) await document.exitFullscreen();
      else await display?.requestFullscreen();
    } catch {
      error = tr('fullError');
    }
  }
  $effect(() => {
    const target = display,
      p = pattern,
      active = running && p === 'motion',
      v = speed,
      shade = level;
    if (!target || !w || !h) return;
    target.width = Math.min(8192, Math.round(w * devicePixelRatio));
    target.height = Math.min(8192, Math.round(h * devicePixelRatio));
    let frame = 0;
    const times: number[] = [];
    function draw(time: number) {
      if (!target) return;
      paintPattern(target, p, shade, active ? (time / 1000) * v : target.width * 0.6);
      if (active) {
        times.push(time);
        if (times.length >= 60) {
          const result = computeRefreshRateFromTimestamps(times);
          if (result) {
            const slow = times.filter((x, i) => i && x - times[i - 1] > result.frameMs * 1.5).length;
            rate = `${result.hz} Hz · ${tr('sampleFrames')} ${result.frameMs} ms · ${tr('longFrames')} ${slow}`;
          }
          times.length = 0;
        }
        frame = requestAnimationFrame(draw);
      }
    }
    draw(0);
    times.length = 0;
    return () => cancelAnimationFrame(frame);
  });
  $effect(() => {
    if (mode !== 'gamepad') return;
    let frame = 0,
      then = 0;
    function update(time: number) {
      if (time - then >= 32) {
        try {
          // 浏览器可以原地更新同一个 Gamepad 对象；每帧用新快照触发界面更新。
          const previous = pad;
          pads = Array.from(navigator.getGamepads())
            .filter((p): p is Gamepad => !!p && p.connected)
            .map(({ id, index, axes, buttons }) => ({
              id,
              index,
              axes: [...axes],
              buttons: buttons.map(({ pressed, touched, value }) => ({ pressed, touched, value })),
            }));
          if (padId !== String(pad?.index ?? '') || previous?.id !== pad?.id) {
            padId = String(pad?.index ?? '');
            maxRadius = [];
          }
          axes.forEach(({ x, y }, i) => {
            maxRadius[i] = Math.max(maxRadius[i] ?? 0, Math.hypot(x, y));
          });
        } catch {
          error = tr('padBlocked');
          return;
        }
        then = time;
      }
      frame = requestAnimationFrame(update);
    }
    frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  });
  $effect(() => {
    // 改变画布尺寸会清空像素，旧网格的覆盖结果不再适用。
    if (!areaWidth || !areaHeight) return;
    visited = [];
    contacts = {};
    buttons = 0;
  });
  function pointer(e: PointerEvent) {
    if (!trail || !areaWidth || !areaHeight) return;
    if (mode === 'touch' ? e.pointerType === 'mouse' : e.pointerType !== 'mouse') return;
    if (mode === 'touch' && e.type === 'pointermove' && !e.buttons) return;
    const ctx = trail.getContext('2d');
    if (!ctx) return;
    const rect = trail.getBoundingClientRect();
    const x = e.clientX - rect.left,
      y = e.clientY - rect.top;
    const last = contacts[e.pointerId];
    if (e.type === 'pointerdown') trail.setPointerCapture(e.pointerId);
    // 组合按键只在第一键按下时触发 pointerdown，后续按键反映在 buttons 位图中。
    const pressed = e.buttons & ~buttons;
    buttons = e.type === 'pointercancel' ? 0 : e.buttons;
    if (mode === 'mouse' && pressed) {
      buttonBits.forEach((bit, i) => {
        if (!(pressed & bit)) return;
        clicks[i]++;
        between = lastClick[i] ? Math.round(e.timeStamp - lastClick[i]) : 0;
        lastClick[i] = e.timeStamp;
      });
    }
    if (
      e.type === 'pointercancel' ||
      e.type === 'pointerup' ||
      (e.type === 'pointerleave' && !e.buttons)
    ) {
      delete contacts[e.pointerId];
      return;
    }
    if (mode === 'mouse' && e.type === 'pointermove') {
      events.push(e.timeStamp);
      while (events.length > 2 && events[0] < e.timeStamp - 500) events.shift();
      const dt = e.timeStamp - events[0];
      if (dt > 60) motionRate = Math.round(((events.length - 1) * 1000) / dt);
    }
    const color = ['#24b59b', '#e99925', '#569cfc', '#ee6571', '#be86ed'][e.pointerId % 5];
    if (mode === 'touch') {
      const col = Math.floor((16 * x) / areaWidth),
        row = Math.floor((10 * y) / areaHeight),
        i = row * 16 + col;
      if (col >= 0 && col < 16 && row >= 0 && row < 10 && !visited.includes(i)) {
        visited.push(i);
        ctx.fillStyle = color + '35';
        ctx.fillRect((col * areaWidth) / 16, (row * areaHeight) / 10, areaWidth / 16, areaHeight / 10);
      }
    }
    if (last) {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = mode === 'touch' ? 4 : 1.5;
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
    contacts[e.pointerId] = {
      x,
      y,
      pressure: e.pressure,
      size: `${e.width.toFixed(1)} × ${e.height.toFixed(1)}`,
    };
    peak = Math.max(peak, Object.keys(contacts).length);
  }
</script>

<svelte:window onblur={release} />
<div class="instrument">
  {#if mode === 'displayTest'}
    <div class="rail">
      <Select
        inline
        value={pattern}
        options={patterns.map((value) => ({ value, label: tr(value) }))}
        ariaLabel={tr('pattern')}
        onchange={(v) => {
          pattern = v;
          running = false;
          rate = '';
        }}
      />
      {#if pattern === 'uniform'}<label
          >{tr('level')} <input type="range" min="0" max="255" bind:value={level} />{level}</label
        >{/if}
      {#if pattern === 'motion'}
        <Button size="sm" onclick={() => (running = !running)}
          >{tr(running ? 'pauseMotion' : 'startMotion')}</Button
        >
        <label
          >{tr('speed')}<input type="range" min="80" max="1920" step="40" bind:value={speed} />{speed} px/s</label
        >
        {#if rate}<span class="tally">{rate}</span>{/if}
      {/if}
      <span class="push"></span>
      <Button
        size="sm"
        onclick={() => {
          pattern = patterns[(patterns.indexOf(pattern) + 1) % patterns.length];
          running = false;
          rate = '';
        }}>{tr('nextPattern')}</Button
      >
      <Button size="sm" icon="maximize-2" title={tr('closeHint')} onclick={fullscreen}
        >{tr('fullscreen')}</Button
      >
    </div>
    <canvas
      class="display"
      bind:this={display}
      bind:clientWidth={w}
      bind:clientHeight={h}
      aria-label={tr(pattern)}
      onpointerup={() => {
        if (full) void fullscreen();
      }}
    ></canvas>
  {:else if mode === 'keyboard'}
    <div class="rail">
      <Select
        inline
        bind:value={layout}
        ariaLabel={tr('keyLayout')}
        options={['full', 'compact'].map((value) => ({ value, label: tr(value) }))}
      />
      <span class="tally">{tr('tested')} {tested.length} · {tr('held')} {held.length}</span>
      <span class="push"></span><Button size="sm" onclick={reset}>{tr('resetTest')}</Button>
    </div>
    {#snippet keycap(code: string)}
      <span
        class="key"
        data-key={code}
        class:down={held.includes(code)}
        class:done={tested.includes(code)}
        title={code}>{cap(code)}</span
      >
    {/snippet}
    <button
      class="well keyboard"
      type="button"
      bind:this={keyboard}
      onfocus={() => (listening = true)}
      onclick={() => {
        listening = true;
        keyboard?.focus();
      }}
      onblur={release}
      onkeydown={(e) => key(e, true)}
      onkeyup={(e) => key(e, false)}
    >
      <span class="status" class:live={listening}
        >{tr(listening ? 'keyboardLive' : 'keyboardStart')}</span
      >
      <span class="layout">
        <span class="main">
          {#each keyRows as row}<span class="keyrow"
              >{#each row as code}{@render keycap(code)}{/each}</span
            >{/each}
        </span>
        {#if layout === 'full'}<span class="numpad"
            >{#each numpad as code}{@render keycap(code)}{/each}</span
          >{/if}
      </span>
    </button>
    <div class="rail tally">
      <span>{latest ? tr('lastKey') + ' · ' + latest : tr('incomplete')}</span>
      {#if held.length}<strong class="mono">{held.join(' + ')}</strong>{/if}
      {#if between}<span>{tr('interval')} {between} ms</span>{/if}
      {#if rapid}<span>{tr('repeatTest')} {rapid}</span>{/if}
    </div>
  {:else if mode === 'mouse' || mode === 'touch'}
    <div class="rail">
      {#if mode === 'mouse'}
        {#each mouseButtons as name, i}<span class="input" class:down={!!(buttons & buttonBits[i])}
            >{tr(name)} {clicks[i] || ''}</span
          >{/each}
      {:else}
        <span>{tr('contacts')} {Object.keys(contacts).length}</span>
        {#if peak}<span>{tr('peak')} {peak}</span>{/if}
        <span>{tr('coverage')} {visited.length} / {cells}</span>
      {/if}
      <span class="push"></span><Button size="sm" onclick={reset}>{tr('resetTest')}</Button>
    </div>
    <canvas
      class="trail well"
      bind:this={trail}
      bind:clientWidth={areaWidth}
      bind:clientHeight={areaHeight}
      width={areaWidth}
      height={areaHeight}
      aria-label={tr(mode === 'mouse' ? 'pointerArea' : 'touchArea')}
      onpointerdown={pointer}
      onpointermove={pointer}
      onpointerup={pointer}
      onpointerleave={pointer}
      onpointercancel={pointer}
      oncontextmenu={(e) => e.preventDefault()}
      onauxclick={(e) => e.preventDefault()}
      ondblclick={() => doubles++}
      onwheel={(e) => {
        if (mode === 'mouse') {
          e.preventDefault();
          wheelX += e.deltaX;
          wheelY += e.deltaY;
        }
      }}
    ></canvas>
    <div class="rail tally">
      {#if mode === 'mouse'}
        {#if motionRate}<span>{tr('eventRate')} {motionRate} Hz</span>{/if}
        {#if doubles}<span>{tr('doubleClicks')} {doubles}</span>{/if}
        {#if between}<span>{tr('interval')} {between} ms</span>{/if}
        {#if wheelX || wheelY}<span>{tr('wheel')} X {Math.round(wheelX)} · Y {Math.round(wheelY)}</span
          >{/if}
      {/if}
      {#each Object.values(contacts) as p}
        <span class="mono"
          >{Math.round(p.x)}, {Math.round(p.y)}
          {mode === 'touch' ? ` · ${p.size} px · ${tr('pressure')} ${p.pressure.toFixed(2)}` : ''}</span
        >
      {/each}
    </div>
  {:else if mode === 'gamepad'}
    {#if pad}
      <div class="rail">
        <Select
          inline
          ariaLabel={tr('padSelect')}
          options={pads.map((g) => ({ value: String(g.index), label: g.id }))}
          value={padId}
          onchange={(v) => {
            padId = v;
            maxRadius = [];
          }}
        />
        <label>{tr('deadZone')} <input type="range" min="0" max="50" bind:value={zone} />{zone}%</label>
        <Button size="sm" onclick={reset}>{tr('resetTest')}</Button>
      </div>
      <div class="rail">
        {#each axes as axis, i}
          <div class="stick">
            <svg viewBox="-110 -110 220 220" aria-label={tr('stick') + ' ' + (i + 1)}>
              <circle r="100" fill="var(--well)" stroke="var(--ink-3)" /><circle
                r={zone}
                fill="var(--amber-soft)"
              />
              <path d="M-100 0H100M0 -100V100" stroke="var(--ink-3)" /><circle
                cx={axis.x * 100}
                cy={axis.y * 100}
                r="7"
                fill="var(--mint)"
              />
            </svg>
            <div class="mono">X {axis.x.toFixed(3)} · Y {axis.y.toFixed(3)}</div>
            <span
              >{tr('drift')}
              {Math.round(100 * Math.hypot(axis.x, axis.y))}% · {tr('stickRange')}
              {Math.round((maxRadius[i] ?? 0) * 100)}%</span
            >
          </div>
        {/each}
      </div>
      <div class="rail" aria-label={tr('padButtons')} role="group">
        {#each pad.buttons as b, i}<span class="input" class:down={b.pressed}
            >B{i} {b.value.toFixed(2)}</span
          >{/each}
      </div>
    {:else if !error}<p class="padWait well">{tr('padWait')}</p>{/if}
  {/if}
  {#if error}<p class="issue" role="alert">{error}</p>{/if}
</div>

<style>
  canvas {
    width: 100%;
    height: clamp(17rem, 48dvh, 36rem);
    display: block;
  }
  .display:fullscreen {
    width: 100vw;
    height: 100dvh;
    cursor: none;
  }
  .trail {
    touch-action: none;
    cursor: crosshair;
    background-color: var(--well);
    background-image:
      linear-gradient(var(--screen-dot) 1px, transparent 1px),
      linear-gradient(90deg, var(--screen-dot) 1px, transparent 1px);
    background-size: 6.25% 10%;
  }
  .keyboard {
    overflow: auto;
    border: none;
    padding: 1.25rem;
    color: var(--ink);
    border-radius: var(--r-key);
  }
  .status {
    display: block;
    text-align: left;
    margin-bottom: 1rem;
    color: var(--ink-2);
  }
  .live {
    color: var(--mint);
  }
  .layout {
    display: flex;
    gap: 1rem;
    min-width: 48rem;
  }
  .main {
    flex: 1;
    display: grid;
    gap: 0.375rem;
  }
  .keyrow {
    display: flex;
    gap: 0.3rem;
  }
  .key,
  .input {
    display: inline-grid;
    place-items: center;
    min-width: 2rem;
    border: 1px solid var(--plate-rim);
    border-radius: var(--r-key);
    background: var(--plate-raised);
    box-shadow: 0 2px 0 var(--plate-side);
    font: var(--text-xs) var(--font-mono);
    padding: 0.5rem;
  }
  .key {
    flex: 1;
    height: clamp(2rem, 4vw, 3.5rem);
    padding: 0.25rem;
  }
  .key[data-key='Space'] {
    flex: 6;
    grid-column: span 5;
  }
  .key[data-key^='Shift'],
  .key[data-key='Enter'],
  .key[data-key='CapsLock'] {
    flex: 2.2;
  }
  .key.done {
    color: var(--mint);
    background: var(--mint-soft);
  }
  .key.down,
  .input.down {
    color: var(--ink-on-amber);
    background: var(--amber);
    transform: translateY(2px);
  }
  .numpad {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    align-self: end;
    gap: 0.375rem;
    width: 20%;
  }
  .key[data-key='NumpadAdd'],
  .key[data-key='NumpadEnter'] {
    grid-row: span 2;
    height: 100%;
  }
  .key[data-key='Numpad0'] {
    grid-column: span 2;
  }
  .stick {
    max-width: 100%;
    text-align: center;
    font-size: var(--text-sm);
    padding: 1rem;
  }
  .stick svg {
    max-width: 13rem;
  }
  .padWait {
    padding: 5rem 1rem;
    text-align: center;
    color: var(--ink-2);
  }
</style>
