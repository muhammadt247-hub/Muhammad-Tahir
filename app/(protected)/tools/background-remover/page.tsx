"use client";

import { useEffect, useRef, useState } from "react";
import {
  Upload,
  Download,
  Trash2,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Clock,
  X,
  Sparkles,
} from "lucide-react";
import { CREDIT_COSTS } from "@/config/credits";
import BgEditor from "@/components/tools/BgEditor";
import { useCredits } from "@/components/CreditsProvider";
import BatchSettings from "@/components/tools/BatchSettings";
import {
  BgChoice,
  DEFAULT_EXPORT,
  ExportSettings,
  TRANSPARENT,
  bgPreviewStyle,
  checkerStyle,
  composeResult,
  exportNote,
  outputName,
} from "@/lib/bg-remover/compose";
import { photoCutout, proLoaded, type Engine } from "@/lib/bg-remover/photo";

const MAX_FILES = 500;

// Free sample images (Unsplash License, and our own logo) so people can try the tool without a photo.
const SAMPLES = [
  { file: "cat.jpg", label: "Animal" },
  { file: "coffee.jpg", label: "Product" },
  { file: "logo.jpg", label: "Logo" },
];
const ALLOWED = ["image/jpeg", "image/png", "image/webp"];

type Mode = "smart" | "auto" | "graphics" | "photo";
type Used = "graphics" | "photo";
type Status = "waiting" | "processing" | "done" | "failed";

type Item = {
  id: string;
  file: File;
  name: string;
  originalUrl: string;
  status: Status;
  usedMode?: Used;
  engine?: Engine; // which photo AI made it
  aiNote?: string; // what Smart mode decided, in words
  resultUrl?: string;
  resultBlob?: Blob;
  doneKey?: string;
  error?: string;
  bg?: BgChoice;
  refined?: boolean;
};

function saveBlob(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function baseName(name: string) {
  return name.replace(/\.[^/.]+$/, "").replace(/[^\w.\- ]+/g, "_") || "image";
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("PNG export failed."))),
      "image/png"
    );
  });
}

type Rgb = [number, number, number];

// The plain color around the picture's border, or null if the border is not one plain color.
// (median of the border pixels, and at least 90% of the border must be close to it)
function plainBorderColor(d: Uint8ClampedArray, w: number, h: number): Rgb | null {
  const px: number[] = [];
  const add = (x: number, y: number) => {
    const p = (y * w + x) * 4;
    if (d[p + 3] >= 10) px.push(p);
  };
  for (let x = 0; x < w; x++) {
    add(x, 0);
    add(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    add(0, y);
    add(w - 1, y);
  }
  if (px.length < 8) return null;
  const med = (c: number) => {
    const v = px.map((p) => d[p + c]).sort((a, b) => a - b);
    return v[v.length >> 1];
  };
  const bgc: Rgb = [med(0), med(1), med(2)];
  let close = 0;
  for (const p of px) {
    if (Math.max(Math.abs(d[p] - bgc[0]), Math.abs(d[p + 1] - bgc[1]), Math.abs(d[p + 2] - bgc[2])) <= 20) close++;
  }
  return close / px.length >= 0.9 ? bgc : null;
}

// Draws the image small (for the AI preview and the border check).
async function smallCanvas(file: File, maxSide: number): Promise<{ canvas: HTMLCanvasElement; data: Uint8ClampedArray }> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    bmp.close();
    throw new Error("Canvas is not supported in this browser.");
  }
  ctx.fillStyle = "#ffffff"; // see-through parts of a PNG count as white
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return { canvas, data: ctx.getImageData(0, 0, w, h).data };
}

// The plain border color of an image (any color, not only white), or null.
async function detectBorderColor(file: File): Promise<Rgb | null> {
  const { canvas, data } = await smallCanvas(file, 300);
  return plainBorderColor(data, canvas.width, canvas.height);
}

function hexToRgb(hex: string | null | undefined): Rgb | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

type SmartAnalysis = {
  imageType: string;
  background: string;
  backgroundColor: string | null;
  innerWhite: "remove" | "keep" | "none";
  fineDetails: boolean;
  method: "graphics" | "ai";
  subject: string;
  reason: string;
};
type SmartPlan =
  | { ok: true; method: Used; bgc: Rgb | null; inner: boolean | null; note: string }
  | { ok: false; message: string; stop: boolean };

const TYPE_WORDS: Record<string, string> = {
  flat_graphic: "Flat graphic",
  illustration: "Illustration",
  photo: "Photo",
  text_or_logo: "Logo / text",
  mixed: "Image",
};

// Turns the AI's answer (plus our own exact border check) into a method and settings.
function planFromAnalysis(a: SmartAnalysis, localBg: Rgb | null): SmartPlan {
  const plainBg = a.background === "white" || a.background === "solid_color";
  const aiBg = hexToRgb(a.backgroundColor);
  const bgc = localBg ?? aiBg ?? (a.background === "white" ? ([255, 255, 255] as Rgb) : null);
  const graphics = a.method === "graphics" && plainBg && !a.fineDetails && bgc !== null;
  const inner = a.innerWhite === "remove" ? true : a.innerWhite === "keep" ? false : null;
  const parts = [TYPE_WORDS[a.imageType] ?? "Image"];
  if (graphics) {
    parts.push(a.background === "white" ? "white background" : "plain color background");
    if (inner === true) parts.push("white inside removed");
    if (inner === false) parts.push("white parts kept");
  } else {
    parts.push(a.fineDetails ? "fine details" : a.background === "gradient" ? "gradient background" : "detailed background");
  }
  return { ok: true, method: graphics ? "graphics" : "photo", bgc: graphics ? bgc : null, inner: graphics ? inner : null, note: parts.join(" · ") };
}

// Auto mode: a plain one-color border AND few flat colors means graphics (icons, logos).
// Returns the background color for the graphics method, or null for the AI photo method.
async function looksLikeGraphics(file: File): Promise<Rgb | null> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, 300 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    bmp.close();
    return null;
  }
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const d = ctx.getImageData(0, 0, w, h).data;

  const bgc = plainBorderColor(d, w, h);
  if (!bgc) return null;

  const bins = new Uint32Array(4096);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    bins[((d[p] >> 4) << 8) | ((d[p + 1] >> 4) << 4) | (d[p + 2] >> 4)]++;
  }
  const sorted = Array.from(bins).sort((a, b) => b - a);
  let top = 0;
  for (let i = 0; i < 24; i++) top += sorted[i];
  return top / (w * h) >= 0.6 ? bgc : null;
}

// Remove the outer white background and give every edge pixel the exact fill color of the
// shape it belongs to. Only the see-through amount (alpha) changes at the edge, never the color.
// So there is no white halo, and no strange in-between color.
// The background does not have to be white: `bgc` is the plain background color (white by default).
function removeWhiteCore(
  d: Uint8ClampedArray,
  w: number,
  h: number,
  tol: number,
  inner: boolean,
  bgc: [number, number, number] = [255, 255, 255]
): number {
  const n = w * h;
  const BAND = 3; // how many pixels from the background count as "edge"
  const [B0, B1, B2] = bgc;
  // how far a pixel's color is from the background color (0 = exactly the background)
  const far = (p: number) => Math.max(Math.abs(d[p] - B0), Math.abs(d[p + 1] - B1), Math.abs(d[p + 2] - B2));

  const near = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (d[p + 3] < 10 || far(p) <= tol) near[i] = 1;
  }

  // Outer background: the white that touches the image edge.
  const bg = new Uint8Array(n);
  const stack = new Int32Array(n);
  let sp = 0;
  const push = (i: number) => {
    if (near[i] && !bg[i]) {
      bg[i] = 1;
      stack[sp++] = i;
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (sp > 0) {
    const i = stack[--sp];
    const x = i % w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (i >= w) push(i - w);
    if (i < n - w) push(i + w);
  }

  // White inside shapes (holes): remove only real white areas, like a white icon on a blue square.
  // Tiny specks of near-white (compression noise inside cream or light colors) are kept, so no
  // small holes or dark marks appear inside the design.
  if (inner) {
    // How closely the real background matches its own color (JPG noise, slight shading).
    // A hole is removed only if it matches the background just as closely. A cream or light design
    // color that is only a few shades away from a warm background is part of the design and stays.
    let bgFarSum = 0, bgCount = 0;
    for (let i = 0; i < n; i += 7) {
      if (!bg[i]) continue;
      const p = i * 4;
      if (d[p + 3] < 10) continue;
      bgFarSum += far(p);
      bgCount++;
    }
    const holeLimit = Math.min(10, (bgCount ? bgFarSum / bgCount : 0) + 3);
    const minArea = Math.max(64, Math.round(n * 0.0002));
    const seen = new Uint8Array(n);
    const members = new Int32Array(n);
    for (let s = 0; s < n; s++) {
      if (!near[s] || bg[s] || seen[s]) continue;
      let count = 0;
      let sumFar = 0;
      sp = 0;
      seen[s] = 1;
      stack[sp++] = s;
      while (sp > 0) {
        const i = stack[--sp];
        members[count++] = i;
        const p = i * 4;
        sumFar += d[p + 3] < 10 ? 0 : far(p);
        const x = i % w;
        if (x > 0 && near[i - 1] && !bg[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; stack[sp++] = i - 1; }
        if (x < w - 1 && near[i + 1] && !bg[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; stack[sp++] = i + 1; }
        if (i >= w && near[i - w] && !bg[i - w] && !seen[i - w]) { seen[i - w] = 1; stack[sp++] = i - w; }
        if (i < n - w && near[i + w] && !bg[i + w] && !seen[i + w]) { seen[i + w] = 1; stack[sp++] = i + w; }
      }
      if (count >= minArea && sumFar / count <= holeLimit) {
        for (let k = 0; k < count; k++) bg[members[k]] = 1;
      }
    }
  }

  // 1) distance (in pixels) from the background, only for the first BAND pixels
  const dist = new Uint8Array(n); // 0 = not near the edge (or background itself)
  let queue = new Int32Array(1 << 16);
  let qh = 0;
  let qt = 0;
  const qpush = (i: number) => {
    if (qt >= queue.length) {
      const bigger = new Int32Array(queue.length * 2);
      bigger.set(queue);
      queue = bigger;
    }
    queue[qt++] = i;
  };
  const eachNeighbor = (i: number, fn: (j: number) => void) => {
    const x = i % w;
    if (x > 0) fn(i - 1);
    if (x < w - 1) fn(i + 1);
    if (i >= w) fn(i - w);
    if (i < n - w) fn(i + w);
  };
  // Narrow white wedges (where two shapes almost touch) are light grey, not pure white, so the
  // background flood stops before them. Light pixels within 6 steps of the background count as
  // edge pixels too, so the edge cleaner below makes them see-through instead of white dots.
  {
    const soft = new Uint8Array(n);
    let wave: number[] = [];
    for (let i = 0; i < n; i++) if (bg[i]) wave.push(i);
    for (let step = 0; step < 6 && wave.length; step++) {
      const next: number[] = [];
      for (const i of wave) {
        eachNeighbor(i, (j) => {
          if (bg[j] || soft[j]) return;
          const q = j * 4;
          if (far(q) > 42) return;
          soft[j] = 1;
          dist[j] = 1;
          qpush(j);
          next.push(j);
        });
      }
      wave = next;
    }
  }
  for (let i = 0; i < n; i++) {
    if (!bg[i]) continue;
    eachNeighbor(i, (j) => {
      if (!bg[j] && dist[j] === 0) {
        dist[j] = 1;
        qpush(j);
      }
    });
  }
  while (qh < qt) {
    const i = queue[qh++];
    if (dist[i] >= BAND) continue;
    eachNeighbor(i, (j) => {
      if (!bg[j] && dist[j] === 0) {
        dist[j] = dist[i] + 1;
        qpush(j);
      }
    });
  }
  qh = 0;
  qt = 0;

  // 2) "flat" pixels: solid color, all neighbours (8) about the same, none is background
  const flat = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (bg[i]) continue;
      const p = i * 4;
      let ok = true;
      for (let dy = -1; dy <= 1 && ok; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (bg[j]) {
            ok = false;
            break;
          }
          const q = j * 4;
          // 18 (not 10): JPG/WEBP noise makes solid colors slightly uneven
          if (
            Math.abs(d[q] - d[p]) > 18 ||
            Math.abs(d[q + 1] - d[p + 1]) > 18 ||
            Math.abs(d[q + 2] - d[p + 2]) > 18
          ) {
            ok = false;
            break;
          }
        }
      }
      if (ok) flat[i] = 1;
    }
  }

  // 3) every edge pixel finds the nearest flat pixel (its real fill color), up to 8 steps away
  const src = new Int32Array(n).fill(-1);
  const lvl = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!flat[i]) continue;
    let border = false;
    eachNeighbor(i, (j) => {
      if (!bg[j] && !flat[j]) border = true;
    });
    if (border) {
      src[i] = i;
      qpush(i);
    }
  }
  while (qh < qt) {
    const i = queue[qh++];
    if (lvl[i] >= 8) continue;
    eachNeighbor(i, (j) => {
      if (!bg[j] && !flat[j] && src[j] < 0) {
        src[j] = src[i];
        lvl[j] = lvl[i] + 1;
        qpush(j);
      }
    });
  }

  // 4) rewrite the edge pixels
  let cleared = 0;
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (bg[i]) {
      d[p + 3] = 0;
      cleared++;
      continue;
    }
    if (dist[i] === 0 || flat[i]) continue;
    const c0 = d[p], c1 = d[p + 1], c2 = d[p + 2];
    let a = -1;
    let f0 = c0, f1 = c1, f2 = c2;
    // Try every solid color nearby (the smooth-area color, and solid pixels just inside the shape)
    // and keep the one that best explains this pixel as "that color mixed with white".
    // At corners where two shapes meet, a pixel mixes white with two colors; we still pick a real
    // nearby color, so no light or white dot is left behind.
    let bestErr = Infinity, bestT = 0, bestAt = -1, lightFillNearest = false;
    const tryFill = (j: number) => {
      const s = j * 4;
      const u0 = B0 - d[s], u1 = B1 - d[s + 1], u2 = B2 - d[s + 2];
      const uu = u0 * u0 + u1 * u1 + u2 * u2;
      if (uu < 900) return false; // this fill is almost the background color
      const k = ((B0 - c0) * u0 + (B1 - c1) * u1 + (B2 - c2) * u2) / uu;
      const t = k < 0 ? 0 : k > 1 ? 1 : k;
      const e0 = c0 - (B0 - t * u0);
      const e1 = c1 - (B1 - t * u1);
      const e2 = c2 - (B2 - t * u2);
      const err = e0 * e0 + e1 * e1 + e2 * e2;
      if (err < bestErr) {
        bestErr = err;
        bestT = t;
        bestAt = j;
      }
      return true;
    };
    if (src[i] >= 0 && !tryFill(src[i])) lightFillNearest = true;
    const ix = i % w, iy = (i / w) | 0;
    let nearestD = Infinity, nearestLight = false;
    const scan = (r: number, skipInner: number) => {
      for (let dy = -r; dy <= r; dy++) {
        const yy = iy + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) <= skipInner && Math.abs(dy) <= skipInner) continue;
          const xx = ix + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (bg[j] || dist[j] !== 0) continue; // only solid pixels inside the shape
          const ok = tryFill(j);
          const dd2 = dx * dx + dy * dy;
          if (dd2 < nearestD) {
            nearestD = dd2;
            nearestLight = !ok;
          }
        }
      }
    };
    scan(4, -1);
    // sharp tips (like a roof corner) have no solid color close by: look a little further
    if (bestAt < 0 && nearestD === Infinity) scan(8, 4);
    // the shape here is itself white/cream: we cannot tell it from the background, keep as is
    if (bestAt < 0 && (lightFillNearest || nearestLight)) continue;
    if (bestAt >= 0) {
      const s = bestAt * 4;
      f0 = d[s];
      f1 = d[s + 1];
      f2 = d[s + 2];
      if (bestErr <= 45 * 45) {
        a = bestT; // a clean mix of that color and white
      } else {
        // a mix of white and more than one color: use how dark the pixel is compared with that color
        const pm = Math.hypot(B0 - c0, B1 - c1, B2 - c2);
        const fm = Math.hypot(B0 - f0, B1 - f1, B2 - f2);
        a = fm > 0 ? Math.min(1, pm / fm) : 0;
        // mostly background with a little color (a gap between two shapes): no grey smudge
        if (a < 0.35) a = 0;
      }
    }
    if (a < 0) {
      // no clear fill color nearby (very thin line): use how far the pixel is from the background
      const dd = far(p);
      const t = Math.min(1, dd / 90);
      // almost the background color (JPG/WEBP noise around the edge): fully see-through
      if (t < 0.3) {
        d[p + 3] = 0;
        continue;
      }
      if (t >= 1) continue;
      for (let c = 0; c < 3; c++) {
        const v = (d[p + c] - bgc[c] * (1 - t)) / t;
        d[p + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
      d[p + 3] = Math.round(t * d[p + 3]);
      continue;
    }
    // a very faint mix is only noise in the white around the shape: make it see-through
    if (a < 0.12) {
      d[p + 3] = 0;
      continue;
    }
    d[p] = f0;
    d[p + 1] = f1;
    d[p + 2] = f2;
    d[p + 3] = Math.round(a * d[p + 3]);
  }
  return cleared;
}

// Graphics mode: removes the white that touches the image edge. Light colors inside shapes stay.
// Edge pixels keep the exact fill color of their shape (no white halo).
async function removeWhite(
  file: File,
  tol: number,
  inner: boolean,
  bgc: [number, number, number] = [255, 255, 255]
): Promise<Blob> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const w = bmp.width;
  const h = bmp.height;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas is not supported in this browser.");
  ctx.drawImage(bmp, 0, 0);
  bmp.close();

  const img = ctx.getImageData(0, 0, w, h);
  const n = w * h;
  const cleared = removeWhiteCore(img.data, w, h, tol, inner, bgc);

  if (cleared === 0) {
    throw new Error("No plain background found. Try Photo (AI) mode.");
  }
  if (cleared === n) {
    throw new Error("Everything was removed. Lower the tolerance or try Photo (AI) mode.");
  }

  ctx.putImageData(img, 0, 0);
  return await canvasToPng(canvas);
}

// Cleans the AI result: almost-solid pixels become solid, faint haze becomes clear.
async function cleanAlpha(blob: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  const w = bmp.width;
  const h = bmp.height;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    bmp.close();
    return blob;
  }
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] >= 250) d[i] = 255;
    else if (d[i] <= 12) d[i] = 0;
  }
  ctx.putImageData(img, 0, 0);
  return await canvasToPng(canvas);
}

export default function BackgroundRemoverPage() {
  const [items, setItems] = useState<Item[]>([]);
  const [mode, setMode] = useState<Mode>("auto");
  const [tol, setTol] = useState(14);
  // On by default (like Pixelcut): white inside shapes is removed too. Untick to keep it.
  const [inner, setInner] = useState(true);
  const [running, setRunning] = useState(false);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelProgress, setModelProgress] = useState<number | null>(null); // Pro model download, 0..100
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const [zipping, setZipping] = useState(false);
  const [zipProgress, setZipProgress] = useState(0);
  const [zipError, setZipError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [autoStart, setAutoStart] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [sampleLoading, setSampleLoading] = useState("");
  const [exportSettings, setExportSettings] = useState<ExportSettings>(DEFAULT_EXPORT);
  const [presetId, setPresetId] = useState("original");

  const itemsRef = useRef<Item[]>([]);
  const cancelRef = useRef(false);
  const modelReadyRef = useRef(false);
  const zipLock = useRef(false);
  const pictureUrls = useRef<Set<string>>(new Set());
  const runRef = useRef(0);
  const smartOffRef = useRef(false); // Smart mode paused for this run (no credits / too many requests)
  const credits = useCredits();

  // Smart mode: send a small preview to the AI check, then choose the method from its answer.
  async function smartPlan(file: File): Promise<SmartPlan> {
    if (smartOffRef.current) return { ok: false, message: "Smart mode paused for this batch", stop: true };
    let dataUrl: string;
    let localBg: Rgb | null = null;
    try {
      const { canvas, data } = await smallCanvas(file, 512);
      localBg = plainBorderColor(data, canvas.width, canvas.height);
      dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    } catch {
      return { ok: false, message: "could not read the image", stop: false };
    }
    try {
      const res = await fetch("/api/bg-remover/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: dataUrl }),
      });
      const body = await res.json().catch(() => ({}));
      if (typeof body?.balance === "number") credits.updateBalanceLocally(body.balance);
      if (!res.ok || !body?.analysis) {
        const code = body?.error?.code;
        return {
          ok: false,
          message: body?.error?.message || "the AI check did not answer",
          stop: code === "insufficient_credits" || code === "rate_limited" || res.status === 401,
        };
      }
      return planFromAnalysis(body.analysis as SmartAnalysis, localBg);
    } catch {
      return { ok: false, message: "no connection to the AI check", stop: false };
    }
  }

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    const pics = pictureUrls.current;
    return () => {
      cancelRef.current = true;
      itemsRef.current.forEach((i) => {
        URL.revokeObjectURL(i.originalUrl);
        if (i.resultUrl) URL.revokeObjectURL(i.resultUrl);
      });
      pics.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  // New images start by themselves, like a one-click tool.
  useEffect(() => {
    if (!autoStart || running) return;
    setAutoStart(false);
    if (items.some((i) => i.status === "waiting")) startRemoving();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, running, items]);

  const settingsKey = `${mode}|${tol}|${inner}`;

  function addFiles(list: FileList | File[] | null) {
    if (!list) return;
    const incoming = Array.from(list);
    const valid = incoming.filter((f) => ALLOWED.includes(f.type));
    const skipped = incoming.length - valid.length;
    const room = MAX_FILES - itemsRef.current.length;
    const accepted = valid.slice(0, Math.max(0, room));
    const tooMany = valid.length - accepted.length;
    const msgs: string[] = [];
    if (skipped > 0) msgs.push(`${skipped} file(s) skipped (use JPG, PNG or WEBP).`);
    if (tooMany > 0) msgs.push(`${tooMany} file(s) skipped (limit is ${MAX_FILES}).`);
    setNotice(msgs.join(" "));
    const fresh: Item[] = accepted.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      file,
      name: file.name,
      originalUrl: URL.createObjectURL(file),
      status: "waiting",
    }));
    if (fresh.length) {
      setItems((prev) => [...prev, ...fresh]);
      setSelectedId(fresh[0].id);
      setAutoStart(true);
    }
  }

  async function addSample(file: string) {
    if (sampleLoading) return;
    setSampleLoading(file);
    try {
      const res = await fetch(`/samples/bg-remover/${file}`);
      if (!res.ok) throw new Error("not found");
      const blob = await res.blob();
      addFiles([new File([blob], `sample-${file}`, { type: "image/jpeg" })]);
    } catch {
      setNotice("Could not load the sample image. Please try again.");
    } finally {
      setSampleLoading("");
    }
  }

  function setBg(id: string, bg: BgChoice) {
    updateItem(id, { bg });
  }

  // Background pictures stay in memory until Clear (they are small and may be reused).
  function setPicture(id: string, file: File) {
    if (!file.type.startsWith("image/")) return;
    const url = URL.createObjectURL(file);
    pictureUrls.current.add(url);
    setBg(id, { kind: "image", url });
  }

  // The refine brush gives a new cut-out; it replaces the old one for preview and download.
  function saveRefined(id: string, blob: Blob) {
    const old = itemsRef.current.find((i) => i.id === id);
    if (!old || old.status !== "done") return;
    if (old.resultUrl) URL.revokeObjectURL(old.resultUrl);
    updateItem(id, { resultBlob: blob, resultUrl: URL.createObjectURL(blob), refined: true });
  }

  function applyBgToAll(bg: BgChoice) {
    setItems((prev) => prev.map((i) => (i.status === "done" ? { ...i, bg } : i)));
  }

  async function downloadOne(item: Item) {
    if (!item.resultBlob || downloadingId) return;
    setDownloadingId(item.id);
    try {
      const bg = item.bg ?? TRANSPARENT;
      const blob = await composeResult(item.resultBlob, bg, exportSettings);
      const url = URL.createObjectURL(blob);
      saveBlob(url, outputName(baseName(item.name), bg, exportSettings));
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch {
      setNotice("Could not make the download. Please try again.");
    } finally {
      setDownloadingId(null);
    }
  }

  function updateItem(id: string, patch: Partial<Item>) {
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  }

  function removeItem(id: string) {
    const it = itemsRef.current.find((i) => i.id === id);
    if (!it || it.status === "processing") return;
    URL.revokeObjectURL(it.originalUrl);
    if (it.resultUrl) URL.revokeObjectURL(it.resultUrl);
    setItems((prev) => prev.filter((i) => i.id !== id));
  }

  async function startRemoving() {
    if (running) return;
    const key = settingsKey;
    const currentMode = mode;
    const queue = itemsRef.current.filter(
      (i) => i.status !== "processing" && (i.status !== "done" || i.doneKey !== key)
    );
    if (queue.length === 0) return;

    cancelRef.current = false;
    smartOffRef.current = false;
    const myRun = ++runRef.current; // an older run (before Clear) stops when a new one starts
    setRunning(true);
    setNotice("");

    try {
      for (const item of queue) {
        if (cancelRef.current || myRun !== runRef.current) break;
        updateItem(item.id, { status: "processing", error: undefined });

        let used: Used = currentMode === "photo" ? "photo" : "graphics";
        let bgc: Rgb = [255, 255, 255];
        let innerNow = inner;
        let aiNote: string | undefined;
        // Auto (free): decide on this computer
        const autoDecide = async () => {
          try {
            const found = await looksLikeGraphics(item.file);
            used = found ? "graphics" : "photo";
            if (found) bgc = found;
          } catch {
            used = "photo";
          }
        };
        if (currentMode === "auto") await autoDecide();
        if (currentMode === "graphics") {
          try {
            bgc = (await detectBorderColor(item.file)) ?? bgc;
          } catch {
            /* keep white */
          }
        }
        if (currentMode === "smart") {
          // Smart: AI looks at a small preview and chooses the method and settings
          const plan = await smartPlan(item.file);
          if (plan.ok) {
            used = plan.method;
            if (plan.bgc) bgc = plan.bgc;
            if (plan.inner !== null) innerNow = plan.inner;
            aiNote = plan.note;
          } else {
            await autoDecide();
            aiNote = `Auto used: ${plan.message}`;
            if (plan.stop) smartOffRef.current = true;
          }
        }

        if (used === "photo" && !modelReadyRef.current && !proLoaded()) setModelLoading(true);
        try {
          let blob: Blob;
          let engine: Engine | undefined;
          if (used === "graphics") {
            blob = await removeWhite(item.file, tol, innerNow, bgc);
          } else {
            // Pro AI on the graphics card when this browser can; otherwise the standard AI.
            // Either way the edges are cleaned (no halo from the old background).
            const res = await photoCutout(
              item.file,
              async () => {
                const lib = await import("@imgly/background-removal");
                return lib.removeBackground(item.file, { output: { format: "image/png" } });
              },
              (share) => setModelProgress(Math.round(share * 100))
            );
            modelReadyRef.current = true;
            setModelProgress(null);
            engine = res.engine;
            blob = res.cleaned ? res.blob : await cleanAlpha(res.blob);
          }
          setModelLoading(false);
          if (item.resultUrl) URL.revokeObjectURL(item.resultUrl);
          updateItem(item.id, {
            status: "done",
            usedMode: used,
            engine,
            aiNote,
            resultBlob: blob,
            resultUrl: URL.createObjectURL(blob),
            doneKey: key,
            refined: false,
            // Amazon needs white: images finished after picking that preset get white too
            ...(presetId === "amazon" && !item.bg ? { bg: { kind: "white" } as BgChoice } : {}),
          });
        } catch (err) {
          setModelLoading(false);
          setModelProgress(null);
          let message = err instanceof Error ? err.message : "Could not process this image.";
          if (used === "photo" && !modelReadyRef.current) {
            message = "Model download failed. Check your internet, VPN or ad-block, then try again.";
            setNotice(message);
            updateItem(item.id, { status: "failed", error: message });
            break;
          }
          updateItem(item.id, { status: "failed", error: message });
        }
        await new Promise((r) => setTimeout(r, 30));
      }
    } finally {
      if (myRun === runRef.current) {
        setRunning(false);
        setModelLoading(false);
      }
    }
  }

  async function downloadAll() {
    if (zipLock.current) return;
    const done = itemsRef.current.filter((i) => i.status === "done" && i.resultBlob);
    if (done.length === 0) return;
    zipLock.current = true;
    setZipping(true);
    setZipError("");
    setZipProgress(0);
    try {
      const JSZip = (await import("jszip")).default;
      const zip = new JSZip();
      const used = new Set<string>();
      for (const it of done) {
        const bg = it.bg ?? TRANSPARENT;
        const first = outputName(baseName(it.name), bg, exportSettings);
        let fname = first;
        let k = 2;
        while (used.has(fname.toLowerCase())) fname = first.replace(/\.(png|jpg)$/, `-${k++}.$1`);
        used.add(fname.toLowerCase());
        zip.file(fname, await composeResult(it.resultBlob as Blob, bg, exportSettings));
      }
      if (Object.keys(zip.files).length !== done.length) {
        throw new Error("ZIP file count does not match.");
      }
      const blob = await zip.generateAsync(
        { type: "blob", compression: "STORE" },
        (meta) => setZipProgress(Math.round(meta.percent))
      );
      const url = URL.createObjectURL(blob);
      saveBlob(url, "orbinexa-background-removed.zip");
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch {
      setZipError("Could not make the ZIP file. Please click the button to try again.");
    } finally {
      zipLock.current = false;
      setZipping(false);
    }
  }

  function clearAll() {
    cancelRef.current = true;
    runRef.current++;
    itemsRef.current.forEach((i) => {
      URL.revokeObjectURL(i.originalUrl);
      if (i.resultUrl) URL.revokeObjectURL(i.resultUrl);
    });
    pictureUrls.current.forEach((u) => URL.revokeObjectURL(u));
    pictureUrls.current.clear();
    setItems([]);
    setSelectedId(null);
    setAutoStart(false);
    setNotice("");
    setZipError("");
    setRunning(false);
    setModelLoading(false);
  }

  const total = items.length;
  const doneCount = items.filter((i) => i.status === "done").length;
  const failedCount = items.filter((i) => i.status === "failed").length;
  const finished = doneCount + failedCount;
  const percent = total ? Math.round((finished / total) * 100) : 0;
  const outdated = items.filter((i) => i.status === "done" && i.doneKey !== settingsKey).length;
  const selected =
    items.find((i) => i.id === selectedId) ?? items.find((i) => i.status === "done") ?? items[0] ?? null;

  const pill = (active: boolean) =>
    `rounded-full px-4 py-2 text-sm font-semibold transition-colors ${
      active ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"
    }`;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">Background Remover</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Clean cut-outs for photos, icons and logos. Free in your browser, or let AI choose the best method.
        </p>
      </div>

      <div className="rounded-2xl border border-border bg-card px-5 py-4 space-y-3">
        <div className="flex flex-wrap gap-2">
          <button type="button" className={pill(mode === "auto")} onClick={() => setMode("auto")}>
            Auto
          </button>
          <button
            type="button"
            className={`${pill(mode === "smart")} inline-flex items-center gap-1.5`}
            onClick={() => setMode("smart")}
          >
            <Sparkles className="h-4 w-4" />
            Smart (AI)
            <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${mode === "smart" ? "bg-white/20" : "bg-primary/10 text-primary"}`}>
              {CREDIT_COSTS.bgSmart} credit
            </span>
          </button>
          <button type="button" className={pill(mode === "graphics")} onClick={() => setMode("graphics")}>
            Graphics (plain background)
          </button>
          <button type="button" className={pill(mode === "photo")} onClick={() => setMode("photo")}>
            Photo
          </button>
        </div>
        <p className="text-xs text-muted-foreground">
          {mode === "auto" &&
            "Free. Checks every image on your computer: icons, logos and illustrations on a plain background use the exact method; photos use the photo model."}
          {mode === "smart" &&
            `AI first studies each image (what it is, the background, and whether white inside the shapes is a hole or part of the design), then picks the best method and settings. ${CREDIT_COSTS.bgSmart} credit per image, returned if the AI check fails. A small preview is sent to the AI; the full image stays on your computer.`}
          {mode === "graphics" &&
            "Best for icons, logos and illustrations on one plain background color (white or any color). Instant, and the colors stay exactly the same."}
          {mode === "photo" &&
            "Best for photos of people, products and animals. Uses the Pro AI when your computer supports it, and cleans every edge so no old background color is left. The first time it downloads the model, which can take a minute."}
        </p>
        {mode !== "photo" && (
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-xs font-medium text-foreground" htmlFor="tol">
              Background tolerance: {tol}
            </label>
            <input
              id="tol"
              type="range"
              min={4}
              max={40}
              value={tol}
              onChange={(e) => setTol(Number(e.target.value))}
              style={{ accentColor: "hsl(21 90% 44%)" }}
            />
            <label className="flex items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={inner}
                onChange={(e) => setInner(e.target.checked)}
                style={{ accentColor: "hsl(21 90% 44%)" }}
              />
              Also remove background color inside shapes (untick to keep white parts)
              {mode === "smart" && <span className="text-muted-foreground">· Smart mode decides this per image</span>}
            </label>
          </div>
        )}
      </div>

      <label
        className="dropzone-static flex flex-col items-center justify-center text-center rounded-2xl border-2 border-dashed border-border bg-card px-6 py-12 cursor-pointer"
        style={dragging ? { borderColor: "hsl(21 90% 44%)" } : undefined}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          addFiles(e.dataTransfer.files);
        }}
      >
        <input
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <Upload className="h-8 w-8 text-primary mb-3" />
        <p className="text-sm font-medium text-foreground">
          Drag &amp; drop images, or <span className="underline underline-offset-4">browse</span>
        </p>
        <p className="text-[11px] text-muted-foreground mt-1">
          JPG, PNG, WEBP. Up to {MAX_FILES} images per session.
        </p>
        <p className="text-[11px] text-muted-foreground mt-1">
          {mode === "smart"
            ? "Only a small preview goes to the AI check. Your full images stay on your computer."
            : "Your images stay on your computer. Nothing is uploaded."}
        </p>
      </label>

      <div className="flex flex-wrap items-center gap-3">
        <p className="text-xs text-muted-foreground">No photo? Try one:</p>
        {SAMPLES.map((s) => (
          <button
            key={s.file}
            type="button"
            onClick={() => addSample(s.file)}
            disabled={!!sampleLoading}
            className="group relative h-14 w-14 overflow-hidden rounded-xl border border-border hover:border-primary disabled:opacity-60"
            title={`Try the ${s.label.toLowerCase()} sample`}
            aria-label={`Try the ${s.label.toLowerCase()} sample`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/samples/bg-remover/${s.file}`} alt="" className="h-full w-full object-cover" />
            {sampleLoading === s.file && (
              <span className="absolute inset-0 flex items-center justify-center bg-black/40">
                <Loader2 className="h-4 w-4 animate-spin text-white" />
              </span>
            )}
          </button>
        ))}
      </div>

      {notice && (
        <div className="rounded-xl border border-border bg-card px-4 py-3 text-sm text-foreground">
          {notice}
        </div>
      )}

      {total > 0 && (
        <div className="rounded-2xl border border-border bg-card px-5 py-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-foreground">
              {finished} of {total} finished · {doneCount} done · {failedCount} failed
            </p>
            <div className="flex flex-wrap gap-2">
              {running ? (
                <button
                  type="button"
                  onClick={() => {
                    cancelRef.current = true;
                  }}
                  className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
                >
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  onClick={startRemoving}
                  className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
                >
                  Remove backgrounds
                </button>
              )}
              <button
                type="button"
                onClick={downloadAll}
                disabled={doneCount === 0 || zipping}
                className="inline-flex items-center gap-2 rounded-xl border border-primary px-4 py-2 text-sm font-medium text-primary disabled:opacity-50"
              >
                {zipping ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                {zipping ? `Preparing ZIP ${zipProgress}%` : `Download all as ZIP (${doneCount})`}
              </button>
              <button
                type="button"
                onClick={clearAll}
                className="inline-flex items-center gap-2 rounded-xl border border-border px-4 py-2 text-sm font-medium text-foreground"
              >
                <Trash2 className="h-4 w-4" />
                Clear
              </button>
            </div>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${percent}%` }} />
          </div>
          {modelLoading && (
            <p className="text-xs text-muted-foreground">
              {modelProgress !== null
                ? `Downloading the Pro AI model (about 95 MB, only the first time): ${modelProgress}%`
                : "Downloading the AI model, this can take a minute."}
            </p>
          )}
          {outdated > 0 && !running && (
            <p className="text-xs text-muted-foreground">
              {outdated} image(s) were made with other settings. Click Remove backgrounds to redo them.
            </p>
          )}
          {failedCount > 0 && !running && (
            <p className="text-xs text-muted-foreground">
              To retry failed images, click Remove backgrounds again. Finished images are kept.
            </p>
          )}
          {zipError && <p className="text-xs text-red-600">{zipError}</p>}
        </div>
      )}

      {total > 0 && (
        <BatchSettings
          settings={exportSettings}
          presetId={presetId}
          onChange={(s, id) => {
            setExportSettings(s);
            setPresetId(id);
          }}
          onWhiteForAll={() => applyBgToAll({ kind: "white" })}
          previewCutout={selected?.status === "done" ? selected.resultBlob : undefined}
          previewBg={selected?.bg ?? TRANSPARENT}
        />
      )}

      {selected && (
        <BgEditor
          exportText={exportNote(exportSettings)}
          name={selected.name}
          originalUrl={selected.originalUrl}
          resultUrl={selected.status === "done" ? selected.resultUrl : undefined}
          processing={selected.status === "processing"}
          error={selected.status === "failed" ? selected.error || "Could not remove the background." : undefined}
          bg={selected.bg ?? TRANSPARENT}
          canApplyToAll={doneCount > 1}
          downloading={downloadingId === selected.id}
          onBgChange={(bg) => setBg(selected.id, bg)}
          onPicture={(f) => setPicture(selected.id, f)}
          onApplyToAll={() => applyBgToAll(selected.bg ?? TRANSPARENT)}
          onDownload={() => downloadOne(selected)}
          onRefined={(blob) => saveRefined(selected.id, blob)}
        />
      )}

      {total > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => (
            <div
              key={item.id}
              className={`relative rounded-2xl border bg-card p-3 space-y-3 ${
                selected?.id === item.id ? "border-primary ring-2 ring-primary/30" : "border-border"
              }`}
            >
              <button
                type="button"
                onClick={() => removeItem(item.id)}
                disabled={item.status === "processing"}
                className="absolute right-2 top-2 z-10 rounded-full bg-card/90 p-1 text-muted-foreground hover:text-foreground disabled:opacity-40"
                aria-label="Remove this image"
              >
                <X className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedId(item.id);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                className="grid w-full grid-cols-2 gap-2 text-left"
                aria-label={`Open ${item.name} in the editor`}
              >
                <div className="overflow-hidden rounded-xl bg-muted aspect-square flex items-center justify-center">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={item.originalUrl} alt={item.name} className="max-h-full max-w-full object-contain" />
                </div>
                <div
                  className="overflow-hidden rounded-xl aspect-square flex items-center justify-center bg-muted"
                  style={item.resultUrl ? undefined : checkerStyle}
                >
                  {item.resultUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={item.resultUrl}
                      alt={`${item.name} without background`}
                      className="max-h-full max-w-full object-contain"
                      style={bgPreviewStyle(item.bg ?? TRANSPARENT)}
                    />
                  ) : item.status === "processing" ? (
                    <Loader2 className="h-6 w-6 animate-spin text-primary" />
                  ) : null}
                </div>
              </button>
              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-xs text-foreground" title={item.name}>
                  {item.name}
                </p>
                <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                  {item.status === "waiting" && (
                    <>
                      <Clock className="h-3.5 w-3.5" /> Waiting
                    </>
                  )}
                  {item.status === "processing" && (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" /> Processing
                    </>
                  )}
                  {item.status === "done" && (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5 text-green-600" /> Done
                      {item.usedMode ? ` · ${item.usedMode === "graphics" ? "Graphics" : item.engine === "pro" ? "Photo · Pro AI" : "Photo"}` : ""}
                      {item.refined ? " · Refined" : ""}
                    </>
                  )}
                  {item.status === "failed" && (
                    <>
                      <AlertCircle className="h-3.5 w-3.5 text-red-600" /> Failed
                    </>
                  )}
                </span>
              </div>
              {item.aiNote && item.status === "done" && (
                <p className="flex items-start gap-1 text-[11px] text-muted-foreground">
                  <Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-primary" />
                  <span>{item.aiNote}</span>
                </p>
              )}
              {item.error && <p className="text-[11px] text-red-600">{item.error}</p>}
              {item.status === "done" && item.resultUrl && (
                <button
                  type="button"
                  onClick={() => downloadOne(item)}
                  disabled={downloadingId !== null}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
                >
                  {downloadingId === item.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                  Download {exportSettings.format.toUpperCase()}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}