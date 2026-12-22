/**
 * Who runs the platform, as shown on the Terms, Privacy Policy and site
 * footer. Settings → General overrides each value; these are the
 * fallbacks (and what the pre-built legal pages show before the live
 * values load).
 */
export interface BusinessDetails {
  legalName: string;
  tradingName: string;
  address: string;
  phone: string;
  email: string;
  /** null until set in Settings → General. */
  registrationNumber: string | null;
}

export const BUSINESS_DEFAULTS: BusinessDetails = {
  legalName: 'ProfJero Digital Studio',
  tradingName: 'ProfJero Connect',
  address: 'Cape Coast, Ghana',
  phone: '0531207256',
  email: 'profjero.org@gmail.com',
  registrationNumber: null,
};

/** "ProfJero Digital Studio (trading as ProfJero Connect)" */
export function businessDisplayName(b: Pick<BusinessDetails, 'legalName' | 'tradingName'>): string {
  return b.legalName === b.tradingName ? b.legalName : `${b.legalName} (trading as ${b.tradingName})`;
}

/** "Cape Coast,Ghana" → "Cape Coast, Ghana": one space after each comma, single spaces, no trailing full stop. */
export function tidyAddress(v: string): string {
  return v.replace(/\s*,\s*/g, ', ').replace(/\s{2,}/g, ' ').trim().replace(/[,.\s]+$/, '');
}
