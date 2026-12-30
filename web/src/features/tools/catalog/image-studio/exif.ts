import { detectImageFormat } from './logic';

export interface SyntheticMetadata {
  latitude: number;
  longitude: number;
  time: string;
  device: string;
  author: string;
}

/** Generate independent fictional values, never derived from the photo, clock or device. */
export function generateMetadata(): SyntheticMetadata {
  const [lat, lon, time, device, author] = crypto.getRandomValues(new Uint32Array(5));
  return {
    latitude: (lat % 1500001 - 750000) / 10000,
    longitude: (lon % 3599999 - 1799999) / 10000,
    time: new Date(Date.UTC(2015, 0, 1) + (time % 315360000) * 1000)
      .toISOString().slice(0, 19).replaceAll('-', ':').replace('T', ' '),
    device: `DemoCam ${device % 900 + 100}`,
    author: `Alias-${author.toString(16).padStart(8, '0')}`,
  };
}

interface TiffBuilderEntry {
  tag: number;
  type: number;
  count: number;
  inlineBytes?: Uint8Array;
  externalBytes?: Uint8Array;
}

/** Use the same TIFF serializer for synthetic exports and the opt-in forensic demo. */
export function buildTiff(orientation: number, profile?: SyntheticMetadata, thumbnailJpeg?: Uint8Array) {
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

  const dms = (deg: number) => {
    const ticks = Math.round(Math.abs(deg) * 360000);
    return rat3([Math.floor(ticks / 360000), 1], [Math.floor(ticks / 6000) % 60, 1], [ticks % 6000, 100]);
  };
  const ifd0Entries: TiffBuilderEntry[] = [
    { tag: 0x010f, type: 2, count: 0, externalBytes: enc('PikbayLab') },
    { tag: 0x0110, type: 2, count: 0, externalBytes: enc(profile?.device ?? 'DemoCam Pro') },
    { tag: 0x0112, type: 3, count: 1, inlineBytes: u16(orientation) },
    { tag: 0x0132, type: 2, count: 0, externalBytes: enc(profile?.time ?? '2026:12:28 15:42:19') },
    { tag: 0x013b, type: 2, count: 0, externalBytes: enc(profile?.author ?? 'Lab Operator') },
    { tag: 0x8769, type: 4, count: 1, inlineBytes: u32(0) }, // ExifIFD patched below
    { tag: 0x8825, type: 4, count: 1, inlineBytes: u32(0) }, // GPSIFD patched below
  ];

  if (!profile) {
    ifd0Entries.splice(3, 0, { tag: 0x0131, type: 2, count: 0, externalBytes: enc('PikbayOS 18.2') });
    ifd0Entries.splice(6, 0, { tag: 0x013c, type: 2, count: 0, externalBytes: enc('RK3588-Workstation') });
  }
  const exifEntries: TiffBuilderEntry[] = profile ? [
    { tag: 0x9003, type: 2, count: 0, externalBytes: enc(profile.time) },
  ] : [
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

  const gpsEntries: TiffBuilderEntry[] = profile ? [
    { tag: 0, type: 1, count: 4, inlineBytes: new Uint8Array([2, 3, 0, 0]) },
    { tag: 1, type: 2, count: 2, externalBytes: enc(profile.latitude < 0 ? 'S' : 'N') },
    { tag: 2, type: 5, count: 3, externalBytes: dms(profile.latitude) },
    { tag: 3, type: 2, count: 2, externalBytes: enc(profile.longitude < 0 ? 'W' : 'E') },
    { tag: 4, type: 5, count: 3, externalBytes: dms(profile.longitude) },
  ] : [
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

  return tiff;
}

/** Wrap a raw TIFF in a JPEG EXIF marker, excluding any original metadata. */
export function jpegExif(tiff: Uint8Array) {
  if (tiff.length > 65527) throw new RangeError('EXIF too large');
  const block = new Uint8Array(10 + tiff.length);
  block.set([0xff, 0xe1, 0, 0, 0x45, 0x78, 0x69, 0x66, 0, 0]);
  new DataView(block.buffer).setUint16(2, 8 + tiff.length);
  block.set(tiff, 10);
  return block;
}

/** Add the sample-only forensic fields and a synthetic thumbnail to the generated demo. */
export function injectDemoGpsExifIntoJpeg(
  cleanJpeg: Uint8Array,
  orientation = 1,
  thumbnailJpeg?: Uint8Array
): Uint8Array {
  if (detectImageFormat(cleanJpeg) !== 'jpeg') return cleanJpeg;
  const block = jpegExif(buildTiff(orientation, undefined, thumbnailJpeg));
  const out = new Uint8Array(cleanJpeg.length + block.length);
  out.set(cleanJpeg.subarray(0, 2));
  out.set(block, 2);
  out.set(cleanJpeg.subarray(2), 2 + block.length);
  return out;
}
