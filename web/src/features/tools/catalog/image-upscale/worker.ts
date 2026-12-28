import { cpuConvolution, decodeModel, type Convolve } from './cnn';
import { createAccelerator, type Accelerator } from './gpu';
import { TILE, upscale, type Mode, type Raster, type Scale, type Tile } from './logic';

export type Request = { src: Raster; mode: Mode; scale: Scale; weights?: string };
export type Reply =
  | { type: 'tile'; tile: Tile; gpu: boolean }
  | { type: 'done'; ms: number }
  | { type: 'error' };

let gpu: Accelerator | undefined;
let tiles: Generator<Tile>;
let start = 0;

function release() {
  gpu?.dispose();
  gpu = undefined;
}

function begin({ src, mode, scale, weights }: Request) {
  start = performance.now();
  let convolve: Convolve | undefined;
  if (weights) {
    const layers = decodeModel(weights);
    const cpu = cpuConvolution(layers);
    try {
      gpu = createAccelerator(layers);
    } catch (error) {
      console.warn('WebGL2 initialization failed; using CPU', error);
    }
    convolve = (pixels, w, h) => {
      if (gpu) {
        try {
          return gpu.convolve(pixels, w, h);
        } catch (error) {
          console.warn('WebGL2 unavailable; continuing on CPU', error);
          release();
        }
      }
      return cpu(pixels, w, h);
    };
  }
  // Use smaller tiles on the CPU fallback to keep cancellation latency responsive.
  const size = convolve && !gpu ? (scale === 2 ? 96 : 48) : TILE;
  return upscale(src, mode, scale, convolve, size);
}

// Demand-driven pull protocol: main thread paints each tile before requesting 'next', bounding memory and releasing WebGL2 immediately on cancel.
self.onmessage = ({ data }: MessageEvent<Request | 'next' | 'cancel'>) => {
  try {
    if (data === 'cancel') {
      release();
      self.close();
      return;
    }
    if (data !== 'next') tiles = begin(data);
    const next = tiles.next();
    if (next.done) {
      release();
      self.postMessage({ type: 'done', ms: Math.round(performance.now() - start) } satisfies Reply);
      self.close();
    } else {
      const tile = next.value;
      self.postMessage({ type: 'tile', tile, gpu: Boolean(gpu) } satisfies Reply, { transfer: [tile.data.buffer] });
    }
  } catch (error) {
    release();
    console.error('Upscale worker failed', error);
    self.postMessage({ type: 'error' } satisfies Reply);
    self.close();
  }
};
