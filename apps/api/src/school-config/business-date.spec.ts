import { localDate } from './business-date.js';

const on = (zone: string, instant: string) => localDate(zone, new Date(instant));

describe('the date at a school', () => {
  it('differs from the server’s around midnight', () => {
    expect(on('Africa/Accra', '2026-09-07T23:59:59Z')).toBe('2026-09-07');
    expect(on('Africa/Nairobi', '2026-09-07T20:59:59Z')).toBe('2026-09-07');
    expect(on('Africa/Nairobi', '2026-09-07T21:00:00Z')).toBe('2026-09-08');
    expect(on('America/New_York', '2026-09-08T03:59:59Z')).toBe('2026-09-07');
    expect(on('America/New_York', '2026-09-08T04:00:00Z')).toBe('2026-09-08');
    expect(on('Pacific/Kiritimati', '2026-12-31T10:00:00Z')).toBe('2027-01-01');
  });

  it('moves midnight with daylight saving', () => {
    // London: 00:00 is 00:00Z before the spring change and 23:00Z after it.
    expect(on('Europe/London', '2026-03-28T23:30:00Z')).toBe('2026-03-28');
    expect(on('Europe/London', '2026-03-29T23:30:00Z')).toBe('2026-03-30');
    expect(on('Europe/London', '2026-10-25T23:30:00Z')).toBe('2026-10-25');
    // New York: five hours behind in winter, four in summer.
    expect(on('America/New_York', '2026-03-08T04:30:00Z')).toBe('2026-03-07');
    expect(on('America/New_York', '2026-03-09T04:30:00Z')).toBe('2026-03-09');
    expect(on('America/New_York', '2026-11-02T04:30:00Z')).toBe('2026-11-01');
  });
});
