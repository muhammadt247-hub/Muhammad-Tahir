// Events we can date exactly by rule (no internet needed). Official public holidays come
// from the Nager.Date list and lunar dates (Lunar New Year, Diwali) from its China and
// Singapore lists, because calendar maths in browsers can be a day off for those.
import type { EventKind } from './types';

export type RawEvent = {
  name: string;
  startsOn: string;
  endsOn?: string | null;
  countries: string[];
  kind: EventKind;
  baseScore: number;
  note?: string | null;
};

const WEST = ['US', 'GB', 'CA', 'AU', 'DE', 'FR', 'IT', 'ES', 'NL'];
const NORTH = ['US', 'GB', 'CA', 'DE', 'FR', 'IT', 'ES', 'NL'];
const ANGLO = ['US', 'GB', 'CA', 'AU'];

// ---- date helpers (UTC) ----
export function iso(y: number, m: number, d: number): string {
  return new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
}
function shift(isoDate: string, days: number): string {
  return new Date(Date.parse(isoDate + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
}
// nth weekday of a month (weekday 0 = Sunday); n = -1 means the last one
export function nthWeekday(y: number, m: number, weekday: number, n: number): string {
  if (n > 0) {
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return iso(y, m, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7);
  }
  const lastDay = new Date(Date.UTC(y, m, 0));
  const back = (lastDay.getUTCDay() - weekday + 7) % 7;
  return iso(y, m, lastDay.getUTCDate() - back);
}
// Western Easter Sunday (Anonymous Gregorian algorithm)
export function easter(y: number): string {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(y, month, day);
}

// Dates in another calendar, read from the built-in calendars (each year is read once).
// Umm al-Qura is Saudi Arabia's official calendar; the Hebrew calendar is exact arithmetic.
type CalDay = { iso: string; month: number; day: number; monthName: string };
const calendarYears = new Map<string, CalDay[]>();
function calendarYear(y: number, calendar: string): CalDay[] {
  const key = `${calendar}:${y}`;
  const hit = calendarYears.get(key);
  if (hit) return hit;
  const num = new Intl.DateTimeFormat(`en-u-ca-${calendar}`, { timeZone: 'UTC', month: 'numeric', day: 'numeric' });
  const long = new Intl.DateTimeFormat(`en-u-ca-${calendar}`, { timeZone: 'UTC', month: 'long' });
  const days: CalDay[] = [];
  for (let i = 0; i < 366; i++) {
    const d = new Date(Date.UTC(y, 0, 1 + i));
    if (d.getUTCFullYear() !== y) break;
    const p: Record<string, string> = {};
    for (const part of num.formatToParts(d)) p[part.type] = part.value;
    days.push({ iso: d.toISOString().slice(0, 10), month: Number(p.month), day: Number(p.day), monthName: long.format(d) });
  }
  calendarYears.set(key, days);
  return days;
}
function findInYear(y: number, calendar: string, test: (p: CalDay) => boolean): string[] {
  return calendarYear(y, calendar).filter(test).map((p) => p.iso);
}
const hijri = (y: number, month: number, day: number) =>
  findInYear(y, 'islamic-umalqura', (p) => p.month === month && p.day === day);

type Rule = (y: number) => RawEvent[];

const fixed =
  (name: string, m: number, d: number, countries: string[], kind: EventKind, baseScore: number, days = 1, note?: string): Rule =>
  (y) => [{ name, startsOn: iso(y, m, d), endsOn: days > 1 ? shift(iso(y, m, d), days - 1) : null, countries, kind, baseScore, note }];

const month =
  (name: string, m: number, countries: string[], kind: EventKind, baseScore: number, note?: string): Rule =>
  (y) => [{ name, startsOn: iso(y, m, 1), endsOn: iso(y, m + 1, 0), countries, kind, baseScore, note }];

const MOON_NOTE = 'Date follows the Umm al-Qura calendar; it can move by a day after the moon sighting.';

export const RULES: Rule[] = [
  // ---- big shopping and gifting moments ----
  (y) => [{ name: "New Year's Eve & New Year", startsOn: iso(y, 12, 31), endsOn: iso(y + 1, 1, 1), countries: ['GLOBAL', ...WEST], kind: 'holiday', baseScore: 88 }],
  fixed("Valentine's Day", 2, 14, ['GLOBAL', ...WEST], 'commercial', 90),
  fixed('Halloween', 10, 31, ['US', 'GB', 'CA', 'AU', 'DE', 'FR', 'NL'], 'commercial', 88),
  (y) => [{ name: 'Christmas', startsOn: iso(y, 12, 25), endsOn: iso(y, 12, 26), countries: ['GLOBAL', ...WEST], kind: 'holiday', baseScore: 98 }],
  fixed('Boxing Day sales', 12, 26, ['GB', 'CA', 'AU'], 'commercial', 52),
  (y) => {
    const thanks = nthWeekday(y, 11, 4, 4);
    return [
      { name: 'Thanksgiving (USA)', startsOn: thanks, countries: ['US'], kind: 'holiday', baseScore: 80 },
      { name: 'Black Friday', startsOn: shift(thanks, 1), countries: ['GLOBAL', ...WEST], kind: 'commercial', baseScore: 92 },
      { name: 'Small Business Saturday', startsOn: shift(thanks, 2), countries: ['US'], kind: 'commercial', baseScore: 45 },
      { name: 'Cyber Monday', startsOn: shift(thanks, 4), countries: ['GLOBAL', ...WEST], kind: 'commercial', baseScore: 82 },
    ];
  },
  (y) => [{ name: 'Thanksgiving (Canada)', startsOn: nthWeekday(y, 10, 1, 2), countries: ['CA'], kind: 'holiday', baseScore: 50 }],
  fixed("Singles' Day (11.11 online sales)", 11, 11, ['GLOBAL'], 'commercial', 45),
  fixed('April Fools’ Day', 4, 1, ['GLOBAL', ...WEST], 'cultural', 38),

  // ---- Mother's Day and Father's Day (different dates per country) ----
  (y) => {
    const e = easter(y);
    const pentecost = shift(e, 49);
    let fr = nthWeekday(y, 5, 0, -1);
    if (fr === pentecost) fr = nthWeekday(y, 6, 0, 1);
    return [
      { name: "Mother's Day", startsOn: nthWeekday(y, 5, 0, 2), countries: ['US', 'CA', 'AU', 'DE', 'IT', 'NL'], kind: 'commercial', baseScore: 86 },
      { name: "Mother's Day (Mothering Sunday, UK)", startsOn: shift(e, -21), countries: ['GB'], kind: 'commercial', baseScore: 70 },
      { name: "Mother's Day (France)", startsOn: fr, countries: ['FR'], kind: 'commercial', baseScore: 55 },
      { name: "Mother's Day (Spain)", startsOn: nthWeekday(y, 5, 0, 1), countries: ['ES'], kind: 'commercial', baseScore: 45 },
      { name: "Father's Day", startsOn: nthWeekday(y, 6, 0, 3), countries: ['US', 'GB', 'CA', 'FR', 'NL'], kind: 'commercial', baseScore: 74 },
      { name: "Father's Day (Germany, Vatertag)", startsOn: shift(e, 39), countries: ['DE'], kind: 'commercial', baseScore: 40 },
      { name: "Father's Day (Australia)", startsOn: nthWeekday(y, 9, 0, 1), countries: ['AU'], kind: 'commercial', baseScore: 48 },
      { name: "Father's Day (Italy & Spain)", startsOn: iso(y, 3, 19), countries: ['IT', 'ES'], kind: 'commercial', baseScore: 40 },
    ];
  },

  // ---- Easter and carnival ----
  (y) => {
    const e = easter(y);
    return [
      { name: 'Easter', startsOn: e, endsOn: shift(e, 1), countries: ['GLOBAL', ...WEST], kind: 'religious', baseScore: 85 },
      { name: 'Carnival & Mardi Gras', startsOn: shift(e, -52), endsOn: shift(e, -47), countries: ['US', 'DE', 'FR', 'IT', 'ES', 'NL'], kind: 'cultural', baseScore: 60 },
    ];
  },

  // ---- culture, awareness and national days ----
  fixed("International Women's Day", 3, 8, ['GLOBAL', ...WEST, 'SA', 'AE'], 'awareness', 76),
  fixed("St. Patrick's Day", 3, 17, ['US', 'GB', 'CA', 'AU'], 'cultural', 70),
  fixed('Earth Day', 4, 22, ['GLOBAL', ...WEST], 'awareness', 68),
  fixed('Cinco de Mayo', 5, 5, ['US'], 'cultural', 52),
  fixed('World Environment Day', 6, 5, ['GLOBAL'], 'awareness', 55),
  fixed('Juneteenth', 6, 19, ['US'], 'national', 45),
  fixed('Canada Day', 7, 1, ['CA'], 'national', 52),
  fixed('Independence Day (USA)', 7, 4, ['US'], 'national', 80),
  fixed('Bastille Day', 7, 14, ['FR'], 'national', 48),
  fixed('World Mental Health Day', 10, 10, ['GLOBAL'], 'awareness', 58),
  fixed('Day of the Dead (Día de los Muertos)', 11, 1, ['US'], 'cultural', 55, 2),
  fixed('Bonfire Night (Guy Fawkes Night)', 11, 5, ['GB'], 'cultural', 40),
  fixed('Veterans Day & Remembrance Day', 11, 11, ['US', 'GB', 'CA', 'AU'], 'national', 50),
  fixed("St. Nicholas' Day", 12, 6, ['DE', 'NL', 'FR'], 'cultural', 40),
  fixed('Saudi Founding Day', 2, 22, ['SA'], 'national', 50),
  fixed('Saudi National Day', 9, 23, ['SA'], 'national', 62),
  fixed('UAE National Day (Eid Al Etihad)', 12, 2, ['AE'], 'national', 50),
  fixed('Australia Day', 1, 26, ['AU'], 'national', 52),
  month('Black History Month (USA & Canada)', 2, ['US', 'CA'], 'awareness', 60),
  month('Black History Month (UK)', 10, ['GB'], 'awareness', 45),
  month('Pride Month', 6, ['US', 'GB', 'CA', 'AU', 'DE', 'FR', 'ES', 'NL'], 'awareness', 76),
  month('Mental Health Awareness Month', 5, ['US'], 'awareness', 50),
  month('Breast Cancer Awareness Month', 10, ['GLOBAL'], 'awareness', 60),
  month('Movember', 11, ['GLOBAL', ...ANGLO], 'awareness', 45),
  (y) => {
    // Advent starts on the 4th Sunday before Christmas
    const xmas = new Date(Date.UTC(y, 11, 25));
    const sundayBefore = shift(iso(y, 12, 25), -(xmas.getUTCDay() || 7));
    return [{ name: 'Advent season', startsOn: shift(sundayBefore, -21), endsOn: iso(y, 12, 24), countries: ['DE', 'NL', 'GB', 'FR', 'IT', 'ES'], kind: 'religious', baseScore: 55 }];
  },
  (y) => {
    // Oktoberfest ends on the first Sunday of October (or 3 October if that is later) and starts on a Saturday
    const endSunday = nthWeekday(y, 10, 0, 1);
    const end = endSunday < iso(y, 10, 3) ? iso(y, 10, 3) : endSunday;
    const start = shift(endSunday, -15);
    return [{ name: 'Oktoberfest', startsOn: start, endsOn: end, countries: ['DE', 'GLOBAL'], kind: 'cultural', baseScore: 62 }];
  },

  // ---- sports ----
  (y) => [{ name: 'Super Bowl Sunday', startsOn: nthWeekday(y, 2, 0, 2), countries: ['US'], kind: 'sports', baseScore: 70, note: 'Trademarked name: in your stock titles and keywords say "big game" or "American football final".' }],

  // ---- seasons (northern hemisphere; Australia uses 1 March / June / September / December) ----
  fixed('Spring season', 3, 20, NORTH, 'season', 74, 93),
  fixed('Summer season & holidays', 6, 21, NORTH, 'season', 76, 93),
  fixed('Autumn / Fall season', 9, 22, NORTH, 'season', 74, 90),
  fixed('Winter season', 12, 21, NORTH, 'season', 72, 89),
  fixed('Autumn season (Australia)', 3, 1, ['AU'], 'season', 45, 92),
  fixed('Winter season (Australia)', 6, 1, ['AU'], 'season', 45, 92),
  fixed('Spring season (Australia)', 9, 1, ['AU'], 'season', 48, 91),
  fixed('Summer season (Australia)', 12, 1, ['AU'], 'season', 55, 90),
  fixed('Back to School season', 8, 10, ['US', 'CA', 'GB', 'DE', 'FR', 'IT', 'ES', 'NL'], 'season', 84, 35),
  fixed('Back to School (Australia)', 1, 20, ['AU'], 'season', 45, 14),
  fixed('Graduation season', 5, 10, ['US', 'CA', 'GB', 'AU'], 'season', 64, 40),
  fixed('Wedding season', 5, 1, NORTH, 'season', 62, 153),
  fixed('Tax season (USA)', 1, 20, ['US'], 'season', 50, 86, 'Ends on Tax Day, 15 April.'),

  // ---- Islamic dates (Umm al-Qura) ----
  (y) =>
    hijri(y, 9, 1).map((d) => ({
      name: 'Ramadan',
      startsOn: d,
      endsOn: shift(d, 28),
      countries: ['SA', 'AE', 'GLOBAL', 'GB', 'US', 'FR', 'DE'],
      kind: 'religious' as const,
      baseScore: 80,
      note: MOON_NOTE,
    })),
  (y) => hijri(y, 10, 1).map((d) => ({ name: 'Eid al-Fitr', startsOn: d, endsOn: shift(d, 2), countries: ['SA', 'AE', 'GLOBAL', 'GB', 'US', 'FR', 'DE'], kind: 'religious' as const, baseScore: 78, note: MOON_NOTE })),
  (y) => hijri(y, 12, 10).map((d) => ({ name: 'Eid al-Adha', startsOn: d, endsOn: shift(d, 3), countries: ['SA', 'AE', 'GLOBAL', 'GB', 'US', 'FR', 'DE'], kind: 'religious' as const, baseScore: 70, note: MOON_NOTE })),
  (y) => hijri(y, 12, 8).map((d) => ({ name: 'Hajj season', startsOn: d, endsOn: shift(d, 5), countries: ['SA', 'GLOBAL'], kind: 'religious' as const, baseScore: 50, note: MOON_NOTE })),
  (y) => hijri(y, 1, 1).map((d) => ({ name: 'Islamic New Year', startsOn: d, countries: ['SA', 'AE', 'GLOBAL'], kind: 'religious' as const, baseScore: 40, note: MOON_NOTE })),

  // ---- Hanukkah (Hebrew calendar: starts 25 Kislev, the evening before this date) ----
  (y) =>
    findInYear(y, 'hebrew', (p) => p.day === 25 && /kislev/i.test(p.monthName)).map((d) => ({
      name: 'Hanukkah',
      startsOn: d,
      endsOn: shift(d, 7),
      countries: ['US', 'GB', 'CA', 'FR', 'AU'],
      kind: 'religious' as const,
      baseScore: 55,
      note: 'Starts at sunset the evening before.',
    })),
];

// All rule events that touch [from, to]
export function ruleEvents(from: string, to: string): RawEvent[] {
  const y0 = Number(from.slice(0, 4)) - 1;
  const y1 = Number(to.slice(0, 4));
  const out: RawEvent[] = [];
  for (let y = y0; y <= y1; y++) {
    for (const rule of RULES) {
      for (const ev of rule(y)) {
        const end = ev.endsOn ?? ev.startsOn;
        if (end >= from && ev.startsOn <= to) out.push(ev);
      }
    }
  }
  return out;
}

// Public holidays from Nager.Date that are worth more than a plain day off.
// Everything else from that list gets a low score by country count.
export const HOLIDAY_SCORES: Record<string, number> = {
  'memorial day': 55,
  'labor day': 52,
  'labour day': 45,
  'good friday': 60,
  'easter monday': 50,
  'martin luther king, jr. day': 42,
  "washington's birthday": 40,
  'columbus day': 30,
  'veterans day': 50,
  'whit monday': 30,
  'ascension day': 35,
  'all saints’ day': 35,
  "all saints' day": 35,
  'early may bank holiday': 35,
  'spring bank holiday': 35,
  'summer bank holiday': 40,
  'german unity day': 38,
  'kings day': 45,
  "king's day": 45,
  'anzac day': 42,
  'victoria day': 38,
  'civic holiday': 30,
  'chinese new year': 72,
  'lunar new year (chinese new year)': 72,
  'diwali (deepavali)': 62,
  'presidents day': 40,
  'chinese new year (spring festival)': 72,
  'deepavali': 60,
  'mid-autumn festival': 48,
  'dragon boat festival': 40,
};

// Names in the holiday list that are the same event as one of our rules
export const NAME_ALIASES: Record<string, string> = {
  'christmas day': 'christmas',
  "new year's day": "new year's eve & new year",
  'easter sunday': 'easter',
  'independence day': 'independence day (usa)',
  'thanksgiving day': 'thanksgiving (usa)',
  thanksgiving: 'thanksgiving (canada)',
  'canada day': 'canada day',
  'australia day': 'australia day',
  'saint patrick’s day': "st. patrick's day",
  "saint patrick's day": "st. patrick's day",
  'boxing day': 'boxing day sales',
  'st. stephen’s day': 'boxing day sales',
  'juneteenth national independence day': 'juneteenth',
  'juneteenth': 'juneteenth',
  'remembrance day': 'veterans day & remembrance day',
  'veterans day': 'veterans day & remembrance day',
  'chinese new year (spring festival)': 'lunar new year',
  'chinese new year': 'lunar new year',
  'deepavali': 'diwali',
  'bastille day': 'bastille day',
  'fête nationale': 'bastille day',
};

// Friendlier names for events that come from the China / Singapore lists
export const DISPLAY_NAMES: Record<string, string> = {
  'lunar new year': 'Lunar New Year (Chinese New Year)',
  diwali: 'Diwali (Deepavali)',
  'mid-autumn festival': 'Mid-Autumn Festival',
};
