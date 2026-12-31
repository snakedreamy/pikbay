export type Point = { x: number; y: number };
export const units = { mm: 1, cm: 10, in: 25.4 };
export const modes = ['horizontal', 'vertical', 'corner', 'distance', 'rectangle', 'diameter', 'angle'];

/** 校准单位是每毫米的 CSS 像素数，与画布像素密度无关。 */
export function calibrate(pixels: number, millimeters: number) {
  const k = pixels / millimeters;
  return Number.isFinite(k) && millimeters > 0 && k >= 0.5 && k <= 50 ? k : 0;
}

/** 量角器以 A 为顶点，退化边没有可用角度。 */
export function angle(a: Point, b: Point, c: Point) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    ex = c.x - a.x,
    ey = c.y - a.y;
  if (!Math.hypot(dx, dy) || !Math.hypot(ex, ey)) return null;
  return (Math.atan2(Math.abs(dx * ey - dy * ex), dx * ex + dy * ey) * 180) / Math.PI;
}

/** 在大屏幕上也限制标尺节点密度；英寸按十六分之一划分。 */
export function ticks(px: number, k: number, unit: keyof typeof units) {
  if (k <= 0 || px <= 0) return [];
  const spacing = unit === 'in' ? (k * 25.4) / 16 : k;
  const interval = unit === 'in' ? 16 : 10;
  let stride = 1;
  while (spacing * stride < 2.5) stride *= 2;
  return Array.from({ length: Math.floor(px / (spacing * stride)) + 1 }, (_, i) => {
    const n = i * stride;
    return {
      offset: n * spacing,
      height: i % interval === 0 ? 23 : i % (interval / 2) === 0 ? 15 : 8,
      label: i % interval === 0 ? String(unit === 'in' ? n / 16 : unit === 'cm' ? n / 10 : n) : '',
    };
  });
}
