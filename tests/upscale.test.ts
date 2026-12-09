import { describe, expect, it } from 'vitest';
import { outputSize, scaleAllowed, stockNote, suggestedScale, upscaledName } from '@/lib/upscale/sizes';

describe('upscale sizes', () => {
  it('multiplies both sides', () => {
    expect(outputSize(1080, 1440, 2)).toEqual({ w: 2160, h: 2880, mp: 6.2208 });
  });

  it('blocks sizes over the memory limit', () => {
    expect(scaleAllowed(1080, 1440, 4)).toBe(true); // 24.9 MP
    expect(scaleAllowed(1080, 1440, 8)).toBe(false); // 99.5 MP
  });

  it('suggests the smallest scale that reaches 4 MP', () => {
    expect(suggestedScale(1080, 1440)).toBe(2);
    expect(suggestedScale(500, 500)).toBe(4); // 2x = 1 MP, 4x = 4 MP exactly
    expect(suggestedScale(400, 300)).toBe(8);
    expect(suggestedScale(6000, 6000)).toBe(2); // nothing allowed: falls back to 2
  });

  it('explains stock limits', () => {
    expect(stockNote(3.9).ok).toBe(false);
    expect(stockNote(6.2).ok).toBe(true);
    expect(stockNote(120).ok).toBe(false);
  });

  it('names files', () => {
    expect(upscaledName('photo.jpeg', 4, 'jpg')).toBe('photo_4x.jpg');
    expect(upscaledName('logo', 2, 'png')).toBe('logo_2x.png');
  });
});
