export type Point = { x: number; y: number };
export type Box = Point & { w: number; h: number };
export const tools = [
  'move',
  'crop',
  'arrow',
  'both',
  'line',
  'dash',
  'rect',
  'circle',
  'pen',
  'highlight',
  'step',
  'text',
  'bubble',
  'spot',
  'lens',
  'pixelate',
  'blur',
  'solid',
] as const;
export type Tool = (typeof tools)[number];
export const layouts = [
  'vertical',
  'horizontal',
  'sameWidth',
  'sameHeight',
  'grid',
  'smart',
  'free',
] as const;
export interface Layer extends Box {
  id: number;
  kind: Tool | 'photo';
  color: string;
  size: number;
  label: string;
  points?: Point[];
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  source?: Box;
  brightness: number;
  contrast: number;
  saturation: number;
  invert: boolean;
  sharpen: boolean;
}
export interface Scene {
  width: number;
  height: number;
  layers: Layer[];
  pad: number;
  radius: number;
  background: string;
  transparent: boolean;
  shadow: boolean;
  window: boolean;
  watermark: string;
  checkMasks: boolean;
  tile: boolean;
  opacity: number;
}
export const MAX_IMAGES = 24;
export const MAX_PIXELS = 64_000_000;
export const MAX_LAYERS = 300;

/** 只记录图层参数，原始位图独立管理，撤销时不重复复制像素。 */
export function emptyScene(): Scene {
  return {
    width: 0,
    height: 0,
    layers: [],
    pad: 0,
    radius: 0,
    background: '#e2e3da',
    transparent: true,
    shadow: false,
    window: false,
    watermark: '',
    checkMasks: false,
    tile: false,
    opacity: 28,
  };
}
/** 裁剪区域和笔迹按值替换，历史快照可以安全复用它们。 */
export function copyScene(scene: Scene): Scene {
  return { ...scene, layers: scene.layers.map((layer) => ({ ...layer })) };
}

export function isMask(layer: Pick<Layer, 'kind'>) {
  return ['solid', 'blur', 'pixelate'].includes(layer.kind);
}

/** 遮挡属于画布。换图、排序、翻转、移动或裁剪底图后，不能假设仍覆盖原内容。 */
export function requiresReview(previous: Scene, next: Scene) {
  if (!next.layers.some(isMask) || !previous.layers.some(isMask)) return false;
  if (previous.checkMasks) return true;
  const before = previous.layers.filter((l) => l.source);
  const after = next.layers.filter((l) => l.source);
  const keys = ['id', 'x', 'y', 'w', 'h', 'rotation', 'flipX', 'flipY', 'source'] as const;
  return (
    before.length !== after.length || before.some((l, i) => keys.some((key) => l[key] !== after[i][key]))
  );
}

export function newLayer(id: number, kind: Layer['kind'], box: Box): Layer {
  return {
    ...box,
    id,
    kind,
    color: '#ed5945',
    size: 4,
    label: '',
    rotation: 0,
    flipX: false,
    flipY: false,
    brightness: 100,
    contrast: 100,
    saturation: 100,
    invert: false,
    sharpen: false,
  };
}
export function extent(scene: Scene) {
  const bar = scene.window ? Math.max(22, Math.round(scene.width * 0.032)) : 0;
  return { w: scene.width + 2 * scene.pad, h: scene.height + 2 * scene.pad + bar, bar };
}
export function withinLimits(w: number, h: number) {
  return (
    Number.isInteger(w) &&
    Number.isInteger(h) &&
    w >= 1 &&
    h >= 1 &&
    w <= 16384 &&
    h <= 16384 &&
    w * h <= 48_000_000
  );
}
export function bounds(a: Point, b: Point): Box {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}
export function intersection(a: Box, b: Box): Box | undefined {
  const x = Math.max(a.x, b.x),
    y = Math.max(a.y, b.y),
    w = Math.min(a.x + a.w, b.x + b.w) - x,
    h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w >= 1 && h >= 1 ? { x, y, w, h } : undefined;
}

/** 在画布边界内按同一比例收缩两条边，反向拖动时仍固定起点。 */
export function cropBounds(scene: Scene, ratio: string, origin: Point, end: Point) {
  const canvas = { x: 0, y: 0, w: scene.width, h: scene.height };
  if (ratio === 'manual') return intersection(bounds(origin, end), canvas);
  const [u, v] = ratio.split(':').map(Number);
  const x = Math.min(scene.width, Math.max(0, origin.x));
  const y = Math.min(scene.height, Math.max(0, origin.y));
  const left = end.x < x,
    up = end.y < y;
  const factor = Math.min(
    Math.abs(end.x - x) / u,
    (left ? x : scene.width - x) / u,
    (up ? y : scene.height - y) / v
  );
  const w = Math.round(u * factor),
    h = Math.round(v * factor);
  if (w && h) return { x: left ? x - w : x, y: up ? y - h : y, w, h };
}

/** 在缩窄的原高灰度图上比较重叠行。无纹理、歧义或相似度不足时保留完整图片。 */
export function overlap(a: Uint8Array, b: Uint8Array, width: number): number {
  const ha = a.length / width,
    hb = b.length / width,
    max = Math.min(ha, hb);
  let best = Infinity,
    second = Infinity,
    offset = 0;
  for (let len = 12; len < max; len++) {
    let error = 0,
      detail = 0;
    for (let j = 0; j < 12; j++) {
      const y = Math.floor(((j + 0.5) * len) / 12) * width;
      for (let x = 1; x < width; x++) {
        const i = y + x;
        error += Math.abs(a[(ha - len) * width + i] - b[i]);
        detail += Math.abs(b[i] - b[i - 1]);
      }
      if (error > width * 12 * 8) break;
    }
    if (detail < width * 12 * 2) continue;
    if (error < best) {
      second = best;
      best = error;
      offset = len;
    } else second = Math.min(second, error);
  }
  if (!offset || best > width * 12 * 5 || second - best < width * 12) return 0;
  let error = 0;
  for (let i = 0; i < offset * width; i++) error += Math.abs(a[a.length - offset * width + i] - b[i]);
  return error <= offset * width * 6 ? offset : 0;
}

/** 绕中心旋转后的画布包围框，供排版、选择和命中检测共用。 */
export function footprint(layer: Layer): Box {
  const { x, y, w, h, rotation } = layer;
  if (!rotation) return { x, y, w, h };
  const radians = (rotation * Math.PI) / 180;
  const a = Math.abs(Math.cos(radians)),
    b = Math.abs(Math.sin(radians));
  const width = Math.ceil(w * a + h * b - 1e-8),
    height = Math.ceil(w * b + h * a - 1e-8);
  return { x: x + (w - width) / 2, y: y + (h - height) / 2, w: width, h: height };
}

/** 先裁源图，再计算每张图独立的目标框；不在旧尺寸上反复缩放。 */
export function arrange(scene: Scene, mode: string, gap: number, columns: number, align: string) {
  const photos = scene.layers.filter((l) => l.source);
  if (!photos.length || mode === 'free') return;
  const horizontal = mode === 'horizontal' || mode === 'sameHeight';
  const cols = mode === 'grid' ? Math.min(photos.length, columns) : horizontal ? photos.length : 1;
  const natural = photos.map((l) => footprint({ ...l, ...l.source! }));
  const maxW = Math.max(...natural.map((b) => b.w)),
    maxH = Math.max(...natural.map((b) => b.h));
  const sizes = photos.map((l, i) => {
    const src = l.source!;
    const factor =
      mode === 'sameWidth' ? maxW / natural[i].w : mode === 'sameHeight' ? maxH / natural[i].h : 1;
    l.w = Math.max(1, Math.round(src.w * factor));
    l.h = Math.max(1, Math.round(src.h * factor));
    return footprint(l);
  });
  const widths = Array<number>(cols).fill(0),
    heights = Array<number>(Math.ceil(photos.length / cols)).fill(0);
  sizes.forEach(({ w, h }, i) => {
    widths[i % cols] = Math.max(widths[i % cols], w);
    heights[Math.floor(i / cols)] = Math.max(heights[Math.floor(i / cols)], h);
  });
  const span = (values: number[]) =>
    values.reduce((a, b) => a + b, 0) + gap * Math.max(0, values.length - 1);
  const delta = align === 'center' ? 0.5 : align === 'end' ? 1 : 0;
  photos.forEach((l, i) => {
    const col = i % cols,
      row = Math.floor(i / cols),
      { w, h } = sizes[i];
    l.x =
      span(widths.slice(0, col)) +
      (col ? gap : 0) +
      Math.round((widths[col] - w) * delta) +
      (w - l.w) / 2;
    l.y =
      span(heights.slice(0, row)) +
      (row ? gap : 0) +
      Math.round((heights[row] - h) * delta) +
      (h - l.h) / 2;
  });
  scene.width = span(widths);
  scene.height = span(heights);
}

/** 从画布选区换算到原始像素，翻转时按另一侧取样。 */
export function cropLayer(layer: Layer, box: Box) {
  const area = intersection(layer, box),
    src = layer.source;
  if (!src || !area || layer.rotation % 360 !== 0) return false;
  const left = (area.x - layer.x) / layer.w,
    top = (area.y - layer.y) / layer.h;
  const w = (src.w * area.w) / layer.w,
    h = (src.h * area.h) / layer.h;
  layer.source = {
    x: src.x + (layer.flipX ? src.w * (1 - left) - w : src.w * left),
    y: src.y + (layer.flipY ? src.h * (1 - top) - h : src.h * top),
    w,
    h,
  };
  Object.assign(layer, area);
  return true;
}
