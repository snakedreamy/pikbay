// Self-contained ISO/IEC 18004 QR Code image decoder (finder locator + homography + GF(256) Reed-Solomon + UTF-8 bitstream)
// Zero external dependencies; works offline in all browsers (including Linux Chromium without OS BarcodeDetector) and Vitest.

import type { QrEccLevel } from './logic';

export interface QrDecodedResult {
  text: string;
  version: number | null;
  ecc: QrEccLevel | null;
  mask: number | null;
  engine: 'native' | 'pure-ts';
}

// ---------------------------------------------------------------------------
// ISO/IEC 18004 Tables (Versions 1..40, ECC L/M/Q/H)
// ---------------------------------------------------------------------------

// Format info 2-bit ECC indicator -> index into ECC tables (0=L, 1=M, 2=Q, 3=H) and label
// Format bits ECC field: 01 -> L (0), 00 -> M (1), 11 -> Q (2), 10 -> H (3)
const FORMAT_BITS_TO_ECC_INDEX: readonly [number, QrEccLevel][] = [
  [1, 'M'], // 00
  [0, 'L'], // 01
  [3, 'H'], // 10
  [2, 'Q'], // 11
];

const ECC_CODEWORDS_PER_BLOCK: readonly (readonly number[])[] = [
  [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
];

const NUM_ECC_BLOCKS: readonly (readonly number[])[] = [
  [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
];

const ALPHANUMERIC_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

function getAlignmentPositions(ver: number): number[] {
  if (ver === 1) return [];
  const numAlign = Math.floor(ver / 7) + 2;
  const step =
    ver === 32
      ? 26
      : Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2;
  const result = [6];
  for (let pos = ver * 4 + 10; result.length < numAlign; pos -= step) {
    result.splice(1, 0, pos);
  }
  return result;
}

// ---------------------------------------------------------------------------
// GF(256) Arithmetic & Reed-Solomon Decoder (primitive polynomial 0x11D)
// ---------------------------------------------------------------------------

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_EXP[i + 255] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function gfDiv(a: number, b: number): number {
  if (b === 0) throw new Error('GF(256) division by zero');
  if (a === 0) return 0;
  return GF_EXP[(GF_LOG[a]! + 255 - GF_LOG[b]!) % 255]!;
}

function polyEvalAsc(coeffs: readonly number[], x: number): number {
  // Evaluates c[0] + c[1]*x + c[2]*x^2 + ...
  let res = 0;
  let power = 1;
  for (let i = 0; i < coeffs.length; i += 1) {
    if (coeffs[i] !== 0) {
      res ^= gfMul(coeffs[i]!, power);
    }
    power = gfMul(power, x);
  }
  return res;
}

export function reedSolomonDecodeBlock(
  codewords: Uint8Array,
  eccCount: number
): Uint8Array | null {
  const n = codewords.length;
  const dataLen = n - eccCount;
  if (dataLen <= 0 || eccCount <= 0) return null;

  const syndromes = new Uint8Array(eccCount);
  let hasError = false;
  for (let i = 0; i < eccCount; i += 1) {
    const root = GF_EXP[i]!;
    let s = 0;
    for (let j = 0; j < n; j += 1) {
      s = gfMul(s, root) ^ codewords[j]!;
    }
    syndromes[i] = s;
    if (s !== 0) hasError = true;
  }

  if (!hasError) {
    return codewords.slice(0, dataLen);
  }

  // Berlekamp-Massey for error locator Lambda(z) = 1 + Lambda_1 z + ...
  let C = [1];
  let B = [1];
  let L = 0;
  let m = 1;
  let b = 1;

  for (let nIdx = 0; nIdx < eccCount; nIdx += 1) {
    let d = syndromes[nIdx]!;
    for (let i = 1; i <= L; i += 1) {
      if ((C[i] ?? 0) !== 0 && syndromes[nIdx - i] !== 0) {
        d ^= gfMul(C[i]!, syndromes[nIdx - i]!);
      }
    }
    if (d === 0) {
      m += 1;
    } else {
      const T = C.slice();
      const factor = gfDiv(d, b);
      while (C.length < B.length + m) C.push(0);
      for (let i = 0; i < B.length; i += 1) {
        C[i + m] = (C[i + m] ?? 0) ^ gfMul(factor, B[i]!);
      }
      if (2 * L <= nIdx) {
        L = nIdx + 1 - L;
        B = T;
        b = d;
        m = 1;
      } else {
        m += 1;
      }
    }
  }

  if (L * 2 > eccCount || L <= 0) return null;

  // Chien search: array index `j` corresponds to degree `k = n - 1 - j`, X = alpha^k, X^-1 = alpha^(255 - (k % 255))
  const errPositions: number[] = [];
  for (let j = 0; j < n; j += 1) {
    const k = (n - 1 - j) % 255;
    const xInv = GF_EXP[(255 - k) % 255]!;
    if (polyEvalAsc(C, xInv) === 0) {
      errPositions.push(j);
    }
  }

  if (errPositions.length !== L) return null;

  // Omega(z) = (S(z) * C(z)) mod z^eccCount
  const omega = new Array<number>(eccCount).fill(0);
  for (let i = 0; i < eccCount; i += 1) {
    for (let j = 0; j < C.length && i + j < eccCount; j += 1) {
      omega[i + j] = omega[i + j]! ^ gfMul(syndromes[i]!, C[j]!);
    }
  }

  // Formal derivative C'(z) = C[1] + C[3] z^2 + C[5] z^4 + ...
  const cDeriv: number[] = [];
  for (let i = 1; i < C.length; i += 2) {
    cDeriv.push(C[i]!, 0);
  }
  if (cDeriv.length === 0) return null;

  // Forney's formula (b = 0): e_j = X * Omega(X^-1) / C'(X^-1)
  const corrected = codewords.slice();
  for (const pos of errPositions) {
    const k = (n - 1 - pos) % 255;
    const xVal = GF_EXP[k]!;
    const xInv = GF_EXP[(255 - k) % 255]!;
    const num = gfMul(xVal, polyEvalAsc(omega, xInv));
    const den = polyEvalAsc(cDeriv, xInv);
    if (den === 0) return null;
    corrected[pos] = corrected[pos]! ^ gfDiv(num, den);
  }

  // Re-verify all syndromes are now zero
  for (let i = 0; i < eccCount; i += 1) {
    const root = GF_EXP[i]!;
    let s = 0;
    for (let j = 0; j < n; j += 1) {
      s = gfMul(s, root) ^ corrected[j]!;
    }
    if (s !== 0) return null;
  }

  return corrected.slice(0, dataLen);
}

// ---------------------------------------------------------------------------
// QR Matrix Bit Unmasking, RS De-interleaving & Segment Bitstream Decoding
// ---------------------------------------------------------------------------

function popcount32(x: number): number {
  let v = x >>> 0;
  let c = 0;
  while (v) {
    v &= v - 1;
    c += 1;
  }
  return c;
}

function encodeBchFormat(data5: number): number {
  let rem = data5;
  for (let i = 0; i < 10; i += 1) {
    rem = (rem << 1) ^ ((rem >>> 9) * 1335);
  }
  return ((data5 << 10) | rem) ^ 21522;
}

function decodeFormatBits15(raw15A: number, raw15B: number): {
  eccIndex: number;
  ecc: QrEccLevel;
  mask: number;
} | null {
  let bestDist = 4; // Allow up to 3 bit errors per BCH(15,5) specification
  let bestData = -1;

  for (let d = 0; d < 32; d += 1) {
    const valid = encodeBchFormat(d);
    const dist = Math.min(popcount32(raw15A ^ valid), popcount32(raw15B ^ valid));
    if (dist < bestDist) {
      bestDist = dist;
      bestData = d;
    }
  }

  if (bestData < 0) return null;
  const eccField = (bestData >>> 3) & 0x03;
  const mask = bestData & 0x07;
  const [eccIndex, ecc] = FORMAT_BITS_TO_ECC_INDEX[eccField]!;
  return { eccIndex, ecc, mask };
}

function decodeGolayVersion18(raw18A: number, raw18B: number): number | null {
  let bestDist = 4;
  let bestVer = -1;
  for (let v = 7; v <= 40; v += 1) {
    let rem = v;
    for (let i = 0; i < 12; i += 1) {
      rem = (rem << 1) ^ ((rem >>> 11) * 7973);
    }
    const valid = (v << 12) | rem;
    const dist = Math.min(popcount32(raw18A ^ valid), popcount32(raw18B ^ valid));
    if (dist < bestDist) {
      bestDist = dist;
      bestVer = v;
    }
  }
  return bestVer > 0 ? bestVer : null;
}

function buildFunctionMask(version: number): boolean[][] {
  const size = version * 4 + 17;
  const isFunc = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

  const markBox = (cx: number, cy: number, half: number) => {
    for (let dy = -half; dy <= half; dy += 1) {
      for (let dx = -half; dx <= half; dx += 1) {
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && x < size && y >= 0 && y < size) {
          isFunc[y]![x] = true;
        }
      }
    }
  };

  for (let i = 0; i < size; i += 1) {
    isFunc[6]![i] = true;
    isFunc[i]![6] = true;
  }

  markBox(3, 3, 4);
  markBox(size - 4, 3, 4);
  markBox(3, size - 4, 4);

  const align = getAlignmentPositions(version);
  for (let i = 0; i < align.length; i += 1) {
    for (let j = 0; j < align.length; j += 1) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === align.length - 1) ||
        (i === align.length - 1 && j === 0)
      ) {
        continue;
      }
      markBox(align[i]!, align[j]!, 2);
    }
  }

  // Format bits + dark module
  for (let i = 0; i <= 8; i += 1) {
    isFunc[i]![8] = true;
    isFunc[8]![i] = true;
  }
  for (let i = 0; i < 8; i += 1) {
    isFunc[8]![size - 1 - i] = true;
    isFunc[size - 1 - i]![8] = true;
  }

  if (version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      isFunc[b]![a] = true;
      isFunc[a]![b] = true;
    }
  }

  return isFunc;
}

function shouldInvertForMask(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    case 7:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      return false;
  }
}

class BitReader {
  private bitOffset = 0;
  private readonly bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  remaining(): number {
    return this.bytes.length * 8 - this.bitOffset;
  }

  readBits(count: number): number {
    let val = 0;
    for (let i = 0; i < count; i += 1) {
      if (this.bitOffset >= this.bytes.length * 8) {
        throw new Error('Unexpected end of QR bitstream');
      }
      const byteIdx = this.bitOffset >>> 3;
      const bitIdx = 7 - (this.bitOffset & 7);
      val = (val << 1) | ((this.bytes[byteIdx]! >>> bitIdx) & 1);
      this.bitOffset += 1;
    }
    return val;
  }
}

function charCountBits(mode: number, version: number): number {
  const tier = version <= 9 ? 0 : version <= 26 ? 1 : 2;
  if (mode === 1) return [10, 12, 14][tier]!; // Numeric
  if (mode === 2) return [9, 11, 13][tier]!; // Alphanumeric
  if (mode === 4) return [8, 16, 16][tier]!; // Byte
  if (mode === 8 || mode === 13) return [8, 10, 12][tier]!; // Kanji / Hanzi
  return 0;
}

function decodeQrDataStream(dataBytes: Uint8Array, version: number): string | null {
  const br = new BitReader(dataBytes);
  const textChunks: string[] = [];
  let byteChunks: number[] = [];

  const flushBytes = () => {
    if (byteChunks.length === 0) return;
    const u8 = new Uint8Array(byteChunks);
    byteChunks = [];
    // Decode as UTF-8 when valid UTF-8, otherwise ISO-8859-1 fallback
    try {
      textChunks.push(new TextDecoder('utf-8', { fatal: true }).decode(u8));
    } catch {
      textChunks.push(new TextDecoder('iso-8859-1').decode(u8));
    }
  };

  try {
    while (br.remaining() >= 4) {
      const mode = br.readBits(4);
      if (mode === 0) {
        // Terminator 0000
        break;
      }

      if (mode === 7) {
        // ECI mode: read designator (1..3 bytes)
        const first = br.readBits(8);
        if ((first & 0x80) !== 0 && (first & 0xc0) === 0x80) {
          br.readBits(8);
        } else if ((first & 0xe0) === 0xc0) {
          br.readBits(16);
        }
        continue;
      }

      if (mode === 3) {
        // Structured Append header (skip 16 bits: index + total + parity)
        br.readBits(16);
        continue;
      }

      if (mode === 5 || mode === 9) {
        // FNC1 first position
        continue;
      }

      if (mode === 1) {
        flushBytes();
        const count = br.readBits(charCountBits(1, version));
        let rem = count;
        let s = '';
        while (rem >= 3) {
          const v = br.readBits(10);
          if (v >= 1000) return null;
          s += String(v).padStart(3, '0');
          rem -= 3;
        }
        if (rem === 2) {
          const v = br.readBits(7);
          if (v >= 100) return null;
          s += String(v).padStart(2, '0');
        } else if (rem === 1) {
          const v = br.readBits(4);
          if (v >= 10) return null;
          s += String(v);
        }
        textChunks.push(s);
      } else if (mode === 2) {
        flushBytes();
        const count = br.readBits(charCountBits(2, version));
        let rem = count;
        let s = '';
        while (rem >= 2) {
          const v = br.readBits(11);
          if (v >= 45 * 45) return null;
          s += ALPHANUMERIC_CHARS[Math.floor(v / 45)]! + ALPHANUMERIC_CHARS[v % 45]!;
          rem -= 2;
        }
        if (rem === 1) {
          const v = br.readBits(6);
          if (v >= 45) return null;
          s += ALPHANUMERIC_CHARS[v]!;
        }
        textChunks.push(s);
      } else if (mode === 4) {
        const count = br.readBits(charCountBits(4, version));
        for (let i = 0; i < count; i += 1) {
          byteChunks.push(br.readBits(8));
        }
      } else {
        return null;
      }
    }

    flushBytes();
    return textChunks.join('');
  } catch {
    return null;
  }
}

export function decodeQrMatrix(modules: readonly (readonly boolean[])[]): {
  text: string;
  version: number;
  ecc: QrEccLevel;
  mask: number;
} | null {
  const size = modules.length;
  if (size < 21 || size > 177 || (size - 17) % 4 !== 0) return null;
  let version = (size - 17) / 4;

  if (version >= 7) {
    let vA = 0;
    let vB = 0;
    for (let i = 0; i < 18; i += 1) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      if (modules[b]?.[a]) vA |= 1 << i;
      if (modules[a]?.[b]) vB |= 1 << i;
    }
    const verChecked = decodeGolayVersion18(vA, vB);
    if (verChecked !== null && verChecked !== version) {
      return null;
    }
  }

  // Read both copies of 15-bit format info (matching drawFormatBits bit positions)
  let fmtA = 0;
  for (let i = 0; i <= 5; i += 1) {
    if (modules[i]?.[8]) fmtA |= 1 << i;
  }
  if (modules[7]?.[8]) fmtA |= 1 << 6;
  if (modules[8]?.[8]) fmtA |= 1 << 7;
  if (modules[8]?.[7]) fmtA |= 1 << 8;
  for (let i = 9; i < 15; i += 1) {
    if (modules[8]?.[14 - i]) fmtA |= 1 << i;
  }

  let fmtB = 0;
  for (let i = 0; i < 8; i += 1) {
    if (modules[8]?.[size - 1 - i]) fmtB |= 1 << i;
  }
  for (let i = 8; i < 15; i += 1) {
    if (modules[size - 15 + i]?.[8]) fmtB |= 1 << i;
  }

  const fmt = decodeFormatBits15(fmtA, fmtB);
  if (!fmt) return null;

  const isFunc = buildFunctionMask(version);
  let totalDataModules = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!isFunc[y]![x]) totalDataModules += 1;
    }
  }

  const totalCodewords = Math.floor(totalDataModules / 8);
  const rawCodewords = new Uint8Array(totalCodewords);
  let bitIdx = 0;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert += 1) {
      const y = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        if (!isFunc[y]![x] && bitIdx < totalCodewords * 8) {
          let dark = Boolean(modules[y]?.[x]);
          if (shouldInvertForMask(fmt.mask, x, y)) {
            dark = !dark;
          }
          if (dark) {
            rawCodewords[bitIdx >>> 3] |= 1 << (7 - (bitIdx & 7));
          }
          bitIdx += 1;
        }
      }
    }
  }

  // De-interleave RS blocks and run Reed-Solomon error correction
  const numBlocks = NUM_ECC_BLOCKS[fmt.eccIndex]![version]!;
  const blockEccLen = ECC_CODEWORDS_PER_BLOCK[fmt.eccIndex]![version]!;
  const numShortBlocks = numBlocks - (totalCodewords % numBlocks);
  const shortBlockTotalLen = Math.floor(totalCodewords / numBlocks);
  const shortDataLen = shortBlockTotalLen - blockEccLen;

  const blocks = Array.from({ length: numBlocks }, (_, bIdx) => {
    const len = shortBlockTotalLen + (bIdx < numShortBlocks ? 0 : 1);
    return new Uint8Array(len);
  });

  let cwPtr = 0;
  // Data codewords round-robin across blocks
  for (let col = 0; col <= shortDataLen; col += 1) {
    for (let bIdx = 0; bIdx < numBlocks; bIdx += 1) {
      if (col === shortDataLen && bIdx < numShortBlocks) continue;
      blocks[bIdx]![col] = rawCodewords[cwPtr++]!;
    }
  }
  // ECC codewords round-robin across blocks
  for (let eCol = 0; eCol < blockEccLen; eCol += 1) {
    for (let bIdx = 0; bIdx < numBlocks; bIdx += 1) {
      const dataLen = shortDataLen + (bIdx < numShortBlocks ? 0 : 1);
      blocks[bIdx]![dataLen + eCol] = rawCodewords[cwPtr++]!;
    }
  }

  const decodedParts: Uint8Array[] = [];
  let totalDataLen = 0;
  for (let bIdx = 0; bIdx < numBlocks; bIdx += 1) {
    const correctedData = reedSolomonDecodeBlock(blocks[bIdx]!, blockEccLen);
    if (!correctedData) return null;
    decodedParts.push(correctedData);
    totalDataLen += correctedData.length;
  }

  const fullData = new Uint8Array(totalDataLen);
  let off = 0;
  for (const part of decodedParts) {
    fullData.set(part, off);
    off += part.length;
  }

  const text = decodeQrDataStream(fullData, version);
  if (text === null) return null;

  return {
    text,
    version,
    ecc: fmt.ecc,
    mask: fmt.mask,
  };
}

// ---------------------------------------------------------------------------
// Raster Image Finder Locator + 8-DOF Perspective Homography Sampler
// ---------------------------------------------------------------------------

interface FinderCenter {
  x: number;
  y: number;
  moduleSize: number;
  count: number;
}

function binarizeRgbaHybrid(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  invertPolarity = false
): Uint8Array {
  const n = width * height;
  const lum = new Uint8Array(n);
  let gMin = 255;
  let gMax = 0;

  for (let i = 0; i < n; i += 1) {
    const p = i * 4;
    const alpha = rgba[p + 3]!;
    // Composite transparent pixels over white background
    const r = alpha === 255 ? rgba[p]! : Math.round((rgba[p]! * alpha + 255 * (255 - alpha)) / 255);
    const g = alpha === 255 ? rgba[p + 1]! : Math.round((rgba[p + 1]! * alpha + 255 * (255 - alpha)) / 255);
    const b = alpha === 255 ? rgba[p + 2]! : Math.round((rgba[p + 2]! * alpha + 255 * (255 - alpha)) / 255);
    let l = (77 * r + 150 * g + 29 * b) >> 8;
    if (invertPolarity) l = 255 - l;
    lum[i] = l;
    if (l < gMin) gMin = l;
    if (l > gMax) gMax = l;
  }

  const globalMid = (gMin + gMax) * 0.5;
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));

  for (let y = 0; y < height; y += 1) {
    let rowSum = 0;
    const rowOff = y * width;
    const intPrev = y * stride;
    const intCur = (y + 1) * stride;
    for (let x = 0; x < width; x += 1) {
      rowSum += lum[rowOff + x]!;
      integral[intCur + x + 1] = integral[intPrev + x + 1]! + rowSum;
    }
  }

  const rad = Math.max(16, Math.round(Math.min(width, height) / 8));
  const bin = new Uint8Array(n);

  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - rad);
    const y1 = Math.min(height, y + rad + 1);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - rad);
      const x1 = Math.min(width, x + rad + 1);
      const area = (x1 - x0) * (y1 - y0);
      const sum =
        integral[y1 * stride + x1]! -
        integral[y0 * stride + x1]! -
        integral[y1 * stride + x0]! +
        integral[y0 * stride + x0]!;
      const localMean = sum / area;
      const threshold = localMean * 0.72 + globalMid * 0.28 - 3;
      bin[y * width + x] = lum[y * width + x]! < threshold ? 1 : 0;
    }
  }

  return bin;
}

function isRatio11311(counts: readonly number[]): boolean {
  let total = 0;
  for (let i = 0; i < 5; i += 1) {
    if (counts[i]! <= 0) return false;
    total += counts[i]!;
  }
  if (total < 7) return false;
  const unit = total / 7;
  const maxVar = unit * 0.65;
  return (
    Math.abs(counts[0]! - unit) < maxVar &&
    Math.abs(counts[1]! - unit) < maxVar &&
    Math.abs(counts[2]! - 3 * unit) < 3 * maxVar &&
    Math.abs(counts[3]! - unit) < maxVar &&
    Math.abs(counts[4]! - unit) < maxVar
  );
}

function crossCheckLine(
  bin: Uint8Array,
  width: number,
  height: number,
  startX: number,
  startY: number,
  dx: number,
  dy: number,
  maxTotal: number
): { centerOffset: number; total: number } | null {
  const sx = Math.round(startX);
  const sy = Math.round(startY);
  if (sx < 0 || sx >= width || sy < 0 || sy >= height) return null;
  if (bin[sy * width + sx] !== 1) return null;

  const counts = [0, 0, 0, 0, 0];

  // Walk negative direction from center dark run (state 2 -> 1 -> 0)
  let x = sx;
  let y = sy;
  while (x >= 0 && x < width && y >= 0 && y < height && bin[y * width + x] === 1) {
    counts[2] += 1;
    x -= dx;
    y -= dy;
  }
  if (x < 0 || x >= width || y < 0 || y >= height) return null;
  while (
    x >= 0 &&
    x < width &&
    y >= 0 &&
    y < height &&
    bin[y * width + x] === 0 &&
    counts[1]! <= maxTotal
  ) {
    counts[1] += 1;
    x -= dx;
    y -= dy;
  }
  if (x < 0 || x >= width || y < 0 || y >= height || counts[1]! > maxTotal) return null;
  while (
    x >= 0 &&
    x < width &&
    y >= 0 &&
    y < height &&
    bin[y * width + x] === 1 &&
    counts[0]! <= maxTotal
  ) {
    counts[0] += 1;
    x -= dx;
    y -= dy;
  }

  const negSpan = counts[2]! - 1 + counts[1]! + counts[0]!;

  // Walk positive direction from center dark run (state 2 -> 3 -> 4)
  x = sx + dx;
  y = sy + dy;
  while (x >= 0 && x < width && y >= 0 && y < height && bin[y * width + x] === 1) {
    counts[2] += 1;
    x += dx;
    y += dy;
  }
  if (x < 0 || x >= width || y < 0 || y >= height) return null;
  while (
    x >= 0 &&
    x < width &&
    y >= 0 &&
    y < height &&
    bin[y * width + x] === 0 &&
    counts[3]! <= maxTotal
  ) {
    counts[3] += 1;
    x += dx;
    y += dy;
  }
  if (x < 0 || x >= width || y < 0 || y >= height || counts[3]! > maxTotal) return null;
  while (
    x >= 0 &&
    x < width &&
    y >= 0 &&
    y < height &&
    bin[y * width + x] === 1 &&
    counts[4]! <= maxTotal
  ) {
    counts[4] += 1;
    x += dx;
    y += dy;
  }

  const total = counts[0]! + counts[1]! + counts[2]! + counts[3]! + counts[4]!;
  if (Math.abs(total - maxTotal) > Math.max(maxTotal, total) * 0.45) return null;
  if (!isRatio11311(counts)) return null;

  const endOffset = total - 1 - negSpan;
  const centerOffset = endOffset - total / 2 + 0.5;
  return { centerOffset, total };
}

function findFinderCenters(bin: Uint8Array, width: number, height: number): FinderCenter[] {
  const centers: FinderCenter[] = [];
  const rowStep = Math.max(1, Math.floor(height / 360));

  const registerCandidate = (y: number, endX: number, counts: readonly number[]) => {
    const hTotal = counts[0]! + counts[1]! + counts[2]! + counts[3]! + counts[4]!;
    const cx0 = endX - hTotal / 2;

    const vCheck = crossCheckLine(bin, width, height, cx0, y, 0, 1, hTotal);
    if (!vCheck) return;
    const cy = y + vCheck.centerOffset;

    const hCheck = crossCheckLine(bin, width, height, cx0, cy, 1, 0, vCheck.total);
    if (!hCheck) return;
    const cx = Math.round(cx0) + hCheck.centerOffset;

    const dCheck = crossCheckLine(
      bin,
      width,
      height,
      cx,
      cy,
      1,
      1,
      (hCheck.total + vCheck.total) * 0.5
    );
    if (!dCheck) return;

    const modSize = (hCheck.total + vCheck.total) / 14;
    for (const c of centers) {
      const avgMod = (c.moduleSize + modSize) * 0.5;
      if (Math.hypot(c.x - cx, c.y - cy) <= avgMod * 3) {
        const w = c.count + 1;
        c.x = (c.x * c.count + cx) / w;
        c.y = (c.y * c.count + cy) / w;
        c.moduleSize = (c.moduleSize * c.count + modSize) / w;
        c.count = w;
        return;
      }
    }
    centers.push({ x: cx, y: cy, moduleSize: modSize, count: 1 });
  };

  for (let y = 0; y < height; y += rowStep) {
    const counts = [0, 0, 0, 0, 0];
    let state = 0;
    const rowOff = y * width;

    for (let x = 0; x < width; x += 1) {
      if (bin[rowOff + x] === 1) {
        if ((state & 1) === 1) state += 1;
        counts[state] += 1;
      } else if (state === 0) {
        if (counts[0]! > 0) {
          state = 1;
          counts[1] = 1;
        }
      } else if (state === 4) {
        if (isRatio11311(counts)) {
          registerCandidate(y, x, counts);
        }
        counts[0] = counts[2]!;
        counts[1] = counts[3]!;
        counts[2] = counts[4]!;
        counts[3] = 1;
        counts[4] = 0;
        state = 3;
      } else {
        if ((state & 1) === 0) state += 1;
        counts[state] += 1;
      }
    }
    if (state === 4 && isRatio11311(counts)) {
      registerCandidate(y, width, counts);
    }
  }

  return centers.sort((a, b) => b.count - a.count);
}

function findAlignmentCenterNear(
  bin: Uint8Array,
  width: number,
  height: number,
  predX: number,
  predY: number,
  moduleSize: number
): { x: number; y: number } | null {
  const radius = Math.max(4, Math.round(moduleSize * 4));
  const xMin = Math.max(2, Math.round(predX - radius));
  const xMax = Math.min(width - 3, Math.round(predX + radius));
  const yMin = Math.max(2, Math.round(predY - radius));
  const yMax = Math.min(height - 3, Math.round(predY + radius));

  let best: { x: number; y: number; dist: number } | null = null;
  const maxUnit = moduleSize * 2.2;

  const check111 = (sx: number, sy: number, dx: number, dy: number): number | null => {
    if (bin[sy * width + sx] !== 1) return null;
    const c = [0, 1, 0];
    let x = sx - dx;
    let y = sy - dy;
    while (x >= 0 && x < width && y >= 0 && y < height && bin[y * width + x] === 1 && c[1]! <= maxUnit) {
      c[1] += 1;
      x -= dx;
      y -= dy;
    }
    const negDark = c[1]! - 1;
    while (x >= 0 && x < width && y >= 0 && y < height && bin[y * width + x] === 0 && c[0]! <= maxUnit) {
      c[0] += 1;
      x -= dx;
      y -= dy;
    }
    x = sx + dx;
    y = sy + dy;
    while (x >= 0 && x < width && y >= 0 && y < height && bin[y * width + x] === 1 && c[1]! <= maxUnit * 2) {
      c[1] += 1;
      x += dx;
      y += dy;
    }
    while (x >= 0 && x < width && y >= 0 && y < height && bin[y * width + x] === 0 && c[2]! <= maxUnit) {
      c[2] += 1;
      x += dx;
      y += dy;
    }
    if (c[0]! === 0 || c[2]! === 0) return null;
    if (
      Math.abs(c[0]! - moduleSize) > moduleSize * 0.85 ||
      Math.abs(c[1]! - moduleSize) > moduleSize * 0.85 ||
      Math.abs(c[2]! - moduleSize) > moduleSize * 0.85
    ) {
      return null;
    }
    const posDark = c[1]! - 1 - negDark;
    return (posDark - negDark) * 0.5;
  };

  for (let y = yMin; y <= yMax; y += 1) {
    for (let x = xMin; x <= xMax; x += 1) {
      if (bin[y * width + x] !== 1) continue;
      const hx = check111(x, y, 1, 0);
      if (hx === null) continue;
      const cx = Math.round(x + hx);
      const vy = check111(cx, y, 0, 1);
      if (vy === null) continue;
      const fx = x + hx;
      const fy = y + vy;
      const d = Math.hypot(fx - predX, fy - predY);
      if (!best || d < best.dist) {
        best = { x: fx, y: fy, dist: d };
      }
    }
  }

  return best ? { x: best.x, y: best.y } : null;
}

// Solves 8x8 linear system for projective homography mapping 4 module coords (u,v) -> 4 pixel coords (x,y)
function computeHomography4Pt(
  src: ReadonlyArray<[number, number]>,
  dst: ReadonlyArray<[number, number]>
): Float64Array | null {
  const A: number[][] = [];
  const B: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const [u, v] = src[i]!;
    const [x, y] = dst[i]!;
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    B.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    B.push(y);
  }

  for (let col = 0; col < 8; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < 8; r += 1) {
      if (Math.abs(A[r]![col]!) > Math.abs(A[pivot]![col]!)) pivot = r;
    }
    if (Math.abs(A[pivot]![col]!) < 1e-10) return null;
    [A[col], A[pivot]] = [A[pivot]!, A[col]!];
    [B[col], B[pivot]] = [B[pivot]!, B[col]!];

    const div = A[col]![col]!;
    for (let c = col; c < 8; c += 1) A[col]![c]! /= div;
    B[col]! /= div;

    for (let r = 0; r < 8; r += 1) {
      if (r === col) continue;
      const factor = A[r]![col]!;
      if (factor === 0) continue;
      for (let c = col; c < 8; c += 1) {
        A[r]![c]! -= factor * A[col]![c]!;
      }
      B[r]! -= factor * B[col]!;
    }
  }

  return new Float64Array([...B, 1]);
}

function sampleMatrixWithTransform(
  bin: Uint8Array,
  width: number,
  height: number,
  dim: number,
  mapPoint: (u: number, v: number) => [number, number]
): boolean[][] {
  const offsets: ReadonlyArray<[number, number]> = [
    [0.5, 0.5],
    [0.34, 0.34],
    [0.66, 0.34],
    [0.34, 0.66],
    [0.66, 0.66],
  ];

  const grid: boolean[][] = Array.from({ length: dim }, () => new Array<boolean>(dim).fill(false));
  for (let my = 0; my < dim; my += 1) {
    for (let mx = 0; mx < dim; mx += 1) {
      let votes = 0;
      for (const [du, dv] of offsets) {
        const [px, py] = mapPoint(mx + du, my + dv);
        const ix = Math.round(px);
        const iy = Math.round(py);
        if (ix >= 0 && ix < width && iy >= 0 && iy < height && bin[iy * width + ix] === 1) {
          votes += 1;
        }
      }
      grid[my]![mx] = votes >= 3;
    }
  }
  return grid;
}

function tryDecodeFromBinarized(
  bin: Uint8Array,
  width: number,
  height: number
): QrDecodedResult | null {
  const candidates = findFinderCenters(bin, width, height).slice(0, 12);
  if (candidates.length < 3) return null;

  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      for (let k = j + 1; k < candidates.length; k += 1) {
        const pts = [candidates[i]!, candidates[j]!, candidates[k]!];
        const d01 = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
        const d12 = Math.hypot(pts[1]!.x - pts[2]!.x, pts[1]!.y - pts[2]!.y);
        const d02 = Math.hypot(pts[0]!.x - pts[2]!.x, pts[0]!.y - pts[2]!.y);

        let tl: FinderCenter;
        let pA: FinderCenter;
        let pB: FinderCenter;
        if (d12 >= d01 && d12 >= d02) {
          [tl, pA, pB] = [pts[0]!, pts[1]!, pts[2]!];
        } else if (d02 >= d01 && d02 >= d12) {
          [tl, pA, pB] = [pts[1]!, pts[0]!, pts[2]!];
        } else {
          [tl, pA, pB] = [pts[2]!, pts[0]!, pts[1]!];
        }

        const vAx = pA.x - tl.x;
        const vAy = pA.y - tl.y;
        const vBx = pB.x - tl.x;
        const vBy = pB.y - tl.y;
        const lenA = Math.hypot(vAx, vAy);
        const lenB = Math.hypot(vBx, vBy);
        if (lenA < 10 || lenB < 10) continue;
        if (Math.abs(lenA - lenB) / Math.max(lenA, lenB) > 0.35) continue;

        const cosAngle = (vAx * vBx + vAy * vBy) / (lenA * lenB);
        if (Math.abs(cosAngle) > 0.35) continue;

        const cross = vAx * vBy - vAy * vBx;
        if (Math.abs(cross) < 1e-3) continue;
        const [tr, bl] = cross > 0 ? [pA, pB] : [pB, pA];

        const avgMod = (tl.moduleSize + tr.moduleSize + bl.moduleSize) / 3;
        const rawDim = ((lenA + lenB) * 0.5) / avgMod + 7;
        const estVer = Math.max(1, Math.min(40, Math.round((rawDim - 17) / 4)));
        const verTrials = [estVer, estVer - 1, estVer + 1].filter(
          (v, idx, arr) => v >= 1 && v <= 40 && arr.indexOf(v) === idx
        );

        for (const ver of verTrials) {
          const dim = ver * 4 + 17;
          const span = dim - 7;

          // 1. Try 8-DOF homography with bottom-right alignment pattern when version >= 2
          if (ver >= 2) {
            const ratio = (dim - 10) / span;
            const predX = tl.x + ratio * ((tr.x - tl.x) + (bl.x - tl.x));
            const predY = tl.y + ratio * ((tr.y - tl.y) + (bl.y - tl.y));
            const alignPt = findAlignmentCenterNear(bin, width, height, predX, predY, avgMod);
            if (alignPt) {
              const H = computeHomography4Pt(
                [
                  [3.5, 3.5],
                  [dim - 3.5, 3.5],
                  [3.5, dim - 3.5],
                  [dim - 6.5, dim - 6.5],
                ],
                [
                  [tl.x, tl.y],
                  [tr.x, tr.y],
                  [bl.x, bl.y],
                  [alignPt.x, alignPt.y],
                ]
              );
              if (H) {
                const grid = sampleMatrixWithTransform(bin, width, height, dim, (u, v) => {
                  const w = H[6]! * u + H[7]! * v + H[8]!;
                  return [
                    (H[0]! * u + H[1]! * v + H[2]!) / w,
                    (H[3]! * u + H[4]! * v + H[5]!) / w,
                  ];
                });
                const res = decodeQrMatrix(grid);
                if (res) {
                  return { ...res, engine: 'pure-ts' };
                }
              }
            }
          }

          // 2. Affine 3-finder fallback (handles Version 1 and clean flat screenshots)
          const ux = (tr.x - tl.x) / span;
          const uy = (tr.y - tl.y) / span;
          const vx = (bl.x - tl.x) / span;
          const vy = (bl.y - tl.y) / span;
          const grid = sampleMatrixWithTransform(bin, width, height, dim, (u, v) => [
            tl.x + (u - 3.5) * ux + (v - 3.5) * vx,
            tl.y + (u - 3.5) * uy + (v - 3.5) * vy,
          ]);
          const res = decodeQrMatrix(grid);
          if (res) {
            return { ...res, engine: 'pure-ts' };
          }
        }
      }
    }
  }

  return null;
}

/**
 * Decodes a QR code directly from an RGBA pixel buffer (supports standard dark-on-light
 * as well as dark-mode inverted light-on-dark QR codes).
 */
export function decodeQrFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): QrDecodedResult | null {
  if (width < 21 || height < 21 || rgba.length < width * height * 4) {
    return null;
  }

  const normalBin = binarizeRgbaHybrid(rgba, width, height, false);
  const normalRes = tryDecodeFromBinarized(normalBin, width, height);
  if (normalRes) return normalRes;

  // Retry inverted polarity for dark-theme light-on-dark QR codes
  const invertedBin = binarizeRgbaHybrid(rgba, width, height, true);
  return tryDecodeFromBinarized(invertedBin, width, height);
}

interface NativeBarcodeDetectorCtor {
  new (opts?: { formats?: string[] }): {
    detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
  };
  getSupportedFormats?: () => Promise<string[]>;
}

/**
 * Decodes a QR code from an `ImageBitmap` in the browser:
 * tries hardware/OS `BarcodeDetector` first when available, then falls back to multi-scale pure-TS `decodeQrFromRgba`.
 */
export async function decodeQrFromImageBitmap(
  bitmap: ImageBitmap
): Promise<QrDecodedResult | null> {
  const Detector = (
    globalThis as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor }
  ).BarcodeDetector;

  if (Detector) {
    try {
      const supported = Detector.getSupportedFormats
        ? await Detector.getSupportedFormats()
        : ['qr_code'];
      if (supported.includes('qr_code')) {
        const detector = new Detector({ formats: ['qr_code'] });
        const found = await detector.detect(bitmap);
        const firstText = found.find((item) => typeof item.rawValue === 'string' && item.rawValue.length > 0)?.rawValue;
        if (firstText) {
          return {
            text: firstText,
            version: null,
            ecc: null,
            mask: null,
            engine: 'native',
          };
        }
      }
    } catch {
      // Fall through seamlessly to pure-TS decoder
    }
  }

  // Multi-scale pure-TS passes: original resolution (up to 1600px) and compact 900px pass
  const maxEdges = [1600, 900];
  for (const cap of maxEdges) {
    const longest = Math.max(bitmap.width, bitmap.height);
    const scale = longest > cap ? cap / longest : 1;
    const w = Math.max(21, Math.round(bitmap.width * scale));
    const h = Math.max(21, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) continue;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = scale < 1;
    ctx.drawImage(bitmap, 0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    const decoded = decodeQrFromRgba(imgData.data, w, h);
    if (decoded) return decoded;
    if (scale === 1) break;
  }

  return null;
}
