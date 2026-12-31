export type RedactionStyle = 'pixelate' | 'blur' | 'solid';


export interface RedactionBox {
  id: string;
  /** Normalized [0..1] coordinates relative to image width/height */
  x: number;
  y: number;
  w: number;
  h: number;
  style: RedactionStyle;
}

// One reusable line, not two RGB float buffers covering the entire selection.
function blurLine(data: Uint8ClampedArray, start: number, step: number, length: number, radius: number, line: Uint8Array) {
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < length; i++) line[i] = data[start + i * step + c];
    let sum = 0, left = 0, right = 0;
    for (let i = 0; i < length; i++) {
      while (right < length && right <= i + radius) sum += line[right++];
      if (left < i - radius) sum -= line[left++];
      data[start + i * step + c] = Math.round(sum / (right - left));
    }
  }
}

/** Apply normalized redactions in order without exposing source pixels outside the selection. */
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
      const line = new Uint8Array(Math.max(rw, rh));
      for (let pass = 0; pass < 3; pass++) {
        for (let y = y0; y < y1; y++) blurLine(rgba, (y * width + x0) * 4, 4, rw, radius, line);
        for (let x = x0; x < x1; x++) blurLine(rgba, (y0 * width + x) * 4, 4 * width, rh, radius, line);
      }
    }
  }
}
