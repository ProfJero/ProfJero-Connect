import { z } from 'zod';

/**
 * ProfJero's own SMS content rules (editable in admin → Settings → SMS).
 *
 * They only target genuinely risky wording — phishing, impersonating
 * banks / networks / government, and scams. Ordinary business words
 * ("data bundle", "refund", "order", "delivery", links to our own site)
 * never match the defaults.
 *
 * Matching: case-insensitive, whole words; a phrase matches with any
 * spacing between its words. A term with a dot (e.g. "bit.ly") matches
 * anywhere in the text.
 */

export const ContentRuleSchema = z.object({
  id: z.string().trim().min(1).max(40).regex(/^[a-z0-9_-]+$/i),
  label: z.string().trim().min(1).max(80),
  /** Words or phrases; any one matching triggers the rule. */
  terms: z.array(z.string().trim().min(2).max(80)).min(1).max(100),
  /** block = refuse the send; warn = show a warning, still send. */
  action: z.enum(['block', 'warn']),
  enabled: z.boolean(),
});
export type ContentRule = z.infer<typeof ContentRuleSchema>;

export const ContentRulesSchema = z.array(ContentRuleSchema).max(50);

export const DEFAULT_CONTENT_RULES: ContentRule[] = [
  {
    id: 'phishing',
    label: 'Asks for a PIN, password or code',
    action: 'block',
    enabled: true,
    terms: [
      'send your pin', 'your momo pin', 'enter your pin', 'share your pin', 'confirm your pin',
      'your password', 'send your otp', 'share your otp', 'tell us your otp', 'verification code to us',
      'verify your account', 'update your account details', 'confirm your account details',
      'account will be suspended', 'account has been suspended', 'account will be blocked', 'account has been blocked',
    ],
  },
  {
    id: 'impersonation',
    label: 'Pretends to be a bank, network or government body',
    action: 'block',
    enabled: true,
    terms: [
      'this is mtn', 'mtn momo team', 'mtn customer service', 'from mtn ghana', 'this is telecel', 'telecel customer care',
      'this is airteltigo', 'airteltigo customer care', 'bank of ghana', 'ghana revenue authority', 'gra officer',
      'ghana police service', 'national communications authority', 'nca officer', 'your bank manager',
    ],
  },
  {
    id: 'scam',
    label: 'Prize, lottery or money-doubling scam',
    action: 'block',
    enabled: true,
    terms: [
      'you have won', "you've won", 'you are a winner', 'claim your prize', 'lottery winner', 'won a lottery',
      'double your money', 'send money to receive', 'pay a fee to receive', 'processing fee to claim',
      'wrongly sent money', 'sent money to your number by mistake', 'reverse the money',
    ],
  },
  {
    id: 'short-links',
    label: 'Shortened link (hides where it goes)',
    action: 'warn',
    enabled: true,
    terms: ['bit.ly', 'tinyurl.com', 'cutt.ly', 'goo.gl', 'is.gd', 'rb.gy', 't.ly'],
  },
];

export interface ContentRuleMatch {
  ruleId: string;
  label: string;
  action: 'block' | 'warn';
  term: string;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function termRegex(term: string): RegExp {
  const t = term.trim().toLowerCase();
  if (t.includes('.')) return new RegExp(esc(t), 'i');
  const body = t.split(/\s+/).map(esc).join('\\s+');
  const start = /^\w/.test(t) ? '\\b' : '';
  const end = /\w$/.test(t) ? '\\b' : '';
  return new RegExp(`${start}${body}${end}`, 'i');
}

/** Normalise curly quotes so "you’ve won" matches "you've won". */
const normalise = (text: string) => text.replace(/[\u2018\u2019\u201B]/g, "'").replace(/[\u201C\u201D]/g, '"');

/** Every enabled rule the text matches (first matching term per rule). */
export function matchContentRules(text: string, rules: ContentRule[]): ContentRuleMatch[] {
  const t = normalise(text);
  const out: ContentRuleMatch[] = [];
  for (const r of rules) {
    if (!r.enabled) continue;
    const term = r.terms.find((x) => termRegex(x).test(t));
    if (term) out.push({ ruleId: r.id, label: r.label, action: r.action, term });
  }
  return out;
}

/** The customer-facing sentence for a blocked message. */
export function describeContentBlock(m: ContentRuleMatch): string {
  return `Blocked by ProfJero content rules: ${m.label} (matched "${m.term}").`;
}
