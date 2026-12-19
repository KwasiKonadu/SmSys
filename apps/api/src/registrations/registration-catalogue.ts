/**
 * What a registration may contain, as data. Types, schemes and document kinds
 * are keys, not database enums, so adding a country or a kind of school means
 * adding entries here, with no migration.
 */

export const SCHOOL_TYPES = [
  'pre_school',
  'primary',
  'junior_high',
  'senior_high',
  'basic', // primary and junior high together, common in Ghana
  'combined',
  'vocational',
  'international',
  'other',
] as const;

export const OWNERSHIP_TYPES = ['private', 'public', 'mission', 'community', 'other'] as const;

export const DOCUMENT_TYPES = {
  school_registration_certificate: 'School registration or approval certificate',
  representative_id: "Registrant's identification",
  business_registration: 'Business or organisation registration',
  proof_of_address: 'Proof of school address',
  authorization_letter: 'Letter authorising the registrant to act for the school',
  other: 'Other supporting document',
} as const;
export type DocumentType = keyof typeof DOCUMENT_TYPES;

/** Issuers of registration numbers. A scheme may apply to certain countries only. */
export const IDENTIFIER_SCHEMES: Record<string, { label: string; countries?: string[] }> = {
  'gh.ges': { label: 'Ghana Education Service registration number', countries: ['GH'] },
  'gh.registrar_general': { label: 'Registrar General business number', countries: ['GH'] },
  'gh.tin': { label: 'Ghana Revenue Authority TIN', countries: ['GH'] },
  other: { label: 'Other registration number' },
};

export interface CountryRules {
  /** Document types a registration must have, accepted, before approval. None at present. */
  requiredDocuments: DocumentType[];
}

const DEFAULT_RULES: CountryRules = {
  requiredDocuments: [],
};

/** Country-specific rules. Countries without an entry use the default. */
const COUNTRY_RULES: Record<string, CountryRules> = {
  GH: { requiredDocuments: [] },
};

export const rulesFor = (countryCode: string): CountryRules => COUNTRY_RULES[countryCode] ?? DEFAULT_RULES;

export const isSchemeAllowed = (scheme: string, countryCode: string) => {
  const definition = IDENTIFIER_SCHEMES[scheme];
  return !!definition && (!definition.countries || definition.countries.includes(countryCode));
};

/** Lower-case, punctuation- and space-free: "St. Mary's  School" matches "st marys school". */
export const nameKeyOf = (name: string) =>
  name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export const identifierKeyOf = (value: string) =>
  value.normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');

export const DOCUMENT_LIMITS = {
  maxBytes: 5 * 1024 * 1024,
  maxPerRegistration: 20,
  /** Content types accepted, with the bytes each must begin with. */
  signatures: {
    'application/pdf': [0x25, 0x50, 0x44, 0x46, 0x2d],
    'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'image/jpeg': [0xff, 0xd8, 0xff],
  } as Record<string, number[]>,
};
