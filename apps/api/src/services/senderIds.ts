import {
  createAssignment,
  createSenderId,
  getAssignment,
  getSenderId,
  listAssignmentsForValue,
  listPendingAssignments,
  listSenderIds,
  updateAssignmentStatus,
  updateSenderIdStatus,
  assignmentId,
} from '../repositories/senderIds';
import { firestoreQuery, firestoreUpdateDoc } from '../lib/firestore';
import { notifyProject } from './notifications';
import { notifyAdmins } from './adminNotify';
import { getProviderSenderIdStatus, registerProviderSenderId, type ProviderSenderIdState } from '../providers/arkeselSenderIds';
import type { Env } from '../types/env';
import { isReservedSenderId, senderIdNetworkStatus } from '@profjero/shared';
import type {
  SenderId,
  SenderIdAssignment,
  SenderIdWithAssignments,
} from '@profjero/shared';

// ---------- Client-facing: request a Sender ID for a project ----------

export interface RequestResult {
  senderId: SenderId;
  assignment: SenderIdAssignment;
  /** True when the value already existed and was already approved. The
   *  caller's request is pending on the assignment only. */
  valueAlreadyApproved: boolean;
  /** True when the value is newly created (never seen before). */
  valueIsNew: boolean;
}

export async function requestSenderId(
  env: Env,
  projectId: string,
  value: string,
): Promise<RequestResult> {
  // 1. Assignment already exists?
  const existingAssignment = await getAssignment(env, projectId, value);
  if (existingAssignment) {
    throw new Error(
      `This project has already requested "${value}" (status: ${existingAssignment.status}).`,
    );
  }

  // 2. Value exists?
  const existingValue = await getSenderId(env, value);

  if (existingValue) {
    if (existingValue.status === 'rejected') {
      throw new Error(
        `Sender ID "${value}" was previously rejected: ${existingValue.rejectionReason ?? 'no reason given'}.`,
      );
    }

    // Value is pending or approved. Create the assignment as pending.
    // If the value is pending, the admin will approve both at once.
    // If it's approved, they'll approve just the assignment.
    const assignment = await createAssignment(
      env,
      projectId,
      value,
      'pending',
      null,
    );

    return {
      senderId: existingValue,
      assignment,
      valueAlreadyApproved: existingValue.status === 'approved',
      valueIsNew: false,
    };
  }

  // 3. Brand new value. Create as pending, and the first assignment pending.
  const senderId = await createSenderId(env, value, {
    status: 'pending',
    requestedByProjectId: projectId,
    adminUid: null,
  });
  const assignment = await createAssignment(
    env,
    projectId,
    value,
    'pending',
    null,
  );

  return {
    senderId,
    assignment,
    valueAlreadyApproved: false,
    valueIsNew: true,
  };
}


// ---------- Customer notifications on decisions ----------

/**
 * Tell the project's owner about a decision on their Sender ID request.
 * The ID includes decidedAt so approve → revoke → re-approve each notify
 * once, while a retried admin click doesn't.
 */
async function notifyAssignmentDecision(
  env: Env,
  assignment: SenderIdAssignment,
  reason: string | null = null,
): Promise<void> {
  const v = assignment.senderId;
  const base = {
    projectId: assignment.projectId,
    id: `sender_id__${assignment.projectId}__${v}__${assignment.status}__${assignment.decidedAt ?? ''}`,
    type: 'sender_id' as const,
    link: '/messaging/sender-ids',
    email: true,
  };
  if (assignment.status === 'approved') {
    await notifyProject(env, {
      ...base,
      severity: 'success',
      title: `Sender ID "${v}" approved`,
      body: providerSenderIdsEnabled(env)
        ? `Your Sender ID "${v}" passed our checks and has been sent to the mobile networks for approval (usually within 1 business day). We'll tell you the moment you can send with it.`
        : `Your Sender ID "${v}" is approved and ready to use. Our SMS provider verifies it with the networks when you send your first message, so send one now to start verification.`,
    });
  } else if (assignment.status === 'rejected') {
    await notifyProject(env, {
      ...base,
      severity: 'error',
      title: `Sender ID "${v}" was not approved`,
      body: `Your request for Sender ID "${v}" was not approved.${reason ? ` Reason: ${reason}.` : ''} You can submit a different Sender ID from your dashboard.`,
    });
  } else if (assignment.status === 'revoked') {
    await notifyProject(env, {
      ...base,
      severity: 'warning',
      title: `Sender ID "${v}" is no longer active`,
      body: `Access to Sender ID "${v}" has been withdrawn.${reason ? ` Reason: ${reason}.` : ''} Contact support if you think this is a mistake.`,
    });
  }
}

// ---------- Admin: approve / reject a value ----------

export async function approveSenderIdValue(
  env: Env,
  value: string,
  adminUid: string,
): Promise<SenderIdWithAssignments> {
  const existing = await getSenderId(env, value);
  if (!existing) throw new Error(`Sender ID "${value}" not found.`);
  if (existing.status === 'approved') {
    // Idempotent — return current state.
    return getSenderIdWithAssignments(env, value);
  }
  if (existing.status === 'rejected') {
    throw new Error(
      `Sender ID "${value}" was previously rejected and cannot be re-approved directly.`,
    );
  }

  // Approve the value.
  await updateSenderIdStatus(env, value, 'approved', adminUid, null);
  // Our provider must approve it too before it can send: register it now.
  await syncProviderRegistration(env, value, { register: true });

  // Auto-approve the first-requester's assignment if it's still pending.
  if (existing.requestedByProjectId) {
    const firstAssignment = await getAssignment(
      env,
      existing.requestedByProjectId,
      value,
    );
    if (firstAssignment && firstAssignment.status === 'pending') {
      const approved = await updateAssignmentStatus(
        env,
        existing.requestedByProjectId,
        value,
        'approved',
        adminUid,
        'Auto-approved with value',
      );
      await notifyAssignmentDecision(env, approved);
    }
  }

  return getSenderIdWithAssignments(env, value);
}

export async function rejectSenderIdValue(
  env: Env,
  value: string,
  adminUid: string,
  reason: string,
): Promise<SenderIdWithAssignments> {
  const existing = await getSenderId(env, value);
  if (!existing) throw new Error(`Sender ID "${value}" not found.`);

  // Reject the value.
  await updateSenderIdStatus(env, value, 'rejected', adminUid, reason);

  // Cascade: reject every pending assignment for this value.
  const assignments = await listAssignmentsForValue(env, value);
  for (const a of assignments) {
    if (a.status === 'pending') {
      const rejected = await updateAssignmentStatus(
        env,
        a.projectId,
        value,
        'rejected',
        adminUid,
        `Value rejected: ${reason}`,
      );
      await notifyAssignmentDecision(env, rejected, reason);
    }
  }

  return getSenderIdWithAssignments(env, value);
}

// ---------- Admin: approve / reject / revoke an assignment ----------

export async function approveAssignment(
  env: Env,
  projectId: string,
  value: string,
  adminUid: string,
): Promise<SenderIdAssignment> {
  const senderId = await getSenderId(env, value);
  if (!senderId) throw new Error(`Sender ID "${value}" not found.`);
  if (senderId.status !== 'approved') {
    throw new Error(
      `Cannot approve assignment: value "${value}" is currently ${senderId.status}.`,
    );
  }

  const assignment = await getAssignment(env, projectId, value);
  if (!assignment) {
    throw new Error(
      `No assignment for project "${projectId}" and Sender ID "${value}".`,
    );
  }
  if (assignment.status === 'approved') return assignment;

  const approved = await updateAssignmentStatus(
    env,
    projectId,
    value,
    'approved',
    adminUid,
  );
  await notifyAssignmentDecision(env, approved);
  return approved;
}

export async function rejectAssignment(
  env: Env,
  projectId: string,
  value: string,
  adminUid: string,
  notes: string | null,
): Promise<SenderIdAssignment> {
  const assignment = await getAssignment(env, projectId, value);
  if (!assignment) {
    throw new Error(
      `No assignment for project "${projectId}" and Sender ID "${value}".`,
    );
  }
  const updated = await updateAssignmentStatus(
    env,
    projectId,
    value,
    'rejected',
    adminUid,
    notes,
  );
  await notifyAssignmentDecision(env, updated, notes);
  return updated;
}

export async function revokeAssignment(
  env: Env,
  projectId: string,
  value: string,
  adminUid: string,
  notes: string | null,
): Promise<SenderIdAssignment> {
  const assignment = await getAssignment(env, projectId, value);
  if (!assignment) {
    throw new Error(
      `No assignment for project "${projectId}" and Sender ID "${value}".`,
    );
  }
  const updated = await updateAssignmentStatus(
    env,
    projectId,
    value,
    'revoked',
    adminUid,
    notes,
  );
  await notifyAssignmentDecision(env, updated, notes);
  return updated;
}

// ---------- Admin: fast-path direct creation ----------

export async function adminCreateSenderId(
  env: Env,
  value: string,
  projectId: string,
  adminUid: string,
  autoApprove: boolean,
  notes: string | null,
): Promise<{ senderId: SenderId; assignment: SenderIdAssignment }> {
  let senderId = await getSenderId(env, value);

  if (!senderId) {
    senderId = await createSenderId(env, value, {
      status: autoApprove ? 'approved' : 'pending',
      requestedByProjectId: projectId,
      adminUid,
    });
  } else if (autoApprove && senderId.status !== 'approved') {
    if (senderId.status === 'rejected') {
      throw new Error(
        `Sender ID "${value}" was previously rejected. Remove the rejection first.`,
      );
    }
    senderId = await updateSenderIdStatus(env, value, 'approved', adminUid, null);
  }

  const existingAssignment = await getAssignment(env, projectId, value);
  if (existingAssignment) {
    throw new Error(
      `Project already has an assignment for "${value}" (status: ${existingAssignment.status}).`,
    );
  }

  const assignment = await createAssignment(
    env,
    projectId,
    value,
    autoApprove ? 'approved' : 'pending',
    adminUid,
    notes,
  );

  await markReservedIfHouse(env, value);
  if (autoApprove) await syncProviderRegistration(env, value, { register: true });
  return { senderId: (await getSenderId(env, value)) ?? senderId, assignment };
}

/** Flag a platform ("house") name so customers can never request it. */
export async function markReservedIfHouse(env: Env, value: string): Promise<void> {
  if (!isReservedSenderId(value)) return;
  const v = await getSenderId(env, value);
  if (v && !v.reserved) await firestoreUpdateDoc(env, 'senderIds', value, { reserved: true });
}

// ---------- Read helpers ----------

export async function getSenderIdWithAssignments(
  env: Env,
  value: string,
): Promise<SenderIdWithAssignments> {
  const senderId = await getSenderId(env, value);
  if (!senderId) throw new Error(`Sender ID "${value}" not found.`);

  const assignments = await listAssignmentsForValue(env, value);
  const { projectNameMap } = await import('../repositories/senderIds');
  const names = await projectNameMap(env);

  return {
    ...senderId,
    assignments: assignments.map((a) => ({
      ...a,
      projectName: names.get(a.projectId) ?? '(unknown project)',
    })),
  };
}

export async function listAllSenderIds(
  env: Env,
): Promise<SenderIdWithAssignments[]> {
  const senderIds = await listSenderIds(env);
  const { projectNameMap } = await import('../repositories/senderIds');
  const names = await projectNameMap(env);

  const out: SenderIdWithAssignments[] = [];
  for (const s of senderIds) {
    const assignments = await listAssignmentsForValue(env, s.value);
    out.push({
      ...s,
      assignments: assignments.map((a) => ({
        ...a,
        projectName: names.get(a.projectId) ?? '(unknown project)',
      })),
    });
  }
  return out;
}

// ---------- Enforcement hook (called by sms service) ----------

/**
 * Throw if the project cannot send using this Sender ID. Called before any
 * wallet reservation happens. Errors are user-safe messages.
 */
export async function assertSenderIdAllowed(
  env: Env,
  projectId: string,
  value: string,
): Promise<void> {
  const senderId = await getSenderId(env, value);
  if (!senderId) {
    throw new Error(
      `Sender ID "${value}" is not registered in ProfJero SMS. Request it from your dashboard.`,
    );
  }
  if (senderId.status === 'pending') {
    throw new Error(
      `Sender ID "${value}" is awaiting approval. You'll be notified once it's ready.`,
    );
  }
  if (senderId.status === 'rejected') {
    throw new Error(
      `Sender ID "${value}" was rejected: ${senderId.rejectionReason ?? 'no reason given'}.`,
    );
  }

  // The provider reviews every name; it refuses to send until approved.
  const reg = providerSenderIdsEnabled(env) ? senderId.providerRegistration : null;
  const assignmentForStatus = reg?.status === 'pending' || reg?.status === 'portal' ? await getAssignment(env, projectId, value) : null;
  // A name that has already had a message accepted is working, whatever
  // the review record says.
  if ((reg?.status === 'pending' || reg?.status === 'portal') &&
      senderIdNetworkStatus({ registration: reg, assignmentStatus: assignmentForStatus?.providerStatus ?? null }) === 'review') {
    throw new Error(
      `Sender ID "${value}" is waiting for approval by the mobile networks (usually within 1 business day). You'll be notified as soon as you can send with it.`,
    );
  }
  if (reg?.status === 'rejected' || reg?.status === 'block') {
    throw new Error(
      `Sender ID "${value}" was not approved by the mobile networks${reg.comment ? `: ${reg.comment}` : ''}. Please request a different Sender ID.`,
    );
  }

  const assignment = await getAssignment(env, projectId, value);
  if (!assignment) {
    throw new Error(
      `Sender ID "${value}" is not assigned to this project. Request it from your dashboard.`,
    );
  }
  if (assignment.status === 'pending') {
    throw new Error(
      `Your request for Sender ID "${value}" is awaiting approval.`,
    );
  }
  if (assignment.status === 'rejected') {
    throw new Error(`Sender ID "${value}" was rejected for this project.`);
  }
  if (assignment.status === 'revoked') {
    throw new Error(`Sender ID "${value}" access has been revoked.`);
  }
}
// ---------- Automatic screening (customer requests) ----------

export const AUTO_APPROVER = 'system:auto-check';

/**
 * Decide a fresh customer request using the automatic screen. Only names
 * that pass every check and aren't already used by another project are
 * approved without a person; everything else stays pending for an admin.
 */
export async function autoDecideSenderId(
  env: Env,
  projectId: string,
  value: string,
  verdict: 'approve' | 'review',
  enabled: boolean,
): Promise<'approved' | 'review'> {
  if (!enabled || verdict !== 'approve') return 'review';
  const existing = await getSenderId(env, value);
  // Another project asked for (or owns) this exact name: a person decides.
  if (!existing || existing.requestedByProjectId !== projectId || existing.status !== 'pending') return 'review';
  await approveSenderIdValue(env, value, AUTO_APPROVER);
  return 'approved';
}

// ---------- Provider verification (happens on first send) ----------

/**
 * Called when a batch finishes. Our provider verifies a Sender ID with the
 * networks when it is first used, so:
 *  - first accepted message → providerStatus "pending" (returns true so the
 *    batch is flagged and its first delivery receipt can confirm it);
 *  - every message refused for a sender reason → "rejected", customer told.
 * One assignment read per finished batch; nothing once verified.
 */
export async function noteSenderIdUse(
  env: Env,
  batch: { projectId: string; senderId: string | null; id: string },
  outcome: { submittedCount: number; failedCount: number; senderErrors: number },
): Promise<boolean> {
  if (!batch.senderId) return false;
  const a = await getAssignment(env, batch.projectId, batch.senderId);
  if (!a || a.status !== 'approved' || a.providerStatus === 'verified') return false;
  const now = new Date().toISOString();
  if (outcome.submittedCount > 0) {
    // The provider accepted a message from this name: it works. Mark it
    // verified for this account, and correct a stale "in review" record.
    await firestoreUpdateDoc(env, 'senderIdAssignments', assignmentId(batch.projectId, batch.senderId), {
      providerStatus: 'verified',
      providerFirstSentAt: a.providerFirstSentAt ?? now,
      providerVerifiedAt: now,
      providerNote: null,
    });
    await confirmRegistrationByUse(env, batch.senderId).catch((err) => console.error('[sender-id] confirm by use failed:', err));
    return false;
  }
  // The provider refused the name: make sure it's registered for review.
  if (outcome.senderErrors > 0) {
    await syncProviderRegistration(env, batch.senderId, { register: true }).catch((err) => console.error('[sender-id] provider sync failed:', err));
  }
  if (outcome.failedCount > 0 && outcome.senderErrors === outcome.failedCount && a.providerStatus !== 'rejected') {
    await firestoreUpdateDoc(env, 'senderIdAssignments', assignmentId(batch.projectId, batch.senderId), {
      providerStatus: 'rejected',
      providerNote: 'Our SMS provider did not accept this Sender ID.',
    });
    await notifyProject(env, {
      projectId: batch.projectId,
      id: `sender_id_provider_rejected__${batch.projectId}__${batch.senderId}`,
      type: 'sender_id',
      severity: 'error',
      title: `Sender ID "${batch.senderId}" was not accepted by our provider`,
      body: `Our SMS provider, which verifies Sender IDs with the mobile networks, did not accept "${batch.senderId}". Units for the failed messages were returned. Contact support or request a different Sender ID.`,
      link: '/messaging/sender-ids',
      email: true,
    });
  }
  return false;
}

/** A message from a flagged batch was delivered: the provider has verified the Sender ID. */
export async function markSenderIdVerified(env: Env, projectId: string, value: string): Promise<void> {
  const a = await getAssignment(env, projectId, value);
  if (!a || a.providerStatus === 'verified') return;
  await firestoreUpdateDoc(env, 'senderIdAssignments', assignmentId(projectId, value), {
    providerStatus: 'verified',
    providerVerifiedAt: new Date().toISOString(),
    providerNote: null,
  });
  await notifyProject(env, {
    projectId,
    id: `sender_id_verified__${projectId}__${value}`,
    type: 'sender_id',
    severity: 'success',
    title: `Sender ID "${value}" verified by our provider`,
    body: `Messages from "${value}" are being delivered — our SMS provider has verified it with the networks.`,
    link: '/messaging/sender-ids',
  });
}

/**
 * A message from the name was accepted, so the provider has approved it:
 * bring a stale "in review" / "not checked" record up to date. A manual
 * status and a rejection are left alone.
 */
async function confirmRegistrationByUse(env: Env, value: string): Promise<void> {
  const v = await getSenderId(env, value);
  if (!v) return;
  const reg = v.providerRegistration ?? null;
  if (reg?.manual || reg?.status === 'approved' || reg?.status === 'rejected' || reg?.status === 'block') return;
  const now = new Date().toISOString();
  await firestoreUpdateDoc(env, 'senderIds', value, {
    providerRegistration: {
      status: 'approved',
      message: 'Confirmed: the SMS provider accepted a message from this Sender ID.',
      comment: reg?.comment ?? null,
      submittedAt: reg?.submittedAt ?? null,
      reviewedAt: reg?.reviewedAt ?? now,
      checkedAt: now,
      raw: reg?.raw ?? null,
    },
  });
}

/**
 * Admin: set the network status of a name by hand (after checking with the
 * provider), with a note. Kept by the background sync unless the provider
 * later reports a rejection. Audited.
 */
export async function setNetworkStatusManually(
  env: Env,
  value: string,
  status: 'verified' | 'review' | 'rejected',
  note: string,
  adminUid: string,
): Promise<SenderId> {
  const v = await getSenderId(env, value);
  if (!v) throw new Error(`Sender ID "${value}" not found.`);
  const now = new Date().toISOString();
  const prev = v.providerRegistration ?? null;
  const mapped = status === 'verified' ? 'approved' : status === 'review' ? 'pending' : 'rejected';
  await firestoreUpdateDoc(env, 'senderIds', value, {
    providerRegistration: {
      status: mapped,
      message: prev?.message ?? null,
      comment: status === 'rejected' ? note : (prev?.comment ?? null),
      submittedAt: prev?.submittedAt ?? null,
      reviewedAt: now,
      checkedAt: now,
      raw: prev?.raw ?? null,
      manual: true,
      manualNote: note,
      manualBy: adminUid,
      manualAt: now,
    },
  });
  // Accounts' own records follow, so badges and banners agree.
  for (const a of await listAssignmentsForValue(env, value)) {
    if (a.status !== 'approved') continue;
    if (status === 'verified' && a.providerStatus !== 'verified') {
      await firestoreUpdateDoc(env, 'senderIdAssignments', assignmentId(a.projectId, value), { providerStatus: 'verified', providerVerifiedAt: now, providerNote: null });
    } else if (status === 'rejected') {
      await firestoreUpdateDoc(env, 'senderIdAssignments', assignmentId(a.projectId, value), { providerStatus: 'rejected', providerNote: note });
    } else if (status === 'review' && a.providerStatus === 'rejected') {
      await firestoreUpdateDoc(env, 'senderIdAssignments', assignmentId(a.projectId, value), { providerStatus: 'not_sent', providerNote: null });
    }
  }
  const next = (await getSenderId(env, value))!;
  if ((prev?.status ?? null) !== mapped && next.providerRegistration) await announceRegistrationChange(env, value, next.providerRegistration);
  return next;
}

/** Admin: drop a manual status so the provider's review decides again. */
export async function clearManualNetworkStatus(env: Env, value: string, adminUid: string): Promise<SenderId['providerRegistration']> {
  const v = await getSenderId(env, value);
  if (!v) throw new Error(`Sender ID "${value}" not found.`);
  if (v.providerRegistration?.manual) {
    await firestoreUpdateDoc(env, 'senderIds', value, {
      providerRegistration: { ...v.providerRegistration, manual: false, manualNote: null, manualBy: null, manualAt: null },
    });
  }
  return syncProviderRegistration(env, value, { register: true });
}

// ---------- Limits ----------

export interface SenderIdLimitInfo {
  /** Approved + pending Sender IDs counted against the limit (house names excluded). */
  used: number;
  /** null = unlimited. */
  max: number | null;
  /** Where the limit comes from. */
  source: 'account' | 'default' | 'unlimited';
}

export async function senderIdLimitFor(env: Env, projectId: string): Promise<SenderIdLimitInfo> {
  const [{ getSettings }, { getProject }, { listAssignmentsForProject }] = await Promise.all([
    import('./settings'),
    import('../repositories/projects'),
    import('../repositories/senderIds'),
  ]);
  const [settings, project, assignments] = await Promise.all([
    getSettings(env),
    getProject(env, projectId),
    listAssignmentsForProject(env, projectId),
  ]);
  const used = assignments.filter((a) => (a.status === 'approved' || a.status === 'pending') && !isReservedSenderId(a.senderId)).length;
  const override = project?.senderIdLimit ?? null;
  if (override === -1) return { used, max: null, source: 'unlimited' };
  if (override !== null && override !== undefined) return { used, max: override, source: 'account' };
  const def = settings.sms.maxSenderIdsPerAccount ?? null;
  return { used, max: def, source: def === null ? 'unlimited' : 'default' };
}

/** Admin override after confirming with the provider. */
export async function setSenderIdProviderStatus(
  env: Env,
  projectId: string,
  value: string,
  status: 'verified' | 'rejected' | 'pending',
  note: string | null,
): Promise<SenderIdAssignment> {
  const a = await getAssignment(env, projectId, value);
  if (!a) throw new Error(`No assignment for project "${projectId}" and Sender ID "${value}".`);
  if (status === 'verified') {
    await markSenderIdVerified(env, projectId, value);
  } else {
    await firestoreUpdateDoc(env, 'senderIdAssignments', assignmentId(projectId, value), {
      providerStatus: status,
      providerNote: note,
    });
  }
  return (await getAssignment(env, projectId, value))!;
}

// ---------- Registration with our SMS provider ----------

/** Real provider in use (the mock provider needs no registration). */
export function providerSenderIdsEnabled(env: Env): boolean {
  return env.SMS_PROVIDER === 'arkesel' && !!env.ARKESEL_API_KEY;
}

/** Where the provider posts its decision (same token as delivery callbacks). */
function senderIdCallbackUrl(env: Env): string | null {
  if (!env.ARKESEL_WEBHOOK_URL) return null;
  try {
    const url = new URL(env.ARKESEL_WEBHOOK_URL);
    url.pathname = url.pathname.replace(/\/+$/, '') + '/sender-id';
    url.search = '';
    if (env.ARKESEL_WEBHOOK_SECRET) url.searchParams.set('token', env.ARKESEL_WEBHOOK_SECRET);
    return url.toString();
  } catch {
    return null;
  }
}

/** Description and organisation sent with the registration (from the first request). */
async function registrationDetails(env: Env, value: SenderId): Promise<{ description: string | null; organisationName: string | null }> {
  if (!value.requestedByProjectId) return { description: null, organisationName: 'ProfJero Connect' };
  const [assignment, owners] = await Promise.all([
    getAssignment(env, value.requestedByProjectId, value.value),
    firestoreQuery(env, 'customers', [{ field: 'projectId', op: 'EQUAL', value: value.requestedByProjectId }], { limit: 1 }),
  ]);
  const org = (owners[0]?.data.organisationName as string | undefined) ?? null;
  let organisationName = org && org.trim() ? org.trim() : null;
  if (!organisationName) {
    const project = await import('../repositories/projects').then((m) => m.getProject(env, value.requestedByProjectId!)).catch(() => null);
    organisationName = project?.name ?? null;
  }
  return { description: assignment?.description ?? null, organisationName };
}

/**
 * Bring a Sender ID's provider registration up to date. With `register`,
 * a name the provider doesn't know is submitted for review (a repeat
 * returns the existing registration, so this is safe to call again).
 * Never throws: a provider outage must not break approving or sending.
 */
export async function syncProviderRegistration(
  env: Env,
  value: string,
  opts: { register?: boolean } = {},
): Promise<SenderId['providerRegistration']> {
  if (!providerSenderIdsEnabled(env)) return null;
  const current = await getSenderId(env, value);
  if (!current || current.status !== 'approved') return current?.providerRegistration ?? null;
  const providerId = env.DEFAULT_SMS_PROVIDER_ID ?? 'sms_gw_01';
  let state: ProviderSenderIdState | null;
  try {
    state = await getProviderSenderIdStatus(env, providerId, value);
    if (state === null && opts.register) {
      const d = await registrationDetails(env, current);
      state = await registerProviderSenderId(env, providerId, {
        senderId: value,
        description: d.description ?? '',
        organisationName: d.organisationName,
        callbackUrl: senderIdCallbackUrl(env),
      });
    }
  } catch (err) {
    state = { status: 'error', message: err instanceof Error ? err.message : String(err), comment: null, submittedAt: null, reviewedAt: null };
  }
  if (!state) return current.providerRegistration ?? null;
  // A failed lookup keeps the last known decision rather than hiding it.
  if (state.status === 'error' && current.providerRegistration && current.providerRegistration.status !== 'error') {
    return current.providerRegistration;
  }
  const prev = current.providerRegistration ?? null;
  // An admin's manual status stands until the provider reports a rejection.
  if (prev?.manual && state.status !== 'rejected' && state.status !== 'block') {
    const kept = { ...prev, checkedAt: new Date().toISOString(), raw: state.raw ?? prev.raw ?? null };
    await firestoreUpdateDoc(env, 'senderIds', value, { providerRegistration: kept });
    return kept;
  }
  const next = { ...state, raw: state.raw ?? null, checkedAt: new Date().toISOString() };
  await firestoreUpdateDoc(env, 'senderIds', value, { providerRegistration: next });
  const before = current.providerRegistration?.status ?? null;
  if (before !== next.status) await announceRegistrationChange(env, value, next);
  return next;
}

async function announceRegistrationChange(env: Env, value: string, reg: NonNullable<SenderId['providerRegistration']>): Promise<void> {
  const assignments = (await listAssignmentsForValue(env, value)).filter((a) => a.status === 'approved' || a.status === 'pending');
  for (const a of assignments) {
    if (reg.status === 'approved') {
      await notifyProject(env, {
        projectId: a.projectId,
        id: `sender_id_network_approved__${a.projectId}__${value}`,
        type: 'sender_id',
        severity: 'success',
        title: `Sender ID "${value}" is ready to send`,
        body: `The mobile networks have approved "${value}". You can now send messages with it.`,
        link: '/messaging/sms',
        email: true,
      });
    } else if (reg.status === 'rejected' || reg.status === 'block') {
      await notifyProject(env, {
        projectId: a.projectId,
        id: `sender_id_network_rejected__${a.projectId}__${value}`,
        type: 'sender_id',
        severity: 'error',
        title: `Sender ID "${value}" was not approved by the networks`,
        body: `The mobile networks did not approve "${value}"${reg.comment ? `: ${reg.comment}` : '.'} Please request a different Sender ID.`,
        link: '/messaging/sender-ids',
        email: true,
      });
    } else if (reg.status === 'pending') {
      await notifyProject(env, {
        projectId: a.projectId,
        id: `sender_id_network_pending__${a.projectId}__${value}`,
        type: 'sender_id',
        severity: 'info',
        title: `Sender ID "${value}" sent to the networks for approval`,
        body: `"${value}" is being reviewed by the mobile networks, usually within 1 business day. We'll tell you as soon as you can send with it.`,
        link: '/messaging/sender-ids',
      });
    }
  }
  if (reg.status === 'portal' || reg.status === 'error') {
    await notifyAdmins(env, 'emailOnSenderIdRequest', `Sender ID "${value}" needs registering with the SMS provider`,
      `"${value}" could not be registered with the SMS provider automatically: ${reg.message ?? 'unknown reason'}. Register it in the provider's portal under Sender ID Management, then press "Check with provider" in admin → Sender IDs.`);
  }
}

/**
 * Background job: follow names the provider is still reviewing, and look up
 * (registering if needed) approved names never checked with the provider.
 * The status endpoint allows 50 calls a minute; this stays well under.
 */
export async function refreshProviderRegistrations(env: Env, limit = 20): Promise<{ checked: number; approved: number; rejected: number }> {
  if (!providerSenderIdsEnabled(env)) return { checked: 0, approved: 0, rejected: 0 };
  const approved = await listSenderIds(env, 'approved');
  const due = approved
    .filter((v) => {
      const st = v.providerRegistration?.status;
      return !v.providerRegistration || st === 'pending' || st === 'portal' || st === 'error';
    })
    .sort((a, b) => (a.providerRegistration?.checkedAt ?? '').localeCompare(b.providerRegistration?.checkedAt ?? ''))
    .slice(0, limit);
  let ok = 0;
  let no = 0;
  for (const v of due) {
    const r = await syncProviderRegistration(env, v.value, { register: true });
    if (r?.status === 'approved') ok++;
    if (r?.status === 'rejected' || r?.status === 'block') no++;
  }
  return { checked: due.length, approved: ok, rejected: no };
}
