// Technical checks that can really be measured in the browser, before a file is submitted.
// Rules from Adobe's official contributor pages (checked December 2026):
// - Photos and illustrations: JPEG only (vectors: AI, EPS or SVG). Minimum 4 MP is checked elsewhere.
// - Videos: MOV or MP4 (H.264), at least HD: 1920x1080, vertical 1080x1920, square 1080x1080.
//   Vertical clips 5 to 60 seconds.
// Anything we cannot measure (codec, flicker, hands and faces) is never claimed as checked.

export interface TechnicalCheck {
  warnings: string[];
  // measured values, kept for display and tuning
  sharpness?: number; // variance of the Laplacian at 100% size (best of 5 areas)
  meanBrightness?: number; // 0-255
  durationSeconds?: number;
}

const JPEG = /\.(jpe?g)$/i;
const RASTER_NOT_JPEG = /\.(png|webp|gif)$/i;
const VIDEO_OK = /\.(mp4|mov)$/i;

// Sharpness below this (at 100% size, in the sharpest of 5 areas) means the whole picture is soft.
// Measured December 2026 on real photos at 3000x2000: sharp photos 385 to 7152, the same photos with a
// 2-pixel blur 3 to 27, flat illustrations with clean edges about 92. Smooth gradient backgrounds also score
// low (about 3), so the warning says "unless it is meant to be smooth".
export const SOFT_FOCUS_LIMIT = 40;

// Variance of the Laplacian of a grayscale picture: high = crisp edges, low = blur
export function laplacianVariance(gray: ArrayLike<number>, width: number, height: number): number {
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const lap = gray[i - width] + gray[i + width] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
      sum += lap;
      sumSq += lap * lap;
      n++;
    }
  }
  if (n === 0) return 0;
  const mean = sum / n;
  return Math.max(0, sumSq / n - mean * mean);
}

// Warnings from measured numbers (pure, so it can be tested)
export function imageWarnings(m: { sharpness: number; meanBrightness: number; darkShare: number }): string[] {
  const out: string[] = [];
  if (m.sharpness < SOFT_FOCUS_LIMIT) {
    out.push('Looks soft or out of focus at 100% size. Adobe rejects blurry images: check the focus at full size (fine if it is meant to be smooth, like a gradient background).');
  }
  if (m.meanBrightness < 35 && m.darkShare > 0.5) {
    out.push('Very dark image: much of it is almost black. Check the exposure, unless the dark look is on purpose.');
  }
  return out;
}

export function fileTypeWarnings(name: string, kind: { isVideo?: boolean; isVector?: boolean }): string[] {
  if (kind.isVector) return [];
  if (kind.isVideo) {
    return VIDEO_OK.test(name) ? [] : ['Adobe Stock accepts videos as MOV or MP4 (H.264). Convert this file before you upload it.'];
  }
  if (RASTER_NOT_JPEG.test(name) && !JPEG.test(name)) {
    return [
      'Adobe Stock accepts photos and illustrations as JPG only. Save it as .jpg (same name) before uploading, and use that name in the CSV.',
    ];
  }
  return [];
}

export function videoWarnings(width: number, height: number, durationSeconds: number): string[] {
  const out: string[] = [];
  if (width > 0 && height > 0) {
    const vertical = height > width;
    const square = Math.abs(width - height) <= 4;
    const ok = square ? width >= 1080 : vertical ? width >= 1080 && height >= 1920 : width >= 1920;
    if (!ok) {
      out.push(
        `Resolution ${width}x${height} is below Adobe's minimum (${square ? '1080x1080' : vertical ? '1080x1920' : 'HD 1920x1080'}). Upload the original size.`
      );
    }
    if (vertical && durationSeconds > 0 && (durationSeconds < 5 || durationSeconds > 60)) {
      out.push(`Vertical clips must be 5 to 60 seconds long (this one is ${Math.round(durationSeconds)} s).`);
    }
  }
  return out;
}

// SVG vector checks read straight from the file text
export function svgWarnings(svgText: string): string[] {
  const out: string[] = [];
  const images = (svgText.match(/<image\b/gi) || []).length;
  const texts = (svgText.match(/<text\b/gi) || []).length;
  if (images > 0) {
    out.push(`Contains ${images} embedded raster image(s) (photo or pixel graphic). A vector should be made of shapes only.`);
  }
  if (texts > 0) {
    out.push('Contains live text that needs fonts. Convert the text to outlines (shapes) before you upload.');
  }
  if (!/<(path|rect|circle|ellipse|polygon|polyline|line)\b/i.test(svgText)) {
    out.push('No vector shapes found in this SVG. Check that the file exported correctly.');
  }
  return out;
}

// --- Browser measuring (not run in tests) ---

async function measureImage(file: File): Promise<{ sharpness: number; meanBrightness: number; darkShare: number }> {
  const bmp = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('no canvas');

    // Sharpness at 100% size: 5 areas of up to 512x512 (centre and four around it); the subject is in one of them
    const size = Math.min(512, bmp.width, bmp.height);
    canvas.width = size;
    canvas.height = size;
    const spots: [number, number][] = [
      [0.5, 0.5],
      [0.3, 0.3],
      [0.7, 0.3],
      [0.3, 0.7],
      [0.7, 0.7],
    ];
    let best = 0;
    const gray = new Float32Array(size * size);
    for (const [fx, fy] of spots) {
      const sx = Math.max(0, Math.min(bmp.width - size, Math.round(bmp.width * fx - size / 2)));
      const sy = Math.max(0, Math.min(bmp.height - size, Math.round(bmp.height * fy - size / 2)));
      ctx.drawImage(bmp, sx, sy, size, size, 0, 0, size, size);
      const d = ctx.getImageData(0, 0, size, size).data;
      for (let i = 0; i < size * size; i++) gray[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
      best = Math.max(best, laplacianVariance(gray, size, size));
    }

    // Brightness on a small copy of the whole picture
    const w = 256;
    const h = Math.max(1, Math.round((bmp.height / bmp.width) * 256));
    canvas.width = w;
    canvas.height = h;
    ctx.drawImage(bmp, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    let total = 0;
    let dark = 0;
    let counted = 0;
    for (let i = 0; i < w * h; i++) {
      if (d[i * 4 + 3] < 128) continue; // ignore transparent pixels
      const g = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
      total += g;
      if (g < 25) dark++;
      counted++;
    }
    return {
      sharpness: Math.round(best * 10) / 10,
      meanBrightness: counted ? Math.round(total / counted) : 128,
      darkShare: counted ? dark / counted : 0,
    };
  } finally {
    bmp.close();
  }
}

function measureVideo(file: File): Promise<{ width: number; height: number; duration: number }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    const done = (r: { width: number; height: number; duration: number }) => {
      URL.revokeObjectURL(url);
      resolve(r);
    };
    v.preload = 'metadata';
    v.muted = true;
    v.onloadedmetadata = () => done({ width: v.videoWidth, height: v.videoHeight, duration: Number.isFinite(v.duration) ? v.duration : 0 });
    v.onerror = () => done({ width: 0, height: 0, duration: 0 });
    setTimeout(() => done({ width: 0, height: 0, duration: 0 }), 10000);
    v.src = url;
  });
}

// Runs the checks that fit this file. Never throws: a check that cannot run simply adds nothing.
export async function runTechnicalCheck(
  file: File | undefined,
  name: string,
  kind: { isVideo?: boolean; isVector?: boolean }
): Promise<TechnicalCheck> {
  const result: TechnicalCheck = { warnings: fileTypeWarnings(name, kind) };
  if (!file || typeof document === 'undefined') return result;
  try {
    if (kind.isVector && /\.svg$/i.test(name)) {
      result.warnings.push(...svgWarnings(await file.text()));
    } else if (kind.isVideo) {
      const m = await measureVideo(file);
      result.durationSeconds = m.duration ? Math.round(m.duration * 10) / 10 : undefined;
      result.warnings.push(...videoWarnings(m.width, m.height, m.duration));
    } else if (!kind.isVector && file.type.startsWith('image/') && file.type !== 'image/svg+xml') {
      const m = await measureImage(file);
      result.sharpness = m.sharpness;
      result.meanBrightness = m.meanBrightness;
      result.warnings.push(...imageWarnings(m));
    }
  } catch {
    // the file could not be decoded here: no warning rather than a wrong one
  }
  return result;
}
