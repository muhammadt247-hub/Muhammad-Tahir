import { describe, expect, it } from 'vitest';
import { easter, nthWeekday, ruleEvents } from '@/lib/opportunities/rules';
import { mergeEvents, similarNames, slugFor, validateAiEvent } from '@/lib/opportunities/merge';
import { demandFor, prepStatus } from '@/lib/opportunities/types';

const find = (name: string, from: string, to: string) => ruleEvents(from, to).filter((e) => e.name === name).map((e) => e.startsOn);

describe('calendar rules', () => {
  it('dates Easter correctly', () => {
    expect(easter(2026)).toBe('2026-04-05');
    expect(easter(2027)).toBe('2027-03-28');
    expect(easter(2028)).toBe('2028-04-16');
  });

  it('finds nth and last weekdays', () => {
    expect(nthWeekday(2026, 11, 4, 4)).toBe('2026-11-26'); // US Thanksgiving 2026
    expect(nthWeekday(2027, 5, 1, -1)).toBe('2027-05-31'); // Memorial Day 2027
  });

  it('knows the big shopping days', () => {
    expect(find('Black Friday', '2026-01-01', '2027-12-31')).toEqual(['2026-11-27', '2027-11-26']);
    expect(find('Cyber Monday', '2027-01-01', '2027-12-31')).toEqual(['2027-11-29']);
    expect(find("Mother's Day", '2027-01-01', '2027-12-31')).toEqual(['2027-05-09']);
    expect(find("Mother's Day (Mothering Sunday, UK)", '2027-01-01', '2027-12-31')).toEqual(['2027-03-07']);
    expect(find('Super Bowl Sunday', '2027-01-01', '2027-12-31')).toEqual(['2027-02-14']);
  });

  it('dates Islamic and Hebrew events from their calendars', () => {
    expect(find('Ramadan', '2027-01-01', '2027-12-31')).toEqual(['2027-02-08']);
    expect(find('Eid al-Fitr', '2027-01-01', '2027-12-31')).toEqual(['2027-03-09']);
    expect(find('Hanukkah', '2026-01-01', '2026-12-31')).toEqual(['2026-12-05']);
  });

  it('dates Oktoberfest', () => {
    const ok = ruleEvents('2028-01-01', '2028-12-31').find((e) => e.name === 'Oktoberfest');
    expect([ok?.startsOn, ok?.endsOn]).toEqual(['2028-09-16', '2028-10-03']);
  });
});

describe('merging and duplicates', () => {
  it('joins a public holiday into the rule event and its countries', () => {
    const rules = ruleEvents('2026-12-20', '2026-12-31');
    const merged = mergeEvents(rules, [
      { name: 'Christmas Day', startsOn: '2026-12-25', countries: ['SA'], kind: 'holiday', baseScore: 25 },
      { name: 'Christmas Day', startsOn: '2026-12-25', countries: ['DE'], kind: 'holiday', baseScore: 25 },
    ]);
    const xmas = merged.filter((e) => e.name === 'Christmas');
    expect(xmas).toHaveLength(1);
    expect(xmas[0].countries).toContain('SA');
    expect(merged.some((e) => e.name === 'Christmas Day')).toBe(false);
  });

  it('merges the same holiday from several countries and scores it', () => {
    const merged = mergeEvents([], [
      { name: 'Good Friday', startsOn: '2027-03-26', countries: ['GB'], kind: 'holiday', baseScore: 25 },
      { name: 'Good Friday', startsOn: '2027-03-26', countries: ['AU'], kind: 'holiday', baseScore: 25 },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].countries).toEqual(['GB', 'AU']);
    expect(merged[0].baseScore).toBe(63);
  });

  it('keeps one Lunar New Year when two lists give it', () => {
    const merged = mergeEvents([], [
      { name: 'Chinese New Year (Spring Festival)', startsOn: '2027-02-06', countries: ['GLOBAL'], kind: 'cultural', baseScore: 25 },
      { name: 'Chinese New Year', startsOn: '2027-02-06', countries: ['US'], kind: 'cultural', baseScore: 25 },
      { name: 'Chinese New Year', startsOn: '2027-02-08', countries: ['GB'], kind: 'cultural', baseScore: 25 },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].name).toBe('Lunar New Year (Chinese New Year)');
    expect(merged[0].countries).toEqual(['GLOBAL', 'US', 'GB']);
  });

  it('recognises similar names', () => {
    expect(similarNames('Diwali', 'Diwali Festival')).toBe(true);
    expect(similarNames('Lunar New Year', 'Chinese New Year')).toBe(true);
    expect(similarNames('Earth Day', 'Halloween')).toBe(false);
    expect(slugFor("St. Patrick's Day", '2027-03-17')).toBe('st-patrick-s-day-2027-03-17');
  });

  it('checks events found by the AI', () => {
    const win = { from: '2027-01-01', to: '2027-12-31' };
    const existing = [{ name: 'Diwali (Deepavali)', startsOn: '2027-10-28' }];
    expect(validateAiEvent({ name: 'Diwali', date: '2027-10-29', countries: ['GB'] }, existing, win)).toBeNull(); // duplicate
    expect(validateAiEvent({ name: 'Holi', date: '2027-02-30', countries: ['GB'] }, existing, win)).toBeNull(); // bad date
    expect(validateAiEvent({ name: 'Holi', date: '2027-03-22', countries: ['XX'] }, existing, win)).toBeNull(); // no market
    const ok = validateAiEvent({ name: 'Holi', date: '2027-03-22', countries: ['uk', 'US'], kind: 'religious', score: 99 }, existing, win);
    expect(ok?.countries).toEqual(['US', 'GB']);
    expect(ok?.baseScore).toBe(85); // AI scores are capped until checked
    expect(ok?.verified).toBe(false);
  });
});

describe('scores and upload windows', () => {
  it('turns a score into a demand level', () => {
    expect([demandFor(85), demandFor(60), demandFor(45), demandFor(10)]).toEqual(['Very High', 'High', 'Medium', 'Low']);
  });

  it('tells when to upload', () => {
    const ev = { startsOn: '2027-02-14', endsOn: null, insight: null };
    expect(prepStatus(ev, '2026-10-01').stage).toBe('early');
    expect(prepStatus(ev, '2026-12-01').stage).toBe('upload-now');
    expect(prepStatus(ev, '2027-01-20').stage).toBe('last-call');
    expect(prepStatus(ev, '2027-02-01').stage).toBe('too-late');
    expect(prepStatus(ev, '2027-02-14').stage).toBe('live');
    expect(prepStatus(ev, '2027-02-20').stage).toBe('past');
  });
});

describe('checking the AI analysis', () => {
  it('keeps only valid fields and blends the score', async () => {
    const { cleanInsight } = await import('@/lib/opportunities/insight');
    const out = cleanInsight(
      {
        score: 150,
        trend: 'rocketing',
        why: 'Big gifting moment.',
        content: [
          { type: 'vector', ideas: ['heart pattern', '', 'love letter icons'] },
          { type: 'hologram', ideas: ['nope'] },
          { type: 'vector', ideas: ['duplicate type'] },
        ],
        categories: [{ name: 'Lifestyle', score: 90, ideas: ['couple dinner'] }, { name: 'Made Up', score: 99, ideas: [] }],
        upload: { startDaysBefore: 400, endDaysBefore: 1, note: 'early' },
        quantity: { total: 9999, mix: 'mostly vectors' },
        keywords: ['Valentine', 'LOVE'],
      },
      90,
    );
    expect(out?.score).toBe(97); // 100 * 0.7 + 90 * 0.3
    expect(out?.demand).toBe('Very High');
    expect(out?.trend).toBe('steady');
    expect(out?.content).toEqual([{ type: 'vector', ideas: ['heart pattern', 'love letter icons'] }]);
    expect(out?.categories.map((c) => c.name)).toEqual(['Lifestyle']);
    expect(out?.upload).toEqual({ startDaysBefore: 180, endDaysBefore: 3, note: 'early' });
    expect(out?.quantity.total).toBe(500);
    expect(out?.keywords).toEqual(['valentine', 'love']);
  });

  it('rejects an answer with no score or ideas', async () => {
    const { cleanInsight } = await import('@/lib/opportunities/insight');
    expect(cleanInsight({ content: [] }, 50)).toBeNull();
    expect(cleanInsight({ score: 50, content: [] }, 50)).toBeNull();
    expect(cleanInsight('nonsense', 50)).toBeNull();
  });
});
