import { describe, expect, it } from 'vitest';
import { decodeQrFromRgba, decodeQrMatrix } from './decoder';
import { buildQrCode, classifyQrPayload, type QrEccLevel } from './logic';

function renderModulesToScreenshotRgba(
  modules: readonly (readonly boolean[])[],
  scale = 8,
  padLeft = 36,
  padTop = 24,
  padRight = 60,
  padBottom = 40,
  invertColors = false
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const mSize = modules.length;
  const width = padLeft + mSize * scale + padRight;
  const height = padTop + mSize * scale + padBottom;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const bg = invertColors ? 18 : 246;
  const fg = invertColors ? 242 : 12;

  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = bg;
    rgba[i * 4 + 1] = bg;
    rgba[i * 4 + 2] = bg;
    rgba[i * 4 + 3] = 255;
  }

  for (let my = 0; my < mSize; my += 1) {
    for (let mx = 0; mx < mSize; mx += 1) {
      if (!modules[my]?.[mx]) continue;
      for (let dy = 0; dy < scale; dy += 1) {
        for (let dx = 0; dx < scale; dx += 1) {
          const px = padLeft + mx * scale + dx;
          const py = padTop + my * scale + dy;
          const idx = (py * width + px) * 4;
          rgba[idx] = fg;
          rgba[idx + 1] = fg;
          rgba[idx + 2] = fg;
        }
      }
    }
  }

  return { rgba, width, height };
}

describe('qrcode logic & offline decoder', () => {
  it('encodes ASCII and UTF-8 Chinese strings into valid QR matrices and SVG documents', () => {
    const res = buildQrCode('https://pikbay.example.ts.net/你好', 'Q', 2);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.version).toBeGreaterThanOrEqual(2);
    expect(res.data.size).toBe(17 + res.data.version * 4 + 4);
    expect(res.data.utf8Bytes).toBe(36);
    expect(res.data.svgPath).toContain('M2 2h1v1h-1z');
    expect(res.data.svgDocument).toContain('xmlns="http://www.w3.org/2000/svg"');
  });

  it('handles empty input and oversized payload gracefully', () => {
    const empty = buildQrCode('');
    expect(empty).toEqual({ ok: false, empty: true });

    const huge = buildQrCode('A'.repeat(4000), 'H');
    expect(huge.ok).toBe(false);
    if (!huge.ok) {
      expect(huge.empty).toBe(false);
    }
  });

  it('round-trips QR decoding from padded & dark-mode RGBA screenshots across L/M/Q/H and UTF-8', () => {
    const samples: ReadonlyArray<[string, QrEccLevel, boolean]> = [
      ['https://pikbay.example.ts.net', 'L', false],
      ['otpauth://totp/Homelab:admin@pikbay.example.ts.net?secret=JBSWY3DPEHPK3PXP', 'M', false],
      ['WIFI:T:WPA;S:Homelab-5G;P:离线加密闪传测试2026;;', 'Q', false],
      ['Dark-Mode QR Screenshot · 人民币壹拾万元整', 'H', true],
    ];

    for (const [payload, ecc, inverted] of samples) {
      const built = buildQrCode(payload, ecc, 2);
      expect(built.ok).toBe(true);
      if (!built.ok) continue;

      const shot = renderModulesToScreenshotRgba(
        built.data.modules,
        7,
        42,
        30,
        80,
        50,
        inverted
      );
      const decoded = decodeQrFromRgba(shot.rgba, shot.width, shot.height);
      expect(decoded, `failed decoding ${payload}`).not.toBeNull();
      expect(decoded?.text).toBe(payload);
      expect(decoded?.ecc).toBe(ecc);
    }

    expect(classifyQrPayload('otpauth://totp/Test?secret=AAA')).toBe('totp');
    expect(classifyQrPayload('WIFI:S:Lab;;')).toBe('wifi');
    expect(classifyQrPayload('https://pikbay.example.ts.net')).toBe('url');
    expect(classifyQrPayload('plain note')).toBe('text');
  });

  it('recovers corrupted QR data modules via GF(256) Reed-Solomon error correction', () => {
    const msg = 'Reed-Solomon GF(256) Error Recovery Verification!';
    const built = buildQrCode(msg, 'H', 0); // border=0 raw matrix
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const corrupted = built.data.modules.map((row) => row.slice());
    // Flip 16 modules (spanning multiple codewords) in the bottom-right data region away from function patterns
    for (let step = 0; step < 16; step += 1) {
      const y = corrupted.length - 2 - (step % 4);
      const x = corrupted.length - 2 - Math.floor(step / 4) * 2;
      corrupted[y]![x] = !corrupted[y]![x];
    }

    const recovered = decodeQrMatrix(corrupted);
    expect(recovered).not.toBeNull();
    expect(recovered?.text).toBe(msg);
  });
});
