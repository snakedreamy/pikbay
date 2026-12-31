export type EnhancementMode = 'none' | 'cas_sharpen' | 'doc_scan';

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
