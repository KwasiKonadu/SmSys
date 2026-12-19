import {
  identifierKeyOf,
  isSchemeAllowed,
  nameKeyOf,
  rulesFor,
  SCHOOL_TYPES,
} from './registration-catalogue.js';
import { matchesSignature, safeFileName } from './registration-documents.service.js';
import { approveSchema, documentUploadQuery, registrationDetailsSchema, reviewDocumentSchema } from './registration-schemas.js';

describe('registration catalogue', () => {
  it('matches the same school however it is spelled', () => {
    expect(nameKeyOf("St. Mary's  Academy")).toBe(nameKeyOf('st marys academy'));
    expect(nameKeyOf('Ａccra Ｂright')).toBe('accrabright'); // full-width letters
    expect(nameKeyOf('École Française')).toBe('écolefrançaise');
    expect(nameKeyOf('Accra Academy')).not.toBe(nameKeyOf('Accra Academy Junior'));
  });

  it('matches the same identifier however it is typed', () => {
    expect(identifierKeyOf(' ges/2024/0042 ')).toBe('GES20240042');
    expect(identifierKeyOf('GES 2024-0042')).toBe('GES20240042');
    expect(identifierKeyOf('---')).toBe('');
  });

  it('knows which identifier schemes apply to which country', () => {
    expect(isSchemeAllowed('gh.ges', 'GH')).toBe(true);
    expect(isSchemeAllowed('gh.ges', 'NG')).toBe(false);
    expect(isSchemeAllowed('other', 'NG')).toBe(true);
    expect(isSchemeAllowed('made.up', 'GH')).toBe(false);
  });

  it('has rules for any country, defaulting where none are defined', () => {
    expect(rulesFor('GH').requiredDocuments).toEqual([]);
    expect(rulesFor('KE')).toEqual(rulesFor('XX'));
    expect(SCHOOL_TYPES).toContain('basic');
  });
});

describe('uploaded files', () => {
  it.each([
    ['../../etc/passwd', 'passwd'],
    ['C:\\Users\\x\\id card.pdf', 'id card.pdf'],
    ['a"b<c>d.pdf', 'abcd.pdf'],
    ['\u0000\u001f', 'document'],
    ['', 'document'],
    ['x'.repeat(300), 'x'.repeat(120)],
  ])('reduces the file name %j to %j', (input, expected) => {
    expect(safeFileName(input)).toBe(expected);
  });

  it('accepts only bytes that begin as their type requires', () => {
    expect(matchesSignature('application/pdf', Buffer.from('%PDF-1.7 ...'))).toBe(true);
    expect(matchesSignature('application/pdf', Buffer.from('<html>'))).toBe(false);
    expect(matchesSignature('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(matchesSignature('image/png', Buffer.from([0xff, 0xd8, 0xff]))).toBe(false);
    expect(matchesSignature('text/html', Buffer.from('<html>'))).toBe(false);
    expect(matchesSignature('application/pdf', Buffer.alloc(0))).toBe(false);
  });
});

describe('registration input', () => {
  it('turns blank text into "clear this field" and trims the rest', () => {
    const parsed = registrationDetailsSchema.parse({ name: '  Bright School ', town: '   ', countryCode: 'gh' });
    expect(parsed).toEqual({ name: 'Bright School', town: null, countryCode: 'GH' });
  });

  it('refuses fields it does not know, so a request cannot set status or ownership', () => {
    for (const field of ['status', 'schoolId', 'registrantUserId', 'liveKey', 'reviewerUserId', 'id']) {
      expect(registrationDetailsSchema.safeParse({ [field]: 'x' }).success, field).toBe(false);
    }
  });

  it('requires a reason with a rejected document, and not with an accepted one', () => {
    expect(reviewDocumentSchema.safeParse({ status: 'ACCEPTED' }).success).toBe(true);
    expect(reviewDocumentSchema.safeParse({ status: 'REJECTED' }).success).toBe(false);
    expect(reviewDocumentSchema.safeParse({ status: 'REJECTED', note: 'Illegible scan' }).success).toBe(true);
  });

  it('describes the primary administrator choice unambiguously', () => {
    expect(approveSchema.safeParse({ primaryAdministrator: { kind: 'registrant' } }).success).toBe(true);
    expect(approveSchema.safeParse({ primaryAdministrator: { kind: 'registrant', email: 'a@b.test' } }).success).toBe(false);
    expect(approveSchema.safeParse({ primaryAdministrator: { kind: 'person', fullName: 'Ama Mensah', email: 'ama@example.test' } }).success).toBe(true);
    expect(approveSchema.safeParse({ primaryAdministrator: { kind: 'person', email: 'ama@example.test' } }).success).toBe(false);
  });

  it('knows the document types', () => {
    expect(documentUploadQuery.safeParse({ type: 'representative_id', fileName: 'id.png' }).success).toBe(true);
    expect(documentUploadQuery.safeParse({ type: 'selfie', fileName: 'id.png' }).success).toBe(false);
  });
});
