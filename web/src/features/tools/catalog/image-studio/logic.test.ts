import { describe, expect, it } from 'vitest';
import { applyImageEnhancementToRgba } from '../../../../lib/image-enhance';
import { applyRedactionBoxesToRgba } from '../../../../lib/image-redaction';
import { detectImageFormat, inspectImageMetadata } from './logic';
import { generateMetadata, injectDemoGpsExifIntoJpeg } from './exif';
import { stripImageMetadataLossless } from './metadata';

function buildMinimalJpeg(width = 64, height = 48): Uint8Array {
  // Minimal valid JPEG container: SOI + SOF0 (8-bit YCbCr 4:2:0) + COM + SOS + dummy entropy + EOI
  return new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xc0, 0x00, 0x11, 0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, // 3 components -> Y 2x2, Cb 1x1, Cr 1x1 (4:2:0)
    0xff, 0xfe, 0x00, 0x09, 0x53, 0x65, 0x63, 0x72, 0x65, 0x74, 0x21, // COM "Secret!"
    0xff, 0xda, 0x00, 0x04, 0x00, 0x00, 0xab, 0xcd, // SOS + entropy bytes
    0xff, 0xd9, // EOI
  ]);
}

function buildMinimalPngWithMetaAndAi(): Uint8Array {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const makeChunk = (type: string, data: number[]) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, 0x12345678, false);
    return out;
  };
  const ihdr = makeChunk('IHDR', [0, 0, 0, 120, 0, 0, 0, 80, 8, 6, 0, 0, 0]);
  const phys = makeChunk('pHYs', [0, 0, 0x2e, 0x23, 0, 0, 0x2e, 0x23, 1]); // ~300 DPI
  const author = makeChunk('tEXt', Array.from(new TextEncoder().encode('Author\0Alice')));
  const aiParams = makeChunk(
    'tEXt',
    Array.from(
      new TextEncoder().encode('parameters\0masterpiece landscape\nNegative prompt: blur\nSteps: 28')
    )
  );
  const idat = makeChunk('IDAT', [0x78, 0x9c, 0x01, 0x00]);
  const iend = makeChunk('IEND', []);

  const parts = [new Uint8Array(sig), ihdr, phys, author, aiParams, idat, iend];
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const buf = new Uint8Array(total);
  let off = 0;
  for (const part of parts) {
    buf.set(part, off);
    off += part.length;
  }
  return buf;
}

describe('image-studio deep forensic logic', () => {
  it('extracts full GPS telemetry, timezone, serials, MakerNote, optical exposure, subsampling, and IFD1 embedded thumbnail, then scrubs all cleanly', () => {
    const baseJpeg = buildMinimalJpeg(64, 48);
    const thumbJpeg = buildMinimalJpeg(16, 12);
    const withExif = injectDemoGpsExifIntoJpeg(baseJpeg, 1, thumbJpeg);

    expect(detectImageFormat(withExif)).toBe('jpeg');
    const report = inspectImageMetadata(withExif);

    // Container & cryptographic forensics
    expect(report.width).toBe(64);
    expect(report.height).toBe(48);
    expect(report.aspectRatio).toBe('4:3');
    expect(report.bitDepth).toBe(8);
    expect(report.compressionProfile).toBe('Baseline DCT');
    expect(report.colorMode).toBe('YCbCr');
    expect(report.chromaSubsampling).toBe('4:2:0');
    expect(report.sha256Hex).toMatch(/^[0-9A-F]{64}$/);

    // Spatio-temporal & identity privacy
    expect(report.hasExif).toBe(true);
    expect(report.hasGps).toBe(true);
    expect(report.gpsLatitude).toBeCloseTo(31.230417, 4);
    expect(report.gpsLongitude).toBeCloseTo(121.4737, 4);
    expect(report.gpsDmsFormatted).toContain('31°13′49.50″ N');
    expect(report.gpsAltitude).toBe('18.4 m');
    expect(report.gpsDirection).toBe('138.5° (T)');
    expect(report.gpsAccuracy).toBe('±3.5 m');
    expect(report.gpsUtcTimestamp).toBe('2026-12-28 07:42:19 UTC');
    expect(report.offsetTimeOriginal).toBe('+08:00');
    expect(report.cameraOwnerName).toBe('homelab-admin');
    expect(report.artist).toBe('Lab Operator');
    expect(report.hostComputer).toBe('RK3588-Workstation');

    // Hardware serials, MakerNote, optical exposure, and IFD1 hidden thumbnail
    expect(report.make).toBe('PikbayLab');
    expect(report.model).toBe('DemoCam Pro');
    expect(report.serialNumber).toBe('SN-PKB-2026-9941');
    expect(report.lensModel).toBe('24mm f/1.8 Prime OIS');
    expect(report.hasMakerNote).toBe(true);
    expect(report.makerNoteVendor).toBe('Apple iOS');
    expect(report.exposureTime).toBe('1/125 s');
    expect(report.fNumber).toBe('f/1.8');
    expect(report.iso).toBe(100);
    expect(report.focalLength).toBe('6.86 mm');
    expect(report.focalLength35mm).toBe('24 mm');
    expect(report.hasEmbeddedThumbnail).toBe(true);
    expect(report.embeddedThumbnail?.width).toBe(16);
    expect(report.embeddedThumbnail?.height).toBe(12);

    // Lossless scrub removes GPS, serials, MakerNote, comments, and embedded IFD1 thumbnail without touching entropy scan
    const stripped = stripImageMetadataLossless(withExif);
    expect(stripped).not.toBeNull();
    const afterReport = inspectImageMetadata(stripped!);
    expect(afterReport.hasExif).toBe(false);
    expect(afterReport.hasGps).toBe(false);
    expect(afterReport.hasTextChunks).toBe(false);
    expect(afterReport.hasMakerNote).toBe(false);
    expect(afterReport.hasEmbeddedThumbnail).toBe(false);
    expect(afterReport.embeddedThumbnail).toBeNull();
    expect(afterReport.offsetTimeOriginal).toBe('');
    expect(afterReport.serialNumber).toBe('');
    expect(afterReport.hostComputer).toBe('');
    expect(Array.from(stripped!.slice(-4))).toEqual([0xab, 0xcd, 0xff, 0xd9]);

    // Portrait photo (Orientation = 6) retains ONLY upright orientation while wiping thumbnail, GPS, and device identity
    const portraitJpeg = injectDemoGpsExifIntoJpeg(baseJpeg, 6, thumbJpeg);
    const strippedPortrait = stripImageMetadataLossless(portraitJpeg);
    const portraitAfter = inspectImageMetadata(strippedPortrait!);
    expect(portraitAfter.orientation).toBe(6);
    expect(portraitAfter.hasGps).toBe(false);
    expect(portraitAfter.hasEmbeddedThumbnail).toBe(false);
    expect(portraitAfter.serialNumber).toBe('');
    expect(portraitAfter.make).toBe('');
  });

  it('detects PNG author, DPI, and AI generation prompt chunks and strips sensitive chunks cleanly', () => {
    const png = buildMinimalPngWithMetaAndAi();
    const before = inspectImageMetadata(png);
    expect(before.format).toBe('png');
    expect(before.width).toBe(120);
    expect(before.height).toBe(80);
    expect(before.colorMode).toBe('RGBA');
    expect(before.dpi).toBe('300 × 300 DPI');
    expect(before.artist).toBe('Alice');
    expect(before.hasAiMetadata).toBe(true);
    expect(before.aiMetadataSummary).toContain('Negative prompt:');

    const stripped = stripImageMetadataLossless(png);
    expect(stripped).not.toBeNull();
    const after = inspectImageMetadata(stripped!);
    expect(after.hasTextChunks).toBe(false);
    expect(after.hasAiMetadata).toBe(false);
    expect(after.artist).toBe('');
    expect(after.width).toBe(120);
    expect(after.height).toBe(80);
  });

  it('keeps entropy and restart markers, but not inter-scan comments or content past EOI', () => {
    const jpeg = new Uint8Array([...buildMinimalJpeg().slice(0, -2), 255, 0, 225, 255, 208, 1,
      255, 254, 0, 5, 65, 66, 67, 255, 218, 0, 4, 0, 0, 14, 255, 217, 17, 18]);
    expect(inspectImageMetadata(jpeg).trailingBytes).toBe(2);
    const clean = stripImageMetadataLossless(jpeg)!;
    expect([...clean.slice(-15)]).toEqual([255, 0, 225, 255, 208, 1, 255, 218, 0, 4, 0, 0, 14, 255, 217]);
    expect(stripImageMetadataLossless(jpeg.slice(0, -4))).toBeNull();
    expect(stripImageMetadataLossless(buildMinimalPngWithMetaAndAi().slice(0, -1))).toBeNull();
  });

  it('writes only synthetic fields to JPEG, PNG and simple WebP and can remove them again', () => {
    const webp = new Uint8Array([82, 73, 70, 70, 18, 0, 0, 0, 87, 69, 66, 80,
      86, 80, 56, 76, 5, 0, 0, 0, 47, 1, 0, 0, 16, 0]);
    const profile = { ...generateMetadata(), latitude: -12.3456, longitude: -70.1234 };
    for (const input of [injectDemoGpsExifIntoJpeg(buildMinimalJpeg(), 6, buildMinimalJpeg()),
      buildMinimalPngWithMetaAndAi(), webp]) {
      const result = stripImageMetadataLossless(input, profile)!;
      expect(result).not.toBeNull();
      const raw = new TextDecoder().decode(result);
      expect(raw).toContain(profile.author);
      expect(raw).not.toMatch(/Lab Operator|Alice|SN-PKB|Secret!|masterpiece|Workstation/);
      const report = inspectImageMetadata(result);
      expect(report.gpsLatitude).toBeCloseTo(profile.latitude, 5);
      expect(report.hasEmbeddedThumbnail).toBe(false);
      expect(report.orientation).toBe(input === webp || report.format === 'png' ? 1 : 6);
      if (input === webp) {
        expect(result[20]).toBe(0x18);
        expect(new DataView(result.buffer).getUint32(4, true)).toBe(result.length - 8);
      }
      const cleared = stripImageMetadataLossless(result)!;
      expect(new TextDecoder().decode(cleared)).not.toContain(profile.author);
      expect(inspectImageMetadata(cleared).hasGps).toBe(false);
    }
  });

  it('removes secondary JPEG previews and private chunks inside animated WebP frames', () => {
    const jpeg = buildMinimalJpeg();
    const jfxx = new Uint8Array([255, 216, 255, 224, 0, 9, 74, 70, 88, 88, 0, 16, 65, ...jpeg.slice(2)]);
    expect(inspectImageMetadata(jfxx).hasEmbeddedThumbnail).toBe(true);
    expect(stripImageMetadataLossless(jfxx)).toEqual(stripImageMetadataLossless(jpeg));

    const chunk = (type: string, payload: number[]) => [
      ...new TextEncoder().encode(type), payload.length, 0, 0, 0, ...payload, ...(payload.length % 2 ? [0] : []),
    ];
    const wrapper = (extra: number[]) => new Uint8Array(chunk('RIFF', [
      87, 69, 66, 80, ...chunk('VP8X', [2, ...Array(9).fill(0)]), ...chunk('ANIM', Array(6).fill(0)),
      ...chunk('ANMF', [...Array(16).fill(0), ...chunk('VP8L', [47, 0, 0, 0, 0]), ...extra]),
    ]));
    const animation = wrapper(chunk('XMP ', [65, 66]));
    expect(inspectImageMetadata(animation).animated).toBe(true);
    expect(stripImageMetadataLossless(animation)).toEqual(wrapper([]));
    expect(stripImageMetadataLossless(animation.slice(0, -1))).toBeNull();
  });

  it('does not certify partial formats or suppress GIF comments', () => {
    const gif = Uint8Array.from(atob('R0lGODlhAQABAIABAAAAAP///yH+BE5PVEUALAAAAAABAAEAAAICRAEAOw=='), c => c.charCodeAt(0));
    expect(inspectImageMetadata(gif)).toMatchObject({ hasTextChunks: true, supportsLosslessStrip: false });
    expect(stripImageMetadataLossless(gif)).toBeNull();
    const secondFrame = new Uint8Array([...gif.slice(0, -1), ...gif.slice(gif.indexOf(0x2c))]);
    expect(inspectImageMetadata(secondFrame).animated).toBe(true);
  });

  it('confines blur to its box and leaves uniform colors and alpha intact', () => {
    const data = new Uint8ClampedArray(80 * 40 * 4).fill(255);
    for (let i = 0; i < 4 * 80 * 40; i += 4) data[i] = (i / 4) % 80 < 40 ? 0 : 255;
    applyRedactionBoxesToRgba(data, 80, 40, [{ id: 'a', x: 0.25, y: 0, w: 0.5, h: 1, style: 'blur' }]);
    expect(data[39 * 4]).toBeGreaterThan(0);
    expect(data[40 * 4]).toBeLessThan(255);
    expect(data[19 * 4]).toBe(0);
    expect(data[60 * 4]).toBe(255);
    expect(data.every((v, i) => i % 4 === 0 || v === 255)).toBe(true);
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

    expect(rgba[0]).toBe(12);
    expect(rgba[1]).toBe(14);
    expect(rgba[2]).toBe(17);
  });
});
