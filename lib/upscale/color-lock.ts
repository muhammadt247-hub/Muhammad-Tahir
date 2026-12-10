// Colour and light lock (no browser code here, so it can be tested).
// An AI upscaler can shift brightness, contrast and colour a little. We shrink the big result back to the
// original size, measure the difference to the original picture, and add that difference (smoothly
// enlarged) back to the big result. The overall light and colours then match the original exactly,
// while the new fine detail of the AI stays.

/** Difference original - shrunk result, per colour, in 0..255 units, lightly smoothed (3x3). */
export function colorDifference(orig: Uint8ClampedArray, shrunk: Uint8ClampedArray, w: number, h: number): Float32Array[] {
  const n = w * h;
  const raw = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) raw[c][i] = orig[i * 4 + c] - shrunk[i * 4 + c];
  return raw.map((p) => {
    const o = new Float32Array(n);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let s = 0;
        let k = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            s += p[yy * w + xx];
            k++;
          }
        }
        o[y * w + x] = s / k;
      }
    return o;
  });
}

/**
 * Adds the (enlarged) difference to rows [y0, y1) of the big picture, in place.
 * big: RGBA of those rows only (width W). w,h: size of the difference planes. scale = W / w.
 */
export function applyDifference(big: Uint8ClampedArray, W: number, y0: number, y1: number, diff: Float32Array[], w: number, h: number): void {
  const sx = w / W;
  const H = Math.round(h * (W / w));
  const sy = h / H;
  for (let y = y0; y < y1; y++) {
    const fy = Math.min(h - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const ya = Math.floor(fy);
    const yb = Math.min(h - 1, ya + 1);
    const ty = fy - ya;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(w - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const xa = Math.floor(fx);
      const xb = Math.min(w - 1, xa + 1);
      const tx = fx - xa;
      const p = ((y - y0) * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        const d = diff[c];
        const top = d[ya * w + xa] + (d[ya * w + xb] - d[ya * w + xa]) * tx;
        const bot = d[yb * w + xa] + (d[yb * w + xb] - d[yb * w + xa]) * tx;
        big[p + c] = big[p + c] + top + (bot - top) * ty; // Uint8ClampedArray rounds and clamps
      }
    }
  }
}
