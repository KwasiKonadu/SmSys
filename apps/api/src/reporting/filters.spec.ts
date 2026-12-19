import { ENUM_OPTIONS, FILTER_LABELS, reportFilters, words } from './filters.js';

describe('report filters', () => {
  it('labels every filter and offers only values the filter accepts', () => {
    expect(Object.keys(FILTER_LABELS).sort()).toEqual(Object.keys(reportFilters.shape).sort());
    for (const [key, values] of Object.entries(ENUM_OPTIONS)) {
      for (const value of values) expect(reportFilters.safeParse({ [key]: value }).success, `${key}=${value}`).toBe(true);
      expect(reportFilters.safeParse({ [key]: 'SOMETHING_ELSE' }).success, key).toBe(false);
    }
  });

  it('refuses unknown filters and malformed values', () => {
    for (const bad of [{ schoolId: 'x' }, { from: '2026-02-30' }, { unitId: '1 OR 1=1' }, { minAbsences: 0 }, { student: '   ' }]) {
      expect(reportFilters.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(reportFilters.parse({ minAbsences: '3', student: ' A-1 ' })).toEqual({ minAbsences: 3, student: 'A-1' });
  });

  it('writes stored values as words', () => {
    expect(words('PARTIALLY_PAID')).toBe('Partially paid');
  });
});
