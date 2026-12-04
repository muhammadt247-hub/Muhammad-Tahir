import { describe, expect, it } from 'vitest';
import { postProcessMetadata, trimAtWordBoundary } from '@/lib/generator/post-process';
import { assetTypeOf } from '@/lib/generator/asset-type';

const base = { titleMaxLength: 70, platform: 'adobe-stock', keywordsMaxCount: 49 };

describe('Metadata clean-up after the AI answers', () => {
  it('never returns a title longer than the limit, and does not end on a small word', () => {
    const out = postProcessMetadata(
      { title: 'Golden retriever puppy playing with a red ball on fresh green grass in a sunny park in', keywords: ['dog'] },
      base
    );
    expect(out.title.length).toBeLessThanOrEqual(70);
    expect(out.title).not.toMatch(/\s(in|on|a|with)$/);
  });

  it('removes symbols and commas from titles', () => {
    const out = postProcessMetadata({ title: 'Coffee cup, saucer & beans: top view!', keywords: ['coffee'] }, base);
    expect(out.title).toBe('Coffee cup saucer beans top view');
  });

  it('keeps at most the keyword limit and removes repeated keywords', () => {
    const kws = ['Coffee', 'coffee', 'cup', 'cups', ...Array.from({ length: 80 }, (_, i) => 'term' + i)];
    const out = postProcessMetadata({ title: 'Coffee cup', keywords: kws }, base);
    expect(out.keywords.length).toBeLessThanOrEqual(49);
    expect(out.keywords.filter((k) => k.toLowerCase() === 'coffee')).toHaveLength(1);
  });

  it('removes "ai" keywords unless the image really shows an AI concept', () => {
    const plain = postProcessMetadata({ title: 'Mountain lake at sunrise', keywords: ['lake', 'ai', 'artificial intelligence'] }, base);
    expect(plain.keywords).toEqual(['lake']);
    const robot = postProcessMetadata(
      { title: 'Humanoid robot hand', keywords: ['robot', 'ai'], flags: { showsAiConcept: true } },
      base
    );
    expect(robot.keywords).toContain('ai');
  });

  it('applies banned title words and banned keywords from the settings', () => {
    const out = postProcessMetadata(
      { title: 'Beautiful sunset over calm sea', keywords: ['sunset', 'beautiful', 'sea'] },
      { ...base, isNegativeTitleWordsEnabled: true, negativeTitleWords: 'beautiful', isNegativeKeywordsEnabled: true, negativeKeywords: 'beautiful' }
    );
    expect(out.title.toLowerCase()).not.toContain('beautiful');
    expect(out.keywords).not.toContain('beautiful');
  });

  it('cuts at a word boundary', () => {
    expect(trimAtWordBoundary('one two three four', 9)).toBe('one two');
  });
});

describe('File type sent to the AI', () => {
  it('tells videos, vectors and images apart', () => {
    expect(assetTypeOf({ isVideo: true })).toBe('video');
    expect(assetTypeOf({ isVector: true })).toBe('vector');
    expect(assetTypeOf({})).toBe('image');
    expect(assetTypeOf(undefined)).toBe('image');
  });
});
