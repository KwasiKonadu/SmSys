import { emailHtml, fill, maskDestination, normalizePhone, render, retryDelayMs } from './render.js';

describe('notification rendering', () => {
  it('fills once, so a value cannot add placeholders or line breaks to a subject', () => {
    expect(fill('Hi {{a}}', { a: '{{b}}', b: 'x' })).toBe('Hi {{b}}');
    expect(render('EMAIL', { subject: 'Re {{a}}', body: '{{a}}' }, { a: 'x\r\nBcc: evil' }).subject).toBe('Re x Bcc: evil');
    expect(render('SMS', { subject: 's', body: 'line\nline ' + 'x'.repeat(600) }, {}).body).toHaveLength(480);
  });

  it('escapes HTML for email', () => {
    expect(emailHtml('<script>"a"</script>\nb')).toBe('<p>&lt;script&gt;&quot;a&quot;&lt;/script&gt;<br>b</p>');
  });

  it('normalizes phone numbers only when it can be sure', () => {
    expect(normalizePhone('024 123 4567', 'GH')).toBe('+233241234567');
    expect(normalizePhone('+44 (20) 7946-0958', 'GH')).toBe('+442079460958');
    expect(normalizePhone('00233241234567', 'GH')).toBe('+233241234567');
    expect(normalizePhone('0241234567', 'ZZ')).toBeNull();
    expect(normalizePhone('12', 'GH')).toBeNull();
    expect(normalizePhone(null, 'GH')).toBeNull();
  });

  it('bounds retries with growing delays, masks addresses', () => {
    expect([1, 2, 3, 4, 5].map(retryDelayMs)).toEqual([60_000, 300_000, 1_800_000, 7_200_000, null]);
    expect(maskDestination('ama@example.com')).toBe('a***@example.com');
    expect(maskDestination('+233241234567')).toBe('***567');
  });
});
