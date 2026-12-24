/**
 * The annual report: one calendar year (Ghana time), every service, by
 * month, with the best month and the top customers. Built on the year
 * profit report, whose closed months are stored once (see profitReport).
 */
import { firestoreQuery } from '../lib/firestore';
import type { Env } from '../types/env';
import { currentYear, getYearProfitReport, type DayRow, type ProfitReport } from './profitReport';

export interface MonthSummary {
  month: string;
  salesGhs: number;
  /** Null while the SMS cost per unit isn't set (SMS profit unknown). */
  profitGhs: number | null;
  sms: { salesGhs: number; profitGhs: number | null; payments: number; sent: number; failed: number; successRate: number | null };
  data: { salesGhs: number; profitGhs: number; orders: number; delivered: number; refunded: number; replaced: number; successRate: number | null };
  checkers: { salesGhs: number; profitGhs: number; orders: number; delivered: number; refunded: number; successRate: number | null };
}

export interface AnnualReport {
  year: number;
  years: number[];
  /** This year: still running (the current month is read live). */
  current: boolean;
  report: ProfitReport;
  months: MonthSummary[];
  bestMonth: { month: string; by: 'profit' | 'sales'; valueGhs: number } | null;
  storedMonths: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const rate = (ok: number, bad: number) => (ok + bad > 0 ? Math.round((ok / (ok + bad)) * 1000) / 1000 : null);

let firstYearMemo: { at: number; year: number } | null = null;

/** The years with any activity: from the first account or order to this year. */
export async function reportYears(env: Env): Promise<number[]> {
  const now = currentYear();
  if (!firstYearMemo || Date.now() - firstYearMemo.at > 6 * 3600_000) {
    const firsts = await Promise.all(
      ['projects', 'dataOrders'].map((col) =>
        firestoreQuery(env, col, [], { orderBy: { field: 'createdAt', direction: 'ASCENDING' }, limit: 1 }).catch(() => []),
      ),
    );
    const years = firsts.flat().map((d) => Number(String(d.data.createdAt ?? '').slice(0, 4))).filter((y) => y >= 2020 && y <= now);
    firstYearMemo = { at: Date.now(), year: years.length ? Math.min(...years) : now };
  }
  const out: number[] = [];
  for (let y = now; y >= firstYearMemo.year; y--) out.push(y);
  return out;
}

function monthOf(row: DayRow, smsCostKnown: boolean): MonthSummary {
  const smsProfit = smsCostKnown ? row.smsProfitGhs : null;
  const sales = row.smsRevenueGhs + row.dataRevenueGhs + row.checkersRevenueGhs;
  return {
    month: row.date,
    salesGhs: r2(sales),
    profitGhs: smsProfit !== null ? r2(smsProfit + row.dataProfitGhs + row.checkersProfitGhs) : null,
    sms: { salesGhs: row.smsRevenueGhs, profitGhs: smsProfit, payments: row.smsPayments, sent: row.smsMessagesSent, failed: row.smsMessagesFailed, successRate: rate(row.smsMessagesSent, row.smsMessagesFailed) },
    data: { salesGhs: row.dataRevenueGhs, profitGhs: row.dataProfitGhs, orders: row.dataOrders, delivered: row.dataDelivered, refunded: row.dataRefunded, replaced: row.dataReplaced, successRate: rate(row.dataDelivered, row.dataRefunded) },
    checkers: { salesGhs: row.checkersRevenueGhs, profitGhs: row.checkersProfitGhs, orders: row.checkersOrders, delivered: row.checkersDelivered, refunded: row.checkersRefunded, successRate: rate(row.checkersDelivered, row.checkersRefunded) },
  };
}

export async function getAnnualReport(env: Env, year: number, opts: { force?: boolean } = {}): Promise<AnnualReport> {
  const [report, years] = await Promise.all([getYearProfitReport(env, year, opts), reportYears(env)]);
  const smsCostKnown = report.sms.costPerUnitGhs !== null;
  const months = report.series.map((r) => monthOf(r, smsCostKnown));
  const withActivity = months.filter((m) => m.salesGhs > 0);
  let bestMonth: AnnualReport['bestMonth'] = null;
  if (withActivity.length) {
    const by: 'profit' | 'sales' = smsCostKnown ? 'profit' : 'sales';
    const best = withActivity.reduce((b, m) => ((by === 'profit' ? m.profitGhs! : m.salesGhs) > (by === 'profit' ? b.profitGhs! : b.salesGhs) ? m : b));
    bestMonth = { month: best.month, by, valueGhs: by === 'profit' ? best.profitGhs! : best.salesGhs };
  }
  const { storedMonths, liveFrom: _liveFrom, ...plain } = report;
  void _liveFrom;
  return {
    year,
    years: years.includes(year) ? years : [...years, year].sort((a, b) => b - a),
    current: year === currentYear(),
    report: plain,
    months,
    bestMonth,
    storedMonths,
  };
}
