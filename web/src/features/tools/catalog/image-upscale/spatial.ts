function sinc(x: number) {
  return x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
}

// Precomputed elliptical Lanczos-2 lookup table indexed by squared radius to avoid per-tap sqrt/trig calls.
const window2 = Float32Array.from({ length: 4097 }, (_, i) => {
  const r = Math.sqrt(i / 1024);
  return sinc(r) * sinc(r / 2);
});

export const SPATIAL_HALO = 2;

/** Estimates local structure tensor on a 12-tap neighborhood, stretching along edges and clamping anti-ringing extrema. */
export function spatial(src: Float32Array, width: number, height: number, scale: number) {
  const w = (width - 2 * SPATIAL_HALO) * scale;
  const h = (height - 2 * SPATIAL_HALO) * scale;
  const luma = new Float32Array(width * height);
  for (let i = 0; i < luma.length; i++) {
    luma[i] = 0.25 * src[i * 4] + 0.625 * src[i * 4 + 1] + 0.125 * src[i * 4 + 2];
  }
  const offsets = [-width, 1 - width, -1, 0, 1, 2, width - 1, width, width + 1, width + 2, 2 * width, 2 * width + 1];
  const xs = [0, 1, -1, 0, 1, 2, -1, 0, 1, 2, 0, 1];
  const ys = [-1, -1, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2];
  const stride = (w + 2) * 4;
  const tmp = new Float32Array(stride * (h + 2));
  for (let y = -1; y <= h; y++) {
    const sy = (y + 0.5) / scale - 0.5;
    const iy = Math.floor(sy), fy = sy - iy;
    for (let x = -1; x <= w; x++) {
      const sx = (x + 0.5) / scale - 0.5;
      const ix = Math.floor(sx), fx = sx - ix;
      const p = (iy + SPATIAL_HALO) * width + ix + SPATIAL_HALO;
      let xx = 0, xy = 0, yy = 0;
      for (let q = 0; q < 4; q++) {
        const i = p + (q & 1) + (q >> 1) * width;
        const gx = luma[i + 1] - luma[i - 1], gy = luma[i + width] - luma[i - width];
        const weight = (q & 1 ? fx : 1 - fx) * (q & 2 ? fy : 1 - fy);
        xx += weight * gx * gx;
        xy += weight * gx * gy;
        yy += weight * gy * gy;
      }
      const strength = 0.64 / (xx + yy + 0.0025);
      const a = (xx - yy) * strength, b = 4 * xy * strength;
      let r = 0, g = 0, blue = 0, alpha = 0, sum = 0;
      for (let j = 0; j < 12; j++) {
        const dx = xs[j] - fx, dy = ys[j] - fy;
        const dist = (1 + a) * dx * dx + b * dx * dy + (1 - a) * dy * dy;
        if (dist >= 4) continue;
        const weight = window2[Math.round(dist * 1024)];
        const i = (p + offsets[j]) * 4;
        r += src[i] * weight;
        g += src[i + 1] * weight;
        blue += src[i + 2] * weight;
        alpha += src[i + 3] * weight;
        sum += weight;
      }
      const dest = (y + 1) * stride + 4 * (x + 1);
      for (let c = 0; c < 4; c++) {
        const i = 4 * p + c, j = i + 4 * width;
        const lo = Math.min(src[i], src[i + 4], src[j], src[j + 4]);
        const hi = Math.max(src[i], src[i + 4], src[j], src[j + 4]);
        const value = c === 0 ? r : c === 1 ? g : c === 2 ? blue : alpha;
        tmp[dest + c] = Math.max(lo, Math.min(hi, value / sum));
      }
    }
  }

  // 5-tap contrast-adaptive sharpening (RCAS), suppressed at local extrema and non-opaque boundaries.
  const dst = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const center = (y + 1) * stride + (x + 1) * 4;
      const out = (y * w + x) * 4;
      dst[out + 3] = tmp[center + 3];
      for (let c = 0; c < 3; c++) {
        const i = center + c, m = tmp[i];
        const a = tmp[i - 4], b = tmp[i + 4], d = tmp[i - stride], e = tmp[i + stride];
        const lo = Math.min(a, b, d, e, m), hi = Math.max(a, b, d, e, m);
        const gain = tmp[center + 3] < 1 ? 0 : 0.16 / (1 + 3 * (hi - lo));
        dst[out + c] = Math.min(hi, Math.max(lo, m + gain * (4 * m - a - b - d - e)));
      }
    }
  }
  return dst;
}

// 4× → 3× resampling has exactly 3 subpixel phases with a Lanczos-3 support radius of 3 × (4/3) = 4.
const phases = [0, 1, 2].map((i) => {
  const x = (i + 0.5) * 4 / 3 - 0.5;
  const taps = Array.from({ length: 8 }, (_, k) => {
    const d = (k - 3 - (x - Math.floor(x))) * 0.75;
    return sinc(d) * sinc(d / 3);
  });
  const sum = taps.reduce((a, b) => a + b, 0);
  return taps.map((t) => t / sum);
});

/** Separable anti-aliased Lanczos-3 resampling from a 4-pixel-haloed 4× tile down to 3×. */
export function reduceToTriple(src: Float32Array, w: number, h: number) {
  const stride = (w * 4 + 8) * 4;
  const row = w * 3 * 4;
  const tmp = new Float32Array(row * (h * 4 + 8));
  const dst = new Float32Array(row * h * 3);
  for (let pass = 0; pass < 2; pass++) {
    const input = pass ? tmp : src, output = pass ? dst : tmp;
    const step = pass ? row : 4;
    const length = pass ? h * 3 : w * 3;
    for (let i = 0; i < length; i++) {
      const taps = phases[i % 3];
      const start = (1 + Math.floor((i + 0.5) * 4 / 3 - 0.5)) * step;
      for (let j = 0; j < (pass ? row : h * 4 + 8); j++) {
        for (let c = 0; c < (pass ? 1 : 4); c++) {
          const p = start + (pass ? j : j * stride + c);
          let sum = 0;
          for (let k = 0; k < 8; k++) sum += taps[k] * input[p + k * step];
          const a = input[p + 3 * step], b = input[p + 4 * step];
          output[pass ? i * row + j : j * row + i * 4 + c] = Math.min(Math.max(a, b), Math.max(Math.min(a, b), sum));
        }
      }
    }
  }
  return dst;
}
