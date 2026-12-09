// Edge clean-up for AI cut-outs. Pure functions (no browser objects), so they can be tested.
//
// The AI gives a rough "how much of this pixel is the subject" mask (alpha), made at a small size.
// These steps make it fit the real picture:
//  1. refineAlpha  - a guided filter that snaps the soft edge to the real edges of the photo
//                    (hair, fur, leaves), only in a thin band around the edge, so solid parts stay solid.
//  2. dropSpecks   - removes tiny loose bits the AI left far away from the subject.
//  3. backgroundEstimate + decontaminate - removes the old background's color from see-through
//                    edge pixels, so there is no colored halo when you put the cut-out on a new background.

export type Rgba = Uint8ClampedArray; // r,g,b,a, r,g,b,a, ...

/** Mean over a (2r+1)x(2r+1) box, clipped at the image border. Uses a summed-area table, so any r costs the same. */
export function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const W = w + 1;
  const sat = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += src[y * w + x];
      sat[(y + 1) * W + x + 1] = sat[y * W + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h - 1, y + r) + 1;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r) + 1;
      const s = sat[y1 * W + x1] - sat[y0 * W + x1] - sat[y1 * W + x0] + sat[y0 * W + x0];
      out[y * w + x] = s / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}

/** Bilinear resize of a one-channel float image. */
export function resizePlane(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh);
  const sx = sw / dw;
  const sy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = fx - x0;
      const a = src[y0 * sw + x0] + (src[y0 * sw + x1] - src[y0 * sw + x0]) * tx;
      const b = src[y1 * sw + x0] + (src[y1 * sw + x1] - src[y1 * sw + x0]) * tx;
      out[y * dw + x] = a + (b - a) * ty;
    }
  }
  return out;
}

/**
 * Makes a blurry AI mask firmer (k = 3: below 33% becomes clear, above 67% solid) before the guided
 * filter. The filter then rebuilds the soft edge from the photo's own colors. In tests this makes the
 * edge about 9x more exact than the stretched AI mask alone.
 */
export function firmMask(alpha: Float32Array, k = 3): Float32Array {
  const out = new Float32Array(alpha.length);
  for (let i = 0; i < alpha.length; i++) {
    const v = (alpha[i] - 0.5) * k + 0.5;
    out[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return out;
}

/** Filter size for a working picture: about 6 px at 1536 px. */
export function guideRadius(w: number, h: number): number {
  return Math.max(2, Math.round(Math.max(w, h) / 256));
}

/** Splits RGBA pixels into three 0..1 color planes. */
export function toPlanes(rgba: Rgba, n: number): [Float32Array, Float32Array, Float32Array] {
  const r = new Float32Array(n);
  const g = new Float32Array(n);
  const b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    r[i] = rgba[i * 4] / 255;
    g[i] = rgba[i * 4 + 1] / 255;
    b[i] = rgba[i * 4 + 2] / 255;
  }
  return [r, g, b];
}

/** The guided filter's per-pixel line (alpha = ar*R + ag*G + ab*B + b), smoothed. Exported so it can be
 *  worked out on a small copy of the photo and then used on the full-size one ("fast guided filter"). */
export type GuideCoeffs = { ar: Float32Array; ag: Float32Array; ab: Float32Array; b: Float32Array; band: Float32Array };

/**
 * Color guided filter (He, Sun, Tang) on the AI mask, with the photo as the guide.
 * `band` is 1 near the subject's edge and 0 in solid areas: only the band uses the filtered value.
 */
export function guideCoeffs(
  planes: [Float32Array, Float32Array, Float32Array],
  alpha: Float32Array,
  w: number,
  h: number,
  r: number,
  eps: number
): GuideCoeffs {
  const n = w * h;
  const [R, G, B] = planes;
  const m = (a: Float32Array) => boxMean(a, w, h, r);
  const mul = (a: Float32Array, b: Float32Array) => {
    const o = new Float32Array(n);
    for (let i = 0; i < n; i++) o[i] = a[i] * b[i];
    return o;
  };
  const mR = m(R), mG = m(G), mB = m(B), mP = m(alpha);
  const mRP = m(mul(R, alpha)), mGP = m(mul(G, alpha)), mBP = m(mul(B, alpha));
  const mRR = m(mul(R, R)), mRG = m(mul(R, G)), mRB = m(mul(R, B));
  const mGG = m(mul(G, G)), mGB = m(mul(G, B)), mBB = m(mul(B, B));

  const ar = new Float32Array(n), ag = new Float32Array(n), ab = new Float32Array(n), bb = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // covariance of the guide colors (+eps) and of color with alpha
    const s00 = mRR[i] - mR[i] * mR[i] + eps, s01 = mRG[i] - mR[i] * mG[i], s02 = mRB[i] - mR[i] * mB[i];
    const s11 = mGG[i] - mG[i] * mG[i] + eps, s12 = mGB[i] - mG[i] * mB[i], s22 = mBB[i] - mB[i] * mB[i] + eps;
    const c0 = mRP[i] - mR[i] * mP[i], c1 = mGP[i] - mG[i] * mP[i], c2 = mBP[i] - mB[i] * mP[i];
    // solve the 3x3 system (symmetric) with the adjugate
    const i00 = s11 * s22 - s12 * s12, i01 = s02 * s12 - s01 * s22, i02 = s01 * s12 - s02 * s11;
    const i11 = s00 * s22 - s02 * s02, i12 = s01 * s02 - s00 * s12, i22 = s00 * s11 - s01 * s01;
    const det = s00 * i00 + s01 * i01 + s02 * i02;
    if (Math.abs(det) < 1e-12) {
      ar[i] = ag[i] = ab[i] = 0;
      bb[i] = mP[i];
      continue;
    }
    const a0 = (i00 * c0 + i01 * c1 + i02 * c2) / det;
    const a1 = (i01 * c0 + i11 * c1 + i12 * c2) / det;
    const a2 = (i02 * c0 + i12 * c1 + i22 * c2) / det;
    ar[i] = a0;
    ag[i] = a1;
    ab[i] = a2;
    bb[i] = mP[i] - a0 * mR[i] - a1 * mG[i] - a2 * mB[i];
  }

  // Band: where the rough mask is not clearly 0 or 1 within twice the filter size.
  const wide = boxMean(alpha, w, h, Math.max(2, r * 2));
  const band = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = wide[i];
    // soft ramp so the switch between filtered and rough values never shows as a line
    band[i] = Math.min(1, Math.min(v, 1 - v) / 0.02);
    if (band[i] < 0) band[i] = 0;
  }
  return { ar: m(ar), ag: m(ag), ab: m(ab), b: m(bb), band };
}

/**
 * Full refine at one size: returns the cleaned alpha (0..1) for each pixel.
 * Used directly by the tests, and by the app on a working-size copy.
 */
export function refineAlpha(
  rgba: Rgba,
  roughIn: Float32Array,
  w: number,
  h: number,
  opts: { r?: number; eps?: number; k?: number } = {}
): Float32Array {
  const n = w * h;
  const alpha = firmMask(roughIn, opts.k ?? 3);
  const r = opts.r ?? guideRadius(w, h);
  const eps = opts.eps ?? 1e-4;
  const planes = toPlanes(rgba, n);
  const c = guideCoeffs(planes, alpha, w, h, r, eps);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const g = c.ar[i] * planes[0][i] + c.ag[i] * planes[1][i] + c.ab[i] * planes[2][i] + c.b[i];
    const v = alpha[i] + (g - alpha[i]) * c.band[i];
    out[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return out;
}

/**
 * Removes loose bits: groups of mostly-solid pixels that are tiny next to the main subject.
 * A bit is dropped only if it is smaller than `minShare` (0.5%) of the biggest piece AND smaller than
 * 0.05% of the whole picture, so real separate parts (an earring, a second cup, letters) stay.
 */
export function dropSpecks(alpha: Float32Array, w: number, h: number, minShare = 0.005): number {
  const n = w * h;
  const label = new Int32Array(n).fill(-1);
  const sizes: number[] = [];
  const stack = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    if (label[s] !== -1 || alpha[s] < 0.5) continue;
    const id = sizes.length;
    let top = 0;
    let size = 0;
    stack[top++] = s;
    label[s] = id;
    while (top) {
      const p = stack[--top];
      size++;
      const x = p % w;
      const y = (p - x) / w;
      const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
      for (const q of nb) {
        if (q >= 0 && label[q] === -1 && alpha[q] >= 0.5) {
          label[q] = id;
          stack[top++] = q;
        }
      }
    }
    sizes.push(size);
  }
  if (sizes.length < 2) return 0;
  const biggest = Math.max(...sizes);
  const limit = Math.min(biggest * minShare, n * 0.0005);
  const drop = sizes.map((s) => s < limit);
  if (!drop.some(Boolean)) return 0;

  // Drop the bit and its soft rim: grow the dropped area by 2 px over pixels that are not solid.
  const kill = new Uint8Array(n);
  let removed = 0;
  for (let i = 0; i < n; i++) {
    if (label[i] >= 0 && drop[label[i]]) {
      kill[i] = 1;
      removed++;
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    const grow: number[] = [];
    for (let i = 0; i < n; i++) {
      if (kill[i] || alpha[i] >= 0.5 || alpha[i] <= 0) continue;
      const x = i % w;
      if ((x > 0 && kill[i - 1]) || (x < w - 1 && kill[i + 1]) || (i >= w && kill[i - w]) || (i + w < n && kill[i + w])) grow.push(i);
    }
    for (const i of grow) kill[i] = 1;
  }
  for (let i = 0; i < n; i++) if (kill[i]) alpha[i] = 0;
  return removed;
}

/**
 * A smooth guess of the background color behind every pixel: the average color of nearby pixels,
 * weighted by how much they are background. Returns 0..1 planes.
 */
export function backgroundEstimate(
  planes: [Float32Array, Float32Array, Float32Array],
  alpha: Float32Array,
  w: number,
  h: number,
  r: number
): [Float32Array, Float32Array, Float32Array] {
  const n = w * h;
  const wb = new Float32Array(n);
  for (let i = 0; i < n; i++) wb[i] = (1 - alpha[i]) ** 2; // trust pixels that are clearly background most
  const den = boxMean(wb, w, h, r);
  return planes.map((P) => {
    const num = new Float32Array(n);
    for (let i = 0; i < n; i++) num[i] = P[i] * wb[i];
    const m = boxMean(num, w, h, r);
    const o = new Float32Array(n);
    for (let i = 0; i < n; i++) o[i] = den[i] > 1e-4 ? m[i] / den[i] : P[i];
    return o;
  }) as [Float32Array, Float32Array, Float32Array];
}

/**
 * Same idea for the subject: the average subject color nearby. Used for very see-through
 * pixels (thin hair tips), where removing the background by math alone is unstable.
 */
export function foregroundEstimate(
  planes: [Float32Array, Float32Array, Float32Array],
  alpha: Float32Array,
  w: number,
  h: number,
  r: number
): [Float32Array, Float32Array, Float32Array] {
  const n = w * h;
  const wf = new Float32Array(n);
  for (let i = 0; i < n; i++) wf[i] = alpha[i] ** 2;
  const den = boxMean(wf, w, h, r);
  return planes.map((P) => {
    const num = new Float32Array(n);
    for (let i = 0; i < n; i++) num[i] = P[i] * wf[i];
    const m = boxMean(num, w, h, r);
    const o = new Float32Array(n);
    for (let i = 0; i < n; i++) o[i] = den[i] > 1e-4 ? m[i] / den[i] : P[i];
    return o;
  }) as [Float32Array, Float32Array, Float32Array];
}

/**
 * The true subject color of one see-through pixel.
 * A photo pixel is a mix: I = a*F + (1-a)*B. Knowing I, a and the background B, F = (I - (1-a)B) / a.
 * For very see-through pixels that division is unstable, so it fades to the nearby subject color.
 * All values 0..1. Writes the result into `out`.
 */
export function unmixPixel(
  I: [number, number, number],
  a: number,
  Bg: [number, number, number],
  Fg: [number, number, number],
  out: [number, number, number]
): void {
  const t = Math.min(1, Math.max(0, (a - 0.12) / 0.3)); // 0 below 12% alpha, 1 above 42%
  for (let c = 0; c < 3; c++) {
    let f = a > 0.01 ? (I[c] - (1 - a) * Bg[c]) / a : Fg[c];
    f = f < 0 ? 0 : f > 1 ? 1 : f;
    out[c] = t * f + (1 - t) * Fg[c];
  }
}
