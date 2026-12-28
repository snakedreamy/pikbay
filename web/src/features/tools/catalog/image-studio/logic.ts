// Local-only binary EXIF/GPS/XMP inspector, lossless privacy scrubber, redaction & CAS enhancement engine

export const MAX_IMAGE_FILE_BYTES = 128 * 1024 * 1024; // 128 MiB
export const MAX_CANVAS_SIDE_PX = 16384; // 16K single-axis ceiling
export const MAX_CANVAS_PIXELS = 100_000_000; // 100 MP area ceiling

export type DetectedImageFormat =
  | 'jpeg'
  | 'png'
  | 'webp'
  | 'avif'
  | 'gif'
  | 'bmp'
  | 'unknown';

export type OutputMimeType = 'image/webp' | 'image/jpeg' | 'image/png' | 'image/avif';

export type RedactionStyle = 'pixelate' | 'blur' | 'solid';

export type EnhancementMode = 'none' | 'cas_sharpen' | 'doc_scan';

export interface RedactionBox {
  id: string;
  /** Normalized [0..1] coordinates relative to image width/height */
  x: number;
  y: number;
  w: number;
  h: number;
  style: RedactionStyle;
}

export interface ExifPrivacyReport {
  format: DetectedImageFormat;
  width: number | null;
  height: number | null;
  hasExif: boolean;
  hasXmp: boolean;
  hasGps: boolean;
  hasTextChunks: boolean;
  metadataBytes: number;
  supportsLosslessStrip: boolean;
  make: string;
  model: string;
  software: string;
  dateTimeOriginal: string;
  serialNumber: string;
  lensModel: string;
  orientation: number | null;
  gpsLatitude: number | null;
  gpsLongitude: number | null;
  gpsFormatted: string;
  textNotes: string[];
}

function asciiAt(bytes: Uint8Array, offset: number, len: number): string {
  if (offset < 0 || offset + len > bytes.length) return '';
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += String.fromCharCode(bytes[offset + i]!);
  }
  return out;
}

export function detectImageFormat(bytes: Uint8Array): DetectedImageFormat {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    bytes.length >= 12 &&
    asciiAt(bytes, 0, 4) === 'RIFF' &&
    asciiAt(bytes, 8, 4) === 'WEBP'
  ) {
    return 'webp';
  }
  if (bytes.length >= 12 && asciiAt(bytes, 4, 4) === 'ftyp') {
    const brand = asciiAt(bytes, 8, 4);
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1') {
      return 'avif';
    }
  }
  if (bytes.length >= 6 && (asciiAt(bytes, 0, 6) === 'GIF87a' || asciiAt(bytes, 0, 6) === 'GIF89a')) {
    return 'gif';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'bmp';
  }
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Pure binary TIFF / EXIF / GPS IFD parser (supports both II little-endian and MM big-endian)
// ---------------------------------------------------------------------------

interface ParsedTiffFields {
  make: string;
  model: string;
  software: string;
  dateTimeOriginal: string;
  serialNumber: string;
  lensModel: string;
  orientation: number | null;
  gpsLatitude: number | null;
  gpsLongitude: number | null;
}

const TIFF_TYPE_SIZES: Readonly<Record<number, number>> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  7: 1, // UNDEFINED
  9: 4, // SLONG
  10: 8, // SRATIONAL
};

function parseTiffExifBlock(tiff: Uint8Array): ParsedTiffFields | null {
  if (tiff.length < 8) return null;
  const endianTag = asciiAt(tiff, 0, 2);
  let littleEndian = false;
  if (endianTag === 'II') {
    littleEndian = true;
  } else if (endianTag === 'MM') {
    littleEndian = false;
  } else {
    return null;
  }

  const dv = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const magic = dv.getUint16(2, littleEndian);
  if (magic !== 42) return null;
  const ifd0Offset = dv.getUint32(4, littleEndian);
  if (ifd0Offset + 2 > tiff.length) return null;

  const out: ParsedTiffFields = {
    make: '',
    model: '',
    software: '',
    dateTimeOriginal: '',
    serialNumber: '',
    lensModel: '',
    orientation: null,
    gpsLatitude: null,
    gpsLongitude: null,
  };

  function readEntryDataOffset(entryPos: number, type: number, count: number): number | null {
    const unit = TIFF_TYPE_SIZES[type];
    if (!unit) return null;
    const byteCount = unit * count;
    if (byteCount <= 0 || byteCount > tiff.length) return null;
    if (byteCount <= 4) {
      return entryPos + 8;
    }
    const ptr = dv.getUint32(entryPos + 8, littleEndian);
    return ptr + byteCount <= tiff.length ? ptr : null;
  }

  function readAsciiField(entryPos: number, type: number, count: number): string {
    if (type !== 2 || count <= 0) return '';
    const off = readEntryDataOffset(entryPos, type, count);
    if (off === null) return '';
    let end = off + count;
    while (end > off && tiff[end - 1] === 0) end -= 1;
    return new TextDecoder('utf-8', { fatal: false })
      .decode(tiff.subarray(off, end))
      .trim();
  }

  function readUintValue(entryPos: number, type: number, count: number): number | null {
    if (count < 1) return null;
    const off = readEntryDataOffset(entryPos, type, count);
    if (off === null) return null;
    if (type === 3) return dv.getUint16(off, littleEndian);
    if (type === 4) return dv.getUint32(off, littleEndian);
    if (type === 1) return tiff[off] ?? null;
    return null;
  }

  function readRationalTriplet(entryPos: number, type: number, count: number): [number, number, number] | null {
    if (type !== 5 || count < 3) return null;
    const off = readEntryDataOffset(entryPos, type, count);
    if (off === null || off + 24 > tiff.length) return null;
    const vals: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 3; i += 1) {
      const num = dv.getUint32(off + i * 8, littleEndian);
      const den = dv.getUint32(off + i * 8 + 4, littleEndian);
      if (den === 0) return null;
      vals[i] = num / den;
    }
    return vals;
  }

  let exifSubIfd = 0;
  let gpsSubIfd = 0;
  let dateTimeFallback = '';

  function walkIfd(ifdOffset: number, kind: 'ifd0' | 'exif' | 'gps') {
    if (ifdOffset <= 0 || ifdOffset + 2 > tiff.length) return;
    const count = dv.getUint16(ifdOffset, littleEndian);
    if (count > 512) return;

    let gpsLatRef = 'N';
    let gpsLonRef = 'E';
    let gpsLatDms: [number, number, number] | null = null;
    let gpsLonDms: [number, number, number] | null = null;

    for (let i = 0; i < count; i += 1) {
      const pos = ifdOffset + 2 + i * 12;
      if (pos + 12 > tiff.length) break;
      const tag = dv.getUint16(pos, littleEndian);
      const type = dv.getUint16(pos + 2, littleEndian);
      const cnt = dv.getUint32(pos + 4, littleEndian);

      if (kind === 'ifd0') {
        if (tag === 0x010f) out.make = readAsciiField(pos, type, cnt);
        else if (tag === 0x0110) out.model = readAsciiField(pos, type, cnt);
        else if (tag === 0x0112) out.orientation = readUintValue(pos, type, cnt);
        else if (tag === 0x0131) out.software = readAsciiField(pos, type, cnt);
        else if (tag === 0x0132) dateTimeFallback = readAsciiField(pos, type, cnt);
        else if (tag === 0x8769) exifSubIfd = readUintValue(pos, type, cnt) ?? 0;
        else if (tag === 0x8825) gpsSubIfd = readUintValue(pos, type, cnt) ?? 0;
      } else if (kind === 'exif') {
        if (tag === 0x9003) out.dateTimeOriginal = readAsciiField(pos, type, cnt);
        else if (tag === 0xa431) out.serialNumber = readAsciiField(pos, type, cnt);
        else if (tag === 0xa434) out.lensModel = readAsciiField(pos, type, cnt);
      } else if (kind === 'gps') {
        if (tag === 0x0001) gpsLatRef = readAsciiField(pos, type, cnt).toUpperCase() || 'N';
        else if (tag === 0x0002) gpsLatDms = readRationalTriplet(pos, type, cnt);
        else if (tag === 0x0003) gpsLonRef = readAsciiField(pos, type, cnt).toUpperCase() || 'E';
        else if (tag === 0x0004) gpsLonDms = readRationalTriplet(pos, type, cnt);
      }
    }

    if (kind === 'gps' && gpsLatDms && gpsLonDms) {
      let lat = gpsLatDms[0] + gpsLatDms[1] / 60 + gpsLatDms[2] / 3600;
      let lon = gpsLonDms[0] + gpsLonDms[1] / 60 + gpsLonDms[2] / 3600;
      if (gpsLatRef === 'S') lat = -lat;
      if (gpsLonRef === 'W') lon = -lon;
      if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        out.gpsLatitude = lat;
        out.gpsLongitude = lon;
      }
    }
  }

  walkIfd(ifd0Offset, 'ifd0');
  if (exifSubIfd > 0) walkIfd(exifSubIfd, 'exif');
  if (gpsSubIfd > 0) walkIfd(gpsSubIfd, 'gps');
  if (!out.dateTimeOriginal && dateTimeFallback) {
    out.dateTimeOriginal = dateTimeFallback;
  }

  return out;
}

function formatGpsPair(lat: number | null, lon: number | null): string {
  if (lat === null || lon === null) return '';
  const latDir = lat >= 0 ? 'N' : 'S';
  const lonDir = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(6)}° ${latDir}, ${Math.abs(lon).toFixed(6)}° ${lonDir}`;
}

function applyTiffFieldsToReport(report: ExifPrivacyReport, fields: ParsedTiffFields | null) {
  if (!fields) return;
  if (fields.make) report.make = fields.make;
  if (fields.model) report.model = fields.model;
  if (fields.software) report.software = fields.software;
  if (fields.dateTimeOriginal) report.dateTimeOriginal = fields.dateTimeOriginal;
  if (fields.serialNumber) report.serialNumber = fields.serialNumber;
  if (fields.lensModel) report.lensModel = fields.lensModel;
  if (fields.orientation !== null) report.orientation = fields.orientation;
  if (fields.gpsLatitude !== null && fields.gpsLongitude !== null) {
    report.hasGps = true;
    report.gpsLatitude = fields.gpsLatitude;
    report.gpsLongitude = fields.gpsLongitude;
    report.gpsFormatted = formatGpsPair(fields.gpsLatitude, fields.gpsLongitude);
  }
}

export function inspectImageMetadata(bytes: Uint8Array): ExifPrivacyReport {
  const format = detectImageFormat(bytes);
  const report: ExifPrivacyReport = {
    format,
    width: null,
    height: null,
    hasExif: false,
    hasXmp: false,
    hasGps: false,
    hasTextChunks: false,
    metadataBytes: 0,
    supportsLosslessStrip: format === 'jpeg' || format === 'png' || format === 'webp',
    make: '',
    model: '',
    software: '',
    dateTimeOriginal: '',
    serialNumber: '',
    lensModel: '',
    orientation: null,
    gpsLatitude: null,
    gpsLongitude: null,
    gpsFormatted: '',
    textNotes: [],
  };

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (format === 'jpeg') {
    let pos = 2;
    while (pos + 4 <= bytes.length && bytes[pos] === 0xff) {
      while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
      if (pos >= bytes.length) break;
      const marker = bytes[pos]!;
      pos += 1;

      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS compressed scan
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (pos + 2 > bytes.length) break;

      const segLen = dv.getUint16(pos, false);
      if (segLen < 2 || pos + segLen > bytes.length) break;
      const payloadStart = pos + 2;
      const payloadLen = segLen - 2;
      const payload = bytes.subarray(payloadStart, payloadStart + payloadLen);

      // SOF0 / SOF1 / SOF2 frame dimensions
      if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && payloadLen >= 5) {
        report.height = dv.getUint16(payloadStart + 1, false);
        report.width = dv.getUint16(payloadStart + 3, false);
      } else if (marker === 0xe1) {
        if (payloadLen >= 6 && asciiAt(payload, 0, 6) === 'Exif\0\0') {
          report.hasExif = true;
          report.metadataBytes += segLen + 2;
          applyTiffFieldsToReport(report, parseTiffExifBlock(payload.subarray(6)));
        } else {
          const headStr = new TextDecoder('ascii').decode(payload.subarray(0, Math.min(48, payloadLen)));
          if (headStr.includes('ns.adobe.com/xap/') || headStr.includes('XMP')) {
            report.hasXmp = true;
            report.metadataBytes += segLen + 2;
          }
        }
      } else if (marker === 0xed || marker === 0xfe) {
        // APP13 (IPTC/Photoshop) or COM (Comment)
        report.hasTextChunks = true;
        report.metadataBytes += segLen + 2;
        if (marker === 0xfe && payloadLen > 0) {
          const comment = new TextDecoder('utf-8', { fatal: false })
            .decode(payload.subarray(0, Math.min(120, payloadLen)))
            .trim();
          if (comment) report.textNotes.push(`COM: ${comment}`);
        }
      }

      pos += segLen;
    }
  } else if (format === 'png') {
    let pos = 8;
    while (pos + 12 <= bytes.length) {
      const chunkLen = dv.getUint32(pos, false);
      const chunkType = asciiAt(bytes, pos + 4, 4);
      const dataStart = pos + 8;
      const chunkTotal = 12 + chunkLen;
      if (dataStart + chunkLen + 4 > bytes.length) break;

      if (chunkType === 'IHDR' && chunkLen >= 8) {
        report.width = dv.getUint32(dataStart, false);
        report.height = dv.getUint32(dataStart + 4, false);
      } else if (chunkType === 'eXIf') {
        report.hasExif = true;
        report.metadataBytes += chunkTotal;
        const raw = bytes.subarray(dataStart, dataStart + chunkLen);
        const tiffSlice =
          raw.length >= 6 && asciiAt(raw, 0, 6) === 'Exif\0\0' ? raw.subarray(6) : raw;
        applyTiffFieldsToReport(report, parseTiffExifBlock(tiffSlice));
      } else if (
        chunkType === 'tEXt' ||
        chunkType === 'iTXt' ||
        chunkType === 'zTXt' ||
        chunkType === 'tIME'
      ) {
        report.hasTextChunks = true;
        report.metadataBytes += chunkTotal;
        if (chunkType === 'iTXt' || chunkType === 'tEXt') {
          const snippet = new TextDecoder('utf-8', { fatal: false })
            .decode(bytes.subarray(dataStart, dataStart + Math.min(96, chunkLen)))
            .replace(/\0+/g, ': ')
            .trim();
          if (snippet.includes('XML:com.adobe.xmp')) report.hasXmp = true;
          if (snippet && report.textNotes.length < 6) {
            report.textNotes.push(`${chunkType}: ${snippet.slice(0, 80)}`);
          }
        }
      }

      if (chunkType === 'IEND') break;
      pos += chunkTotal;
    }
  } else if (format === 'webp') {
    let pos = 12;
    while (pos + 8 <= bytes.length) {
      const fourCc = asciiAt(bytes, pos, 4);
      const chunkSize = dv.getUint32(pos + 4, true);
      const paddedSize = chunkSize + (chunkSize & 1);
      const dataStart = pos + 8;
      if (dataStart + chunkSize > bytes.length) break;

      if (fourCc === 'VP8X' && chunkSize >= 10) {
        const wMinus1 = bytes[dataStart + 4]! | (bytes[dataStart + 5]! << 8) | (bytes[dataStart + 6]! << 16);
        const hMinus1 = bytes[dataStart + 7]! | (bytes[dataStart + 8]! << 8) | (bytes[dataStart + 9]! << 16);
        report.width = wMinus1 + 1;
        report.height = hMinus1 + 1;
      } else if (fourCc === 'EXIF') {
        report.hasExif = true;
        report.metadataBytes += 8 + paddedSize;
        const raw = bytes.subarray(dataStart, dataStart + chunkSize);
        const tiffSlice =
          raw.length >= 6 && asciiAt(raw, 0, 6) === 'Exif\0\0' ? raw.subarray(6) : raw;
        applyTiffFieldsToReport(report, parseTiffExifBlock(tiffSlice));
      } else if (fourCc === 'XMP ') {
        report.hasXmp = true;
        report.metadataBytes += 8 + paddedSize;
      }

      pos = dataStart + paddedSize;
    }
  }

  return report;
}

// ---------------------------------------------------------------------------
// Lossless binary metadata stripper (zero pixel re-encoding, unlimited resolution)
// ---------------------------------------------------------------------------

/**
 * Builds a minimal 38-byte JPEG APP1 Exif segment carrying ONLY the 16-bit `Orientation` tag (`0x0112`),
 * containing zero GPS, device, serial, or timestamp metadata so portrait smartphone JPEGs retain upright orientation.
 */
function buildOrientationOnlyJpegApp1(orientation: number): Uint8Array {
  // 2B marker (FF E1) + 2B length (34 = 6 + 26 + 2) + 6B "Exif\0\0" + 26B TIFF (8B header + 2B count=1 + 12B entry + 4B next=0)
  const tiffLen = 26;
  const segPayloadLen = 2 + 6 + tiffLen;
  const out = new Uint8Array(2 + segPayloadLen);
  const dv = new DataView(out.buffer);
  out[0] = 0xff;
  out[1] = 0xe1;
  dv.setUint16(2, segPayloadLen, false);
  out.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4); // "Exif\0\0"
  // Little-endian TIFF header at offset 10
  out[10] = 0x49;
  out[11] = 0x49;
  dv.setUint16(12, 42, true);
  dv.setUint32(14, 8, true); // IFD0 at TIFF+8 (offset 18)
  dv.setUint16(18, 1, true); // 1 IFD entry
  dv.setUint16(20, 0x0112, true); // Tag: Orientation
  dv.setUint16(22, 3, true); // Type: SHORT
  dv.setUint32(24, 1, true); // Count: 1
  dv.setUint16(28, orientation & 0xffff, true); // Value
  dv.setUint16(30, 0, true);
  dv.setUint32(32, 0, true); // Next IFD = 0
  return out;
}

export function stripImageMetadataLossless(bytes: Uint8Array): Uint8Array | null {
  const preReport = inspectImageMetadata(bytes);
  const format = preReport.format;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (format === 'jpeg') {
    const chunks: Uint8Array[] = [bytes.subarray(0, 2)];
    if (
      preReport.orientation !== null &&
      preReport.orientation >= 2 &&
      preReport.orientation <= 8
    ) {
      chunks.push(buildOrientationOnlyJpegApp1(preReport.orientation));
    }
    let pos = 2;
    while (pos < bytes.length) {
      if (bytes[pos] !== 0xff) {
        chunks.push(bytes.subarray(pos));
        break;
      }
      const markerStart = pos;
      while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
      if (pos >= bytes.length) break;
      const marker = bytes[pos]!;
      pos += 1;

      if (marker === 0xd9 || marker === 0xda) {
        // SOS scan data through EOI: copy verbatim without touching compressed entropy bytes
        chunks.push(bytes.subarray(markerStart));
        break;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        chunks.push(bytes.subarray(markerStart, pos));
        continue;
      }
      if (pos + 2 > bytes.length) return null;
      const segLen = dv.getUint16(pos, false);
      if (segLen < 2 || pos + segLen > bytes.length) return null;
      const segEnd = pos + segLen;

      // Drop APP1 (EXIF & XMP), APP13 (IPTC/Photoshop), APP14-private comments COM (0xFE);
      // preserve APP0 (JFIF), APP2 (ICC_PROFILE), DQT, DHT, SOF, DRI, etc.
      const shouldStrip = marker === 0xe1 || marker === 0xed || marker === 0xfe;
      if (!shouldStrip) {
        chunks.push(bytes.subarray(markerStart, segEnd));
      }
      pos = segEnd;
    }

    const total = chunks.reduce((acc, c) => acc + c.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }

  if (format === 'png') {
    const chunks: Uint8Array[] = [bytes.subarray(0, 8)];
    let pos = 8;
    while (pos + 12 <= bytes.length) {
      const chunkLen = dv.getUint32(pos, false);
      const chunkType = asciiAt(bytes, pos + 4, 4);
      const chunkTotal = 12 + chunkLen;
      if (pos + chunkTotal > bytes.length) return null;

      const shouldStrip =
        chunkType === 'eXIf' ||
        chunkType === 'tEXt' ||
        chunkType === 'iTXt' ||
        chunkType === 'zTXt' ||
        chunkType === 'tIME';
      if (!shouldStrip) {
        chunks.push(bytes.subarray(pos, pos + chunkTotal));
      }
      pos += chunkTotal;
      if (chunkType === 'IEND') break;
    }

    const total = chunks.reduce((acc, c) => acc + c.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }

  if (format === 'webp') {
    const keptChunks: Uint8Array[] = [];
    let pos = 12;
    while (pos + 8 <= bytes.length) {
      const fourCc = asciiAt(bytes, pos, 4);
      const chunkSize = dv.getUint32(pos + 4, true);
      const paddedSize = chunkSize + (chunkSize & 1);
      const chunkEnd = pos + 8 + paddedSize;
      if (pos + 8 + chunkSize > bytes.length) return null;

      if (fourCc !== 'EXIF' && fourCc !== 'XMP ') {
        const copy = bytes.slice(pos, Math.min(chunkEnd, bytes.length));
        if (fourCc === 'VP8X' && copy.length >= 12) {
          // Clear EXIF (0x08) and XMP (0x04) presence bits in VP8X flags byte
          copy[8] = copy[8]! & ~(0x08 | 0x04);
        }
        keptChunks.push(copy);
      }
      pos = chunkEnd;
    }

    const bodyLen = 4 + keptChunks.reduce((acc, c) => acc + c.length, 0);
    const out = new Uint8Array(8 + bodyLen);
    out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    new DataView(out.buffer).setUint32(4, bodyLen, true);
    out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
    let off = 12;
    for (const c of keptChunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Pixel privacy redaction & lightweight CAS / Document Scan enhancement
// ---------------------------------------------------------------------------

export function applyRedactionBoxesToRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  boxes: readonly RedactionBox[]
): void {
  if (width <= 0 || height <= 0 || boxes.length === 0) return;

  for (const box of boxes) {
    const x0 = Math.max(0, Math.min(width, Math.floor(box.x * width)));
    const y0 = Math.max(0, Math.min(height, Math.floor(box.y * height)));
    const x1 = Math.max(x0, Math.min(width, Math.ceil((box.x + box.w) * width)));
    const y1 = Math.max(y0, Math.min(height, Math.ceil((box.y + box.h) * height)));
    const rw = x1 - x0;
    const rh = y1 - y0;
    if (rw <= 0 || rh <= 0) continue;

    if (box.style === 'solid') {
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const idx = (y * width + x) * 4;
          rgba[idx] = 12;
          rgba[idx + 1] = 14;
          rgba[idx + 2] = 17;
          rgba[idx + 3] = 255;
        }
      }
    } else if (box.style === 'pixelate') {
      // Adaptive coarse block size (at least 12px or ~1/28 of longest image edge) for irreversible text destruction
      const block = Math.max(12, Math.round(Math.max(width, height) / 28));
      for (let by = y0; by < y1; by += block) {
        const ey = Math.min(y1, by + block);
        for (let bx = x0; bx < x1; bx += block) {
          const ex = Math.min(x1, bx + block);
          let rSum = 0;
          let gSum = 0;
          let bSum = 0;
          let cnt = 0;
          for (let y = by; y < ey; y += 1) {
            for (let x = bx; x < ex; x += 1) {
              const idx = (y * width + x) * 4;
              rSum += rgba[idx]!;
              gSum += rgba[idx + 1]!;
              bSum += rgba[idx + 2]!;
              cnt += 1;
            }
          }
          const rAvg = Math.round(rSum / cnt);
          const gAvg = Math.round(gSum / cnt);
          const bAvg = Math.round(bSum / cnt);
          for (let y = by; y < ey; y += 1) {
            for (let x = bx; x < ex; x += 1) {
              const idx = (y * width + x) * 4;
              rgba[idx] = rAvg;
              rgba[idx + 1] = gAvg;
              rgba[idx + 2] = bAvg;
            }
          }
        }
      }
    } else {
      // 3-pass separable wide box blur inside region
      const radius = Math.max(10, Math.round(Math.max(width, height) / 36));
      const region = new Float32Array(rw * rh * 3);
      const tmp = new Float32Array(rw * rh * 3);

      for (let y = 0; y < rh; y += 1) {
        for (let x = 0; x < rw; x += 1) {
          const srcIdx = ((y0 + y) * width + (x0 + x)) * 4;
          const dstIdx = (y * rw + x) * 3;
          region[dstIdx] = rgba[srcIdx]!;
          region[dstIdx + 1] = rgba[srcIdx + 1]!;
          region[dstIdx + 2] = rgba[srcIdx + 2]!;
        }
      }

      for (let pass = 0; pass < 3; pass += 1) {
        // Horizontal pass
        for (let y = 0; y < rh; y += 1) {
          for (let x = 0; x < rw; x += 1) {
            let r = 0;
            let g = 0;
            let b = 0;
            const left = Math.max(0, x - radius);
            const right = Math.min(rw - 1, x + radius);
            const span = right - left + 1;
            for (let ix = left; ix <= right; ix += 1) {
              const p = (y * rw + ix) * 3;
              r += region[p]!;
              g += region[p + 1]!;
              b += region[p + 2]!;
            }
            const o = (y * rw + x) * 3;
            tmp[o] = r / span;
            tmp[o + 1] = g / span;
            tmp[o + 2] = b / span;
          }
        }
        // Vertical pass
        for (let y = 0; y < rh; y += 1) {
          const top = Math.max(0, y - radius);
          const bot = Math.min(rh - 1, y + radius);
          const span = bot - top + 1;
          for (let x = 0; x < rw; x += 1) {
            let r = 0;
            let g = 0;
            let b = 0;
            for (let iy = top; iy <= bot; iy += 1) {
              const p = (iy * rw + x) * 3;
              r += tmp[p]!;
              g += tmp[p + 1]!;
              b += tmp[p + 2]!;
            }
            const o = (y * rw + x) * 3;
            region[o] = r / span;
            region[o + 1] = g / span;
            region[o + 2] = b / span;
          }
        }
      }

      for (let y = 0; y < rh; y += 1) {
        for (let x = 0; x < rw; x += 1) {
          const dstIdx = ((y0 + y) * width + (x0 + x)) * 4;
          const srcIdx = (y * rw + x) * 3;
          rgba[dstIdx] = Math.round(region[srcIdx]!);
          rgba[dstIdx + 1] = Math.round(region[srcIdx + 1]!);
          rgba[dstIdx + 2] = Math.round(region[srcIdx + 2]!);
        }
      }
    }
  }
}

export function applyImageEnhancementToRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mode: EnhancementMode
): void {
  if (mode === 'none' || width < 3 || height < 3) return;

  if (mode === 'cas_sharpen') {
    // Contrast-Adaptive Sharpening (CAS): sharpens soft edges while suppressing clipping halos
    const src = new Uint8ClampedArray(rgba);
    const sharpness = 0.65;
    const peak = -1 / (8 - 3 * sharpness);

    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const c = (y * width + x) * 4;
        const n = ((y - 1) * width + x) * 4;
        const s = ((y + 1) * width + x) * 4;
        const w = (y * width + (x - 1)) * 4;
        const e = (y * width + (x + 1)) * 4;

        for (let ch = 0; ch < 3; ch += 1) {
          const vc = src[c + ch]! / 255;
          const vn = src[n + ch]! / 255;
          const vs = src[s + ch]! / 255;
          const vw = src[w + ch]! / 255;
          const ve = src[e + ch]! / 255;

          const minV = Math.min(vc, vn, vs, vw, ve);
          const maxV = Math.max(vc, vn, vs, vw, ve);
          const headroom = Math.min(minV, 1 - maxV);
          const amp = maxV > 1e-4 ? Math.sqrt(Math.max(0, headroom / maxV)) : 0;
          const weight = amp * peak;
          const out = (vc + (vn + vs + vw + ve) * weight) / (1 + 4 * weight);
          rgba[c + ch] = Math.max(0, Math.min(255, Math.round(out * 255)));
        }
      }
    }
    return;
  }

  if (mode === 'doc_scan') {
    // Integral-image local illumination normalization for photographed documents / whiteboards
    const nPix = width * height;
    const lum = new Float32Array(nPix);
    const integral = new Float64Array((width + 1) * (height + 1));

    for (let y = 0; y < height; y += 1) {
      let rowSum = 0;
      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 4;
        const l = 0.299 * rgba[idx]! + 0.587 * rgba[idx + 1]! + 0.114 * rgba[idx + 2]!;
        lum[y * width + x] = l;
        rowSum += l;
        integral[(y + 1) * (width + 1) + (x + 1)] =
          integral[y * (width + 1) + (x + 1)]! + rowSum;
      }
    }

    const rad = Math.max(12, Math.round(Math.min(width, height) / 24));
    for (let y = 0; y < height; y += 1) {
      const y0 = Math.max(0, y - rad);
      const y1 = Math.min(height, y + rad + 1);
      for (let x = 0; x < width; x += 1) {
        const x0 = Math.max(0, x - rad);
        const x1 = Math.min(width, x + rad + 1);
        const area = (x1 - x0) * (y1 - y0);
        const sum =
          integral[y1 * (width + 1) + x1]! -
          integral[y0 * (width + 1) + x1]! -
          integral[y1 * (width + 1) + x0]! +
          integral[y0 * (width + 1) + x0]!;
        const localBg = Math.max(32, sum / area);
        const pIdx = (y * width + x) * 4;
        const l = lum[y * width + x]!;
        // Divide out gray paper shadow and boost ink contrast smoothly
        const ratio = Math.min(1, l / (localBg * 0.96));
        const stretched = ratio > 0.92 ? 1 : Math.pow(ratio, 1.65);
        const gain = l > 1 ? (stretched * 255) / l : 1;
        rgba[pIdx] = Math.min(255, Math.round(rgba[pIdx]! * gain));
        rgba[pIdx + 1] = Math.min(255, Math.round(rgba[pIdx + 1]! * gain));
        rgba[pIdx + 2] = Math.min(255, Math.round(rgba[pIdx + 2]! * gain));
      }
    }
  }
}

/**
 * Injects a synthetic APP1 Exif + GPS segment into a JPEG buffer for offline self-test & unit verification.
 */
export function injectDemoGpsExifIntoJpeg(cleanJpeg: Uint8Array, orientation = 1): Uint8Array {
  if (detectImageFormat(cleanJpeg) !== 'jpeg') return cleanJpeg;

  // IFD0: 4 entries (Make 0x010F, Model 0x0110, Orientation 0x0112, GPSIFD 0x8825) -> 2 + 4*12 + 4 = 54 bytes (8..62)
  const buf = new ArrayBuffer(212);
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) u8[off + i] = s.charCodeAt(i);
  };

  writeStr(0, 'II');
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true); // IFD0 at offset 8

  dv.setUint16(8, 4, true);

  const makeStr = 'PikbayLab\0'; // 10 bytes at 62..72
  writeStr(62, makeStr);
  dv.setUint16(10, 0x010f, true);
  dv.setUint16(12, 2, true);
  dv.setUint32(14, makeStr.length, true);
  dv.setUint32(18, 62, true);

  const modelStr = 'DemoCam Pro\0'; // 12 bytes at 72..84
  writeStr(72, modelStr);
  dv.setUint16(22, 0x0110, true);
  dv.setUint16(24, 2, true);
  dv.setUint32(26, modelStr.length, true);
  dv.setUint32(30, 72, true);

  // Orientation = orientationArg (default 1; pass 6 in tests to verify portrait preservation)
  dv.setUint16(34, 0x0112, true);
  dv.setUint16(36, 3, true);
  dv.setUint32(38, 1, true);
  dv.setUint16(42, orientation, true);

  // GPS SubIFD at offset 88
  dv.setUint16(46, 0x8825, true);
  dv.setUint16(48, 4, true);
  dv.setUint32(50, 1, true);
  dv.setUint32(54, 88, true);
  dv.setUint32(58, 0, true); // next IFD = 0

  // GPS SubIFD at 88: 4 entries (LatRef, Lat, LonRef, Lon) -> 2 + 4*12 + 4 = 54 bytes (88..142)
  dv.setUint16(88, 4, true);
  dv.setUint16(90, 0x0001, true);
  dv.setUint16(92, 2, true);
  dv.setUint32(94, 2, true);
  writeStr(98, 'N\0');
  dv.setUint16(102, 0x0002, true);
  dv.setUint16(104, 5, true);
  dv.setUint32(106, 3, true);
  dv.setUint32(110, 144, true);
  dv.setUint16(114, 0x0003, true);
  dv.setUint16(116, 2, true);
  dv.setUint32(118, 2, true);
  writeStr(122, 'E\0');
  dv.setUint16(126, 0x0004, true);
  dv.setUint16(128, 5, true);
  dv.setUint32(130, 3, true);
  dv.setUint32(134, 168, true);
  dv.setUint32(138, 0, true);

  // Lat rationals at 144
  dv.setUint32(144, 31, true);
  dv.setUint32(148, 1, true);
  dv.setUint32(152, 13, true);
  dv.setUint32(156, 1, true);
  dv.setUint32(160, 4950, true);
  dv.setUint32(164, 100, true);

  // Lon rationals at 168
  dv.setUint32(168, 121, true);
  dv.setUint32(172, 1, true);
  dv.setUint32(176, 28, true);
  dv.setUint32(180, 1, true);
  dv.setUint32(184, 2532, true);
  dv.setUint32(188, 100, true);

  const app1PayloadLen = 6 + u8.length;
  const segTotal = 2 + 2 + app1PayloadLen;
  const out = new Uint8Array(cleanJpeg.length + segTotal);
  out.set(cleanJpeg.subarray(0, 2), 0);
  out[2] = 0xff;
  out[3] = 0xe1;
  new DataView(out.buffer).setUint16(4, 2 + app1PayloadLen, false);
  out.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6); // Exif\0\0
  out.set(u8, 12);
  out.set(cleanJpeg.subarray(2), 2 + segTotal);
  return out;
}
