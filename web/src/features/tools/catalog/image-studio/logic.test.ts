import { describe, expect, it } from 'vitest';
import {
  applyImageEnhancementToRgba,
  applyRedactionBoxesToRgba,
  detectImageFormat,
  injectDemoGpsExifIntoJpeg,
  inspectImageMetadata,
  stripImageMetadataLossless,
} from './logic';

function buildMinimalJpeg(): Uint8Array {
  // Minimal valid JPEG container: SOI + SOF0 (64x48) + SOS + dummy entropy + EOI
  return new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x30, 0x00, 0x40, 0x01, 0x01, 0x11, 0x00, // SOF0 64x48
    0xff, 0xfe, 0x00, 0x09, 0x53, 0x65, 0x63, 0x72, 0x65, 0x74, 0x21, // COM "Secret!"
    0xff, 0xda, 0x00, 0x04, 0x00, 0x00, 0xab, 0xcd, // SOS + entropy bytes
    0xff, 0xd9, // EOI
  ]);
}

function buildMinimalPngWithMeta(): Uint8Array {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const makeChunk = (type: string, data: number[]) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, 0x12345678, false); // stub CRC
    return out;
  };
  const ihdr = makeChunk('IHDR', [0, 0, 0, 120, 0, 0, 0, 80, 8, 6, 0, 0, 0]);
  const text = makeChunk('tEXt', Array.from(new TextEncoder().encode('Author\0Alice')));
  const idat = makeChunk('IDAT', [0x78, 0x9c, 0x01, 0x00]);
  const iend = makeChunk('IEND', []);

  const total = sig.length + ihdr.length + text.length + idat.length + iend.length;
  const buf = new Uint8Array(total);
  let off = 0;
  for (const part of [new Uint8Array(sig), ihdr, text, idat, iend]) {
    buf.set(part, off);
    off += part.length;
  }
  return buf;
}

describe('image-studio logic', () => {
  it('detects JPEG EXIF camera & GPS coordinates and strips metadata losslessly without touching scan bytes', () => {
    const baseJpeg = buildMinimalJpeg();
    const withExif = injectDemoGpsExifIntoJpeg(baseJpeg);

    expect(detectImageFormat(withExif)).toBe('jpeg');
    const report = inspectImageMetadata(withExif);
    expect(report.width).toBe(64);
    expect(report.height).toBe(48);
    expect(report.hasExif).toBe(true);
    expect(report.hasGps).toBe(true);
    expect(report.hasTextChunks).toBe(true);
    expect(report.make).toBe('PikbayLab');
    expect(report.model).toBe('DemoCam Pro');
    expect(report.gpsLatitude).toBeCloseTo(31.230417, 4);
    expect(report.gpsLongitude).toBeCloseTo(121.4737, 4);

    const stripped = stripImageMetadataLossless(withExif);
    expect(stripped).not.toBeNull();
    const afterReport = inspectImageMetadata(stripped!);
    expect(afterReport.hasExif).toBe(false);
    expect(afterReport.hasGps).toBe(false);
    expect(afterReport.hasTextChunks).toBe(false);
    expect(afterReport.width).toBe(64);
    expect(afterReport.height).toBe(48);
    // Compressed entropy tail (0xAB, 0xCD, 0xFF, 0xD9) must remain bit-identical
    expect(Array.from(stripped!.slice(-4))).toEqual([0xab, 0xcd, 0xff, 0xd9]);

    // Portrait smartphone photo (Orientation = 6) keeps upright orientation while wiping all GPS/device fields
    const portraitJpeg = injectDemoGpsExifIntoJpeg(baseJpeg, 6);
    const strippedPortrait = stripImageMetadataLossless(portraitJpeg);
    expect(strippedPortrait).not.toBeNull();
    const portraitAfter = inspectImageMetadata(strippedPortrait!);
    expect(portraitAfter.orientation).toBe(6);
    expect(portraitAfter.hasGps).toBe(false);
    expect(portraitAfter.make).toBe('');
    expect(portraitAfter.model).toBe('');
    expect(portraitAfter.hasTextChunks).toBe(false);
  });

  it('inspects and strips PNG text/metadata chunks while preserving IHDR and IDAT', () => {
    const png = buildMinimalPngWithMeta();
    const before = inspectImageMetadata(png);
    expect(before.format).toBe('png');
    expect(before.width).toBe(120);
    expect(before.height).toBe(80);
    expect(before.hasTextChunks).toBe(true);

    const stripped = stripImageMetadataLossless(png);
    expect(stripped).not.toBeNull();
    const after = inspectImageMetadata(stripped!);
    expect(after.hasTextChunks).toBe(false);
    expect(after.width).toBe(120);
    expect(after.height).toBe(80);
  });

  it('applies pixelate/solid redaction boxes and CAS / document scan enhancement kernels cleanly', () => {
    const w = 32;
    const h = 32;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      const v = (i * 37) & 0xff;
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = 200;
      rgba[i * 4 + 2] = 255 - v;
      rgba[i * 4 + 3] = 255;
    }

    applyImageEnhancementToRgba(rgba, w, h, 'cas_sharpen');
    applyImageEnhancementToRgba(rgba, w, h, 'doc_scan');

    applyRedactionBoxesToRgba(rgba, w, h, [
      { id: '1', x: 0, y: 0, w: 0.5, h: 0.5, style: 'solid' },
      { id: '2', x: 0.5, y: 0.5, w: 0.5, h: 0.5, style: 'pixelate' },
    ]);

    // Top-left solid redaction pixel
    expect(rgba[0]).toBe(12);
    expect(rgba[1]).toBe(14);
    expect(rgba[2]).toBe(17);
  });
});
