import { describe, expect, it } from 'vitest';
import {
  SOFT_FOCUS_LIMIT,
  fileTypeWarnings,
  imageWarnings,
  laplacianVariance,
  svgWarnings,
  videoWarnings,
} from '@/lib/generator/technical-check';
import { buildPreExportReport } from '@/lib/compliance/report';
import type { GeneratorItemState } from '@/lib/generator/queue';

describe('Focus measure', () => {
  it('a flat area has no edges, a checkerboard has strong edges', () => {
    const w = 32;
    const flat = new Array(w * w).fill(120);
    const checker = Array.from({ length: w * w }, (_, i) => (((i % w) + Math.floor(i / w)) % 2 ? 255 : 0));
    expect(laplacianVariance(flat, w, w)).toBe(0);
    expect(laplacianVariance(checker, w, w)).toBeGreaterThan(10000);
  });

  it('warns about soft focus only below the limit', () => {
    expect(imageWarnings({ sharpness: SOFT_FOCUS_LIMIT - 1, meanBrightness: 120, darkShare: 0 })[0]).toMatch(/out of focus/);
    expect(imageWarnings({ sharpness: 385, meanBrightness: 120, darkShare: 0 })).toEqual([]);
  });

  it('warns about a very dark image only when most of it is near black', () => {
    expect(imageWarnings({ sharpness: 500, meanBrightness: 20, darkShare: 0.7 })[0]).toMatch(/Very dark/);
    expect(imageWarnings({ sharpness: 500, meanBrightness: 20, darkShare: 0.2 })).toEqual([]);
  });
});

describe('File types Adobe accepts', () => {
  it('photos must be JPG', () => {
    expect(fileTypeWarnings('a.png', {})[0]).toMatch(/JPG only/);
    expect(fileTypeWarnings('a.webp', {})).toHaveLength(1);
    expect(fileTypeWarnings('a.jpg', {})).toEqual([]);
    expect(fileTypeWarnings('a.JPEG', {})).toEqual([]);
  });
  it('videos must be MP4 or MOV, vectors are not checked here', () => {
    expect(fileTypeWarnings('clip.webm', { isVideo: true })[0]).toMatch(/MOV or MP4/);
    expect(fileTypeWarnings('clip.mov', { isVideo: true })).toEqual([]);
    expect(fileTypeWarnings('icon.svg', { isVector: true })).toEqual([]);
  });
});

describe('Video size and length', () => {
  it('needs at least HD for horizontal, 1080x1920 for vertical, 1080x1080 for square', () => {
    expect(videoWarnings(1920, 1080, 10)).toEqual([]);
    expect(videoWarnings(1280, 720, 10)[0]).toMatch(/below Adobe's minimum/);
    expect(videoWarnings(1080, 1920, 10)).toEqual([]);
    expect(videoWarnings(720, 1280, 10)[0]).toMatch(/1080x1920/);
    expect(videoWarnings(1080, 1080, 10)).toEqual([]);
  });
  it('vertical clips must be 5 to 60 seconds', () => {
    expect(videoWarnings(1080, 1920, 3)[0]).toMatch(/5 to 60 seconds/);
    expect(videoWarnings(1080, 1920, 90)).toHaveLength(1);
    expect(videoWarnings(1920, 1080, 90)).toEqual([]);
  });
});

describe('SVG vectors', () => {
  it('flags embedded images, live text and missing shapes', () => {
    expect(svgWarnings('<svg><path d="M0 0L1 1"/></svg>')).toEqual([]);
    const bad = svgWarnings('<svg><image href="x.png"/><text>Hi</text></svg>');
    expect(bad.some((w) => /embedded raster image/.test(w))).toBe(true);
    expect(bad.some((w) => /live text/.test(w))).toBe(true);
    expect(bad.some((w) => /No vector shapes/.test(w))).toBe(true);
    expect(svgWarnings('<svg><textPath/><path d="M0 0"/></svg>')).toEqual([]);
  });
});

describe('Export report: file checks and earlier titles', () => {
  const item = (over: Partial<GeneratorItemState>): GeneratorItemState =>
    ({
      id: 'a',
      status: 'done',
      title: 'Golden retriever puppy on a wooden floor',
      description: '',
      keywords: ['dog'],
      prompt: '',
      retryCount: 0,
      fileData: { originalName: 'new.jpg', originalSize: 400_000, width: 2400, height: 1800 },
      ...over,
    }) as unknown as GeneratorItemState;

  it('lists measured file warnings', () => {
    const r = buildPreExportReport([item({ techCheck: { warnings: ['Very dark image'] } })], 'exclude');
    expect(r.technicalIssues).toEqual([{ itemId: 'a', filename: 'new.jpg', warnings: ['Very dark image'] }]);
    expect(r.warningItemsCount).toBe(1);
  });

  it('warns when a title is nearly the same as one exported before, but not for the same file', () => {
    const past = [{ filename: 'old.jpg', title: 'Golden retriever puppy on a wooden floor' }];
    expect(buildPreExportReport([item({})], 'exclude', past).pastTitleIssues).toHaveLength(1);
    expect(buildPreExportReport([item({})], 'exclude', [{ filename: 'new.jpg', title: past[0].title }]).pastTitleIssues).toHaveLength(0);
    expect(buildPreExportReport([item({})], 'exclude', [{ filename: 'old.jpg', title: 'Mountain lake at sunrise' }]).pastTitleIssues).toHaveLength(0);
  });
});
