import 'server-only';
// Daily update for the Seasonal Opportunity Planner. Runs on the server only.
// 1. Calendar rules + official public holidays (Nager.Date) -> merged, duplicates removed, dates checked
// 2. AI web research (Gemini + Google Search) finds extra events; each one is checked before it is kept
// 3. AI writes an opportunity analysis for the most important upcoming events
// A database lock makes sure only one update runs at a time and at most once every 20 hours.
import { getAdminClient } from '@/lib/supabase/admin';
import { getGeminiClient } from '@/lib/gemini';
import { AI_CONFIG, isFallbackEligibleError } from '@/config/ai';
import { ruleEvents, type RawEvent } from './rules';
import { CATEGORY_NAMES, cleanInsight } from './insight';
import { holidayToEvent, mergeEvents, validateAiEvent, type MergedEvent, type NagerHoliday } from './merge';
import {
  ASSET_IDS, MARKETS, MARKET_CODES, addDays, todayIso,
  type EventKind, type Insight, type PlannerData, type PlannerEvent,
} from './types';

const PAST_DAYS = 7; // keep showing events that just finished
const AHEAD_DAYS = 400; // look a little over a year ahead
const ANALYSE_PER_RUN = 14;
const ANALYSE_AHEAD = 200;
const AI_TIMEOUT_MS = 40_000;

// Holidays from other countries' lists that matter to buyers in our markets
const EXTRA_HOLIDAYS: Record<string, { names: RegExp; countries: string[]; kind: EventKind }[]> = {
  CN: [
    { names: /^chinese new year/i, countries: ['GLOBAL', 'US', 'GB', 'CA', 'AU'], kind: 'cultural' },
    { names: /^mid-autumn/i, countries: ['GLOBAL'], kind: 'cultural' },
  ],
  SG: [{ names: /^deepavali/i, countries: ['GLOBAL', 'GB', 'US', 'CA', 'AU'], kind: 'religious' }],
};

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timed out')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await withTimeout(fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' }), 15_000);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

// ---- 1. public holidays ----
async function publicHolidays(from: string, to: string): Promise<RawEvent[]> {
  const years: number[] = [];
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) years.push(y);
  const countries = [...MARKET_CODES.filter((c) => c !== 'GLOBAL'), ...Object.keys(EXTRA_HOLIDAYS)];
  const jobs = years.flatMap((y) => countries.map((c) => ({ y, c })));
  const out: RawEvent[] = [];
  // a few at a time, to be polite to the free service
  for (let i = 0; i < jobs.length; i += 6) {
    const batch = await Promise.all(
      jobs.slice(i, i + 6).map(async ({ y, c }) => ({ c, list: await fetchJson<NagerHoliday[]>(`https://date.nager.at/api/v3/PublicHolidays/${y}/${c}`) })),
    );
    for (const { c, list } of batch) {
      if (!Array.isArray(list)) continue; // country not covered (for example Saudi Arabia): the rules cover it
      for (const h of list) {
        if (h.date < from || h.date > to) continue;
        const extra = EXTRA_HOLIDAYS[c];
        if (extra) {
          const hit = extra.find((x) => x.names.test(h.name));
          const ev = hit ? holidayToEvent(h, hit.countries) : null;
          if (ev && hit) out.push({ ...ev, kind: hit.kind });
          continue;
        }
        // only nationwide holidays (or ones in most regions), not small regional days
        const counties = (h as NagerHoliday & { counties?: string[] | null }).counties;
        if (!h.global && !(counties && counties.length >= 4)) continue;
        if (h.types && !h.types.includes('Public') && !h.types.includes('Bank')) continue;
        const ev = holidayToEvent(h);
        if (ev) out.push(ev);
      }
    }
  }
  return out;
}

// ---- Gemini helper: tries the models in order ----
async function askGemini(opts: { prompt: string; system: string; search?: boolean; schema?: object; maxTokens?: number }): Promise<{ text: string; model: string } | null> {
  if (!process.env.GEMINI_API_KEY) return null;
  const ai = getGeminiClient();
  const base = process.env.GEMINI_MODEL || AI_CONFIG.DEFAULT_MODEL;
  const models = [base, ...AI_CONFIG.MODEL_FALLBACKS.filter((m) => m !== base)];
  for (const model of models) {
    try {
      const res = await withTimeout(
        ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts: [{ text: opts.prompt }] }],
          config: {
            systemInstruction: opts.system,
            temperature: 0.3,
            maxOutputTokens: opts.maxTokens ?? 4000,
            ...(opts.search ? { tools: [{ googleSearch: {} }] } : {}),
            ...(opts.schema ? { responseMimeType: 'application/json', responseSchema: opts.schema as never } : {}),
          },
        }),
        AI_TIMEOUT_MS,
      );
      const text = res.text ?? '';
      if (text.trim()) return { text, model };
    } catch (err) {
      if (!isFallbackEligibleError(err)) return null;
    }
  }
  return null;
}

function parseJson(text: string): unknown {
  const clean = text.replace(/```(?:json)?/gi, '').trim();
  try {
    return JSON.parse(clean);
  } catch {
    const start = clean.search(/[[{]/);
    const end = Math.max(clean.lastIndexOf(']'), clean.lastIndexOf('}'));
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(clean.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

// ---- 2. AI web research for events the lists do not have ----
async function discoverEvents(existing: { name: string; startsOn: string }[], today: string): Promise<MergedEvent[]> {
  const to = addDays(today, 150);
  const markets = MARKETS.map((m) => `${m.code} (${m.name})`).join(', ');
  const known = [...new Set(existing.filter((e) => e.startsOn >= today && e.startsOn <= to).map((e) => e.name))].join('; ');
  const res = await askGemini({
    search: true,
    maxTokens: 3000,
    system:
      'You research upcoming events that create demand for stock images and videos (Adobe Stock). ' +
      'Use Google Search to confirm every date. Never guess a date. Reply with JSON only.',
    prompt:
      `Today is ${today}. Find up to 10 notable events between ${today} and ${to} in these markets: ${markets}. ` +
      'Good examples: big sports tournaments, major cultural festivals, awareness days and weeks that brands use, ' +
      'trade fairs, big product or shopping events, national celebrations. ' +
      `Do NOT include any of these, we already have them: ${known}.\n` +
      'Reply with a JSON array. Each item: {"name": string, "date": "YYYY-MM-DD", "end_date": "YYYY-MM-DD" or null, ' +
      '"countries": [market codes from the list, use GLOBAL for worldwide], ' +
      '"kind": one of holiday|commercial|cultural|religious|season|awareness|sports|national, ' +
      '"score": 0-100 how much stock content buyers will need, "why": one short sentence, "source_url": the https page that confirms the date}.',
  });
  if (!res) return [];
  const data = parseJson(res.text);
  if (!Array.isArray(data)) return [];
  const out: MergedEvent[] = [];
  const seen = [...existing];
  for (const raw of data.slice(0, 15)) {
    // a trusted page must back the date
    const ev = validateAiEvent(raw ?? {}, seen, { from: addDays(today, 1), to });
    if (!ev || !ev.sourceUrl) continue;
    out.push(ev);
    seen.push({ name: ev.name, startsOn: ev.startsOn });
    if (out.length >= 8) break;
  }
  return out;
}

// ---- 3. AI opportunity analysis ----

const INSIGHT_SCHEMA = {
  type: 'object',
  properties: {
    score: { type: 'integer', description: 'Estimated sales potential 0-100 for Adobe Stock contributors' },
    trend: { type: 'string', enum: ['rising', 'steady', 'falling'] },
    why: { type: 'string' },
    content: {
      type: 'array',
      items: {
        type: 'object',
        properties: { type: { type: 'string', enum: ASSET_IDS }, ideas: { type: 'array', items: { type: 'string' } } },
        required: ['type', 'ideas'],
      },
    },
    categories: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string', enum: CATEGORY_NAMES }, score: { type: 'integer' }, ideas: { type: 'array', items: { type: 'string' } } },
        required: ['name', 'score', 'ideas'],
      },
    },
    concepts: { type: 'array', items: { type: 'string' } },
    saturated: { type: 'array', items: { type: 'string' } },
    underserved: { type: 'array', items: { type: 'string' } },
    upload: {
      type: 'object',
      properties: { startDaysBefore: { type: 'integer' }, endDaysBefore: { type: 'integer' }, note: { type: 'string' } },
      required: ['startDaysBefore', 'endDaysBefore', 'note'],
    },
    quantity: { type: 'object', properties: { total: { type: 'integer' }, mix: { type: 'string' } }, required: ['total', 'mix'] },
    variations: { type: 'array', items: { type: 'string' } },
    compliance: { type: 'array', items: { type: 'string' } },
    keywords: { type: 'array', items: { type: 'string' } },
  },
  required: ['score', 'trend', 'why', 'content', 'categories', 'concepts', 'saturated', 'underserved', 'upload', 'quantity', 'variations', 'compliance', 'keywords'],
};

async function analyseEvent(ev: MergedEvent | PlannerEvent, today: string): Promise<{ insight: Insight; model: string } | null> {
  const where = ev.countries.map((c) => MARKETS.find((m) => m.code === c)?.name ?? c).join(', ');
  const res = await askGemini({
    schema: INSIGHT_SCHEMA,
    maxTokens: 3500,
    system:
      'You are a senior Adobe Stock content strategist. You give practical, specific advice to contributors who make ' +
      'AI images, photos, videos, vectors, PNG elements, backgrounds and 3D. Your sales potential score is an honest ' +
      'estimate (most events are 30-70; only the biggest yearly moments reach 85+). Follow Adobe Stock rules: no ' +
      'trademarks, logos, brand names or real products; no recognisable people or property without releases; AI ' +
      'content must be marked as generative AI and must not use real people, artist names or fictional characters; ' +
      'titles must not contain sports league or event trademarks. Keep each idea short (under 15 words).',
    prompt:
      `Today is ${today}. Event: ${ev.name}. Dates: ${ev.startsOn}${ev.endsOn ? ' to ' + ev.endsOn : ''}. ` +
      `Markets: ${where}. Type: ${ev.kind}.${ev.note ? ' Note: ' + ev.note : ''}\n` +
      'Give: score and trend; why (1-2 sentences on buyer demand); content ideas for each asset type ' +
      `(${ASSET_IDS.join(', ')}), 3-5 each; the 3-6 best Adobe Stock categories with a 0-100 fit score and 2-3 ideas each; ` +
      '5-8 trending concepts; overused topics to avoid (saturated); gaps buyers want but few contributors make (underserved); ' +
      'upload window in days before the event (Adobe review can take 1-3 weeks; buyers plan 1-3 months ahead); ' +
      'how many files to aim for and the mix by type; useful variations (copy space, orientations, diversity, ' +
      'colours, isolated versions); compliance warnings specific to this event; 15-20 keywords.',
  });
  if (!res) return null;
  const insight = cleanInsight(parseJson(res.text), ev.baseScore);
  return insight ? { insight, model: res.model } : null;
}

async function inBatches<T>(items: T[], size: number, fn: (x: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

// ---- the daily update ----
export async function refreshPlanner(force = false): Promise<{ ran: boolean; added?: number; analysed?: number; discovered?: number; error?: string }> {
  const db = getAdminClient();
  const { data: runId, error: lockErr } = await db.rpc('start_opportunity_run', { force });
  if (lockErr || !runId) return { ran: false, error: lockErr?.message };
  const today = todayIso();
  const from = addDays(today, -PAST_DAYS);
  const to = addDays(today, AHEAD_DAYS);
  const counts = { added: 0, updated: 0, analysed: 0, discovered: 0 };
  try {
    // 1. calendar rules + holidays
    const merged = mergeEvents(ruleEvents(from, to), await publicHolidays(from, to));
    const { data: existingRows, error: readErr } = await db.from('opportunity_events').select('slug, name, starts_on, source').gte('starts_on', addDays(from, -30));
    if (readErr) throw readErr;
    const existing = new Map((existingRows ?? []).map((r) => [r.slug as string, r]));
    const rows = merged.map((e) => ({
      slug: e.slug, name: e.name, starts_on: e.startsOn, ends_on: e.endsOn ?? null, countries: e.countries,
      kind: e.kind, source: e.source, source_url: e.sourceUrl, base_score: e.baseScore, verified: e.verified,
      note: e.note ?? null, updated_at: new Date().toISOString(),
    }));
    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await db.from('opportunity_events').upsert(rows.slice(i, i + 200), { onConflict: 'slug' });
      if (error) throw error;
    }
    counts.added = rows.filter((r) => !existing.has(r.slug)).length;
    counts.updated = rows.length - counts.added;
    // events from the rules or holiday list that no longer appear there had a wrong date: remove them
    const keep = new Set(rows.map((r) => r.slug));
    const stale = (existingRows ?? [])
      .filter((r) => r.source !== 'ai' && !keep.has(r.slug as string) && (r.starts_on as string) >= from && (r.starts_on as string) <= to)
      .map((r) => r.slug as string);
    if (stale.length) await db.from('opportunity_events').delete().in('slug', stale);
    // tidy: events that ended long ago
    await db.from('opportunity_events').delete().lt('starts_on', addDays(today, -60));

    // 2. AI web research
    const known = [
      ...merged.map((e) => ({ name: e.name, startsOn: e.startsOn })),
      ...(existingRows ?? []).filter((r) => r.source === 'ai').map((r) => ({ name: r.name as string, startsOn: r.starts_on as string })),
    ];
    const found = (await discoverEvents(known, today)).filter((e) => !existing.has(e.slug));
    if (found.length) {
      const { error } = await db.from('opportunity_events').upsert(
        found.map((e) => ({
          slug: e.slug, name: e.name, starts_on: e.startsOn, ends_on: e.endsOn ?? null, countries: e.countries, kind: e.kind,
          source: 'ai', source_url: e.sourceUrl, base_score: e.baseScore, verified: false, note: e.note ?? null,
        })),
        { onConflict: 'slug', ignoreDuplicates: true },
      );
      if (!error) counts.discovered = found.length;
    }

    // 3. AI analysis: important upcoming events with no analysis, or an old one
    const { data: upcoming } = await db
      .from('opportunity_events')
      .select('slug, name, starts_on, ends_on, countries, kind, base_score, note, source, opportunity_insights(generated_at)')
      .gte('starts_on', today)
      .lte('starts_on', addDays(today, ANALYSE_AHEAD));
    const due = (upcoming ?? [])
      .map((r) => {
        const ins = (r.opportunity_insights as unknown as { generated_at: string } | { generated_at: string }[] | null);
        const at = Array.isArray(ins) ? ins[0]?.generated_at : ins?.generated_at;
        const ageDays = at ? (Date.now() - Date.parse(at)) / 86_400_000 : Infinity;
        const daysAway = (Date.parse((r.starts_on as string) + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86_400_000;
        const maxAge = daysAway <= 60 ? 7 : 21; // close events get fresher advice
        const priority = (r.base_score as number) + (daysAway <= 120 ? 15 : 0) + (at ? 0 : 10);
        return { r, due: ageDays > maxAge, priority };
      })
      .filter((x) => x.due && (x.r.base_score as number) >= 30)
      .sort((a, b) => b.priority - a.priority)
      .slice(0, ANALYSE_PER_RUN);
    await inBatches(due, 3, async ({ r }) => {
      const ev = {
        slug: r.slug as string, name: r.name as string, startsOn: r.starts_on as string, endsOn: (r.ends_on as string) ?? null,
        countries: r.countries as string[], kind: r.kind as EventKind, baseScore: r.base_score as number, note: (r.note as string) ?? null,
      } as MergedEvent;
      const out = await analyseEvent(ev, today);
      if (!out) return;
      const { error } = await db.from('opportunity_insights').upsert(
        { event_slug: ev.slug, data: out.insight, score: out.insight.score, model: out.model, generated_at: new Date().toISOString() },
        { onConflict: 'event_slug' },
      );
      if (!error) counts.analysed++;
    });

    await db.from('opportunity_runs').update({ status: 'ok', finished_at: new Date().toISOString(), ...counts }).eq('id', runId);
    return { ran: true, ...counts };
  } catch (err) {
    const message = err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err);
    await db.from('opportunity_runs').update({ status: 'failed', finished_at: new Date().toISOString(), error: message.slice(0, 500), ...counts }).eq('id', runId);
    return { ran: true, error: message };
  }
}

// ---- reading for the page ----
export async function loadPlanner(): Promise<PlannerData & { due: boolean }> {
  const db = getAdminClient();
  const today = todayIso();
  const [{ data: rows }, { data: runs }] = await Promise.all([
    db
      .from('opportunity_events')
      .select('slug, name, starts_on, ends_on, countries, kind, source, source_url, base_score, verified, note, created_at, opportunity_insights(data, generated_at)')
      .gte('starts_on', addDays(today, -PAST_DAYS - 120)) // long seasons that started earlier
      .lte('starts_on', addDays(today, AHEAD_DAYS))
      .order('starts_on'),
    db.from('opportunity_runs').select('status, finished_at, started_at, analysed, discovered, added').order('started_at', { ascending: false }).limit(5),
  ]);
  const events: PlannerEvent[] = (rows ?? [])
    .filter((r) => ((r.ends_on as string) ?? (r.starts_on as string)) >= addDays(today, -PAST_DAYS))
    .map((r) => {
      const ins = r.opportunity_insights as unknown as { data: Insight; generated_at: string } | { data: Insight; generated_at: string }[] | null;
      const one = Array.isArray(ins) ? ins[0] : ins;
      return {
        slug: r.slug as string,
        name: r.name as string,
        startsOn: r.starts_on as string,
        endsOn: (r.ends_on as string) ?? null,
        countries: r.countries as string[],
        kind: r.kind as EventKind,
        source: r.source as PlannerEvent['source'],
        sourceUrl: (r.source_url as string) ?? null,
        baseScore: r.base_score as number,
        verified: r.verified as boolean,
        note: (r.note as string) ?? null,
        insight: one?.data ?? null,
        insightAt: one?.generated_at ?? null,
        createdAt: r.created_at as string,
      };
    });
  const last = (runs ?? []).find((r) => r.status === 'ok') ?? null;
  const running = (runs ?? []).some((r) => r.status === 'running' && Date.now() - Date.parse(r.started_at as string) < 15 * 60_000);
  const lastOkAt = last?.finished_at ? Date.parse(last.finished_at as string) : 0;
  const due = !running && Date.now() - lastOkAt > 20 * 3_600_000;
  return {
    events,
    lastRun: last
      ? { finishedAt: last.finished_at as string, status: last.status as string, added: last.added as number, analysed: last.analysed as number, discovered: last.discovered as number }
      : null,
    refreshing: running,
    due,
  };
}
