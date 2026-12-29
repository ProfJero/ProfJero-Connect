/** True when a search box holds one whole order reference (PJD-2612-0001) or long order ID (pjd_…). */
export function isExactOrderTerm(input: string, idPrefix: string, refPrefix: string): boolean {
  const s = input.trim();
  if (s.toLowerCase().startsWith(idPrefix) && s.length >= idPrefix.length + 12) return true;
  return new RegExp(`^${refPrefix}[\\s-]?\\d{4}[\\s-]?\\d{4,}$`, 'i').test(s);
}
