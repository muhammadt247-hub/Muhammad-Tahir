import { describe, expect, it } from 'vitest';
import { buildPreExportReport } from '@/lib/compliance/report';
import type { GeneratorItemState } from '@/lib/generator/queue';

const make = (i: number, keywords: string[], title = 'Title number ' + i): GeneratorItemState =>
  ({
    id: 'id' + i,
    status: 'done',
    title,
    description: '',
    keywords,
    prompt: '',
    retryCount: 0,
    fileData: { originalName: `f${i}.jpg`, originalSize: 400_000, width: 2400, height: 1800 },
  }) as unknown as GeneratorItemState;

describe('Pre-export report warnings', () => {
  it('does not warn about shared keywords in a small batch (3 files, 2 dogs)', () => {
    const report = buildPreExportReport(
      [make(1, ['dog', 'pet', 'cute', 'puppy']), make(2, ['dog', 'pet', 'cute', 'pug']), make(3, ['fjord', 'norway'])],
      'exclude'
    );
    expect(report.varietyIssues.overusedKeywords).toHaveLength(0);
    expect(report.warningItemsCount).toBe(0);
  });

  it('in a big batch, many shared keywords count as one warning, not one per keyword', () => {
    const items = Array.from({ length: 12 }, (_, i) => make(i, ['dog', 'pet', 'cute', 'animal', 'unique' + i]));
    const report = buildPreExportReport(items, 'exclude');
    expect(report.varietyIssues.overusedKeywords.map((k) => k.keyword).sort()).toEqual(['animal', 'cute', 'dog', 'pet']);
    // the 12 titles all start with "Title", which is its own warning
    expect(report.warningItemsCount).toBe(2);
  });
});
