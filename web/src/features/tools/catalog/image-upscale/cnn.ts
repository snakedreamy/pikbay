export const RADIUS = 8;
export const CHANNELS = 32;
export type NativeScale = 2 | 4;
export type Kernel = { inputs: number; outputs: number; weights: Float32Array; bias: Float32Array };
export type Model = Record<NativeScale, Kernel[]>;
export type Convolve = (rgba: Float32Array, width: number, height: number, scale: NativeScale) => Float32Array;

/** Unpack the two native networks in order. Each layer is little-endian FP16 [y, x, input, output], then bias. */
export function decodeModel(encoded: string): Model {
  const packed = atob(encoded);
  let cursor = 0;
  function read() {
    const bits = packed.charCodeAt(cursor++) | (packed.charCodeAt(cursor++) << 8);
    const exponent = (bits >>> 10) & 31;
    if (exponent === 31) throw new Error('Non-finite CNN parameter');
    const mantissa = bits & 1023;
    return (bits & 32768 ? -1 : 1) * (exponent ? (1024 + mantissa) * 2 ** (exponent - 25) : mantissa * 2 ** -24);
  }

  function network(scale: NativeScale): Kernel[] {
    return Array.from({ length: RADIUS }, (_, index) => {
      const inputs = index === 0 ? 4 : CHANNELS;
      const outputs = index === RADIUS - 1 ? 3 * scale * scale : CHANNELS;
      const weights = new Float32Array(9 * inputs * outputs);
      for (let tap = 0; tap < 9; tap++) {
        // The first kernel is RGB; the fourth input lane stays zero on both backends.
        for (let i = 0; i < (index ? inputs : 3) * outputs; i++) weights[tap * inputs * outputs + i] = read();
      }
      if (!index) {
        // Restore the first layer's zero-DC constraint after FP16 quantization.
        for (let i = 0; i < 3 * outputs; i++) {
          let sum = 0;
          for (let tap = 0; tap < 9; tap++) sum += weights[tap * inputs * outputs + i];
          weights[4 * inputs * outputs + i] -= sum;
        }
      }
      return { inputs, outputs, weights, bias: Float32Array.from({ length: outputs }, read) };
    });
  }

  const model = { 2: network(2), 4: network(4) };
  if (cursor !== packed.length) throw new Error('Invalid CNN size');
  return model;
}

/** Valid 3×3 cross-correlation. Final groups of four subpixels are planar to match MRT readback. */
export function cpuConvolution(model: Model): Convolve {
  return (rgba, width, height, scale) => {
    let src = rgba;
    for (const { inputs, outputs, weights, bias } of model[scale]) {
      const w = width - 2;
      const h = height - 2;
      const dst = new Float32Array(w * h * outputs);
      const last = outputs !== CHANNELS;
      // Reuse each weight load across adjacent pixels without changing the accumulation order.
      for (let o = 0; o < outputs; o += 4) {
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x += 2) {
            const next = x + 1 < w ? inputs : 0;
            let a = bias[o], b = bias[o + 1], c = bias[o + 2], d = bias[o + 3];
            let e = a, f = b, g = c, h2 = d;
            let k = o;
            for (let row = y; row < y + 3; row++) {
              const start = (row * width + x) * inputs;
              for (let i = start; i < start + 3 * inputs; i++, k += outputs) {
                const u = src[i], v = src[i + next];
                const k0 = weights[k], k1 = weights[k + 1], k2 = weights[k + 2], k3 = weights[k + 3];
                a += k0 * u; b += k1 * u; c += k2 * u; d += k3 * u;
                e += k0 * v; f += k1 * v; g += k2 * v; h2 += k3 * v;
              }
            }
            const pixel = y * w + x;
            let j = last ? o * w * h + pixel * 4 : pixel * outputs + o;
            dst[j] = last || a > 0 ? a : a * 0.1;
            dst[j + 1] = last || b > 0 ? b : b * 0.1;
            dst[j + 2] = last || c > 0 ? c : c * 0.1;
            dst[j + 3] = last || d > 0 ? d : d * 0.1;
            if (next) {
              j += last ? 4 : outputs;
              dst[j] = last || e > 0 ? e : e * 0.1;
              dst[j + 1] = last || f > 0 ? f : f * 0.1;
              dst[j + 2] = last || g > 0 ? g : g * 0.1;
              dst[j + 3] = last || h2 > 0 ? h2 : h2 * 0.1;
            }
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

/** Batch a varying alpha mask below RGB. Valid convolution discards the inter-image border on both sides. */
function withCoverage(rgba: Float32Array) {
  for (let i = 7; i < rgba.length; i += 4) {
    if (rgba[i] === rgba[3]) continue;
    const pair = new Float32Array(2 * rgba.length);
    pair.set(rgba);
    for (let p = 0, j = rgba.length; p < rgba.length; p += 4, j += 4) {
      pair[j] = pair[j + 1] = pair[j + 2] = rgba[p + 3];
    }
    return pair;
  }
  return rgba;
}

/** Shared CPU/WebGL reconstruction. Match the training skip, ridge envelope and PixelShuffle phase order. */
export function reconstructNative(rgba: Float32Array, width: number, height: number, scale: NativeScale, convolve: Convolve) {
  const input = withCoverage(rgba);
  const delta = convolve(input, width, input === rgba ? height : height * 2, scale);
  const w = width - 2 * RADIUS, h = height - 2 * RADIUS;
  const phases = scale * scale;
  const channel = delta.length / 3, plane = channel * 4 / phases;
  const pixels = new Float32Array(w * h * phases * 4);
  const coverage = new Float32Array(phases);
  const stride = width * 4;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const center = ((y + RADIUS) * width + x + RADIUS) * 4;
      let changingAlpha = false;
      for (let c = 3; c >= 0; c--) {
        const p = center + c;
        const m = rgba[p], left = rgba[p - 4], right = rgba[p + 4], top = rgba[p - stride], bottom = rgba[p + stride];
        const lo = Math.min(m, left, right, top, bottom, rgba[p - stride - 4], rgba[p - stride + 4], rgba[p + stride - 4], rgba[p + stride + 4]);
        const hi = Math.max(m, left, right, top, bottom, rgba[p - stride - 4], rgba[p - stride + 4], rgba[p + stride - 4], rgba[p + stride + 4]);
        // A two-sided ridge can regain contrast. Single steps and flat fields have zero allowance.
        const cap = 0.35 * (hi - lo);
        const dark = Math.max(0, Math.max(Math.min(left, right), Math.min(top, bottom)) - m);
        const light = Math.max(0, m - Math.min(Math.max(left, right), Math.max(top, bottom)));
        const floor = Math.max(0, lo - Math.min(cap, dark));
        const ceiling = Math.min(c === 3 ? 1 : rgba[center + 3], hi + Math.min(cap, light));
        if (c === 3) changingAlpha = lo !== hi;
        for (let q = 0; q < phases; q++) {
          const sx = q % scale, sy = Math.floor(q / scale);
          const fx = (sx + 0.5) / scale - 0.5, fy = (sy + 0.5) / scale - 0.5;
          const dx = fx < 0 ? -4 : 4, dy = fy < 0 ? -stride : stride;
          const a = Math.abs(fx), b = Math.abs(fy);
          const skip = (1 - b) * ((1 - a) * m + a * rgba[p + dx]) + b * ((1 - a) * rgba[p + dy] + a * rgba[p + dx + dy]);
          const dst = ((y * scale + sy) * w * scale + x * scale + sx) * 4;
          const i = (q >> 2) * plane + (y * w + x) * 4 + (q & 3);
          if (c === 3) {
            const j = i + height * w * 4;
            const change = changingAlpha && skip > 0 ? (delta[j] + delta[channel + j] + delta[2 * channel + j]) / 3 : 0;
            const alpha = Math.max(floor, Math.min(ceiling, skip + change));
            pixels[dst + 3] = alpha;
            coverage[q] = skip > 0 ? alpha / skip : 0;
          } else {
            pixels[dst + c] = changingAlpha ? skip * coverage[q]
              : Math.max(floor, Math.min(ceiling, skip + delta[c * channel + i]));
          }
        }
      }
    }
  }
  return pixels;
}
