import type { SyntheticMetadata } from './exif';
import {
  detectImageFormat, inspectImageMetadata, MAX_CANVAS_PIXELS, MAX_CANVAS_SIDE_PX, MAX_IMAGE_FILE_BYTES,
  type ExifPrivacyReport, type OutputMimeType,
} from './logic';
import { stripImageMetadataLossless } from './metadata';
import { applyImageEnhancementToRgba, enhancementRadius, type EnhancementMode } from '../../../../lib/image-enhance';
import { applyRedactionBoxesToRgba, type RedactionBox } from '../../../../lib/image-redaction';

type Render = {
  action: 'render';
  format: OutputMimeType;
  scale: number;
  quality: number;
  enhancement: EnhancementMode;
  boxes: RedactionBox[];
};
export type Job = { file: Blob; profile?: SyntheticMetadata } & (
  | { action: 'inspect' | 'lossless' | 'scrub' }
  | Render
);
export type Reply =
  | { type: 'inspection'; report: ExifPrivacyReport; file: Blob }
  | { type: 'result'; blob: Blob; preview?: ImageBitmap }
  | { type: 'error'; key: string; params?: Record<string, string | number> };

function reply(message: Reply, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer });
}

/** Read overlapping strips before writing any rows needed by the next strip. */
function enhance(ctx: OffscreenCanvasRenderingContext2D, mode: EnhancementMode) {
  if (mode === 'none') return;
  const { width, height } = ctx.canvas;
  const radius = enhancementRadius(width, height, mode);
  const step = Math.max(256, radius);
  let pending: { data: ImageData; start: number; offset: number; rows: number } | undefined;
  const flush = () => {
    if (pending) ctx.putImageData(pending.data, 0, pending.start, 0, pending.offset, width, pending.rows);
  };
  for (let y = 0; y < height; y += step) {
    const start = Math.max(0, y - radius);
    const rows = Math.min(step, height - y);
    const data = ctx.getImageData(0, start, width, Math.min(height, y + rows + radius) - start);
    flush();
    applyImageEnhancementToRgba(data.data, width, data.height, mode, radius);
    pending = { data, start, offset: y - start, rows };
  }
  flush();
}

async function render(job: Job & Render) {
  const bitmap = await createImageBitmap(job.file);
  const w = Math.max(1, Math.round(bitmap.width * job.scale));
  const h = Math.max(1, Math.round(bitmap.height * job.scale));
  let canvas: OffscreenCanvas;
  let ctx: OffscreenCanvasRenderingContext2D;
  try {
    if (w > MAX_CANVAS_SIDE_PX || h > MAX_CANVAS_SIDE_PX || w * h > MAX_CANVAS_PIXELS) {
      return reply({ type: 'error', key: 'errResolutionCap', params: { w, h } });
    }
    canvas = new OffscreenCanvas(w, h);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Canvas unavailable');
    ctx = context;
    if (job.format === 'image/jpeg') {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);
  } finally {
    bitmap.close();
  }
  enhance(ctx, job.enhancement);
  if (job.boxes.length) {
    const data = ctx.getImageData(0, 0, w, h);
    applyRedactionBoxesToRgba(data.data, w, h, job.boxes);
    ctx.putImageData(data, 0, 0);
  }
  let blob = await canvas.convertToBlob({ type: job.format, quality: job.quality });
  if (blob.type !== job.format || (job.profile && job.format === 'image/avif')) {
    return reply({ type: 'error', key: 'errFormatUnsupported', params: { fmt: job.format } });
  }
  if (job.profile) {
    const rewritten = stripImageMetadataLossless(new Uint8Array(await blob.arrayBuffer()), job.profile);
    if (!rewritten) return reply({ type: 'error', key: 'errMetadata' });
    blob = new Blob([rewritten], { type: job.format });
  }
  if (ctx.isContextLost()) throw new Error('Canvas context lost');
  const preview = canvas.transferToImageBitmap();
  reply({ type: 'result', blob, preview }, [preview]);
}

self.onmessage = async ({ data: job }: MessageEvent<Job>) => {
  try {
    if (job.file.size > MAX_IMAGE_FILE_BYTES) return reply({ type: 'error', key: 'errFileTooLarge' });
    if (job.action === 'render') return await render(job);
    let file = job.file;
    let bytes = new Uint8Array(await file.arrayBuffer());
    if (job.action !== 'inspect') {
      const output = stripImageMetadataLossless(bytes, job.action === 'lossless' ? job.profile : undefined);
      if (!output) return reply({ type: 'error', key: 'errMetadata' });
      bytes = output;
      file = new Blob([bytes], { type: `image/${detectImageFormat(bytes)}` });
      if (job.action === 'lossless') return reply({ type: 'result', blob: file });
    }
    const report = inspectImageMetadata(bytes);
    if (report.format === 'unknown') throw new Error('Unsupported format');
    reply({ type: 'inspection', report, file });
  } catch {
    reply({ type: 'error', key: job.action === 'lossless' || job.action === 'scrub' ? 'errMetadata' : 'errDecodeFailed' });
  } finally {
    self.close();
  }
};
