// Needs onnxruntime-web 1.31 ("ort-pro"): the 1.21 copy that comes with @imgly/background-removal
// gives wrong masks for this model on the graphics card.
// "Pro" AI for photos: BiRefNet lite (MIT license, free for commercial use), run in the browser on
// the graphics card (WebGPU). It finds the subject more accurately than the older model, especially
// with busy backgrounds, thin parts and objects that touch the picture's edge.
// Without WebGPU the page keeps using the older model, so nothing breaks on older computers.
import type * as Ort from "onnxruntime-web";

// Pinned to one exact version of the model files, so a change upstream can never change our results.
const REV = "962e67969ec6acec9c19fab76acee4f5e22e990c";
export const BIREFNET_URL = `https://huggingface.co/studioludens/birefnet-lite-512/resolve/${REV}/onnx/model_fp16.onnx`;
const SIZE = 512;
const CACHE = "orbinexa-models-v1";
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

let ort: typeof Ort | null = null;
let session: Ort.InferenceSession | null = null;
let loading: Promise<Ort.InferenceSession> | null = null;
let halfInput = false;

/** True when this browser can run the Pro model on the graphics card (with half-precision support). */
export async function proSupported(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
    if (!gpu) return false;
    const adapter = await gpu.requestAdapter();
    return !!adapter && adapter.features.has("shader-f16");
  } catch {
    return false;
  }
}

/** Downloads the model once; later visits read it from the browser's own storage. */
async function modelBytes(onProgress?: (share: number) => void): Promise<ArrayBuffer> {
  let cache: Cache | null = null;
  try {
    cache = await caches.open(CACHE);
    const hit = await cache.match(BIREFNET_URL);
    if (hit) return await hit.arrayBuffer();
  } catch {
    cache = null; // private windows may block storage: just download
  }
  const res = await fetch(BIREFNET_URL);
  if (!res.ok || !res.body) throw new Error(`Model download failed (${res.status}).`);
  const total = Number(res.headers.get("content-length")) || 98_484_532;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onProgress?.(Math.min(1, got / total));
  }
  const buf = new Uint8Array(got);
  let o = 0;
  for (const p of parts) {
    buf.set(p, o);
    o += p.length;
  }
  if (cache) {
    try {
      await cache.put(BIREFNET_URL, new Response(buf.slice().buffer, { headers: { "content-type": "application/octet-stream" } }));
    } catch {
      /* storage full: fine, it downloads again next time */
    }
  }
  return buf.buffer;
}

export function loadPro(onProgress?: (share: number) => void): Promise<Ort.InferenceSession> {
  if (session) return Promise.resolve(session);
  if (!loading) {
    loading = (async () => {
      ort = await import("ort-pro/webgpu");
      ort.env.logLevel = "error"; // hide the runtime's harmless setup notices
      const bytes = await modelBytes(onProgress);
      const s = await ort.InferenceSession.create(new Uint8Array(bytes), {
        executionProviders: ["webgpu"],
        graphOptimizationLevel: "all",
        logSeverityLevel: 3,
      });
      session = s;
      return s;
    })().catch((e) => {
      loading = null;
      throw e;
    });
  }
  return loading;
}

// float32 <-> float16 (for models that take and give half-precision numbers)
const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
function toHalf(v: number): number {
  f32[0] = v;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = ((x >>> 23) & 0xff) - 127 + 15;
  const mant = x & 0x7fffff;
  if (exp <= 0) return sign;
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | (mant >>> 13);
}
function fromHalf(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >>> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

/** The subject mask (0..1, 512 x 512) for one picture. */
export async function proMask(image: Blob): Promise<{ mask: Float32Array; w: number; h: number }> {
  const s = await loadPro();
  const o = ort as typeof Ort;
  const bmp = await createImageBitmap(image, { imageOrientation: "from-image" });
  const c = new OffscreenCanvas(SIZE, SIZE);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas is not supported in this browser.");
  ctx.fillStyle = "#ffffff"; // see-through parts of a PNG count as white
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, SIZE, SIZE); // the model wants a square, so the picture is stretched (as it was trained)
  bmp.close();
  const px = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const n = SIZE * SIZE;
  const input = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < 3; ch++) input[ch * n + i] = (px[i * 4 + ch] / 255 - MEAN[ch]) / STD[ch];
  }
  const name = s.inputNames[0];
  const run = async (half: boolean) => {
    const t = half
      ? new o.Tensor("float16", Uint16Array.from(input, toHalf), [1, 3, SIZE, SIZE])
      : new o.Tensor("float32", input, [1, 3, SIZE, SIZE]);
    return s.run({ [name]: t });
  };
  let out: Ort.InferenceSession.OnnxValueMapType;
  try {
    out = await run(halfInput);
  } catch (e) {
    halfInput = !halfInput; // the model's input type was not the one we tried: try the other once
    try {
      out = await run(halfInput);
    } catch {
      throw e;
    }
  }
  const t = out[s.outputNames[s.outputNames.length - 1]];
  const raw = t.data as Float32Array | Uint16Array;
  const last = raw.length - n; // the final (finest) map
  const mask = new Float32Array(n);
  const isHalf = t.type === "float16";
  for (let i = 0; i < n; i++) {
    const v = isHalf ? fromHalf((raw as Uint16Array)[last + i]) : (raw as Float32Array)[last + i];
    mask[i] = 1 / (1 + Math.exp(-v));
  }
  if ("dispose" in t && typeof t.dispose === "function") t.dispose();
  return { mask, w: SIZE, h: SIZE };
}
