import { isSubrequestLimitError, subrequestsLeft } from '../lib/subrequests';
import { fetchBatchReports } from '../providers/arkeselClient';
import { findSubmittedRecordsToPoll, updateRecord } from '../repositories/sms';
import { applyDeliveryStatus, mapArkeselStatus } from './deliveryStatus';
import { getSettings } from './settings';
import type { Env } from '../types/env';

/**
 * Background job (every 30 minutes): ask the SMS provider about messages
 * that were accepted but have had no delivery receipt for a while, so
 * missed receipts — and messages sent before the receipt fix — settle by
 * themselves. Delivered messages charge their reserved units; failed ones
 * return them (the same rules as a receipt).
 *
 * Messages the provider still reports as in progress are "touched" so the
 * next run moves on to others instead of asking about the same ones.
 */
export async function pollPendingDeliveries(env: Env, limit = 200): Promise<{ polled: number; updated: number; stillPending: number; unknownToProvider: number }> {
  if (env.SMS_PROVIDER !== 'arkesel' || !env.ARKESEL_API_KEY) return { polled: 0, updated: 0, stillPending: 0, unknownToProvider: 0 };
  const { sms } = await getSettings(env);
  const records = await findSubmittedRecordsToPoll(env, sms.receiptPollAfterMinutes, limit);
  if (records.length === 0) return { polled: 0, updated: 0, stillPending: 0, unknownToProvider: 0 };

  const reports = await fetchBatchReports(env, env.DEFAULT_SMS_PROVIDER_ID ?? 'sms_gw_01', records.map((r) => r.providerMessageId!));
  let updated = 0;
  let stillPending = 0;
  let unknown = 0;
  for (const record of records) {
    // A record costs up to 6 requests (status, wallet settle, notification):
    // never start one the run can't finish; the next run takes the rest.
    if (subrequestsLeft() < 7) break;
    const report = reports.get(record.providerMessageId!);
    try {
      if (!report) {
        unknown++;
        await updateRecord(env, record.id, {});
        continue;
      }
      const result = await applyDeliveryStatus(env, record, mapArkeselStatus(report.status));
      if (result.changed) updated++;
      else {
        stillPending++;
        await updateRecord(env, record.id, {});
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[delivery poll] record ${record.id} failed: ${msg.slice(0, 200)}`);
      // Out of outside requests for this run: every further call would fail
      // too. Stop; the rest are picked up by the next run.
      if (isSubrequestLimitError(err)) break;
    }
  }
  return { polled: records.length, updated, stillPending, unknownToProvider: unknown };
}
