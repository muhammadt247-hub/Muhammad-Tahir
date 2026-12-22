import { describe, expect, it } from 'vitest';
import {
  ADOBE_MAX_ROWS,
  adobeCategory,
  checkMarketplaceExport,
  cleanKeywordsForExport,
  generateMarketplaceCsv,
  generateMarketplaceCsvFiles,
  generatePromptCsv,
  titleForPlatform,
  type GeneratorResultExportItem,
} from '@/lib/generator/csv';

const item = (over: Partial<GeneratorResultExportItem> = {}): GeneratorResultExportItem => ({
  originalName: 'photo1.jpg',
  title: 'Red apple on wooden table',
  keywords: ['apple', 'fruit', 'red'],
  status: 'done',
  ...over,
});

describe('Adobe Stock CSV', () => {
  it('writes the exact header, UTF-8 BOM and Windows line endings', () => {
    const csv = generateMarketplaceCsv([item()], 'adobe-stock');
    expect(csv.startsWith('\uFEFFFilename,Title,Keywords,Category\r\n')).toBe(true);
    expect(csv).toBe('\uFEFFFilename,Title,Keywords,Category\r\nphoto1.jpg,Red apple on wooden table,"apple,fruit,red",');
  });

  it('writes the Adobe category number, or leaves it empty when unknown or invalid', () => {
    const csv = generateMarketplaceCsv([item({ category: 12 }), item({ originalName: 'b.jpg', category: 99 })], 'adobe-stock');
    const rows = csv.split('\r\n');
    expect(rows[1].endsWith('"apple,fruit,red",12')).toBe(true);
    expect(rows[2].endsWith('"apple,fruit,red",')).toBe(true);
    expect([adobeCategory(1), adobeCategory(21), adobeCategory(0), adobeCategory(22), adobeCategory(2.5), adobeCategory('7'), adobeCategory(undefined)]).toEqual(['1', '21', '', '', '', '7', '']);
  });

  it('removes commas from titles and keeps them at most 150 characters', () => {
    const long = 'Fresh red apple, green leaf and water drops on an old rustic wooden kitchen table in morning light beside a woven basket of green pears and a folded linen cloth near the window';
    const t = titleForPlatform(long, 'adobe-stock');
    expect(t).not.toContain(',');
    expect(t.length).toBeLessThanOrEqual(150);
    expect(t.length).toBeGreaterThan(70);
    expect(t.startsWith('Fresh red apple green leaf')).toBe(true);
  });

  it('keeps at most 50 keywords, drops repeats and blanks, and never splits a keyword', () => {
    const many = Array.from({ length: 60 }, (_, i) => 'word' + i);
    expect(cleanKeywordsForExport(many, 50)).toHaveLength(50);
    expect(cleanKeywordsForExport(['Apple', 'apple', ' ', 'red, ripe', 'a;b'], 50)).toEqual(['Apple', 'red ripe', 'a b']);
  });

  it('escapes quotes and removes line breaks inside a cell', () => {
    const csv = generateMarketplaceCsv([item({ title: 'The "best" apple\nnew line' })], 'adobe-stock');
    expect(csv).toContain('"The ""best"" apple new line"');
    expect(csv.split('\r\n')).toHaveLength(2);
  });

  it('skips failed and empty items and exports a repeated file name once', () => {
    const csv = generateMarketplaceCsv(
      [item(), item({ title: 'Other title' }), item({ originalName: 'b.jpg', status: 'failed' }), item({ originalName: 'c.jpg', title: '', keywords: [] })],
      'adobe-stock'
    );
    expect(csv.split('\r\n')).toHaveLength(2);
    expect(csv).not.toContain('Other title');
  });

  it('warns about file names longer than 30 characters and repeated names', () => {
    const check = checkMarketplaceExport(
      [item({ originalName: 'Three_financial_icons_in_row_7c0fa4dd.png' }), item(), item()],
      'adobe-stock'
    );
    expect(check.longFilenames).toEqual(['Three_financial_icons_in_row_7c0fa4dd.png']);
    expect(check.duplicateFilenames).toEqual(['photo1.jpg']);
    expect(check.rows).toBe(2);
  });

  it('splits into several files above 5,000 rows, each with its own header', () => {
    const rows = Array.from({ length: ADOBE_MAX_ROWS + 10 }, (_, i) => item({ originalName: `f${i}.jpg` }));
    const files = generateMarketplaceCsvFiles(rows, 'adobe-stock');
    expect(files).toHaveLength(2);
    for (const f of files) expect(f.startsWith('\uFEFFFilename,Title,Keywords,Category\r\n')).toBe(true);
    expect(files[0].split('\r\n')).toHaveLength(ADOBE_MAX_ROWS + 1);
  });

  it('keeps every file under 1 MB', () => {
    const big = Array.from({ length: 3000 }, (_, i) =>
      item({ originalName: `f${i}.jpg`, keywords: Array.from({ length: 50 }, (_, k) => 'keyword number ' + k) })
    );
    const files = generateMarketplaceCsvFiles(big, 'adobe-stock');
    expect(files.length).toBeGreaterThan(1);
    for (const f of files) expect(new TextEncoder().encode(f).length).toBeLessThanOrEqual(1024 * 1024);
    const total = files.reduce((n, f) => n + f.split('\r\n').length - 1, 0);
    expect(total).toBe(3000);
  });
});

describe('Other sites', () => {
  it('Freepik uses semicolons and quotes every field', () => {
    const csv = generateMarketplaceCsv([item()], 'freepik');
    expect(csv).toBe('\uFEFF"File name";"Title";"Keywords"\r\n"photo1.jpg";"Red apple on wooden table";"apple,fruit,red"');
  });

  it('Shutterstock puts the title in Description and adds categories', () => {
    const csv = generateMarketplaceCsv([item()], 'shutterstock');
    const [header, row] = csv.replace('\uFEFF', '').split('\r\n');
    expect(header).toBe('Filename,Description,Keywords,Categories');
    expect(row.startsWith('photo1.jpg,Red apple on wooden table,"apple,fruit,red",')).toBe(true);
  });

  it('keeps commas in titles for sites that allow them, but never more than the site length', () => {
    expect(titleForPlatform('Apples, pears and plums', 'shutterstock')).toBe('Apples, pears and plums');
    expect(titleForPlatform('x '.repeat(80), 'freepik').length).toBeLessThanOrEqual(100);
  });

  it('prompt CSV quotes prompts', () => {
    expect(generatePromptCsv([item({ prompt: 'a cat, sitting' })])).toBe('\uFEFFFilename,Prompt\r\nphoto1.jpg,"a cat, sitting"');
  });
});
