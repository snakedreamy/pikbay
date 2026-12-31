import { expect, it } from 'vitest';
import { angle, calibrate, ticks } from './logic';

it('物理刻度按校准比例换算，不把 CSS 英寸当真实长度', () => {
  const k = calibrate(342.4, 85.6);
  expect(k).toBe(4);
  expect(ticks(400, k, 'mm')[10]).toMatchObject({ offset: 40, label: '10' });
  expect(ticks(400, k, 'cm')[10]).toMatchObject({ offset: 40, label: '1' });
  expect(ticks(400, k, 'in')[16]).toMatchObject({ offset: 101.6, label: '1' });
  expect(calibrate(100, 0)).toBe(0);
  expect(calibrate(0, 50)).toBe(0);
});
it('量角器处理退化边和两个方向', () => {
  const a = { x: 12, y: 34 },
    b = { x: 15, y: 34 };
  expect(angle(a, b, { x: 12, y: 40 })).toBe(90);
  expect(angle(a, b, { x: 9, y: 31 })).toBe(135);
  expect(angle(a, b, a)).toBeNull();
});
