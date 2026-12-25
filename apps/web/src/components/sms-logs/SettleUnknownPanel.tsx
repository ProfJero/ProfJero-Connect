import { useState } from 'react';
import { Upload, RotateCcw, AlertTriangle, CheckCircle2, Download } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import type { SmsBatch, SmsRecord } from '@profjero/shared';
import { parseProviderExport, type ExportRow as Row } from '../../lib/providerExport';
import { downloadCsv } from '../../lib/csv';

interface Line {
  recordId: string;
  recipient: string;
  units: number;
  outcome: 'charge' | 'return' | 'not_sent';
  exportStatus: string | null;
}

interface Preview {
  lines: Line[];
  charged: number;
  returned: number;
  notSent: number;
  unitsCharged: number;
  unitsReturned: number;
  unmatchedRows: number;
  unreadableRows: number;
  unknownWithId: number;
  alreadySettled: boolean;
  unitCheck?: { reservedForTheseMessages: number; expectedFromText: number; mismatched: { recordId: string; recipient: string; reserved: number; expected: number }[] };
  wallet?: { before: { available: number; reserved: number }; after: { available: number; reserved: number } } | null;
}

interface ResendList {
  pending: { recordId: string; recipient: string; message: string; units: number }[];
  resent: { recipient: string; resentBatchId: string }[];
  resendBatchId: string | null;
  viaApi?: boolean;
}

const OUTCOME_TEXT: Record<Line['outcome'], string> = {
  charge: 'Went out: charge',
  return: 'Not delivered: return units',
  not_sent: 'Never sent: return units',
};

export function SettleUnknownPanel({ batch, records, onDone }: { batch: SmsBatch; records: SmsRecord[]; onDone: () => void }) {
  const { user } = useAuth();
  const canOperate = user?.role === 'super_admin' || user?.role === 'admin';
  const stuck = records.filter((r) => r.status === 'unknown' && !r.providerMessageId).length;
  const neverSent = records.filter((r) => r.notSent).length;
  const [rows, setRows] = useState<Row[] | null>(null);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [resend, setResend] = useState<ResendList | null>(null);
  const [free, setFree] = useState(false);

  if (stuck === 0 && neverSent === 0) return null;

  const onFile = async (file: File | undefined) => {
    setError(null);
    setPreview(null);
    setDone(null);
    if (!file) return;
    if (file.size > 5_000_000) return setError('That file is over 5 MB. Export only 25 Dec, 07:00–07:20.');
    const parsed = parseProviderExport(await file.text());
    if (!parsed.phoneCol || !parsed.statusCol) {
      setRows(null);
      return setError('Could not find the phone number and status columns. Use the CSV export from the SMS history page.');
    }
    setRows(parsed.rows);
    setFileNote(`${parsed.rows.length} rows · columns "${parsed.phoneCol}" and "${parsed.statusCol}"`);
    setBusy(true);
    try {
      setPreview(await apiFetch<Preview>(`/admin/sms/batches/${encodeURIComponent(batch.id)}/settle-preview`, { method: 'POST', body: JSON.stringify({ rows: parsed.rows }) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!rows || !preview) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<Preview>(`/admin/sms/batches/${encodeURIComponent(batch.id)}/settle`, { method: 'POST', body: JSON.stringify({ rows }) });
      setDone(`Settled: ${r.charged} charged, ${r.returned + r.notSent} returned (${r.unitsReturned} units back to the wallet).`);
      setPreview(null);
      setRows(null);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const loadResend = async () => {
    setError(null);
    try {
      setResend(await apiFetch<ResendList>(`/admin/sms/batches/${encodeURIComponent(batch.id)}/unsent`));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const doResend = async () => {
    if (!resend) return;
    const units = resend.pending.reduce((s, p) => s + p.units, 0);
    const cost = free
      ? `It's free of charge: ${units} unit(s) are added to their wallet first and recorded as goodwill.`
      : `This is a new send and uses about ${units} unit(s) from their wallet.`;
    if (!window.confirm(`Resend ${resend.pending.length} message(s) on the customer's behalf? ${cost}`)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ batchId: string; count: number; replayed: boolean; freeUnits?: number }>(`/admin/sms/batches/${encodeURIComponent(batch.id)}/resend-unsent`, { method: 'POST', body: JSON.stringify({ free }) });
      setDone(r.replayed ? `Already resent as ${r.batchId}.` : `Resent ${r.count} message(s) as ${r.batchId}${r.freeUnits ? `, free of charge (${r.freeUnits} units credited)` : ''}.`);
      setResend(null);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const exportNeverSent = () => {
    const rowsOut = records.filter((r) => r.notSent).map((r) => [r.recipient, r.message, r.resentBatchId ? `Resent (${r.resentBatchId})` : 'Not resent']);
    downloadCsv(`never-sent-${batch.id}.csv`, ['Phone number', 'Message', 'Resend'], rowsOut);
  };

  return (
    <section className="border border-amber-200 bg-amber-50/60 rounded-lg p-3 space-y-3" aria-labelledby="settle-title">
      {stuck > 0 && (
        <>
          <div className="flex gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden />
            <div>
              <h4 id="settle-title" className="text-xs font-bold text-slate-900">
                {stuck} message{stuck === 1 ? '' : 's'} with no result from Arkesel
              </h4>
              <p className="text-[11px] text-slate-700 mt-0.5 leading-relaxed">
                Their result was never recorded, so delivery reports can't match them. Export Arkesel's SMS history for the time of this send
                (Sender ID {batch.senderId ?? '—'}) as CSV and load it here. Numbers Arkesel sent are charged; the rest get their units back.
              </p>
            </div>
          </div>
          {canOperate ? (
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white border border-slate-300 text-[11px] font-semibold text-slate-800 cursor-pointer hover:bg-slate-50 focus-within:ring-2 focus-within:ring-blue-500">
              <Upload className="w-3.5 h-3.5" aria-hidden />
              Load Arkesel export (CSV)
              <input type="file" accept=".csv,text/csv,text/plain" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} disabled={busy} />
            </label>
          ) : (
            <p className="text-[11px] text-slate-600">An admin or super admin can settle these.</p>
          )}
          {fileNote && <p className="text-[11px] text-slate-600">{fileNote}</p>}
          {preview && (
            <div className="space-y-2">
              <p className="text-[11px] text-slate-800" role="status">
                <strong>{preview.charged}</strong> charged ({preview.unitsCharged} unit{preview.unitsCharged === 1 ? '' : 's'}) · <strong>{preview.returned}</strong> not delivered ·{' '}
                <strong>{preview.notSent}</strong> never sent · {preview.unitsReturned} unit{preview.unitsReturned === 1 ? '' : 's'} back to the wallet
                {preview.unmatchedRows > 0 && <> · {preview.unmatchedRows} row{preview.unmatchedRows === 1 ? '' : 's'} in the file belong{preview.unmatchedRows === 1 ? 's' : ''} to other sends</>}
                {preview.unreadableRows > 0 && <> · {preview.unreadableRows} row{preview.unreadableRows === 1 ? '' : 's'} unreadable</>}
              </p>
              {preview.unitCheck && (
                <p className={preview.unitCheck.mismatched.length ? 'text-[11px] text-rose-800' : 'text-[11px] text-slate-700'}>
                  Units held for these messages: <strong>{preview.unitCheck.reservedForTheseMessages}</strong>. Their text needs{' '}
                  <strong>{preview.unitCheck.expectedFromText}</strong>.{' '}
                  {preview.unitCheck.mismatched.length === 0
                    ? 'They match.'
                    : `${preview.unitCheck.mismatched.length} message(s) differ; settling uses the units actually held, so nothing is charged twice.`}
                </p>
              )}
              {preview.wallet && (
                <table className="text-[11px] bg-white border border-slate-200 rounded" aria-label="Customer wallet before and after settling">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th scope="col" className="text-left px-2 py-1 font-semibold">Customer wallet</th>
                      <th scope="col" className="text-right px-2 py-1 font-semibold">Now</th>
                      <th scope="col" className="text-right px-2 py-1 font-semibold">After settling</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-800">
                    <tr>
                      <th scope="row" className="text-left px-2 py-1 font-normal">Available units</th>
                      <td className="text-right px-2 py-1 tabular-nums">{preview.wallet.before.available.toLocaleString()}</td>
                      <td className="text-right px-2 py-1 tabular-nums font-semibold">{preview.wallet.after.available.toLocaleString()}</td>
                    </tr>
                    <tr>
                      <th scope="row" className="text-left px-2 py-1 font-normal">Reserved units</th>
                      <td className="text-right px-2 py-1 tabular-nums">{preview.wallet.before.reserved.toLocaleString()}</td>
                      <td className="text-right px-2 py-1 tabular-nums font-semibold">{preview.wallet.after.reserved.toLocaleString()}</td>
                    </tr>
                  </tbody>
                </table>
              )}
              <div className="max-h-56 overflow-y-auto border border-slate-200 rounded bg-white">
                <table className="w-full text-[11px]">
                  <thead className="bg-slate-50 text-slate-600 sticky top-0">
                    <tr>
                      <th scope="col" className="text-left px-2 py-1 font-semibold">Number</th>
                      <th scope="col" className="text-left px-2 py-1 font-semibold">In export</th>
                      <th scope="col" className="text-left px-2 py-1 font-semibold">Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {preview.lines.map((l) => (
                      <tr key={l.recordId}>
                        <td className="px-2 py-1 font-mono text-slate-800">{l.recipient}</td>
                        <td className="px-2 py-1 text-slate-700">{l.exportStatus ?? 'not listed'}</td>
                        <td className={l.outcome === 'charge' ? 'px-2 py-1 text-emerald-800' : 'px-2 py-1 text-rose-800'}>{OUTCOME_TEXT[l.outcome]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button type="button" onClick={() => void apply()} disabled={busy || preview.alreadySettled} className="px-3 py-1.5 rounded-md bg-blue-700 text-white text-[11px] font-semibold hover:bg-blue-800 disabled:opacity-50">
                {busy ? 'Settling…' : `Settle ${preview.lines.length} messages`}
              </button>
            </div>
          )}
        </>
      )}

      {neverSent > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-bold text-slate-900">{neverSent} message{neverSent === 1 ? ' was' : 's were'} never sent</h4>
          <p className="text-[11px] text-slate-700">
            {batch.apiKeyId
              ? "This send came through the customer's API, so they resend from their own system. Only resend here if the customer asks you to."
              : 'The customer can resend them from Message History. You can also do it for them.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={exportNeverSent} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white border border-slate-300 text-[11px] font-semibold text-slate-800 hover:bg-slate-50">
              <Download className="w-3.5 h-3.5" aria-hidden /> Export never-sent numbers (CSV)
            </button>
            {!resend && (
              <button type="button" onClick={() => void loadResend()} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white border border-slate-300 text-[11px] font-semibold text-slate-800 hover:bg-slate-50">
                <RotateCcw className="w-3.5 h-3.5" aria-hidden /> Show what would be resent
              </button>
            )}
          </div>
          {!resend ? null : (
            <div className="space-y-2">
              {resend.pending.length === 0 ? (
                <p className="text-[11px] text-emerald-800 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden /> All resent{resend.resendBatchId ? ` as ${resend.resendBatchId}` : ''}.
                </p>
              ) : (
                <>
                  <ul className="max-h-40 overflow-y-auto bg-white border border-slate-200 rounded divide-y divide-slate-100">
                    {resend.pending.map((p) => (
                      <li key={p.recordId} className="px-2 py-1 text-[11px]">
                        <span className="font-mono text-slate-800">{p.recipient}</span> <span className="text-slate-600">· {p.message.slice(0, 60)}{p.message.length > 60 ? '…' : ''}</span>
                      </li>
                    ))}
                  </ul>
                  {resend.resent.length > 0 && <p className="text-[11px] text-slate-600">{resend.resent.length} already resent; they won't be sent again.</p>}
                  {canOperate && (
                    <label className="flex items-center gap-2 text-[11px] text-slate-800">
                      <input type="checkbox" checked={free} onChange={(e) => setFree(e.target.checked)} className="rounded border-slate-400" />
                      Free of charge (goodwill): add the units to their wallet first
                    </label>
                  )}
                  {canOperate && (
                    <button type="button" onClick={() => void doResend()} disabled={busy} className="px-3 py-1.5 rounded-md bg-blue-700 text-white text-[11px] font-semibold hover:bg-blue-800 disabled:opacity-50">
                      {busy ? 'Sending…' : `Resend ${resend.pending.length} for the customer`}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {done && <p className="text-[11px] text-emerald-800" role="status">{done}</p>}
      {error && <p className="text-[11px] text-rose-700" role="alert">{error}</p>}
    </section>
  );
}
