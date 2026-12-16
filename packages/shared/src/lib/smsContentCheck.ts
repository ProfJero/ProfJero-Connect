/**
 * Words and patterns that SMS content filters (our provider's and the
 * networks') commonly block, because scam messages lean on them. The
 * provider publishes no list, so this is a guide, not a guarantee: a
 * message without these words can still be refused, and one with them may
 * pass. Used to warn while composing and to explain a refusal.
 */
const RISKY: Array<{ re: RegExp; word: string; tip: string }> = [
  { re: /\brefund(s|ed|ing)?\b/i, word: 'refund', tip: 'say "your money has been returned" or "credited back"' },
  { re: /\brevers(al|ed|e)\b/i, word: 'reversal', tip: 'say "returned"' },
  { re: /\b(cash ?out|withdraw(al)?)\b/i, word: 'cash out', tip: 'avoid money-movement wording' },
  { re: /\b(pin|password|otp|passcode)\b/i, word: 'PIN / password', tip: 'never ask for or mention secret codes' },
  { re: /\b(win|won|winner|winning|prize|jackpot|lottery|lotto)\b/i, word: 'win / prize', tip: 'avoid prize wording' },
  { re: /\b(congratulations|congrats)\b/i, word: 'congratulations', tip: 'start with your business name instead' },
  { re: /\b(claim|redeem)\b/i, word: 'claim', tip: 'say "collect" or "use"' },
  { re: /\b(loan|credit offer|investment|invest|bitcoin|crypto|forex|double your)\b/i, word: 'loan / investment', tip: 'financial offers are often filtered' },
  { re: /\b(bet|betting|odds|stake)\b/i, word: 'betting', tip: 'betting content needs approval' },
  { re: /\b(free money|free cash|bonus|reward|gift ?card)\b/i, word: 'bonus / reward', tip: 'avoid giveaway wording' },
  { re: /\b(urgent(ly)?|act now|immediately|suspend(ed)?|blocked|verify your)\b/i, word: 'urgent / suspended', tip: 'scam-style urgency is filtered' },
  { re: /\b(click (here|the link)|tap here)\b/i, word: 'click here', tip: 'name the website instead' },
  { re: /\b(?:https?:\/\/|www\.)\S+|\b(bit\.ly|tinyurl|t\.co|goo\.gl|cutt\.ly)\b/i, word: 'link', tip: 'links (especially short links) are often filtered' },
];

export interface ContentRisk {
  word: string;
  tip: string;
}

/** Likely-filtered words found in a message (each listed once). */
export function findContentRisks(message: string): ContentRisk[] {
  const out: ContentRisk[] = [];
  for (const r of RISKY) if (r.re.test(message)) out.push({ word: r.word, tip: r.tip });
  return out;
}
