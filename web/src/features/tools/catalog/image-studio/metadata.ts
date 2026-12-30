import { makePngChunk } from '../../../../lib/png-chunk';
import { buildTiff, jpegExif, type SyntheticMetadata } from './exif';
import { jpegSegments } from './jpeg';
import { asciiAt, inspectImageMetadata, type ExifPrivacyReport } from './logic';

function join(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

// Preserve display orientation without copying the original IFD, offsets or thumbnail.
function orientationTiff(orientation: number) {
  return new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0,
    orientation, 0, 0, 0, 0, 0, 0, 0]);
}

function rewriteJpeg(bytes: Uint8Array, tiff?: Uint8Array) {
  const parts = [bytes.subarray(0, 2)];
  if (tiff) parts.push(jpegExif(tiff));
  for (const { start, marker, end } of jpegSegments(bytes)) {
    if (marker === 0xfe) continue;
    if (marker >= 0xe0 && marker <= 0xef) {
      // APP0 thumbnails, JFXX, secondary images, XMP and vendor records are not pixel data.
      const payload = bytes.subarray(start + 4, end);
      if (marker === 0xe0 && payload.length >= 14 && asciiAt(payload, 0, 5) === 'JFIF\0') {
        parts.push(new Uint8Array([255, 224, 0, 16]), payload.subarray(0, 12), new Uint8Array(2));
        continue;
      }
      const icc = marker === 0xe2 && asciiAt(payload, 0, 12) === 'ICC_PROFILE\0';
      const adobe = marker === 0xee && payload.length === 12 && asciiAt(payload, 0, 5) === 'Adobe';
      if (!icc && !adobe) continue;
    }
    parts.push(bytes.subarray(start, end));
    if (marker === 0xd9) return join(parts);
  }
  return null;
}

const PNG_IMAGE_CHUNKS = new Set([
  'PLTE', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'bKGD', 'pHYs', 'cICP', 'mDCV',
  'cLLI', 'acTL', 'fcTL', 'fdAT', 'IDAT',
]);

function rewritePng(bytes: Uint8Array, dv: DataView, tiff?: Uint8Array) {
  const parts = [bytes.subarray(0, 8)];
  let pixels = false;
  for (let pos = 8; pos + 12 <= bytes.length;) {
    const length = dv.getUint32(pos);
    const end = pos + length + 12;
    if (end > bytes.length) return null;
    const tag = asciiAt(bytes, pos + 4, 4);
    if (pos === 8) {
      if (tag !== 'IHDR' || length !== 13) return null;
      parts.push(bytes.subarray(pos, end));
      if (tiff) parts.push(makePngChunk('eXIf', tiff));
    } else if (tag === 'IEND') {
      return pixels && !length ? join([...parts, bytes.subarray(pos, end)]) : null;
    } else if (PNG_IMAGE_CHUNKS.has(tag)) {
      if (tag === 'IDAT') pixels = true;
      parts.push(bytes.subarray(pos, end));
    } else if (!(bytes[pos + 4] & 0x20)) return null; // Unknown critical chunk
    pos = end;
  }
  return null;
}

function webpChunk(tag: string, payload: Uint8Array) {
  const block = new Uint8Array(8 + payload.length + (payload.length & 1));
  block.set(new TextEncoder().encode(tag));
  new DataView(block.buffer).setUint32(4, payload.length, true);
  block.set(payload, 8);
  return block;
}

/** An animation frame may carry unknown chunks after its pixel data. Never copy them verbatim. */
function cleanWebpFrame(bytes: Uint8Array, dv: DataView, start: number, end: number) {
  let pos = start + 16;
  if (pos + 8 > end) return null;
  if (asciiAt(bytes, pos, 4) === 'ALPH') {
    const length = dv.getUint32(pos + 4, true);
    pos += 8 + length + (length & 1);
  }
  if (pos + 8 > end || !['VP8 ', 'VP8L'].includes(asciiAt(bytes, pos, 4))) return null;
  const size = dv.getUint32(pos + 4, true);
  const pixelEnd = pos + 8 + size + (size & 1);
  if (pixelEnd > end) return null;
  return webpChunk('ANMF', bytes.subarray(start, pixelEnd));
}

function rewriteWebp(bytes: Uint8Array, dv: DataView, report: ExifPrivacyReport, tiff?: Uint8Array) {
  const end = dv.getUint32(4, true) + 8;
  if (end > bytes.length || !report.width || !report.height) return null;
  const parts: Uint8Array[] = [bytes.subarray(0, 12)];
  let flags = tiff ? 8 : 0;
  let pixels = false;
  let extended = false;
  let pos = 12;
  while (pos + 8 <= end) {
    const tag = asciiAt(bytes, pos, 4);
    const size = dv.getUint32(pos + 4, true);
    const next = pos + 8 + size + (size & 1);
    if (next > end) return null;
    if (tag === 'VP8X') {
      if (pos !== 12 || size !== 10) return null;
      extended = true;
      flags |= bytes[pos + 8] & 0x12;
    } else if (tag === 'ANMF') {
      const frame = cleanWebpFrame(bytes, dv, pos + 8, pos + 8 + size);
      if (!frame || !extended) return null;
      pixels = true;
      parts.push(frame);
    } else if (['ICCP', 'ANIM', 'ALPH', 'VP8 ', 'VP8L'].includes(tag)) {
      if (tag === 'ANIM' && size !== 6) return null;
      if (tag === 'ICCP') flags |= 0x20;
      if (tag === 'ALPH' || (tag === 'VP8L' && size >= 5 && bytes[pos + 12] & 16)) flags |= 0x10;
      if (tag === 'VP8 ' || tag === 'VP8L') pixels = true;
      parts.push(bytes.subarray(pos, pos + 8 + size));
      if (size & 1) parts.push(new Uint8Array(1));
    }
    pos = next;
  }
  if (pos !== end || !pixels) return null;
  if (extended || tiff) {
    const header = new Uint8Array(10);
    header[0] = flags;
    for (let i = 0; i < 3; i++) {
      header[4 + i] = (report.width - 1) >>> (8 * i);
      header[7 + i] = (report.height - 1) >>> (8 * i);
    }
    parts.splice(1, 0, webpChunk('VP8X', header));
  }
  if (tiff) parts.push(webpChunk('EXIF', tiff));
  const out = join(parts);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

/** Rebuild from image/colour chunks only, then verify the actual output before offering a file. */
export function stripImageMetadataLossless(bytes: Uint8Array, profile?: SyntheticMetadata) {
  const source = inspectImageMetadata(bytes, false);
  if (!source.supportsLosslessStrip) return null;
  const orientation = source.orientation && source.orientation >= 2 && source.orientation <= 8
    ? source.orientation : 1;
  const tiff = profile ? buildTiff(orientation, profile) : orientation > 1 ? orientationTiff(orientation) : undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const output = source.format === 'jpeg' ? rewriteJpeg(bytes, tiff)
    : source.format === 'png' ? rewritePng(bytes, view, tiff) : rewriteWebp(bytes, view, source, tiff);
  if (!output) return null;
  const check = inspectImageMetadata(output, false);
  if (!check.supportsLosslessStrip || check.format !== source.format || check.width !== source.width ||
      check.height !== source.height || check.trailingBytes || check.hasTextChunks || check.hasXmp ||
      check.hasIptc || check.hasEmbeddedThumbnail || check.hasMakerNote || check.serialNumber ||
      check.hostComputer || check.hasExif !== Boolean(tiff) || (check.orientation ?? 1) !== orientation) return null;
  if (!profile) return check.hasGps ? null : output;
  if (check.gpsLatitude === null || check.gpsLongitude === null ||
      Math.abs(check.gpsLatitude - profile.latitude) > 0.000001 ||
      Math.abs(check.gpsLongitude - profile.longitude) > 0.000001 ||
      check.model !== profile.device || check.artist !== profile.author || check.dateTimeOriginal !== profile.time) return null;
  return output;
}
