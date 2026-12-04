import { describe, expect, it } from 'vitest';
import { compareFingerprints, isRenamedCopy } from '@/lib/similarity/compare';
import { buildPreExportReport } from '@/lib/compliance/report';
import type { ImageFingerprint } from '@/types/similarity';
import type { GeneratorItemState } from '@/lib/generator/queue';

// A simple synthetic fingerprint: a picture is described by a seed number
function fp(seed: number): ImageFingerprint {
  const bits = (s: number) => Array.from({ length: 64 }, (_, i) => ((i * 7 + s * 13) % 5 < 2 ? '1' : '0')).join('');
  const thumb = Array.from({ length: 1024 }, (_, i) => (i * (seed + 3) * 37) % 256);
  return {
    pHash: bits(seed),
    pHashMirror: bits(seed + 1),
    dHash: bits(seed + 2),
    dHashMirror: bits(seed + 3),
    regionHashes: Array.from({ length: 9 }, (_, k) => bits(seed + k)),
    colorHistogram: Array.from({ length: 64 }, (_, i) => ((i + seed) % 8) / 8),
    thumbnail32: thumb,
    quality: { sharpness: 1, exposure: 1, noise: 1, resolution: 1, fileSize: 1, total: 1 },
  } as unknown as ImageFingerprint;
}

describe('Renamed copies of exported images', () => {
  it('the same picture counts as a renamed copy', () => {
    const score = compareFingerprints(fp(1), fp(1), 'balanced', 'lib-1', 'river-valley.jpg', true);
    expect(score.pHashSim).toBe(1);
    expect(isRenamedCopy(score)).toBe(true);
  });

  it('a different picture does not', () => {
    const score = compareFingerprints(fp(1), fp(2), 'balanced', 'lib-1', 'dog-puppy.jpg', true);
    expect(isRenamedCopy(score)).toBe(false);
  });

  it('needs a near-perfect match, not just "similar"', () => {
    expect(isRenamedCopy({ totalSimilarity: 0.85, pHashSim: 1 })).toBe(false);
    expect(isRenamedCopy({ totalSimilarity: 0.95, pHashSim: 0.8 })).toBe(false);
    expect(isRenamedCopy({ totalSimilarity: 0.95, pHashSim: 0.95 })).toBe(true);
  });

  it('shows up in the export report as a warning, and the file can still be exported', () => {
    const item = {
      id: 'a',
      status: 'done',
      title: 'Fjord view',
      description: '',
      keywords: ['fjord'],
      prompt: '',
      retryCount: 0,
      fileData: { originalName: 'fjord-cliff.jpg', originalSize: 400_000, width: 2400, height: 1800 },
      exportedLookalike: { filename: 'river-valley.jpg', exportedAt: 'Dec 5, 2026', similarity: 0.99 },
    } as unknown as GeneratorItemState;
    const report = buildPreExportReport([item], 'exclude');
    expect(report.renamedExportIssues).toEqual([
      { itemId: 'a', filename: 'fjord-cliff.jpg', exportedAs: 'river-valley.jpg', exportedAt: 'Dec 5, 2026' },
    ]);
    expect(report.warningItemsCount).toBe(1);
    expect(report.readyItems).toBe(1);
  });
});

describe('Best file in a group of duplicates (Adobe Stock)', () => {
  it('only JPG photos, vectors and MP4/MOV videos count as accepted', async () => {
    const { adobeAcceptsFile } = await import('@/lib/similarity/pipeline');
    const f = (name: string, extra: Record<string, boolean> = {}) => ({ fileData: { originalName: name, ...extra } });
    expect(adobeAcceptsFile(f('a.jpg'))).toBe(true);
    expect(adobeAcceptsFile(f('a.JPEG'))).toBe(true);
    expect(adobeAcceptsFile(f('a.png'))).toBe(false);
    expect(adobeAcceptsFile(f('a.webp'))).toBe(false);
    expect(adobeAcceptsFile(f('icon.svg', { isVector: true }))).toBe(true);
    expect(adobeAcceptsFile(f('clip.mov', { isVideo: true }))).toBe(true);
    expect(adobeAcceptsFile(f('clip.webm', { isVideo: true }))).toBe(false);
  });
});
