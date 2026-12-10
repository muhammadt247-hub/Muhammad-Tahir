'use client';

// Pro upscaler: Real-ESRGAN x4plus (BSD-3 license, free for commercial use) on the graphics card (WebGPU).
// Trained on real-world photos, so it rebuilds texture (skin, hair, fabric, leaves) far better than the
// small ESRGAN model used before. Runs in the browser; the picture is never uploaded.
// Computers without WebGPU keep the older model.
import type * as Ort from 'onnxruntime-web';
import { cachedModel, webgpuF16 } from '../model-cache';

// Pinned to one exact version of the model file.
const REV = 'b20f3321199c8f4fd0a681642adcd3af86609c05';
const URL_FP16 = `https://huggingface.co/othytenk/realesrgan-x4plus/resolve/${REV}/realesrgan_x4plus_fp16.onnx`;
const BYTES = 34_000_000;
const TILE = 128; // input pixels per tile side
const MARGIN = 10; // extra pixels around each tile so no seams show (Real-ESRGAN's own value)

let session: Ort.InferenceSession | null = null;
let loading: Promise<Ort.InferenceSession> | null = null;
let ortMod: typeof Ort | null = null;
let broken = false;

export async function proUpscaleAvailable(): Promise<boolean> {
  return !broken && (await webgpuF16());
}

/** The Pro model failed in this visit: use the older one from now on. */
export function markProBroken() {
  broken = true;
}

export function loadProUpscaler(onProgress?: (share: number) => void): Promise<Ort.InferenceSession> {
  if (session) return Promise.resolve(session);
  if (!loading) {
    loading = (async () => {
      const ort = (await import('ort-pro/webgpu')) as typeof Ort;
      ort.env.logLevel = 'error';
      ortMod = ort;
      const bytes = await cachedModel(URL_FP16, BYTES, onProgress);
      session = await ort.InferenceSession.create(new Uint8Array(bytes), {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all',
        logSeverityLevel: 3,
      });
      return session;
    })().catch((e) => {
      loading = null;
      throw e;
    });
  }
  return loading;
}

function breathe(): Promise<void> {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => resolve();
    ch.port2.postMessage(0);
  });
}

/** One 4x pass of the whole picture, tile by tile. Returns a canvas 4x bigger. */
export async function proPass4(src: HTMLCanvasElement, signal: AbortSignal, onProgress: (p: number) => void): Promise<HTMLCanvasElement> {
  const s = await loadProUpscaler();
  const ort = ortMod as typeof Ort;
  const w = src.width;
  const h = src.height;
  const sctx = src.getContext('2d', { willReadFrequently: true });
  if (!sctx) throw new Error('Your browser could not prepare the image.');
  const out = document.createElement('canvas');
  out.width = w * 4;
  out.height = h * 4;
  const octx = out.getContext('2d');
  if (!octx) throw new Error('Your browser could not make the big image.');
  const cols = Math.ceil(w / TILE);
  const rows = Math.ceil(h / TILE);
  let done = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
      const x0 = c * TILE, y0 = r * TILE;
      const x1 = Math.min(w, x0 + TILE), y1 = Math.min(h, y0 + TILE);
      const cx0 = Math.max(0, x0 - MARGIN), cy0 = Math.max(0, y0 - MARGIN);
      const cx1 = Math.min(w, x1 + MARGIN), cy1 = Math.min(h, y1 + MARGIN);
      const tw = cx1 - cx0, th = cy1 - cy0;
      const px = sctx.getImageData(cx0, cy0, tw, th).data;
      const n = tw * th;
      const planes = new Float32Array(3 * n);
      for (let i = 0; i < n; i++) {
        planes[i] = px[i * 4] / 255;
        planes[n + i] = px[i * 4 + 1] / 255;
        planes[2 * n + i] = px[i * 4 + 2] / 255;
      }
      const res = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', planes, [1, 3, th, tw]) });
      const t = res[s.outputNames[0]];
      const o = t.data as Float32Array;
      const OW = tw * 4, OH = th * 4, N = OW * OH;
      // keep only the tile itself, without the margin
      const kx = (x0 - cx0) * 4, ky = (y0 - cy0) * 4;
      const kw = (x1 - x0) * 4, kh = (y1 - y0) * 4;
      const img = new ImageData(kw, kh);
      const d = img.data;
      for (let y = 0; y < kh; y++)
        for (let x = 0; x < kw; x++) {
          const si = (y + ky) * OW + (x + kx);
          const di = (y * kw + x) * 4;
          d[di] = o[si] * 255;
          d[di + 1] = o[N + si] * 255;
          d[di + 2] = o[2 * N + si] * 255;
          d[di + 3] = 255;
        }
      t.dispose?.();
      void OH;
      octx.putImageData(img, x0 * 4, y0 * 4);
      done++;
      onProgress(done / (rows * cols));
      await breathe();
    }
  }
  return out;
}
