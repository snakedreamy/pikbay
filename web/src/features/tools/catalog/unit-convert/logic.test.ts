import { describe, expect, it } from 'vitest';
import {
  computeBandwidthAndEta,
  convertStorageCapacity,
  formatRationalBigInt,
} from './logic';

describe('unit-convert logic', () => {
  it('scales before rounding to bytes and validates separators', () => {
    expect(convertStorageCapacity('0.0000000001', 'TB')?.exactBytes).toBe(100n);
    expect(convertStorageCapacity('0.0000000005', 'TB')?.exactBytes).toBe(500n);
    expect(convertStorageCapacity('1,500', 'B')?.exactBytes).toBe(1500n);
    expect(convertStorageCapacity('1,5', 'TB')).toBeNull();
  });

  it('converts SI decimal and IEC binary storage capacities accurately with BigInt precision', () => {
    const res16Tb = convertStorageCapacity('16', 'TB');
    expect(res16Tb).not.toBeNull();
    if (!res16Tb) return;

    expect(res16Tb.exactBytes).toBe(16_000_000_000_000n);
    expect(res16Tb.exactBytesFormatted).toBe('16,000,000,000,000');

    const tibRow = res16Tb.iecRows.find((r) => r.unit === 'TiB');
    expect(tibRow?.formatted).toBe('14.5519');
    expect(res16Tb.diskGap).toEqual({
      siUnit: 'TB',
      iecUnit: 'TiB',
      iecFormatted: '14.55',
      apparentDiffPercent: '9.05',
    });

    const res64GiB = convertStorageCapacity('64', 'GiB');
    expect(res64GiB?.exactBytes).toBe(68_719_476_736n);
    const gbRow = res64GiB?.siRows.find((r) => r.unit === 'GB');
    expect(gbRow?.formatted).toBe('68.7195');
    expect(res64GiB?.diskGap).toBeNull();
  });

  it('rejects negative, malformed, or empty inputs cleanly', () => {
    expect(convertStorageCapacity('', 'GB')).toBeNull();
    expect(convertStorageCapacity('-10', 'GB')).toBeNull();
    expect(convertStorageCapacity('12.3.4', 'MB')).toBeNull();
    expect(formatRationalBigInt(0n, 1024n)).toBe('0');
  });

  it('calculates effective link throughput, protocol overhead, and transfer ETA accurately', () => {
    // 1 Gbps raw line speed (100% efficiency) = 125 MB/s = 119.21 MiB/s
    const raw1G = computeBandwidthAndEta({
      rawRate: '1',
      rateUnit: 'Gbps',
      rawFileSize: '10',
      fileUnit: 'GB',
      overhead: 'raw',
    });
    expect(raw1G).not.toBeNull();
    if (!raw1G) return;

    expect(raw1G.effectiveMBps).toBe('125.00');
    expect(raw1G.effectiveMiBps).toBe('119.21');
    // 10 GB (10,000 MB) at 125 MB/s = exactly 80 seconds (1m 20s)
    expect(raw1G.duration.minutes).toBe(1);
    expect(raw1G.duration.seconds).toBe(20);

    // Sub-second transfer over 10 Gbps LAN TCP (94% goodput)
    const fast10G = computeBandwidthAndEta({
      rawRate: '10',
      rateUnit: 'Gbps',
      rawFileSize: '100',
      fileUnit: 'MB',
      overhead: 'lan_tcp',
    });
    expect(fast10G).not.toBeNull();
    expect(fast10G!.duration.totalSeconds).toBeLessThan(1);
    expect(fast10G!.duration.milliseconds).toBe(85);

    // Zero-rate must be rejected
    expect(
      computeBandwidthAndEta({
        rawRate: '0',
        rateUnit: 'Mbps',
        rawFileSize: '1',
        fileUnit: 'GiB',
        overhead: 'lan_tcp',
      })
    ).toBeNull();
  });
});
