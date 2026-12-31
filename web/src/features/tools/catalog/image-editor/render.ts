import { applyImageEnhancementToRgba } from '../../../../lib/image-enhance';
import { applyRedactionBoxesToRgba } from '../../../../lib/image-redaction';
import { extent, intersection, overlap, withinLimits, type Layer, type Scene } from './scene';

export type Sources = Map<number, ImageBitmap>;
type Context = CanvasRenderingContext2D;

/** 逐张生成压缩行特征，只复用能可靠确认的相邻接缝。 */
export function stitch(scene: Scene, sources: Sources) {
  const canvas = document.createElement('canvas');
  canvas.width = 48;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  let previous: Uint8Array | undefined,
    width = 0,
    missed = false;
  for (const layer of scene.layers) {
    if (!layer.source) continue;
    if (layer.rotation || layer.flipX || layer.flipY) {
      previous = undefined;
      missed = true;
      continue;
    }
    const image = sources.get(layer.id)!;
    const src = layer.source;
    canvas.height = Math.max(1, Math.round(src.h));
    ctx.drawImage(image, src.x, src.y, src.w, src.h, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const rows = new Uint8Array(canvas.width * canvas.height);
    for (let i = 0; i < rows.length; i++)
      rows[i] = (pixels[4 * i] + 2 * pixels[4 * i + 1] + pixels[4 * i + 2]) >> 2;
    const y = previous && src.w === width ? overlap(previous, rows, canvas.width) : 0;
    if (previous && !y) missed = true;
    if (y) layer.source = { ...src, y: src.y + y, h: src.h - y };
    previous = rows;
    width = src.w;
  }
  canvas.width = 0;
  return missed;
}

function path(ctx: Context, l: Layer) {
  const pts = l.points ?? [
    { x: 0, y: 0 },
    { x: 1, y: 1 },
  ];
  ctx.beginPath();
  for (const p of pts) ctx.lineTo(l.x + p.x * l.w, l.y + p.y * l.h);
  ctx.stroke();
  if (l.kind !== 'both' && l.kind !== 'arrow') return;
  function tip(i: number, j: number) {
    const a = pts[i],
      b = pts[j];
    ctx.save();
    ctx.translate(l.x + a.x * l.w, l.y + a.y * l.h);
    ctx.rotate(Math.atan2((a.y - b.y) * l.h, (a.x - b.x) * l.w));
    const d = l.size * 3.8;
    ctx.beginPath();
    ctx.moveTo(-d, -d * 0.55);
    ctx.lineTo(0, 0);
    ctx.lineTo(-d, d * 0.55);
    ctx.stroke();
    ctx.restore();
  }
  tip(1, 0);
  if (l.kind === 'both') tip(0, 1);
}

function drawLayer(ctx: Context, l: Layer, images: Sources, scale: number) {
  const { x, y, w, h, kind, size, color } = l;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = size;
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.font = `600 ${size * 5}px sans-serif`;
  ctx.textBaseline = 'middle';
  const cx = x + w / 2,
    cy = y + h / 2;
  ctx.translate(cx, cy);
  ctx.rotate((l.rotation * Math.PI) / 180);
  ctx.scale(l.flipX ? -1 : 1, l.flipY ? -1 : 1);
  ctx.translate(-cx, -cy);
  if (l.source) {
    const src = l.source;
    let image: CanvasImageSource = images.get(l.id)!;
    ctx.filter = `brightness(${l.brightness}%) contrast(${l.contrast}%) saturate(${l.saturation}%) invert(${l.invert ? 1 : 0})`;
    if (l.sharpen) {
      const scratch = document.createElement('canvas');
      scratch.width = Math.max(1, Math.min(Math.round(src.w), Math.round(w * scale)));
      scratch.height = Math.max(1, Math.min(Math.round(src.h), Math.round(h * scale)));
      const sc = scratch.getContext('2d')!;
      sc.drawImage(image, src.x, src.y, src.w, src.h, 0, 0, scratch.width, scratch.height);
      const data = sc.getImageData(0, 0, scratch.width, scratch.height);
      applyImageEnhancementToRgba(data.data, data.width, data.height, 'cas_sharpen');
      sc.putImageData(data, 0, 0);
      image = scratch;
      ctx.drawImage(image, x, y, w, h);
      scratch.width = 0;
    } else ctx.drawImage(image, src.x, src.y, src.w, src.h, x, y, w, h);
  } else if (kind === 'circle') {
    ctx.beginPath();
    ctx.ellipse(cx, cy, w / 2, h / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (kind === 'step') {
    ctx.beginPath();
    ctx.arc(cx, cy, Math.min(w, h) / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = 'white';
    ctx.fillText(l.label, cx, cy, w * 0.78);
  } else if (kind === 'text' || kind === 'bubble') {
    if (kind === 'bubble') {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, size * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x + w * 0.2, y + h);
      ctx.lineTo(x + w * 0.15, y + h + size * 3);
      ctx.lineTo(x + w * 0.34, y + h);
      ctx.fill();
      ctx.fillStyle = 'white';
    }
    ctx.fillText(l.label, x + size, cy, Math.max(1, w - 2 * size));
  } else if (kind === 'spot') {
    ctx.fillStyle = 'rgba(0,0,0,.62)';
    ctx.beginPath();
    ctx.rect(-1e5, -1e5, 2e5, 2e5);
    ctx.roundRect(x, y, w, h, size);
    ctx.fill('evenodd');
  } else if (kind === 'lens') {
    const t = ctx.getTransform();
    ctx.beginPath();
    ctx.ellipse(cx, cy, w / 2, h / 2, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(
      ctx.canvas,
      t.e + (x + w / 4) * scale,
      t.f + (y + h / 4) * scale,
      (w * scale) / 2,
      (h * scale) / 2,
      x,
      y,
      w,
      h
    );
    ctx.stroke();
  } else if (kind === 'rect') ctx.strokeRect(x, y, w, h);
  else if (kind === 'highlight') {
    ctx.globalAlpha = 0.38;
    ctx.fillRect(x, y, w, h);
  } else if (kind === 'solid') {
    // 缩放后的边界向外取整，避免半透明边缘混入敏感像素。
    const t = ctx.getTransform();
    const left = Math.floor(t.e + x * scale),
      top = Math.floor(t.f + y * scale);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0c0e11';
    ctx.fillRect(
      left,
      top,
      Math.ceil(t.e + (x + w) * scale) - left,
      Math.ceil(t.f + (y + h) * scale) - top
    );
  } else if (kind === 'pixelate' || kind === 'blur') {
    const t = ctx.getTransform();
    const area = intersection(
      { x: 0, y: 0, w: ctx.canvas.width, h: ctx.canvas.height },
      {
        x: Math.floor(x * scale + t.e),
        y: Math.floor(y * scale + t.f),
        w: Math.ceil(w * scale),
        h: Math.ceil(h * scale),
      }
    );
    if (area) {
      const block = ctx.getImageData(area.x, area.y, area.w, area.h);
      applyRedactionBoxesToRgba(block.data, block.width, block.height, [
        { id: String(l.id), x: 0, y: 0, w: 1, h: 1, style: kind },
      ]);
      ctx.putImageData(block, area.x, area.y);
    }
  } else {
    if (kind === 'dash') ctx.setLineDash([size * 3, size * 2]);
    path(ctx, l);
  }
  ctx.restore();
}

/** 与导出共用同一条合成路径。遮挡先于放大镜绘制，防止从遮挡区域重新采样隐私内容。 */
export function render(
  canvas: HTMLCanvasElement,
  scene: Scene,
  images: Sources,
  scale: number,
  white = false
) {
  const { w, h, bar } = extent(scene),
    { width, height, pad, radius } = scene;
  const outW = Math.max(1, Math.round(w * scale)),
    outH = Math.max(1, Math.round(h * scale));
  if (!withinLimits(outW, outH)) throw Error('limit');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw Error('failed');
  ctx.scale(scale, scale);
  if (!scene.transparent || white) {
    ctx.fillStyle = scene.transparent ? 'white' : scene.background;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.translate(pad, pad);
  ctx.beginPath();
  ctx.roundRect(0, 0, width, height + bar, radius);
  if (scene.shadow) {
    ctx.save();
    ctx.shadowBlur = Math.max(3, pad * 0.6) * scale;
    ctx.shadowOffsetY = pad * 0.18 * scale;
    ctx.shadowColor = '#0008';
    ctx.strokeStyle = '#0006';
    ctx.stroke();
    ctx.restore();
  }
  ctx.clip();
  if (bar) {
    ctx.fillStyle = '#202328';
    ctx.fillRect(0, 0, width, bar);
    ['#ed6b60', '#f4bd4f', '#61c454'].forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc((0.58 + i * 0.55) * bar, bar * 0.5, bar * 0.16, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  ctx.translate(0, bar);
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.imageSmoothingQuality = 'high';
  for (const l of scene.layers) if (l.source) drawLayer(ctx, l, images, scale);
  // 采样之前覆盖原像素，最后再覆盖一次，放大镜不能改变遮挡边界。
  const solids = scene.layers.filter((l) => l.kind === 'solid');
  for (const l of solids) drawLayer(ctx, l, images, scale);
  for (const l of scene.layers) if (!l.source && l.kind !== 'solid') drawLayer(ctx, l, images, scale);
  for (const l of solids) drawLayer(ctx, l, images, scale);
  if (scene.watermark) {
    ctx.fillStyle = 'white';
    ctx.shadowColor = '#000b';
    ctx.shadowBlur = 3;
    ctx.globalAlpha = scene.opacity / 100;
    const size = Math.max(12, Math.min(width, height) / 24);
    ctx.font = `600 ${size}px sans-serif`;
    if (!scene.tile) {
      ctx.textAlign = 'right';
      ctx.fillText(scene.watermark, width - size, height - size, width * 0.85);
    } else {
      const step = Math.max(
        width / 12,
        height / 12,
        size * 5,
        ctx.measureText(scene.watermark).width + size * 2
      );
      for (let y = step / 2; y < height + step / 2; y += step)
        for (let x = 0; x < width; x += step) {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(-Math.PI / 6);
          ctx.fillText(scene.watermark, 0, 0);
          ctx.restore();
        }
    }
  }
  if (ctx.isContextLost()) throw Error('failed');
}
