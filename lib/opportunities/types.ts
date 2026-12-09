// Seasonal Opportunity Planner: shared types and rules (safe for browser and server)

export const MARKETS = [
  { code: 'GLOBAL', name: 'Worldwide' },
  { code: 'US', name: 'United States' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'CA', name: 'Canada' },
  { code: 'AU', name: 'Australia' },
  { code: 'DE', name: 'Germany' },
  { code: 'FR', name: 'France' },
  { code: 'SA', name: 'Saudi Arabia' },
  { code: 'AE', name: 'UAE' },
  { code: 'IT', name: 'Italy' },
  { code: 'ES', name: 'Spain' },
  { code: 'NL', name: 'Netherlands' },
] as const;

export type Market = (typeof MARKETS)[number]['code'];
export const MARKET_CODES = MARKETS.map((m) => m.code) as Market[];
export const MARKET_NAME: Record<string, string> = Object.fromEntries(MARKETS.map((m) => [m.code, m.name]));
// short label on badges (the UK is GB in the standards)
export const MARKET_SHORT: Record<string, string> = { GLOBAL: 'Global', GB: 'UK' };
export function marketLabel(code: string): string {
  return MARKET_SHORT[code] ?? code;
}

export type EventKind =
  | 'holiday'
  | 'commercial'
  | 'cultural'
  | 'religious'
  | 'season'
  | 'awareness'
  | 'sports'
  | 'national';

export const KIND_LABEL: Record<EventKind, string> = {
  holiday: 'Holiday',
  commercial: 'Shopping event',
  cultural: 'Cultural',
  religious: 'Religious',
  season: 'Season',
  awareness: 'Awareness',
  sports: 'Sports',
  national: 'National day',
};

export type EventSource = 'rule' | 'holiday_api' | 'ai';

export const SOURCE_LABEL: Record<EventSource, string> = {
  rule: 'Calendar rule',
  holiday_api: 'Official public holiday list (Nager.Date)',
  ai: 'Found by AI web research: check the date',
};

export type Demand = 'Very High' | 'High' | 'Medium' | 'Low';

export function demandFor(score: number): Demand {
  if (score >= 80) return 'Very High';
  if (score >= 60) return 'High';
  if (score >= 40) return 'Medium';
  return 'Low';
}

// Asset types contributors can make
export const ASSET_TYPES = [
  { id: 'ai_image', label: 'AI-generated images' },
  { id: 'photo', label: 'Photorealistic photos' },
  { id: 'video', label: 'Videos & motion graphics' },
  { id: 'vector', label: 'Vectors & illustrations' },
  { id: 'png', label: 'Transparent PNG elements' },
  { id: 'background', label: 'Backgrounds, patterns & textures' },
  { id: '3d', label: '3D designs' },
] as const;
export type AssetType = (typeof ASSET_TYPES)[number]['id'];
export const ASSET_IDS = ASSET_TYPES.map((a) => a.id) as AssetType[];

// What the AI writes for one event (stored as JSON)
export type Insight = {
  score: number; // 0-100, an AI estimate
  demand: Demand;
  trend: 'rising' | 'steady' | 'falling';
  why: string;
  content: { type: AssetType; ideas: string[] }[];
  categories: { name: string; score: number; ideas: string[] }[];
  concepts: string[];
  saturated: string[];
  underserved: string[];
  upload: { startDaysBefore: number; endDaysBefore: number; note: string };
  quantity: { total: number; mix: string };
  variations: string[];
  compliance: string[];
  keywords: string[];
};

export type PlannerEvent = {
  slug: string;
  name: string;
  startsOn: string; // YYYY-MM-DD
  endsOn: string | null;
  countries: string[];
  kind: EventKind;
  source: EventSource;
  sourceUrl: string | null;
  baseScore: number;
  verified: boolean;
  note: string | null;
  insight: Insight | null;
  insightAt: string | null;
  createdAt: string;
};

export type PlannerData = {
  events: PlannerEvent[];
  lastRun: { finishedAt: string | null; status: string; added: number; analysed: number; discovered: number } | null;
  refreshing: boolean;
};

// ---- dates (all in whole days, UTC, so time zones never move an event) ----

// The visitor's own calendar date (in the browser), so countdowns flip at their midnight
export function todayIso(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(toIso + 'T00:00:00Z') - Date.parse(fromIso + 'T00:00:00Z')) / 86_400_000);
}

export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
}

export function formatDate(iso: string, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }): string {
  return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
}

// The score we show: the AI estimate when there is one, otherwise our own rule-based score
export function eventScore(e: Pick<PlannerEvent, 'insight' | 'baseScore'>): number {
  return e.insight ? e.insight.score : e.baseScore;
}

// Adobe Stock needs time: review takes days to weeks, and buyers plan campaigns early.
// Default window: start 90 days before, last useful upload 21 days before.
export const DEFAULT_UPLOAD = { startDaysBefore: 90, endDaysBefore: 21 };

const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

export type Prep = {
  stage: 'early' | 'upload-now' | 'last-call' | 'too-late' | 'live' | 'past';
  label: string;
  daysToEvent: number;
  windowOpens: string;
  windowCloses: string;
};

export function prepStatus(e: Pick<PlannerEvent, 'startsOn' | 'endsOn' | 'insight'>, today = todayIso()): Prep {
  const up = e.insight?.upload ?? DEFAULT_UPLOAD;
  const startBefore = Math.max(14, Math.min(180, up.startDaysBefore));
  const endBefore = Math.max(3, Math.min(startBefore - 7, up.endDaysBefore));
  const windowOpens = addDays(e.startsOn, -startBefore);
  const windowCloses = addDays(e.startsOn, -endBefore);
  const d = daysBetween(today, e.startsOn);
  const end = e.endsOn ?? e.startsOn;
  let stage: Prep['stage'];
  let label: string;
  if (daysBetween(today, end) < 0) {
    stage = 'past';
    label = 'Finished';
  } else if (d <= 0) {
    stage = 'live';
    label = 'Happening now';
  } else if (today < windowOpens) {
    stage = 'early';
    label = `Start creating: upload window opens in ${days(daysBetween(today, windowOpens))}`;
  } else if (today <= windowCloses) {
    const left = daysBetween(today, windowCloses);
    stage = left <= 10 ? 'last-call' : 'upload-now';
    label = left <= 10 ? `Last call: ${days(left)} left to upload` : `Upload now: ${days(left)} left in the best window`;
  } else {
    stage = 'too-late';
    label = 'Too late for this year: Adobe review may not finish in time. Prepare for next year.';
  }
  return { stage, label, daysToEvent: d, windowOpens, windowCloses };
}
