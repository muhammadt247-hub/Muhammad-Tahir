// Checks and tidies the AI's analysis so the page can trust every field (no server code: tested)
import { DEFAULT_PLATFORM_CATEGORIES } from '@/config/platforms';
import { ASSET_IDS, demandFor, type AssetType, type Insight } from './types';

export const CATEGORY_NAMES = DEFAULT_PLATFORM_CATEGORIES.map((c) => c.name);

const strs = (v: unknown, max: number, len = 160): string[] =>
  (Array.isArray(v) ? v : [])
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 1)
    .map((x) => x.replace(/\s+/g, ' ').trim().slice(0, len))
    .slice(0, max);
const int = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt;
};

// Check and tidy what the AI wrote, so the page can trust every field
export function cleanInsight(raw: unknown, baseScore: number): Insight | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const aiScore = int(r.score, 0, 100, -1);
  if (aiScore < 0) return null;
  // the AI estimate leads, our calendar score keeps it steady
  const score = Math.round(aiScore * 0.7 + baseScore * 0.3);
  const content = (Array.isArray(r.content) ? r.content : [])
    .map((c) => c as { type?: unknown; ideas?: unknown })
    .filter((c) => ASSET_IDS.includes(c.type as AssetType))
    .map((c) => ({ type: c.type as AssetType, ideas: strs(c.ideas, 5) }))
    .filter((c, i, a) => c.ideas.length && a.findIndex((x) => x.type === c.type) === i);
  const categories = (Array.isArray(r.categories) ? r.categories : [])
    .map((c) => c as { name?: unknown; score?: unknown; ideas?: unknown })
    .filter((c) => CATEGORY_NAMES.includes(c.name as string))
    .map((c) => ({ name: c.name as string, score: int(c.score, 0, 100, 50), ideas: strs(c.ideas, 3) }))
    .filter((c, i, a) => a.findIndex((x) => x.name === c.name) === i)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);
  const up = (r.upload ?? {}) as Record<string, unknown>;
  const start = int(up.startDaysBefore, 14, 180, 90);
  const q = (r.quantity ?? {}) as Record<string, unknown>;
  if (!content.length) return null;
  return {
    score,
    demand: demandFor(score),
    trend: r.trend === 'rising' || r.trend === 'falling' ? r.trend : 'steady',
    why: typeof r.why === 'string' ? r.why.slice(0, 400) : '',
    content,
    categories,
    concepts: strs(r.concepts, 8),
    saturated: strs(r.saturated, 6),
    underserved: strs(r.underserved, 6),
    upload: { startDaysBefore: start, endDaysBefore: int(up.endDaysBefore, 3, start - 7, 21), note: typeof up.note === 'string' ? up.note.slice(0, 300) : '' },
    quantity: { total: int(q.total, 5, 500, 40), mix: typeof q.mix === 'string' ? q.mix.slice(0, 300) : '' },
    variations: strs(r.variations, 8),
    compliance: strs(r.compliance, 8, 220),
    keywords: strs(r.keywords, 20, 40).map((k) => k.toLowerCase()),
  };
}

