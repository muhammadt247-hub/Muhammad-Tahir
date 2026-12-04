import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { Asset } from '@/types/asset';

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportAssetsToCsv(
  assets: Asset[],
  query: string = 'assets',
  filters: string = ''
): void {
  const now = new Date().toISOString();
  const rows = assets.map((a) => ({
    'Asset ID': a.id,
    'Title': a.title,
    'Contributor Name': a.creator_name,
    'Contributor ID': a.creator_id,
    'Category': a.category,
    'Content Type': a.content_type,
    'Origin': a.is_generative_ai ? 'AI Generated' : 'Non-AI',
    'Upload Date': a.creation_date,
    'Downloads': a.nb_downloads ?? '',
    'Keywords': (a.keywords || []).join('; '),
    'Adobe Stock URL': a.details_url,
    'Thumbnail URL': a.thumbnail_url,
    'Search Query': query,
    'Filters Used': filters,
    'Exported At': now,
  }));

  const csv = Papa.unparse(rows);
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const dateStr = new Date().toISOString().slice(0, 10);
  const safeQuery = (query || 'all').toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  downloadBlob(blob, `adobe-analytics_${safeQuery}_${dateStr}.csv`);
}

export function exportAssetsToXlsx(
  assets: Asset[],
  query: string = 'assets',
  filters: string = ''
): void {
  const now = new Date().toISOString();
  const rows = assets.map((a) => ({
    'Asset ID': a.id,
    'Title': a.title,
    'Contributor Name': a.creator_name,
    'Contributor ID': a.creator_id,
    'Category': a.category,
    'Content Type': a.content_type,
    'Origin': a.is_generative_ai ? 'AI Generated' : 'Non-AI',
    'Upload Date': a.creation_date,
    'Downloads': a.nb_downloads ?? '',
    'Keywords': (a.keywords || []).join('; '),
    'Adobe Stock URL': a.details_url,
    'Thumbnail URL': a.thumbnail_url,
    'Search Query': query,
    'Filters Used': filters,
    'Exported At': now,
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Adobe Analytics');
  const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const dateStr = new Date().toISOString().slice(0, 10);
  const safeQuery = (query || 'all').toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  downloadBlob(blob, `adobe-analytics_${safeQuery}_${dateStr}.xlsx`);
}

export function exportAssetsToJson(assets: Asset[], query: string = 'assets'): void {
  const jsonStr = JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      query,
      count: assets.length,
      assets,
    },
    null,
    2
  );
  const blob = new Blob([jsonStr], { type: 'application/json' });
  const dateStr = new Date().toISOString().slice(0, 10);
  const safeQuery = (query || 'all').toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  downloadBlob(blob, `adobe-analytics_${safeQuery}_${dateStr}.json`);
}
