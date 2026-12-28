// Storage capacity (SI 1000^n vs IEC 1024^n) and network bandwidth / transfer ETA calculator

export type StorageUnit =
  | 'B'
  | 'KB'
  | 'MB'
  | 'GB'
  | 'TB'
  | 'PB'
  | 'KiB'
  | 'MiB'
  | 'GiB'
  | 'TiB'
  | 'PiB';

export type RateUnit = 'bps' | 'Kbps' | 'Mbps' | 'Gbps';

export type OverheadProfile = 'raw' | 'lan_tcp' | 'vpn_tls';

export interface StorageUnitSpec {
  unit: StorageUnit;
  bytes: bigint;
  system: 'exact' | 'si' | 'iec';
}

export const STORAGE_UNIT_SPECS: readonly StorageUnitSpec[] = [
  { unit: 'B', bytes: 1n, system: 'exact' },
  { unit: 'KB', bytes: 1_000n, system: 'si' },
  { unit: 'MB', bytes: 1_000_000n, system: 'si' },
  { unit: 'GB', bytes: 1_000_000_000n, system: 'si' },
  { unit: 'TB', bytes: 1_000_000_000_000n, system: 'si' },
  { unit: 'PB', bytes: 1_000_000_000_000_000n, system: 'si' },
  { unit: 'KiB', bytes: 1_024n, system: 'iec' },
  { unit: 'MiB', bytes: 1_048_576n, system: 'iec' },
  { unit: 'GiB', bytes: 1_073_741_824n, system: 'iec' },
  { unit: 'TiB', bytes: 1_099_511_627_776n, system: 'iec' },
  { unit: 'PiB', bytes: 1_125_899_906_842_624n, system: 'iec' },
] as const;

export const RATE_UNIT_BITS: Readonly<Record<RateUnit, number>> = {
  bps: 1,
  Kbps: 1_000,
  Mbps: 1_000_000,
  Gbps: 1_000_000_000,
};

export const OVERHEAD_EFFICIENCY: Readonly<Record<OverheadProfile, number>> = {
  raw: 1.0,
  lan_tcp: 0.94, // Ethernet + IPv4/IPv6 + TCP ACK/MSS framing (~94.1% goodput on 1500 MTU)
  vpn_tls: 0.88, // WireGuard / IPsec + TLS record framing over WAN/Tailnet (~88% goodput)
};

export interface StorageRow {
  unit: StorageUnit;
  system: 'exact' | 'si' | 'iec';
  formatted: string;
}

export interface DiskNominalGap {
  siUnit: StorageUnit;
  iecUnit: StorageUnit;
  iecFormatted: string;
  apparentDiffPercent: string;
}

export interface StorageConversionResult {
  ok: true;
  exactBytes: bigint;
  exactBytesFormatted: string;
  siRows: StorageRow[];
  iecRows: StorageRow[];
  diskGap: DiskNominalGap | null;
}

const SCALE_FACTOR = 1_000_000_000n; // 10^9 fixed-point fractional precision for arbitrary inputs
const MAX_BYTES_CAP = 1_125_899_906_842_624n * 1_000_000_000n; // 10^9 PiB safety ceiling

function findUnitSpec(unit: StorageUnit): StorageUnitSpec {
  const found = STORAGE_UNIT_SPECS.find((s) => s.unit === unit);
  if (!found) throw new Error(`Unknown storage unit: ${unit}`);
  return found;
}

/**
 * Parses a positive decimal number string into fixed-point `value * 10^9` as `BigInt`.
 */
export function parsePositiveDecimalScaled(raw: string): bigint | null {
  const cleaned = raw.trim().replace(/[,_\s]+/g, '');
  if (!cleaned) return null;
  if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) return null;

  const unsigned = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
  const [intPart = '0', fracPart = ''] = unsigned.split('.');
  const cleanInt = intPart.replace(/^0+/, '') || '0';
  if (cleanInt.length > 18) return null;

  const fracPadded = fracPart.slice(0, 9).padEnd(9, '0');
  const tenthDigit = Number(fracPart[9] ?? '0');

  let scaled = BigInt(cleanInt) * SCALE_FACTOR + BigInt(fracPadded);
  if (tenthDigit >= 5) {
    scaled += 1n;
  }
  return scaled;
}

/**
 * Formats an exact rational `numerator / denominator` using `BigInt` fixed-point division
 * up to `maxDecimals` places, stripping trailing decimal zeros.
 */
export function formatRationalBigInt(
  numerator: bigint,
  denominator: bigint,
  maxDecimals = 4
): string {
  if (numerator === 0n) return '0';

  const pow = 10n ** BigInt(maxDecimals);
  // Half-up rounding: `(numerator * pow * 2 + denominator) / (2 * denominator)`
  const roundedScaled = (numerator * pow * 2n + denominator) / (denominator * 2n);
  const intPart = roundedScaled / pow;
  const fracPart = roundedScaled % pow;

  const intFormatted = intPart.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (maxDecimals <= 0 || fracPart === 0n) {
    return intFormatted;
  }

  const fracStr = fracPart
    .toString()
    .padStart(maxDecimals, '0')
    .replace(/0+$/, '');
  return fracStr ? `${intFormatted}.${fracStr}` : intFormatted;
}

const SI_TO_IEC_PAIR: Partial<Record<StorageUnit, StorageUnit>> = {
  GB: 'GiB',
  TB: 'TiB',
  PB: 'PiB',
  MB: 'MiB',
};

export function convertStorageCapacity(
  rawValue: string,
  fromUnit: StorageUnit
): StorageConversionResult | null {
  const scaledVal = parsePositiveDecimalScaled(rawValue);
  if (scaledVal === null) return null;

  const fromSpec = findUnitSpec(fromUnit);
  // `scaledBytes = exactBytes * SCALE_FACTOR`
  const scaledBytes = scaledVal * fromSpec.bytes;
  const exactBytes = (scaledBytes + SCALE_FACTOR / 2n) / SCALE_FACTOR;
  if (exactBytes > MAX_BYTES_CAP) return null;

  const siRows: StorageRow[] = [];
  const iecRows: StorageRow[] = [];

  for (const spec of STORAGE_UNIT_SPECS) {
    const denom = spec.bytes * SCALE_FACTOR;
    // Choose adaptive precision: exact integers for B, 4 decimals for common range, 6 for tiny fractions
    const decimals =
      spec.unit === 'B'
        ? 0
        : scaledBytes > 0n && scaledBytes < denom / 100n
          ? 6
          : 4;
    const formatted = formatRationalBigInt(scaledBytes, denom, decimals);
    const row: StorageRow = { unit: spec.unit, system: spec.system, formatted };

    if (spec.system === 'exact') {
      siRows.push(row);
    } else if (spec.system === 'si') {
      siRows.push(row);
    } else {
      iecRows.push(row);
    }
  }

  let diskGap: DiskNominalGap | null = null;
  const pairedIec = SI_TO_IEC_PAIR[fromUnit];
  if (pairedIec && scaledBytes > 0n) {
    const iecSpec = findUnitSpec(pairedIec);
    const iecFormatted = formatRationalBigInt(scaledBytes, iecSpec.bytes * SCALE_FACTOR, 2);
    const ratio = Number(fromSpec.bytes) / Number(iecSpec.bytes);
    const diffPct = ((1 - ratio) * 100).toFixed(2);
    diskGap = {
      siUnit: fromUnit,
      iecUnit: pairedIec,
      iecFormatted,
      apparentDiffPercent: diffPct,
    };
  }

  return {
    ok: true,
    exactBytes,
    exactBytesFormatted: exactBytes.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','),
    siRows,
    iecRows,
    diskGap,
  };
}

// ---------------------------------------------------------------------------
// Bandwidth & File Transfer ETA Calculator
// ---------------------------------------------------------------------------

export interface DurationBreakdown {
  totalSeconds: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  milliseconds: number;
}

export interface BandwidthEtaResult {
  ok: true;
  efficiencyRatio: number;
  rawBitsPerSec: number;
  effectiveBitsPerSec: number;
  /** Decimal megabytes per second (`10^6 B/s`) */
  effectiveMBps: string;
  /** Binary mebibytes per second (`2^20 B/s`, shown by OS file copy / browsers) */
  effectiveMiBps: string;
  /** Effective payload rate in `Mbps` */
  effectiveMbps: string;
  /** Payload transferred in 1 minute (formatted in GiB or MiB) */
  perMinuteTransfer: string;
  /** Payload transferred in 1 hour (formatted in TiB or GiB) */
  perHourTransfer: string;
  duration: DurationBreakdown;
}

function formatAutoIecBytes(bytesFloat: number): string {
  if (!Number.isFinite(bytesFloat) || bytesFloat <= 0) return '0 B';
  const units: ReadonlyArray<[string, number]> = [
    ['TiB', 1024 ** 4],
    ['GiB', 1024 ** 3],
    ['MiB', 1024 ** 2],
    ['KiB', 1024],
  ];
  for (const [label, size] of units) {
    if (bytesFloat >= size) {
      const val = bytesFloat / size;
      return `${val >= 100 ? val.toFixed(1) : val.toFixed(2)} ${label}`;
    }
  }
  return `${Math.round(bytesFloat)} B`;
}

function formatThroughputNumber(val: number): string {
  if (val === 0) return '0';
  if (val >= 1000) return val.toFixed(1);
  if (val >= 10) return val.toFixed(2);
  if (val >= 0.01) return val.toFixed(3);
  return val.toExponential(2);
}

export function decomposeDuration(totalSeconds: number): DurationBreakdown {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return {
      totalSeconds: 0,
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
      milliseconds: 0,
    };
  }

  if (totalSeconds < 1) {
    return {
      totalSeconds,
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
      milliseconds: Math.max(1, Math.round(totalSeconds * 1000)),
    };
  }

  const whole = Math.floor(totalSeconds);
  const ms = Math.round((totalSeconds - whole) * 1000);
  const days = Math.floor(whole / 86400);
  const hours = Math.floor((whole % 86400) / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;

  return {
    totalSeconds,
    days,
    hours,
    minutes,
    seconds,
    milliseconds: ms >= 1000 ? 999 : ms,
  };
}

export function computeBandwidthAndEta(params: {
  rawRate: string;
  rateUnit: RateUnit;
  rawFileSize: string;
  fileUnit: StorageUnit;
  overhead: OverheadProfile;
}): BandwidthEtaResult | null {
  const rateScaled = parsePositiveDecimalScaled(params.rawRate);
  const sizeScaled = parsePositiveDecimalScaled(params.rawFileSize);
  if (rateScaled === null || rateScaled <= 0n || sizeScaled === null) {
    return null;
  }

  const rateNum = Number(rateScaled) / 1e9;
  const rawBitsPerSec = rateNum * RATE_UNIT_BITS[params.rateUnit];
  if (!Number.isFinite(rawBitsPerSec) || rawBitsPerSec <= 0) {
    return null;
  }

  const efficiencyRatio = OVERHEAD_EFFICIENCY[params.overhead];
  const effectiveBitsPerSec = rawBitsPerSec * efficiencyRatio;
  const effectiveBytesPerSec = effectiveBitsPerSec / 8;

  const fileSpec = findUnitSpec(params.fileUnit);
  const fileBytes = (Number(sizeScaled) / 1e9) * Number(fileSpec.bytes);
  if (!Number.isFinite(fileBytes) || fileBytes < 0) {
    return null;
  }

  const totalSeconds = fileBytes === 0 ? 0 : fileBytes / effectiveBytesPerSec;
  if (!Number.isFinite(totalSeconds)) return null;

  return {
    ok: true,
    efficiencyRatio,
    rawBitsPerSec,
    effectiveBitsPerSec,
    effectiveMBps: formatThroughputNumber(effectiveBytesPerSec / 1_000_000),
    effectiveMiBps: formatThroughputNumber(effectiveBytesPerSec / (1024 * 1024)),
    effectiveMbps: formatThroughputNumber(effectiveBitsPerSec / 1_000_000),
    perMinuteTransfer: formatAutoIecBytes(effectiveBytesPerSec * 60),
    perHourTransfer: formatAutoIecBytes(effectiveBytesPerSec * 3600),
    duration: decomposeDuration(totalSeconds),
  };
}
