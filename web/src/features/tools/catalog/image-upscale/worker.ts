import { cpuConvolution, decodeModel, type Convolve } from './cnn';
import { createAccelerator, type Accelerator, type Backend } from './gpu';
import {
  maxTileForScale,
  upscale,
  type Mode,
  type Raster,
  type Scale,
  type Tile,
} from './logic';
import { createStreamingPngWriter, type StreamingPngWriter } from './png';

export type Request = {
  src: Raster;
  mode: Mode;
  scale: Scale;
  weights?: string;
  streamPng?: boolean;
};

export type Reply =
  | { type: 'backend'; backend: Backend }
  | { type: 'tile'; tile: Tile }
  | { type: 'done'; ms: number; blob?: Blob }
  | { type: 'error' };

let gpu: Accelerator | undefined;
let pngWriter: StreamingPngWriter | undefined;
let stripBuf: Uint8Array | undefined;
let stripHeight = 0;
let outWidth = 0;
let tiles: Generator<Tile>;
let start = 0;

function release(abortPng = false) {
  gpu?.dispose();
  gpu = undefined;
  if (abortPng) pngWriter?.abort();
  pngWriter = undefined;
  stripBuf = undefined;
  stripHeight = 0;
}

function begin({ src, mode, scale, weights, streamPng }: Request) {
  start = performance.now();
  outWidth = src.width * scale;
  const outHeight = src.height * scale;

  let convolve: Convolve | undefined;
  const backend: Backend = { reason: 'cpuMode' };
  const notify = () => self.postMessage({ type: 'backend', backend } satisfies Reply);
  if (weights) {
    const model = decodeModel(weights);
    const cpu = cpuConvolution(model);
    try {
      gpu = createAccelerator(model, backend);
    } catch (error) {
      console.warn('WebGL2 initialization failed; using CPU', error);
    }
    convolve = (pixels, w, h, nativeScale) => {
      if (gpu) {
        try {
          return gpu.convolve(pixels, w, h, nativeScale);
        } catch (error) {
          console.warn('WebGL2 unavailable; continuing on CPU', error);
          gpu?.dispose();
          gpu = undefined;
          backend.reason ??= 'gpuRun';
          notify();
        }
      }
      return cpu(pixels, w, h, nativeScale);
    };
  }

  notify();
  const maxTile = maxTileForScale(scale);
  // Keep the largest valid CPU pass at 64 × 64, including the second pass at 8× and 16×.
  const cpuTile = scale <= 4 ? 64 : 16;
  const size = convolve && !gpu ? Math.min(maxTile, cpuTile) : maxTile;

  if (streamPng) {
    pngWriter = createStreamingPngWriter(outWidth, outHeight);
  }

  return upscale(src, mode, scale, convolve, size);
}

async function copyTileIntoStrip(tile: Tile): Promise<void> {
  if (!pngWriter) return;
  if (!stripBuf || stripHeight !== tile.height) {
    stripBuf = new Uint8Array(outWidth * tile.height * 4);
    stripHeight = tile.height;
  }
  const rowStride = outWidth * 4;
  const tileRowBytes = tile.width * 4;
  for (let r = 0; r < tile.height; r++) {
    stripBuf.set(
      tile.data.subarray(r * tileRowBytes, (r + 1) * tileRowBytes),
      r * rowStride + tile.x * 4
    );
  }
  if (tile.x + tile.width === outWidth) {
    await pngWriter.writeStrip(stripBuf, tile.height);
  }
}

// Demand-driven pull protocol: main thread paints each tile before requesting 'next', bounding memory.
self.onmessage = async ({ data }: MessageEvent<Request | 'next'>) => {
  try {
    if (data !== 'next') tiles = begin(data);
    const next = tiles.next();
    if (next.done) {
      const blob = pngWriter ? await pngWriter.finish() : undefined;
      release(false);
      self.postMessage({
        type: 'done',
        ms: Math.round(performance.now() - start),
        blob,
      } satisfies Reply);
      self.close();
    } else {
      const tile = next.value;
      await copyTileIntoStrip(tile);
      self.postMessage({ type: 'tile', tile } satisfies Reply, {
        transfer: [tile.data.buffer],
      });
    }
  } catch (error) {
    release(true);
    console.error('Upscale worker failed', error);
    self.postMessage({ type: 'error' } satisfies Reply);
    self.close();
  }
};
