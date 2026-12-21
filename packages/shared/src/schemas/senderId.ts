import { z } from 'zod';

// ----- Validation -----

/**
 * Sender ID values follow Arkesel's rule: 1-11 characters, spaces count.
 * Allowed: letters, digits, underscore, hyphen, space. Leading/trailing
 * whitespace is trimmed before validation.
 */
export const SenderIdValueSchema = z
  .string()
  .transform((v) => v.trim())
  .refine((v) => v.length >= 1 && v.length <= 11, {
    message: 'Sender ID must be 1-11 characters (spaces count).',
  })
  .refine((v) => /^[A-Za-z0-9_\- ]+$/.test(v), {
    message:
      'Sender ID may only contain letters, numbers, spaces, hyphens, and underscores.',
  });

export const SenderIdValueStatusSchema = z.enum([
  'pending',
  'approved',
  'rejected',
]);
export type SenderIdValueStatus = z.infer<typeof SenderIdValueStatusSchema>;

export const SenderIdAssignmentStatusSchema = z.enum([
  'pending',
  'approved',
  'rejected',
  'revoked',
]);
export type SenderIdAssignmentStatus = z.infer<
  typeof SenderIdAssignmentStatusSchema
>;

// ----- Entities -----

export const SenderIdSchema = z.object({
  value: z.string(),
  status: SenderIdValueStatusSchema,
  requestedByProjectId: z.string().nullable(),
  requestedAt: z.string().datetime(),
  approvedAt: z.string().datetime().nullable(),
  approvedByAdminUid: z.string().nullable(),
  rejectedAt: z.string().datetime().nullable(),
  rejectedByAdminUid: z.string().nullable(),
  rejectionReason: z.string().nullable(),
  /**
   * Registration with our SMS provider. Since late 2026 the provider
   * reviews every Sender ID itself and refuses messages from a name it
   * hasn't approved, whatever we decided. null = not checked yet (older
   * records); the background job registers or looks them up.
   */
  providerRegistration: z
    .object({
      status: z.enum(['pending', 'approved', 'rejected', 'block', 'portal', 'error']),
      message: z.string().nullable(),
      comment: z.string().nullable(),
      submittedAt: z.string().nullable(),
      reviewedAt: z.string().nullable(),
      checkedAt: z.string(),
      /** The provider's own status word, as received (for diagnosing the mapping). */
      raw: z.string().nullable().optional(),
      /**
       * Set by an admin. The background sync keeps a manual status and only
       * replaces it when the provider reports a rejection.
       */
      manual: z.boolean().optional(),
      manualNote: z.string().nullable().optional(),
      manualBy: z.string().nullable().optional(),
      manualAt: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  /**
   * A platform ("house") name such as PJ-Connect. Customers can't request
   * it; only an admin can assign it to an account.
   */
  reserved: z.boolean().optional(),
});
export type SenderId = z.infer<typeof SenderIdSchema>;
export type ProviderRegistrationStatus = NonNullable<SenderId['providerRegistration']>['status'];

export const SenderIdAssignmentSchema = z.object({
  projectId: z.string(),
  senderId: z.string(),
  status: SenderIdAssignmentStatusSchema,
  requestedAt: z.string().datetime(),
  decidedAt: z.string().datetime().nullable(),
  decidedByAdminUid: z.string().nullable(),
  notes: z.string().nullable(),
  /** Set when a customer requested it from the customer platform. */
  purpose: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  /** How the automatic screen judged the request. */
  autoCheck: z
    .object({
      verdict: z.enum(['approve', 'review', 'reject']),
      codes: z.array(z.string()),
      messages: z.array(z.string()),
      matchesOrganisation: z.boolean(),
      checkedAt: z.string(),
    })
    .nullable()
    .optional(),
  /**
   * Our SMS provider verifies a Sender ID with the networks when it is
   * first used. not_sent → pending (first message submitted) → verified
   * (a message from it was delivered) or rejected (provider refused it).
   */
  providerStatus: z.enum(['not_sent', 'pending', 'verified', 'rejected']).optional(),
  providerFirstSentAt: z.string().nullable().optional(),
  providerVerifiedAt: z.string().nullable().optional(),
  providerNote: z.string().nullable().optional(),
});
export type SenderIdAssignment = z.infer<typeof SenderIdAssignmentSchema>;

// ----- Combined views -----

export const SenderIdWithAssignmentsSchema = SenderIdSchema.extend({
  assignments: z.array(
    SenderIdAssignmentSchema.extend({
      projectName: z.string(),
    }),
  ),
});
export type SenderIdWithAssignments = z.infer<
  typeof SenderIdWithAssignmentsSchema
>;

export const SenderIdListResponseSchema = z.object({
  senderIds: z.array(SenderIdWithAssignmentsSchema),
  count: z.number().int().nonnegative(),
});
export type SenderIdListResponse = z.infer<typeof SenderIdListResponseSchema>;

export const PendingQueueSchema = z.object({
  pendingValues: z.array(
    SenderIdSchema.extend({
      requestedByProjectName: z.string(),
      /** From the requester's assignment (customer-platform requests). */
      purpose: z.string().nullable().optional(),
      description: z.string().nullable().optional(),
      autoCheck: SenderIdAssignmentSchema.shape.autoCheck,
    }),
  ),
  pendingAssignments: z.array(
    SenderIdAssignmentSchema.extend({
      projectName: z.string(),
    }),
  ),
  total: z.number().int().nonnegative(),
});
export type PendingQueue = z.infer<typeof PendingQueueSchema>;

// ----- Inputs -----

export const RequestSenderIdInputSchema = z.object({
  value: SenderIdValueSchema,
});
export type RequestSenderIdInput = z.infer<typeof RequestSenderIdInputSchema>;

export const AdminCreateSenderIdInputSchema = z.object({
  value: SenderIdValueSchema,
  /**
   * When true, value AND assignment are created already-approved.
   * For admin fast-path after manual Arkesel registration.
   */
  autoApprove: z.boolean().optional(),
  notes: z.string().max(300).nullable().optional(),
});
export const AdminSetNetworkStatusInputSchema = z.object({
  status: z.enum(['verified', 'review', 'rejected']),
  note: z.string().trim().min(3, 'Add a short note (at least 3 characters).').max(300),
});
export type AdminSetNetworkStatusInput = z.infer<typeof AdminSetNetworkStatusInputSchema>;

export type AdminCreateSenderIdInput = z.infer<
  typeof AdminCreateSenderIdInputSchema
>;

export const RejectSenderIdInputSchema = z.object({
  reason: z.string().min(1).max(300),
});
export type RejectSenderIdInput = z.infer<typeof RejectSenderIdInputSchema>;

// ----- Responses -----

export const SenderIdResponseSchema = z.object({
  senderId: SenderIdSchema,
});
export type SenderIdResponse = z.infer<typeof SenderIdResponseSchema>;

export const SenderIdWithAssignmentsResponseSchema = z.object({
  senderId: SenderIdWithAssignmentsSchema,
});
export type SenderIdWithAssignmentsResponse = z.infer<
  typeof SenderIdWithAssignmentsResponseSchema
>;

export const ProjectSenderIdListResponseSchema = z.object({
  senderIds: z.array(SenderIdAssignmentSchema),
  count: z.number().int().nonnegative(),
});
export type ProjectSenderIdListResponse = z.infer<
  typeof ProjectSenderIdListResponseSchema
>;