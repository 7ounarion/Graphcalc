import { describe, expect, it } from 'vitest';
import { flingVelocity } from './scene3d';

describe('3D fırlatma hızı', () => {
  const drag = (from: number, step: number, count: number, dt = 16) =>
    Array.from({ length: count }, (_, i) => ({ t: 1000 + i * dt, a: from + i * step }));
  it('hızlı bırakılan sürüklemeden açısal hız üretir', () => {
    const v = flingVelocity(drag(0, 0.05, 8), 1000 + 7 * 16 + 10);
    expect(v).toBeCloseTo(0.05 / 0.016, 1);
  });
  it('durup bırakınca ve yavaş sürüklemede dönmez', () => {
    expect(flingVelocity(drag(0, 0.05, 8), 1000 + 7 * 16 + 300)).toBe(0);
    expect(flingVelocity(drag(0, 0.002, 8), 1000 + 7 * 16 + 5)).toBe(0);
    expect(flingVelocity([], 0)).toBe(0);
  });
  it('±π sarmasını açar ve hızı sınırlar', () => {
    const samples = [{ t: 0, a: Math.PI - 0.02 }, { t: 16, a: -Math.PI + 0.02 }];
    expect(flingVelocity(samples, 20)).toBeCloseTo(2.5, 1);
    expect(Math.abs(flingVelocity(drag(0, 0.5, 6), 1000 + 5 * 16 + 1))).toBe(4);
  });
});
