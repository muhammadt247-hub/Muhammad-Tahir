import { describe, expect, it } from 'vitest';
import {
  backgroundEstimate,
  boxMean,
  dropSpecks,
  refineAlpha,
  resizePlane,
  toPlanes,
  unmixPixel,
} from '@/lib/bg-remover/refine';

// A test photo: a red disk (the subject) on a blue wall, with a soft 2 px edge like a real photo.
const W = 160;
const H = 120;
const CX = 80;
const CY = 60;
const R = 35;
const RED: [number, number, number] = [220, 30, 40];
const BLUE: [number, number, number] = [30, 60, 200];

function scene() {
  const alpha = new Float32Array(W * H);
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const d = Math.hypot(x - CX, y - CY);
      const a = Math.min(1, Math.max(0, (R - d) / 2 + 0.5));
      alpha[i] = a;
      for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round(a * RED[c] + (1 - a) * BLUE[c]);
      rgba[i * 4 + 3] = 255;
    }
  return { alpha, rgba };
}

const meanError = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
};

describe('boxMean', () => {
  it('matches a plain average, also at the border', () => {
    const src = Float32Array.from({ length: 7 * 5 }, (_, i) => (i * 37) % 11);
    const out = boxMean(src, 7, 5, 2);
    for (const [x, y] of [[0, 0], [3, 2], [6, 4], [5, 1]]) {
      let s = 0;
      let k = 0;
      for (let yy = Math.max(0, y - 2); yy <= Math.min(4, y + 2); yy++)
        for (let xx = Math.max(0, x - 2); xx <= Math.min(6, x + 2); xx++) {
          s += src[yy * 7 + xx];
          k++;
        }
      expect(out[y * 7 + x]).toBeCloseTo(s / k, 4);
    }
  });
});

describe('refineAlpha', () => {
  it('makes a blurry low-resolution AI mask fit the real edge', () => {
    const { alpha, rgba } = scene();
    // what a small AI mask looks like after being stretched back up: blocky and blurred
    const small = resizePlane(alpha, W, H, 20, 15);
    const rough = boxMean(resizePlane(small, 20, 15, W, H), W, H, 2);
    const refined = refineAlpha(rgba, rough, W, H, { r: 3, eps: 1e-4 });
    const before = meanError(rough, alpha);
    const after = meanError(refined, alpha);
    expect(after).toBeLessThan(before * 0.5);
  });

  it('keeps solid parts solid and the far background clear', () => {
    const { alpha, rgba } = scene();
    const refined = refineAlpha(rgba, alpha, W, H, { r: 3 });
    expect(refined[CY * W + CX]).toBeGreaterThan(0.99);
    expect(refined[5 * W + 5]).toBeLessThan(0.01);
  });
});

describe('dropSpecks', () => {
  it('removes a tiny loose bit but keeps a real second object', () => {
    const w = 400;
    const h = 300;
    const a = new Float32Array(w * h);
    const fill = (x0: number, y0: number, s: number) => {
      for (let y = y0; y < y0 + s; y++) for (let x = x0; x < x0 + s; x++) a[y * w + x] = 1;
    };
    fill(50, 50, 150); // main subject
    fill(300, 60, 40); // a second, smaller object (1600 px): must stay
    fill(350, 250, 2); // a 4 px speck: must go
    const removed = dropSpecks(a, w, h);
    expect(removed).toBe(4);
    expect(a[251 * w + 351]).toBe(0);
    expect(a[70 * w + 310]).toBe(1);
    expect(a[100 * w + 100]).toBe(1);
  });

  it('does nothing when there is only one piece', () => {
    const a = new Float32Array(100).fill(1);
    expect(dropSpecks(a, 10, 10)).toBe(0);
  });
});

describe('halo removal', () => {
  it('estimates the wall color behind the edge', () => {
    const { alpha, rgba } = scene();
    const planes = toPlanes(rgba, W * H);
    const bg = backgroundEstimate(planes, alpha, W, H, 12);
    const i = CY * W + (CX + R); // a pixel right on the edge
    expect(bg[0][i] * 255).toBeCloseTo(BLUE[0], -1);
    expect(bg[2][i] * 255).toBeCloseTo(BLUE[2], -1);
  });

  it('takes the wall color out of a see-through edge pixel', () => {
    const a = 0.5;
    const I: [number, number, number] = [0, 1, 2].map((c) => (a * RED[c] + (1 - a) * BLUE[c]) / 255) as [number, number, number];
    const out: [number, number, number] = [0, 0, 0];
    unmixPixel(I, a, [BLUE[0] / 255, BLUE[1] / 255, BLUE[2] / 255], [0.5, 0.5, 0.5], out);
    expect(out[0] * 255).toBeCloseTo(RED[0], 0);
    expect(out[2] * 255).toBeCloseTo(RED[2], 0);
  });

  it('uses the nearby subject color for almost-clear pixels (no unstable math)', () => {
    const out: [number, number, number] = [0, 0, 0];
    const fg: [number, number, number] = [0.8, 0.1, 0.1];
    unmixPixel([0.2, 0.2, 0.7], 0.05, [0.1, 0.2, 0.8], fg, out);
    expect(out).toEqual(fg);
  });
});
