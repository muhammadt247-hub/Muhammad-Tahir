'use client';

// Upscale Studio engine: runs the free ESRGAN model (UpscalerJS, MIT) in the browser.
// The model files are served from our own site (public/models/upscale), nothing is uploaded.
import type { Scale } from './sizes';

type UpscalerInstance = {
  upscale: (
    image: HTMLCanvasElement | HTMLImageElement,
    options: {
      output: 'base64';
      patchSize: number;
      padding: number;
      awaitNextFrame: boolean;
      progress: (rate: number) => void;
      signal: AbortSignal;
    },
  ) => Promise<string>;
  dispose: () => Promise<void>;
};

// One AI pass is 2x or 4x. 8x is a 4x pass and then a 2x pass: in our tests that was
// clearly sharper than the separate 8x model, which came out blocky.
type Pass = 2 | 4;
const cache = new Map<Pass, Promise<UpscalerInstance>>();

// Size of the square pieces (in pixels of the input) for each pass
const FIRST_PATCH: Record<Pass, number> = { 2: 128, 4: 64 };

async function getUpscaler(pass: Pass): Promise<UpscalerInstance> {
  let p = cache.get(pass);
  if (!p) {
    p = (async () => {
      const [{ default: Upscaler }, models] = await Promise.all([
        import('upscaler'),
        import('@upscalerjs/esrgan-medium'),
      ]);
      const def = pass === 2 ? models.x2 : models.x4;
      // our own copy of the model files, so it never depends on an outside website
      const model = { ...def, path: `/models/upscale/x${pass}/model.json` };
      return new Upscaler({ model }) as unknown as UpscalerInstance;
    })();
    cache.set(pass, p);
    p.catch(() => cache.delete(pass)); // a failed download can be tried again
  }
  return p;
}

// One AI pass. The picture is done in small square pieces; if the graphics card runs out
// of room, we try again with pieces half as big.
async function aiPass(
  input: HTMLCanvasElement | HTMLImageElement,
  pass: Pass,
  signal: AbortSignal,
  onProgress: (p: number) => void,
): Promise<HTMLImageElement> {
  const upscaler = await getUpscaler(pass);
  if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
  let patch = FIRST_PATCH[pass];
  for (;;) {
    try {
      const dataUrl = await upscaler.upscale(input, {
        output: 'base64',
        patchSize: patch,
        padding: Math.max(4, patch / 8), // overlap between pieces, so no seams show
        awaitNextFrame: true, // keeps the page responsive
        progress: (rate) => onProgress(rate),
        signal,
      });
      return await loadImage(dataUrl);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      if (signal.aborted || patch <= 16 || !/texture|memory|webgl|allocate/i.test(msg)) throw e;
      patch = patch / 2;
      onProgress(0);
    }
  }
}

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('This image could not be opened.'));
    img.src = url;
  });
}

// Does the picture have see-through parts?
export function hasTransparency(img: HTMLImageElement): boolean {
  const c = document.createElement('canvas');
  // a small copy is enough to find transparent areas
  const k = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight));
  c.width = Math.max(1, Math.round(img.naturalWidth * k));
  c.height = Math.max(1, Math.round(img.naturalHeight * k));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 250) return true;
  return false;
}

export type UpscaleResult = { blob: Blob; url: string; w: number; h: number };

export async function upscaleImage(
  img: HTMLImageElement,
  scale: Scale,
  opts: { keepAlpha: boolean; signal: AbortSignal; onStage: (s: 'model' | 'working' | 'finishing') => void; onProgress: (p: number) => void },
): Promise<UpscaleResult> {
  // The AI reads colour only. See-through pixels are painted white first, so edges stay clean.
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const input = document.createElement('canvas');
  input.width = w;
  input.height = h;
  const ictx = input.getContext('2d');
  if (!ictx) throw new Error('Your browser could not prepare the image.');
  ictx.fillStyle = '#ffffff';
  ictx.fillRect(0, 0, w, h);
  ictx.drawImage(img, 0, 0);

  const passes: Pass[] = scale === 8 ? [4, 2] : [scale];
  let current: HTMLCanvasElement | HTMLImageElement = input;
  for (let i = 0; i < passes.length; i++) {
    opts.onStage('model');
    await getUpscaler(passes[i]);
    opts.onStage('working');
    current = await aiPass(current, passes[i], opts.signal, (p) => opts.onProgress((i + p) / passes.length));
  }
  const big = current as HTMLImageElement;

  opts.onStage('finishing');
  const W = w * scale;
  const H = h * scale;
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const octx = out.getContext('2d', { willReadFrequently: opts.keepAlpha });
  if (!octx) throw new Error('Your browser could not make the big image.');
  octx.drawImage(big, 0, 0, W, H);

  if (opts.keepAlpha) {
    // Put the see-through parts back: the outline is enlarged smoothly from the original.
    const mask = document.createElement('canvas');
    mask.width = W;
    mask.height = H;
    const mctx = mask.getContext('2d', { willReadFrequently: true });
    if (!mctx) throw new Error('Your browser could not keep the transparency.');
    mctx.imageSmoothingEnabled = true;
    mctx.imageSmoothingQuality = 'high';
    mctx.drawImage(img, 0, 0, W, H);
    const a = mctx.getImageData(0, 0, W, H).data;
    const px = octx.getImageData(0, 0, W, H);
    const d = px.data;
    for (let i = 3; i < d.length; i += 4) d[i] = a[i];
    octx.putImageData(px, 0, 0);
  }

  const blob = await new Promise<Blob>((resolve, reject) =>
    out.toBlob((b) => (b ? resolve(b) : reject(new Error('The image is too big for this browser. Try a smaller scale.'))), 'image/png'),
  );
  return { blob, url: URL.createObjectURL(blob), w: W, h: H };
}

// PNG result -> JPG (white behind see-through parts) for stock sites
export async function toJpg(png: Blob, quality = 0.95): Promise<Blob> {
  const url = URL.createObjectURL(png);
  try {
    const img = await loadImage(url);
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('Your browser could not make the JPG.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the JPG.'))), 'image/jpeg', quality),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
