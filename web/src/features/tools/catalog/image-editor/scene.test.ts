import { describe, expect, it } from 'vitest';
import {
  arrange,
  copyScene,
  cropBounds,
  cropLayer,
  emptyScene,
  extent,
  footprint,
  newLayer,
  overlap,
  requiresReview,
  withinLimits,
} from './scene';

it('旋转图层按实际边界参与拼接，底图发生偏移后必须复核遮挡', () => {
  const source = { x: 0, y: 0, w: 120, h: 80 };
  const scene = emptyScene();
  scene.layers = [{ ...newLayer(1, 'photo', source), source }, newLayer(2, 'solid', source)];
  const next = copyScene(scene);
  expect(requiresReview(scene, next)).toBe(false);
  next.layers[0].rotation = 90;
  arrange(next, 'vertical', 0, 1, 'center');
  expect(extent(next)).toMatchObject({ w: 80, h: 120 });
  expect(footprint(next.layers[0])).toEqual({ x: 0, y: 0, w: 80, h: 120 });
  expect(requiresReview(scene, next)).toBe(true);
  expect(scene.layers[0].rotation).toBe(0);
  next.layers.pop();
  expect(requiresReview(scene, next)).toBe(false);
});

describe('图片排版与裁剪', () => {
  it('固定比例裁剪到达画布边界时不变形', () => {
    const scene = { ...emptyScene(), width: 200, height: 100 };
    expect(cropBounds(scene, '1:1', { x: 10, y: 70 }, { x: 200, y: 105 })).toEqual({
      x: 10,
      y: 70,
      w: 30,
      h: 30,
    });
    expect(cropBounds(scene, '16:9', { x: 190, y: 90 }, { x: -1, y: 0 })).toEqual({
      x: 30,
      y: 0,
      w: 160,
      h: 90,
    });
  });
  it('只去掉具有确定纹理的重复行', () => {
    const strip = Uint8Array.from(
      { length: 48 * 110 },
      (_, i) => (i * 19 + Math.floor(i / 48) * 41 + Math.floor(i / 13)) % 251
    );
    expect(overlap(strip.slice(0, 70 * 48), strip.slice(42 * 48), 48)).toBe(28);
    const empty = new Uint8Array(70 * 48);
    expect(overlap(empty, empty, 48)).toBe(0);
    const repeated = Uint8Array.from(empty, (_, i) => (i % 2 ? 230 : 20));
    expect(overlap(repeated, repeated, 48)).toBe(0);
  });
  it('拼接以原始裁剪区域计算，不叠加缩放误差', () => {
    const scene = emptyScene();
    scene.layers = [
      [80, 40],
      [40, 40],
      [40, 30],
    ].map(([w, h], i) => {
      const src = { x: 0, y: 0, w, h };
      return { ...newLayer(i, 'photo', src), source: src };
    });
    arrange(scene, 'sameWidth', 5, 2, 'center');
    expect(extent(scene)).toMatchObject({ w: 80, h: 190 });
    arrange(scene, 'grid', 4, 2, 'end');
    expect(extent(scene)).toMatchObject({ w: 124, h: 74 });
    expect(scene.layers[2]).toMatchObject({ x: 40, y: 44, w: 40, h: 30 });
    scene.layers[0].flipX = true;
    expect(cropLayer(scene.layers[0], { x: 10, y: 3, w: 20, h: 50 })).toBe(true);
    expect(scene.layers[0].source).toEqual({ x: 50, y: 3, w: 20, h: 37 });
    expect(withinLimits(1, 0)).toBe(false);
    expect(withinLimits(16384, 4000)).toBe(false);
  });
});
