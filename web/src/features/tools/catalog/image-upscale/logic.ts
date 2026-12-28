import { RADIUS, reconstructNative, type Convolve } from './cnn';
import { reduceToTriple, spatial, SPATIAL_HALO } from './spatial';

export const MODES = ['art', 'photo', 'spatial', 'pixel'] as const;
export const SCALES = [2, 3, 4, 8, 16] as const;
export type Mode = (typeof MODES)[number];
export type Scale = (typeof SCALES)[number];
export type Raster = { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> };
export type Tile = Raster & { x: number; y: number };

export const MAX_BYTES = 256 * 1024 * 1024; // 256 MiB input cap
/** Native browser 2D `<canvas>` ceiling supporting all export formats (PNG / WebP / JPEG). */
export const MAX_CANVAS_SIDE = 16_384;
export const MAX_CANVAS_PIXELS = 200_000_000;
/** Giant-image streaming PNG ceiling (up to 32,768 px per side / 400 megapixels). */
export const MAX_SIDE = 32_768;
export const MAX_PIXELS = 400_000_000;
export const TILE = 192;

/** Bound both the first pass and any second pass to TILE valid input pixels per axis. */
export function maxTileForScale(scale: Scale): number {
  return scale > 4 ? TILE / 4 : TILE;
}

/** Checked before job start and inside the worker entry point to reject malformed buffers or unsafe output sizes. */
export function fits(width: number, height: number, scale: Scale): boolean {
  return (
    SCALES.includes(scale) &&
    [width, height].every((v) => Number.isInteger(v) && v > 0 && v * scale <= MAX_SIDE) &&
    width * height * scale * scale <= MAX_PIXELS
  );
}

/** True when the target dimensions fit inside a native browser `<canvas>` for direct WebP / JPEG / PNG encoding. */
export function fitsCanvas(width: number, height: number, scale: Scale): boolean {
  return (
    fits(width, height, scale) &&
    width * scale <= MAX_CANVAS_SIDE &&
    height * scale <= MAX_CANVAS_SIDE &&
    width * height * scale * scale <= MAX_CANVAS_PIXELS
  );
}

/** Sniffs magic bytes for supported bitmap formats rather than trusting caller-supplied MIME types or extensions. */
export function rasterType(header: Uint8Array): string | undefined {
  const tag = String.fromCharCode(...header.subarray(0, 12));
  if (tag.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (tag.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (tag.startsWith('RIFF') && tag.slice(8) === 'WEBP') return 'image/webp';
}

/** Lanczos needs four 4× pixels; a second CNN needs RADIUS pixels on the 4× grid. */
export function cnnSourceHalo(scale: Scale): number {
  return RADIUS + (scale === 3 ? 1 : scale > 4 ? RADIUS / 4 : 0);
}

function padded(src: Raster, x: number, y: number, width: number, height: number, halo: number) {
  const pixels = new Float32Array(width * height * 4);
  let dest = 0;
  for (let j = 0; j < height; j++) {
    const row = Math.min(src.height - 1, Math.max(0, y + j - halo)) * src.width;
    for (let i = 0; i < width; i++) {
      const p = (row + Math.min(src.width - 1, Math.max(0, x + i - halo))) * 4;
      const alpha = src.data[p + 3] / 255;
      for (let c = 0; c < 3; c++) pixels[dest++] = (src.data[p + c] * alpha) / 255;
      pixels[dest++] = alpha;
    }
  }
  return pixels;
}

function reconstruct(
  src: Raster,
  x: number,
  y: number,
  w: number,
  h: number,
  scale: Scale,
  convolve?: Convolve
) {
  const halo = !convolve ? SPATIAL_HALO : cnnSourceHalo(scale);
  const width = w + halo * 2, height = h + halo * 2;
  const input = padded(src, x, y, width, height, halo);
  if (!convolve) return spatial(input, width, height, scale);

  const first = reconstructNative(input, width, height, scale === 2 ? 2 : 4, convolve);
  if (scale === 3) return reduceToTriple(first, w, h);
  if (scale <= 4) return first;
  return reconstructNative(first, 4 * w + 2 * RADIUS, 4 * h + 2 * RADIUS, scale === 8 ? 2 : 4, convolve);
}

/** Yields tile-by-tile RGBA buffers in row-major order without retaining full-frame float intermediates. */
export function* upscale(
  src: Raster,
  mode: Mode,
  scale: Scale,
  convolve?: Convolve,
  tileSize = maxTileForScale(scale)
): Generator<Tile> {
  const capTile = maxTileForScale(scale);
  if (
    !fits(src.width, src.height, scale) ||
    src.data.length !== src.width * src.height * 4 ||
    !MODES.includes(mode) ||
    !Number.isInteger(tileSize) ||
    tileSize < 1 ||
    tileSize > capTile ||
    (mode === 'art' || mode === 'photo') !== Boolean(convolve)
  ) {
    throw new RangeError('Invalid upscale request');
  }
  for (let y = 0; y < src.height; y += tileSize) {
    for (let x = 0; x < src.width; x += tileSize) {
      const w = Math.min(tileSize, src.width - x);
      const h = Math.min(tileSize, src.height - y);
      const width = w * scale;
      const height = h * scale;
      const data = new Uint8ClampedArray(width * height * 4);
      if (mode === 'pixel') {
        const from = new Uint32Array(src.data.buffer, src.data.byteOffset, src.data.length / 4);
        const to = new Uint32Array(data.buffer);
        for (let j = 0; j < height; j++) {
          const row = (y + Math.floor(j / scale)) * src.width + x;
          for (let i = 0; i < width; i++) to[j * width + i] = from[row + Math.floor(i / scale)];
        }
      } else {
        const pixels = reconstruct(src, x, y, w, h, scale, convolve);
        for (let i = 0; i < pixels.length; i += 4) {
          const a = pixels[i + 3];
          data[i + 3] = a * 255;
          if (data[i + 3]) {
            for (let c = 0; c < 3; c++) data[i + c] = (pixels[i + c] * 255) / a;
          }
        }
      }
      yield { x: x * scale, y: y * scale, width, height, data };
    }
  }
}
