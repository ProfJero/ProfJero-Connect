/**
 * One short log line per provider send, so routing can be confirmed from the
 * logs: `[send] data PJD-2701-0002 provider=dataplug attempt=1 trigger=payment
 * result=accepted status=processing http=200 cost=3.89 ms=812`.
 * Never a phone number, name, PIN or provider message text: only codes.
 */
export interface SendLogLine {
  service: 'data' | 'checker';
  ref: string;
  provider: string;
  attempt?: number;
  trigger?: string;
  result: string;
  status?: string | null;
  httpStatus?: number | null;
  costGhs?: number | null;
  ms: number;
}

/** Keep a code to letters, digits and _ . : - (drops anything that could carry a number or text). */
const code = (v: string) => v.replace(/[^A-Za-z0-9_.:-]/g, '_').replace(/\d{7,}/g, '#').slice(0, 40);

export function sendLogLine(l: SendLogLine): string {
  const parts = [`[send] ${l.service} ${code(l.ref)} provider=${code(l.provider)}`];
  if (l.attempt !== undefined) parts.push(`attempt=${l.attempt}`);
  if (l.trigger) parts.push(`trigger=${code(l.trigger)}`);
  parts.push(`result=${code(l.result)}`);
  if (l.status) parts.push(`status=${code(l.status)}`);
  if (l.httpStatus !== undefined && l.httpStatus !== null) parts.push(`http=${l.httpStatus}`);
  if (l.costGhs !== undefined && l.costGhs !== null) parts.push(`cost=${l.costGhs.toFixed(2)}`);
  parts.push(`ms=${Math.round(l.ms)}`);
  return parts.join(' ');
}

export function logSend(l: SendLogLine): void {
  console.log(sendLogLine(l));
}
