import { z } from 'zod';

/**
 * "Report a problem" on a delivered data order. One complaint per order.
 * The customer sees our own wording only; provider names never appear.
 */

export const ComplaintIssueSchema = z.enum(['not_received', 'partial', 'other']);
export type ComplaintIssue = z.infer<typeof ComplaintIssueSchema>;

/** received → checking → resolved; needs_reply while support waits on the customer. */
export const ComplaintStatusSchema = z.enum(['received', 'checking', 'needs_reply', 'resolved']);
export type ComplaintStatus = z.infer<typeof ComplaintStatusSchema>;

/**
 * How a complaint ended.
 * - provider_refunded: the provider confirmed it didn't arrive and refunded us; the order goes to Refunds needing action.
 * - confirmed_sent: the network confirms the data arrived.
 * - resent: it hadn't arrived and has now been sent to the number.
 * - closed: closed with the latest reply as the answer.
 */
export const ComplaintOutcomeSchema = z.enum(['provider_refunded', 'confirmed_sent', 'resent', 'closed']);
export type ComplaintOutcome = z.infer<typeof ComplaintOutcomeSchema>;

export const CreateComplaintInputSchema = z.object({
  issue: ComplaintIssueSchema.default('not_received'),
  details: z.string().trim().min(10, 'Tell us a little more (at least 10 characters).').max(1000),
  owingAirtime: z.boolean().default(false),
  owingBundle: z.boolean().default(false),
  owingMomo: z.boolean().default(false),
});
export type CreateComplaintInput = z.infer<typeof CreateComplaintInputSchema>;

export const ComplaintReplyInputSchema = z.object({
  message: z.string().trim().min(2).max(1000),
});

export const ComplaintOutcomeInputSchema = z.object({
  outcome: ComplaintOutcomeSchema,
  note: z.string().trim().min(3).max(500),
});

export const ComplaintNoteInputSchema = z.object({
  note: z.string().trim().min(2).max(500),
});

export interface ComplaintMessage {
  id: string;
  /** support: from the provider's support (shown as "ProfJero support"); you: the customer; team: our admin, shown to the customer. */
  from: 'support' | 'you' | 'team';
  message: string;
  at: string;
  /** Support asked the customer a question. */
  needsResponse?: boolean;
}

/** What the customer sees. */
export interface CustomerComplaint {
  orderId: string;
  status: ComplaintStatus;
  issue: ComplaintIssue;
  details: string;
  messages: ComplaintMessage[];
  outcome: ComplaintOutcome | null;
  outcomeText: string | null;
  canReply: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ComplaintView {
  complaint: CustomerComplaint | null;
  canReport: boolean;
  /** Last moment a report can be made (ISO), when it can. */
  reportUntil: string | null;
  /** Why it can't be reported, in the customer's words. */
  reason: string | null;
}

/** Admin view: adds the provider, its own status, notes and evidence. */
export interface AdminComplaint extends CustomerComplaint {
  ref: string | null;
  provider: string | null;
  providerLabel: string;
  providerComplaintId: string | null;
  providerStatus: string | null;
  /** No provider API (EliteDataGH, or the provider refused it): handled by hand. */
  manual: boolean;
  manualReason: string | null;
  providerError: string | null;
  owing: { airtime: boolean; bundle: boolean; momo: boolean };
  evidence: Array<{ url: string; at: string | null }>;
  notes: Array<{ by: string; note: string; at: string }>;
  network: string;
  bundleLabel: string;
  recipientNumber: string;
  deliveredAt: string | null;
  customer: string;
  lastProviderUpdateAt: string | null;
  alertedAt: string | null;
}
