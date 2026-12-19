import { bandProblems, calculate, gradeFor, overallTotal, type CalcBand, type CalcComponent, type CalcScore } from './exam-calculation.js';

const bands: CalcBand[] = [
  { label: 'F', description: 'Fail', minScore: '0', gradePoints: '0', remark: null },
  { label: 'C', description: null, minScore: '50', gradePoints: '2', remark: 'Fair' },
  { label: 'A', description: 'Excellent', minScore: '80', gradePoints: '4', remark: null },
];
const components: CalcComponent[] = [
  { id: 'ca', name: 'Class assessment', maxScore: '40', weight: '30' },
  { id: 'ex', name: 'Examination', maxScore: '100', weight: '70' },
];
const scores = (entries: Record<string, CalcScore>) => new Map(Object.entries(entries));

describe('calculate', () => {
  it('weights each component by its share and grades the total', () => {
    const r = calculate(components, scores({ ca: { state: 'ENTERED', score: '30' }, ex: { state: 'ENTERED', score: '80' } }), 'INCOMPLETE', bands);
    expect(r).toMatchObject({ complete: true, total: '78.50', grade: { label: 'C', points: '2', remark: 'Fair' } });
    expect(r.breakdown.map((b) => b.contribution)).toEqual(['22.50', '56.00']);
  });

  it('never treats a missing score as zero', () => {
    const r = calculate(components, scores({ ex: { state: 'ENTERED', score: '90' } }), 'ZERO', bands);
    expect(r).toMatchObject({ complete: false, total: null, grade: null });
    expect(r.reasons).toEqual(['Class assessment: score not yet entered']);
    expect(r.breakdown[0]).toMatchObject({ state: 'NOT_ENTERED', treatment: 'MISSING' });
  });

  it('follows the absence policy', () => {
    const absent = scores({ ca: { state: 'ABSENT', score: null }, ex: { state: 'ENTERED', score: '100' } });
    expect(calculate(components, absent, 'ZERO', bands)).toMatchObject({ complete: true, total: '70.00' });
    expect(calculate(components, absent, 'EXCLUDE', bands)).toMatchObject({ complete: true, total: '100.00', grade: { label: 'A' } });
    const blocked = calculate(components, absent, 'INCOMPLETE', bands);
    expect(blocked.complete).toBe(false);
    expect(blocked.reasons[0]).toContain('absent');
  });

  it('leaves exempt components out and re-scales the rest', () => {
    const r = calculate(components, scores({ ca: { state: 'EXEMPT', score: null }, ex: { state: 'ENTERED', score: '55' } }), 'INCOMPLETE', bands);
    expect(r).toMatchObject({ complete: true, total: '55.00', grade: { label: 'C' } });
    expect(r.breakdown[0]).toMatchObject({ treatment: 'LEFT_OUT', contribution: null });
  });

  it('is incomplete when nothing is left to score', () => {
    const r = calculate(components, scores({ ca: { state: 'EXEMPT', score: null }, ex: { state: 'EXEMPT', score: null } }), 'INCOMPLETE', bands);
    expect(r).toMatchObject({ complete: false, total: null });
    expect(r.reasons[0]).toContain('No component is left to score');
  });

  it('rounds half up to two decimals and grades on the rounded total', () => {
    const one: CalcComponent[] = [{ id: 'a', name: 'Test', maxScore: '3', weight: '100' }];
    expect(calculate(one, scores({ a: { state: 'ENTERED', score: '2' } }), 'ZERO', bands).total).toBe('66.67');
    expect(calculate(one, scores({ a: { state: 'ENTERED', score: '2.4' } }), 'ZERO', bands).total).toBe('80.00');
    expect(calculate(one, scores({ a: { state: 'ENTERED', score: '2.4' } }), 'ZERO', bands).grade?.label).toBe('A');
  });

  it('is reproducible: the same inputs always give the same output', () => {
    const input = scores({ ca: { state: 'ENTERED', score: '33.3' }, ex: { state: 'ENTERED', score: '71.7' } });
    expect(calculate(components, input, 'ZERO', bands)).toEqual(calculate(components, input, 'ZERO', [...bands].reverse()));
  });
});

describe('grading helpers', () => {
  it('finds the band whose range holds the total, at the boundaries', () => {
    expect(gradeFor('0', bands)?.label).toBe('F');
    expect(gradeFor('49.99', bands)?.label).toBe('F');
    expect(gradeFor('50', bands)?.label).toBe('C');
    expect(gradeFor('100', bands)?.label).toBe('A');
  });
  it('rejects bands that leave a gap at the bottom or repeat', () => {
    expect(bandProblems([{ label: 'A', minScore: '10' }])).toContain('The lowest band must start at 0');
    expect(bandProblems([{ label: 'A', minScore: '0' }, { label: 'a', minScore: '0' }]).length).toBe(2);
    expect(bandProblems([{ label: 'A', minScore: '0' }, { label: 'B', minScore: '100' }])[0]).toContain('below 100');
    expect(bandProblems([{ label: 'A', minScore: '0' }, { label: 'B', minScore: '50' }])).toEqual([]);
  });
  it('averages subject totals', () => {
    expect(overallTotal(['70.00', '80.00', '91.00'])).toBe('80.33');
    expect(overallTotal([])).toBeNull();
  });
});
