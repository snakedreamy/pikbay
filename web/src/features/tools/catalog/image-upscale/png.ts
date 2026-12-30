// Zero-dependency streaming PNG encoder backed by browser-native WHATWG CompressionStream('deflate') (RFC 1950 zlib).
// Encodes arbitrarily large (up to 32,768 px / 400 MP) images strip-by-strip without allocating a full-frame RGBA buffer.

import { makePngChunk } from '../../../../lib/png-chunk';

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

export interface StreamingPngWriter {
  /** Pushes a full-width horizontal RGBA strip (`width * rows * 4` bytes) in top-to-bottom order. */
  writeStrip(rgba: Uint8Array | Uint8ClampedArray, rows: number): Promise<void>;
  /** Flushes remaining zlib deflate blocks and returns the complete `image/png` Blob. */
  finish(): Promise<Blob>;
  /** Aborts the underlying compression stream immediately on cancellation. */
  abort(): void;
}

export function createStreamingPngWriter(width: number, height: number): StreamingPngWriter {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError('Invalid PNG dimensions');
  }
  if (typeof CompressionStream === 'undefined') {
    throw new Error('CompressionStream unavailable');
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // Truecolor RGBA

  const parts: BlobPart[] = [PNG_SIGNATURE, makePngChunk('IHDR', ihdr)];
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const reader = cs.readable.getReader();

  let rowsWritten = 0;
  let aborted = false;

  const pumpPromise = (async () => {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!aborted && value && value.byteLength > 0) {
        parts.push(makePngChunk('IDAT', value));
      }
    }
  })();

  const rowBytes = width * 4;
  const filteredStride = 1 + rowBytes;

  return {
    async writeStrip(rgba: Uint8Array | Uint8ClampedArray, rows: number): Promise<void> {
      if (aborted) return;
      if (rows < 1 || rgba.length < rows * rowBytes || rowsWritten + rows > height) {
        throw new RangeError('Invalid PNG strip dimensions');
      }
      // Apply PNG Filter Type 1 (Sub: byte[x] - byte[x - 4]) per scanline for high compression ratio
      const filtered = new Uint8Array(rows * filteredStride);
      for (let r = 0; r < rows; r++) {
        const srcBase = r * rowBytes;
        const dstBase = r * filteredStride;
        filtered[dstBase] = 1; // Sub filter
        filtered[dstBase + 1] = rgba[srcBase]!;
        filtered[dstBase + 2] = rgba[srcBase + 1]!;
        filtered[dstBase + 3] = rgba[srcBase + 2]!;
        filtered[dstBase + 4] = rgba[srcBase + 3]!;
        for (let i = 4; i < rowBytes; i++) {
          filtered[dstBase + 1 + i] = (rgba[srcBase + i]! - rgba[srcBase + i - 4]!) & 0xff;
        }
      }
      rowsWritten += rows;
      await writer.write(filtered);
    },

    async finish(): Promise<Blob> {
      if (rowsWritten !== height) {
        throw new Error(`Incomplete PNG rows: ${rowsWritten}/${height}`);
      }
      await writer.close();
      await pumpPromise;
      parts.push(makePngChunk('IEND', new Uint8Array(0)));
      return new Blob(parts, { type: 'image/png' });
    },

    abort(): void {
      aborted = true;
      void writer.abort().catch(() => {});
      void reader.cancel().catch(() => {});
    },
  };
}
