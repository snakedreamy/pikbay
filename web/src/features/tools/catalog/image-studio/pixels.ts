export type RedactionStyle = 'pixelate' | 'blur' | 'solid';

export type EnhancementMode = 'none' | 'cas_sharpen' | 'doc_scan';

export interface RedactionBox {
  id: string;
  /** Normalized [0..1] coordinates relative to image width/height */
  x: number;
  y: number;
  w: number;
  h: number;
  style: RedactionStyle;
}

// One reusable line, not two RGB float buffers covering the entire selection.
function blurLine(data: Uint8ClampedArray, start: number, step: number, length: number, radius: number, line: Uint8Array) {
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < length; i++) line[i] = data[start + i * step + c];
    let sum = 0, left = 0, right = 0;
    for (let i = 0; i < length; i++) {
      while (right < length && right <= i + radius) sum += line[right++];
      if (left < i - radius) sum -= line[left++];
      data[start + i * step + c] = Math.round(sum / (right - left));
    }
  }
}

/** Apply normalized redactions in order without exposing source pixels outside the selection. */
export function applyRedactionBoxesToRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  boxes: readonly RedactionBox[]
): void {
  if (width <= 0 || height <= 0 || boxes.length === 0) return;

  for (const box of boxes) {
    const x0 = Math.max(0, Math.min(width, Math.floor(box.x * width)));
    const y0 = Math.max(0, Math.min(height, Math.floor(box.y * height)));
    const x1 = Math.max(x0, Math.min(width, Math.ceil((box.x + box.w) * width)));
    const y1 = Math.max(y0, Math.min(height, Math.ceil((box.y + box.h) * height)));
    const rw = x1 - x0;
    const rh = y1 - y0;
    if (rw <= 0 || rh <= 0) continue;

    if (box.style === 'solid') {
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const idx = (y * width + x) * 4;
          rgba[idx] = 12;
          rgba[idx + 1] = 14;
          rgba[idx + 2] = 17;
          rgba[idx + 3] = 255;
        }
      }
    } else if (box.style === 'pixelate') {
      const block = Math.max(12, Math.round(Math.max(width, height) / 28));
      for (let by = y0; by < y1; by += block) {
        const ey = Math.min(y1, by + block);
        for (let bx = x0; bx < x1; bx += block) {
          const ex = Math.min(x1, bx + block);
          let rSum = 0;
          let gSum = 0;
          let bSum = 0;
          let cnt = 0;
          for (let y = by; y < ey; y += 1) {
            for (let x = bx; x < ex; x += 1) {
              const idx = (y * width + x) * 4;
              rSum += rgba[idx]!;
              gSum += rgba[idx + 1]!;
              bSum += rgba[idx + 2]!;
              cnt += 1;
            }
          }
          const rAvg = Math.round(rSum / cnt);
          const gAvg = Math.round(gSum / cnt);
          const bAvg = Math.round(bSum / cnt);
          for (let y = by; y < ey; y += 1) {
            for (let x = bx; x < ex; x += 1) {
              const idx = (y * width + x) * 4;
              rgba[idx] = rAvg;
              rgba[idx + 1] = gAvg;
              rgba[idx + 2] = bAvg;
            }
          }
        }
      }
    } else {
      const radius = Math.max(10, Math.round(Math.max(width, height) / 36));
      const line = new Uint8Array(Math.max(rw, rh));
      for (let pass = 0; pass < 3; pass++) {
        for (let y = y0; y < y1; y++) blurLine(rgba, (y * width + x0) * 4, 4, rw, radius, line);
        for (let x = x0; x < x1; x++) blurLine(rgba, (y0 * width + x) * 4, 4 * width, rh, radius, line);
      }
    }
  }
}

/** Enhance a strip with overlapping source rows so seams remain invisible. */
export function applyImageEnhancementToRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mode: EnhancementMode,
  rad = enhancementRadius(width, height, mode)
): void {
  if (mode === 'none' || width < 3 || height < 3) return;

  if (mode === 'cas_sharpen') {
    const src = new Uint8ClampedArray(rgba);
    const sharpness = 0.65;
    const peak = -1 / (8 - 3 * sharpness);

    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const c = (y * width + x) * 4;
        const n = ((y - 1) * width + x) * 4;
        const s = ((y + 1) * width + x) * 4;
        const w = (y * width + (x - 1)) * 4;
        const e = (y * width + (x + 1)) * 4;

        for (let ch = 0; ch < 3; ch += 1) {
          const vc = src[c + ch]! / 255;
          const vn = src[n + ch]! / 255;
          const vs = src[s + ch]! / 255;
          const vw = src[w + ch]! / 255;
          const ve = src[e + ch]! / 255;

          const minV = Math.min(vc, vn, vs, vw, ve);
          const maxV = Math.max(vc, vn, vs, vw, ve);
          const headroom = Math.min(minV, 1 - maxV);
          const amp = maxV > 1e-4 ? Math.sqrt(Math.max(0, headroom / maxV)) : 0;
          const weight = amp * peak;
          const out = (vc + (vn + vs + vw + ve) * weight) / (1 + 4 * weight);
          rgba[c + ch] = Math.max(0, Math.min(255, Math.round(out * 255)));
        }
      }
    }
    return;
  }

  if (mode === 'doc_scan') {
    const nPix = width * height;
    const lum = new Float32Array(nPix);
    const integral = new Float64Array((width + 1) * (height + 1));

    for (let y = 0; y < height; y += 1) {
      let rowSum = 0;
      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 4;
        const l = 0.299 * rgba[idx]! + 0.587 * rgba[idx + 1]! + 0.114 * rgba[idx + 2]!;
        lum[y * width + x] = l;
        rowSum += l;
        integral[(y + 1) * (width + 1) + (x + 1)] =
          integral[y * (width + 1) + (x + 1)]! + rowSum;
      }
    }

    for (let y = 0; y < height; y += 1) {
      const y0 = Math.max(0, y - rad);
      const y1 = Math.min(height, y + rad + 1);
      for (let x = 0; x < width; x += 1) {
        const x0 = Math.max(0, x - rad);
        const x1 = Math.min(width, x + rad + 1);
        const area = (x1 - x0) * (y1 - y0);
        const sum =
          integral[y1 * (width + 1) + x1]! -
          integral[y0 * (width + 1) + x1]! -
          integral[y1 * (width + 1) + x0]! +
          integral[y0 * (width + 1) + x0]!;
        const localBg = Math.max(32, sum / area);
        const pIdx = (y * width + x) * 4;
        const l = lum[y * width + x]!;
        const ratio = Math.min(1, l / (localBg * 0.96));
        const stretched = ratio > 0.92 ? 1 : Math.pow(ratio, 1.65);
        const gain = l > 1 ? (stretched * 255) / l : 1;
        rgba[pIdx] = Math.min(255, Math.round(rgba[pIdx]! * gain));
        rgba[pIdx + 1] = Math.min(255, Math.round(rgba[pIdx + 1]! * gain));
        rgba[pIdx + 2] = Math.min(255, Math.round(rgba[pIdx + 2]! * gain));
      }
    }
  }
}

/** Required context around a strip for the selected enhancement. */
export function enhancementRadius(width: number, height: number, mode: EnhancementMode) {
  return mode === 'doc_scan' ? Math.max(12, Math.round(Math.min(width, height) / 24)) : 1;
}
