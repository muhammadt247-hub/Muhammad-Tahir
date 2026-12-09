// Joining events from all sources: one event per occasion and date, countries merged,
// duplicates removed and dates checked. No server or browser code here, so it is tested.
import { DISPLAY_NAMES, HOLIDAY_SCORES, NAME_ALIASES, type RawEvent } from './rules';
import { MARKET_CODES, type EventKind, type EventSource } from './types';

export type MergedEvent = RawEvent & { slug: string; source: EventSource; sourceUrl: string | null; verified: boolean };

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// the key we match on: known other names point to the same event
// lists written with curly or straight apostrophes both match
const ALIASES = new Map(Object.entries(NAME_ALIASES).map(([k, v]) => [normalizeName(k), normalizeName(v)]));
const SCORES = new Map(Object.entries(HOLIDAY_SCORES).map(([k, v]) => [normalizeName(k), v]));
const DISPLAY = new Map(Object.entries(DISPLAY_NAMES).map(([k, v]) => [normalizeName(k), v]));

export function canonicalName(name: string): string {
  const n = normalizeName(name);
  return ALIASES.get(n) ?? n;
}

export function slugFor(name: string, startsOn: string): string {
  const base = canonicalName(name)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${base || 'event'}-${startsOn}`;
}

export function isIsoDate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const daysApart = (a: string, b: string) => Math.abs(Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86_400_000;

// Two names for probably the same occasion ("Diwali" / "Diwali Festival of Lights")
export function similarNames(a: string, b: string): boolean {
  const x = canonicalName(a).replace(/[^a-z0-9 ]/g, '');
  const y = canonicalName(b).replace(/[^a-z0-9 ]/g, '');
  if (x === y) return true;
  const stop = new Set(['the', 'day', 'of', 'and', 'season', 'festival', 'usa', 'uk', 'international', 'national', 'world', 'holiday', 'holidays']);
  const words = (s: string) => s.split(' ').filter((w) => w.length > 2 && !stop.has(w));
  const wa = words(x);
  const wb = new Set(words(y));
  if (!wa.length || !wb.size) return false;
  const shared = wa.filter((w) => wb.has(w)).length;
  return shared / Math.min(wa.length, wb.size) >= 0.75;
}

const uniq = (xs: string[]) => [...new Set(xs)];
const sortCountries = (xs: string[]) => uniq(xs).sort((a, b) => MARKET_CODES.indexOf(a as never) - MARKET_CODES.indexOf(b as never));

// Merge rule events and public holidays. Rules win on name, kind and score; countries are joined.
export function mergeEvents(rules: RawEvent[], holidays: RawEvent[]): MergedEvent[] {
  const bySlug = new Map<string, MergedEvent>();
  const canonOf = new Map<string, string>(); // slug -> matching key (display names can differ)
  for (const ev of rules) {
    const slug = slugFor(ev.name, ev.startsOn);
    const prev = bySlug.get(slug);
    if (prev) prev.countries = sortCountries([...prev.countries, ...ev.countries]);
    else {
      bySlug.set(slug, { ...ev, countries: sortCountries(ev.countries), slug, source: 'rule', sourceUrl: null, verified: true });
      canonOf.set(slug, canonicalName(ev.name));
    }
  }
  for (const h of holidays) {
    const canon = canonicalName(h.name);
    // the same occasion as a rule event (same name within 2 days): just add the countries
    const match = [...bySlug.values()].find((e) => canonOf.get(e.slug) === canon && daysApart(e.startsOn, h.startsOn) <= 2);
    if (match) {
      match.countries = sortCountries([...match.countries, ...h.countries]);
      continue;
    }
    const slug = slugFor(h.name, h.startsOn);
    const prev = bySlug.get(slug);
    if (prev) {
      prev.countries = sortCountries([...prev.countries, ...h.countries]);
      continue;
    }
    canonOf.set(slug, canon);
    bySlug.set(slug, {
      ...h,
      name: DISPLAY.get(canon) ?? h.name,
      countries: sortCountries(h.countries),
      slug,
      source: 'holiday_api',
      sourceUrl: 'https://date.nager.at',
      verified: true,
    });
  }
  // public holidays: score by how commercial they are and how many markets share them
  for (const e of bySlug.values()) {
    if (e.source !== 'holiday_api') continue;
    const known = SCORES.get(normalizeName(e.name)) ?? SCORES.get(canonicalName(e.name));
    const spread = Math.min(12, (e.countries.length - 1) * 3);
    e.baseScore = Math.min(95, (known ?? 25) + spread);
  }
  return [...bySlug.values()].sort((a, b) => a.startsOn.localeCompare(b.startsOn) || b.baseScore - a.baseScore);
}

// A holiday from Nager.Date -> our event shape. Only nationwide holidays are kept.
export type NagerHoliday = { date: string; localName: string; name: string; countryCode: string; global: boolean; types?: string[] };

export function holidayToEvent(h: NagerHoliday, countries?: string[]): RawEvent | null {
  if (!isIsoDate(h.date) || !h.name) return null;
  return { name: h.name, startsOn: h.date, countries: countries ?? [h.countryCode], kind: 'holiday', baseScore: 25 };
}

// ---- events found by the AI: check everything before we keep them ----
const KINDS: EventKind[] = ['holiday', 'commercial', 'cultural', 'religious', 'season', 'awareness', 'sports', 'national'];

export type AiEventInput = {
  name?: unknown;
  date?: unknown;
  end_date?: unknown;
  countries?: unknown;
  kind?: unknown;
  why?: unknown;
  source_url?: unknown;
  score?: unknown;
};

export function validateAiEvent(
  raw: AiEventInput,
  existing: { name: string; startsOn: string }[],
  window: { from: string; to: string },
): MergedEvent | null {
  const name = typeof raw.name === 'string' ? raw.name.replace(/\s+/g, ' ').trim() : '';
  if (name.length < 3 || name.length > 80) return null;
  if (!isIsoDate(raw.date)) return null;
  const startsOn = raw.date;
  if (startsOn < window.from || startsOn > window.to) return null;
  let endsOn: string | null = isIsoDate(raw.end_date) && raw.end_date >= startsOn ? raw.end_date : null;
  if (endsOn && daysApart(startsOn, endsOn) > 120) endsOn = null;
  const countries = sortCountries(
    (Array.isArray(raw.countries) ? raw.countries : [])
      .map((c) => String(c).toUpperCase().trim())
      .map((c) => (c === 'UK' ? 'GB' : c === 'WORLDWIDE' ? 'GLOBAL' : c))
      .filter((c) => MARKET_CODES.includes(c as never)),
  );
  if (!countries.length) return null;
  // the same occasion already listed within a week: a duplicate
  if (existing.some((e) => similarNames(e.name, name) && daysApart(e.startsOn, startsOn) <= 7)) return null;
  const kind = KINDS.includes(raw.kind as EventKind) ? (raw.kind as EventKind) : 'cultural';
  const url = typeof raw.source_url === 'string' && /^https:\/\/[^\s]+$/.test(raw.source_url) ? raw.source_url.slice(0, 300) : null;
  const score = Math.round(Number(raw.score));
  return {
    name,
    startsOn,
    endsOn,
    countries,
    kind,
    baseScore: Number.isFinite(score) ? Math.max(10, Math.min(85, score)) : 40,
    note: typeof raw.why === 'string' ? raw.why.slice(0, 300) : null,
    slug: slugFor(name, startsOn),
    source: 'ai',
    sourceUrl: url,
    verified: false,
  };
}
