<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { t } from '../../../../lib/i18n/index.svelte';
  import { cssVars } from '../../../../lib/actions/cssVars';
  import { rasterType } from '../../../../lib/raster-type';
  import { Button, Checkbox, Icon, Select } from '../../../../ui';
  import {
    arrange,
    bounds,
    copyScene,
    cropBounds,
    cropLayer,
    emptyScene,
    extent,
    footprint,
    intersection,
    isMask,
    requiresReview,
    layouts,
    MAX_IMAGES,
    MAX_LAYERS,
    MAX_PIXELS,
    newLayer,
    tools,
    withinLimits,
    type Box,
    type Layer,
    type Point,
    type Scene,
    type Tool,
  } from './scene';
  import { render, stitch, type Sources } from './render';
  import '../../instruments.css';

  const tr = (key: string) => t(key, undefined, 'tool:image-editor');
  const choices = (names: readonly string[]) => names.map((value) => ({ value, label: tr(value) }));
  const sources: Sources = new Map();
  const undo: Scene[] = [],
    redo: Scene[] = [];
  let scene = $state.raw(emptyScene()),
    id = $state(0),
    next = 0,
    generation = 0;
  let hasUndo = $state(false),
    hasRedo = $state(false);
  let tool = $state<Tool>('move'),
    panel = $state('layout'),
    layout = $state('vertical'),
    align = $state('center');
  let gap = $state(0),
    columns = $state(2),
    ratio = $state('manual'),
    snap = $state(true),
    keep = $state(true);
  let color = $state('#ed5945'),
    size = $state(4),
    words = $state(''),
    crop = $state<Box>();
  let format = $state('png'),
    quality = $state(94),
    zoom = $state('fit'),
    outputScale = $state('1');
  let issue = $state(''),
    notice = $state(''),
    busy = $state(false);
  let picker: HTMLInputElement;
  let canvas = $state<HTMLCanvasElement>()!;
  let space = $state(0),
    filters = $state(true);
  type Drag = {
    origin: Point;
    before: Scene;
    layer: Layer;
    style?: Layer | null;
    resize: boolean;
    moving: boolean;
    moved: boolean;
    points: Point[];
    pointer: number;
  };
  let drag = $state.raw<Drag>();
  const current = $derived(scene.layers.find((l) => l.id === id));
  const count = $derived(scene.layers.filter((l) => l.source).length);
  const dim = $derived(extent(scene));
  const screenRatio = $derived(
    zoom === 'fit' ? Math.min(Math.max(1, space - 32) / dim.w, 520 / dim.h, 1) : +zoom
  );
  const scale = $derived(Math.max(0.0001, screenRatio));
  const picked = $derived(tool === 'crop' ? crop : current);
  const selection = $derived(tool === 'crop' ? crop : current && footprint(current));
  // 选中不同类型的图层会改变工具栏高度。松手前保持原工具栏，避免画布位移被误判为拖动。
  const controlStyle: Layer | null = $derived(
    drag?.moving ? (drag.style ?? null) : tool === 'move' && current && !current.source ? current : null
  );
  const activeTool = $derived(controlStyle?.kind ?? tool);
  const textTool = $derived(activeTool === 'text' || activeTool === 'bubble');
  const masking = $derived(isMask({ kind: activeTool }));
  const controls = ['layout', 'position', 'adjust', 'frames', 'watermark', 'export'];
  const effects = ['brightness', 'contrast', 'saturation'] as const;

  function sync() {
    hasUndo = undo.length > 0;
    hasRedo = redo.length > 0;
    const used = new Set([...undo, scene, ...redo].flatMap((s) => s.layers.map((l) => l.id)));
    for (const [key, image] of sources)
      if (!used.has(key)) {
        image.close();
        sources.delete(key);
      }
  }
  function reset() {
    generation++;
    drag = undefined;
    undo.length = redo.length = 0;
    scene = emptyScene();
    sync();
    id = 0;
    busy = false;
    issue = notice = words = '';
    tool = 'move';
    crop = undefined;
    zoom = 'fit';
    panel = 'layout';
  }
  onDestroy(reset);
  function record(previous: Scene) {
    if (previous === scene) return;
    scene.checkMasks = requiresReview(previous, scene);
    undo.push(previous);
    if (undo.length > 32) undo.shift();
    redo.length = 0;
    sync();
  }
  function restore(back: boolean) {
    if (busy || drag) return;
    const restored = (back ? undo : redo).pop();
    if (!restored) return;
    (back ? redo : undo).push(scene);
    scene = restored;
    id = 0;
    crop = undefined;
    tool = 'move';
    drag = undefined;
    notice = issue = '';
    sync();
  }
  function change(fn: (s: Scene) => void) {
    if (busy) return;
    issue = notice = '';
    const updated = copyScene(scene);
    try {
      fn(updated);
    } catch {
      issue = tr('limit');
      return;
    }
    const { w, h } = extent(updated);
    if (!withinLimits(w, h)) {
      issue = tr('limit');
      return;
    }
    if (updated.layers.length > MAX_LAYERS) {
      issue = tr('sizeLimit');
      return;
    }
    const before = scene;
    scene = updated;
    record(before);
  }
  function patch(props: Partial<Layer>) {
    if (!current) return;
    change((s) =>
      Object.assign(
        s.layers.find((l) => l.id === id)!,
        props
      )
    );
  }
  function props(values: Partial<Scene>) {
    change((s) => Object.assign(s, values));
  }
  function remove() {
    if (!current) return;
    const photo = !!current.source;
    change((s) => {
      s.layers = s.layers.filter((l) => l.id !== id);
      if (photo && layout !== 'free') layoutScene(s);
    });
    id = 0;
    tool = 'move';
  }
  function canReorder(direction: number) {
    if (!current) return false;
    const other = scene.layers[scene.layers.indexOf(current) + direction];
    return (
      !!other &&
      !!other.source === !!current.source &&
      (other.kind === 'solid') === (current.kind === 'solid')
    );
  }
  function reorder(direction: number) {
    if (!canReorder(direction)) return;
    change((s) => {
      const from = s.layers.findIndex((l) => l.id === id),
        to = from + direction;
      [s.layers[from], s.layers[to]] = [s.layers[to], s.layers[from]];
      if (s.layers[to].source && layout !== 'free') layoutScene(s);
    });
  }
  function layoutScene(s: Scene) {
    if (
      !Number.isInteger(columns) ||
      columns < 1 ||
      columns > MAX_IMAGES ||
      !Number.isInteger(gap) ||
      gap < 0 ||
      gap > 2048
    ) {
      throw Error('limit');
    }
    if (layout === 'smart' && stitch(s, sources)) notice = tr('noMatch');
    arrange(s, layout, layout === 'smart' ? 0 : gap, columns, align);
    if (s.layers.some((l) => !l.source)) notice = tr('newLayout');
  }
  /** 全批次解码成功后再切换场景，撤销记录只引用已解码的源图。 */
  async function load(files: File[]) {
    if (!files.length || busy || drag) return;
    const token = ++generation;
    busy = true;
    issue = notice = '';
    let pixels = [...sources.values()].reduce((sum, img) => sum + img.width * img.height, 0);
    const added: Layer[] = [];
    try {
      if (count + files.length > MAX_IMAGES) throw Error('limit');
      for (const f of files) {
        if (f.size > 128 * 1024 * 1024) throw Error('limit');
        const type = rasterType(new Uint8Array(await f.slice(0, 12).arrayBuffer()));
        if (!type) throw Error('bad');
        const img = await createImageBitmap(f.slice(0, f.size, type));
        if (token !== generation) {
          img.close();
          return;
        }
        pixels += img.width * img.height;
        if (pixels > MAX_PIXELS || !withinLimits(img.width, img.height)) {
          img.close();
          throw Error('limit');
        }
        const src = { x: 0, y: 0, w: img.width, h: img.height };
        const l = newLayer(++next, 'photo', src);
        l.source = src;
        l.label = f.name;
        sources.set(l.id, img);
        added.push(l);
      }
      const before = scene,
        updated = copyScene(scene);
      updated.layers = [
        ...updated.layers.filter((l) => l.source),
        ...added,
        ...updated.layers.filter((l) => !l.source),
      ];
      if (!updated.width) {
        updated.width = added[0].w;
        updated.height = added[0].h;
      }
      choose('move');
      if (layout !== 'free') layoutScene(updated);
      const { w, h } = extent(updated);
      if (!withinLimits(w, h) || updated.layers.length > MAX_LAYERS) throw Error('limit');
      scene = updated;
      record(before);
      id = added[0].id;
      zoom = 'fit';
      panel = files.length > 1 ? 'layout' : 'position';
      await tick();
      filters = 'filter' in canvas.getContext('2d')!;
    } catch (e) {
      if (token === generation) {
        issue = tr(e instanceof Error && e.message === 'limit' ? 'limit' : 'bad');
        sync();
      }
    } finally {
      if (token === generation) busy = false;
    }
  }
  function paste(e: ClipboardEvent) {
    const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (files.length && !e.defaultPrevented) {
      e.preventDefault();
      void load(files);
    }
  }
  function choose(kind: Tool) {
    tool = kind;
    crop = undefined;
    issue = notice = '';
    if (kind !== 'move' && kind !== 'crop') id = 0;
    if (kind === 'crop') {
      panel = 'position';
      crop = { x: 0, y: 0, w: scene.width, h: scene.height };
    }
  }
  function select(l: Layer) {
    id = l.id;
    choose('move');
    panel = 'position';
  }
  function coords(e: PointerEvent) {
    const b = canvas.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - b.left) * dim.w) / b.width - scene.pad),
      y: Math.round(((e.clientY - b.top) * dim.h) / b.height - scene.pad - dim.bar),
    };
  }
  function begin(e: PointerEvent) {
    if (busy || drag || e.button !== 0) return;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(e.pointerId);
    const p = coords(e);
    const before = scene;
    const hit = (layer: Layer) => {
      const l = footprint(layer);
      return (
        p.x >= l.x - 4 / scale &&
        p.x <= l.x + l.w + 4 / scale &&
        p.y >= l.y - 4 / scale &&
        p.y <= l.y + l.h + 4 / scale
      );
    };
    const resizing =
      tool === 'move' &&
      !!selection &&
      Math.hypot((p.x - selection.x - selection.w) * scale, (p.y - selection.y - selection.h) * scale) <
        14;
    if (tool === 'move') {
      const item = resizing ? current : [...scene.layers].reverse().find(hit);
      if (!item) {
        id = 0;
        return;
      }
      drag = {
        style: controlStyle,
        origin: p,
        before,
        layer: item,
        resize: resizing,
        moving: true,
        moved: false,
        points: [],
        pointer: e.pointerId,
      };
      id = item.id;
      return;
    }
    if (scene.layers.length >= MAX_LAYERS && tool !== 'crop') {
      issue = tr('sizeLimit');
      return;
    }
    if (textTool && !words.trim()) {
      issue = tr('words');
      return;
    }
    const layer = newLayer(++next, tool, { ...p, w: 1, h: 1 });
    layer.size = size;
    layer.color = color;
    if (tool === 'step')
      layer.label = String(
        1 + Math.max(0, ...scene.layers.filter((l) => l.kind === 'step').map((l) => Number(l.label)))
      );
    if (textTool) layer.label = words;
    drag = {
      origin: p,
      before,
      layer,
      resize: false,
      moving: false,
      moved: false,
      points: [p],
      pointer: e.pointerId,
    };
    if (tool !== 'crop') id = layer.id;
    move(e);
  }
  function move(e: PointerEvent) {
    if (!drag || drag.pointer !== e.pointerId || !drag.layer) return;
    const p = coords(e),
      { origin: a, before, layer } = drag;
    if (tool === 'crop') {
      crop = cropBounds(scene, ratio, a, p);
      return;
    }
    let b = bounds(a, p);
    const l = { ...layer };
    if (drag.moving) {
      if (p.x === a.x && p.y === a.y && !drag.moved) return;
      drag.moved = true;
      if (drag.resize) {
        const box = footprint(layer);
        const ratio = Math.max(1, box.w + p.x - a.x) / box.w;
        l.w = Math.min(16384, Math.max(1, Math.round(layer.w * ratio)));
        l.h = Math.min(
          16384,
          Math.max(
            1,
            (keep && l.source) || layer.rotation ? Math.round(layer.h * ratio) : layer.h + p.y - a.y
          )
        );
        const resized = footprint(l);
        l.x += box.x - resized.x;
        l.y += box.y - resized.y;
      } else {
        l.x = layer.x + p.x - a.x;
        l.y = layer.y + p.y - a.y;
        if (snap && !e.altKey)
          for (const [key, total, length] of [
            ['x', scene.width, l.w],
            ['y', scene.height, l.h],
          ] as const) {
            for (const stop of [0, (total - length) / 2, total - length])
              if (Math.abs(stop - l[key]) * scale < 5) l[key] = Math.round(stop);
          }
      }
      scene = { ...before, layers: before.layers.map((item) => (item.id === id ? l : item)) };
      return;
    }
    if (tool === 'step') {
      const d = size * 9;
      b = { x: a.x - d / 2, y: a.y - d / 2, w: d, h: d };
    } else if (textTool) {
      b = { ...a, w: Math.max(size * 7, Math.ceil([...words].length * size * 5.2)), h: size * 8 };
    } else if (['pen', 'line', 'arrow', 'both', 'dash'].includes(tool)) {
      if (tool === 'pen' && drag.points.length < 4096) drag.points.push(p);
      const pts = tool === 'pen' ? drag.points : [a, p];
      const xs = pts.map((v) => v.x),
        ys = pts.map((v) => v.y);
      b = {
        x: Math.min(...xs),
        y: Math.min(...ys),
        w: Math.max(1, Math.max(...xs) - Math.min(...xs)),
        h: Math.max(1, Math.max(...ys) - Math.min(...ys)),
      };
      l.points = pts.map((v) => ({ x: (v.x - b.x) / b.w, y: (v.y - b.y) / b.h }));
    }
    if (!b.w || !b.h) return;
    Object.assign(l, b);
    const layers = before.layers.slice();
    const mask = l.kind === 'solid' ? -1 : layers.findIndex((item) => item.kind === 'solid');
    layers.splice(mask < 0 ? layers.length : mask, 0, l);
    scene = { ...before, layers };
    drag.moved = true;
  }
  function finish(e: PointerEvent, cancel = false) {
    if (!drag || drag.pointer !== e.pointerId) return;
    if (!cancel) move(e);
    if (cancel) {
      scene = drag.before;
      crop = undefined;
    } else if (drag.moved) {
      record(drag.before);
      if (drag.moving && current?.source) layout = 'free';
    }
    drag = undefined;
  }
  function key(e: KeyboardEvent) {
    if (busy || (drag && e.key !== 'Escape')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') restore(!e.shiftKey);
    else if (e.key === 'Escape') {
      if (drag) scene = drag.before;
      drag = undefined;
      choose('move');
      id = 0;
    } else if (e.key === 'Backspace' || e.key === 'Delete') remove();
    else if (current && e.key.startsWith('Arrow')) {
      const step = e.shiftKey ? 10 : 1;
      patch({
        x: current.x + (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')) * step,
        y: current.y + (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')) * step,
      });
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }
  function applyCrop(item: boolean) {
    if (!crop) {
      issue = tr('cropFirst');
      return;
    }
    const box = intersection(crop, { x: 0, y: 0, w: scene.width, h: scene.height });
    if (!box) {
      issue = tr('cropFirst');
      return;
    }
    if (item && (!current?.source || current.rotation % 360 || !intersection(current, box))) {
      issue = tr('cropInvalid');
      return;
    }
    change((s) => {
      if (item)
        cropLayer(
          s.layers.find((l) => l.id === id)!,
          box
        );
      else {
        s.width = box.w;
        s.height = box.h;
        for (const l of s.layers) {
          l.x -= box.x;
          l.y -= box.y;
        }
      }
    });
    layout = 'free';
    choose('move');
  }
  function adjustBox(k: keyof Box, value: number) {
    if (!picked || !Number.isFinite(value)) return;
    const box: Box = { x: picked.x, y: picked.y, w: picked.w, h: picked.h };
    box[k] = Math.max(k === 'w' || k === 'h' ? 1 : -16384, Math.min(16384, Math.round(value)));
    if (tool === 'crop') crop = box;
    else {
      if (keep && current?.source) {
        if (k === 'w') box.h = Math.min(16384, Math.max(1, Math.round((box.w * current.h) / current.w)));
        if (k === 'h') box.w = Math.min(16384, Math.max(1, Math.round((box.h * current.w) / current.h)));
      }
      patch(box);
    }
  }
  function rotate() {
    if (!current) return;
    const { w, h } = current;
    if (
      scene.layers.length === 1 &&
      Math.abs(current.x + current.w / 2 - scene.width / 2) < 1 &&
      Math.abs(current.y + current.h / 2 - scene.height / 2) < 1
    ) {
      change((s) => {
        const l = s.layers[0];
        l.rotation = (l.rotation + 90) % 360;
        [s.width, s.height] = [s.height, s.width];
        l.x = (s.width - w) / 2;
        l.y = (s.height - h) / 2;
      });
    } else patch({ rotation: (current.rotation + 90) % 360 });
  }
  function trim(value: number) {
    if (!current?.source) return;
    const { source, h, y } = current;
    const end = source.y + source.h,
      top = Math.min(end - 1, Math.max(0, value));
    const dh = Math.round(((top - source.y) * h) / source.h);
    change((s) => {
      const layer = s.layers.find((l) => l.id === id)!;
      layer.source = { ...source, y: top, h: end - top };
      if (layout === 'free') {
        layer.y = y + dh;
        layer.h = Math.max(1, h - dh);
      } else arrange(s, layout, layout === 'smart' ? 0 : gap, columns, align);
    });
  }
  $effect(() => {
    const state = scene,
      target = canvas,
      ratio = scale;
    if (!target || !state.width) return;
    const frame = requestAnimationFrame(() => {
      try {
        render(
          target,
          state,
          sources,
          Math.min(1, ratio * (window.devicePixelRatio || 1), 2048 / Math.max(dim.w, dim.h))
        );
      } catch {
        issue = tr('failed');
      }
    });
    return () => cancelAnimationFrame(frame);
  });
  async function save(copy = false) {
    if (drag || busy) return;
    if (scene.checkMasks && !confirm(tr('checkMasks'))) return;
    const token = ++generation,
      out = document.createElement('canvas');
    busy = true;
    issue = notice = '';
    const type = copy ? 'png' : format;
    try {
      render(out, scene, sources, +outputScale, type === 'jpeg');
      const result = await new Promise<Blob | null>((done) =>
        out.toBlob(done, `image/${type}`, quality / 100)
      );
      if (token !== generation) return;
      if (!result || result.type !== `image/${type}`) throw Error('failed');
      if (copy) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': result })]);
        if (token === generation) notice = tr('copied');
      } else {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(result);
        link.download = `image-edited.${type === 'jpeg' ? 'jpg' : type}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }
    } catch (e) {
      if (token === generation)
        issue = tr(
          e instanceof Error && e.message === 'limit' ? 'limit' : copy ? 'copyError' : 'failed'
        );
    } finally {
      out.width = 0;
      if (token === generation) busy = false;
    }
  }
</script>

<svelte:window onpaste={paste} />
<div
  class="instrument"
  role="group"
  aria-label={tr('name')}
  ondragover={(e) => e.preventDefault()}
  ondrop={(e) => {
    e.preventDefault();
    void load(Array.from(e.dataTransfer?.files ?? []));
  }}
>
  <input
    type="file"
    hidden
    multiple
    bind:this={picker}
    accept="image/png,image/jpeg,image/webp"
    onchange={() => {
      void load(Array.from(picker.files ?? []));
      picker.value = '';
    }}
  />
  {#if issue}<p class="issue" role="alert">{issue}</p>{/if}
  {#if notice}<p role="status">{notice}</p>{/if}
  {#if !scene.width}
    <div class="screen empty">
      <Icon name="image" size="lg" />
      <Button variant="primary" icon="upload" disabled={busy} onclick={() => picker.click()}
        >{busy ? tr('busy') : tr('choose')}</Button
      >
      <span class="tally">{tr('drop')}</span>
      {#if hasRedo}<Button onclick={() => restore(false)}>{tr('redo')}</Button>{/if}
    </div>
  {:else}
    <div class="rail">
      <Button size="sm" icon="plus" disabled={busy} onclick={() => picker.click()}>{tr('add')}</Button>
      <Button size="sm" disabled={!hasUndo || busy} onclick={() => restore(true)}>{tr('undo')}</Button>
      <Button size="sm" disabled={!hasRedo || busy} onclick={() => restore(false)}>{tr('redo')}</Button>
      <Button
        size="sm"
        variant="ghost"
        onclick={() => {
          if (confirm(tr('clearConfirm'))) reset();
        }}>{tr('reset')}</Button
      >
      <span class="push tally mono">{dim.w} × {dim.h}</span>
      <Select
        inline
        ariaLabel={tr('zoom')}
        bind:value={zoom}
        options={[
          { value: 'fit', label: tr('fit') },
          ...['0.25', '0.5', '1', '2', '4'].map((value) => ({ value, label: `${+value * 100}%` })),
        ]}
      />
      {#if typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function'}<Button
          size="sm"
          disabled={busy}
          onclick={() => save(true)}>{tr('copy')}</Button
        >{/if}
      <Button size="sm" disabled={busy} icon="download" variant="primary" onclick={() => save()}
        >{busy ? tr('busy') : tr('export')}</Button
      >
    </div>
    <div class="rail subrail brushes">
      {#each tools as k}<button
          type="button"
          class="toolpick"
          aria-pressed={tool === k}
          onclick={() => choose(k)}>{tr(k)}</button
        >{/each}
    </div>
    {#if tool === 'crop'}
      <div class="rail">
        <Select
          inline
          ariaLabel={tr('ratio')}
          bind:value={ratio}
          options={['manual', '1:1', '4:3', '3:4', '16:9', '9:16'].map((v) => ({
            value: v,
            label: v === 'manual' ? tr(v) : v,
          }))}
        />
        <Button size="sm" variant="primary" onclick={() => applyCrop(false)}>{tr('cropArea')}</Button>
        {#if current?.source}<Button size="sm" onclick={() => applyCrop(true)}>{tr('cropItem')}</Button
          >{/if}
        <Button size="sm" onclick={() => choose('move')}>{tr('cancel')}</Button>
      </div>
    {:else if masking}
      <div class="rail tally">{tr('protected')}</div>
    {:else if tool !== 'move' || controlStyle}
      <div class="rail">
        {#if activeTool !== 'spot'}<input
            type="color"
            aria-label={tr('color')}
            value={controlStyle?.color ?? color}
            onchange={(e) => {
              color = e.currentTarget.value;
              if (controlStyle) patch({ color });
            }}
          />{/if}
        {#if activeTool !== 'highlight'}<label
            >{tr('size')}<input
              type="range"
              min="1"
              max="48"
              value={controlStyle?.size ?? size}
              onchange={(e) => {
                size = +e.currentTarget.value;
                if (controlStyle) patch({ size });
              }}
            /></label
          >
        {/if}
        {#if textTool}<input
            class="stretch"
            maxlength="180"
            aria-label={tr('words')}
            placeholder={tr('words')}
            value={controlStyle?.label ?? words}
            onchange={(e) => {
              words = e.currentTarget.value;
              if (controlStyle) patch({ label: words });
            }}
          />{/if}
      </div>
    {/if}
    <div class="work">
      <div class="board well" bind:clientWidth={space}>
        <div class="paper" use:cssVars={{ w: `${dim.w * scale}px`, h: `${dim.h * scale}px` }}>
          <canvas
            bind:this={canvas}
            tabindex="0"
            aria-label={tr('canvas')}
            class:drawing={tool !== 'move'}
            onpointerdown={begin}
            onpointermove={move}
            onpointerup={(e) => finish(e)}
            onpointercancel={(e) => finish(e, true)}
            onkeydown={key}
          ></canvas>
          {#if selection}
            <div
              class="selection"
              class:crop={tool === 'crop'}
              use:cssVars={{
                x: `${(selection.x + scene.pad) * scale}px`,
                y: `${(selection.y + scene.pad + dim.bar) * scale}px`,
                w: `${selection.w * scale}px`,
                h: `${selection.h * scale}px`,
              }}
            ></div>
          {/if}
        </div>
      </div>
      <aside>
        <div class="rail tabs">
          {#each controls as k}<button
              type="button"
              class="toolpick"
              aria-pressed={panel === k}
              onclick={() => (panel = k)}>{tr(k === 'export' ? 'settings' : k)}</button
            >{/each}
        </div>
        {#if panel === 'layout'}
          <Select bind:value={layout} ariaLabel={tr('layout')} options={choices(layouts)} />
          <div class="rail">
            {#if layout === 'grid'}<label
                >{tr('columns')}<input type="number" min="1" max="24" bind:value={columns} /></label
              >{/if}
            {#if layout !== 'smart'}<label
                >{tr('gap')}<input type="number" min="0" max="2048" bind:value={gap} /></label
              >{/if}
            <Select
              inline
              ariaLabel={tr('align')}
              options={choices(['start', 'center', 'end'])}
              bind:value={align}
            />
          </div>
          <Button
            size="sm"
            disabled={!Number.isInteger(columns) ||
              columns < 1 ||
              columns > 24 ||
              !Number.isInteger(gap) ||
              gap < 0 ||
              gap > 2048 ||
              !count}
            onclick={() => change(layoutScene)}>{tr('apply')}</Button
          >
        {:else if panel === 'position' || tool === 'crop'}
          <div class="rail">
            <Checkbox bind:checked={snap} label={tr('snap')} /><Checkbox
              bind:checked={keep}
              label={tr('keep')}
            />
            {#if picked}
              {#each ['x', 'y', 'w', 'h'] as prop}
                {@const k = prop as keyof Box}
                <label
                  >{k === 'w' ? tr('width') : k === 'h' ? tr('height') : k.toUpperCase()}<input
                    type="number"
                    value={Math.round(picked[k])}
                    onchange={(e) => adjustBox(k, +e.currentTarget.value)}
                  /></label
                >
              {/each}
            {/if}
            {#if current?.source}<label
                >{tr('trim')}<input
                  type="number"
                  min="0"
                  value={Math.round(current.source.y)}
                  onchange={(e) => trim(+e.currentTarget.value)}
                /></label
              >{/if}
          </div>
        {:else if panel === 'adjust'}
          {#if current?.source}
            <div class="rail">
              <Button size="sm" onclick={rotate}>{tr('rotate')} 90°</Button>
              <input
                type="number"
                aria-label={tr('rotate')}
                value={current.rotation}
                onchange={(e) => patch({ rotation: +e.currentTarget.value % 360 })}
              />
              <Button size="sm" onclick={() => patch({ flipX: !current?.flipX })}>{tr('flipX')}</Button>
              <Button size="sm" onclick={() => patch({ flipY: !current?.flipY })}>{tr('flipY')}</Button>
            </div>
            {#if filters}
              {#each effects as effect}<label
                  >{tr(effect)}<input
                    type="range"
                    min="0"
                    max="200"
                    value={current[effect]}
                    onchange={(e) => patch({ [effect]: +e.currentTarget.value })}
                  /></label
                >{/each}
              <div class="rail">
                <Button size="sm" onclick={() => patch({ saturation: 0 })}>{tr('gray')}</Button><Button
                  size="sm"
                  onclick={() => patch({ invert: !current?.invert })}>{tr('invert')}</Button
                >
              </div>
            {:else}<p>{tr('filtersOff')}</p>{/if}
            <Checkbox
              label={tr('sharpen')}
              checked={current.sharpen}
              onchange={(sharpen) => patch({ sharpen })}
            />
            <Button
              size="sm"
              onclick={() =>
                patch({
                  brightness: 100,
                  contrast: 100,
                  saturation: 100,
                  sharpen: false,
                  invert: false,
                })}>{tr('resetAdjust')}</Button
            >
          {:else}<p>{tr('photo')} · {tr('layer')}</p>{/if}
        {:else if panel === 'frames'}
          <div class="rail">
            {#each ['width', 'height', 'pad', 'radius'] as prop}
              {@const name = prop as 'width' | 'height' | 'pad' | 'radius'}
              <label
                >{tr(name)}<input
                  type="number"
                  min="0"
                  max="16384"
                  value={scene[name]}
                  onchange={(e) =>
                    props({
                      [name]: Math.max(
                        name === 'width' || name === 'height' ? 1 : 0,
                        Math.min(16384, Math.round(+e.currentTarget.value))
                      ),
                    })}
                /></label
              >
            {/each}
            <label
              >{tr('background')}<input
                type="color"
                value={scene.background}
                onchange={(e) => props({ background: e.currentTarget.value, transparent: false })}
              /></label
            >
          </div>
          <div class="rail">
            <Checkbox
              checked={scene.transparent}
              label={tr('transparent')}
              onchange={(transparent) => props({ transparent })}
            />
            <Checkbox
              checked={scene.shadow}
              label={tr('shadow')}
              onchange={(shadow) => props({ shadow, pad: shadow && !scene.pad ? 24 : scene.pad })}
            />
            <Checkbox
              checked={scene.window}
              label={tr('window')}
              onchange={(v) => props({ window: v })}
            />
          </div>
        {:else if panel === 'watermark'}
          <div class="rail">
            <input
              class="stretch"
              aria-label={tr('watermark')}
              placeholder={tr('words')}
              maxlength="90"
              value={scene.watermark}
              onchange={(e) => props({ watermark: e.currentTarget.value })}
            />
          </div>
          <label
            >{tr('opacity')}<input
              type="range"
              value={scene.opacity}
              min="1"
              max="100"
              onchange={(e) => props({ opacity: +e.currentTarget.value })}
            /></label
          >
          <Checkbox label={tr('tile')} checked={scene.tile} onchange={(tile) => props({ tile })} />
        {:else if panel === 'export'}
          <Select
            bind:value={format}
            ariaLabel={tr('format')}
            options={['png', 'webp', 'jpeg'].map((value) => ({ value, label: value.toUpperCase() }))}
          />
          <label
            >{tr('scale')}<Select
              inline
              bind:value={outputScale}
              options={['0.25', '0.5', '1', '2', '3', '4'].map((value) => ({
                value,
                label: value + '×',
              }))}
              ariaLabel={tr('scale')}
            /></label
          >
          {#if format !== 'png'}<label
              >{tr('quality')}<input type="range" min="1" max="100" bind:value={quality} /></label
            >{/if}
          <span class="mono"
            >{Math.round(dim.w * +outputScale)} × {Math.round(dim.h * +outputScale)} px</span
          >
        {/if}
        <div class="rail subrail">
          <b>{tr('layer')}</b><span class="push"></span>
          <Button size="sm" title={tr('lower')} disabled={!canReorder(-1)} onclick={() => reorder(-1)}
            >↓</Button
          >
          <Button size="sm" title={tr('raise')} disabled={!canReorder(1)} onclick={() => reorder(1)}
            >↑</Button
          >
          <Button size="sm" disabled={!current} onclick={remove}>{tr('remove')}</Button>
        </div>
        <div class="layers">
          {#each [...scene.layers].reverse() as l (l.id)}
            <button type="button" class="toolpick" aria-pressed={id === l.id} onclick={() => select(l)}>
              <span>{l.source ? l.label : `${tr(l.kind)} ${l.label}`}</span><small
                >{Math.round(l.w)} × {Math.round(l.h)}</small
              >
            </button>
          {/each}
        </div>
      </aside>
    </div>
  {/if}
</div>

<style>
  .empty {
    min-height: 21rem;
    display: grid;
    place-items: center;
    align-content: center;
    gap: 1.2rem;
    color: var(--screen-mint);
    text-align: center;
    padding: 1.5rem;
  }
  .work {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 17rem;
    min-width: 0;
    gap: 1rem;
  }
  .rail.brushes,
  .rail.tabs {
    gap: 0.125rem;
  }
  .board {
    display: flex;
    min-width: 0;
    height: clamp(23rem, 60dvh, 36rem);
    padding: 1rem;
    overflow: auto;
    overscroll-behavior: contain;
  }
  .paper {
    overflow: clip;
    overflow-clip-margin: 5px;
    position: relative;
    margin: auto;
    width: var(--w);
    height: var(--h);
    flex: none;
    background: repeating-conic-gradient(#a6a8ac 0 25%, #cbcdd1 0 50%) 0 0 / 20px 20px;
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
    cursor: move;
    touch-action: none;
  }
  .drawing {
    cursor: crosshair;
  }
  .selection {
    position: absolute;
    pointer-events: none;
    left: var(--x);
    top: var(--y);
    width: var(--w);
    height: var(--h);
    outline: 1px dashed #167ba1;
    box-shadow: 0 0 0 1px #fff;
  }
  .selection::after {
    content: '';
    position: absolute;
    bottom: -5px;
    right: -5px;
    background: white;
    width: 10px;
    height: 10px;
    border: 2px solid #147a98;
  }
  .selection.crop {
    background: #5fd6c622;
    outline: 2px dashed #f39c20;
  }
  aside {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 0.75rem;
  }
  aside > label,
  .layers button {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.6rem;
  }
  .layers {
    max-height: 13rem;
    overflow: auto;
  }
  .layers button {
    width: 100%;
    text-align: left;
  }
  .layers span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  small {
    white-space: nowrap;
    color: var(--ink-2);
  }
  @media (max-width: 880px) {
    .work {
      grid-template-columns: minmax(0, 1fr);
    }
    .board {
      height: clamp(14rem, 40dvh, 28rem);
    }
    .rail.brushes {
      flex-wrap: nowrap;
      overflow-x: auto;
    }
    .brushes button {
      flex: none;
    }
  }
</style>
