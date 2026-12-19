/** Starting values for a school's regional settings, by country. A school confirms or changes them. */
export interface RegionalDefaults {
  timeZone: string;
  currencyCode: string;
  locale: string;
  dateFormat: string;
}

export const DATE_FORMATS = ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'D MMM YYYY'] as const;

const DEFAULTS: Record<string, RegionalDefaults> = {
  GH: { timeZone: 'Africa/Accra', currencyCode: 'GHS', locale: 'en-GH', dateFormat: 'DD/MM/YYYY' },
  NG: { timeZone: 'Africa/Lagos', currencyCode: 'NGN', locale: 'en-NG', dateFormat: 'DD/MM/YYYY' },
  KE: { timeZone: 'Africa/Nairobi', currencyCode: 'KES', locale: 'en-KE', dateFormat: 'DD/MM/YYYY' },
  UG: { timeZone: 'Africa/Kampala', currencyCode: 'UGX', locale: 'en-UG', dateFormat: 'DD/MM/YYYY' },
  TZ: { timeZone: 'Africa/Dar_es_Salaam', currencyCode: 'TZS', locale: 'en-TZ', dateFormat: 'DD/MM/YYYY' },
  ZA: { timeZone: 'Africa/Johannesburg', currencyCode: 'ZAR', locale: 'en-ZA', dateFormat: 'YYYY-MM-DD' },
  GB: { timeZone: 'Europe/London', currencyCode: 'GBP', locale: 'en-GB', dateFormat: 'DD/MM/YYYY' },
  US: { timeZone: 'America/New_York', currencyCode: 'USD', locale: 'en-US', dateFormat: 'MM/DD/YYYY' },
};

const FALLBACK: RegionalDefaults = { timeZone: 'UTC', currencyCode: 'USD', locale: 'en', dateFormat: 'YYYY-MM-DD' };

export const regionalDefaultsFor = (countryCode: string): RegionalDefaults => DEFAULTS[countryCode] ?? FALLBACK;

const zones = new Set<string>([...Intl.supportedValuesOf('timeZone'), 'UTC']);
export const isTimeZone = (value: string) => zones.has(value);
export const isLocale = (value: string) => {
  try {
    return Intl.getCanonicalLocales(value).length === 1;
  } catch {
    return false;
  }
};
