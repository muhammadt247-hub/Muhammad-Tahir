// Size rules for Upscale Studio (no browser code here, so it can be tested)

export type Scale = 2 | 4 | 8;
export const SCALES: Scale[] = [2, 4, 8];

// Biggest picture we make in the browser. Bigger ones run out of memory on normal computers.
export const MAX_OUTPUT_MP = 64;
// Adobe Stock and Shutterstock ask for at least 4 megapixels.
export const STOCK_MIN_MP = 4;
// Adobe Stock accepts at most 100 megapixels.
export const STOCK_MAX_MP = 100;

export function megapixels(w: number, h: number): number {
  return (w * h) / 1_000_000;
}

export function outputSize(w: number, h: number, scale: Scale) {
  return { w: w * scale, h: h * scale, mp: megapixels(w * scale, h * scale) };
}

// Is this scale possible for this picture?
export function scaleAllowed(w: number, h: number, scale: Scale): boolean {
  return outputSize(w, h, scale).mp <= MAX_OUTPUT_MP;
}

// Smallest scale that reaches the stock minimum, or the biggest allowed one.
export function suggestedScale(w: number, h: number): Scale {
  const ok = SCALES.filter((s) => scaleAllowed(w, h, s));
  if (ok.length === 0) return 2;
  return ok.find((s) => outputSize(w, h, s).mp >= STOCK_MIN_MP) ?? ok[ok.length - 1];
}

// One short sentence about stock sites for the chosen size
export function stockNote(mp: number): { ok: boolean; text: string } {
  if (mp < STOCK_MIN_MP) {
    return { ok: false, text: `Below ${STOCK_MIN_MP} MP: Adobe Stock and Shutterstock will reject it. Choose a bigger scale.` };
  }
  if (mp > STOCK_MAX_MP) {
    return { ok: false, text: `Above ${STOCK_MAX_MP} MP: too big for Adobe Stock.` };
  }
  return { ok: true, text: 'Big enough for Adobe Stock and Shutterstock (4 MP or more).' };
}

export function formatMp(mp: number): string {
  return mp < 10 ? mp.toFixed(1) : Math.round(mp).toString();
}

// "photo.jpg" + 4 + "jpg" -> "photo_4x.jpg"
export function upscaledName(name: string, scale: Scale, ext: 'jpg' | 'png'): string {
  const base = name.replace(/\.[^.]+$/, '') || 'image';
  return `${base}_${scale}x.${ext}`;
}
