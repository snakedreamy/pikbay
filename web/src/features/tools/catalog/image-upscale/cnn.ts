export type Kernel = { inputs: number; outputs: number; weights: Float32Array; bias: Float32Array };
export type Convolve = (rgba: Float32Array, width: number, height: number) => Float32Array;
export const RADIUS = 8;

/** Unpacks little-endian FP16 kernels ordered [row, col, inChannel, outChannel], padding layer 0's unused alpha tap. */
export function decodeModel(encoded: string): Kernel[] {
  const packed = atob(encoded);
  let cursor = 0;
  function read() {
    const bits = packed.charCodeAt(cursor++) | (packed.charCodeAt(cursor++) << 8);
    const exponent = (bits >>> 10) & 31;
    if (exponent === 31) throw new Error('Non-finite CNN parameter');
    const mantissa = bits & 1023;
    return (bits & 32768 ? -1 : 1) * (exponent ? (1024 + mantissa) * 2 ** (exponent - 25) : mantissa * 2 ** -24);
  }

  const layers = Array.from({ length: RADIUS }, (_, index) => {
    const inputs = index === 0 ? 4 : 16;
    const outputs = index === RADIUS - 1 ? 12 : 16;
    const weights = new Float32Array(9 * inputs * outputs);
    for (let tap = 0; tap < 9; tap++) {
      for (let i = 0; i < (index ? 16 : 3) * outputs; i++) weights[tap * inputs * outputs + i] = read();
    }
    // Restore layer 0's per-channel zero-DC residual constraint after FP16 quantization.
    if (!index) {
      for (let i = 0; i < 3 * outputs; i++) {
        let sum = 0;
        for (let tap = 0; tap < 9; tap++) sum += weights[tap * inputs * outputs + i];
        weights[4 * inputs * outputs + i] -= sum;
      }
    }
    return { inputs, outputs, weights, bias: Float32Array.from({ length: outputs }, read) };
  });
  if (cursor !== packed.length) throw new Error('Invalid CNN size');
  return layers;
}

/** Valid-only 3×3 convolution with 4-way output accumulation; final layer outputs planar RGB × 2×2 subpixels. */
export function cpuConvolution(layers: Kernel[]): Convolve {
  return (rgba, width, height) => {
    let src = rgba;
    for (const { inputs, outputs, weights, bias } of layers) {
      const w = width - 2;
      const h = height - 2;
      const dst = new Float32Array(w * h * outputs);
      const last = outputs === 12;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const pixel = y * w + x;
          for (let o = 0; o < outputs; o += 4) {
            let a = bias[o], b = bias[o + 1], c = bias[o + 2], d = bias[o + 3];
            let k = o;
            for (let row = y; row < y + 3; row++) {
              const start = (row * width + x) * inputs;
              for (let i = start; i < start + 3 * inputs; i++, k += outputs) {
                const v = src[i];
                a += weights[k] * v;
                b += weights[k + 1] * v;
                c += weights[k + 2] * v;
                d += weights[k + 3] * v;
              }
            }
            const j = last ? o * w * h + pixel * 4 : pixel * outputs + o;
            dst[j] = last || a > 0 ? a : a * 0.1;
            dst[j + 1] = last || b > 0 ? b : b * 0.1;
            dst[j + 2] = last || c > 0 ? c : c * 0.1;
            dst[j + 3] = last || d > 0 ? d : d * 0.1;
          }
        }
      }
      src = dst;
      width = w;
      height = h;
    }
    return src;
  };
}

/** PixelShuffle 2× residual reconstruction over half-pixel-aligned bilinear skip, clamped to local 3×3 extrema. */
export function double(rgba: Float32Array, width: number, height: number, convolve: Convolve) {
  const delta = convolve(rgba, width, height);
  const w = width - 2 * RADIUS, h = height - 2 * RADIUS;
  const plane = w * h * 4;
  const pixels = new Float32Array(plane * 4);
  const coverage = new Float32Array(4);
  let mask: Float32Array | undefined;
  for (let i = 7; i < rgba.length; i += 4) {
    if (rgba[i] === rgba[3]) continue;
    const gray = new Float32Array(rgba.length);
    for (let p = 0; p < rgba.length; p += 4) gray[p] = gray[p + 1] = gray[p + 2] = rgba[p + 3];
    mask = convolve(gray, width, height);
    break;
  }
  const stride = width * 4;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const center = ((y + RADIUS) * width + x + RADIUS) * 4;
      const phase = (y * w + x) * 4;
      let changingAlpha = false;
      for (let c = 3; c >= 0; c--) {
        const p = center + c;
        let lo = rgba[p], hi = lo;
        for (let i = p - stride; i <= p + stride; i += stride) {
          lo = Math.min(lo, rgba[i - 4], rgba[i], rgba[i + 4]);
          hi = Math.max(hi, rgba[i - 4], rgba[i], rgba[i + 4]);
        }
        if (c === 3) changingAlpha = lo !== hi;
        for (let q = 0; q < 4; q++) {
          const dx = q & 1 ? 4 : -4;
          const dy = q & 2 ? stride : -stride;
          const bilinear = (9 * rgba[p] + 3 * (rgba[p + dx] + rgba[p + dy]) + rgba[p + dx + dy]) / 16;
          const dst = ((2 * y + (q >> 1)) * 2 * w + 2 * x + (q & 1)) * 4;
          const i = phase + q;
          if (c === 3) {
            const change = changingAlpha && mask && bilinear > 0
              ? (mask[i] + mask[plane + i] + mask[2 * plane + i]) / 3 : 0;
            const alpha = Math.max(lo, Math.min(hi, bilinear + change));
            pixels[dst + 3] = alpha;
            coverage[q] = bilinear > 0 ? alpha / bilinear : 0;
          } else {
            pixels[dst + c] = changingAlpha ? bilinear * coverage[q]
              : Math.max(lo, Math.min(hi, bilinear + delta[c * plane + i]));
          }
        }
      }
    }
  }
  return pixels;
}
