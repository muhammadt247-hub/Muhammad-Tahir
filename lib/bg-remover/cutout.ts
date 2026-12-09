// Turns the AI's rough mask into the final full-size cut-out PNG.
// Works in a Web Worker (OffscreenCanvas) and on the page (normal canvas).
import {
  backgroundEstimate,
  dropSpecks,
  firmMask,
  foregroundEstimate,
  guideRadius,
  guideCoeffs,
  resizePlane,
  toPlanes,
  unmixPixel,
} from "./refine";

/** Largest side of the working copy used for the edge maths (the final PNG keeps the full size). */
const WORK_SIDE = 1536;

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;

function makeCanvas(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function ctx2d(c: AnyCanvas) {
  const ctx = c.getContext("2d", { willReadFrequently: true }) as
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D
    | null;
  if (!ctx) throw new Error("Canvas is not supported in this browser.");
  return ctx;
}

async function toPng(c: AnyCanvas): Promise<Blob> {
  if ("convertToBlob" in c) return c.convertToBlob({ type: "image/png" });
  return new Promise((resolve, reject) =>
    (c as HTMLCanvasElement).toBlob((b) => (b ? resolve(b) : reject(new Error("PNG export failed."))), "image/png")
  );
}

/** Bilinear sample of a plane at a (fractional) position. */
function sample(p: Float32Array, w: number, h: number, fx: number, fy: number): number {
  const x0 = fx < 0 ? 0 : fx > w - 1 ? w - 1 : Math.floor(fx);
  const y0 = fy < 0 ? 0 : fy > h - 1 ? h - 1 : Math.floor(fy);
  const x1 = x0 + 1 < w ? x0 + 1 : x0;
  const y1 = y0 + 1 < h ? y0 + 1 : y0;
  const tx = fx - x0 < 0 ? 0 : fx - x0 > 1 ? 1 : fx - x0;
  const ty = fy - y0 < 0 ? 0 : fy - y0 > 1 ? 1 : fy - y0;
  const a = p[y0 * w + x0] + (p[y0 * w + x1] - p[y0 * w + x0]) * tx;
  const b = p[y1 * w + x0] + (p[y1 * w + x1] - p[y1 * w + x0]) * tx;
  return a + (b - a) * ty;
}

export type CutoutStats = { specks: number; edgePixels: number; ms: number };

/**
 * image: the original picture. mask: the AI's alpha (0..1), mw x mh, any size.
 * Returns a full-size PNG with clean, halo-free edges.
 */
export async function finishCutout(
  image: Blob,
  mask: Float32Array,
  mw: number,
  mh: number
): Promise<{ png: Blob; stats: CutoutStats }> {
  const t0 = performance.now();
  const bmp = await createImageBitmap(image, { imageOrientation: "from-image" });
  const W = bmp.width;
  const H = bmp.height;
  const full = makeCanvas(W, H);
  const fctx = ctx2d(full);
  fctx.drawImage(bmp, 0, 0);

  const s = Math.min(1, WORK_SIDE / Math.max(W, H));
  const ww = Math.max(1, Math.round(W * s));
  const wh = Math.max(1, Math.round(H * s));
  const small = makeCanvas(ww, wh);
  const sctx = ctx2d(small);
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(bmp, 0, 0, ww, wh);
  bmp.close();
  const sm = sctx.getImageData(0, 0, ww, wh).data;
  const n = ww * wh;

  // 1. rough mask at working size, then the guided filter
  const rough = firmMask(resizePlane(mask, mw, mh, ww, wh));
  const planes = toPlanes(sm, n);
  const r = guideRadius(ww, wh);
  const c = guideCoeffs(planes, rough, ww, wh, r, 1e-4);
  const work = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const g = c.ar[i] * planes[0][i] + c.ag[i] * planes[1][i] + c.ab[i] * planes[2][i] + c.b[i];
    const v = rough[i] + (g - rough[i]) * c.band[i];
    work[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }

  // 2. loose bits: remember which working pixels were wiped
  const before = work.slice();
  const specks = dropSpecks(work, ww, wh);
  const killed = new Float32Array(n);
  if (specks) for (let i = 0; i < n; i++) if (before[i] > 0 && work[i] === 0) killed[i] = 1;

  // 3. smooth background / subject colors for the halo removal
  const side = Math.max(ww, wh);
  const bgEst = backgroundEstimate(planes, work, ww, wh, Math.max(6, Math.round(side / 40)));
  const fgEst = foregroundEstimate(planes, work, ww, wh, Math.max(3, Math.round(side / 160)));

  // 4. full size: apply the filter's line to the real pixels, then remove the old background color
  const img = fctx.getImageData(0, 0, W, H);
  const d = img.data;
  const kx = ww / W;
  const ky = wh / H;
  const I: [number, number, number] = [0, 0, 0];
  const Bg: [number, number, number] = [0, 0, 0];
  const Fg: [number, number, number] = [0, 0, 0];
  const F: [number, number, number] = [0, 0, 0];
  let edgePixels = 0;
  for (let y = 0; y < H; y++) {
    const fy = (y + 0.5) * ky - 0.5;
    for (let x = 0; x < W; x++) {
      const fx = (x + 0.5) * kx - 0.5;
      const p = (y * W + x) * 4;
      const R = d[p] / 255, G = d[p + 1] / 255, B = d[p + 2] / 255;
      const ro = sample(rough, ww, wh, fx, fy);
      const band = sample(c.band, ww, wh, fx, fy);
      let a = ro;
      if (band > 0) {
        const g =
          sample(c.ar, ww, wh, fx, fy) * R +
          sample(c.ag, ww, wh, fx, fy) * G +
          sample(c.ab, ww, wh, fx, fy) * B +
          sample(c.b, ww, wh, fx, fy);
        a = ro + (g - ro) * band;
      }
      if (specks && sample(killed, ww, wh, fx, fy) > 0.5) a = 0;
      // solid stays solid, faint haze becomes clear
      if (a >= 0.97) a = 1;
      else if (a <= 0.03) a = 0;
      const srcA = d[p + 3] / 255; // a see-through PNG stays see-through
      if (a > 0 && a < 1) {
        I[0] = R; I[1] = G; I[2] = B;
        Bg[0] = sample(bgEst[0], ww, wh, fx, fy);
        Bg[1] = sample(bgEst[1], ww, wh, fx, fy);
        Bg[2] = sample(bgEst[2], ww, wh, fx, fy);
        Fg[0] = sample(fgEst[0], ww, wh, fx, fy);
        Fg[1] = sample(fgEst[1], ww, wh, fx, fy);
        Fg[2] = sample(fgEst[2], ww, wh, fx, fy);
        unmixPixel(I, a, Bg, Fg, F);
        d[p] = Math.round(F[0] * 255);
        d[p + 1] = Math.round(F[1] * 255);
        d[p + 2] = Math.round(F[2] * 255);
        edgePixels++;
      }
      d[p + 3] = Math.round(a * srcA * 255);
    }
  }
  fctx.putImageData(img, 0, 0);
  const png = await toPng(full);
  return { png, stats: { specks, edgePixels, ms: Math.round(performance.now() - t0) } };
}

/** Reads the alpha of a cut-out PNG (e.g. from the older AI) as a 0..1 mask at most `side` px. */
export async function alphaOf(blob: Blob, side = WORK_SIDE): Promise<{ mask: Float32Array; w: number; h: number }> {
  const bmp = await createImageBitmap(blob);
  const s = Math.min(1, side / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * s));
  const h = Math.max(1, Math.round(bmp.height * s));
  const c = makeCanvas(w, h);
  const ctx = ctx2d(c);
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const d = ctx.getImageData(0, 0, w, h).data;
  const mask = new Float32Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = d[i * 4 + 3] / 255;
  return { mask, w, h };
}
