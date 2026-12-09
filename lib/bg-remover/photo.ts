// Photo method: finds the subject with the best AI this browser can run, then cleans the edges.
//  - Pro AI (BiRefNet) on the graphics card when the browser supports it: more accurate and faster.
//  - Otherwise the standard AI (the one used before), so older computers still work.
// Both results then go through the edge clean-up (lib/bg-remover/cutout.ts) in a background worker.
import { alphaOf, finishCutout } from "./cutout";
import { loadPro, proMask, proSupported } from "./birefnet";

export type Engine = "pro" | "standard";
export type PhotoResult = { blob: Blob; engine: Engine; cleaned: boolean };

let proCheck: Promise<boolean> | null = null;
let proBroken = false; // the Pro AI failed once in this visit: use the standard AI from then on
let proReady = false;

function canUsePro(): Promise<boolean> {
  if (proBroken) return Promise.resolve(false);
  if (!proCheck) proCheck = proSupported();
  return proCheck;
}

// ---- edge clean-up in a background worker (falls back to the page if workers are not available)
let worker: Worker | null = null;
let workerBroken = false;
let nextId = 1;
const waiting = new Map<number, { resolve: (b: Blob) => void; reject: (e: Error) => void }>();

function getWorker(): Worker | null {
  if (workerBroken || typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return null;
  if (!worker) {
    try {
      worker = new Worker(new URL("./cutout.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; png?: Blob; error?: string }>) => {
        const job = waiting.get(e.data.id);
        if (!job) return;
        waiting.delete(e.data.id);
        if (e.data.ok && e.data.png) job.resolve(e.data.png);
        else job.reject(new Error(e.data.error || "Edge clean-up failed."));
      };
      worker.onerror = () => {
        workerBroken = true;
        worker?.terminate();
        worker = null;
        waiting.forEach((j) => j.reject(new Error("worker stopped")));
        waiting.clear();
      };
    } catch {
      workerBroken = true;
      return null;
    }
  }
  return worker;
}

async function cleanEdges(image: Blob, mask: Float32Array, w: number, h: number): Promise<Blob> {
  const wk = getWorker();
  if (wk) {
    try {
      return await new Promise<Blob>((resolve, reject) => {
        const id = nextId++;
        waiting.set(id, { resolve, reject });
        wk.postMessage({ id, image, mask, mw: w, mh: h });
      });
    } catch {
      /* try once more on the page itself */
    }
  }
  return (await finishCutout(image, mask, w, h)).png;
}

/** Is the Pro AI already downloaded and started in this visit? */
export function proLoaded() {
  return proReady;
}

/**
 * Removes the background of a photo.
 * onDownload gets 0..1 while the Pro model downloads (first use only).
 * standardAi runs the older model and returns its cut-out PNG.
 */
export async function photoCutout(
  file: Blob,
  standardAi: () => Promise<Blob>,
  onDownload?: (share: number) => void
): Promise<PhotoResult> {
  if (await canUsePro()) {
    try {
      if (!proReady) await loadPro(onDownload);
      proReady = true;
      const m = await proMask(file);
      // Safety check: a mask with no clearly-subject pixel at all means the graphics card gave a
      // wrong answer (seen with an older runtime). Then this picture uses the standard AI instead.
      let top = 0;
      for (let i = 0; i < m.mask.length; i++) if (m.mask[i] > top) top = m.mask[i];
      if (top >= 0.5) return { blob: await cleanEdges(file, m.mask, m.w, m.h), engine: "pro", cleaned: true };
    } catch (e) {
      console.warn("Pro AI not available, using the standard AI.", e);
      proBroken = true;
    }
  }
  const raw = await standardAi();
  try {
    const a = await alphaOf(raw);
    // the standard AI's picture must have the same shape as ours (a phone photo turned sideways would not)
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const same = Math.abs(bmp.width / bmp.height - a.w / a.h) < 0.02;
    bmp.close();
    if (!same) return { blob: raw, engine: "standard", cleaned: false };
    return { blob: await cleanEdges(file, a.mask, a.w, a.h), engine: "standard", cleaned: true };
  } catch {
    return { blob: raw, engine: "standard", cleaned: false };
  }
}
