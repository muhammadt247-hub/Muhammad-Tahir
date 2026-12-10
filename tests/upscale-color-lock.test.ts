import { describe, expect, it } from 'vitest';
import { applyDifference, colorDifference } from '../lib/upscale/color-lock';

function solid(w: number, h: number, rgb: [number, number, number]) {
  const a = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) a.set([...rgb, 255], i * 4);
  return a;
}

describe('colour lock', () => {
  it('pulls a too-dark, tinted result back to the original colour', () => {
    const orig = solid(4, 4, [200, 120, 80]);
    const shrunk = solid(4, 4, [180, 125, 70]);
    const diff = colorDifference(orig, shrunk, 4, 4);
    const big = solid(16, 16, [180, 125, 70]);
    applyDifference(big, 16, 0, 16, diff, 4, 4);
    for (let i = 0; i < 16 * 16; i++) expect([big[i * 4], big[i * 4 + 1], big[i * 4 + 2]]).toEqual([200, 120, 80]);
  });

  it('keeps fine detail: only the average shifts', () => {
    const orig = solid(2, 2, [100, 100, 100]);
    const shrunk = solid(2, 2, [90, 90, 90]);
    const diff = colorDifference(orig, shrunk, 2, 2);
    const big = new Uint8ClampedArray(8 * 8 * 4);
    for (let i = 0; i < 64; i++) big.set([i % 2 ? 80 : 100, 90, 90, 255], i * 4); // fine stripes
    applyDifference(big, 8, 0, 8, diff, 2, 2);
    expect(big[0]).toBe(110);
    expect(big[4]).toBe(90); // stripe contrast (20) is unchanged
  });

  it('works on a band of rows', () => {
    const diff = colorDifference(solid(2, 2, [50, 50, 50]), solid(2, 2, [40, 40, 40]), 2, 2);
    const band = solid(4, 2, [40, 40, 40]);
    applyDifference(band, 4, 2, 4, diff, 2, 2);
    expect(band[0]).toBe(50);
  });
});
