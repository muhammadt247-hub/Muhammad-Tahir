import { PlatformId, PLATFORM_SPECS } from '@/config/platforms';
import { pickShutterstockCategories } from '@/lib/generator/shutterstock-categories';
import { trimAtWordBoundary } from '@/lib/generator/post-process';

export interface GeneratorResultExportItem {
  originalName: string;
  title?: string;
  description?: string;
  keywords?: string[];
  // Adobe Stock category number 1-21
  category?: number;
  prompt?: string;
  status: 'queued' | 'working' | 'done' | 'failed';
}

// Adobe Stock CSV rules (official "Adobe Stock CSV requirements" page, checked December 2026):
// at most 5,000 rows and 1 MB per file, filename at most 30 characters, title at most 70 characters
// without commas, at most 50 keywords. The site owner chose to allow 150-character titles (see config/platforms.ts).
export const ADOBE_MAX_ROWS = 5000;
export const ADOBE_MAX_BYTES = 1024 * 1024;
export const ADOBE_MAX_FILENAME = 30;

function escapeCsvField(value: string | undefined | null, quoteAll = false, delimiter = ','): string {
  const str = value == null ? '' : String(value);
  const needsQuotes = quoteAll || str.includes(delimiter) || str.includes('"') || str.includes('\n') || str.includes('\r');
  return needsQuotes ? `"${str.replace(/"/g, '""')}"` : str;
}

// One line of text: no line breaks or tabs inside a cell
function oneLine(value: string | undefined | null): string {
  return (value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

// Keywords are joined with commas, so a comma or semicolon inside one keyword would split it in two.
// Also drops empty and repeated keywords (case does not matter) and keeps the most important ones first.
export function cleanKeywordsForExport(keywords: string[] | undefined, max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of keywords ?? []) {
    const k = oneLine(String(raw).replace(/[,;]+/g, ' '));
    const key = k.toLowerCase();
    if (!k || seen.has(key)) continue;
    seen.add(key);
    out.push(k);
    if (out.length >= max) break;
  }
  return out;
}

// The title as each site accepts it. Adobe: no commas and at most 150 characters.
export function titleForPlatform(title: string | undefined, platform: PlatformId): string {
  const spec = PLATFORM_SPECS[platform] || PLATFORM_SPECS['adobe-stock'];
  let t = oneLine(title);
  if (platform === 'adobe-stock') t = t.replace(/\s*,\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return t.length > spec.maxTitleLength ? trimAtWordBoundary(t, spec.maxTitleLength) : t;
}

// Only a whole number from 1 to 21 is a valid Adobe category
export function adobeCategory(value: unknown): string {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 21 ? String(n) : '';
}

function exportable(item: GeneratorResultExportItem): boolean {
  return item.status !== 'failed' && Boolean(item.title?.trim() || item.keywords?.length);
}

// The data rows (without the header). One row per file name: a repeated file name is exported once.
function buildRows(items: GeneratorResultExportItem[], platform: PlatformId): string[] {
  const spec = PLATFORM_SPECS[platform] || PLATFORM_SPECS['adobe-stock'];
  const delimiter = spec.delimiter;
  const quoteAll = !!spec.quoteAllFields;
  const seenNames = new Set<string>();
  const rows: string[] = [];

  for (const item of items) {
    if (!exportable(item)) continue;
    const filename = oneLine(item.originalName);
    const nameKey = filename.toLowerCase();
    if (!filename || seenNames.has(nameKey)) continue;
    seenNames.add(nameKey);

    const title = titleForPlatform(item.title, platform);
    const description = oneLine(item.description) || title;
    const keywords = cleanKeywordsForExport(item.keywords, spec.maxKeywordsCount);
    const keywordsStr = keywords.join(',');

    let values: string[];
    switch (platform) {
      case 'adobe-stock':
        // Filename,Title,Keywords,Category (empty Category: Adobe suggests one)
        values = [
          escapeCsvField(filename, quoteAll, delimiter),
          escapeCsvField(title, quoteAll, delimiter),
          escapeCsvField(keywordsStr, true, delimiter),
          adobeCategory(item.category),
        ];
        break;
      case 'freepik':
        // File name;Title;Keywords (every field quoted)
        values = [escapeCsvField(filename, true, delimiter), escapeCsvField(title, true, delimiter), escapeCsvField(keywordsStr, true, delimiter)];
        break;
      case 'shutterstock':
        // Filename,Description,Keywords,Categories (Shutterstock calls the title "Description"; 1-2 categories)
        values = [
          escapeCsvField(filename, quoteAll, delimiter),
          escapeCsvField(title || description, quoteAll, delimiter),
          escapeCsvField(keywordsStr, true, delimiter),
          escapeCsvField(pickShutterstockCategories(title || description, keywords).join(','), true, delimiter),
        ];
        break;
      case 'general':
      default:
        // Filename,Title,Description,Keywords
        values = [
          escapeCsvField(filename, quoteAll, delimiter),
          escapeCsvField(title, quoteAll, delimiter),
          escapeCsvField(description, quoteAll, delimiter),
          escapeCsvField(keywordsStr, true, delimiter),
        ];
        break;
    }
    rows.push(values.join(delimiter));
  }
  return rows;
}

function headerRow(platform: PlatformId): string {
  const spec = PLATFORM_SPECS[platform] || PLATFORM_SPECS['adobe-stock'];
  return spec.columns.map((c) => escapeCsvField(c, !!spec.quoteAllFields, spec.delimiter)).join(spec.delimiter);
}

// UTF-8 with BOM and Windows line endings, as before
function toCsvText(platform: PlatformId, rows: string[]): string {
  return '﻿' + [headerRow(platform), ...rows].join('\r\n');
}

export function generateMarketplaceCsv(items: GeneratorResultExportItem[], platform: PlatformId): string {
  return toCsvText(platform, buildRows(items, platform));
}

// Adobe accepts at most 5,000 rows and 1 MB per CSV, so a large batch is split into several files.
// Other sites get one file.
export function generateMarketplaceCsvFiles(items: GeneratorResultExportItem[], platform: PlatformId): string[] {
  const rows = buildRows(items, platform);
  if (platform !== 'adobe-stock') return [toCsvText(platform, rows)];
  const enc = new TextEncoder();
  const fixed = enc.encode(toCsvText(platform, [])).length;
  const files: string[][] = [];
  let current: string[] = [];
  let bytes = fixed;
  for (const row of rows) {
    const size = enc.encode('\r\n' + row).length;
    if (current.length > 0 && (current.length >= ADOBE_MAX_ROWS || bytes + size > ADOBE_MAX_BYTES)) {
      files.push(current);
      current = [];
      bytes = fixed;
    }
    current.push(row);
    bytes += size;
  }
  if (current.length > 0 || files.length === 0) files.push(current);
  return files.map((r) => toCsvText(platform, r));
}

export interface ExportCheck {
  rows: number;
  // files whose name is too long for the site: the site cannot match the CSV row to the upload
  longFilenames: string[];
  // file names that appear more than once: only the first one is exported
  duplicateFilenames: string[];
  // titles that changed for the site (commas removed or shortened)
  adjustedTitles: number;
}

// Checks before downloading, so the user hears about problems the site would otherwise reject silently
export function checkMarketplaceExport(items: GeneratorResultExportItem[], platform: PlatformId): ExportCheck {
  const seen = new Set<string>();
  const result: ExportCheck = { rows: 0, longFilenames: [], duplicateFilenames: [], adjustedTitles: 0 };
  for (const item of items) {
    if (!exportable(item)) continue;
    const name = oneLine(item.originalName);
    const key = name.toLowerCase();
    if (seen.has(key)) {
      result.duplicateFilenames.push(name);
      continue;
    }
    seen.add(key);
    result.rows += 1;
    if (platform === 'adobe-stock' && name.length > ADOBE_MAX_FILENAME) result.longFilenames.push(name);
    if (titleForPlatform(item.title, platform) !== oneLine(item.title)) result.adjustedTitles += 1;
  }
  return result;
}

export function generatePromptCsv(items: GeneratorResultExportItem[]): string {
  const delimiter = ',';
  const header = ['Filename', 'Prompt'].map((c) => escapeCsvField(c, false, delimiter)).join(delimiter);
  const rows: string[] = [header];

  for (const item of items) {
    if (item.status === 'failed' || !item.prompt) continue;
    rows.push([escapeCsvField(item.originalName, false, delimiter), escapeCsvField(item.prompt, true, delimiter)].join(delimiter));
  }

  return '﻿' + rows.join('\r\n');
}

export function downloadCsvFile(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
