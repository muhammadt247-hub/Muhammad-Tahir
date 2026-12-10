'use client';

// Upscale Studio engine: runs the free ESRGAN model (UpscalerJS, MIT) in the browser.
// The model files are served from our own site (public/models/upscale), nothing is uploaded.
import type { Tensor4D } from '@tensorflow/tfjs';
import type { Scale } from './sizes';
import { loadProUpscaler, markProBroken, proPass4, proUpscaleAvailable } from './pro';
import { applyDifference, colorDifference } from './color-lock';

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

// ---- AI engines, fastest first ----
// Some graphics cards cannot build the normal WebGL programs ("Failed to compile fragment
// shader"). Then we try simpler graphics-card programs, then the processor, and remember the
// one that works on this computer. (WebGPU was tested and left out: it hung instead of failing.)
export type Engine = 'webgl' | 'webgl-safe' | 'wasm' | 'cpu';
const ENGINES: Engine[] = ['webgl', 'webgl-safe', 'wasm', 'cpu'];
const ENGINE_KEY = 'orbinexa-upscale-engine';
let engineIndex: number | null = null;
let engineReady: Promise<Engine> | null = null;

export const ENGINE_LABEL: Record<Engine, string> = {
  webgl: 'graphics card',
  'webgl-safe': 'graphics card (safe mode)',
  wasm: 'processor (safe mode, slower)',
  cpu: 'processor (basic mode, slowest)',
};

function startIndex(): number {
  if (engineIndex !== null) return engineIndex;
  let saved = -1;
  try {
    saved = ENGINES.indexOf(localStorage.getItem(ENGINE_KEY) as Engine);
  } catch {
    // private mode: start from the fastest
  }
  engineIndex = Math.max(0, saved);
  return engineIndex;
}

async function setupEngine(): Promise<Engine> {
  const tf = await import('@tensorflow/tfjs');
  for (let i = startIndex(); i < ENGINES.length; i++) {
    const name = ENGINES[i];
    try {
      const backend = name === 'webgl-safe' ? 'webgl' : name;
      if (backend === 'webgl') {
        // safe mode: plain, unpacked programs that older drivers can build
        const safe = name === 'webgl-safe';
        tf.env().set('WEBGL_PACK', !safe);
        tf.env().set('WEBGL_CONV_IM2COL', !safe);
        tf.env().set('WEBGL_USE_SHAPES_UNIFORMS', safe);
      }
      if (name === 'wasm') {
        const wasm = await import('@tensorflow/tfjs-backend-wasm');
        wasm.setWasmPaths('/models/tfjs-wasm/'); // our own copy of the engine files
      }
      if (tf.getBackend() !== backend && !(await tf.setBackend(backend))) throw new Error(`${name} not available`);
      await tf.ready();
      // a tiny test, so a broken engine is found before the real work
      const t = tf.tidy(() =>
        tf.conv2d(tf.ones([1, 8, 8, 3]) as Tensor4D, tf.ones([3, 3, 3, 4]) as Tensor4D, 1, 'same').sum(),
      );
      await t.data();
      t.dispose();
      if (i !== engineIndex) {
        // a faster engine did not work here: remember this one for next time
        try {
          localStorage.setItem(ENGINE_KEY, name);
        } catch {
          // not saved, fine
        }
      }
      engineIndex = i;
      return name;
    } catch {
      // try the next engine
    }
  }
  throw new Error('This browser cannot run the AI. Please try the latest Chrome or Edge.');
}

function getEngine(): Promise<Engine> {
  if (!engineReady) {
    engineReady = setupEngine();
    engineReady.catch(() => {
      engineReady = null;
    });
  }
  return engineReady;
}

// The current engine failed during real work: drop it and use the next one from now on
async function nextEngine(): Promise<boolean> {
  const i = startIndex();
  if (i >= ENGINES.length - 1) return false;
  const old = [...cache.values()];
  cache.clear();
  await Promise.all(old.map((p) => p.then((u) => u.dispose()).catch(() => undefined)));
  engineIndex = i + 1;
  engineReady = null;
  try {
    localStorage.setItem(ENGINE_KEY, ENGINES[engineIndex]);
  } catch {
    // not saved, fine
  }
  return true;
}

async function getUpscaler(pass: Pass): Promise<UpscalerInstance> {
  await getEngine();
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

// Give the page a moment to breathe (draw progress, react to Stop). A message is used
// instead of a timer or a screen refresh, because hidden tabs slow those right down.
function breathe(): Promise<void> {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => resolve();
    ch.port2.postMessage(0);
  });
}

// Overlap around each tile, so no seams show where tiles meet
const TILE_OVERLAP = 12;

// One AI pass. We cut the picture into tiles and enlarge them one by one, breathing in
// between, so the page never freezes. If the graphics card runs out of room we use smaller
// pieces; if the engine itself breaks, we move to the next engine and start the pass again.
async function aiPass(
  input: HTMLCanvasElement,
  pass: Pass,
  signal: AbortSignal,
  onProgress: (p: number) => void,
  onEngine: (e: Engine) => void,
): Promise<HTMLCanvasElement> {
  const w = input.width;
  const h = input.height;
  let patch = FIRST_PATCH[pass];
  for (;;) {
    if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
    const upscaler = await getUpscaler(pass);
    onEngine(await getEngine());
    try {
      const out = document.createElement('canvas');
      out.width = w * pass;
      out.height = h * pass;
      const octx = out.getContext('2d');
      if (!octx) throw new Error('Your browser could not make the big image.');
      const tile = patch * 2;
      const cols = Math.ceil(w / tile);
      const rows = Math.ceil(h / tile);
      const piece = document.createElement('canvas');
      const pctx = piece.getContext('2d');
      if (!pctx) throw new Error('Your browser could not prepare the image.');
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
          // the tile itself, and the slightly bigger area we give the AI around it
          const x0 = c * tile;
          const y0 = r * tile;
          const x1 = Math.min(w, x0 + tile);
          const y1 = Math.min(h, y0 + tile);
          const cx0 = Math.max(0, x0 - TILE_OVERLAP);
          const cy0 = Math.max(0, y0 - TILE_OVERLAP);
          const cx1 = Math.min(w, x1 + TILE_OVERLAP);
          const cy1 = Math.min(h, y1 + TILE_OVERLAP);
          piece.width = cx1 - cx0;
          piece.height = cy1 - cy0;
          pctx.drawImage(input, cx0, cy0, piece.width, piece.height, 0, 0, piece.width, piece.height);
          const done = r * cols + c;
          const dataUrl = await upscaler.upscale(piece, {
            output: 'base64',
            patchSize: patch,
            padding: Math.max(4, patch / 8),
            awaitNextFrame: false, // we breathe ourselves, below
            progress: (rate) => onProgress((done + rate) / (rows * cols)),
            signal,
          });
          const big = await loadImage(dataUrl);
          // keep only the tile itself, without the overlap
          octx.drawImage(
            big,
            (x0 - cx0) * pass, (y0 - cy0) * pass, (x1 - x0) * pass, (y1 - y0) * pass,
            x0 * pass, y0 * pass, (x1 - x0) * pass, (y1 - y0) * pass,
          );
          onProgress((done + 1) / (rows * cols));
          await breathe();
        }
      }
      return out;
    } catch (e) {
      if (signal.aborted || (e instanceof Error && e.name === 'AbortError')) throw e;
      const msg = e instanceof Error ? e.message : String(e);
      onProgress(0);
      if (patch > 16 && /texture size|greater than|out of memory|allocate/i.test(msg)) {
        patch = patch / 2;
        continue;
      }
      if (await nextEngine()) {
        patch = FIRST_PATCH[pass];
        continue;
      }
      throw e;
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

// Pro AI is used for inputs up to this size (bigger ones take minutes on a normal graphics card)
const PRO_MAX_INPUT_MP = 4;

// Keep the original light and colours: measure how the result differs from the original at the
// original size, and remove that difference everywhere. The new fine detail stays.
async function lockColours(orig: HTMLCanvasElement, big: HTMLCanvasElement, signal: AbortSignal): Promise<void> {
  const w = orig.width, h = orig.height, W = big.width, H = big.height;
  const small = document.createElement('canvas');
  small.width = w;
  small.height = h;
  const sctx = small.getContext('2d', { willReadFrequently: true });
  const octx = orig.getContext('2d', { willReadFrequently: true });
  const bctx = big.getContext('2d', { willReadFrequently: true });
  if (!sctx || !octx || !bctx) return;
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(big, 0, 0, w, h);
  const diff = colorDifference(octx.getImageData(0, 0, w, h).data, sctx.getImageData(0, 0, w, h).data, w, h);
  const ROWS = Math.max(1, Math.floor(4_000_000 / W)); // about 16 MB at a time
  for (let y = 0; y < H; y += ROWS) {
    if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
    const rows = Math.min(ROWS, H - y);
    const part = bctx.getImageData(0, y, W, rows);
    applyDifference(part.data, W, y, y + rows, diff, w, h);
    bctx.putImageData(part, 0, y);
    await breathe();
  }
}

export type UpscaleResult = { blob: Blob; url: string; w: number; h: number };

export async function upscaleImage(
  img: HTMLImageElement,
  scale: Scale,
  opts: {
    keepAlpha: boolean;
    signal: AbortSignal;
    onStage: (s: 'model' | 'working' | 'finishing') => void;
    onProgress: (p: number) => void;
    onEngine?: (e: Engine) => void;
    onModel?: (share: number) => void;
    onPro?: (pro: boolean) => void;
  },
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

  // Pro AI (Real-ESRGAN, real-photo detail) when the graphics card supports it. It always makes 4x:
  // 2x is a 4x result shrunk in half (sharper than the old 2x), 8x adds the old 2x pass on top.
  // Very big inputs keep the older, faster model.
  let current: HTMLCanvasElement = input;
  let passes: Pass[] = scale === 8 ? [4, 2] : [scale];
  let pro = false;
  if ((w * h) / 1e6 <= PRO_MAX_INPUT_MP && (await proUpscaleAvailable())) {
    try {
      opts.onStage('model');
      await loadProUpscaler((share) => opts.onModel?.(share));
      opts.onPro?.(true);
      opts.onStage('working');
      const share = scale === 8 ? 0.8 : 1;
      current = await proPass4(input, opts.signal, (p) => opts.onProgress(p * share));
      pro = true;
      passes = scale === 8 ? [2] : [];
    } catch (e) {
      if (opts.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) throw e;
      console.warn('Pro upscaler failed, using the standard one', e);
      markProBroken();
      opts.onPro?.(false);
      current = input;
    }
  }
  if (!pro) opts.onPro?.(false);
  for (let i = 0; i < passes.length; i++) {
    opts.onStage('model');
    await getUpscaler(passes[i]);
    opts.onStage('working');
    current = await aiPass(
      current,
      passes[i],
      opts.signal,
      (p) => opts.onProgress(pro ? 0.8 + 0.2 * p : (i + p) / passes.length),
      (e) => opts.onEngine?.(e),
    );
  }
  const big = current;

  opts.onStage('finishing');
  const W = w * scale;
  const H = h * scale;
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const octx = out.getContext('2d', { willReadFrequently: opts.keepAlpha });
  if (!octx) throw new Error('Your browser could not make the big image.');
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(big, 0, 0, W, H);
  await lockColours(input, out, opts.signal);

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
