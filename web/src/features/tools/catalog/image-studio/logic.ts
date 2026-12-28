// Local-only deep binary image forensics (EXIF/GPS/IFD1 thumbnail/ICC/MakerNote/XMP/PNG/WebP/AVIF),
// lossless privacy scrubber, drag-to-redact pixelation/blur, and CAS/document enhancement engine.

import { sha256Pure } from '../../../../lib/digest';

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

export interface MetadataSegmentEntry {
  label: string;
  bytes: number;
  sensitive: boolean;
}

export interface EmbeddedThumbnailInfo {
  bytes: Uint8Array;
  byteLength: number;
  width: number | null;
  height: number | null;
}

export interface ExifPrivacyReport {
  // File & Container Forensics
  format: DetectedImageFormat;
  byteLength: number;
  sha256Hex: string;
  width: number | null;
  height: number | null;
  megapixels: string;
  aspectRatio: string;
  bitDepth: number | null;
  colorMode: string;
  compressionProfile: string;
  chromaSubsampling: string;
  iccProfileName: string;
  colorSpaceTag: string;
  dpi: string;
  segments: MetadataSegmentEntry[];

  // Presence flags & totals
  hasExif: boolean;
  hasXmp: boolean;
  hasIptc: boolean;
  hasGps: boolean;
  hasTextChunks: boolean;
  hasMakerNote: boolean;
  hasEmbeddedThumbnail: boolean;
  hasAiMetadata: boolean;
  metadataBytes: number;
  supportsLosslessStrip: boolean;

  // High-Risk Location & Spatio-Temporal Privacy
  gpsLatitude: number | null;
  gpsLongitude: number | null;
  gpsFormatted: string;
  gpsDmsFormatted: string;
  gpsAltitude: string;
  gpsSpeed: string;
  gpsDirection: string;
  gpsAccuracy: string;
  gpsUtcTimestamp: string;
  dateTimeOriginal: string;
  dateTimeDigitized: string;
  dateTimeModified: string;
  subSecTimeOriginal: string;
  offsetTimeOriginal: string;

  // Creator, Identity, Embedded Thumbnail & Text / AI Payloads
  cameraOwnerName: string;
  artist: string;
  copyright: string;
  imageDescription: string;
  userComment: string;
  hostComputer: string;
  aiMetadataSummary: string;
  embeddedThumbnail: EmbeddedThumbnailInfo | null;
  textNotes: string[];

  // Device, Serials & MakerNote
  make: string;
  model: string;
  serialNumber: string;
  lensMake: string;
  lensModel: string;
  lensSerialNumber: string;
  software: string;
  makerNoteVendor: string;
  makerNoteBytes: number;
  orientation: number | null;

  // Optical Exposure Parameters
  exposureTime: string;
  fNumber: string;
  iso: number | null;
  focalLength: string;
  focalLength35mm: string;
  exposureBias: string;
  exposureProgramCode: number | null;
  meteringModeCode: number | null;
  flashCode: number | null;
  whiteBalanceCode: number | null;
}

function asciiAt(bytes: Uint8Array, offset: number, len: number): string {
  if (offset < 0 || offset + len > bytes.length) return '';
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += String.fromCharCode(bytes[offset + i]!);
  }
  return out;
}

function bytesToHexUpper(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out.toUpperCase();
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

export function computeImageGeometry(
  width: number | null,
  height: number | null
): { megapixels: string; aspectRatio: string } {
  if (!width || !height || width <= 0 || height <= 0) {
    return { megapixels: '', aspectRatio: '' };
  }
  const mp = (width * height) / 1_000_000;
  const megapixels = mp >= 10 ? mp.toFixed(1) : mp >= 0.1 ? mp.toFixed(2) : mp.toFixed(3);
  const d = gcd(width, height);
  return {
    megapixels: `${megapixels} MP`,
    aspectRatio: `${width / d}:${height / d}`,
  };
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
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1' || brand === 'heic') {
      return 'avif';
    }
  }
  if (
    bytes.length >= 6 &&
    (asciiAt(bytes, 0, 6) === 'GIF87a' || asciiAt(bytes, 0, 6) === 'GIF89a')
  ) {
    return 'gif';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'bmp';
  }
  return 'unknown';
}

// ---------------------------------------------------------------------------
// ICC Profile description tag (`desc` -> `desc` / `mluc`) parser
// ---------------------------------------------------------------------------

function parseIccProfileDescription(icc: Uint8Array): string {
  if (icc.length < 132 || asciiAt(icc, 36, 4) !== 'acsp') return '';
  const dv = new DataView(icc.buffer, icc.byteOffset, icc.byteLength);
  const tagCount = dv.getUint32(128, false);
  if (tagCount > 128) return '';

  for (let i = 0; i < tagCount; i += 1) {
    const rec = 132 + i * 12;
    if (rec + 12 > icc.length) break;
    if (asciiAt(icc, rec, 4) !== 'desc') continue;
    const off = dv.getUint32(rec + 4, false);
    const len = dv.getUint32(rec + 8, false);
    if (off + len > icc.length || len < 12) return '';

    const typeSig = asciiAt(icc, off, 4);
    if (typeSig === 'desc' && off + 12 <= icc.length) {
      const strLen = dv.getUint32(off + 8, false);
      const safeLen = Math.min(strLen, len - 12, 96);
      if (safeLen <= 0) return '';
      return new TextDecoder('ascii')
        .decode(icc.subarray(off + 12, off + 12 + safeLen))
        .replace(/\0+/g, '')
        .trim();
    }
    if (typeSig === 'mluc' && len >= 28) {
      const numNames = dv.getUint32(off + 8, false);
      if (numNames >= 1) {
        const nameLen = dv.getUint32(off + 20, false);
        const nameOff = dv.getUint32(off + 24, false);
        if (off + nameOff + nameLen <= icc.length && nameLen >= 2) {
          return new TextDecoder('utf-16be', { fatal: false })
            .decode(icc.subarray(off + nameOff, off + nameOff + Math.min(nameLen, 160)))
            .replace(/\0+/g, '')
            .trim();
        }
      }
    }
  }

  const cs = asciiAt(icc, 16, 4).trim();
  return cs ? `ICC (${cs})` : 'ICC Profile';
}

function sniffJpegDimensions(jpeg: Uint8Array): { width: number | null; height: number | null } {
  if (detectImageFormat(jpeg) !== 'jpeg') return { width: null, height: null };
  const dv = new DataView(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  let pos = 2;
  while (pos + 4 <= jpeg.length && jpeg[pos] === 0xff) {
    while (pos < jpeg.length && jpeg[pos] === 0xff) pos += 1;
    if (pos >= jpeg.length) break;
    const marker = jpeg[pos]!;
    pos += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (pos + 2 > jpeg.length) break;
    const segLen = dv.getUint16(pos, false);
    if (segLen < 2 || pos + segLen > jpeg.length) break;
    if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && segLen >= 7) {
      return {
        height: dv.getUint16(pos + 3, false),
        width: dv.getUint16(pos + 5, false),
      };
    }
    pos += segLen;
  }
  return { width: null, height: null };
}

function sniffMakerNoteVendor(mn: Uint8Array): string {
  const head = asciiAt(mn, 0, Math.min(16, mn.length));
  if (head.startsWith('Apple iOS')) return 'Apple iOS';
  if (head.startsWith('SONY')) return 'Sony';
  if (head.startsWith('Nikon')) return 'Nikon';
  if (head.startsWith('FUJIFILM')) return 'Fujifilm';
  if (head.startsWith('OLYMP')) return 'Olympus';
  if (head.startsWith('Panasonic')) return 'Panasonic';
  if (head.startsWith('PENTAX')) return 'Pentax';
  if (head.startsWith('LEICA')) return 'Leica';
  if (head.includes('Xiaomi')) return 'Xiaomi';
  if (head.includes('HUAWEI')) return 'Huawei';
  return 'Vendor Private IFD';
}

function formatExposureTime(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '';
  if (val >= 0.4) {
    return `${Number(val.toFixed(2))} s`;
  }
  const denom = Math.round(1 / val);
  return denom >= 2 ? `1/${denom} s` : `${val.toFixed(3)} s`;
}

function formatSignedEv(val: number): string {
  if (!Number.isFinite(val)) return '';
  if (Math.abs(val) < 0.005) return '0 EV';
  const sign = val > 0 ? '+' : '';
  return `${sign}${Number(val.toFixed(2))} EV`;
}

function formatDmsSingle(dms: [number, number, number], ref: string): string {
  const d = Math.floor(dms[0]);
  const m = Math.floor(dms[1]);
  const s = dms[2].toFixed(2);
  return `${d}°${m}′${s}″ ${ref}`;
}

function detectAiPromptKey(key: string, val: string): boolean {
  const k = key.toLowerCase();
  if (
    k === 'parameters' ||
    k === 'prompt' ||
    k === 'workflow' ||
    k === 'dream' ||
    k === 'sd-metadata' ||
    k === 'invokeai_metadata' ||
    k === 'comfy'
  ) {
    return true;
  }
  return (
    val.includes('Negative prompt:') ||
    val.includes('Steps:') ||
    val.includes('"class_type"') ||
    val.includes('Midjourney') ||
    val.includes('NovelAI')
  );
}

// ---------------------------------------------------------------------------
// Pure binary TIFF / EXIF / GPS / IFD1 Thumbnail parser
// ---------------------------------------------------------------------------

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

function parseAndApplyTiffExif(tiff: Uint8Array, report: ExifPrivacyReport): void {
  if (tiff.length < 8) return;
  const endianTag = asciiAt(tiff, 0, 2);
  let littleEndian = false;
  if (endianTag === 'II') {
    littleEndian = true;
  } else if (endianTag === 'MM') {
    littleEndian = false;
  } else {
    return;
  }

  const dv = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  if (dv.getUint16(2, littleEndian) !== 42) return;
  const ifd0Offset = dv.getUint32(4, littleEndian);
  if (ifd0Offset + 2 > tiff.length) return;

  function readEntryDataOffset(entryPos: number, type: number, count: number): number | null {
    const unit = TIFF_TYPE_SIZES[type];
    if (!unit) return null;
    const byteCount = unit * count;
    if (byteCount <= 0 || byteCount > tiff.length) return null;
    if (byteCount <= 4) return entryPos + 8;
    const ptr = dv.getUint32(entryPos + 8, littleEndian);
    return ptr + byteCount <= tiff.length ? ptr : null;
  }

  function readRawSlice(entryPos: number, type: number, count: number): Uint8Array | null {
    const unit = TIFF_TYPE_SIZES[type];
    if (!unit) return null;
    const byteCount = unit * count;
    const off = readEntryDataOffset(entryPos, type, count);
    if (off === null) return null;
    return tiff.subarray(off, off + byteCount);
  }

  function readAsciiField(entryPos: number, type: number, count: number): string {
    if (type !== 2 || count <= 0) return '';
    const slice = readRawSlice(entryPos, type, count);
    if (!slice) return '';
    let end = slice.length;
    while (end > 0 && slice[end - 1] === 0) end -= 1;
    return new TextDecoder('utf-8', { fatal: false })
      .decode(slice.subarray(0, end))
      .trim();
  }

  function readUtf16XpField(entryPos: number, type: number, count: number): string {
    if (type !== 1 || count < 2) return '';
    const slice = readRawSlice(entryPos, type, count);
    if (!slice) return '';
    return new TextDecoder('utf-16le', { fatal: false })
      .decode(slice)
      .replace(/\0+/g, '')
      .trim();
  }

  function readUserCommentField(entryPos: number, type: number, count: number): string {
    if ((type !== 7 && type !== 2) || count <= 0) return '';
    const slice = readRawSlice(entryPos, type, count);
    if (!slice) return '';
    if (slice.length >= 8) {
      const prefix = asciiAt(slice, 0, 8);
      const body = slice.subarray(8);
      if (prefix.startsWith('ASCII\0')) {
        return new TextDecoder('utf-8', { fatal: false }).decode(body).replace(/\0+/g, '').trim();
      }
      if (prefix.startsWith('UNICODE\0')) {
        return new TextDecoder(littleEndian ? 'utf-16le' : 'utf-16be', { fatal: false })
          .decode(body)
          .replace(/\0+/g, '')
          .trim();
      }
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(slice).replace(/\0+/g, '').trim();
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

  function readUnsignedRational(entryPos: number, type: number, count: number): number | null {
    if (type !== 5 || count < 1) return null;
    const off = readEntryDataOffset(entryPos, type, count);
    if (off === null || off + 8 > tiff.length) return null;
    const num = dv.getUint32(off, littleEndian);
    const den = dv.getUint32(off + 4, littleEndian);
    return den === 0 ? null : num / den;
  }

  function readSignedRational(entryPos: number, type: number, count: number): number | null {
    if ((type !== 10 && type !== 5) || count < 1) return null;
    const off = readEntryDataOffset(entryPos, type, count);
    if (off === null || off + 8 > tiff.length) return null;
    const num = type === 10 ? dv.getInt32(off, littleEndian) : dv.getUint32(off, littleEndian);
    const den = type === 10 ? dv.getInt32(off + 4, littleEndian) : dv.getUint32(off + 4, littleEndian);
    return den === 0 ? null : num / den;
  }

  function readRationalTriplet(
    entryPos: number,
    type: number,
    count: number
  ): [number, number, number] | null {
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
  let ifd1Offset = 0;
  let xRes: number | null = null;
  let yRes: number | null = null;
  let resUnit = 2; // 2 = inches (DPI), 3 = cm

  function walkIfd(ifdOffset: number, kind: 'ifd0' | 'ifd1' | 'exif' | 'gps') {
    if (ifdOffset <= 0 || ifdOffset + 2 > tiff.length) return;
    const count = dv.getUint16(ifdOffset, littleEndian);
    if (count > 512) return;

    let gpsLatRef = 'N';
    let gpsLonRef = 'E';
    let gpsLatDms: [number, number, number] | null = null;
    let gpsLonDms: [number, number, number] | null = null;
    let gpsAltRef = 0;
    let gpsAltVal: number | null = null;
    let gpsSpeedRef = 'K';
    let gpsSpeedVal: number | null = null;
    let gpsDirRef = 'T';
    let gpsDirVal: number | null = null;
    let gpsHPosErr: number | null = null;
    let gpsDateStr = '';
    let gpsTimeTriplet: [number, number, number] | null = null;

    let thumbOffset = 0;
    let thumbLength = 0;

    for (let i = 0; i < count; i += 1) {
      const pos = ifdOffset + 2 + i * 12;
      if (pos + 12 > tiff.length) break;
      const tag = dv.getUint16(pos, littleEndian);
      const type = dv.getUint16(pos + 2, littleEndian);
      const cnt = dv.getUint32(pos + 4, littleEndian);

      if (kind === 'ifd0') {
        if (tag === 0x010e) report.imageDescription = readAsciiField(pos, type, cnt);
        else if (tag === 0x010f) report.make = readAsciiField(pos, type, cnt);
        else if (tag === 0x0110) report.model = readAsciiField(pos, type, cnt);
        else if (tag === 0x0112) report.orientation = readUintValue(pos, type, cnt);
        else if (tag === 0x011a) xRes = readUnsignedRational(pos, type, cnt);
        else if (tag === 0x011b) yRes = readUnsignedRational(pos, type, cnt);
        else if (tag === 0x0128) resUnit = readUintValue(pos, type, cnt) ?? 2;
        else if (tag === 0x0131) report.software = readAsciiField(pos, type, cnt);
        else if (tag === 0x0132) report.dateTimeModified = readAsciiField(pos, type, cnt);
        else if (tag === 0x013b) report.artist = readAsciiField(pos, type, cnt);
        else if (tag === 0x013c) report.hostComputer = readAsciiField(pos, type, cnt);
        else if (tag === 0x8298) report.copyright = readAsciiField(pos, type, cnt);
        else if (tag === 0xc62f && !report.serialNumber) {
          report.serialNumber = readAsciiField(pos, type, cnt);
        } else if (tag === 0x9c9c && !report.userComment) {
          report.userComment = readUtf16XpField(pos, type, cnt);
        } else if (tag === 0x9c9d && !report.artist) {
          report.artist = readUtf16XpField(pos, type, cnt);
        } else if (tag === 0x8769) exifSubIfd = readUintValue(pos, type, cnt) ?? 0;
        else if (tag === 0x8825) gpsSubIfd = readUintValue(pos, type, cnt) ?? 0;
      } else if (kind === 'ifd1') {
        if (tag === 0x0201) thumbOffset = readUintValue(pos, type, cnt) ?? 0;
        else if (tag === 0x0202) thumbLength = readUintValue(pos, type, cnt) ?? 0;
      } else if (kind === 'exif') {
        if (tag === 0x829a) {
          const v = readUnsignedRational(pos, type, cnt);
          if (v !== null) report.exposureTime = formatExposureTime(v);
        } else if (tag === 0x829d) {
          const v = readUnsignedRational(pos, type, cnt);
          if (v !== null && v > 0) report.fNumber = `f/${Number(v.toFixed(1))}`;
        } else if (tag === 0x8822) {
          report.exposureProgramCode = readUintValue(pos, type, cnt);
        } else if (tag === 0x8827 || tag === 0x8833) {
          if (report.iso === null) report.iso = readUintValue(pos, type, cnt);
        } else if (tag === 0x9003) {
          report.dateTimeOriginal = readAsciiField(pos, type, cnt);
        } else if (tag === 0x9004) {
          report.dateTimeDigitized = readAsciiField(pos, type, cnt);
        } else if (tag === 0x9011 || (tag === 0x9010 && !report.offsetTimeOriginal)) {
          report.offsetTimeOriginal = readAsciiField(pos, type, cnt);
        } else if (tag === 0x9204) {
          const v = readSignedRational(pos, type, cnt);
          if (v !== null) report.exposureBias = formatSignedEv(v);
        } else if (tag === 0x9207) {
          report.meteringModeCode = readUintValue(pos, type, cnt);
        } else if (tag === 0x9209) {
          report.flashCode = readUintValue(pos, type, cnt);
        } else if (tag === 0x920a) {
          const v = readUnsignedRational(pos, type, cnt);
          if (v !== null && v > 0) report.focalLength = `${Number(v.toFixed(2))} mm`;
        } else if (tag === 0x927c) {
          const mn = readRawSlice(pos, type, cnt);
          if (mn && mn.length > 0) {
            report.hasMakerNote = true;
            report.makerNoteBytes = mn.length;
            report.makerNoteVendor = sniffMakerNoteVendor(mn);
          }
        } else if (tag === 0x9286) {
          const c = readUserCommentField(pos, type, cnt);
          if (c) {
            report.userComment = c;
            if (detectAiPromptKey('usercomment', c)) {
              report.hasAiMetadata = true;
              report.aiMetadataSummary = c.slice(0, 240);
            }
          }
        } else if (tag === 0x9291) {
          report.subSecTimeOriginal = readAsciiField(pos, type, cnt);
        } else if (tag === 0xa001) {
          const cs = readUintValue(pos, type, cnt);
          if (cs === 1) report.colorSpaceTag = 'sRGB';
          else if (cs === 2) report.colorSpaceTag = 'Adobe RGB';
          else if (cs === 0xffff) report.colorSpaceTag = 'Uncalibrated / Wide Gamut';
        } else if (tag === 0xa403) {
          report.whiteBalanceCode = readUintValue(pos, type, cnt);
        } else if (tag === 0xa405) {
          const v = readUintValue(pos, type, cnt);
          if (v && v > 0) report.focalLength35mm = `${v} mm`;
        } else if (tag === 0xa430) {
          report.cameraOwnerName = readAsciiField(pos, type, cnt);
        } else if (tag === 0xa431) {
          report.serialNumber = readAsciiField(pos, type, cnt);
        } else if (tag === 0xa433) {
          report.lensMake = readAsciiField(pos, type, cnt);
        } else if (tag === 0xa434) {
          report.lensModel = readAsciiField(pos, type, cnt);
        } else if (tag === 0xa435) {
          report.lensSerialNumber = readAsciiField(pos, type, cnt);
        }
      } else if (kind === 'gps') {
        if (tag === 0x0001) gpsLatRef = readAsciiField(pos, type, cnt).toUpperCase() || 'N';
        else if (tag === 0x0002) gpsLatDms = readRationalTriplet(pos, type, cnt);
        else if (tag === 0x0003) gpsLonRef = readAsciiField(pos, type, cnt).toUpperCase() || 'E';
        else if (tag === 0x0004) gpsLonDms = readRationalTriplet(pos, type, cnt);
        else if (tag === 0x0005) gpsAltRef = readUintValue(pos, type, cnt) ?? 0;
        else if (tag === 0x0006) gpsAltVal = readUnsignedRational(pos, type, cnt);
        else if (tag === 0x0007) gpsTimeTriplet = readRationalTriplet(pos, type, cnt);
        else if (tag === 0x000c) gpsSpeedRef = readAsciiField(pos, type, cnt).toUpperCase() || 'K';
        else if (tag === 0x000d) gpsSpeedVal = readUnsignedRational(pos, type, cnt);
        else if (tag === 0x0010) gpsDirRef = readAsciiField(pos, type, cnt).toUpperCase() || 'T';
        else if (tag === 0x0011) gpsDirVal = readUnsignedRational(pos, type, cnt);
        else if (tag === 0x001d) gpsDateStr = readAsciiField(pos, type, cnt);
        else if (tag === 0x001f) gpsHPosErr = readUnsignedRational(pos, type, cnt);
      }
    }

    if (kind === 'ifd0') {
      const nextPtrPos = ifdOffset + 2 + count * 12;
      if (nextPtrPos + 4 <= tiff.length) {
        ifd1Offset = dv.getUint32(nextPtrPos, littleEndian);
      }
    } else if (kind === 'ifd1' && thumbOffset > 0 && thumbLength > 4) {
      if (thumbOffset + thumbLength <= tiff.length) {
        const thumbSlice = tiff.slice(thumbOffset, thumbOffset + thumbLength);
        if (thumbSlice[0] === 0xff && thumbSlice[1] === 0xd8) {
          const dims = sniffJpegDimensions(thumbSlice);
          report.hasEmbeddedThumbnail = true;
          report.embeddedThumbnail = {
            bytes: thumbSlice,
            byteLength: thumbSlice.length,
            width: dims.width,
            height: dims.height,
          };
        }
      }
    } else if (kind === 'gps') {
      if (gpsLatDms && gpsLonDms) {
        let lat = gpsLatDms[0] + gpsLatDms[1] / 60 + gpsLatDms[2] / 3600;
        let lon = gpsLonDms[0] + gpsLonDms[1] / 60 + gpsLonDms[2] / 3600;
        if (gpsLatRef === 'S') lat = -lat;
        if (gpsLonRef === 'W') lon = -lon;
        if (
          Number.isFinite(lat) &&
          Number.isFinite(lon) &&
          Math.abs(lat) <= 90 &&
          Math.abs(lon) <= 180
        ) {
          report.hasGps = true;
          report.gpsLatitude = lat;
          report.gpsLongitude = lon;
          const latDir = lat >= 0 ? 'N' : 'S';
          const lonDir = lon >= 0 ? 'E' : 'W';
          report.gpsFormatted = `${Math.abs(lat).toFixed(6)}° ${latDir}, ${Math.abs(lon).toFixed(6)}° ${lonDir}`;
          report.gpsDmsFormatted = `${formatDmsSingle(gpsLatDms, latDir)}, ${formatDmsSingle(gpsLonDms, lonDir)}`;
        }
      }
      if (gpsAltVal !== null && Number.isFinite(gpsAltVal)) {
        const signedAlt = gpsAltRef === 1 ? -gpsAltVal : gpsAltVal;
        report.gpsAltitude = `${Number(signedAlt.toFixed(1))} m`;
      }
      if (gpsSpeedVal !== null && Number.isFinite(gpsSpeedVal)) {
        const unit = gpsSpeedRef === 'M' ? 'mph' : gpsSpeedRef === 'N' ? 'kn' : 'km/h';
        report.gpsSpeed = `${Number(gpsSpeedVal.toFixed(1))} ${unit}`;
      }
      if (gpsDirVal !== null && Number.isFinite(gpsDirVal)) {
        report.gpsDirection = `${Number(gpsDirVal.toFixed(1))}° (${gpsDirRef})`;
      }
      if (gpsHPosErr !== null && Number.isFinite(gpsHPosErr) && gpsHPosErr > 0) {
        report.gpsAccuracy = `±${Number(gpsHPosErr.toFixed(1))} m`;
      }
      if (gpsDateStr || gpsTimeTriplet) {
        const cleanDate = gpsDateStr.replace(/:/g, '-');
        const timePart = gpsTimeTriplet
          ? [
              String(Math.floor(gpsTimeTriplet[0])).padStart(2, '0'),
              String(Math.floor(gpsTimeTriplet[1])).padStart(2, '0'),
              String(Math.floor(gpsTimeTriplet[2])).padStart(2, '0'),
            ].join(':')
          : '';
        report.gpsUtcTimestamp = [cleanDate, timePart, 'UTC'].filter(Boolean).join(' ');
      }
    }
  }

  walkIfd(ifd0Offset, 'ifd0');
  if (exifSubIfd > 0) walkIfd(exifSubIfd, 'exif');
  if (gpsSubIfd > 0) walkIfd(gpsSubIfd, 'gps');
  if (ifd1Offset > 0) walkIfd(ifd1Offset, 'ifd1');

  if (!report.dateTimeOriginal && report.dateTimeModified) {
    report.dateTimeOriginal = report.dateTimeModified;
  }

  if (xRes && yRes && xRes > 0 && yRes > 0 && !report.dpi) {
    if (resUnit === 3) {
      report.dpi = `${Math.round(xRes * 2.54)} × ${Math.round(yRes * 2.54)} DPI`;
    } else {
      report.dpi = `${Math.round(xRes)} × ${Math.round(yRes)} DPI`;
    }
  }
}

export function inspectImageMetadata(bytes: Uint8Array): ExifPrivacyReport {
  const format = detectImageFormat(bytes);
  const report: ExifPrivacyReport = {
    format,
    byteLength: bytes.length,
    sha256Hex: bytes.length > 0 ? bytesToHexUpper(sha256Pure(bytes)) : '',
    width: null,
    height: null,
    megapixels: '',
    aspectRatio: '',
    bitDepth: null,
    colorMode: '',
    compressionProfile: '',
    chromaSubsampling: '',
    iccProfileName: '',
    colorSpaceTag: '',
    dpi: '',
    segments: [],

    hasExif: false,
    hasXmp: false,
    hasIptc: false,
    hasGps: false,
    hasTextChunks: false,
    hasMakerNote: false,
    hasEmbeddedThumbnail: false,
    hasAiMetadata: false,
    metadataBytes: 0,
    supportsLosslessStrip: format === 'jpeg' || format === 'png' || format === 'webp',

    gpsLatitude: null,
    gpsLongitude: null,
    gpsFormatted: '',
    gpsDmsFormatted: '',
    gpsAltitude: '',
    gpsSpeed: '',
    gpsDirection: '',
    gpsAccuracy: '',
    gpsUtcTimestamp: '',
    dateTimeOriginal: '',
    dateTimeDigitized: '',
    dateTimeModified: '',
    subSecTimeOriginal: '',
    offsetTimeOriginal: '',

    cameraOwnerName: '',
    artist: '',
    copyright: '',
    imageDescription: '',
    userComment: '',
    hostComputer: '',
    aiMetadataSummary: '',
    embeddedThumbnail: null,
    textNotes: [],

    make: '',
    model: '',
    serialNumber: '',
    lensMake: '',
    lensModel: '',
    lensSerialNumber: '',
    software: '',
    makerNoteVendor: '',
    makerNoteBytes: 0,
    orientation: null,

    exposureTime: '',
    fNumber: '',
    iso: null,
    focalLength: '',
    focalLength35mm: '',
    exposureBias: '',
    exposureProgramCode: null,
    meteringModeCode: null,
    flashCode: null,
    whiteBalanceCode: null,
  };

  if (bytes.length === 0) return report;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (format === 'jpeg') {
    const iccParts: Uint8Array[] = [];
    let pos = 2;
    while (pos + 4 <= bytes.length && bytes[pos] === 0xff) {
      while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
      if (pos >= bytes.length) break;
      const marker = bytes[pos]!;
      pos += 1;

      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (pos + 2 > bytes.length) break;

      const segLen = dv.getUint16(pos, false);
      if (segLen < 2 || pos + segLen > bytes.length) break;
      const payloadStart = pos + 2;
      const payloadLen = segLen - 2;
      const payload = bytes.subarray(payloadStart, payloadStart + payloadLen);

      if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && payloadLen >= 6) {
        report.bitDepth = bytes[payloadStart] ?? 8;
        report.height = dv.getUint16(payloadStart + 1, false);
        report.width = dv.getUint16(payloadStart + 3, false);
        const comps = bytes[payloadStart + 5] ?? 3;
        report.compressionProfile =
          marker === 0xc2
            ? 'Progressive DCT'
            : marker === 0xc1
              ? 'Extended Sequential DCT'
              : 'Baseline DCT';
        report.colorMode = comps === 1 ? 'Grayscale' : comps === 4 ? 'CMYK' : 'YCbCr';

        if (comps === 3 && payloadLen >= 6 + 3 * 3) {
          const sf0 = bytes[payloadStart + 7]!;
          const sf1 = bytes[payloadStart + 10]!;
          const sf2 = bytes[payloadStart + 13]!;
          const h0 = sf0 >> 4;
          const v0 = sf0 & 0x0f;
          const h1 = sf1 >> 4;
          const v1 = sf1 & 0x0f;
          const h2 = sf2 >> 4;
          const v2 = sf2 & 0x0f;
          if (h1 === 1 && v1 === 1 && h2 === 1 && v2 === 1) {
            if (h0 === 2 && v0 === 2) report.chromaSubsampling = '4:2:0';
            else if (h0 === 2 && v0 === 1) report.chromaSubsampling = '4:2:2';
            else if (h0 === 1 && v0 === 1) report.chromaSubsampling = '4:4:4';
            else if (h0 === 1 && v0 === 2) report.chromaSubsampling = '4:4:0';
          }
        }
      } else if (marker === 0xe0 && payloadLen >= 14 && asciiAt(payload, 0, 5) === 'JFIF\0') {
        const units = payload[7]!;
        const xd = dv.getUint16(payloadStart + 8, false);
        const yd = dv.getUint16(payloadStart + 10, false);
        if (units === 1 && xd > 0 && yd > 0 && !report.dpi) {
          report.dpi = `${xd} × ${yd} DPI`;
        } else if (units === 2 && xd > 0 && yd > 0 && !report.dpi) {
          report.dpi = `${Math.round(xd * 2.54)} × ${Math.round(yd * 2.54)} DPI`;
        }
      } else if (marker === 0xe1) {
        if (payloadLen >= 6 && asciiAt(payload, 0, 6) === 'Exif\0\0') {
          report.hasExif = true;
          report.metadataBytes += segLen + 2;
          report.segments.push({ label: 'APP1 · EXIF', bytes: segLen + 2, sensitive: true });
          parseAndApplyTiffExif(payload.subarray(6), report);
        } else {
          const headStr = new TextDecoder('utf-8', { fatal: false }).decode(
            payload.subarray(0, Math.min(256, payloadLen))
          );
          if (headStr.includes('ns.adobe.com/xap/') || headStr.includes('xmpmeta')) {
            report.hasXmp = true;
            report.metadataBytes += segLen + 2;
            report.segments.push({ label: 'APP1 · XMP', bytes: segLen + 2, sensitive: true });
            const fullXmp = new TextDecoder('utf-8', { fatal: false }).decode(
              payload.subarray(0, Math.min(4096, payloadLen))
            );
            if (
              fullXmp.includes('c2pa') ||
              fullXmp.includes('DigitalSourceType') ||
              detectAiPromptKey('xmp', fullXmp)
            ) {
              report.hasAiMetadata = true;
              if (!report.aiMetadataSummary) {
                report.aiMetadataSummary = 'XMP / C2PA Provenance Packet';
              }
            }
          }
        }
      } else if (marker === 0xe2 && payloadLen > 14 && asciiAt(payload, 0, 12) === 'ICC_PROFILE\0') {
        iccParts.push(payload.subarray(14));
        report.segments.push({ label: 'APP2 · ICC Profile', bytes: segLen + 2, sensitive: false });
      } else if (marker === 0xed) {
        report.hasIptc = true;
        report.hasTextChunks = true;
        report.metadataBytes += segLen + 2;
        report.segments.push({
          label: 'APP13 · IPTC / Photoshop',
          bytes: segLen + 2,
          sensitive: true,
        });
      } else if (marker === 0xfe) {
        report.hasTextChunks = true;
        report.metadataBytes += segLen + 2;
        report.segments.push({ label: 'COM · JPEG Comment', bytes: segLen + 2, sensitive: true });
        if (payloadLen > 0) {
          const comment = new TextDecoder('utf-8', { fatal: false })
            .decode(payload.subarray(0, Math.min(240, payloadLen)))
            .trim();
          if (comment) {
            report.textNotes.push(`COM: ${comment}`);
            if (detectAiPromptKey('comment', comment)) {
              report.hasAiMetadata = true;
              report.aiMetadataSummary = comment;
            }
          }
        }
      }

      pos += segLen;
    }

    if (iccParts.length > 0) {
      const totalIcc = iccParts.reduce((s, p) => s + p.length, 0);
      const icc = new Uint8Array(totalIcc);
      let off = 0;
      for (const p of iccParts) {
        icc.set(p, off);
        off += p.length;
      }
      report.iccProfileName = parseIccProfileDescription(icc);
    }
  } else if (format === 'png') {
    let pos = 8;
    while (pos + 12 <= bytes.length) {
      const chunkLen = dv.getUint32(pos, false);
      const chunkType = asciiAt(bytes, pos + 4, 4);
      const dataStart = pos + 8;
      const chunkTotal = 12 + chunkLen;
      if (dataStart + chunkLen + 4 > bytes.length) break;

      if (chunkType === 'IHDR' && chunkLen >= 13) {
        report.width = dv.getUint32(dataStart, false);
        report.height = dv.getUint32(dataStart + 4, false);
        report.bitDepth = bytes[dataStart + 8] ?? 8;
        const ct = bytes[dataStart + 9] ?? 6;
        const interlace = bytes[dataStart + 12] ?? 0;
        report.colorMode =
          ct === 0
            ? 'Grayscale'
            : ct === 2
              ? 'RGB'
              : ct === 3
                ? 'Indexed Palette'
                : ct === 4
                  ? 'Grayscale + Alpha'
                  : 'RGBA';
        report.compressionProfile = interlace === 1 ? 'Deflate · Adam7 Interlaced' : 'Deflate';
      } else if (chunkType === 'pHYs' && chunkLen >= 9) {
        const ppuX = dv.getUint32(dataStart, false);
        const ppuY = dv.getUint32(dataStart + 4, false);
        const unit = bytes[dataStart + 8]!;
        if (unit === 1 && ppuX > 0 && ppuY > 0) {
          report.dpi = `${Math.round(ppuX * 0.0254)} × ${Math.round(ppuY * 0.0254)} DPI`;
        }
      } else if (chunkType === 'sRGB' && !report.colorSpaceTag) {
        report.colorSpaceTag = 'sRGB';
      } else if (chunkType === 'iCCP' && chunkLen > 4) {
        let nulIdx = dataStart;
        while (nulIdx < dataStart + Math.min(80, chunkLen) && bytes[nulIdx] !== 0) nulIdx += 1;
        const profName = new TextDecoder('latin1')
          .decode(bytes.subarray(dataStart, nulIdx))
          .trim();
        if (profName) report.iccProfileName = profName;
        report.segments.push({ label: 'PNG · iCCP Profile', bytes: chunkTotal, sensitive: false });
      } else if (chunkType === 'eXIf') {
        report.hasExif = true;
        report.metadataBytes += chunkTotal;
        report.segments.push({ label: 'PNG · eXIf', bytes: chunkTotal, sensitive: true });
        const raw = bytes.subarray(dataStart, dataStart + chunkLen);
        const tiffSlice =
          raw.length >= 6 && asciiAt(raw, 0, 6) === 'Exif\0\0' ? raw.subarray(6) : raw;
        parseAndApplyTiffExif(tiffSlice, report);
      } else if (chunkType === 'tIME' && chunkLen >= 7) {
        report.hasTextChunks = true;
        report.metadataBytes += chunkTotal;
        report.segments.push({ label: 'PNG · tIME', bytes: chunkTotal, sensitive: true });
        const yr = dv.getUint16(dataStart, false);
        const mo = String(bytes[dataStart + 2]!).padStart(2, '0');
        const dy = String(bytes[dataStart + 3]!).padStart(2, '0');
        const hr = String(bytes[dataStart + 4]!).padStart(2, '0');
        const mn = String(bytes[dataStart + 5]!).padStart(2, '0');
        const sc = String(bytes[dataStart + 6]!).padStart(2, '0');
        report.dateTimeModified = `${yr}-${mo}-${dy} ${hr}:${mn}:${sc} UTC`;
      } else if (chunkType === 'tEXt' || chunkType === 'iTXt' || chunkType === 'zTXt') {
        report.hasTextChunks = true;
        report.metadataBytes += chunkTotal;
        report.segments.push({ label: `PNG · ${chunkType}`, bytes: chunkTotal, sensitive: true });

        if (chunkType === 'tEXt' || chunkType === 'iTXt') {
          const rawSlice = bytes.subarray(dataStart, dataStart + Math.min(2048, chunkLen));
          const nulPos = rawSlice.indexOf(0);
          const key =
            nulPos > 0
              ? new TextDecoder('latin1').decode(rawSlice.subarray(0, nulPos)).trim()
              : chunkType;
          const valRaw =
            nulPos >= 0
              ? new TextDecoder('utf-8', { fatal: false })
                  .decode(rawSlice.subarray(nulPos + 1))
                  .replace(/^\0+/, '')
                  .replace(/\0+/g, ' ')
                  .trim()
              : '';
          if (key.includes('XML:com.adobe.xmp')) {
            report.hasXmp = true;
          }
          if (key.toLowerCase() === 'author' && valRaw && !report.artist) {
            report.artist = valRaw.slice(0, 120);
          } else if (key.toLowerCase() === 'software' && valRaw && !report.software) {
            report.software = valRaw.slice(0, 120);
          } else if (key.toLowerCase() === 'copyright' && valRaw && !report.copyright) {
            report.copyright = valRaw.slice(0, 120);
          }
          if (detectAiPromptKey(key, valRaw)) {
            report.hasAiMetadata = true;
            report.aiMetadataSummary = `${key}: ${valRaw.slice(0, 260)}`;
          }
          if (report.textNotes.length < 8) {
            const summary = valRaw ? `${key}: ${valRaw.slice(0, 140)}` : key;
            report.textNotes.push(`${chunkType} (${summary})`);
          }
        }
      }

      if (chunkType === 'IEND') break;
      pos += chunkTotal;
    }
  } else if (format === 'webp') {
    report.bitDepth = 8;
    let pos = 12;
    while (pos + 8 <= bytes.length) {
      const fourCc = asciiAt(bytes, pos, 4);
      const chunkSize = dv.getUint32(pos + 4, true);
      const paddedSize = chunkSize + (chunkSize & 1);
      const dataStart = pos + 8;
      if (dataStart + chunkSize > bytes.length) break;

      if (fourCc === 'VP8X' && chunkSize >= 10) {
        const flags = bytes[dataStart]!;
        const wMinus1 =
          bytes[dataStart + 4]! | (bytes[dataStart + 5]! << 8) | (bytes[dataStart + 6]! << 16);
        const hMinus1 =
          bytes[dataStart + 7]! | (bytes[dataStart + 8]! << 8) | (bytes[dataStart + 9]! << 16);
        report.width = wMinus1 + 1;
        report.height = hMinus1 + 1;
        report.colorMode = flags & 0x10 ? 'RGBA' : 'RGB';
        if (flags & 0x02) report.compressionProfile = 'Animated WebP';
      } else if (fourCc === 'VP8 ' && chunkSize >= 10) {
        if (!report.compressionProfile) report.compressionProfile = 'VP8 Lossy';
        if (!report.colorMode) report.colorMode = 'YCbCr 4:2:0';
        if (
          report.width === null &&
          bytes[dataStart + 3] === 0x9d &&
          bytes[dataStart + 4] === 0x01 &&
          bytes[dataStart + 5] === 0x2a
        ) {
          report.width = dv.getUint16(dataStart + 6, true) & 0x3fff;
          report.height = dv.getUint16(dataStart + 8, true) & 0x3fff;
        }
      } else if (fourCc === 'VP8L' && chunkSize >= 5 && bytes[dataStart] === 0x2f) {
        if (!report.compressionProfile) report.compressionProfile = 'VP8L Lossless';
        const b1 = bytes[dataStart + 1]!;
        const b2 = bytes[dataStart + 2]!;
        const b3 = bytes[dataStart + 3]!;
        const b4 = bytes[dataStart + 4]!;
        if (report.width === null) {
          report.width = 1 + (b1 | ((b2 & 0x3f) << 8));
          report.height = 1 + ((b2 >> 6) | (b3 << 2) | ((b4 & 0x0f) << 10));
        }
        const hasAlpha = Boolean(b4 & 0x10);
        if (!report.colorMode) report.colorMode = hasAlpha ? 'RGBA' : 'RGB';
      } else if (fourCc === 'ICCP') {
        const rawIcc = bytes.subarray(dataStart, dataStart + chunkSize);
        report.iccProfileName = parseIccProfileDescription(rawIcc);
        report.segments.push({
          label: 'WebP · ICCP Profile',
          bytes: 8 + paddedSize,
          sensitive: false,
        });
      } else if (fourCc === 'EXIF') {
        report.hasExif = true;
        report.metadataBytes += 8 + paddedSize;
        report.segments.push({ label: 'WebP · EXIF', bytes: 8 + paddedSize, sensitive: true });
        const raw = bytes.subarray(dataStart, dataStart + chunkSize);
        const tiffSlice =
          raw.length >= 6 && asciiAt(raw, 0, 6) === 'Exif\0\0' ? raw.subarray(6) : raw;
        parseAndApplyTiffExif(tiffSlice, report);
      } else if (fourCc === 'XMP ') {
        report.hasXmp = true;
        report.metadataBytes += 8 + paddedSize;
        report.segments.push({ label: 'WebP · XMP', bytes: 8 + paddedSize, sensitive: true });
      }

      pos = dataStart + paddedSize;
    }
  } else if (format === 'gif' && bytes.length >= 13) {
    report.width = dv.getUint16(6, true);
    report.height = dv.getUint16(8, true);
    const packed = bytes[10]!;
    report.bitDepth = ((packed & 0x07) + 1);
    report.colorMode = 'Indexed Palette';
    report.compressionProfile = asciiAt(bytes, 0, 6);
  } else if (format === 'bmp' && bytes.length >= 30) {
    const dibSize = dv.getUint32(14, true);
    if (dibSize >= 40 && bytes.length >= 30) {
      report.width = Math.abs(dv.getInt32(18, true));
      report.height = Math.abs(dv.getInt32(22, true));
      report.bitDepth = dv.getUint16(28, true);
      report.colorMode = report.bitDepth === 32 ? 'BGRA' : 'BGR';
      report.compressionProfile = 'Uncompressed BMP';
    }
  }

  if (report.hasMakerNote) {
    report.segments.push({
      label: `EXIF · MakerNote (${report.makerNoteVendor})`,
      bytes: report.makerNoteBytes,
      sensitive: true,
    });
  }
  if (report.embeddedThumbnail) {
    report.segments.push({
      label: 'EXIF · IFD1 Embedded Thumbnail',
      bytes: report.embeddedThumbnail.byteLength,
      sensitive: true,
    });
  }

  const geom = computeImageGeometry(report.width, report.height);
  report.megapixels = geom.megapixels;
  report.aspectRatio = geom.aspectRatio;

  return report;
}

// ---------------------------------------------------------------------------
// Lossless binary metadata stripper (zero pixel re-encoding, unlimited resolution)
// ---------------------------------------------------------------------------

/**
 * Builds a minimal 38-byte JPEG APP1 Exif segment carrying ONLY the 16-bit `Orientation` tag (`0x0112`),
 * containing zero GPS, device, serial, thumbnail, or timestamp metadata so portrait JPEGs stay upright.
 */
function buildOrientationOnlyJpegApp1(orientation: number): Uint8Array {
  const tiffLen = 26;
  const segPayloadLen = 2 + 6 + tiffLen;
  const out = new Uint8Array(2 + segPayloadLen);
  const dv = new DataView(out.buffer);
  out[0] = 0xff;
  out[1] = 0xe1;
  dv.setUint16(2, segPayloadLen, false);
  out.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4);
  out[10] = 0x49;
  out[11] = 0x49;
  dv.setUint16(12, 42, true);
  dv.setUint32(14, 8, true);
  dv.setUint16(18, 1, true);
  dv.setUint16(20, 0x0112, true);
  dv.setUint16(22, 3, true);
  dv.setUint32(24, 1, true);
  dv.setUint16(28, orientation & 0xffff, true);
  dv.setUint16(30, 0, true);
  dv.setUint32(32, 0, true);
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
          copy[8] = copy[8]! & ~(0x08 | 0x04);
        }
        keptChunks.push(copy);
      }
      pos = chunkEnd;
    }

    const bodyLen = 4 + keptChunks.reduce((acc, c) => acc + c.length, 0);
    const out = new Uint8Array(8 + bodyLen);
    out.set([0x52, 0x49, 0x46, 0x46], 0);
    new DataView(out.buffer).setUint32(4, bodyLen, true);
    out.set([0x57, 0x45, 0x42, 0x50], 8);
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

// ---------------------------------------------------------------------------
// Synthetic rich forensic EXIF + GPS + IFD1 Thumbnail injector for demo & unit tests
// ---------------------------------------------------------------------------

interface TiffBuilderEntry {
  tag: number;
  type: number;
  count: number;
  inlineBytes?: Uint8Array;
  externalBytes?: Uint8Array;
}

export function injectDemoGpsExifIntoJpeg(
  cleanJpeg: Uint8Array,
  orientation = 1,
  thumbnailJpeg?: Uint8Array
): Uint8Array {
  if (detectImageFormat(cleanJpeg) !== 'jpeg') return cleanJpeg;

  const enc = (s: string) => new TextEncoder().encode(`${s}\0`);
  const u16 = (v: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint16(0, v, true);
    return b;
  };
  const u32 = (v: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    return b;
  };
  const rat = (num: number, den: number) => {
    const b = new Uint8Array(8);
    const d = new DataView(b.buffer);
    d.setUint32(0, num, true);
    d.setUint32(4, den, true);
    return b;
  };
  const rat3 = (a: [number, number], b: [number, number], c: [number, number]) => {
    const out = new Uint8Array(24);
    out.set(rat(a[0], a[1]), 0);
    out.set(rat(b[0], b[1]), 8);
    out.set(rat(c[0], c[1]), 16);
    return out;
  };

  // Assemble deterministic little-endian TIFF with IFD0, ExifSubIFD, GPSSubIFD, and optional IFD1 thumbnail
  const pool: Uint8Array[] = [];
  let poolLen = 0;

  const ifd0Entries: TiffBuilderEntry[] = [
    { tag: 0x010f, type: 2, count: 0, externalBytes: enc('PikbayLab') },
    { tag: 0x0110, type: 2, count: 0, externalBytes: enc('DemoCam Pro') },
    { tag: 0x0112, type: 3, count: 1, inlineBytes: u16(orientation) },
    { tag: 0x0131, type: 2, count: 0, externalBytes: enc('PikbayOS 18.2') },
    { tag: 0x0132, type: 2, count: 0, externalBytes: enc('2026:12:28 15:42:19') },
    { tag: 0x013b, type: 2, count: 0, externalBytes: enc('Lab Operator') },
    { tag: 0x013c, type: 2, count: 0, externalBytes: enc('RK3588-Workstation') },
    { tag: 0x8769, type: 4, count: 1, inlineBytes: u32(0) }, // ExifIFD patched below
    { tag: 0x8825, type: 4, count: 1, inlineBytes: u32(0) }, // GPSIFD patched below
  ];

  const exifEntries: TiffBuilderEntry[] = [
    { tag: 0x829a, type: 5, count: 1, externalBytes: rat(1, 125) }, // 1/125 s
    { tag: 0x829d, type: 5, count: 1, externalBytes: rat(18, 10) }, // f/1.8
    { tag: 0x8827, type: 3, count: 1, inlineBytes: u16(100) }, // ISO 100
    { tag: 0x9003, type: 2, count: 0, externalBytes: enc('2026:12:28 15:42:19') },
    { tag: 0x9011, type: 2, count: 0, externalBytes: enc('+08:00') }, // Timezone leak!
    { tag: 0x920a, type: 5, count: 1, externalBytes: rat(686, 100) }, // 6.86 mm
    { tag: 0x927c, type: 7, count: 14, externalBytes: new TextEncoder().encode('Apple iOS\0\x00\x01\x02\x03') },
    { tag: 0xa001, type: 3, count: 1, inlineBytes: u16(1) }, // sRGB
    { tag: 0xa405, type: 3, count: 1, inlineBytes: u16(24) }, // 24 mm eq
    { tag: 0xa430, type: 2, count: 0, externalBytes: enc('homelab-admin') },
    { tag: 0xa431, type: 2, count: 0, externalBytes: enc('SN-PKB-2026-9941') },
    { tag: 0xa434, type: 2, count: 0, externalBytes: enc('24mm f/1.8 Prime OIS') },
  ];

  const gpsEntries: TiffBuilderEntry[] = [
    { tag: 0x0001, type: 2, count: 2, inlineBytes: new Uint8Array([0x4e, 0, 0, 0]) }, // 'N\0'
    { tag: 0x0002, type: 5, count: 3, externalBytes: rat3([31, 1], [13, 1], [4950, 100]) },
    { tag: 0x0003, type: 2, count: 2, inlineBytes: new Uint8Array([0x45, 0, 0, 0]) }, // 'E\0'
    { tag: 0x0004, type: 5, count: 3, externalBytes: rat3([121, 1], [28, 1], [2532, 100]) },
    { tag: 0x0005, type: 1, count: 1, inlineBytes: new Uint8Array([0, 0, 0, 0]) },
    { tag: 0x0006, type: 5, count: 1, externalBytes: rat(184, 10) }, // 18.4 m
    { tag: 0x0007, type: 5, count: 3, externalBytes: rat3([7, 1], [42, 1], [19, 1]) },
    { tag: 0x0010, type: 2, count: 2, inlineBytes: new Uint8Array([0x54, 0, 0, 0]) },
    { tag: 0x0011, type: 5, count: 1, externalBytes: rat(1385, 10) }, // 138.5 deg
    { tag: 0x001d, type: 2, count: 0, externalBytes: enc('2026:12:28') },
    { tag: 0x001f, type: 5, count: 1, externalBytes: rat(35, 10) }, // +-3.5 m
  ];

  const ifd1Entries: TiffBuilderEntry[] = thumbnailJpeg
    ? [
        { tag: 0x0103, type: 3, count: 1, inlineBytes: u16(6) }, // JPEG compression
        { tag: 0x0201, type: 4, count: 1, inlineBytes: u32(0) }, // thumb offset patched below
        { tag: 0x0202, type: 4, count: 1, inlineBytes: u32(thumbnailJpeg.length) },
      ]
    : [];

  const ifd0Off = 8;
  const ifd0Size = 2 + ifd0Entries.length * 12 + 4;
  const exifOff = ifd0Off + ifd0Size;
  const exifSize = 2 + exifEntries.length * 12 + 4;
  const gpsOff = exifOff + exifSize;
  const gpsSize = 2 + gpsEntries.length * 12 + 4;
  const ifd1Off = thumbnailJpeg ? gpsOff + gpsSize : 0;
  const ifd1Size = thumbnailJpeg ? 2 + ifd1Entries.length * 12 + 4 : 0;
  const dataBase = gpsOff + gpsSize + ifd1Size;

  // Patch sub-IFD pointers
  ifd0Entries.find((e) => e.tag === 0x8769)!.inlineBytes = u32(exifOff);
  ifd0Entries.find((e) => e.tag === 0x8825)!.inlineBytes = u32(gpsOff);

  const allocPool = (data: Uint8Array): number => {
    const off = dataBase + poolLen;
    pool.push(data);
    poolLen += data.length;
    if (data.length & 1) {
      pool.push(new Uint8Array([0]));
      poolLen += 1;
    }
    return off;
  };

  const prepareEntries = (list: TiffBuilderEntry[]) => {
    for (const e of list) {
      if (e.externalBytes) {
        if (e.count === 0) e.count = e.externalBytes.length;
        if (e.externalBytes.length <= 4) {
          const pad = new Uint8Array(4);
          pad.set(e.externalBytes);
          e.inlineBytes = pad;
        } else {
          e.inlineBytes = u32(allocPool(e.externalBytes));
        }
      }
    }
  };

  prepareEntries(ifd0Entries);
  prepareEntries(exifEntries);
  prepareEntries(gpsEntries);
  if (thumbnailJpeg) {
    const thumbOff = allocPool(thumbnailJpeg);
    ifd1Entries.find((e) => e.tag === 0x0201)!.inlineBytes = u32(thumbOff);
  }

  const tiffTotal = dataBase + poolLen;
  const tiff = new Uint8Array(tiffTotal);
  const dv = new DataView(tiff.buffer);
  tiff[0] = 0x49;
  tiff[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, ifd0Off, true);

  const writeIfd = (off: number, list: TiffBuilderEntry[], nextIfd: number) => {
    dv.setUint16(off, list.length, true);
    let p = off + 2;
    for (const e of list) {
      dv.setUint16(p, e.tag, true);
      dv.setUint16(p + 2, e.type, true);
      dv.setUint32(p + 4, e.count, true);
      tiff.set(e.inlineBytes ?? new Uint8Array(4), p + 8);
      p += 12;
    }
    dv.setUint32(p, nextIfd, true);
  };

  writeIfd(ifd0Off, ifd0Entries, ifd1Off);
  writeIfd(exifOff, exifEntries, 0);
  writeIfd(gpsOff, gpsEntries, 0);
  if (thumbnailJpeg) {
    writeIfd(ifd1Off, ifd1Entries, 0);
  }

  let pOff = dataBase;
  for (const chunk of pool) {
    tiff.set(chunk, pOff);
    pOff += chunk.length;
  }

  const app1PayloadLen = 6 + tiff.length;
  const segTotal = 2 + 2 + app1PayloadLen;
  const out = new Uint8Array(cleanJpeg.length + segTotal);
  out.set(cleanJpeg.subarray(0, 2), 0);
  out[2] = 0xff;
  out[3] = 0xe1;
  new DataView(out.buffer).setUint16(4, 2 + app1PayloadLen, false);
  out.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6);
  out.set(tiff, 12);
  out.set(cleanJpeg.subarray(2), 2 + segTotal);
  return out;
}
