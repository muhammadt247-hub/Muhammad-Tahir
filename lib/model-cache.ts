// Shared by the browser AI tools: checks the graphics card, and downloads a model file once,
// then keeps it in the browser's own storage so later visits start at once.

/** True when this browser can run AI models on the graphics card with half-precision support. */
export async function webgpuF16(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
    if (!gpu) return false;
    const adapter = await gpu.requestAdapter();
    return !!adapter && adapter.features.has("shader-f16");
  } catch {
    return false;
  }
}

const CACHE = "orbinexa-models-v1";

/** Model file bytes: from the browser's storage, or downloaded (onProgress gets 0..1). */
export async function cachedModel(url: string, approxBytes: number, onProgress?: (share: number) => void): Promise<ArrayBuffer> {
  let cache: Cache | null = null;
  try {
    cache = await caches.open(CACHE);
    const hit = await cache.match(url);
    if (hit) return await hit.arrayBuffer();
  } catch {
    cache = null; // private windows may block storage: just download
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Model download failed (${res.status}).`);
  const total = Number(res.headers.get("content-length")) || approxBytes;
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
      await cache.put(url, new Response(buf.slice().buffer, { headers: { "content-type": "application/octet-stream" } }));
    } catch {
      /* storage full: fine, it downloads again next time */
    }
  }
  return buf.buffer;
}
