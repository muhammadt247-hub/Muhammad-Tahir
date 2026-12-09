// Runs the edge clean-up away from the page, so the page never freezes on big photos.
import { finishCutout } from "./cutout";

self.onmessage = async (e: MessageEvent<{ id: number; image: Blob; mask: Float32Array; mw: number; mh: number }>) => {
  const { id, image, mask, mw, mh } = e.data;
  try {
    const out = await finishCutout(image, mask, mw, mh);
    (self as unknown as Worker).postMessage({ id, ok: true, ...out });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
